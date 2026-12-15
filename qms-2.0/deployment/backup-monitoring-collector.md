# #243 主备采集器安装与交接

以下仅为待审批的安装步骤；不替换现有备份或同步单元，不包含恢复、清理、告警发送或生产操作授权。

## 安装准备

### 单条执行编号异常（#277）

主备采集器按来源检查服务日志。缺失、非字符串、全零或格式不合法的执行编号不能关联到任何一次执行。采集器排除该条，在本机每次读取至多打印一条 `qms_backup_monitoring_journal=IGNORED source=sync reason=invalid_invocation count=1` 形式的汇总（备份单元为 `source=backup`）。同一记录在查询窗口内会被重复计入，各轮数量不能相加。没有独立有效证据时，不得据此确认发布或核验成功。日志不可读、超限、损坏等仍会中止采集。

排查时按 `journalctl -u backup-monitoring-collector@primary.service --utc --since "2 hours ago" --no-pager` 查看对应角色。采集失败的 `qms_backup_monitoring=FAIL` 后带受控的 `stage` 和 `reason`，依次区分预检、凭据、指针、主站或备站证据、本地保存和回执上传。保留原始日志与本地历史，不通过清空记录或重跑备份来恢复监控。

本次仅更新已有采集器时，按站点授权核对已装版本、原入口和差异，检查候选脚本语法、保留可回退副本并同目录原子替换脚本。无需重装定时器或重配凭据。观察下一次自然采样，确认采集 PASS、回执时间推进，按快照和版本独立复核发布、备站及五天覆盖。异常时恢复原脚本。Web 发布不会更新主机脚本。

### 环境与权限

1. 在 `Jason` 选择 `primary`，在 `VM-4-6-opencloudos` 选择 `standby`。确认主站 `qms-pg-backup.timer` 仍按 `03:00 Asia/Shanghai` 调度，确认各站的 `qms-pg-standby-sync.service` 分别为 `publish` 和 `pull`。采集服务以 root 只读访问本机 journal、清单与缓存；不读取现有备份凭据、密文和数据库。
2. 准备 `/usr/local/bin/node`（Linux Node `24.21.x`，systemd 支持 `LoadCredentialEncrypted`）。从批准的 API 镜像或冻结 lockfile 的同平台构建产物取 `@aws-sdk/client-s3` 及其依赖，保留 pnpm 相对链接：将源 `app/node_modules` 和 `app/apps/api/node_modules` 两棵目录分别复制到 `/opt/qms2/backup-monitoring/app/node_modules` 和 `/opt/qms2/backup-monitoring/app/apps/api/node_modules`。如从已存在镜像取文件，可在可信 Linux 构建机上 `docker create --pull=never <批准的 API 镜像>`，用 `docker cp` 复制上述两棵目录，完成后删除临时容器，不启动镜像。安装路径、依赖和脚本须由 root 控制，不可由普通用户写入。检查 `NODE_PATH=/opt/qms2/backup-monitoring/app/apps/api/node_modules /usr/local/bin/node -p 'require.resolve("@aws-sdk/client-s3")'`。
3. 按 `backup-monitoring-primary-cam.json`、`backup-monitoring-standby-cam.json` 分别创建专用身份，且不叠加其他权限。主站只写 `primary.json`，另只读发布指针；备站只写 `standby.json`。读取指针是为获取**首次实际写入的时间**：当前发布脚本的同版本空操作也会打印 `PASS`，不能用 journal 的最新 `PASS` 当发布时间。两站均无备份内容、列表、删除或对方写权限；不修改原 Writer/Verifier。
4. 经批准后由运维从密码库经标准输入提供两行（SecretId、SecretKey），用 `systemd-creds encrypt --name=monitor-cos --with-key=host - /etc/qms-backup-monitoring/<role>.cred` 生成凭据。目录 root `0700`、文件 `0600`；不经参数、环境变量、剪贴记录或 Git 传递明文。试跑写入的是实际的固定监控对象，必须另获生产批准。

## 安装与回退

从本目录安装以下文件；先做静态校验，再按批准逐站试跑与启用。不要手动并行运行采集入口，单实例由 systemd 保证。

```bash
install -d -m 0755 /opt/qms2/backup-monitoring
install -d -m 0700 /etc/qms-backup-monitoring
install -m 0644 backup-monitoring-collector.cjs /opt/qms2/backup-monitoring/
install -m 0644 backup-monitoring-collector@.service backup-monitoring-collector@.timer /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/backup-monitoring-collector@.service /etc/systemd/system/backup-monitoring-collector@.timer
```

