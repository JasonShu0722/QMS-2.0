# #243 备份监控上线与验收

本页是待批准的生产接入顺序，不替换现有两站备份和同步任务。日常入口为「安全与运行 → 备份监控」，仅有效平台管理员可读。

1. 发布同一版本，保持 `Jason` 为唯一生产写库、旧机只做备份同步和告警取证。确认现有备份系统健康，不调整数据库、转发、恢复和切换配置。
2. 按[采集器说明](backup-monitoring-collector.md)分别安装两个角色，使用各自的 CAM 身份。现有站点只升级 `Jason` 的采集脚本，复用已装的采集及备份加密凭据，不重新输入。先核准并安装定时／人工双入口，再替换采集脚本；`03:00` 自然触发才是定时路径的生产验收。主站启用[独立人工接续入口](backup-recovery-install.md)前，确认发布器和补验程序共用发布锁。已完成补验的旧轮仅在证据闭合后接续，不重跑历史备份。
3. 为主站 API 使用 `backup-monitoring-reader-cam.json` 和 `backup-monitoring-inventory-cam.json` 对应的独立 CAM 身份。通过生产已有的私密配置注入 `QMS_BACKUP_MONITOR_BUCKET`、`QMS_BACKUP_MONITOR_READER_ID`、`QMS_BACKUP_MONITOR_READER_KEY`、`QMS_BACKUP_INVENTORY_READER_ID`、`QMS_BACKUP_INVENTORY_READER_KEY`，不把明文写入 Git、终端历史或聊天。只有 API 接收这些变量；生产用内置上海 COS 端点。分别实测固定键读取与 `daily/qms-postgres-` 版本分页、生命周期读取，确认两组身份不能下载备份密文、写入或删除，盘点身份不能列出此快照前缀以外的版本。若 CAM 条件不被 COS 接受，保留盘点为未知，不扩大到全桶列表。
4. 在 `Jason` 与旧机分别确认定时采集已启用及最新回执，同一轮主站发布和备站核验须匹配同一快照、固定版本；补验原快照时观察原失败仍保留。用普通账号直访确认拒绝。按[独立告警说明](backup-monitoring-alerts.md)接入旧机已有运维通道，先验收去重、通知回执和恢复通知，不把 `poll` 成功视为消息送达。
5. 五天覆盖按北京时间计划日核对，首次安装没有历史证据的日期显示未知；到期处置按实际 COS 规则和版本盘点核验。建议待审批的规则只覆盖 `qms-production/postgres/daily/qms-postgres-`，不包括 `_monitor/`、`_standby/` 或独立恢复点；先以生产只读结果核对时区、版本和生命周期执行窗口。出现删除标记不表示对应数据版本已清除；先前见过的版本在完整盘点里消失才是缺失证据，不归因于某一次自动清理。

**不得随监控上线开启清理。** 另行核准独立恢复点的固定版本、隔离恢复证据和规则排除结果，再验收超过窗口的版本；本地开发和 S3 兼容验收不能替代腾讯云 COS 与主机验收。退回监控时只停采集与告警入口并撤监控凭据，保留主备备份、同步和历史报告。

## 主站定时与人工全量入口

先按[双入口操作说明](backup-monitoring-entry.md)在 `Jason` 核对批准的版本、预检并安装；不试跑全量备份。

主站采集脚本更新前先以现有 Node 执行 `node --check backup-monitoring-collector.cjs`，保留当前 `/opt/qms2/backup-monitoring/backup-monitoring-collector.cjs` 的回滚副本，再在该目录内原子替换，保留现有权限及 unit。只启动 `backup-monitoring-collector@primary.service` 做采集验收，不改 API、备站采集器和同步。回退时先恢复旧采集脚本，再执行 `sudo bash backup-monitoring-entry.sh rollback`，保留原定时任务、凭据及所有快照。

