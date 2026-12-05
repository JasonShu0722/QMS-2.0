#!/usr/bin/bash
set -euo pipefail
[[ $(hostname -s) == qms-recovery-test && ! -S /var/run/docker.sock && -f /.dockerenv ]]
umask 077
state=/var/lib/qms-backup-recovery
manifests=/opt/qms2/qms-pg-backup-manifests
install -d -m 700 "$state" "$manifests" /etc/qms-pg-standby-sync /etc/qms-pg-backup /usr/local/libexec/qms-backup-recovery
install -m 600 /dev/null "$state/publisher.lock"
install -m 600 /dev/null /etc/qms-pg-backup/cos-cam.cred
install -m 600 /dev/null /etc/qms-pg-standby-sync/run.sh
install -m 600 /dev/null /etc/qms-pg-standby-sync/sync.cjs
install -m 600 /fixture/backup-recovery-verify.cjs /usr/local/libexec/qms-backup-recovery/backup-recovery-verify.cjs
printf '%040d\n' 1 > /opt/qms2/deployed-sha
export snapshot="qms-postgres-$(date -u -d '5 min ago' +%Y%m%dT%H%M%SZ)-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg"
printf 'pending sentinel\n' > "$manifests/$snapshot.pending.json"
cat > /usr/sbin/hostname <<'STUB'
#!/usr/bin/bash
echo Jason
STUB
cat > /usr/sbin/systemctl <<'STUB'
#!/usr/bin/bash
case "$*" in
  *Environment*) echo QMS_BACKUP_DATABASE=qms_cutover_692391a7f720463a98bc41c8663562be ;;
  *ExecStart*)
    if [[ ${UNCOORDINATED:-0} == 1 ]]; then echo 'old launch'; exit; fi
    entry=$(sed -n '/^ExecStart=./s/^ExecStart=//p' /fixture/backup-recovery-publisher.conf)
    printf '{ path=/usr/bin/flock ; argv[]=%s ; ignore_errors=no ; }\n' "$entry" ;;
  *) exit 1 ;;
esac
STUB
cat > /usr/sbin/journalctl <<'STUB'
#!/usr/bin/bash
[[ $* == *'--reverse --lines=128'* ]] || exit 1
echo 'synthetic journal row'
STUB
cat > /usr/sbin/systemd-creds <<'STUB'
#!/usr/bin/bash
printf 'synthetic secret\n'
STUB
cat > /usr/sbin/systemd-cat <<'STUB'
#!/usr/bin/bash
[[ $1 == --identifier=qms-backup-recovery ]] || exit 1
cat > /tmp/recovery-marker
STUB
cat > /usr/sbin/docker <<'STUB'
#!/usr/bin/bash
set -euo pipefail
[[ $1 == --host && $2 == unix:///var/run/docker.sock && $3 == run ]]
args=" $* "
if [[ $args == *' /run/backup-recovery-verify.cjs reverify-publish '* ]]; then
  [[ $(cat) == 'synthetic secret' ]]
  echo verify >> /tmp/recovery-calls
  if [[ ${FAIL_VERIFY:-0} == 1 ]]; then printf 'verifier_fixed_get'; exit 1; fi
  echo '{"synthetic":"candidate"}'
elif [[ $args == *' --network none '*' /run/backup-recovery-verify.cjs publish-only '* ]]; then
  [[ -f /var/lib/qms-backup-recovery/$snapshot.verified.json ]]
  echo proof >> /tmp/recovery-calls
  echo '{"synthetic":"candidate"}'
elif [[ $args == *' --entrypoint /usr/bin/flock '*' /publisher.lock node /run/sync.cjs publish '* ]]; then
  [[ $(cat) == 'synthetic secret' ]]
  /usr/bin/flock -n -F -E 75 /var/lib/qms-backup-recovery/publisher.lock /usr/bin/bash -ec '
    echo publish >> /tmp/recovery-calls
    if [[ ${OLD_POINTER:-0} == 1 ]]; then
      echo "qms_standby_publish=FAIL stage=compare_pointer" >&2
      exit 1
    fi
    echo "qms_standby_manifest_publish=PASS snapshot=$snapshot"
  '
else
  exit 1
fi
STUB
chmod 700 /usr/sbin/{hostname,systemctl,journalctl,systemd-creds,systemd-cat,docker}

expect_failure() {
  local expected=$1 output
  shift
  if output=$("$@" 2>&1); then exit 1; fi
  [[ $output == "qms_backup_recovery=FAIL stage=$expected" ]]
}
entry=(/usr/bin/bash /fixture/backup-recovery-run.sh)
expect_failure usage "${entry[@]}" publish-only '../bad'
expect_failure local_proof "${entry[@]}" publish-only "$snapshot"
expect_failure publisher_coordination env UNCOORDINATED=1 "${entry[@]}" reverify-publish "$snapshot"
expect_failure verifier_fixed_get env FAIL_VERIFY=1 "${entry[@]}" reverify-publish "$snapshot"
[[ $(cat /tmp/recovery-calls) == verify ]]
[[ ! -e "$state/$snapshot.verified.json" ]]

exec 8<>"$state/publisher.lock"
flock -n 8
expect_failure publisher_busy "${entry[@]}" reverify-publish "$snapshot"
[[ -s "$state/$snapshot.verified.json" && ! -e /tmp/recovery-marker ]]
flock -u 8
expect_failure compare_pointer env OLD_POINTER=1 "${entry[@]}" publish-only "$snapshot"
[[ ! -e /tmp/recovery-marker ]]
marker=$("${entry[@]}" publish-only "$snapshot")
[[ $marker == "qms_backup_recovery=PASS mode=publish-only snapshot=$snapshot" && $(cat /tmp/recovery-marker) == "$marker" ]]
[[ $(cat /tmp/recovery-calls) == $'verify\nverify\nproof\npublish\nproof\npublish' ]]
[[ $(cat "$manifests/$snapshot.pending.json") == 'pending sentinel' && ! -e "$manifests/$snapshot.cos.json" ]]
printf 'backup-recovery shell tests PASS\n'