选定角色后的批准操作：`systemctl daemon-reload`，`systemctl start backup-monitoring-collector@<role>.service`，检查 `journalctl -u backup-monitoring-collector@<role>.service -n 12` 的 `qms_backup_monitoring=PASS role=<role>`，由只读身份验证该固定键的内容、时间与权限；再执行 `systemctl enable --now backup-monitoring-collector@<role>.timer`。`PASS` 仅代表本次证据采样和写入成功，不等于备份、同步或恢复通过。回退时停止并禁用该角色的监控 timer，停止该角色监控 service；保留主站 `/var/lib/qms-backup-monitoring-primary/primary.json` 和原 systemd journal，不删 COS 对象、不停备份或同步。禁用后已有报告自然过期。

## 证据与独立监控

- 主站只采信由 `qms-pg-backup.timer` 触发、拒绝人工直接启动的 `qms-pg-backup.service`。定时启动与该次 invocation 的 `qms_daily_backup_entry=scheduled-v1` 回执须处于计划点后的 60 秒内；再关联核验日志、最终 `.cos.json`、发布 `PASS` 和 COS 固定版本指针。已被取代的 invocation 还须有 PID 1 起止记录。`qms-pg-backup-manual.service` 独立执行，不顶替定时记录，也不参与定时发布。两者共用备份脚本和锁，复用原 `cos-cam.cred`，不依赖 systemd 255 可能沿用的 `TRIGGER_*`。
- 手工收尾只认原 `.pending.json`、批准清单（或人工接续的本机验证证明）及 COS 指针中的同一版本，保留原失败。当备站也核验同一版本时，该轮最终为完成。拆分前的已确认个案须有本机 root 的明确人工来源确认、计划点唯一且失败的原 invocation、该轮待验回执、同版本批准清单和实际发布回执；确认本身不表示成功，不替代任何证据。证据缺失、冲突、超出采集窗口或指针已推进，均不凭日期或文件名回填。
- 只有本轮且不到 48 小时的可信 invocation、清单回执和本机对应文件才能给出 `attempt.snapshot`。未核验对象键不是清单；COS 指针已有同一或更新快照时不建议续办。已验清单发布失败或到 `05:15` 仍未发布，以及 pending 已有匹配的人工核验凭证，用 `stage=publish` 表示仅发布；详细原始阶段仍在本机 journal。不凭持久记录中旧快照生成命令。
- 主站保留过去 12 个计划日（含本轮）中最多 15 份实际发布证据，同日可有多份。4096 字节上限下优先各日一份和当前指针。`observedFromPlanDate` 是第一（可能不完整）计划日：该日及更早没有发布证据不得判 `MISSING`；超过 35 分钟的采样断档重置观测起点，但保留已证实的发布。容量淘汰某日最后一份时也推进起点。首次安装不回填无证据的发布，不重写首次发布时间；历史不能证明不匹配的新指针健康。这不是 COS 留存盘点。
- 备站用 `qms-pg-standby-sync.service` 的原始 SHA-256 回执和当前缓存证明 `check`，不另做 hash 或刷新旧时间；槽缺失或尺寸不符报 `FAILED`。`pullFailed` 独立取最近 48 小时中最新已结束的明确结果：失败为 `true`，成功为 `false`，无明确结果则省略。即使应用未输出日志，已结束服务的 `Result`、`ExecMain` 起止时间和 systemd 管理器的结构化失败记录也可识别超时或被杀；不会把运行中服务的旧 `Result` 当本次结果。失败不绑定目标版本，也不能用旧缓存的 `VERIFIED` 抵消；退出成功但无本次 hash 回执不证明缓存已重新校验。
- 独立监控**可复用这两路输入**：在备站复用本机同步与采集器 journal；另给独立消费者与汇总端同等的只读输入，仅允许 `GetObject` 两个 `_monitor/{primary,standby}.json` 固定键。不复用采集写入凭据，也不依赖 QMS 主站 API 运行。消费者须限制摘要为 4096 字节、检查协议/角色/固定版本、核对发布时间及校验时间，35 分钟无新有效样本视为陈旧；区分缺失、过期、无权限、网络及无效数据。没有上报独立读权限和通知通道的实机验收，不视为告警已接通。

任何权限、网络、超限或本地读取故障使采集退出非零，不用新心跳覆盖错误；诊断使用本机服务 journal，监控摘要不携带原始日志、凭据或哈希。上线前应先在一次性对象存储/主机上核验固定键写入、读权限、越权拒绝、摘要过期和 systemd 实际日志字段。生产授权与验收另行进行。