临时确需另做全量备份时用 `sudo systemctl start qms-pg-backup-manual.service`；凭据沿用同一主机的加密文件。避开 `03:00` 前至少 90 分钟和定时备份运行时段，防止人工执行占用原互斥锁。人工快照不推进定时发布指针；对原快照补验、仅发布、备站拉取仍走原接续命令，不用全量入口。

### 已安装主站的一次性升级

本段由运维将两个占位符分别替换为已验证的 `backup-monitoring-entry.sh`、`backup-monitoring-collector.cjs` 全文。仅用于批准后的 `Jason`，沿用已启用的主站采集定时器及原凭据。命令只触发一次采集，不触发备份、发布器或备站同步。失败时尝试回退已修改的本地文件；无论成功或失败均保留输出目录以便排查或回退，不包含备份或凭据。采集器若已发布报告，不删除 COS 上的报告，由下一轮采样刷新。

<!-- QMS-MONITOR-PRIMARY-UPGRADE -->

```bash
sudo /usr/bin/bash -s <<'QMS_MONITOR_PRIMARY_UPGRADE'
set +x
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
base=/opt/qms2/backup-monitoring
live="$base/backup-monitoring-collector.cjs"
unit=backup-monitoring-collector@primary.service
stage=preflight
work=
entry_checked=no
entry_manual=/etc/systemd/system/qms-pg-backup-manual.service
entry_dropin=/etc/systemd/system/qms-pg-backup.service.d/40-qms-backup-entry.conf
finish() {
  local status=$? restored=yes
  (( status != 0 )) || return 0
  trap '' INT TERM
  if [[ -n $work && "$live" -ef "$work/candidate.cjs" ]]; then
    mv -T -- "$work/previous.cjs" "$live" || restored=no
  fi
  if [[ $entry_checked == yes && ( -e $entry_manual || -L $entry_manual || -e $entry_dropin || -L $entry_dropin ) ]]; then
    (trap - INT TERM; /usr/bin/bash "$work/entry.sh" rollback) || restored=no
  elif [[ $stage == backup_entry ]]; then
    restored=see_entry_result
  fi
  printf 'qms_monitor_primary_upgrade=FAIL stage=%s restored=%s\n' "$stage" "$restored" >&2
  [[ -z $work ]] || printf 'qms_monitor_upgrade_dir=%s\n' "$work" >&2
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[[ $(hostname -s) == Jason && -d $base && ! -L $base && -f $live && ! -L $live ]]
systemctl is-active --quiet backup-monitoring-collector@primary.timer
command=$(systemctl show "$unit" --property=ExecStart --value)
node=${command#'{ path='}
node=${node%%' ; '*}
case $node in /usr/local/bin/node|"$base/node"|"$base/bin/node") ;; *) exit 1 ;; esac
[[ -f $node && -x $node && $command == "{ path=$node ; argv[]=$node $live primary ; "* && $command != *'} ; {'* ]]
for path in "$base" "$live"; do
  read -r owner mode < <(stat -c '%u %a' -- "$path")
  [[ $owner == 0 && $mode =~ ^[0-7]{3}$ ]]
  (( (8#$mode & 022) == 0 ))
done

stage=upgrade_lock
exec 9>"$base/.primary-upgrade.lock"
flock -n 9
stage=stage_files
work=$(mktemp -d "$base/.primary-upgrade.XXXXXXXX")
cat > "$work/entry.sh" <<'QMS_MONITOR_ENTRY_SOURCE'
__QMS_MONITOR_ENTRY_SOURCE__
QMS_MONITOR_ENTRY_SOURCE
cat > "$work/candidate.cjs" <<'QMS_MONITOR_COLLECTOR_SOURCE'
__QMS_MONITOR_COLLECTOR_SOURCE__
QMS_MONITOR_COLLECTOR_SOURCE
/usr/bin/bash -n "$work/entry.sh"
"$node" --check "$work/candidate.cjs"
NODE_PATH="$base/app/apps/api/node_modules" "$node" -e 'require.resolve("@aws-sdk/client-s3")'
chmod --reference="$live" -- "$work/candidate.cjs"
ln -T -- "$live" "$work/previous.cjs"
ln -T -- "$work/candidate.cjs" "$work/promote.cjs"

stage=backup_entry_check
/usr/bin/bash "$work/entry.sh" check
entry_checked=yes
stage=backup_entry
/usr/bin/bash "$work/entry.sh" install
stage=collector_replace
[[ "$live" -ef "$work/previous.cjs" ]]
mv -T -- "$work/promote.cjs" "$live"

stage=confirmed_snapshot
snapshot=qms-postgres-20261204T190000Z-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg
stamp=1796410800
now=$(date +%s)
if (( now >= stamp && now - stamp < 172800 )); then
  if [[ $(journalctl -u qms-pg-standby-sync.service --since "@$stamp" --no-pager -o cat \
    --grep '^qms_standby_manifest_publish=PASS ' -n 1) == "qms_standby_manifest_publish=PASS snapshot=$snapshot" ]]; then
    printf 'qms_backup_recovery=CONFIRMED origin=scheduled snapshot=%s\n' "$snapshot" | systemd-cat --identifier=qms-backup-recovery
    journalctl --sync
  fi
fi

stage=collector_trial
case $(systemctl show "$unit" --property=ActiveState --value) in inactive|failed) ;; *) exit 1 ;; esac
started=$(date +%s.%6N)
systemctl start "$unit"
journalctl --sync
journalctl -u "$unit" --since "@$started" --no-pager -o cat \
  --grep '^qms_backup_monitoring=PASS role=primary$' -n 1 | grep -Fx 'qms_backup_monitoring=PASS role=primary'
printf 'qms_monitor_primary_upgrade=PASS rollback_dir=%s\n' "$work"
SNAPSHOT="$snapshot" "$node" -e '
  const fs = require("node:fs");
  const report = JSON.parse(fs.readFileSync("/var/lib/qms-backup-monitoring-primary/primary.json", "utf8"));
  const matched = report.published?.planDate === "2026-12-05" && report.published?.snapshot === process.env.SNAPSHOT &&
    report.attempt?.planDate === "2026-12-05" && report.attempt?.state === "FAILED";
  console.log(`qms_dec05_monitor_attribution=${matched ? "PASS" : "NOT_CONFIRMED"}`);
' || printf 'qms_dec05_monitor_attribution=NOT_CONFIRMED\n'
QMS_MONITOR_PRIMARY_UPGRADE
```

