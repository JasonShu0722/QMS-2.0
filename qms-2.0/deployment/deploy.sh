#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: deploy.sh <validated main commit SHA>' >&2
  exit 2
fi

sha=$1
repo=/opt/qms2/repo/QMS-2.0
app=$repo/qms-2.0
env_file=/opt/qms2/secrets/qms.env
target=${QMS_DEPLOY_TARGET:-legacy}
case "$target" in
  legacy) export QMS_DEPLOY_SITE_HOST=qms.bigshuaibee.cn ;;
  main) export QMS_DEPLOY_SITE_HOST=qms.ics-quality.com ;;
  *) echo 'Unknown QMS deployment target' >&2; exit 2 ;;
esac

fetch_main() {
  local refspec='+refs/heads/main:refs/remotes/origin/main'
  local ssh_url='git@github.com:JasonShu0722/QMS-2.0.git'
  local ssh_command='ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10'
  local origin configured_ssh
  if GIT_TERMINAL_PROMPT=0 git -C "$repo" -c credential.helper= -c http.lowSpeedLimit=1 -c http.lowSpeedTime=20 \
    fetch --no-tags 'https://github.com/JasonShu0722/QMS-2.0.git' "$refspec" </dev/null; then
    return 0
  fi
  echo "HTTPS fetch failed for $target, trying the SSH deploy key" >&2
  if [[ "$target" == main ]]; then
    ssh_command+=' -i /root/.ssh/qms-repo-main -o IdentitiesOnly=yes'
  else
    origin=$(git -C "$repo" remote get-url origin) || return 1
    if [[ "$origin" == git@*:JasonShu0722/QMS-2.0.git || "$origin" == ssh://git@*/JasonShu0722/QMS-2.0.git ]]; then
      ssh_url=$origin
    fi
    configured_ssh=$(git -C "$repo" config --get core.sshCommand) || configured_ssh=ssh
    case "$configured_ssh" in
      ''|ssh|/usr/bin/ssh) ;;
      'ssh '*|'/usr/bin/ssh '*) ssh_command+=" ${configured_ssh#* }" ;;
      *) echo 'Legacy core.sshCommand must use OpenSSH with optional arguments' >&2; return 1 ;;
    esac
  fi
  GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="$ssh_command" git -C "$repo" fetch --no-tags "$ssh_url" "$refspec" </dev/null
}

exec 9>/opt/qms2/deploy.lock
flock -w 600 9 || { echo 'Another deployment holds the lock' >&2; exit 1; }

if [[ "$target" == main && ( -e /opt/qms2/migration-started-sha || -L /opt/qms2/migration-started-sha ) ]]; then
  echo 'Unresolved migration marker; inspect the previous migration before deploying' >&2
  exit 1
fi
test -f "$env_file"
test "$(git -C "$repo" branch --show-current)" = main
if [[ -n $(git -C "$repo" status --porcelain --untracked-files=normal) ]]; then
  echo 'Deployment checkout has local changes; reconcile them before enabling CD' >&2
  exit 1
fi

fetch_main
tip=$(git -C "$repo" rev-parse refs/remotes/origin/main)
if [[ "$tip" != "$sha" ]]; then
  echo "Skipping superseded CI commit $sha; current origin/main is $tip"
  exit 0
fi

previous_sha=
if [[ -f /opt/qms2/deployed-sha ]]; then
  read -r previous_sha </opt/qms2/deployed-sha
  [[ "$previous_sha" =~ ^[0-9a-f]{40}$ ]]
fi
deployment_phase=pre-migration
compose_files=(deployment/docker-compose.foundation.yml deployment/docker-compose.production.yml deployment/docker-compose.scanning.yml)
compose=(docker compose --project-name qms2-foundation --env-file "$env_file")
for compose_file in "${compose_files[@]}"; do
  compose+=(-f "$app/$compose_file")
done
export QMS_IMAGE_TAG=$sha

