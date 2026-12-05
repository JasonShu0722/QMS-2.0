#!/usr/bin/bash
set -euo pipefail

[[ -f /.dockerenv ]]
if [[ ${1:-} == real-systemd ]]; then
  [[ $(hostname -s) == Jason && $(cat /proc/1/comm) == systemd ]]
  major=${2:-255}
  [[ $# -le 2 && $major =~ ^[0-9]+$ ]]
  version=$(systemctl --version | sed -n '1p')
  printf '%s\n' "$version"
  [[ $version == "systemd $major "* ]]
else
  [[ $# == 0 && $(hostname -s) == qms-entry-test && ! -e /run/systemd/system ]]
fi
root=/etc/systemd/system
backup=qms-pg-backup.service
timer=qms-pg-backup.timer
manual=qms-pg-backup-manual.service
dropin="$root/$backup.d/40-qms-backup-entry.conf"
installer=/fixture/backup-monitoring-entry.sh
[[ ! -e "$root/$backup" && ! -e "$root/$timer" && ! -e "$root/$manual" && ! -e /etc/qms-pg-backup ]]
mkdir -p "$root" /etc/qms-pg-backup /run/lock
chmod 700 /etc/qms-pg-backup
cat > "$root/$backup" <<'UNIT'
[Unit]
Description=QMS PostgreSQL encrypted backup to COS
Wants=network-online.target
Requires=docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
UMask=0077
LoadCredentialEncrypted=cos-cam:/etc/qms-pg-backup/cos-cam.cred
ExecStart=/usr/bin/bash /etc/qms-pg-backup/backup.sh
TimeoutStartSec=90min
Environment=QMS_BACKUP_DATABASE=qms_cutover_692391a7f720463a98bc41c8663562be
UNIT
cat > "$root/$timer" <<'UNIT'
[Unit]
Description=Run QMS PostgreSQL backup daily at 03:00 China time

[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Shanghai
Persistent=true
AccuracySec=1s

[Install]
WantedBy=timers.target
UNIT
cp "$root/$backup" /tmp/expected-backup
cp "$root/$timer" /tmp/expected-timer
ln -s "$root/$timer" /tmp/timer-link
install -m 600 /dev/null /etc/qms-pg-backup/cos-cam.cred
printf '%s\n' 'exit 98' '    exec 9>/run/lock/qms-pg-daily-backup.lock' '    flock -n 9' > /etc/qms-pg-backup/backup.sh
chmod 600 /etc/qms-pg-backup/backup.sh

if [[ ${1:-} == real-systemd ]]; then
  cat > /etc/qms-pg-backup/backup.sh <<'SH'
set -euo pipefail
    exec 9>/run/lock/qms-pg-daily-backup.lock
    flock -n 9
[[ $QMS_BACKUP_DATABASE == qms_cutover_692391a7f720463a98bc41c8663562be ]] || exit 91
[[ $(cat "$CREDENTIALS_DIRECTORY/cos-cam") == synthetic-fixture ]] || exit 92
echo 'qms_entry_fixture_backup_ran=yes'
[[ ! -e /run/qms-entry-fixture-fail ]] || exit 42
echo 'qms_daily_backup_manifest=/opt/qms2/qms-pg-backup-manifests/qms-postgres-20261205T000000Z-00000000-0000-0000-0000-000000000001.pgdump.gpg.cos.json'
SH
  rm /etc/qms-pg-backup/cos-cam.cred
  printf synthetic-fixture | systemd-creds encrypt --name=cos-cam --with-key=host - /etc/qms-pg-backup/cos-cam.cred
  chmod 600 /etc/qms-pg-backup/cos-cam.cred
  printf '[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/bin/true\n' > "$root/docker.service"
  systemctl daemon-reload
  systemctl enable --now "$timer"
  before=$(systemctl show -p LastTriggerUSec -p NextElapseUSecRealtime "$timer")
  check_timer_links() {
    local timer_link service_link
    timer_link=$(systemctl show --property=Unit "$timer")
    service_link=$(systemctl show --property=TriggeredBy "$backup")
    printf '%s\n%s\n' "$timer_link" "$service_link"
    [[ $timer_link == "Unit=$backup" && $service_link == "TriggeredBy=$timer" ]]
  }
  check_timer_links
  bash "$installer" check
  bash "$installer" install
  check_timer_links
  [[ $(systemctl show -p LastTriggerUSec -p NextElapseUSecRealtime "$timer") == "$before" ]]
  [[ $(systemctl show --property=RefuseManualStart "$backup") == RefuseManualStart=yes ]]
  if systemctl start "$backup"; then exit 1; fi
  if ! systemctl start "$manual"; then
    journalctl --no-pager -u "$manual" -n 20 >&2
    exit 1
  fi
  journalctl --sync
  journalctl --no-pager -u "$manual" -o cat | grep -Fxq 'qms_entry_fixture_backup_ran=yes'
  if journalctl --no-pager -u "$manual" -o cat | grep -Fxq 'qms_daily_backup_entry=scheduled-v1'; then exit 1; fi
  publisher_input() {
    journalctl -u "$1" --since '48 hours ago' --no-pager -o cat --grep '^qms_daily_backup_manifest=' | tail -n 1
  }
  manual_manifest=$(publisher_input "$manual")
  [[ $manual_manifest == 'qms_daily_backup_manifest=/opt/qms2/qms-pg-backup-manifests/qms-postgres-20261205T000000Z-00000000-0000-0000-0000-000000000001.pgdump.gpg.cos.json' ]]
  [[ -z $(publisher_input "$backup") ]]
  bash "$installer" rollback
  check_timer_links
  [[ $(systemctl show -p LastTriggerUSec -p NextElapseUSecRealtime "$timer") == "$before" ]]
  cmp "$root/$backup" /tmp/expected-backup
  cmp "$root/$timer" /tmp/expected-timer
  bash "$installer" install
  cat > "$root/qms-entry-fixture.timer" <<'UNIT'
[Timer]
OnActiveSec=1s
AccuracySec=1ms
RemainAfterElapse=no
Unit=qms-pg-backup.service
UNIT
  systemctl daemon-reload
  run_timed_backup() {
    local expected=$1 prior=$2 state chosen check
    systemctl start qms-entry-fixture.timer
    for ((check=0; check<10; check++)); do
      state=$(systemctl show -p ExecMainStartTimestampMonotonic -p ActiveState -p Result "$backup")
      chosen=$(sed -n 's/^ExecMainStartTimestampMonotonic=//p' <<< "$state")
      if (( chosen > prior )) && grep -Fxq "Result=$expected" <<< "$state" &&
        grep -Eq '^ActiveState=(inactive|failed)$' <<< "$state"; then return 0; fi
      sleep 1
    done
    printf '%s\n' "$state" >&2
    return 1
  }
  run_timed_backup success 0
  prior=$(systemctl show --property=ExecMainStartTimestampMonotonic --value "$backup")
  touch /run/qms-entry-fixture-fail
  run_timed_backup exit-code "$prior"
  journalctl --sync
  [[ $(publisher_input "$backup") == "$manual_manifest" ]]
  journalctl --no-pager -o json --output-fields=UNIT,MESSAGE_ID,INVOCATION_ID,JOB_TYPE,UNIT_RESULT,_PID,_UID \
    "UNIT=$backup" _PID=1 _UID=0 > /tmp/qms-entry-manager.jsonl
  journalctl --no-pager -o json --output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID \
    "_SYSTEMD_UNIT=$backup" > /tmp/qms-entry-service.jsonl
  python3 - /tmp/qms-entry-manager.jsonl /tmp/qms-entry-service.jsonl <<'PY'
import json
import re
import sys

with open(sys.argv[1]) as rows:
    manager = [json.loads(row) for row in rows]
with open(sys.argv[2]) as rows:
    service = [json.loads(row) for row in rows]

fields = ('UNIT', 'MESSAGE_ID', 'INVOCATION_ID', 'JOB_TYPE', 'UNIT_RESULT', '_PID', '_UID')
for row in manager:
    print(json.dumps({field: row[field] for field in fields if field in row}), flush=True)

marker = 'qms_daily_backup_entry=scheduled-v1'
markers = [row['_SYSTEMD_INVOCATION_ID'] for row in service if row.get('MESSAGE') == marker]
assert len(markers) == 2 and len(set(markers)) == 2, markers
for invocation, result in zip(markers, ('success', 'exit-code')):
    assert re.fullmatch(r'[0-9a-f]{32}', invocation), invocation
    records = [row for row in manager if row.get('INVOCATION_ID') == invocation]
    assert all(row['UNIT'] == 'qms-pg-backup.service' and row['_PID'] == '1' and row['_UID'] == '0' for row in records), records
    assert any(row.get('MESSAGE_ID') == '7d4958e842da4a758f6c1cdc7b36dcc5' and row.get('JOB_TYPE') == 'start' for row in records), records
    if result == 'success':
        assert any(row.get('MESSAGE_ID') == '7ad2d189f7e94e70a38c781354912448' for row in records), records
    else:
        assert any(row.get('MESSAGE_ID') == 'd9b373ed55a64feb8242e02dbe79a49c' and row.get('UNIT_RESULT') == result for row in records), records
PY
  [[ $(systemctl show -p LastTriggerUSec -p NextElapseUSecRealtime "$timer") == "$before" ]]
  echo "backup-monitoring-entry systemd $major tests PASS"
  exit 0
fi

mv /usr/bin/hostname /usr/bin/hostname.real
cat > /usr/bin/hostname <<'SH'
#!/usr/bin/bash
printf '%s\n' "${TEST_HOST:-Jason}"
SH
mv /usr/bin/date /usr/bin/date.real
cat > /usr/bin/date <<'SH'
#!/usr/bin/bash
if [[ $# == 1 && $1 == +%s ]]; then
  if [[ ${TEST_NEAR:-0} == 1 ]]; then echo 1796496900; else echo 1796450000; fi
else
  exec /usr/bin/date.real "$@"
fi
SH
cat > /usr/bin/systemctl <<'SH'
#!/usr/bin/bash
set -euo pipefail
root=/etc/systemd/system
case $1 in
  --system) shift; [[ $1 == --no-pager ]]; shift ;;
esac
case $1 in
  daemon-reload)
    echo reload >> /tmp/entry-actions
    if [[ ${TEST_FAIL_RELOAD:-0} == 1 && ! -f /tmp/failed-reload ]]; then
      touch /tmp/failed-reload
      exit 1
    fi
    if [[ -f "$root/qms-pg-backup.service.d/40-qms-backup-entry.conf" ]]; then touch /tmp/split-loaded; else rm -f /tmp/split-loaded; fi
    ;;
  show)
    shift; [[ $1 == --all ]]; shift
    requested=${1#--property=}
    shift
    unit=$1
    IFS=, read -ra fields <<< "$requested"
    for field in "${fields[@]}"; do
      value=
      case $field:$unit in
        LoadState:qms-pg-backup-manual.service) value=not-found; if [[ -f /tmp/split-loaded ]]; then value=loaded; fi ;;
        LoadState:*) value=loaded ;;
        FragmentPath:qms-pg-backup-manual.service) if [[ -f /tmp/split-loaded ]]; then value="$root/$unit"; fi ;;
        FragmentPath:*) value="$root/$unit" ;;
        DropInPaths:qms-pg-backup.service)
          if [[ -f /tmp/split-loaded ]]; then value="$root/$unit.d/40-qms-backup-entry.conf"; fi
          if [[ ${TEST_EFFECTIVE_OVERRIDE:-0} == 1 ]]; then value=/run/systemd/system/unknown.conf; fi ;;
        NeedDaemonReload:*) value=${TEST_DIRTY:-no} ;;
        ActiveState:qms-pg-backup.timer) value=active ;;
        ActiveState:qms-pg-backup.service) value=${TEST_BACKUP_ACTIVE:-inactive} ;;
        ActiveState:*) value=inactive ;;
        UnitFileState:qms-pg-backup.timer) value=enabled ;;
        UnitFileState:qms-pg-backup-manual.service) value=static ;;
        RefuseManualStart:qms-pg-backup.service) value=no; if [[ -f /tmp/split-loaded ]]; then value=yes; fi ;;
        RefuseManualStart:*) value=no ;;
        NextElapseUSecRealtime:*) value='Sat 2026-12-05 19:00:00 UTC' ;;
        LastTriggerUSec:*)
          value='Fri 2026-12-04 19:00:00 UTC'
          if [[ ${TEST_CHANGED_TIMER:-0} == 1 && -f /tmp/split-loaded ]]; then value='Sat 2026-12-05 19:00:00 UTC'; fi ;;
        Unit:qms-pg-backup.timer) value=${TEST_TIMER_UNIT:-qms-pg-backup.service} ;;
        TriggeredBy:qms-pg-backup.service) value=${TEST_TRIGGERED_BY:-qms-pg-backup.timer} ;;
        Type:*) value=oneshot ;;
        Environment:*) value=QMS_BACKUP_DATABASE=qms_cutover_692391a7f720463a98bc41c8663562be ;;
        UMask:*) value=0077 ;;
        TimeoutStartUSec:*) value='1h 30min' ;;
        ExecStart:*) value='{ path=/usr/bin/bash ; argv[]=/usr/bin/bash /etc/qms-pg-backup/backup.sh ; ignore_errors=no ; }' ;;
        ExecStartPre:qms-pg-backup.service) if [[ -f /tmp/split-loaded ]]; then value='{ path=/usr/bin/echo ; argv[]=/usr/bin/echo qms_daily_backup_entry=scheduled-v1 ; ignore_errors=no ; }'; fi ;;
        Job:*) value=${TEST_JOB:-} ;;
      esac
      printf '%s=%s\n' "$field" "$value"
    done ;;
  *) printf '%s\n' "$*" >> /tmp/entry-prohibited; exit 2 ;;
