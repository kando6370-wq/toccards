# Linux 测试环境部署

本目录是当前 dev 业务环境，启动独立 PostgreSQL、Node API 和 Caddy/Admin；离线模式使用 Node 静态服务。prod 保持原 Cloudflare 部署，旧 CF dev 业务 Worker 不再发布。dev 业务数据和图片使用 Linux 本地资源；旧 App／插件向量检索与当前 App pHash/OCR 检索分别经 HTTP 复用独立 CF 识别服务，Apple Sandbox 通知经独立 CF 回调代理进入 Linux。

Linux 部署资产已通过 `19a6ac4` 合入；2026-09-15 已将 `dev-inner` 整改发布到 kd201 现有实例，复用原目录与数据卷。旧向量适配固定请求 `VECTOR_RECOGNITION_BASE_URL` origin 下的 `/recognize`；当前 App 的 pHash 路径请求 `PHASH_RECOGNITION_BASE_URL` origin 下的 `/recognize`。服务器受控扫描、额度与收藏写库的历史验证不自动覆盖新 pHash/OCR 真实图片链路。发布清单与回滚位置见[验证记录](../../docs/releases/v1.1.0/05-delivery/VERIFICATION.md)，当前识别增量见 [v1.1.3 扫描链路](../../docs/releases/v1.1.3/01-flows/scan-recognition.md)。

2026-09-21 历史运行检查点：kd201 watcher 已发布扫描 Free 额度整改 `dev@baf0d7b`，release 为 `branch-dev-baf0d7b53681-20260921151308`。manifest、`current` 与 `last-deployed-sha` 一致；API/DB healthy、Web running、migration exited/0，ledger 为 14 项且最新为 `0013`。发布前 1,121,082,954 字节 custom-format 备份已由 PostgreSQL 18 容器通过 `pg_restore --list`；运行 API bundle 与 release 文件 SHA-256 一致，prod 未部署。后续仅含 Flutter/文档/Agent 规则的 `dev` 提交不会触发 Linux 重建，watcher 的 `last-seen` 可领先 `last-deployed`。

2026-10-09 14:19 历史回读：既有 watcher 已发布干净的 `dev@b621d76`，release 为 `branch-dev-b621d76501e6-20261009140959`；current、manifest、last-seen 与 last-deployed 一致，失败标记不存在。原 PostgreSQL 18 数据卷与私有环境文件保留，无待执行 migration；1,135,398,457 字节备份通过目录可读性检查，API/DB healthy、Web running，插件合成向量与详情对照通过，prod 未改动。Windows/Linux HTML 的 CR 差异及其他未验项见 [v1.1.1 验证记录](../../docs/releases/v1.1.1/05-delivery/VERIFICATION.md)。