## 12 月 5 日现场接续

已人工确认北京时间 `03:00` 那轮上传后读回超时，随后对原固定版本补验、发布且旧机拉取并核验通过。单独启动全量备份不计入该轮，不要重跑、重发或改写失败。拆分入口及主站采集器升级获准后，若仍处于采集窗口且现行指针仍是该快照，可在 `Jason` 留下原轮归属确认，并仅刷新监控：

```bash
test "$(hostname -s)" = Jason &&
printf '%s\n' 'qms_backup_recovery=CONFIRMED origin=scheduled snapshot=qms-postgres-20261204T190000Z-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg' |
  sudo systemd-cat --identifier=qms-backup-recovery &&
sudo systemctl start backup-monitoring-collector@primary.service
```

回执仅记录负责人确认的归属。采集器仍须核实原定时执行、待验与批准清单、实际 COS 指针及发布回执；控制台须再匹配备站的同版本校验。证据不足时保留现场验收记录，不改历史状态、不操作备份对象。该动作不用 Writer、Verifier、监控 CAM 或恢复私钥口令。

盘点以 [COS GET Bucket Object Versions](https://cloud.tencent.com/document/product/436/35521) 响应为准：截断页的 `NextKeyMarker` 应为本页最后一个对象键。RustFS/MinIO 专有的游标后缀不是本功能的生产输入，遇到时保持「无法核验」，不从部分结果断言超期或清除。