verify_application() {
  local worker_id worker_ready=false attempt worker_state worker_started_at worker_logs path url status live_html expected_html
  worker_id=$("$@" ps -q worker) || return 1
  test -n "$worker_id" || return 1
  for attempt in {1..60}; do
    worker_state=$(docker inspect --format '{{.State.Status}}|{{.State.StartedAt}}' "$worker_id") || return 1
    if [[ "$worker_state" == running\|* ]]; then
      worker_started_at=${worker_state#*|}
      if worker_logs=$(docker logs --since "$worker_started_at" "$worker_id" 2>&1) &&
         grep -Fxq QMS_WORKER_READY <<< "$worker_logs" &&
         [[ $(docker inspect --format '{{.State.Status}}|{{.State.StartedAt}}' "$worker_id") == "$worker_state" ]]; then
        worker_ready=true
        break
      fi
    fi
    sleep 2
  done
  if [[ "$worker_ready" != true ]]; then
    echo 'Worker did not report QMS_WORKER_READY within 120 seconds' >&2
    return 1
  fi

  for path in /login /api/v1/openapi.json; do
    url="https://$QMS_DEPLOY_SITE_HOST$path"
    status=$(curl --fail --silent --show-error --retry 8 --retry-all-errors \
      --retry-delay 3 --max-time 20 --output /dev/null --write-out '%{http_code}' "$url") || return 1
    if [[ "$status" != 200 ]]; then
      echo "$url returned HTTP $status, expected 200" >&2
      return 1
    fi
  done
  live_html=$(curl --fail --silent --show-error --retry 3 --retry-all-errors --retry-delay 2 --max-time 20 \
    "https://$QMS_DEPLOY_SITE_HOST/login") || return 1
  expected_html=$(cat "$work_directory/expected-index.html") || return 1
  if [[ -z "$expected_html" || "$live_html" != "$expected_html" ]]; then
    echo 'Production login HTML differs from the selected candidate' >&2
    return 1
  fi
  echo "Production HTML matches candidate (CDN=$QMS_WEB_CDN_ENABLED)"
}

cleanup_candidate() {
  local result=$1
  rm -f -- "$work_directory/marker" "$work_directory/migration"
  if [[ -n ${candidate_container:-} ]]; then docker rm "$candidate_container" >/dev/null 2>&1 || :; fi
  rm -f -- "$work_directory/cdn-manifest.json" "$work_directory/expected-index.html"
  if [[ -d "$work_directory/cdn-dist" ]]; then rm -rf -- "$work_directory/cdn-dist"; fi
  if [[ -d "$work_directory/web-assets" ]]; then rm -rf -- "$work_directory/web-assets"; fi
  rmdir -- "$work_directory" || :
  exit "$result"
}

finish_deployment() {
  local result=$1
  if (( result != 0 )); then
    echo "Deployment failed: target=$sha phase=$deployment_phase last_successful=${previous_sha:-unknown} exit=$result" >&2
    if [[ -e /opt/qms2/migration-started-sha ]]; then
      local migration_sha
      read -r migration_sha </opt/qms2/migration-started-sha || migration_sha=unknown
      if [[ ! "$migration_sha" =~ ^[0-9a-f]{40}$ ]]; then migration_sha=unknown; fi
      echo "Automatic rollback disabled: migration $migration_sha started and its effects must be verified" >&2
    fi
    "${compose[@]}" ps --all postgres rustfs clamav api worker web >&2 || :
  fi
  cleanup_candidate "$result"
}
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$repo" merge --ff-only "$sha"
if [[ $(git -C "$repo" rev-parse HEAD) != "$sha" ]]; then
  echo "Refusing to build: deployment checkout HEAD differs from validated SHA $sha" >&2
  exit 1
fi
cd "$app"

"${compose[@]}" config --quiet
if [[ "$target" == main ]]; then
  public_url=$("${compose[@]}" config --environment | sed -n 's/^QMS_PUBLIC_BASE_URL=//p')
  if [[ "${public_url%/}" != "https://$QMS_DEPLOY_SITE_HOST" ]]; then
    echo "Set QMS_PUBLIC_BASE_URL=https://$QMS_DEPLOY_SITE_HOST in $env_file" >&2
    exit 1
  fi
fi
docker_root=$(docker info --format '{{.DockerRootDir}}')
minimum_free_bytes=$((10 * 1024 ** 3))
for storage in "$docker_root" /opt/qms2; do
  if ! available=$(df -B1 --output=avail -- "$storage" | tail -n 1 | tr -d '[:space:]') ||
     [[ ! "$available" =~ ^[0-9]+$ ]] || (( available < minimum_free_bytes )); then
    echo "Insufficient deployment disk space: $storage available=${available:-unknown} required=$minimum_free_bytes bytes" >&2
    DRY_RUN=1 bash deployment/deploy-cleanup.sh --lock-held </dev/null || :
    exit 1
  elif (( available < 20 * 1024 ** 3 )); then
    echo "::warning::Less than 20 GiB free on $target $storage ($available bytes)" >&2
  fi
done
source deployment/deploy-builder.sh
export QMS_DEPLOY_TARGET=$target
ledger=/opt/qms2/successful-images
last_success=
if [[ -s "$ledger" && -f "$ledger" && ! -L "$ledger" ]]; then
  read -r last_success last_api last_web < <(tail -n 1 -- "$ledger")
fi
if [[ "$sha" != "$previous_sha" && "$sha" != "$last_success" ]]; then
  if ! { prepare_builder &&
         "${compose[@]}" build --builder "$builder_name" api &&
         "${compose[@]}" build --builder "$builder_name" web; } </dev/null; then
    echo '::warning::QMS dedicated build unavailable, retrying standard Compose build with cache cleanup disabled' >&2
    export QMS_BUILD_FALLBACK=1
    "${compose[@]}" build api </dev/null
    "${compose[@]}" build web </dev/null
  fi
fi
docker image inspect "qms2-foundation-api:$sha" "qms2-foundation-web:$sha" >/dev/null
api_id=$(docker image inspect --format '{{.Id}}' "qms2-foundation-api:$sha")
web_id=$(docker image inspect --format '{{.Id}}' "qms2-foundation-web:$sha")
[[ "$api_id" =~ ^sha256:[a-f0-9]{64}$ && "$web_id" =~ ^sha256:[a-f0-9]{64}$ ]]
if [[ "$sha" == "$last_success" && ( "$api_id" != "$last_api" || "$web_id" != "$last_web" ) ]]; then
  echo "Refusing to reuse $sha because successful image IDs changed" >&2
  exit 1
fi

record_and_clean() {
  if [[ -L "$ledger" || ( -e "$ledger" && ! -f "$ledger" ) ]] ||
     [[ $(docker image inspect --format '{{.Id}}' "qms2-foundation-api:$sha") != "$api_id" ||
        $(docker image inspect --format '{{.Id}}' "qms2-foundation-web:$sha") != "$web_id" ]] ||
     ! (umask 077; printf '%s %s %s\n' "$sha" "$api_id" "$web_id" >> "$ledger"); then
    echo "::warning::Unable to record $target success, storage cleanup skipped for $sha" >&2
    return 0
  fi
  if ! bash deployment/deploy-cleanup.sh --lock-held </dev/null; then
    echo "::warning::Storage cleanup failed on $target, successful SHA $sha retained" >&2
  fi
}

# A newer main commit must pass its own CI before it can reach production.
fetch_main
tip=$(git -C "$repo" rev-parse refs/remotes/origin/main)
if [[ "$tip" != "$sha" ]]; then
  echo "Skipping superseded build $sha; current origin/main is $tip"
  exit 0
fi

if [[ "$target" == legacy ]]; then
  echo "Standby images prepared: $sha"
  record_and_clean
  exit 0
fi

work_directory=$(mktemp -d /opt/qms2/.deploy.XXXXXXXX)
trap 'cleanup_candidate $?' EXIT
export QMS_WEB_CDN_ENABLED=0
candidate_container=$(docker create "qms2-foundation-web:$sha")
[[ -n "$candidate_container" ]]
cdn_credentials=/opt/qms2/secrets/cdn-assets.env
selected_index=/usr/share/nginx/html/index.html
if [[ -e "$cdn_credentials" || -L "$cdn_credentials" ]]; then
  [[ -f "$cdn_credentials" && ! -L "$cdn_credentials" ]]
  [[ $(stat -c '%u:%a' -- "$cdn_credentials") == 0:600 ]]
  deployment_phase=cdn-assets
  docker cp "$candidate_container:/usr/share/nginx/html" "$work_directory/cdn-dist"
  docker cp "$candidate_container:/opt/qms-web-cdn/manifest.json" "$work_directory/cdn-manifest.json"
  docker run --rm --env-file "$cdn_credentials" --entrypoint node \
    --mount "type=bind,src=$work_directory/cdn-dist,dst=/candidate/dist,readonly" \
    --mount "type=bind,src=$work_directory/cdn-manifest.json,dst=/candidate/manifest.json,readonly" \
    --mount "type=bind,src=$app/deployment,dst=/publisher,readonly" \
    "qms2-foundation-api:$sha" /publisher/cdn-web.mjs publish /candidate/dist /candidate/manifest.json </dev/null
  selected_index=/opt/qms-web-cdn/index.html
  export QMS_WEB_CDN_ENABLED=1
  fetch_main
  if [[ $(git -C "$repo" rev-parse refs/remotes/origin/main) != "$sha" ]]; then
    echo "Skipping superseded CDN build $sha"
    exit 0
  fi
else
  echo 'Static CDN not configured; retaining same-origin Web assets'
fi
docker cp "$candidate_container:$selected_index" "$work_directory/expected-index.html"
docker rm "$candidate_container" >/dev/null
candidate_container=

web_container=$("${compose[@]}" ps --all -q web)
if [[ -n "$web_container" ]]; then
  deployment_phase=web-history
  history=/opt/qms2/web-history
  [[ "$web_container" != *$'\n'* && ! -L "$history" && ! -L "$history/assets" ]]
  install -d -m 0755 -- "$history" "$history/assets"
  [[ $(stat -c '%u:%a' -- "$history") == 0:755 && $(stat -c '%u:%a' -- "$history/assets") == 0:755 ]]
  docker cp "$web_container:/usr/share/nginx/html/assets" "$work_directory/web-assets"
  for asset_file in "$work_directory"/web-assets/*; do
    asset_name=${asset_file##*/}
    [[ "$asset_name" =~ ^[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(js|css)$ ]] || continue
    [[ -f "$asset_file" && ! -L "$asset_file" ]]
    destination="$history/assets/$asset_name"
    [[ ! -L "$destination" ]]
    if [[ -e "$destination" ]]; then
      cmp -- "$asset_file" "$destination"
    else
      install -m 0644 -- "$asset_file" "$history/assets/.incoming"
      mv -T -- "$history/assets/.incoming" "$destination"
    fi
  done
fi

backup_environment=$(systemctl show qms-pg-backup.service --property=Environment --value)
if [[ ! "$backup_environment" =~ (^|[[:space:]])QMS_BACKUP_DATABASE=(qms_cutover_[a-f0-9]{32})($|[[:space:]]) ]]; then
  echo 'Main deployment requires the approved cutover database in qms-pg-backup.service' >&2
  exit 1
fi
deployment_database=${BASH_REMATCH[2]}
unset backup_environment
api_container=$("${compose[@]}" ps --all -q api)
pg_container=$("${compose[@]}" ps -q postgres)
if [[ -z "$api_container" || "$api_container" == *$'\n'* || -z "$pg_container" || "$pg_container" == *$'\n'* ]]; then
  echo 'Expected one API and one running PostgreSQL container on main' >&2
  exit 1
fi
database_identity_query="SELECT current_database() || '|' || extract(epoch FROM pg_postmaster_start_time())::text WHERE NOT pg_is_in_recovery()"
pg_identity=$(docker exec "$pg_container" sh -ec 'exec psql -XAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' \
  sh "$deployment_database" "$database_identity_query" </dev/null 2>/dev/null) || {
  echo 'Cannot identify the pinned main PostgreSQL database' >&2; exit 1;
}
api_running=$(docker inspect --format '{{.State.Running}}' "$api_container")
case "$api_running" in
  true) api_probe=(docker exec -i "$api_container" node) ;;
  false) api_probe=("${compose[@]}" run --rm --no-deps -T --entrypoint node api) ;;
  *) echo 'Cannot determine the API container state' >&2; exit 1 ;;
