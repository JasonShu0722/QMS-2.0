# QMS #243：主站备份人工接续

仅限在 `Jason` 以 root 人工执行。入口不部署、不启动备份或拉取、不修改原清单及原运行日志，不连接数据库、不导库、不重传备份、不解密、不清理、不切流。COS 写入仅限既有发布器的清单指针，以及既有 Verifier 拒写探针：探针正常必须返回 `403 AccessDenied`；若误授权而实际写入，只可能留下一个随机命名的合成 `_probe/*.unexpected-write`，停止发布并交运维处理，不自动删除。

## 安装（另行批准）

在 `Jason` 的已审阅 `qms-2.0/deployment/` 目录执行。沿用已安装的 `qms-pg-backup.service`、加密 `cos-cam` 凭据、`/etc/qms-pg-standby-sync/run.sh` 和 `sync.cjs`。需本地 Docker、`/opt/qms2/deployed-sha` 指定的既有 API 镜像及其 Node、S3 SDK 和 `/usr/bin/flock`；不会拉取镜像。

1. 记录 `qms-pg-standby-sync.timer` 原状态并暂时停止它；等待旧发布服务已退出，确认没有其他直接调用 `run.sh publish`、`sync.cjs publish` 或修改指针的操作者。不要中断正在发布的进程。安装共享锁前不能运行人工入口。
2. 安装固定入口、校验程序和既有发布单元的 drop-in。`publisher.lock` 只在首次安装时创建；后续保留同一 inode，不替换、不删除。

   ```bash
   sudo install -d -o root -g root -m 700 /var/lib/qms-backup-recovery /usr/local/libexec/qms-backup-recovery
   sudo bash -ec 'umask 077; set -C; : > /var/lib/qms-backup-recovery/publisher.lock'
   sudo install -o root -g root -m 700 backup-recovery-run.sh /usr/local/sbin/qms-backup-recovery
   sudo install -o root -g root -m 600 backup-recovery-verify.cjs /usr/local/libexec/qms-backup-recovery/backup-recovery-verify.cjs
   sudo install -d -o root -g root -m 755 /etc/systemd/system/qms-pg-standby-sync.service.d
   sudo install -o root -g root -m 644 backup-recovery-publisher.conf /etc/systemd/system/qms-pg-standby-sync.service.d/40-qms-backup-recovery.conf
   sudo systemctl daemon-reload
   systemctl show qms-pg-standby-sync.service --property=ExecStart --value
   ```

3. 核对生效入口以 `/usr/bin/flock -n -F -E 75 /var/lib/qms-backup-recovery/publisher.lock` 调用原 `run.sh publish`；仅恢复此前运行的发布 timer，不另行启动备份或发布测试。后续不得绕过这个锁直接调用发布器，也不要将同一 COS 指针交给第二台主机写入。卸载时先停发布 timer、等所有发布和人工接续退出，再撤掉入口和 drop-in、重载并恢复原 timer 状态；保留证据。

## 命令与回执

`SNAPSHOT` 是 `qms-postgres-YYYYMMDDTHHMMSSZ-<小写 UUID>.pgdump.gpg` 完整原名，不含目录或清单后缀。只接受 48 小时内的原快照、紧邻快照开始的两小时 journal 及该次 `qms-pg-backup.service` 的同一 invocation 证据。不要用旧快照补报另一天、手动改清单或伪造日志。

```bash
sudo /usr/local/sbin/qms-backup-recovery reverify-publish SNAPSHOT
sudo /usr/local/sbin/qms-backup-recovery publish-only SNAPSHOT
```

- `reverify-publish`：从固定清单目录选择原 `.pending.json`，仅接受原失败阶段 `verifier_fixed_get`、`writer_get_denied` 或 `verifier_put_denied`。不接受调用者提供 `VersionId`、文件路径或凭据。按 `.pending.json` 的原 `VersionId` 流式核对响应版本、报头长度、实际字节数、密文 SHA-256 和 `AES256`，再执行两项 CAM 否定检查。通过后原子保存 root-only 证明 `/var/lib/qms-backup-recovery/<原名>.verified.json`，再发布。
- `publish-only`：只接受与原 `.pending.json` 一致的本入口证明，或同一原始 invocation 有完整核验 `PASS` 的原 `.cos.json`。仅 `.cos.json` 存在不足以证明完成。此模式不重新读备份或跑 CAM 探针；仍由原发布器比较 COS 指针、拒绝倒退，并确认目标快照。不把该模式用于对象/权限状态未知、原证据缺失或已过窗口的情况。
- 成功时退出 `0`，stdout 与主机 journal 标识 `qms-backup-recovery` 记录 `qms_backup_recovery=PASS mode=<模式> snapshot=<原名>`。同一指针已存在时也可通过；这是人工接续回执，不是首次发布时间、原备份成功、备站已拉取或恢复成功的证据。采集时限定为本机 root 发出的 journal，原失败轮次和核验文件必须与实际 COS 指针匹配（`Key`、`VersionId`、`bytes`、`sha256`、`recordedAt`）；发布时间取 COS 指针实际时间，不取接续回执时间。原服务通过核验时继续使用原 `.cos.json`。
- 失败时非零退出，stderr 仅输出 `qms_backup_recovery=FAIL stage=<受控阶段>`。`publisher_busy` 可在锁释放后用 `publish-only` 重试；`compare_pointer` 表示原发布器拒绝比较结果或无法确认当前指针，先核对而非强制覆盖。`publish`／`reporting` 失败可能已写入指针，先读回 COS 当前指针，再决定是否仅发布重试。不要回传原日志或凭据。回执查询：`sudo journalctl -t qms-backup-recovery --no-pager`。

## 本地验证

从 `qms-2.0/` 执行 `node --test deployment/backup-recovery-verify.test.cjs`。Shell 编排测试仅在无网络、无 Docker socket 的一次性 Debian 容器内运行，将 `deployment/` 只读挂载到 `/fixture`，容器 hostname 设为 `qms-recovery-test`，用 Bash 执行 `/fixture/backup-recovery-run.test.sh`。本地测试不代表实机 `systemd`、CAM/COS 或生产接续验收。
