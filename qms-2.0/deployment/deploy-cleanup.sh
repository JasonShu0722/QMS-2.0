#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
source "$(dirname -- "$0")/deploy-builder.sh"
qms_root=/opt/qms2
lock_file=$qms_root/deploy.lock
history=$qms_root/successful-images
receipt=$qms_root/cleanup-approved-v1
sha_pattern='[0-9a-f]{40}'
id_pattern='sha256:[0-9a-f]{64}'
target=${QMS_DEPLOY_TARGET:-}
dry_run=${DRY_RUN:-1}
review=
verified=()
warn() { printf '::warning::%s\n' "$*" >&2; }
fail() { warn "$*"; exit 1; }
usage() {
  echo 'Usage: QMS_DEPLOY_TARGET=main|legacy bash deploy-cleanup.sh [--lock-held | --apply <review_sha256>] [--verified-history <oldest SHA> ... <newest SHA>]. Set DRY_RUN=1 for preview.' >&2
  exit 2
}
case "${1:-}" in
  --lock-held) [[ $# -eq 1 ]] || usage ;;
  --apply)
    [[ $# -ge 2 && $2 =~ ^[a-f0-9]{64}$ ]] || usage
    review=$2
    shift 2
    dry_run=${DRY_RUN:-0}
    ;;
  ''|--verified-history) [[ ${DRY_RUN:-} == 1 ]] || usage ;;
  *) usage ;;
esac
if [[ ${1:-} == --verified-history ]]; then
  shift
  (( $# >= 1 && $# <= 4 )) || usage
  verified=("$@")
elif (( $# )) && [[ $1 != --lock-held || -n "$review" ]]; then
  usage
fi
[[ "$dry_run" == 0 || "$dry_run" == 1 ]] || usage
[[ "$target" == main || "$target" == legacy ]] || usage

safe_file() {
  [[ -f "$1" && ! -L "$1" && $(stat -c %u -- "$1") == 0 && $(stat -c %a -- "$1") =~ ^(600|640|644)$ ]]
}
[[ $(id -u) == 0 && -d "$qms_root" && $(realpath -- "$qms_root") == "$qms_root" &&
   $(stat -c %u -- "$qms_root") == 0 && $(stat -c %a -- "$qms_root") =~ ^(700|750|755)$ ]] || fail 'Unsafe QMS directory or user'
if [[ -L "$lock_file" || ( -e "$lock_file" && ( ! -f "$lock_file" || $(stat -c %u -- "$lock_file") != 0 ) ) ]]; then
  fail 'Unsafe deployment lock'
fi
if [[ ${1:-} == --lock-held ]]; then
  [[ /dev/fd/9 -ef "$lock_file" ]] && flock -n 9 || fail 'Missing inherited deployment lock'
else
  exec 9<>"$lock_file"
  flock -w 600 9 || fail 'Another deployment holds the lock'
fi
local_engine || fail 'Cannot establish a local Docker context'
if [[ "$dry_run" == 0 && -z "$review" ]]; then
  if ! safe_file "$receipt" || ! grep -qxE '[a-f0-9]{64}' "$receipt"; then
    warn 'Initial review required, preview only'
    dry_run=1
  fi
fi

declare -A disk_free=() disk_paths=()
space() { df -B1 --output=avail -- "$1" | tail -n 1 | tr -d '[:space:]'; }
docker_root=$(docker info --format '{{.DockerRootDir}}')
[[ "$docker_root" == /* && -d "$docker_root" ]] || fail 'Docker data directory is not accessible locally'
for path in "$qms_root" "$docker_root"; do
  fs=$(stat -c %d -- "$path")
  [[ -z ${disk_paths[$fs]:-} ]] || continue
  disk_paths[$fs]=$path
  disk_free[$fs]=$(space "$path")
  [[ ${disk_free[$fs]} =~ ^[0-9]+$ ]] || fail 'Invalid free space reading'
  echo "Disk $path before_bytes=${disk_free[$fs]}"
done

declare -A runtime=() used=() retained=() ids=() names=() records=() candidates=()
declare -a order=() cache=()
kept=0
status=0
removed=0
cache_removed=0
skip_count=0

read_containers() {
  local listed details image_id ref count=0
  local -a containers
  listed=$(docker container ls --all --quiet --no-trunc) || return 1
  [[ -n "$listed" ]] || return 0
  mapfile -t containers <<< "$listed"
  details=$(docker container inspect --format '{{.Image}}|{{.Config.Image}}' "${containers[@]}") || return 1
  while IFS='|' read -r image_id ref; do
    [[ "$image_id" =~ ^$id_pattern$ && -n "$ref" ]] || return 1
    used[$image_id]=1
    ((count+=1))
    if [[ "$ref" =~ ^((docker\.io/)?library/)?qms2-foundation-(api|web):($sha_pattern)$ ]]; then
      runtime[${BASH_REMATCH[4]}]=1
    fi
  done <<< "$details"
  (( count == ${#containers[@]} ))
}

# Success order belongs to this host. Build time never attests a healthy release.
current=
if [[ -e "$history" || -L "$history" ]]; then
  safe_file "$history" || fail 'Unsafe deployment history'
  while read -r sha api web extra; do
    [[ "$sha" =~ ^$sha_pattern$ && "$api" =~ ^$id_pattern$ && "$web" =~ ^$id_pattern$ && -z "$extra" ]] || fail 'Invalid success record'
    order+=("$sha")
    records[qms2-foundation-api:$sha]=$api
    records[qms2-foundation-web:$sha]=$web
    current=$sha
  done < "$history"
fi
marker=$qms_root/deployed-sha
if [[ -e "$marker" || -L "$marker" ]]; then
  safe_file "$marker" && deployed=$(cat -- "$marker") && [[ "$deployed" =~ ^$sha_pattern$ ]] || fail 'Invalid deployed SHA'
  runtime[$deployed]=1
elif [[ "$target" == main ]]; then
  fail 'Missing deployed SHA on main'
fi
if [[ -e "$qms_root/migration-started-sha" || -L "$qms_root/migration-started-sha" ]]; then
  fail 'Unresolved migration, storage cleanup skipped'
fi
read_containers || fail 'Could not inspect all containers'
inventory=$(docker image ls --no-trunc --format '{{.Repository}}|{{.Tag}}|{{.ID}}')
while IFS='|' read -r repo sha image_id; do
  [[ -n "$repo" ]] || continue
  [[ "$image_id" =~ ^$id_pattern$ ]] || fail 'Incomplete image inventory'
  names[$image_id]=$((${names[$image_id]:-0}+1))
  if [[ "$repo" == '<none>' && "$sha" == '<none>' ]]; then
    ids[$image_id]=$image_id
  elif [[ "$repo" =~ ^qms2-foundation-(api|web)$ && "$sha" =~ ^$sha_pattern$ ]]; then
    ids[$repo:$sha]=$image_id
  fi
done <<< "$inventory"

# Only a human-verified older history can bootstrap an existing host. Never infer
# prior success from a tag, timestamp or a complete but otherwise unverified pair.
bootstrap=()
if (( ${#verified[@]} )); then
  [[ ! -e "$receipt" && ! -L "$receipt" ]] || fail 'History import is for initial review only'
  for sha in "${verified[@]}"; do
    [[ "$sha" =~ ^$sha_pattern$ ]] || usage
    api=qms2-foundation-api:$sha
    web=qms2-foundation-web:$sha
    [[ -v ids[$api] && -v ids[$web] && ! -v records[$api] ]] || fail "Missing or duplicate historical pair $sha"
    records[$api]=${ids[$api]}
    records[$web]=${ids[$web]}
    bootstrap+=("$sha ${ids[$api]} ${ids[$web]}")
    echo "Verified history $sha ${ids[$api]} ${ids[$web]}"
  done
  order=("${verified[@]}" "${order[@]}")
  current=${order[-1]}
fi
if [[ -n "$current" ]]; then runtime[$current]=1; fi
for ((i=${#order[@]}-1; i>=0 && kept<3; i--)); do
  sha=${order[i]}
  [[ ! -v runtime[$sha] && ! -v retained[$sha] ]] || continue
  api=qms2-foundation-api:$sha
  web=qms2-foundation-web:$sha
  if [[ ${ids[$api]:-} == "${records[$api]}" && ${ids[$web]:-} == "${records[$web]}" ]]; then
    retained[$sha]=1
    ((kept+=1))
    echo "Retain rollback $sha"
  fi
done
if (( kept < 3 )); then warn "Rollback history $kept/3, retaining all images pending verified history"; fi
echo "Cleanup target=$target sha=${current:-unknown} dry_run=$dry_run"

# Require the original label pair on legacy Compose builds or the new exact QMS labels.
# A dangling digest needs the latter and no remaining tags or repository digests.
# JSON null distinguishes an absent label from "", "<no value>" or a conflicting string.
image_format='{{.Id}}|{{range .RepoTags}}{{.}}{{end}}|{{with (index .Config "Labels")}}{{json (index . "com.docker.compose.project")}}|{{json (index . "com.docker.compose.service")}}|{{json (index . "io.ics-quality.qms.sha")}}|{{json (index . "io.ics-quality.qms.service")}}{{else}}null|null|null|null{{end}}|{{range .RepoDigests}}{{.}}{{end}}'
check_image() {
  local ref=$1 image_id=${ids[$1]} details observed tags project service revision component digests sha
  reason='container image ID'
  [[ ! -v used[$image_id] ]] || return 1
  reason='multiple tags or foreign project'
  [[ ${names[$image_id]} == 1 ]] || return 1
  reason='ownership or identity not established'
  details=$(docker image inspect --format "$image_format" "$ref" 2>/dev/null) || return 1
  [[ "$details" != *$'\n'* && "${details//[^|]/}" == '||||||' ]] || return 1
  IFS='|' read -r observed tags project service revision component digests <<< "$details"
  [[ "$observed" == "$image_id" ]] || return 1
  if [[ "$ref" == "$image_id" ]]; then
    [[ -z "$tags$digests" && ( $component == '"api"' || $component == '"web"' ) && $revision =~ ^\"($sha_pattern)\"$ ]] || return 1
    sha=${BASH_REMATCH[1]}
  else
    sha=${ref#*:}
    [[ "$tags" == "$ref" || "$tags" == "docker.io/library/$ref" ]] || return 1
    local expected=${ref#qms2-foundation-}
    expected=\"${expected%%:*}\"
    if [[ $revision == null && $component == null ]]; then
      [[ $project == '"qms2-foundation"' && $service == "$expected" ]] || return 1
    else
      [[ $revision == \""$sha"\" && $component == "$expected" ]] || return 1
    fi
  fi
  reason='runtime SHA'
  [[ ! -v runtime[$sha] ]] || return 1
  reason='recent successful history'
  [[ ! -v retained[$sha] ]] || return 1
  reason='insufficient rollback evidence'
  (( kept == 3 ))
}
for ref in "${!ids[@]}"; do
  if check_image "$ref"; then
    candidates[$ref]=${ids[$ref]}
    echo "Candidate image $ref ${ids[$ref]}"
  elif [[ "$reason" == 'insufficient rollback evidence' ]]; then
    echo "Pending history $ref ${ids[$ref]}"
    ((skip_count+=1))
  else
    echo "Skip image $ref ($reason)"
    ((skip_count+=1))
  fi
done

collect_cache() {
  local help listing row
  cache=()
  dedicated_builder || return 1
  help=$(docker buildx du --help) || return 1
  if [[ "$help" == *--format* ]]; then
    listing=$(docker buildx du --builder "$builder_name" --format '{{.ID}}|{{.Reclaimable}}') || return 1
  else
    # Buildx 0.27 has no du --format. Query only the verified node's local socket.
    listing=$(docker exec "buildx_buildkit_${builder_name}0" buildctl --addr unix:///run/buildkit/buildkitd.sock \
      du --format '{{range .}}{{.ID}}|{{not .InUse}}{{"\n"}}{{end}}') || return 1
  fi
  [[ -n "$listing" ]] || return 0
  while IFS= read -r row; do
    [[ "$row" =~ ^([a-z0-9]+)\|(true|false)$ ]] || return 1
    if [[ ${BASH_REMATCH[2]} == true ]]; then cache+=("${BASH_REMATCH[1]}"); fi
  done <<< "$listing"
}
if [[ ${QMS_BUILD_FALLBACK:-} == 1 ]] || ! collect_cache; then
  cache=()
  status=1
  warn 'Skipping cache cleanup, isolated QMS builder unavailable'
fi
cache_count=${#cache[@]}
for id in "${cache[@]}"; do echo "Candidate cache $id"; done

# Bind the initial human review to the exact per-host immutable image and cache IDs.
digest=$({
  echo "target=$target current=$current"
  for i in "${!bootstrap[@]}"; do echo "history $i ${bootstrap[i]}"; done
  for sha in "${!retained[@]}"; do echo "rollback $sha ${records[qms2-foundation-api:$sha]} ${records[qms2-foundation-web:$sha]}"; done
  for ref in "${!candidates[@]}"; do echo "image $ref ${candidates[$ref]}"; done
  for id in "${cache[@]}"; do echo "cache $id"; done
} | sort | sha256sum | cut -d ' ' -f 1)
echo "review_sha256=$digest"
[[ -z "$review" || "$review" == "$digest" ]] || fail 'Inventory changed, review the new candidates before applying'

if [[ "$dry_run" == 0 ]]; then
  if [[ -n "$review" ]]; then
    (( status == 0 )) || fail 'Incomplete cache inventory for first cleanup'
    (( kept == 3 )) || fail 'Insufficient rollback evidence for first cleanup'
    if (( ${#bootstrap[@]} )); then
      imported=$(mktemp "$qms_root/.history.XXXXXXXX")
      trap 'rm -f -- "$imported"' EXIT
      printf '%s\n' "${bootstrap[@]}" > "$imported"
      if [[ -e "$history" ]]; then cat -- "$history" >> "$imported"; fi
      mv -T -- "$imported" "$history"
      trap - EXIT
    fi
  fi
  for ref in "${!candidates[@]}"; do
    if ! read_containers || ! check_image "$ref"; then
      warn "References changed or inaccessible, skipping $ref"
      status=1
      ((skip_count+=1))
    elif docker image rm --no-prune "$ref" >/dev/null 2>&1; then
      echo "Removed image $ref"
      ((removed+=1))
    else
      warn "Could not remove $ref"
      status=1
    fi
  done
  if (( cache_count )); then
    filter=$(IFS='|'; echo "id~=^(${cache[*]})$")
    selected=("${cache[@]}")
    if dedicated_builder && docker buildx prune --builder "$builder_name" --force --filter "$filter" && collect_cache; then
      for id in "${selected[@]}"; do
        if [[ " ${cache[*]} " != *" $id "* ]]; then ((cache_removed+=1)); fi
      done
    else
      warn 'Could not clean or remeasure QMS cache'
      status=1
    fi
  fi
  if [[ -n "$review" && ! -e "$receipt" && ! -L "$receipt" && "$status" == 0 ]]; then
    (umask 077; set -o noclobber; echo "$digest" > "$receipt")
  fi
fi
printf 'image_candidates=%d images_removed=%d cache_candidates=%d cache_removed=%d skipped=%d\n' \
  "${#candidates[@]}" "$removed" "$cache_count" "$cache_removed" "$skip_count"
for fs in "${!disk_paths[@]}"; do
  path=${disk_paths[$fs]}
  after=$(space "$path")
  [[ "$after" =~ ^[0-9]+$ ]] || fail 'Invalid space after cleanup'
  echo "Disk $path net_free_bytes=$((after - disk_free[$fs])) remaining_bytes=$after"
done
exit "$status"