esac
verify_api_database() {
  (
    set -e
    "${compose[@]}" config --format json
    if [[ "$api_running" == false ]]; then
      # The stopped service keeps its pinned configuration. Read it without starting the old application.
      docker inspect --format '{{json .Config.Env}}' "$api_container"
    fi
  ) | "${api_probe[@]}" -e '
  const { readFileSync } = require("node:fs");
  const { Client } = require("pg");
  const [database, query, running] = process.argv.slice(1);
  (async () => {
    let input = readFileSync(0, "utf8").trimEnd();
    let existing = process.env.DATABASE_URL;
    if (running === "false") {
      const boundary = input.lastIndexOf("\n");
      const variables = JSON.parse(input.slice(boundary + 1));
      const urls = variables.filter(value => value.startsWith("DATABASE_URL="));
      if (urls.length !== 1) throw new Error();
      existing = urls[0].slice("DATABASE_URL=".length);
      input = input.slice(0, boundary);
    }
    const { services } = JSON.parse(input);
    for (const connectionString of [existing, process.env.DATABASE_URL, services.api.environment.DATABASE_URL, services.worker.environment.DATABASE_URL]) {
      const url = new URL(connectionString);
      if (url.protocol !== "postgresql:" || url.hostname !== "postgres" || url.port !== "5432" ||
          url.pathname !== `/${database}` || url.search || url.hash) throw new Error();
    }
    const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    try {
      await client.connect();
      const { rows } = await client.query({ text: query, rowMode: "array" });
      if (rows.length !== 1) throw new Error();
      process.stdout.write(rows[0][0]);
    } finally { await client.end(); }
  })().catch(() => { process.exitCode = 1; });
' "$deployment_database" "$database_identity_query" "$api_running"
}
if ! api_identity=$(verify_api_database 2>/dev/null) || [[ -z "$pg_identity" || "$api_identity" != "$pg_identity" ]]; then
  echo 'Existing API, candidate Compose and local PostgreSQL do not agree on the pinned main database' >&2
  exit 1
