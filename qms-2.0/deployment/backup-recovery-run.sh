#!/usr/bin/bash
set +x
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_CONFIG DOCKER_TLS_VERIFY DOCKER_CERT_PATH
exec 3>&2 2>/dev/null

stage=usage
work=
cleanup() {
  local status=$?
  if [[ -n "$work" ]]; then
    rm -f -- "$work/original.jsonl" "$work/candidate.json" || :
    rmdir -- "$work" || :
  fi
  if (( status != 0 )); then printf 'qms_backup_recovery=FAIL stage=%s\n' "$stage" >&3; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[[ $# == 2 && ( "$1" == reverify-publish || "$1" == publish-only ) ]]
mode=$1
snapshot=$2
[[ "$snapshot" =~ ^qms-postgres-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pgdump\.gpg$ ]]
stamp="${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]} ${BASH_REMATCH[4]}:${BASH_REMATCH[5]}:${BASH_REMATCH[6]} UTC"

stage=host
[[ $EUID == 0 && $(hostname -s) == Jason ]]
start=$(date -u -d "$stamp" +%s)
now=$(date -u +%s)
(( start <= now && now - start < 172800 ))
manifests=/opt/qms2/qms-pg-backup-manifests
state=/var/lib/qms-backup-recovery
publisher=/etc/qms-pg-standby-sync
credential=/etc/qms-pg-backup/cos-cam.cred
lock="$state/publisher.lock"
verifier=/usr/local/libexec/qms-backup-recovery/backup-recovery-verify.cjs
docker=(docker --host unix:///var/run/docker.sock)

private_dir() { [[ -d "$1" && ! -L "$1" && -O "$1" && $(stat -c %a -- "$1") == 700 ]]; }
private_file() { [[ -f "$1" && ! -L "$1" && -O "$1" && $(stat -c %a -- "$1") == 600 ]]; }
manifest_file() { private_file "$1" && [[ -s "$1" ]] && (( $(stat -c %s -- "$1") <= 4096 )); }
decrypt() { timeout 15s systemd-creds decrypt --name=cos-cam "$credential" -; }

stage=installation
private_dir "$manifests"
private_dir "$state"
private_dir "$publisher"
private_dir "${verifier%/*}"
private_file "$lock"
private_file "$verifier"
private_file "$publisher/sync.cjs"
private_file "$publisher/run.sh"
private_file "$credential"
(( $(stat -c %s -- "$credential") <= 16384 ))
read -r sha < /opt/qms2/deployed-sha
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
image="qms2-foundation-api:$sha"

stage=backup_lock
backup_lock=/run/lock/qms-pg-daily-backup.lock
if [[ ! -e "$backup_lock" && ! -L "$backup_lock" ]]; then (set -C; : > "$backup_lock") || :; fi
private_file "$backup_lock"
exec 9<>"$backup_lock"
flock -n 9
stage=approved_database
environment=$(timeout 15s systemctl show qms-pg-backup.service --property=Environment --value)
[[ "$environment" =~ (^|[[:space:]])QMS_BACKUP_DATABASE=qms_cutover_692391a7f720463a98bc41c8663562be($|[[:space:]]) ]]

stage=publisher_coordination
entry=$(timeout 15s systemctl show qms-pg-standby-sync.service --property=ExecStart --value)
[[ "$entry" == '{ path=/usr/bin/flock ; argv[]=/usr/bin/flock -n -F -E 75 /var/lib/qms-backup-recovery/publisher.lock /usr/bin/bash /etc/qms-pg-standby-sync/run.sh publish ; '* &&
  "$entry" != *'} ; {'* ]]

stage=manifest
pending="$manifests/$snapshot.pending.json"
approved="$manifests/$snapshot.cos.json"
proof="$state/$snapshot.verified.json"
source=$pending
operation=$mode
if [[ "$mode" == publish-only && ! -e "$pending" && ! -L "$pending" ]]; then
  source=$approved
  operation=publish-approved
fi
manifest_file "$source"
if [[ "$operation" == publish-only ]]; then
  stage=local_proof
  manifest_file "$proof"
fi

stage=original_evidence
work=$(mktemp -d -- "$state/.work.XXXXXXXX")
(ulimit -f 128; timeout 15s journalctl -u qms-pg-backup.service --since "@$start" --until "@$((start + 7200))" \
  --no-pager --output=json --output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID --reverse --lines=128 \
  --grep '^qms_daily_(pending_manifest=|backup_manifest=|cos_operation=FAIL |production_backup=PASS)' | tac > "$work/original.jsonl")

options=(--rm -i --pull=never --user 0:0 --read-only --cap-drop ALL --security-opt no-new-privileges
  --memory 320m --cpus 0.75 --env NODE_PATH=/app/apps/api/node_modules)
validate=("${options[@]}" --mount "type=bind,src=$verifier,dst=/run/backup-recovery-verify.cjs,readonly"
  --mount "type=bind,src=$source,dst=/manifest.json,readonly"
  --mount "type=bind,src=$work/original.jsonl,dst=/original.jsonl,readonly")
if [[ "$operation" == publish-only ]]; then
  validate+=(--mount "type=bind,src=$proof,dst=/proof.json,readonly")
fi
validate+=(--entrypoint node "$image" /run/backup-recovery-verify.cjs "$operation" "$snapshot")
stage=validation
if [[ "$operation" == reverify-publish ]]; then
  result=$(decrypt | timeout --kill-after=15s 24m "${docker[@]}" run "${validate[@]}") || result_status=$?
else
  result=$(timeout --kill-after=15s 90s "${docker[@]}" run --network none "${validate[@]}" </dev/null) || result_status=$?
fi
if [[ ${result_status:-0} != 0 ]]; then
  case "$result" in
    manifest|original_evidence|local_proof|credentials|verifier_fixed_get|writer_get_denied|verifier_put_denied) stage=$result ;;
  esac
  exit 1
fi
[[ -n "$result" && ${#result} -le 4095 ]]
printf '%s\n' "$result" > "$work/candidate.json"
candidate="$work/candidate.json"
if [[ "$operation" == reverify-publish ]]; then
  stage=save_proof
  mv -T -- "$candidate" "$proof"
  candidate=$proof
fi

stage=publish
published=$(decrypt | timeout --kill-after=15s 3m "${docker[@]}" run "${options[@]}" \
  --mount "type=bind,src=$publisher/sync.cjs,dst=/run/sync.cjs,readonly" \
  --mount "type=bind,src=$candidate,dst=/manifests/$snapshot.cos.json,readonly" \
  --mount "type=bind,src=$lock,dst=/publisher.lock,readonly" \
  --entrypoint /usr/bin/flock "$image" -n -F -E 75 /publisher.lock node /run/sync.cjs publish "$snapshot.cos.json" 2>&1) || publish_status=$?
case "${publish_status:-0}" in
  0) [[ $'\n'"$published"$'\n' == *$'\n'"qms_standby_manifest_publish=PASS snapshot=$snapshot"$'\n'* ]] ;;
  75) stage=publisher_busy; exit 1 ;;
  *) if [[ "$published" == *'qms_standby_publish=FAIL stage=compare_pointer'* ]]; then stage=compare_pointer; fi; exit 1 ;;
esac

stage=reporting
marker="qms_backup_recovery=PASS mode=$mode snapshot=$snapshot"
printf '%s\n' "$marker" | timeout 15s systemd-cat --identifier=qms-backup-recovery
printf '%s\n' "$marker"
