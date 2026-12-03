# QMS 首屏静态资源传输：本地实施计划

## 当前摘要

- 2026-12-03（Asia/Taipei）：用户先批准本地修改与验证，随后批准推功能分支并开 PR；不合并、不发布、不改 DNS 或生产代理。活动 checkout 实现基线为 `main` 的 `e9cdedd7`。
- [Issue #233](https://github.com/JasonShu0722/QMS-2.0/issues/233)：无代理强制刷新账号页，三个首屏 JS 的等待首字节均为 3.71 秒，而下载约为 52 秒、96 秒和 66 秒。实测公开入口未对两个大 JS 压缩；目标是在现有 Web Nginx 中减小首次传输量并让浏览器复用已下载资源。无 REQ / 台账记录。
- 版本 `V0.0.86`，功能分支 `codex/v0.0.86-static-asset-transfer`。分配前核对远端 `main`、本地提交、现有计划及可见 Issue / PR，版本预留登记在 #233；PR 与远端校验状态在 #233 接续记录。合并、生产 SHA、发布、公网回归与 Issue 关闭未执行；台账回填不适用。
- 本地工程：定向验证和独立规格 / 质量审查通过。真实 Nginx 返回的首屏三份 JS 和一份 CSS 合计从 3,108,874 字节降到 1,106,807 字节（减少 64.4%）；不代表实际白屏时长缩短了同样比例。

## 修改与回滚

- 仅修改生产 Compose 使用的 Web 镜像配置 `qms-2.0/deployment/nginx.conf`：真实存在的带哈希 `/assets/` JS/CSS 按 gzip 协商并长期缓存，缺失资源返回 404；保留其他静态文件、SPA 路由与 API 的原行为。不修改独立 TLS 模板、NPM 或应用代码。
- 回滚只需撤销这个 `location`，按既有 Web 镜像流程交付；当前仅本地验证，无生产回滚动作。

## 证据与接续

- [x] `corepack pnpm --filter @qms/web build` 通过，有既有大分块警告。使用临时本机端口和 `nginx:1.29-alpine`（1.29.8）：旧配置在声明支持 gzip 的带 `Via` 请求上返回原始 1,629,709 字节入口 JS，无压缩及长期缓存头；新配置下入口 JS 为 575,523 字节，`antd` 为 458,627 字节（原为 1,227,716 字节）。验证 `Vary`、不要求压缩时返回原文、解压字节一致、一年缓存头、账号页 SPA 回退及缺失哈希资源不缓存并返回 404。
- [x] `nginx -t`、`corepack pnpm check:governance`、`corepack pnpm check:archive-isolation` 和 `git diff --check` 通过。Production Compose 配置首次因未提供必填环境变量失败；使用仅供插值的本地占位值重新执行 `docker compose -f deployment/docker-compose.foundation.yml -f deployment/docker-compose.production.yml -f deployment/docker-compose.scanning.yml config --quiet` 通过，未启动服务。隔离 Web 容器只验证 `/api/` 仍转发且没有新缓存策略（无上游返回 502），未执行真实 API 业务、整阶段或生产公网验收。主代理实施和运行验证，独立审查规格与质量均通过。
- [ ] 今后若获准上线，按既有发布手册检查公网响应头，在受影响网络比较冷加载传输字节 / 白屏时长和普通刷新缓存命中；根据证据决定是否采用 CDN。当前无需新增运维规则；如公网验收证实，评估在 `qms-2.0/docs/OPERATIONS-RUNBOOK.md` 沉淀复测步骤。
