#!/usr/bin/bash
set +x
set -euo pipefail
shopt -s inherit_errexit
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C TZ=UTC SYSTEMD_COLORS=0
unset SYSTEMD_UNIT_PATH SYSTEMD_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS SYSTEMD_SCOPE SYSTEMD_OFFLINE

stage=preflight
work=
made_directory=no
reload_attempted=no
mode=${1:-}
root=/etc/systemd/system
config=/etc/qms-pg-backup
backup=qms-pg-backup.service
timer=qms-pg-backup.timer
manual=qms-pg-backup-manual.service
dropdir="$root/$backup.d"
dropin="$dropdir/40-qms-backup-entry.conf"
database=qms_cutover_692391a7f720463a98bc41c8663562be

absent() { [[ ! -e "$1" && ! -L "$1" ]]; }
private_file() { [[ -f "$1" && ! -L "$1" && $(stat -c '%u:%a' -- "$1") == 0:600 ]]; }
unit_file() { [[ -f "$1" && ! -L "$1" && $(stat -c '%u:%a' -- "$1") == 0:644 ]]; }
system() { timeout --kill-after=2s 15s systemctl --system --no-pager "$@"; }
show() { system show --all "--property=$2" "$1"; }
has() { grep -Fxq -- "$2" <<< "$1"; }
get() { sed -n "s/^$2=//p" <<< "$1"; }

