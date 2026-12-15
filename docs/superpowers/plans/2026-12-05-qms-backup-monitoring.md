# QMS 主备备份监控实施计划

## 当前摘要

| 摘要项 | 内容 |
| --- | --- |
| 最后核对时间与范围 | 2026-12-15（UTC+8），[设计](../specs/2026-12-05-qms-backup-monitoring-design.md) 中单条执行编号异常隔离、受控诊断与主站过期提示。同一采集故障及其页面影响一起回归，不改备份、同步、清理、权限或 API。 |
| 批准与动作授权 | 现场诊断后负责人要求修复，随后批准在本地测试通过后推进 PR 检查。仅提交并推送本项功能分支、建 PR 和跟进审查及检查。未批准合并、部署、生产操作、关闭或回填。 |
| 定位与版本 | 会话直接授权，无飞书 REQ / 记录。[#277](https://github.com/JasonShu0722/QMS-2.0/issues/277) → `codex/qms-backup-monitoring-v0.0.90-fix3` → main。2026-12-15 16:09（UTC+8）复核远端 main 与本地 ac9e06b3 一致、历史提交与 #244/#245/#276、开放 Issue / PR 和计划预留，沿用 V0.0.90-fix3，无并行 PR。#275 保持独立。 |
| 当前检查点与分别状态 | 主代理采集器与 Euclid 页面各 3 项红灯后修复。Hume 独立规格、Darwin 独立质量审查均 PASS，无阻断。采纳已确认历史失败、备站正常退出与孤立 PASS 的组合回归建议。提交候选并跟进 PR 检查，发布、线上验收和关闭均 NOT_RUN。 |
| 证据与限制 | 用户现场主站 09:12:58 发布 PASS 缺执行编号，09:15 至 13:30 连续 18 次采集失败。未确定编号缺失原因，未独立登录生产。保留本计划既有未提交编辑。 |
| 下一动作与负责人 | 主代理负责采集与整合，Euclid 负责页面。授权发布后分别核对宿主机脚本和 Web 版本，确认定时采集、原快照与版本比对、五天覆盖及独立异常，验收后按授权关闭，无台账映射。采集诊断沉淀于采集器交接。 |

### 12 月 15 日采集与展示回归

主代理整合复核 PASS。脚本语法、采集器和告警 40/40（含两项审查建议）、Web 44/44、真实 Chromium 10/10、Web 类型检查与构建、`git diff --check` 及 `corepack pnpm check:governance` 均通过。证据见本次会话命令输出，未把日志写入 Git。

- 代理本地 Windows Node 24.21.0、pnpm 11.19.0，在 ac9e06b3 工作区执行。部署目录运行 `node --check deployment/backup-monitoring-collector.cjs` 及设置 API 依赖路径后的 `node --test deployment/backup-monitoring-collector.test.cjs deployment/backup-monitoring-alerts.test.cjs`。覆盖异常编号、同批可信发布、失败保留、备站核验、脱敏退出与原有告警。
- 隔离无网络 Ubuntu 24.04 / systemd 255，systemd-cat 写入合成 PASS，真实 journalctl 读回缺编号记录，补充夹具单元名后验证解析排除 PASS。未在生产读取日志或接触 COS，不能代替主站定时采集验收。
- `corepack pnpm --filter @qms/web test src/console/BackupMonitoringPage.test.tsx src/console/ConsoleTheme.test.tsx` 44/44 PASS。首次直接调用 playwright 启动器失败，改用项目 Node 入口 `corepack pnpm --filter @qms/web exec node node_modules/@playwright/test/cli.js test --config playwright/backup-monitoring.config.ts --workers=1`，Chromium 10/10 PASS。隔离 API 样本覆盖主站过期及刷新恢复、保留独立异常、管理员可见及普通账号拒绝，不代表真实生产登录。
- Web lint 和 build PASS，构建保留大分块警告。现场采集脚本堆栈行号与本地不同，未认定二者版本相同。上线前核对实际脚本和定时入口，按[交接](../../../qms-2.0/deployment/backup-monitoring-collector.md)分别处理主机更新与 Web 发布。

## 既往阶段摘要

| 摘要项 | 内容 |
| --- | --- |
| 最后核对时间与范围 | 2026-12-05（Asia/Taipei）；[设计](../specs/2026-12-05-qms-backup-monitoring-design.md)。主备每日监控、异常续办、COS 五天只读核验，不自动清理或接管。 |
| 批准与动作授权 | 负责人在当前会话批准整体方案、本地开发及 #243 原功能分支、提交、推送、PR、合并与部署，并明确后续涉及部署时按 PR 检查、合并与部署接续；现场逐项批准监控接入、凭据纠正及 `Jason` 双入口和采集器升级。未批准启用清理、关闭或台账回填。 |
| 定位与版本 | 当前会话直接授权，无绑定飞书 REQ / record_id；[Issue #243](https://github.com/JasonShu0722/QMS-2.0/issues/243) → `codex/qms-backup-monitoring-v0.0.90` → [PR #244](https://github.com/JasonShu0722/QMS-2.0/pull/244)。基线 `631fc6746608d81a87dad510f346a50efa1fa9f3`；`V0.0.90` 候选 `d2592a4a3483b296a64ba37ac7c053249d48dadd`；`main` 合并提交 `e96452f70aa5def7103fe82bd6c124389bec6e15`。 |
| 当前检查点 | [PR Foundation](https://github.com/JasonShu0722/QMS-2.0/actions/runs/47489314489) 24 项全通过，[Codex Review](https://github.com/JasonShu0722/QMS-2.0/pull/244#issuecomment-7433408235) 完成且无发现。2026-12-05 14:53:46（Asia/Taipei）已 squash 合并；合并树与受审候选一致，[主线 Foundation](https://github.com/JasonShu0722/QMS-2.0/actions/runs/47491278444) 24 项全通过。[部署](https://github.com/JasonShu0722/QMS-2.0/actions/runs/47492380194) 日志证实主站 15:12:19 上线、备站 15:11:55 仅准备镜像，SHA 均为 `e96452f70aa5def7103fe82bd6c124389bec6e15`。生产终验、关闭或回填未执行。 |
| 证据与限制 | 用户确认两站试跑与 Reader 固定键读取通过。定时器首轮主站 2026-12-05 16:15:01、备站 16:15:02（UTC+8）自动触发且各有采集 `PASS`。盘点指明范围外的列表请求返回 `403`；桶未配置生命周期。Jason 主站 API 初次接入回执 `PASS login=200 openapi=200 anonymous=401`。首次登录后页面两个回执可读，但盘点返回 `403 InvalidAccessKeyId`，用户确认此前漏粘一位 SecretId；随后干净容器曾返回 `SignatureDoesNotMatch`。正确配对后干净容器和替换前暂存配置均可盘点 9 个版本；用户批准只更换 API 的盘点凭据，运行环境与生效验收均 `PASS`（OpenAPI `200`、匿名 `401`）。未验证更换后的登录页面、普通账号拒绝、其他越权动作、五天覆盖、告警送达和独立恢复点；未修改原备份任务或启用清理。 |
| 下一动作与负责人 | Codex 按下列修复发布与实机留存计划接续，不重跑 12 月 5 日备份。`Jason` 双入口、主站采集试跑与原快照归属已由用户回传 `PASS`；下一次 03:00（UTC+8）自然触发、独立恢复点、五天实际留存和告警送达仍待验收。 |
| 历史版本修复 | 2026-12-12 核对远端 main、本地提交、计划、开放 Issue 和 PR，原交付 #243 已关闭。登记 [#275](https://github.com/JasonShu0722/QMS-2.0/issues/275)，`V0.0.90-fix2`，分支 `codex/qms-backup-monitoring-v0.0.90-fix2`，基线 `b1aeb907`。负责人批准检查通过后合并部署。 |

### 12 月 12 日历史版本明细

- 13:58:06（UTC+8）生产截图显示主备同版本，12 月 8–12 日均已覆盖。旧数据版本仍出现在盘点中，转历史时间无法确证时，页面仅显示「未知」。负责人观察到 COS 控制台已有清理迹象，尚无原版本消失的证据。
- 负责人随后确认 COS 历史版本正常清理，记录为人工观察。API 在五天规则核验后返回按同一对象的下一条可见版本或删除标记推算的时间，管理控制台区分历史版本仍在与时间待核实。通过删除标记、版本覆盖、规则缺失和窄屏用例检查该链路。保留到期判定、缺失证据、权限和只读范围。
- 主代理完成实现及独立验证。Jest 的留存测试与 Vitest 的页面测试先各失败 1 项，分别缺少预计时间和历史版本标签。修复后监控相关 Jest 46 项、Vitest 36 项、Playwright Chromium 9 项通过。浏览器使用接口样例核对窄屏、北京时间与缺失记录，未连接生产 COS。独立审查 Meitner 对实现、契约和单测的规格与质量审查均 PASS。若中间版本已消失，预计时间可能偏晚，不作为删除凭证。
- `contracts:generate`、`contracts:check`、Web lint、API 和 Web 生产构建、`check:governance`、范围内 `git diff --check` 通过。全 API lint 失败于既有 `announcement-count.spec.ts:2` 无法解析 `@jest/globals`，该文件、包声明及锁文件与基线一致，未修改。未更改生命周期或删除任何对象。

### 修复发布与实机留存计划

- [ ] **修复候选**：复用 #243 与已获准分支，基于远端 `main` `e96452f70aa5def7103fe82bd6c124389bec6e15`；2026-12-05（UTC+8）核对本地提交和计划、远端 `main`、Issue 及 PR，无同号占用，登记 `V0.0.90-fix1`。纳入备份监控页面、采集归属与人工/定时双入口的实现、测试和运维说明；不纳入无关计划、通用治理文档或生产材料。核对隔离组件、浏览器、脚本、治理及独立规格与质量审查。
- [ ] **代码发布**：用新修复 PR 关联 #243，检查最新 head、必需 CI 和审查意见后 squash 合并。跟踪合并 SHA 的主线 CI、主站实际更新和备站仅准备镜像，验证公开入口以及管理员页面。应用部署不重新安装宿主机备份单元或覆盖已生效采集脚本；如需回退，代码经发版回退，宿主单元仅按既有隔离回退规程处理。
- [ ] **定时链路与告警**：下一次 03:00 自然触发后核对主站备份成功、固定版本发布、备站同版本校验和控制台回执；告警接入与一发一收另验，监控不写库、不启动备站应用。
- [ ] **独立恢复与清理**：复用已核验的固定版本，在一次性隔离 PostgreSQL 恢复并确认独立恢复点路径不受日备规则影响；不需要重传现有快照。仅在生产清理另获批准后启用目标前缀规则，回读规则、核对各计划日覆盖，并在实际执行窗口后查对象的具体版本是否已清除。最终按授权关闭 #243；无飞书映射，不回填台账。

### 定时与人工备份归属修复

负责人已确认本地继续：两入口共用现有加密凭据，不重新录入；12 月 5 日以原快照补验、发布及备站核验完成为准，同时保留凌晨读回超时。`Jason` 实机回传 `qms_backup_entry=PASS mode=check`，随后允许仅变更该主站的双入口与采集脚本，不启动全量、不改备站、不启用清理。

- [x] 定时入口保留，独立人工服务复用备份与互斥锁。安装、回退和中断注入在 Docker 隔离 fixture 已通过；一次性 Ubuntu 24.04 使用真实 systemd 255 完成双入口验证，未使用生产凭据或访问 COS。
- [x] 采集按执行标识识别定时证据；12 月 5 日仅在补验、同版本指针及批准清单闭合时接续，未确认、晚跑、异版均不可替代。跨轮、journal 入库乱序及 48 小时边界先红后绿；采集、告警、补验合计 43 项，API 44 项，Web 26 项，治理与作用域 Git diff 检查通过。
- [x] `Jason` 用户回传 `qms_backup_entry=PASS mode=install`、`qms_backup_monitoring=PASS role=primary`、`qms_monitor_primary_upgrade=PASS`、`qms_dec05_monitor_attribution=PASS`；回滚副本目录为 `/opt/qms2/backup-monitoring/.primary-upgrade.ELcY6mS9`。12 月 5 日原快照人工补验后归档，仍保留凌晨超时，全量重跑未替代该轮。本轮未发起新全量备份，候选未提交、推送，未改 API、备站、原备份时间或生命周期。
- [x] 用户截图确认 12 月 5 日 18:38（UTC+8）页面显示本轮已完成、主站已发布、备站已同步，快照及版本一致。截图亦显示原失败与完成容易混淆、成功标签默认底色偏灰。
- [ ] #243 本地界面纠正：成功标签使用现有主题语义浅底与对比文字；本轮主站已发布时，用「自动备份记录：异常已处理」保留原异常阶段，未发布的失败保持红色，备站状态仍独立判断。仅修改备份监控前端，不改 API、权限或生产配置；待发布及生产视觉复核。
- [x] #243 五天留存面板本地实现：用现有 API 数据区分已确认的计划日与未核验的到期处置，同时给出独立恢复点待办。保持已核验、未知、缺失与真正的零分开；组件、实际 Chromium 浅深与窄屏、构建及治理通过，尚未发布。
- [x] #243 过期结果自动刷新：控制台路由返回重新挂载读取；仍挂载的页面有效期届满时撤下旧状态及命令，后台等待切回，恢复事件只启动一次读取。不再显示页面结果过期横幅，保留服务端回执陈旧和读取失败后的重试。临界响应、墙钟回拨及监控 `401` 重挂载先红后绿，独立规格与质量复审通过；Vitest 79 项、Chromium 8 项、Web 构建、治理和暂存差异检查通过。浏览器隔离 API fixture 不代表生产验收。
- [ ] 五天留存生产验收：先以固定版本做隔离恢复，确认该恢复点不受日备清理影响；另经负责人批准后，仅对 `qms-production/postgres/daily/qms-postgres-` 核验并配置五天规则，再确认到期后的实际版本处置。删除标记不等于旧数据版本已清除。此次未修改 COS，不重跑 12 月 5 日备份。
- [ ] 下一次 03:00 自然触发、五天留存及独立恢复点仍分别验收。

## 交付单元与依赖

将主备采集、接续、监控 API/页面和只读留存归为 #243：共享同一快照与版本的证据，联合验收、统一发布。清理开关具有独立风险及回滚，禁止作为本地开发或监控发布的副作用。

- [x] **状态判定（先行）**：`qms-2.0/apps/api/src/modules/system-management/backup-monitoring-status.ts` 与对应 `apps/api/test/system-management/backup-monitoring-status.spec.ts`。先红后绿：计划日边界、截止时间、缺失/陈旧/未来、旧快照仍显示落后、版本匹配及与发布时间的顺序、人工续办不覆盖原失败；分开输出主备状态。判定不调用存储、数据库或主机命令。
- [x] **主机采集（本地）**：`qms-2.0/deployment/` 下单一采集入口，两角色显式配置；读取本机 unit 与批准状态文件并发布固定键摘要。提供可审核的 systemd 安装步骤和 CAM 策略。一次性存储验证两站各自写入、汇总只读及越权拒绝；生产实机另验。
- [x] **接续与留存（本地）**：复用 `sync.cjs` 清单不倒退及备站缓存提交语义；验证原超时的指定版本补验/仅发布/仅拉取，不二次导库或上传。盘点拒绝不完整分页，区分保护路径、删除标记与具体版本；另做上海 COS 只读核验。清理启用单独验收。
- [x] **管理台与告警（本地）**：管理员限定的读服务、DTO、控制器、OpenAPI 契约、菜单和人工动作已实现。独立告警消费者仅输出白名单摘要，验证去重和恢复；生产通道接入与送达另验。覆盖管理员可达、普通与越界账号拒绝，无配置显示未接入。
- [ ] **工程门禁、交付与终验**：独立规格/质量审查、治理、类型/构建、契约、真实一次性 PostgreSQL/对象存储/浏览器及适用 Compose 和部署门禁。保留准确证据；授权后才分支/PR、核对部署 SHA、生产 CAM/定时任务/回执及通知。最终验收后再经授权关闭 #243、回读台账（有映射才回填）、归档证据。将可运维的接续路径写入批准的运维说明和能力入口；不复制通用交付规则。

## 本地验证记录

- 修复候选独立审查：已将「清除」改为「已确认版本缺失」，恢复点有风险时仍显示处置未核验；主题浏览器验证成功标签和风险文字对比不少于 `4.5:1`。定时服务在标记前失败时，仅以当前执行标识和时间窗口内可信 PID 1 回执显示失败、不产生成功发布；合成回归及真实 systemd 255 缺凭据日志验证该路径。一次性升级同批互斥，父进程收到信号时检查实际安装状态并回退；隔离注入验证保留原采集器。最终 Node 定向 44 项、Web 组件 35 项、Chromium 7 项、Web 构建、双入口隔离安装/回退及治理检查通过。独立复审结果另记。

- 五天留存接续：基线 `d2592a4a3483b296a64ba37ac7c053249d48dadd`，工作区保留既有未提交修改。新增回归先见 4 项失败；实现后 `node node_modules/vitest/vitest.mjs run src/console/BackupMonitoringPage.test.tsx src/console/ConsoleTheme.test.tsx` 共 35 项通过；`node node_modules/@playwright/test/cli.js test --config playwright/backup-monitoring.config.ts` 共 7 项通过（真实 Chromium、隔离认证样本，覆盖 390px、浅色与深色）；`corepack pnpm --filter @qms/web build`、`corepack pnpm check:governance`、作用域 `git diff --check` 通过。主代理核对了 API 证据语义，独立规格与质量审查未返回结论，仍待完成。未使用生产凭据或访问生产 COS，不代替生产留存验收。

- 备份监控界面纠正：组件回归先复现异常提示误导（3 项红灯），最终组件及主题 33 项通过。真实 Chromium 首次复现 Ant Design 默认成功底色覆盖自定义样式，改用 `Tag` 样式入口后 6 项全通过；浅色与深色成功标签文字对比均至少 4.5:1。Web 生产构建、治理及差异检查通过。浏览器使用隔离认证 API 样本，不代替线上视觉验收。

- 现场升级命令：PowerShell 展开两份候选源码、Linux Bash 语法及实际 Node 语法验证通过。无网络真实 systemd 255 夹具执行成功路径和模拟采集进程失败路径；失败时恢复原采集脚本与双入口前的配置，成功时磁盘候选内容一致、原定时器时间戳不变。夹具使用合成采集进程和合成加密凭据，不是生产 COS 取证或状态回执。

- 双入口真实 systemd 验证（2026-12-05）：一次性无网络 Ubuntu 24.04 容器，`255.4-1ubuntu8.18`。默认私有 `/run` 挂载下，连最小 `LoadCredential=` 试件也看不到凭据目录；仅在容器内执行 `mount --make-rshared /run` 后，`bash /fixture/backup-monitoring-entry.test.sh real-systemd` 退出 `0`。原定时器链接与时间戳不变，直接启动定时服务被拒，两入口读到同一合成加密凭据，发布输入只接收定时服务日志；独立一次性定时器实际触发成功与失败，PID 1 回执与子进程执行标识一致。真实安装及回退未改原单元内容。无生产导库、上传或凭据访问；加挂载命令只用于测试夹具，不是生产操作步骤。

- 归属修复（2026-12-05）：部署目录基线与 `V0.0.90` 已发布树一致。红灯复现原定时执行先超时、原版本补验并发布、手工执行覆盖最近启动后丢失证据。首轮规格／质量复审发现时间窗不能证明 job 来源、旧补验缺原固定版本核对、PID 1 启动日志可能晚于进程日志。返修核对来源回执与 [PID 1 日志字段](https://github.com/systemd/systemd/blob/v255/src/core/job.c)，补验比对原 pending；3 项新增回归先红后绿，部署侧 39 项、API 44 项及治理通过。复审查出 [systemd 255 会保留上一轮 activation details](https://github.com/systemd/systemd-stable/blob/v255.4/src/core/unit.c#L1978-L1983)，仅有环境变量的 drop-in 已撤回；暂不发布采集器。未改 API、状态协议、定时安排、导库、备份发布与同步。12 月 5 日的固定版本补验、发布、备站拉取是实机人工验收，不当作采集器已追认定时轮次。

- 现场接入：两站预检确认角色、systemd 255 与 `V0.0.90` API 镜像。首次安装均在单独 `docker cp` API 依赖目录时拒绝 pnpm 跨目录相对链接，在读取 CAM 前退出。改为从同一镜像流式归档 Node 和两棵依赖树，保留相对路径；隔离 Linux Docker 中验证相同布局的链接和 Node 模块解析通过。用户回传两台 `qms_monitor_runtime=PASS`、`qms_backup_monitoring=PASS` 和 `qms_monitor_trial=PASS timer_not_enabled=yes`。读回探针未指定 `NODE_PATH` 时本地复现 SDK `MODULE_NOT_FOUND`；修正探针后，用户在 `Jason` 确认两个固定键均返回 `HTTP 200 / AVAILABLE`，未调整 CAM 策略。本项不证明本轮备份健康，不覆盖越权拒绝、自动定时、API 配置、留存盘点及告警。

- 分工：主代理负责 DTO/API/路由投影、契约和集成；Hubble 负责站点采集；Leibniz 负责留存；Carson 负责人工接续；Ramanujan 负责控制台和 Chromium；Planck 负责独立告警；Zeno 负责只读规格/质量审查。
- 真实 PostgreSQL 18 的控制台权限 30 项通过。首轮有 1 个失败：试件在组织仍启用时设置待配置，被数据库约束拒绝；按领域规则同时设置停用后复验。覆盖匿名、有效管理员、运行观测专员、供应商和停用/待配置组织拒绝路径；未用保留预览库。
- 一次性 MinIO：两站实际写入各自固定键、只读端读取，交叉写和超范围读取、写入、列表、删除被拒。真实多页诊断中，MinIO 和 RustFS 的原始 SDK 均能跟随自己的游标，但都在对象键后附私有后缀，盘点按 [COS 文档](https://cloud.tencent.com/document/product/436/35521) 要求游标为实际最后一个对象键，因此返回 `INVENTORY_INCOMPLETE`，不误称清除。对应 COS 原生跨页正向证据是单测，真实上海桶分页与 CAM 仍待现场授权验证。
- 完整 Web 本地尝试出现客户主数据和组织任职套件超时，未完成、未归咎于本功能或修改其他模块；相关控制台、菜单和返回路径定向回归另跑。真实 Chromium 使用隔离 Vite App 和认证 API fixture，不将浏览器结果当作生产服务端证据。
- 最终定向复测：API 78 项、Web 176 项、部署脚本 35 项、隔离恢复 Shell 编排、真实 Chromium 4 项、API/Web 构建、OpenAPI 契约、双站 Compose 配置、归档隔离、治理及差异空白检查通过。独立复审确认 systemd 无日志失败、Web 错误证据过期、盘点前缀及 API/告警时间口径四项修复关闭；未验收生产。
- 审查返修关注：只用可信计划运行/原版本与固定回执；浏览器撤下过期证据但不遮蔽新失败；保留观测断档和待确认清理；只列日备对象前缀；拒绝超范围、伪日期、伪版本和陈旧状态；首页、旧机应用、主备切换和对象删除均不改变。
