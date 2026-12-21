# 登记与人员管理五项优化实施计划

## 当前摘要

- [PR #290](https://github.com/JasonShu0722/QMS-2.0/pull/290) 已进入评审，#286～#289 均已回读关联。首版 3538c043 自动评审无发现，[Foundation #541 的 Web 分片 9](https://github.com/JasonShu0722/QMS-2.0/actions/runs/50780521210/job/156705690959) 未通过。已在本地复现，用户列表新增取消信号及禁用缓存参数，旧路由只读入口的测试仍断言仅有 URL。预留 V0.0.109-fix1，同步测试并复核原有权限、路由与列表断言，复验完整导航文件、类型和治理后在原 PR 复审。
- 2026-12-21 负责人批准[五项范围](2026-12-08-qms-followup-deletion-and-complaint-attachments.md#2026-12-21-本轮优化反馈)，本地验证通过后授权推进 PR 评审。五项已在本地实现，独立规格复核和质量审查通过。手机实机与现场标签待验。本轮授权到 PR 评审，不含合并、发布或回填飞书。
- 18:24（UTC+8）提交前核对本地和远端 main 均为 ee1288a6，当前开放 Issue、PR 引用和计划未发现版本冲突。复用 V0.0.109，以 `codex/v0.0.109-registration-user-optimization` 向 main 提交评审。仅纳入五项实现和对应证据、到期复核，保留工作区其他维护记录。主代理跟进当前候选的 CI 和评审，按下表映射到原 Issue。
- REQ-0049 对应 reczz28nzZ9zEbq9，P1，开发中，飞书版本 472。其余四项来自会话。原稿可按现有用户名、邮箱的大小写不敏感包含匹配加入 fullName，服务端在组织边界内返回完整列表，网页分页。无需新搜索接口，刷新复用名单请求，拒绝时须清空旧数据。
- 2026-12-21 17:25（UTC+8）核对本地与远端 main、开放 Issue、PR 引用和交付计划。已用及预留最高 V0.0.108，最近 PR #285 已合并。17:50 回查远端 main 仍为 ee1288a6。四个 Issue 分别跟踪，五项联合交付，统一预留 **V0.0.109 登记与人员管理优化**。提交前须再次核对，未创建标签或发布版本。

- 18:35（UTC+8）复查远端 main、PR、关联 Issue、计划和提交，未见同版本修复号冲突。fix1 仅更新导航测试与本记录。Web 旧路由文件用原时限复测，从 1 失败 3 通过转为 4 项全部通过，原只读权限断言保留，新增对 no-store 和活动取消信号的校验。Web 类型检查通过。修前、修后均有 Ant Design 表单实例未连接警告。详见 Git 外 pr-navigation-red、pr-navigation-green、pr-lint 日志。最新候选审查和 CI 以 PR 回执为准。

## 设计与验收

| 单元与负责人 | 实现边界 | 验证与失败处理 |
| --- | --- | --- |
| 01、03 [#286](https://github.com/JasonShu0722/QMS-2.0/issues/286) 主代理 | 客诉两类登记共享相机。AttachmentCameraDialog 在视频节点挂载后连接，清理捕获的节点和迟到媒体流。customer-ledger-editor 复用 ProcessTraceScanner 和原 tags 字段 | 延迟挂载、拒绝、返回、重拍、取消、重复扫码、保留手输与前导零、100 个上限。回归制程和来料扫码及附件上传。实机 HTTPS 复核相机和标签 |
| 02 [#287](https://github.com/JasonShu0722/QMS-2.0/issues/287) defect | ProcessDefectEditor 创建前本地暂存，创建后按 process-defect 关联。与相机共用面板，独立回退登记改动 | 选择文件、拍照、取消、扫描、失败只重试附件、详情、会话和只读。真实对象存储、Worker 和扫描验证 |
| 04 [#288](https://github.com/JasonShu0722/QMS-2.0/issues/288) roster | StructureAdministration 按当前直属节点读任职，避开摘要只列三岗的截断。沿用原管理授权、预览和保存，不覆盖其他节点 | 组织直属、切换部门和科室、多岗、空结果、刷新、越权拒绝、管理员可操作，真实组织隔离 |
| 05 [#289](https://github.com/JasonShu0722/QMS-2.0/issues/289) search | UserAdministration 与 AdminUserService 的名单查询，与 04 分开验收 | 跨页姓名、原搜索值、无匹配、跨组织同名、失效拒绝、迟到响应、网络失败重试，保留筛选排序分页 |

## 工作顺序和交付

1. 各单元定向测试先失败再实现并复测。主代理在 DTO 收敛后生成契约，按影响集成并核对既有指南与图谱，保留原有能力状态。
2. 在 qms-2.0 运行以下门禁，另用一次性 PostgreSQL 和隔离浏览器环境验证，禁止使用 55440。独立规格及质量审查后复核返修。

~~~powershell
corepack pnpm check:governance
corepack pnpm check:archive-isolation
corepack pnpm contracts:check
corepack pnpm --filter @qms/api test
corepack pnpm --filter @qms/web test
corepack pnpm --filter @qms/web lint
corepack pnpm --filter @qms/api build
corepack pnpm --filter @qms/web build
~~~

3. 按单元回退对应源码，保留业务记录。获准交付后补分支与 PR 或主线映射，核对目标版本、部署与逐项联合回归，未验保持开放，按授权依次关闭、回填并回读。复核前端指南中的媒体资源释放、组织可见性及失败恢复规则，业务操作写入现有使用指南。

## 2026-12-21 实施与验收记录

主代理负责客诉、共享相机、契约、联调、指南及证据。defect、roster、search 分别完成制程登记、直属名单和用户查询。spec_check 首轮指出跨组织树切换会丢失页签、扫码预览挂载时机和非法码问题。org_switch 修正左树切换，仅传递页签意图，新组织重新校验权限。主代理修正扫码并补回归。规格复核与 quality 独立质量审查均 PASS。之后仅同步相关测试、指南、版本和文档。未新增数据库迁移。

| 范围 | 结果与依据 |
| --- | --- |
| 01、03 客诉 | 原弹窗视频节点挂载前读取空引用，退出时清理又触发 `srcObject` 空引用错误。已复现并回归。拍照和扫码均等节点可用后启动，关闭时释放媒体流。零公里、售后分别在 390 × 844 Chromium 完成取消后保留表单、重开、重拍、扫码、登记。回读两单追溯码均为 `001-QMS-TEST`，照片已关联且扫描结果 CLEAN。扫码保留手输、去重，最多 100 个，每个最多 200 字符。测试视频含二维码，未实测手机镜头和现场码制。 |
| 02 制程 | Chromium 从手工登记选择文件、保存，真实 Worker 完成扫描并返回 CLEAN，详情包含同一附件 ID。前端回归覆盖暂存、取消、重试和会话切换。登记已成功时只补传剩余文件。拍照复用共享面板，制程实机拍照待验。 |
| 04 任职 | 新增 GET /api/v1/organizations/{organizationId}/position-members。组织、部门、科室只统计当前节点直属有效内部任职，不递归下级，按人分页并列出全部岗位。需要组织结构和用户双读权限。真实 HTTP 覆盖平台管理员成功、缺任一权限拒绝及组织隔离。浏览器验证直属岗位可见，点击「管理用户」可进入选择用户。保存、预览及保留跨节点任职由回归测试覆盖。 |
| 05 用户 | 17:57（UTC+8）只读回查[飞书 REQ-0049](https://larkcommunity.feishu.cn/base/B12bbPj4Ta9Usos1Y4xcbTiFnue?table=tbl4mISZxWdE2bG7&record=reczz28nzZ9zEbq9)，仍为开发中，版本 472。用户与任职名单沿用 GET /api/v1/admin/users，按姓名、用户名、邮箱不区分大小写包含匹配。浏览器按「林一」查询和刷新均为 200，独立数据库连接更新测试姓名后可见变化，离线保留名单并提示重试，恢复后刷新成功。真实 HTTP 覆盖第 21 条后匹配、异组织同名、无匹配、越权 403，前端覆盖迟到响应及 401/403 清空。 |

### 本地证据与限制

- 环境为 Windows、Node 24.21.0、pnpm 11.19.0。一次性 PostgreSQL 18、RustFS、ClamAV、Mailpit、API、Worker、Vite 和 Chromium 仅供本轮使用，未连接保留预览库。环境中断导致初次迁移 P3009，改用同一隔离容器中新库 reg1221_clean，迁移与种子 PASS。首次附件集成缺少加密样本路径，补齐真实样本及对象存储准备后单独复验。首次视频源不可用，改用 Chromium 测试视频后两类客诉均完成。已停止本轮进程并清除容器、卷、临时凭据和视频。
- PASS：API 单测 191 套 2855 项。真实集成账号、组织、制程共 74 项，文件生命周期 37 项，合计 111 项。契约生成与检查、归档隔离、Compose 配置、Web 类型检查、API 和 Web 构建通过。Vite 提示部分压缩后分块超过 900 kB。治理测试 53 项通过，文档、依赖和图谱治理通过。已在原图谱更新 4 项操作说明，补齐制程和客诉两篇指南及客诉截图，未提升发布状态。
- Web 按影响范围分批运行。客诉用例改为选择实际下拉选项，扫码和上传独立测试。制程跨组织用例等待目标元素的期限调整至 5 秒，保留原断言。组织任职用例按先显示名单、再进入历史任职的实际顺序验证。相邻回归曾因环境中断未完成，中断批次不计通过。核心 10 个文件分批复验共 246 项通过，组织结构管理 35 项通过，其中制程维护与组织结构管理末轮合跑 56 项。组织树切换另有 console-migration 78 项通过。
- 相邻任职、直属岗位、用户批量与生命周期测试首轮 36 项通过，2 项任职编辑在 30 秒超时。首次筛选未匹配用例，不计结果。按名称重新串行运行时，保存中切换页签、放弃草稿恢复基线两项在原时限下均通过（17.1 秒、17.3 秒）。制程物料扫码回填与来料 Reel 识别保存另有 7 项通过。以上 Web 分批去重合计 404 项，未把筛选外用例计入。
- 证据保存在 Git 外的 D:/WorkSpace/QMS-2.0-local/registration-20261221，主要包括 cam-red、scan-red、invalid-red2、web-target、web-recheck、final-panels、final-adjacent、assignment-final、scan-consumers、api-units、integration、attachment-int、browser2、browser5、browser7、final-gov 日志和脱敏截图。browser2 仅采信已通过的用户、任职和制程部分，客诉以 browser5、browser7 为准。
- NOT_RUN：全量 Web、完整阶段验收、手机 HTTPS 真机及现场标签、发布前性能与线上联合验收。验收人员后续用实际手机和标签复核加载中返回、重新授权、重拍上传、条码识别与回读。交付负责人在获准后核对版本、CI、发布结果和逐项回填，四个 Issue 保持开放。