cleanup() {
  local status=$? restored=yes
  trap - EXIT
  trap '' INT TERM
  if (( status != 0 )); then
    if [[ -n $work && $mode == install ]]; then
      if [[ $dropin -ef "$work/dropin" ]]; then
        rm -- "$dropin" || restored=no
      fi
      if [[ "$root/$manual" -ef "$work/$manual" ]]; then
        rm -- "$root/$manual" || restored=no
      fi
      if [[ $made_directory == yes ]] && ! absent "$dropdir"; then rmdir -- "$dropdir" || restored=no; fi
    elif [[ -n $work && $mode == rollback ]]; then
      if [[ -e $work/original-manual ]]; then ln -T -- "$work/original-manual" "$root/$manual" || restored=no; fi
      if [[ -e $work/original-dropin ]]; then ln -T -- "$work/original-dropin" "$dropin" || restored=no; fi
    fi
    if [[ $reload_attempted == yes ]]; then system daemon-reload || restored=no; fi
    printf 'qms_backup_entry=FAIL stage=%s restored=%s\n' "$stage" "$restored" >&2
  fi
  if [[ -n $work && $restored == yes ]]; then
    rm -f -- "$work/$backup" "$work/$timer" "$work/$manual" "$work/dropin" "$work/original-dropin" "$work/original-manual"
    rmdir -- "$work"
  elif [[ -n $work ]]; then
    printf 'qms_backup_entry_recovery_dir=%s\n' "$work" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[[ $# == 1 && ( $mode == check || $mode == install || $mode == rollback ) && $EUID == 0 && $(hostname -s) == Jason ]]
[[ -d $root && ! -L $root && -d $config && ! -L $config && $(stat -c '%u:%a' -- "$config") == 0:700 ]]
private_file "$config/backup.sh"
private_file "$config/cos-cam.cred"
bash -n "$config/backup.sh"
grep -Fxq '    exec 9>/run/lock/qms-pg-daily-backup.lock' "$config/backup.sh"
grep -Fxq '    flock -n 9' "$config/backup.sh"

prepare_units() {
  work=$(mktemp -d "$root/.qms-backup-entry.XXXXXXXX")
  cat > "$work/$backup" <<UNIT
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
Environment=QMS_BACKUP_DATABASE=$database
UNIT
  cat > "$work/$timer" <<'UNIT'
[Unit]
Description=Run QMS PostgreSQL backup daily at 03:00 China time

[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Shanghai
Persistent=true
AccuracySec=1s

[Install]
WantedBy=timers.target
UNIT
  sed 's/^Description=.*/Description=QMS PostgreSQL encrypted manual backup to COS/' "$work/$backup" > "$work/$manual"
  cat > "$work/dropin" <<'UNIT'
[Unit]
RefuseManualStart=yes

[Service]
ExecStartPre=/usr/bin/echo qms_daily_backup_entry=scheduled-v1
UNIT
  chmod 644 "$work/$manual" "$work/dropin"
}

check_dropins() {
  local split=$1 path unit stem type directory file
  local -a candidates
  for path in "${search_paths[@]}"; do
    for unit in "$backup" "$timer" "$manual"; do
      if [[ $path != "$root" ]]; then absent "$path/$unit"; fi
      stem=${unit%.*}
      type=${unit##*.}
      candidates=("$path/$unit.d" "$path/$type.d")
      while [[ $stem == *-* ]]; do
        stem=${stem%-*}
        candidates+=("$path/$stem-.$type.d")
      done
      for directory in "${candidates[@]}"; do
        if absent "$directory"; then continue; fi
        [[ -d $directory && ! -L $directory ]]
        for file in "$directory"/*.conf; do
          if absent "$file"; then continue; fi
          [[ $split == yes && $file == "$dropin" ]]
        done
      done
    done
  done
}

check_disk() {
  local split=$1
  unit_file "$root/$backup"
  unit_file "$root/$timer"
  cmp -s -- "$root/$backup" "$work/$backup"
  cmp -s -- "$root/$timer" "$work/$timer"
  check_dropins "$split"
  if [[ $split == yes ]]; then
    unit_file "$root/$manual"
    unit_file "$dropin"
    cmp -s -- "$root/$manual" "$work/$manual"
    cmp -s -- "$dropin" "$work/dropin"
  else
    absent "$root/$manual"
  fi
}

check_service() {
  local unit=$1 split=$2 info pre command
  info=$(show "$unit" 'LoadState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState,Job,RefuseManualStart,Type,Environment,UMask,TimeoutStartUSec,ExecStart,ExecStartPre,TriggeredBy')
  has "$info" 'LoadState=loaded'
  has "$info" "FragmentPath=$root/$unit"
  has "$info" 'NeedDaemonReload=no'
  has "$info" 'Job='
  case $(get "$info" ActiveState) in inactive|failed) ;; *) return 1 ;; esac
  has "$info" 'Type=oneshot'
  has "$info" "Environment=QMS_BACKUP_DATABASE=$database"
  has "$info" 'UMask=0077'
  has "$info" 'TimeoutStartUSec=1h 30min'
  if [[ $unit == "$backup" ]]; then has "$info" "TriggeredBy=$timer"; else has "$info" 'TriggeredBy='; fi
  command=$(get "$info" ExecStart)
  [[ $command == '{ path=/usr/bin/bash ; argv[]=/usr/bin/bash /etc/qms-pg-backup/backup.sh ; ignore_errors=no ; '* && $command != *'} ; {'* ]]
  pre=$(get "$info" ExecStartPre)
  if [[ $split == yes && $unit == "$backup" ]]; then
    has "$info" "DropInPaths=$dropin"
    has "$info" 'RefuseManualStart=yes'
    [[ $pre == '{ path=/usr/bin/echo ; argv[]=/usr/bin/echo qms_daily_backup_entry=scheduled-v1 ; ignore_errors=no ; '* && $pre != *'} ; {'* ]]
  else
    has "$info" 'DropInPaths='
    has "$info" 'RefuseManualStart=no'
    [[ -z $pre ]]
  fi
}

timer_window() {
  local info next epoch now
  info=$(show "$timer" 'LoadState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState,UnitFileState,Job,Unit,LastTriggerUSec,NextElapseUSecRealtime')
  has "$info" 'LoadState=loaded'
  has "$info" "FragmentPath=$root/$timer"
  has "$info" 'DropInPaths='
  has "$info" 'NeedDaemonReload=no'
  has "$info" 'ActiveState=active'
  has "$info" 'UnitFileState=enabled'
  has "$info" 'Job='
  has "$info" "Unit=$backup"
  next=$(get "$info" NextElapseUSecRealtime)
  [[ $next =~ ^[A-Z][a-z]{2}\ [0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}\ UTC$ ]]
  epoch=$(date -d "$next" +%s)
  now=$(date +%s)
  (( epoch - now >= 600 && epoch - now <= 86401 ))
  [[ $(TZ=Asia/Shanghai date -d "@$epoch" +%T) == 03:00:00 ]]
  printf '%s\n%s\n' "$next" "$(get "$info" LastTriggerUSec)"
}

check_live() {
  local split=$1 info
  check_service "$backup" "$split"
  if [[ $split == yes ]]; then
    check_service "$manual" "$split"
    info=$(show "$manual" UnitFileState)
    has "$info" 'UnitFileState=static'
  else
    info=$(show "$manual" 'LoadState,ActiveState,Job')
    has "$info" 'LoadState=not-found'
    has "$info" 'ActiveState=inactive'
    has "$info" 'Job='
  fi
}

stage=timer_window
baseline=$(timer_window)
stage=lock
for lock in /run/lock/qms-pg-backup-install.lock /run/lock/qms-pg-daily-backup.lock; do
  if absent "$lock"; then (set -C; : > "$lock") || :; fi
  private_file "$lock"
  exec {descriptor}<>"$lock"
  flock -n "$descriptor"
done
stage=existing_configuration
prepare_units
path_list=$(timeout --kill-after=2s 15s systemd-analyze --system unit-paths)
mapfile -t search_paths <<< "$path_list"
printf '%s\n' "${search_paths[@]}" | grep -Fxq "$root"
before=no
after=yes
if [[ $mode == rollback ]]; then before=yes; after=no; fi
check_disk "$before"
check_live "$before"
stage=timer_window
current=$(timer_window)
[[ $current == "$baseline" ]]
if [[ $mode == check ]]; then
  echo 'qms_backup_entry=PASS mode=check'
  exit 0
fi

stage=write_units
if [[ $mode == install ]]; then
  if absent "$dropdir"; then made_directory=yes; mkdir -m 755 -- "$dropdir"; fi
  [[ -d $dropdir && ! -L $dropdir && $(stat -c '%u:%a' -- "$dropdir") == 0:755 ]]
  ln -T -- "$work/$manual" "$root/$manual"
  ln -T -- "$work/dropin" "$dropin"
  stage=verify_units
  timeout --kill-after=2s 15s systemd-analyze verify "$root/$backup" "$root/$timer" "$root/$manual"
else
  mv -T -- "$dropin" "$work/original-dropin"
  mv -T -- "$root/$manual" "$work/original-manual"
fi
stage=reload
current=$(timer_window)
[[ $current == "$baseline" ]]
reload_attempted=yes
system daemon-reload
stage=verify_effective_configuration
check_disk "$after"
check_live "$after"
stage=verify_timer
current=$(timer_window)
[[ $current == "$baseline" ]]
echo "qms_backup_entry=PASS mode=$mode"
