# #243 备份监控上线与验收

本页是待批准的生产接入顺序，不替换现有两站备份和同步任务。日常入口为「安全与运行 → 备份监控」，仅有效平台管理员可读。

1. 发布同一版本，保持 `Jason` 为唯一生产写库、旧机只做备份同步和告警取证。确认现有备份系统健康，不调整数据库、转发、恢复和切换配置。
2. 按[采集器说明](backup-monitoring-collector.md)分别安装两个角色，使用各自的 CAM 身份。主站启用[独立人工接续入口](backup-recovery-install.md)前，确认发布器和补验程序共用发布锁。
3. 为主站 API 使用 `backup-monitoring-reader-cam.json` 和 `backup-monitoring-inventory-cam.json` 对应的独立 CAM 身份。通过生产已有的私密配置注入 `QMS_BACKUP_MONITOR_BUCKET`、`QMS_BACKUP_MONITOR_READER_ID`、`QMS_BACKUP_MONITOR_READER_KEY`、`QMS_BACKUP_INVENTORY_READER_ID`、`QMS_BACKUP_INVENTORY_READER_KEY`，不把明文写入 Git、终端历史或聊天。只有 API 接收这些变量；生产用内置上海 COS 端点。分别实测固定键读取与 `daily/qms-postgres-` 版本分页、生命周期读取，确认两组身份不能下载备份密文、写入或删除，盘点身份不能列出此快照前缀以外的版本。若 CAM 条件不被 COS 接受，保留盘点为未知，不扩大到全桶列表。
4. 在 `Jason` 与旧机分别确认定时采集已启用及最新回执，同一轮主站发布和备站核验须匹配同一快照、固定版本；补验原快照时观察原失败仍保留。用普通账号直访确认拒绝。按[独立告警说明](backup-monitoring-alerts.md)接入旧机已有运维通道，先验收去重、通知回执和恢复通知，不把 `poll` 成功视为消息送达。
5. 五天覆盖按北京时间计划日核对，首次安装没有历史证据的日期显示未知；到期处置按实际 COS 规则和版本盘点核验。建议待审批的规则只覆盖 `qms-production/postgres/daily/qms-postgres-`，不包括 `_monitor/`、`_standby/` 或独立恢复点；先以生产只读结果核对时区、版本和生命周期执行窗口。出现删除标记不表示对应数据版本已清除；先前见过的版本在完整盘点里消失才是缺失证据，不归因于某一次自动清理。

**不得随监控上线开启清理。** 另行核准独立恢复点的固定版本、隔离恢复证据和规则排除结果，再验收超过窗口的版本；本地开发和 S3 兼容验收不能替代腾讯云 COS 与主机验收。退回监控时只停采集与告警入口并撤监控凭据，保留主备备份、同步和历史报告。

盘点以 [COS GET Bucket Object Versions](https://cloud.tencent.com/document/product/436/35521) 响应为准：截断页的 `NextKeyMarker` 应为本页最后一个对象键。RustFS/MinIO 专有的游标后缀不是本功能的生产输入，遇到时保持「无法核验」，不从部分结果断言超期或清除。