fi
echo "Main database_target_verified=true database=$deployment_database"

scanner_container=$("${compose[@]}" ps -q clamav)
if [[ -z "$scanner_container" || "$scanner_container" == *$'\n'* ]] ||
   [[ $(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$scanner_container") != healthy ]]; then
  echo 'ClamAV must be healthy before the main deployment' >&2
  exit 1
fi

trap 'finish_deployment $?' EXIT

# Migration backup checkpoint: local database snapshot only, not an object/off-site disaster-recovery backup.
(
  [[ $(id -u) == 0 ]]
  umask 077
  for directory in /opt/qms2 /opt/qms2/migration-backups-v1 /opt/qms2/migration-backup-keys-v1; do
    [[ ! -L "$directory" ]]
    [[ -d "$directory" ]] || mkdir -m 700 -- "$directory"
    [[ $(realpath -- "$directory") == "$directory" && $(stat -c %u "$directory") == 0 ]]
    if [[ "$directory" == /opt/qms2 ]]; then
      [[ $(stat -c %a "$directory") =~ ^(700|750|755)$ ]]
    else
      [[ $(stat -c %a "$directory") == 700 ]]
    fi
  done
  sha_directory=/opt/qms2/migration-backups-v1/$sha
  [[ ! -L "$sha_directory" ]]
  [[ -d "$sha_directory" ]] || mkdir -m 700 -- "$sha_directory"
  [[ $(realpath -- "$sha_directory") == "$sha_directory" && $(stat -c %u "$sha_directory") == 0 && $(stat -c %a "$sha_directory") == 700 ]]
  backup=$(mktemp -d "$sha_directory/snapshot.XXXXXXXX")
  [[ "$backup" == "$sha_directory"/snapshot.* && $(realpath -- "$backup") == "$backup" ]]
  key=/opt/qms2/migration-backup-keys-v1/$sha.${backup##*/}.key
  # Remove only this attempt's two known plaintext files, including on tool failure or interruption.
  trap 'rm -f -- "$backup/database.dump" "$backup/database.verify.dump"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  set -o noclobber
  openssl rand -base64 48 > "$key"
  chmod 600 -- "$key"
  "${compose[@]}" exec -T postgres sh -c 'exec pg_dump --format=custom --username="$POSTGRES_USER" --dbname="$1"' sh "$deployment_database" \
    > "$backup/database.dump" </dev/null 2>/dev/null
  "${compose[@]}" exec -T postgres pg_restore --list < "$backup/database.dump" >/dev/null 2>&1
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -pass "file:$key" \
    -in "$backup/database.dump" -out "$backup/database.dump.enc"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" \
    -in "$backup/database.dump.enc" -out "$backup/database.verify.dump"
  cmp -- "$backup/database.dump" "$backup/database.verify.dump"
  "${compose[@]}" exec -T postgres pg_restore --list < "$backup/database.verify.dump" >/dev/null 2>&1
  sha256sum "$backup/database.dump" | cut -d ' ' -f 1 > "$backup/database.sha256"
  rm -f -- "$backup/database.dump" "$backup/database.verify.dump"
  echo "Pre-migration encrypted database snapshot verified: $sha"
)
# End migration backup checkpoint

# The account onboarding migration exposes disabled imports before the new API starts.
# Stop the old writer only for the release that applies this migration.
account_onboarding_pending=$("${compose[@]}" exec -T postgres sh -c '
  exec psql -XAt --set ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname="$1" -c "$2"
' sh "$deployment_database" "SELECT NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261210113000_batch_accounts_ready_for_appointment' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)" </dev/null)
deployment_phase=migration
printf '%s\n' "$sha" > "$work_directory/migration"
mv -- "$work_directory/migration" /opt/qms2/migration-started-sha
if [[ "$account_onboarding_pending" == t && "$api_running" == true ]]; then
  "${compose[@]}" stop api </dev/null
fi
"${compose[@]}" run --rm --no-deps api node node_modules/prisma/build/index.js migrate deploy </dev/null
deployment_phase=application
"${compose[@]}" up -d --no-deps --no-build --wait --wait-timeout 180 api worker web
verify_application "${compose[@]}"
"${compose[@]}" ps
printf '%s\n' "$sha" > "$work_directory/marker"
mv -- "$work_directory/marker" /opt/qms2/deployed-sha
rm -f -- /opt/qms2/migration-started-sha
record_and_clean
echo "Deployment successful: $sha"
