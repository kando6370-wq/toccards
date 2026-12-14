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
