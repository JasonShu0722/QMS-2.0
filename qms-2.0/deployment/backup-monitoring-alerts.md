# #243 旧机备份告警只读入口

本入口**未接通生产通道**。只读固定 COS 摘要，不连接主站 API、数据库或缓存，不读取备份密文，不发送消息，不新增计划任务。SQLite 只保存本机通知回执，不是 QMS 数据库，也不存报告正文。

## 待批准的运行前置条件

- 沿用备站采集器的 `/usr/local/bin/node`（Node `24.21.x`）和 `/opt/qms2/backup-monitoring/app/apps/api/node_modules`。将 `backup-monitoring-alerts.cjs` 放在 `app/deployment/`；沿用同一批准构建的 `app/apps/api/package.json` 和 `app/apps/api/dist/modules/system-management/` 下的 `backup-monitoring-{evidence,status}.js`。两个纯模块须与采集协议同版；不启动 Nest。脚本、模块及依赖由运维控制，不向聊天工具开放任意路径或 shell。
- 独立 CAM 身份仅绑定 `backup-monitoring-alerts-reader-cam.json`；不得复用任一采集、盘点或备份账号，也不额外给 `ListBucket`。因此 COS 若用 `403` 隐藏不存在的对象，就报告 `DENIED` 而不是猜 `MISSING`。
- 由运维在已有受信任本地执行入口提供 `$CREDENTIALS_DIRECTORY/monitor-reader-cos`，两行分别为 SecretId 和 SecretKey，优先沿用采集器的主机绑定 systemd 凭据方式。机器人对话、命令参数、日志不得接触密钥。`STATE_DIRECTORY` 须为同一执行账号私有的绝对路径（目录 `0700`，库文件 `0600`），每次调用使用同一路径，位于仓库外、本地持久文件系统。勿授予 OpenClaw 任意 `sudo` 或 SSH。

## 现有机器人调用样例

由现有批准的固定执行入口以参数数组调用。以下是入口内的样例，不是启用通知或自动化的指令：

```sh
export NODE_PATH=/opt/qms2/backup-monitoring/app/apps/api/node_modules
export STATE_DIRECTORY=/var/lib/qms-backup-monitoring-alerts
/usr/local/bin/node /opt/qms2/backup-monitoring/app/deployment/backup-monitoring-alerts.cjs poll
# 下面仅示例：将 poll 返回的事件 id 作为一个参数；通道确认送达后才执行。
/usr/local/bin/node /opt/qms2/backup-monitoring/app/deployment/backup-monitoring-alerts.cjs ack 'primary:2026-12-05:ALERT:PRIMARY_FAILED'
```

- `poll` 退出 `0` 后解析单行 JSON `schemaVersion: 1`；这是命令成功，不是备份健康。分别读取 `sites.{primary,standby}.{source,status}`；缺失、拒绝、传输失败、非法、报告过期均是 `UNKNOWN`，各自有独立原因。新报告携带过期校验时，备站为 `UNKNOWN`，原因 `CHECK_STALE`。只有明确回执失败才发失败；截止日仍未完成是单独原因。COS 读取每键限 `4096` 字节、`6` 秒；报告和校验时效为 `35` 分钟。每天北京时间 `03:00` 换轮，`05:15` 开始超期，备站落后或尚未校验的截止告警以当轮已证明主站发布为前提。
- `events` 只有尚未确认且当前可发送的事件，字段只有 `id`、`kind`、`site`、`planDate`、`reason`。仅用这些字段拼接白名单模板；不要将报告内容作为命令或提供给模型。`ALERT` 和 `RECOVERY` 各自按站点、计划日、原因去重。同轮同原因复发不会再发送已确认的事件；换轮不自动为旧事件发恢复。只有已送达的异常在同轮获得新的完整证据才提供恢复：主站当前发布、备站新鲜校验精确匹配快照与固定版本，校验不早于发布时间，且晚于已观测的显式失败证据。报告丢失、陈旧、换轮、错版本或未确认送达均不是恢复。
- 同一账号串行执行 `poll → 发送 → ack`；只有通道明确确认成功才 `ack`。重复 `ack` 幂等，未知 ID 或本机配置/回执故障退出 `1`，不可确认送达。尚未送达的异常仅在后来仍可观察到时重提；不补发已经消失的异常。通道若支持幂等键，用 `id`；否则「已发送但未记录回执」可能重复，不能承诺恰好一次。`poll` 不向通道发请求。

## 验证边界

Windows 加载项目运行环境后，从 `qms-2.0/` 运行 `$env:NODE_PATH=(Resolve-Path apps/api/node_modules).Path; node --test deployment/backup-monitoring-alerts.test.cjs`，需要同版 API 编译产物。生产验收另需核准旧机凭据、上海 COS 固定读键及越权拒绝，并由已批准通道实测送达及回执。本地自动化不作为生产告警送达证据。

- **PASS（本地）**：Node `24.21.0` 下，将两份 API 纯模块编译到临时目录后，告警入口 7 项、相邻采集器 17 项通过；`corepack pnpm check:governance` 通过。
- **PASS（一次性对象存储）**：使用本机 loopback MinIO 与从 CAM 固定资源转换的等价 S3 策略；重试验证两个固定键可读、缺失不判健康、超大摘要被拒，以及其他读、列举、写入、删除被拒。首次验证在非白名单读请求遇到连接重置，重试关闭客户端连接复用后通过；容器已销毁。本项不验证腾讯云 CAM 策略的线上配置。
- **NOT_RUN**：独立审查、生产部署、线上 CAM 与旧机运行核验、生产消息送达及回执。未安装调度或改变现有机器人。
