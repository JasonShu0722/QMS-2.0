# 维护、发布与故障处理手册

## API入库衔接运维（REQ-0037，发布候选）

入口`/console/api-ingestion`。先按接口及接收记录核查任务、逐行结果、错误字段和待确认差异，收件HTTP200/true只说明接收及登记成功。规则关闭只停止新自动任务；暂停/取消在任务入口执行，取消不回滚已写档案。系统故障或原配置者撤权造成BLOCKED时，修复环境/接口或由当前具备目标写权限的管理员填写原因显式重试；保留原配置者及实际授权者，不通过恢复旧账号权限绕过检查。

未完成/待确认正文不能手工删或自动清理，会继续占用原容量；积压达到上限须先处理、确认或有记录取消。历史导入最多100份/10000行，先固定历史范围提交，再启用新自动任务；旧历史或过期人工结果不能直接覆盖新档案。相同差异通过关联条目追溯有效待确认，错误字段只含受控路径，不将完整来源值贴入日志或Issue。

本轮新增152链中的最后三个迁移：入库表、权限目录、错误字段/重复来源关联及水位。发布前仍执行加密快照；恢复必须同时保留任务、规则快照、来源正文和密钥。旧镜像没有新输入保护与队列语义，优先向前修复。新内部功能默认由有效platform:admin在既有组织边界内获得；业务来源启用、生产规则配置和大容量恢复证明仍按实际授权和验收分别执行。当前运行/部署事实见[实施计划](../../docs/superpowers/plans/2026-11-14-qms-api-ingestion-phase-2-stage-1.md)。

下方“一期本地候选”是历史记录；当前回执、容量、删除和接收协议以[API接入管理](API-INTEGRATION.md)为准，管理页已不展示最近自动清理时间，异常以当前计账、日志和Worker事实核查。

## API 接收一期运维（REQ-0036，本地候选）

接口管理入口 `/console/api-integrations`；公网地址由 `QMS_PUBLIC_BASE_URL` 配置，新增表/迁移不自动创建接口或赋权。异常时先核 `X-Request-Id`、当前接口状态/凭据有效期、来源 IP、频率和容量，再查接收记录及请求结果；辅助明细可能缺失，不能据缺记录判定未提交。外部收件不要求Idempotency-Key，每次请求独立保存并分配服务端检索编号；结果未知先查接收记录，重试可能新增记录。容量满时拒绝新收件，不能覆盖旧消息释放空间。管理操作幂等保护继续适用。

泄露时撤销对应机器凭据，必要时停用接口；不要删除历史收件或密钥。Worker 每轮有界清理，管理页显示最近成功/失败事实；故障后核实际正文及接口/组织计账，再恢复流量。轮换及隔离恢复遵循[数据保护](DATA-PROTECTION.md)，恢复后先停用接口，未核对凭据/到期和容量前不对来源开放。调用说明、限制及生产启用清单见[API 接入管理](API-INTEGRATION.md)。

## REQ-0034 统一业务页面发布（2026-11-01）