esac
SH
cat > /usr/bin/systemd-analyze <<'SH'
#!/usr/bin/bash
if [[ $* == '--system unit-paths' ]]; then printf '%s\n' /etc/systemd/system /run/systemd/system /usr/lib/systemd/system; exit; fi
[[ $1 == verify && $# == 4 && -f $2 && -f $3 && -f $4 ]]
SH
chmod 755 /usr/bin/hostname /usr/bin/date /usr/bin/systemctl /usr/bin/systemd-analyze
for operation in ln mv; do
  mv "/usr/bin/$operation" "/usr/bin/$operation.real"
  cat > "/usr/bin/$operation" <<'SH'
#!/usr/bin/bash
set -euo pipefail
"$0.real" "$@"
dest=${@: -1}
if [[ ${TEST_SIGNAL_DESTINATION:-} == "$dest" || ${TEST_SIGNAL_ORIGINAL:-} == "${dest##*/}" ]]; then kill -TERM "$PPID"; fi
SH
  chmod 755 "/usr/bin/$operation"
done

expect_failure() {
  if "$@"; then echo "Unexpected success" >&2; exit 1; fi
}
unchanged() {
  cmp "$root/$backup" /tmp/expected-backup
  cmp "$root/$timer" /tmp/expected-timer
  [[ $(readlink /tmp/timer-link) == "$root/$timer" && ! -e /tmp/entry-prohibited ]]
}
absent() { [[ ! -e $dropin && ! -e "$root/$manual" && ! -e /tmp/split-loaded ]]; }

expect_failure env TEST_NEAR=1 bash "$installer" install
[[ ! -e /run/lock/qms-pg-backup-install.lock && ! -e /run/lock/qms-pg-daily-backup.lock ]]
bash "$installer" check
[[ ! -e /tmp/entry-actions ]]
for condition in TEST_HOST=Other TEST_BACKUP_ACTIVE=activating TEST_JOB=42 TEST_NEAR=1 TEST_EFFECTIVE_OVERRIDE=1 TEST_DIRTY=yes TEST_TIMER_UNIT=other.service TEST_TRIGGERED_BY=other.timer; do
  expect_failure env "$condition" bash "$installer" install
  absent
done
printf '\n[Service]\nExecStartPost=/usr/bin/false\n' >> "$root/$backup"
expect_failure bash "$installer" install
cp /tmp/expected-backup "$root/$backup"
ln -s /no-such-file "$root/$manual"
expect_failure bash "$installer" install
[[ -L "$root/$manual" ]]
rm "$root/$manual"
mkdir -p /run/systemd/system/qms-pg-.service.d
printf '%s\n' '[Service]' 'ExecStartPost=/usr/bin/false' > /run/systemd/system/qms-pg-.service.d/50-unknown.conf
expect_failure bash "$installer" install
rm /run/systemd/system/qms-pg-.service.d/50-unknown.conf

expect_failure env TEST_CHANGED_TIMER=1 bash "$installer" install
absent
unchanged
for destination in "$root/$manual" "$dropin"; do
  status=0
  env TEST_SIGNAL_DESTINATION="$destination" bash "$installer" install || status=$?
  [[ $status == 143 ]]
  absent
  unchanged
done
expect_failure env TEST_FAIL_RELOAD=1 bash "$installer" install
absent
unchanged
bash "$installer" install
[[ -f /tmp/split-loaded ]]
cmp -s "$dropin" <(printf '[Unit]\nRefuseManualStart=yes\n\n[Service]\nExecStartPre=/usr/bin/echo qms_daily_backup_entry=scheduled-v1\n')
cmp -s "$root/$manual" <(sed 's/Description=QMS PostgreSQL encrypted backup to COS/Description=QMS PostgreSQL encrypted manual backup to COS/' /tmp/expected-backup)
expect_failure bash "$installer" install
touch "$root/$backup.d/unknown.conf"
expect_failure bash "$installer" rollback
[[ -f $dropin && -f "$root/$manual" && -f "$root/$backup.d/unknown.conf" ]]
rm "$root/$backup.d/unknown.conf" /tmp/failed-reload
for original in original-dropin original-manual; do
  status=0
  env TEST_SIGNAL_ORIGINAL="$original" bash "$installer" rollback || status=$?
  [[ $status == 143 && -f /tmp/split-loaded ]]
  cmp -s "$dropin" <(printf '[Unit]\nRefuseManualStart=yes\n\n[Service]\nExecStartPre=/usr/bin/echo qms_daily_backup_entry=scheduled-v1\n')
  cmp -s "$root/$manual" <(sed 's/Description=QMS PostgreSQL encrypted backup to COS/Description=QMS PostgreSQL encrypted manual backup to COS/' /tmp/expected-backup)
  unchanged
done
expect_failure env TEST_FAIL_RELOAD=1 bash "$installer" rollback
[[ -f $dropin && -f "$root/$manual" && -f /tmp/split-loaded ]]
bash "$installer" rollback
absent
unchanged
echo 'backup-monitoring-entry shell tests PASS'
