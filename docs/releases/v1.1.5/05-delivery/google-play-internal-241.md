# Google Play 内测 1.0.9+241 与生产发布

2026 年 12 月 14 日，Google Play 将正式包 `com.cardai.tcg` 的 `1.0.9+241` 发布给内部测试人员。轨道显示「有效」，发布记录 8 显示「已面向内部测试人员发布」。本次沿用 6 人名单。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226)

生产后端来自干净的 `main@60fd89e0779be5d0e4148b45965951ad9e58f6d7`。Android AAB 使用同一提交并仅将 Flutter 构建号更新为 `1.0.9+241`，归档文件 `CardAI-Prod-1.0.9-241.aab` 为 112,568,059 字节，SHA-256 为 `343daa98d7ed4fb7457ef0dc447b82567442f6c0aacac338e67f4a7be9345724`。上传签名、bundletool、包名及 16 KB 对齐校验通过。Android AAB 使用用户确认的 Firebase 项目 `card-ai-2e184`，发布构建通过 `ANDROID_FIREBASE_CONFIG_PATH` 注入配置。Google OAuth 服务端 audience 和 Play Integrity 使用既有项目配置。iOS Firebase 指向 `tcg-card-2072d`，App Store 继续提供现有版本。

## 生产环境

- PlanetScale 生产 `main` 的备份 `m8xgydf1b8xm` 于北京时间 10:25 完成，压缩大小 6.31 GB、未压缩大小 23.95 GB，控制台显示可恢复至新分支，保留到 12 月 21 日。切流前执行 `0019–0023` 与 `0025`，切流后在同一事务内锁定并确认旧测试名单表为 0 行，再执行 `0024`。回读 `postgres_migration` 共 26 项，全部校验和匹配。
- Worker `5f90a6a3-df96-48d7-b9b6-30490407e5b7` 于北京时间 10:34 接管 100% 流量，部署 `aea6a6f7-11f7-414c-8c95-2b5832606143`。Pages `toccards-admin` 部署 `9a33a70d-e95f-4367-82c8-86cbcbcf434a` 回读为 Production/main，来源同一提交。两个后台入口各 11 个 HTML、JS 和 CSS 文件均与批准构建逐字节匹配。
- 新旧 Worker 均有 39 个 binding，描述符逐项一致；Smart Placement 和运行时配置未变。生产 cron 仍为 `*/5 * * * *`，自定义域名仍为 `api.tcgcard.fun` 对应 `toccards-api-prod/production`。
- 最终线上 15 项烟测通过。iOS 的版本配置、商品、订阅页和弹窗响应与发布前逐字节一致，Apple 验单和恢复、扫描的未登录鉴权检查符合原合同。两个新增 Android 路由通过未登录鉴权检查。生产 Android 计费与新购未启用。

Workers 全量初跑通过 990/996，余下 6 项出现扫描测试超时、PGlite 连接关闭或本地 HTTP 端口拒绝。本轮单进程重跑扫描和账单相关的 8 个文件，共 281 项通过。

Google Play 安装后真机登录、Play Integrity 和新 Firebase Analytics、Crashlytics 上报，以及 iOS 登录态扫描和实际购买、恢复仍待实机验收。

## 生产后台谷歌通知加载失败

2026 年 12 月 14 日，生产后台以运营管理员打开「谷歌通知消息」，正式购买列表和筛选选项均返回 HTTP 503 `GOOGLE_PLAY_NOT_CONFIGURED`。活动 Worker 已配置 Play Integrity 的正式包 `com.cardai.tcg`，计费包变量尚未配置。旧接口在查询数据库前拒绝了请求。

修复让通知列表、筛选选项和详情使用既有的正式包配置进行查询。PostgreSQL 回归用生产配置先复现 503，再验证正式购买和测试购买的空列表、筛选选项、脱敏详情及环境隔离。独立代码审查核对了管理员鉴权、显式包名优先级、Android 免费策略和购买清单边界。Workers 专项 296 项、后台专项 11 项、Workers 类型检查及 Wrangler 生产打包预检均通过。

北京时间 2026 年 12 月 14 日 11:05:55，Worker `0407f44a-c811-4413-8893-61aa1d9d516a` 在部署 `1379d847-497e-4053-87ea-ed68b7007368` 接管 100% 流量。发布基于本地 `main@e4a79d85` 和未提交的通知修复。候选部署 `1c40e998-dfa1-4617-80e4-1c9ec59032d2` 以 0% 流量完成预检，前后 39 个绑定描述符、运行配置和 Smart Placement 一致。回退版本为 `5f90a6a3-df96-48d7-b9b6-30490407e5b7`。

候选及切流后各 15 项 API 烟测均通过，状态码和响应体与发布前一致。两个后台入口各 11 个静态文件与批准产物逐字节匹配。切流后谷歌通知列表、筛选和详情的未登录请求均返回 401。浏览器控制中止后，生产管理员登录态的列表、筛选和刷新仍待复验。

## 生产订单统计仅显示 iOS 来源

同日回读生产 Worker `0407f44a` 时，计费包变量仍未配置，合并报表因此跳过 Android 查询。本地 PostgreSQL 回归在相同配置下复现了已有 Android 正式订单被排除，随后确认列表、筛选选项、汇总、XLSX 和账务明细均能读取该正式包。代码审查核对了管理员鉴权、正式包与测试数据隔离、iOS 汇总，以及补账入口和写接口继续要求计费包。Workers 专项 33 项、Admin 专项 3 项、Workers 类型检查和生产打包预检通过。订单统计修复待生产部署及登录态验收。

## 生产 Google Play 验单配置

2026 年 12 月 14 日，为正式包 `com.cardai.tcg` 登记独立的生产 Publisher 公钥，既有 dev 公钥仍为有效状态。用生产凭据调用 Google OAuth、订阅目录、作废订单接口均返回 HTTP 200，`cardai.pro` 的 `cardai-weekly` 和 `cardai-yearly` 均为有效方案。

北京时间 15:19:17，生产 Worker `c10dcc28-a173-412a-bb16-ff5a30904b76` 通过部署 `366fc708-60f2-4e47-aae2-8bc4cb9972b8` 接管 100% 流量。该版本基于 `main@b72da47c` 对应的上一生产版本 `6b6f46b5-69a6-40b0-89cf-981e5207b31d`，仅新增 `GOOGLE_PLAY_PUBLISHER_EMAIL` 和 `GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY` 两项 Secret。候选对比确认脚本 ETag、运行时、资产配置、Smart Placement 和原有 42 项绑定一致。候选以 0% 流量预检，切流后复跑 8 项 API 烟测，状态码和响应体均与切流前一致，两个生产后台入口均返回 HTTP 200。

生产库回读确认该批次的 `minimum_build=241`，`metering_enabled=false`、`sales_enabled=false`，当时尚无 241 的可信安装会话。生产后台会话过期，登录态目录刷新待复验。真实测试购买、验单和会员权益发放待 241 真机验收。