V0.0.39含fix3已发布`588089438d1eb2017a938e7844b747faddfb883f`，[PR91](https://github.com/JasonShu0722/QMS-2.0/pull/91)及main各24CI/各231文件3261项Web通过，[部署41245832801](https://github.com/JasonShu0722/QMS-2.0/actions/runs/41245832801)前置加密快照→141链无待执行→同SHA API/Worker/Web健康→成功出口与公网新JS/CSS已分别核实，builder回收1.502GB。Worker READY及deployed-sha由同版脚本强制成功出口支持，未另取SSH marker/原Worker stdout；不是异地灾备或人工业务验收。

完整证据、原失败和负责人待验清单见[计划7.6](../../docs/superpowers/plans/2026-10-31-qms-business-pages.md)及Git外`machine-release-verification.json`。生产赋权/删除、关闭Issue、Base回填未执行；最终发布记录与来源索引仅本地归档提交待同步，运行/规范已远端同步，不为了归档无运行变化重复部署。

## REQ-0032 CP-2 运行发布确认（2026-10-30）

[PR85](https://github.com/JasonShu0722/QMS-2.0/pull/85) / V0.0.37已部署 `89c2ddde71b97683805487729f230b357aef63f6`。精确PR及main各16CI成功、同head审查无发现，[deploy41042556792](https://github.com/JasonShu0722/QMS-2.0/actions/runs/41042556792)实际成功；迁移前加密快照→五追加迁移/141链→同SHA API/Worker/Web与健康→公网新bundle `index-v5CJ-axp.js`、六契约/六匿名401均机器核验通过，部署后默认builder cache回收1.515GB。完整证据及最终人工清单见[总计划](../../docs/superpowers/plans/2026-10-29-qms-management-console.md)。

两个管理控制台功能检查点均已实际发布；下方候选/“尚未发布”段保留历史范围。当前只确认机器发布，不是完整阶段或人工角色、多窗、视觉验收；外部连接器仍未接入。新观测读取权限不自动授给存量账号或platform marker，本次未生产赋权/来源转换/绑定启用/外发/关闭REQ和Issue/飞书回填；heartbeat保持删除。


## REQ-0032 CP-2 观测与面板候选（2026-10-30，尚未发布）

[Issue83 / V0.0.37](https://github.com/JasonShu0722/QMS-2.0/issues/83)已按负责人验证反馈继续开发。当前候选包括真实HTTP分钟聚合与受控查询、内部数据交换四阶段metadata/幂等receipt、各拥有者服务安全汇总、实际Worker及按请求PDF执行回执，以及三个正式观测页面和首页摘要。分项审查、真实红绿、父独验及整合状态以[总计划当前摘要](../../docs/superpowers/plans/2026-10-29-qms-management-console.md)为准；这不代表CP-2已发布或人工验收。当前运行仍是下方CP-1的a15b68d。

新增 `console:api:read`、`console:exchanges:read`、`console:services:read` 只登记受控目录，不批量授予存量账号，也不从platform marker自动派生。默认精确组织，平台未归属HTTP/globalWorker事实须新读权、真实平台资格及显式PLATFORM。组织不返回globalproducer/drop/counter；权限变化、迟到请求及多窗会话沿原机制重验清敏。

API只保存有界静态模板/分钟/耗时桶，不存原URL/query/body/cookie；未知/拒绝不从参数或home伪归组织，7天限批清理。固定批次与锁后回执处理未知COMMIT，停机有界排空/关闭gate；持续DB故障或进程丢失前未落盘窗口仍UNKNOWN，不承诺准确无损。交换只保最小metadata，transfer/validation/processing/reconciliation独立，批次与记录不混算，30天有界清理；正式sources仍空/未接入，真实测试Worker/loopback不注册生产，不代表IMS/MES业务联调。

运行面板只组合Outbox/File/Identity/TaskNotification公开端口，不跨读领域私表或任意探活。配置不等于服务在线，RECENT_RESULT仅最近事实；PDF是每请求线程渲染事实，不代表最终请求/业务审批成功；Worker计数为最近周期快照，耗时自producer开始。最新回执7天限批清理，旧执行/迟到STARTED不覆盖最新，写入故障不破原业务。页面不提供原报文导出、外部补传/重放、重启或授权旁路。

单元/CI、生产发布与人工角色/多窗/视觉验收继续分层；无授权不自动合并部署、转换生产来源、启用绑定、发送外部系统数据或关闭/回填需求。heartbeat保持删除。下方“CP-2未交付”是当时运行版本范围，不与本地候选混记。


## REQ-0032 CP-1 运行发布确认（2026-10-30）

[PR84](https://github.com/JasonShu0722/QMS-2.0/pull/84) / V0.0.36含fix1已部署 `a15b68d0b692f1f70372b3ce70e52ac4ec25c977`；精确PR/main各16项CI成功、PR同head审查无发现，deploy40998606131实际成功。迁移前加密快照→2份迁移/136链→同SHA API/Worker/Web与健康→公网六新契约/index-DoHWJMZd.js/四匿名401机器核验通过；部署后默认builder cache实际回收4.615GB。完整证据和人工角色/多窗/视觉清单见[总计划](../../docs/superpowers/plans/2026-10-29-qms-management-console.md)。

这是CP-1机器发布，不是完整控制台或人工业务验收；CP-2观测/外部连接器未交付。生产来源转换、额外赋权删除、绑定启用、关闭REQ/Issue和飞书回填未代办。下方本地候选、旧失败及“只到PR”文字保留历史范围，当前以本节和总计划最新授权/运行事实为准。


本页提供操作顺序和证据要求。具体参数以[数据保护](DATA-PROTECTION.md)、[平台交接](PLATFORM-HANDOFF.md)、[附件](ATTACHMENTS.md)、[邮件恢复](EMAIL-RECOVERY.md)为准。这里不声称已部署监控、已配置告警或已完成生产灾备演练。

## REQ-0032 CP-1 候选边界（2026-10-30，未发布）

候选入口为个人账号新窗口按钮及 `/console`，共用原登录。首页组合公开失败队列、四类待配置与最近审计，不是实时健康监控；不可用、授权变化和无汇总分别呈现，不能以零值或局部成功宣告系统全绿。API/数据交换/运行服务面板属于未交付的 CP-2。

本轮追加迁移仅扩充直属岗位及兼容归档存储，不批量转换生产角色/任职。生产来源操作仍须精确预览与单独批次授权。136 份迁移的一次性资源证据与生产恢复分开；旧累计隔离库失败保留，不能用新净库通过宣称大体量生产性能验收。

负责人已退出夜间模式、heartbeat 已删除，当前只到 CP-1 PR 检查点，不自动合并/部署或启动 CP-2。既有快照先行、精确来源 SHA、API/Worker/Web 同 SHA 及公网契约/资源核验顺序保留，不能以本地构建或旧 CI 替代。接续见[总计划](../../docs/superpowers/plans/2026-10-29-qms-management-console.md)。

试点前的隔离数据库观测和真实备份恢复演练入口见[运行观测与演练准备](OPERABILITY-READINESS.md)；该入口只证明一次性环境中的采样或恢复结果。

## 环境与定位入口

Windows 新会话先加载仓库外的 `D:\WorkSpace\QMS-2.0-local\Enter-Qms.ps1`，然后在 `qms-2.0/` 执行：

```powershell
node --version
corepack pnpm --version
corepack pnpm check:governance
```

当前唯一支持的运行时是 Node.js `>=24.21.0 <25`，固定验证版本为 `24.21.0`；包管理器为 pnpm `11.19.0`。版本以各 workspace `package.json` 的 `engines` 和 `packageManager` 为准，并与 CI、Docker 一起评估升级。出现版本警告先核对 `Get-Command node`，使用正确环境后重跑。环境问题与产品缺陷分别记录。

## 故障诊断

发布迁移前必须出现 `Pre-migration encrypted database snapshot verified: <完整SHA>`，随后才执行 Prisma migrate。备份失败、root 权限/目录安全检查失败或解密核验失败会阻断部署；不得删掉检查点来放行。实际路径、独立密钥、恢复到隔离空库和本机快照限制见[数据保护](DATA-PROTECTION.md)。同 SHA 重跑保留旧快照并生成新随机快照，不需要覆盖或删除既有文件。

| 现象 | 只读排查顺序 | 恢复成功的证据 |
| --- | --- | --- |
| 登录或权限拒绝 | 复现时间与 traceId → 会话 → 用户/组织状态 → 功能权限 → 数据范围 → 节点规则 | 原允许场景恢复，原拒绝场景仍拒绝 |
| 待办或通知缺失 | 业务事务与审计 → Outbox → Worker 存活/租约 → 投影 → 实时受众授权 | 事件被处理、待办唯一、无重复通知；不能以 HTTP 成功代替 |
| 邮件未到达 | 申请结果 → 加密投递任务 → Worker 租约/尝试 → SMTP 结果 → 收件验证 | 测试邮箱真实收到且凭证按预期单次有效 |
| 附件不能下载 | 领域授权 → 上传完成核验 → 固定对象版本 → 扫描事实 → 当前状态 | 合法资源可读取，隔离和撤权场景仍拒绝 |
| 冲突或重复操作 | 幂等键与请求摘要 → expectedVersion → 锁顺序 → 事务与回执 | 无重复副作用，409 可解释，失败无部分写入 |
| 恢复失败 | 备份格式/密钥 → 目标库/桶隔离 → 完整性 → 迁移 → 对象引用 | 新隔离环境中逐项一致性和实际读取验证通过 |

先保留脱敏证据，再提出最小修复。禁止直接改状态表“清掉失败”；Outbox 重试通过已有授权接口 `/api/v1/outbox/failures/:id/retry`，依据当前生成契约提供请求，记录重试审计并验证幂等。未知事件归属不放行。相同尝试没有新证据时改查下一层，不无限重试。

## 发布与恢复

1. 固定源码提交和未提交差异、镜像标识、迁移集合、目标环境和操作负责人；任何验收结果都关联这一范围。
2. 按[开发治理](DEVELOPMENT-GOVERNANCE.md)执行阶段及发布门禁；失败或缺配置时停止发布。保留预览库 55440 不用于验收。
3. 核对配置与密钥来源、实际 TLS/代理、SMTP、对象存储、Worker、容量和回退路径。备份前停写与恢复目标要求见数据保护，不能以“备份文件存在”证明可恢复。
4. 在一次性资源验证迁移、历史数据、真实主链及恢复后的一致性；记录实测恢复耗时和恢复点。RPO/RTO 由目标环境明确，不在此假定已达标。
5. 按授权执行目标环境发布，验证登录、权限拒绝、Worker 与附件关键链；失败根据预定条件回退镜像或进入隔离恢复。不可逆迁移不能只靠旧镜像恢复。
6. 记录最终环境、结果与未覆盖项，清理本任务一次性资源；失败恢复目标不切入业务流量。

### 双服务器部署与磁盘治理（Issue #291）

Foundation 完整核验通过后，部署工作流分别运行 `legacy`（`qms.bigshuaibee.cn`）和 `main`（`qms.ics-quality.com`）两个目标。两台服务器使用同一受检 SHA，在本机部署锁内独立检查、构建、判定成功和清理。过期任务与失败部署不执行删除。一台失败不扩大另一台的清理范围。

- `main` 在 API、Worker、Web 健康，公网登录页、OpenAPI 及 HTML 核对通过，`/opt/qms2/deployed-sha` 更新并解除迁移标记后记录成功。核对 `Deployment successful`、版本标记及公网入口。
- `legacy` 在 API 和 Web 备镜完成、核实本机标签可读及受检 SHA 仍有效后记录成功。核对 `Standby images prepared`。不启动业务、不迁移数据库、不更新主站部署标记。镜像就绪不代表应急站已恢复或备份已同步。
- 每台构建前检查 Docker 数据目录和 `/opt/qms2` 所在文件系统。低于 20 GiB 预警，低于 10 GiB 或读数异常阻止本机构建，尝试打印清理预览。空间不足时不绕过门槛，可在锁内先处理已核准存量，见下文。

#### GitHub Actions 配置与首次治理

在仓库 Settings → Secrets and variables → Actions → Variables 仅使用仓库变量 `QMS_DEPLOY_CLEANUP_APPLY`。两台服务器的镜像与构建缓存共用此值。未设或 `0` 仅预览，非法值告警并仅预览，精确值 `1` 在首次审核已完成的主机上启用后续自动清理。旧的 `QMS_DEDICATED_BUILDER` 不再读取。改回 `0` 对后续工作流生效，不中断已经启动的任务。

1. 新版本首次合并前保持未配置或 `0`。两个部署任务会分别输出本机清单。即使原值为 `1`，缺少本机首次审核回执也强制预览。先检查 `target`、`sha`、`dry_run`、`Retain rollback`、`Pending history`、`Candidate image`、`Candidate cache`、`Skip image`、告警及磁盘读数。核实共享机其他服务未出现在候选中。
2. 每台的 `/opt/qms2/successful-images` 按成功顺序记录 SHA 和两个镜像 ID。仅按本机记录与真实镜像配对选取最近三套完整历史，不按镜像创建时间推断成功。少于三套时仅列出待核对镜像，不能首次执行。可以等待更多成功部署，或用对应主机 Actions 历史、完整 SHA、当前镜像 ID 和版本核验资料补录，证据不足时保留。仅在首次治理前补录，按由旧到新提供 1 至 4 个早于本机记录的成功 SHA。若尚无本机记录，需包括最近一次成功版本及其前三套完整历史。不能把失败、过期或仅构建完成的主站版本当作成功版本。
3. 在每台机器的受审 `qms-2.0` 目录以 root 运行预览。示例中的 `target` 换成本机实际角色。若本次构建前即因空间不足中止，可先使用同一受审版本的 `deploy-cleanup.sh` 与 `deploy-builder.sh` 进行独立预览。这两个脚本必须同目录，不能用旧版清理命令。

```bash
export QMS_DEPLOY_TARGET=main  # 备用站填写 legacy
history_args=()
# 仅在补录历史时改用下行，替换为已逐个复核的完整提交号
# history_args=(--verified-history "$oldest_sha" "$middle_sha" "$newest_sha")
DRY_RUN=1 bash deployment/deploy-cleanup.sh "${history_args[@]}"
```

4. 将两台的候选明细、保留版本、历史补录及各自 `review_sha256` 提交负责人确认。首次实际删除必须另行批准。仅在批准后，用同一目标、相同历史参数及该机已确认的摘要执行一次。脚本重新取得部署锁并重算候选，摘要不同就停止。若出现部分失败，先重新预览，已补录记录无需重复传入，按新清单重新核对。

```bash
DRY_RUN=0 bash deployment/deploy-cleanup.sh --apply "$approved_review_sha256" "${history_args[@]}"
```

5. 核查每台的清理数量、保留镜像可读性、业务健康及空间变化。首次成功执行会留下 `/opt/qms2/cleanup-approved-v1` 审核回执，不手工创建。两个目标完成审核并获准启用后，将唯一仓库变量设为 `1`。核查后续多轮成功部署中两个目标均按预期执行。

#### 清理范围与告警

只考虑本机 `qms2-foundation-api` 和 `qms2-foundation-web` 的完整提交号标签，Worker 共用 API。保护现役、最新成功备镜、已部署标记、所有容器（含停止容器）按 ID 或配置引用的镜像及另三套完整可回滚历史。失败或残缺镜像须核实项目和服务标识，无标签镜像还须核实专属版本标识且无其他标签和仓库引用。逐项复查后精确移除，引用不明则跳过。不得执行全局清理。数据库、卷、业务文件、备份、密钥与其他服务均不参与，保留部署前快照和校验。

核对历史镜像时，用 Docker inspect 的 JSON 值区分标签缺失与空字符串。仅当两个 QMS 标签均缺失时，带版本标签的旧镜像才可按 Compose 项目 `qms2-foundation` 和对应服务 `api` 或 `web` 核对。任一 QMS 标签存在时，提交号和服务必须同时精确匹配。空串、字面量 `<no value>`、单边缺失和冲突均不能回退到 Compose 判定。归属核对通过后仍须检查容器引用、别名、历史保留和首次审批。

部署使用现有 Buildx 创建或复用本机专属 `qms2-deploy` 构建器（`docker-container` 驱动，单节点，显式加载到本机），不更改默认构建器。仅 QMS 部署可使用该名称。准备或构建失败时退回原 Compose 构建，本次禁用缓存回收并告警。仅在核实本机上下文、节点、驱动、运行状态及专用标识后按可回收记录 ID 清理。旧共享缓存保持原状。构建器拉取失败时先排查本机镜像来源和 Buildx 版本，不得用默认构建器清理替代。

镜像源排查先核对宿主已配置的 HTTPS 地址和基础镜像清单摘要。标签可能更新，摘要不同时先复核上游版本。宿主连通不能证明独立 BuildKit 能拉取。仅对 QMS 专属构建器配置已核实的来源，并在该构建器中验证两种基础镜像及本机加载结果，不修改全局 Docker 配置。若配置只写入专属构建容器，重建该容器时须重新核验配置。

核对缓存清单时先检查 `docker buildx du --help`。支持 `--format` 的客户端按指定构建器读取。Buildx 0.27 等缺少该选项时，仅在已核实的专属节点内以 `buildctl du --format` 查询本地 BuildKit 套接字，按 `InUse` 的反值判定可回收。读取失败或格式异常时跳过缓存并告警，首次审批执行会在写入历史或删除任何镜像之前停止。排除故障后重新预览。两条路径均只对专属构建器按清单中的 ID 过滤回收。

Actions 对清理失败单独告警，保留已成功的业务部署。`image_candidates`、`images_removed`、`cache_candidates`、`cache_removed`、`skipped` 分别报告镜像候选、移除数、缓存候选、回收数及跳过的镜像数。按文件系统输出 `before_bytes`、`net_free_bytes` 和 `remaining_bytes`，同一文件系统不重复累计。并发写入可能导致净增为负，不能用镜像逻辑大小推算物理回收量。回滚时先确认目标镜像 ID、备份与数据库兼容性，执行既有获批恢复流程，不能因镜像存在而直接降级数据库。

批量账号迁移 "20261210113000_batch_accounts_ready_for_appointment" 首次执行前会停止旧 API，随后启动包含任职校验的新 API。若迁移或启动失败，保留旧 API 停止状态。值班人员核对正式库、Prisma 迁移记录及加密快照，解决失败后按现有流程解除迁移标记，再重跑部署。脚本读取现存 API 容器的连接配置，并通过只执行数据库探测命令的候选镜像验证目标库。需要回退到迁移前的 API 时，须先核对数据库回退范围与迁移后写入，使用经批准的数据恢复方案。

`legacy` 沿用现有 Actions Secrets。`main` 分别使用 `QMS_DEPLOY_HOST_MAIN`、`QMS_DEPLOY_SSH_KEY_MAIN`、`QMS_DEPLOY_KNOWN_HOSTS_MAIN`。在每台主机准备各自的 `/opt/qms2/secrets/qms.env`、反向代理 Docker 网络和 TLS 入口，确保 `QMS_PUBLIC_BASE_URL` 与目标域名一致。两台仓库先尝试匿名 HTTPS，失败后使用经主机密钥校验的非交互 SSH。`main` 使用 `/root/.ssh/qms-repo-main`，`legacy` 沿用部署用户的 SSH 配置。仓库只读密钥与 Actions 登录主机的密钥独立。

### 公开静态 CDN 发布与回退

`qms-static.ics-quality.com` 只绑定公开静态 Worker（`deployment/cdn-worker.mjs` 和独立 KV），不接管正式站点入口。Worker 只接受无查询参数的哈希 JS/CSS 的 `GET` 和 `HEAD`，不回源、不转发请求头；HTML、API、附件、压缩旁文件和未登记路径不能通过该端点访问。

主机无 `/opt/qms2/secrets/cdn-assets.env` 时用同源 HTML。准备好独立 KV、Worker 和测试后，在主机外部安全地配置该文件（常规文件，`root:root`、权限 `0600`）；其中 `QMS_CF_ACCOUNT_ID`、`QMS_CF_KV_NAMESPACE_ID` 与生产 Worker 的 `ASSETS` 绑定一致，`QMS_CF_ASSET_TOKEN` 使用仅有目标账号 KV 写权限的专用凭据。凭据不进入 Git、浏览器、Web 容器或发布日志。备用主机不上传、不激活 CDN。

首次与后续每次发布均从同一候选 Web 镜像提取清单和资产，保留同名同字节及旧版本对象。迁移和换容器前上传缺项，再走公网验证全部 MIME、CORS、公开缓存策略和解压后 SHA-256。出现覆盖冲突、发布失败、内容不同或凭据不合法时停在换版前，不切生产 HTML；启用后须回查正式页面资产域名、会话 API 同源、关键页面冷暖加载和按需分包。新资产类型需明确公开范围再更新规则，不扩大到私有对象。

CDN 故障时可保留当前已部署镜像，只用生产 Compose 参数和 `QMS_WEB_CDN_ENABLED=0` 重建 `web` 容器（`up -d --no-deps --no-build --force-recreate web`），核对 `/login` 恢复同源；不触碰数据库、API、Worker 或正式 DNS。若要在下一次发布也保持同源，先把 CDN 凭据文件移出该固定路径。旧哈希不可随发版清理，另行盘点已打开的旧页面和回滚保留范围。

某一目标失败时按该主机的日志、迁移标记和最近成功 SHA 恢复。前置问题解决后可重跑该部署任务，脚本仍重新验证源分支 SHA。

主站日常发布要求 `qms-pg-backup.service` 已固定正式库；核对在线 API 实际连接、候选 API/Worker 数据库和本机 PostgreSQL，不匹配即中止。加密快照显式备份已核对的目标库，不使用 PostgreSQL 容器的旧默认库。不重建 PostgreSQL、RustFS 或 ClamAV；仅在快照成功后迁移并更新 API、Worker、Web。首次安装及基础设施变更另按运维流程执行。进入迁移前若已有未解决的 `migration-started-sha` 则中止；迁移、启动或探活失败时保留迁移标记与快照，交由值班人员核查。新部署完全健康后更新 `deployed-sha` 并移除迁移标记。

## 维护触发条件

已观察到、需要跟踪到关闭的事项登记在[维护事项台账](MAINTENANCE-REGISTER.md)；复核期限和来源变化由 `check:maintenance` 检查。下表继续定义日常触发类别，不能把未记录的告警或演练描述为已上线。

| 触发 | 处理要求 |
| --- | --- |
| 文档到期或依赖来源变化 | 比较差异、同步正文，记录复核者和理由，再更新摘要 |
| 安全公告或依赖停止支持 | 查官方公告并关联当前锁文件，按影响分析安排补丁与回归 |
| 通知积压、失败或扫描长时间隔离 | 记录队列最老年龄、数量、租约与错误分类；基于环境基线确定阈值和告警责任人 |
| 备份接近工具容量边界 | 提前评估容量方案并演练；不得放宽完整性检查或默默截断 |
| 密钥、证书或对象保留政策变化 | 按原手册演练轮换和恢复，保留历史解密能力与审计 |
| 同类故障再次出现 | 回顾根因、检测缺口与措施，补原场景回归并验证防复发 |

本表是维护触发清单，不创建后台定时任务。生产指标采集、阈值和通知渠道需要后续环境配置与验收。

## 故障复盘记录

在对应阶段或维护计划记录：时间线、影响范围、源码/环境、脱敏现象、根因证据、失败尝试、修复与恢复命令、允许/拒绝回归、清理状态、防复发措施、负责人和复查日期。原始日志、trace、备份与秘密保留在 Git 外，只登记脱敏结果。
