# QMS #243 备份入口拆分

仅在另行授权的 `Jason` 主站维护窗口，由 `root` 使用 `/usr/bin/bash backup-monitoring-entry.sh check` 预检，再以 `install` 替换 `check` 安装。不要与其他备份、恢复或 systemd 配置变更并行。脚本在下一次 03:00（`Asia/Shanghai`）触发前不足十分钟、存在运行或排队的任务、配置与归档不符时拒绝继续。预检不写入单元或重载 systemd；可能创建原有锁路径和随后移除的临时目录。`check` 面向尚未拆分的基线，并非安装后的健康检查。

安装不启动、停止、重启、启用或禁用任何单元，不触碰定时器状态文件。原定时器继续指向原服务；原服务拒绝直接手工启动，只在该服务中记录 `qms_daily_backup_entry=scheduled-v1`。人工全量备份改用 `qms-pg-backup-manual.service`，沿用脚本、数据库、现有加密凭据引用、排他锁和 90 分钟预算。原发布器不变，仍只读取原服务 journal；人工全量备份不是定时发布或原版本续办的替代步骤。

回退使用 `/usr/bin/bash backup-monitoring-entry.sh rollback`，同样要求安全窗口且只移除内容仍匹配的两个新增文件。回退会恢复原定时服务可被直接手工启动的行为。失败时查看 `stage` 和 `restored`；若为 `restored=no`，保留输出的恢复目录，不应强制覆盖或继续操作，先核对磁盘和生效配置。严格匹配归档基线是为了拒绝无法确认的指令或凭据路径；仅在 `/etc/systemd/system` 下暂存已知单元文本，以便在同一文件系统上不覆盖地落盘和回退，不暂存凭据或备份数据。