后续 2026-10-12 的 `dev@e8d1dd9` 独立验收见 [v1.1.2 历史证据摘要](../../docs/releases/v1.1.2/03-data-api/app-backward-compatibility-ai-guide.md#63-保留的历史证据摘要)。这些记录不代表当前服务器状态，源码或文档核对不能替代运行环境回读。

2026-12-10，Android 安装修复合入 `dev@d6b98d40`。kd201 监听器在 11:28 读到该提交，仅推进 `last-seen-sha`。本次按内测交付要求，通过此部署记录触发 kd201 完整重建，沿用既有备份和健康检查。[Android 安装反馈回归](../../docs/releases/v1.1.5/05-delivery/android-install-regression-20261210.md)

## 前置条件

- Linux 服务器已安装 Docker Engine 和 Docker Compose Plugin。
- 测试域名已解析到服务器；首次验证也可直接使用 `http://服务器IP:8080`。
- 已准备独立测试 JWT secret、CF 识别 origin 和需要启用的 OAuth/Apple/邮件测试配置。
- 若启用 `.env.example` 中的 `NODE_USE_ENV_PROXY`，API 容器需使用 Node 22.21.0+；HTTP(S) 代理和 `NO_PROXY` 的当前配置见[外部服务配置与代理](../../docs/linux-test-environment/README.md#外部服务配置与代理)。
- PostgreSQL 使用 18，安全补丁最低为 18.6；标准镜像默认 `postgres:18.6-alpine`，离线镜像安装 `postgresql-18`。两种方式均显式保留 `PGDATA=/var/lib/postgresql/data` 与现有 `postgres-data` 卷，避免因 18 镜像默认目录变化读到空目录。
- Node 使用 22.23.4 或更高的 22.x 补丁，标准 Caddy 使用 2.11.8。离线运行镜像来自宿主 Node，必须单独满足补丁要求，更新在线镜像配置不会替换宿主运行时。安全升级与尚未执行的环境验收见 [技术栈安全升级](../../docs/releases/v1.1.4/02-architecture/security-stack-upgrade.md)。

## 可选插件免登录识别

插件入口 `/api/v1/extension/recognize` 需要独立 `EXTENSION_RECOGNITION_KEY`；不配置时仅该入口返回 503，不影响既有 API。`EXTENSION_RECOGNITION_REQUESTS_PER_MINUTE` 默认 60，仅控制每 IP 的短时间请求，不扣 App 扫描额度。`EXTENSION_TRUST_PROXY` 默认 false；只有 Node API 不对外直连、请求经仓库私有 Caddy/离线代理时才能显式设为 true，否则必须忽略外部转发头。内存限频只在单进程有效，重启清零。

完整请求、代理边界、停用方式与发布状态见 [插件接口契约](../../docs/releases/v1.1.1/03-data-api/extension-recognition.md)。不要复用 JWT Secret 或把真实插件 Key 提交到仓库。

## 可选订阅展示配置

新模块使用 `.env.example` 中独立的 `APP_STORE_CONNECT_*` 团队 Key／App／组配置，以及显式 Lifetime 范围和展示准入列表；这些均可空，缺失只关闭新目录和相关配置写入，不修改既有 Apple 验单凭据。启用新模块前需应用 PostgreSQL `0014_subscription_display_config`，不涉及 D1。目录读取、三个准入条件、结果核对和回退边界见 [服务端合同](../../docs/releases/v1.1.2/03-data-api/subscription-display-config.md)；没有自动替换服务器私有环境值。

## 日常 dev 发布命令

在开发机仓库根生成可检查的发布包：

```bash
pnpm --filter @kando/workers-api deploy:dry-run:dev
```

该命令构建 Admin development 和 Linux Node API，在 `apps/workers-api/.wrangler/linux-release-*` 生成目录与 `.tar.gz`，不连接 SSH、不运行迁移。发布清单记录 Git SHA、分支、构建时间及工作区是否包含未提交改动；dirty 发布包不能被描述为纯提交版本。只复制明确列出的部署文件、业务构建产物和 migrations，不包含 `.env`、密钥或数据卷。

实际发布使用已配置且验证主机密钥的 SSH 别名或 `user@host`，例如 PowerShell：

```powershell
$env:TOCCARDS_SSH_TARGET = 'user@192.168.50.201'
pnpm --filter @kando/workers-api deploy:dev
```

SSH 使用非交互密钥/agent 登录和严格主机密钥检查。包上传到该账号 `~/apps/toccards-test/incoming/`，复用 `ci/deploy-release.sh` 完成预检、备份、版本化发布和应用回退；服务器私有配置仍在 `~/apps/toccards-test/shared/.env`。没有 SSH 配置时命令会明确失败，不会回退到 CF。失败时本机发布包及服务器收到的目录保留供诊断，成功也不自动清理历史发布/备份。

`build:dev` 是 Linux dev 构建入口，`build:linux` 保留为兼容别名。`dev` 仅在当前主机编译并启动 Node API，需要预先注入 `loadLinuxRuntime` 所需环境变量；在开发机直接启动时应提供可达的 PostgreSQL 地址，Compose 发布则必须使用容器内的 `db:5432`。

默认使用 Docker 官方 `node`、`caddy` 和 `postgres` 镜像。如果服务器无法访问 Docker Hub，可在 `.env` 中将 `NODE_IMAGE`、`CADDY_IMAGE`、`POSTGRES_IMAGE` 改为企业已审核的镜像代理地址，不需要修改 Dockerfile 或业务代码。

如果服务器完全无法拉取 Node/Caddy 镜像，但已安装 Node.js 22 且存在一个与宿主机同发行版的本地 Docker 基础镜像，可使用 `docker-compose.offline.yml`。该模式把宿主机 Node 22 及其动态库封装为本地运行镜像，直接装载已在开发机完成的 API/Admin 构建产物；业务代码、PostgreSQL schema 和环境变量与标准 Compose 模式相同。

## 首次部署

```bash
cd deploy/linux
cp .env.example .env
chmod 600 .env
```

编辑 `.env`，至少替换：

- `POSTGRES_PASSWORD`
- `DATABASE_URL` 中对应密码
- `JWT_SECRET`
- `VECTOR_RECOGNITION_BASE_URL`：必填 HTTP(S) origin，例如 `https://recognize-vec.tcgcard.fun`，不包含路径、凭据、查询参数或 fragment。
- `PHASH_RECOGNITION_BASE_URL`：必填 HTTP(S) origin，当前为 `https://recognize.tcgcard.fun`，不包含路径、凭据、查询参数或 fragment。
- `LINUX_TEST_SITE_ADDRESS`
- `ALLOWED_ORIGINS`

如果使用 IP 和 HTTP：

```dotenv
LINUX_TEST_SITE_ADDRESS=http://服务器IP
HTTP_PORT=8080
ALLOWED_ORIGINS=http://服务器IP:8080
```

现有 App test 默认请求 `http://192.168.50.201:8080/api/v1`；Admin development 构建使用同源 `/api/v1/admin`，本机 Vite 代理到该内网服务。Flutter Web 的 `pnpm app:chrome:dev` 固定使用 3000 端口，服务器 `ALLOWED_ORIGINS` 应包含 `http://localhost:3000`、`http://127.0.0.1:3000`。2026-09-15 已备份并更新 kd201 的识别 origin、这两个 CORS origin 和 PostgreSQL 标准镜像配置，其余配置与私密值保留。

启动：

```bash
docker compose --env-file .env up -d --build
docker compose ps
docker compose logs --tail=100 migrate api web
```

健康检查：

```bash
curl -fsS http://服务器IP:8080/api/v1/health
```

预期响应：

```json
{"status":"ok"}
```

## 离线镜像部署

先在仓库根执行 `pnpm --filter @kando/workers-api build:linux`，再将仓库及构建产物复制到服务器。服务器必须已有 `.env` 中 `NODE_RUNTIME_BASE_IMAGE` 和 `POSTGRES_RUNTIME_BASE_IMAGE` 指定的本地 Ubuntu 基础镜像；Node 运行镜像使用宿主机 Node 22，PostgreSQL 镜像通过 Ubuntu 软件源在服务器本机生成对应 CPU 架构的镜像。

API 打包脚本通过 Node `fileURLToPath` 解析入口和输出路径，可从 Windows 工作区构建离线产物；容器运行、原生镜像和数据库验证仍需在目标 Linux 服务器完成。本地构建成功不覆盖向量识别适配缺口。

在服务器执行：

```bash
cd deploy/linux
sh offline/prepare-node-runtime.sh
docker compose --env-file .env \
  -f docker-compose.yml \
  -f docker-compose.offline.yml \
  up -d --build
```

更新版本时重新复制构建产物，然后重复上述 Compose 命令。`prepare-node-runtime.sh` 仅在宿主机 Node 或基础镜像变化时需要再次运行。

离线模式只开放 HTTP 端口，不启用 Caddy 自动 HTTPS；需要 HTTPS 时应在测试域名入口或现有反向代理层终止 TLS。

## 更新版本

从目标 Git 分支拉取新提交后执行：

```bash
cd deploy/linux
docker compose --env-file .env up -d --build
docker compose ps
docker compose logs --tail=100 migrate api web
```

`migrate` 服务只执行 `schema_migrations` 中尚未记录的 PostgreSQL migration。API 只有在 migration 成功后才启动。

当前 Linux 入口要求 `.env` 同时提供 `VECTOR_RECOGNITION_BASE_URL` 与 `PHASH_RECOGNITION_BASE_URL`；前者保留旧 App／插件向量协议，后者服务当前 App pHash/OCR 路径。`OCR_SERVICE_BASE_URL` 不参与运行。回退版本必须兼容当前 PostgreSQL schema 和对应识别协议，并核对其私有配置。现有 PostgreSQL 18 数据卷须继续使用兼容的 18 镜像，标准与离线配置均以 18 为默认；历史 `.env` 中的镜像覆盖值需要一起核查。

## 自动部署

2026-09-15 回读确认 `kd201` 仍使用本机 `crontab` 每两分钟监控 `dev` 分支。此次手工升级期间持有现有 watcher 锁，沿用发布脚本的部署锁；完成后监听器恢复正常检查。本次未修改其安装脚本、来源分支或状态文件，后续相关 dev 提交仍可能替换手工版本，验收与合并需协调。

仓库同时保留 `.github/workflows/linux-test-deploy.yml` 作为未来可选的 GitHub 自托管 Runner 方案。当前安装方法、触发规则、失败处理和接手步骤见 [Linux 运维手册](../../docs/linux-test-environment/README.md#4-自动部署流程)；原自动部署设计按版本归档保留。自动部署不会读取或修改 Cloudflare 正式环境。

发布脚本调用 `preflight.mjs`，要求 `APP_ENVIRONMENT=development`，数据库 URL 指向 Compose `db:5432` 且与 POSTGRES_DB/USER/PASSWORD 一致，图片目录为挂载的 `/data/scan-images`。存在数据库容器时，使用拟发布的凭据通过 TCP 执行只读查询，核对数据库身份、PostgreSQL 18 和 migration 文件名；列出待执行 migration，拒绝数据库版本领先于发布文件的情况。向量 `/health` 必须符合 512 维、cosine、Top 5 契约；pHash `/health` 必须符合 768 维、euclidean、Top 5、`cards_phash` 契约。预检失败不备份或更新容器；已有库即使缺少 `current` 链接也仍须备份。

预检不替代 migration SQL 审核，不执行数据回填，也不验证真实图片识别。2026-09-15 的 kd201 发布已在备份后执行 `0012`，结果为 `UPDATE 0`，ledger 共 13 项；此事实只适用于 Linux `toccards_test`。备份和应用回退不会自动逆向 migration。候选分支手工发布前，应确认与 `dev` 监听器的运行计划协调，避免验收期间被另一轮正常 dev 发布接替。

## 日志

```bash
docker compose logs -f api
docker compose logs -f web
docker compose logs -f db
```

## 从开发电脑连接 PostgreSQL

Compose 默认只把 PostgreSQL 映射到服务器回环地址 `127.0.0.1:15432`。如果开发电脑与服务器位于可信局域网，可在服务器 `.env` 中明确设置：

```dotenv
POSTGRES_LISTEN_ADDRESS=192.168.50.201
POSTGRES_HOST_PORT=15432
```

重新执行 Compose 后，Mac 上的数据库客户端使用：

```text
Host: 192.168.50.201
Port: 15432
Database: toccards_test
Username: toccards
Password: 读取 kd201 的 shared/.env
SSL mode: disable
```

该端口只用于测试环境数据查看。不要设置为 `0.0.0.0`，不要在公网路由器映射 `15432`，也不要把密码写入仓库。

## 备份

数据库备份：

```bash
docker compose exec -T db pg_dump \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  --format=custom > "toccards-test-$(date +%Y%m%d-%H%M%S).dump"
```

扫描图片保存在 Compose volume `scan-images`。升级或重建容器不会删除该 volume。执行 `docker compose down -v` 会删除数据库和图片，只能在明确需要重置测试数据时使用。

## 回滚

1. 切换到上一个已验证 Git commit。
2. 执行 `docker compose --env-file .env up -d --build`。
3. 发布脚本只自动尝试重建上一个应用 release，不逆向 migration 或恢复数据库。旧应用与当前 schema 不兼容时，先停止写入并单独确认恢复目标和备份，再由维护人员执行数据库恢复；不能把应用回退成功当作数据库已回滚。

## 安全边界

- `.env` 不得提交 Git。
- PostgreSQL 默认只映射服务器回环地址；需要开发机直连时，只允许绑定可信局域网 IP 和非默认宿主机端口。
- Linux 必须使用独立测试数据库、JWT 和第三方凭证；CF 向量检索作为已授权的只读外部依赖复用，服务器出站和 iOS/Android 完整扫描须另行验收。
- dev Linux 部署不修改 prod 的数据库或 bindings，也不读取已退役 CF dev 的历史业务数据；prod 保持原发布流程，D1 不属于迁移或回滚目标。
