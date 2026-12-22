# Google Play 正式包内测版 1.0.9+243

2026-12-18 北京时间 11:36，Google Play 将正式包 `com.cardai.tcg` 的 `1.0.9+243` 发布给内部测试人员。保存并发布后，内部测试轨道显示 `243 (1.0.9)`、1 个版本代码和「已面向内部测试人员发布」。沿用已选中的 `Card AI Internal 20261110` 6 人名单，未变更公开发布轨道。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/10/details)

相对 [242](google-play-internal-242.md#install-feedback-242)，Android 订阅页和弹窗的三卡兜底按可用高度调整间距，避免 Lifetime 被固定购买栏遮挡。再次进入页面时复查上次被拒绝的新售资格，切回前台时等权益刷新后再查报价。购买仍须通过服务端资格与 Google Play 报价检查。本次打包未修改计费开关、远程展示配置或 iOS 购买流程。

## 制品与验证

- 北京时间 11:17 完成构建归档。构建源为本地干净快照 `ad2c7c3cff57371ad057d4b9ea797c518bc00180`，基于 `main@3d8be8ec`，仅增加三份 Flutter 订阅源码及对应测试的改动。构建时显式指定 243，归档后同步共享构建号。
- `CardAI-Prod-1.0.9-243.aab` 为 112,601,940 字节，SHA-256 为 `5ce78b22be5f4212f60063f7628a3539acbac6c88d016be73d5018f1de7d4eed`。已核对 AAB、R8 映射及三个 ABI 符号文件的校验和。
- Flutter 静态分析、26 项发布与归档测试、bundletool 校验及 20 个 64 位原生库的 16 KB 对齐检查通过。针对与 242 相同的 JDK 流式读取警告，独立核对 566 个有效文件，均由批准的上传证书签名，逐项比较两种读取方式的内容一致。
- 相比 242，权限、组件、最低 API 24、目标 SDK 36 及竖屏要求未变。已核对 Billing 9.1.0、正式 Firebase、生产 API、Google 登录与 Play Integrity 配置。
- Play 完成分发优化后识别为 `243 (1.0.9)`，最低 API 24、目标 SDK 36、3 个 ABI。发布预览显示「可以发布了」，本次仅包含 243，不再包含 242。七类设备的新增和不再支持数量均为 0。
- 仍需从 Play 真机安装，复测三卡首屏、重新进入及切回前台后的购买按钮、试用、付款验单、恢复和单张／多张扫描。本次未构建或发布 iOS。

## 2026-12-18 安装反馈：订单统计与谷歌通知

用户反馈从 Play 安装 243 并完成订阅。北京时间 14:59，在已登录的生产后台「数据统计 → 订单统计」选择 Android，环境「正式」为 0 笔，改为「测试」并点击「查询」有 1 笔 `cardai.pro / cardai-yearly`。订单时间为 06:40:33 UTC（北京时间 14:40:33），查询时显示已扣款、生效中、测试。该订单已入账，不能重复补账或计入正式收入。交易分类取自 [Google 验单结果](../03-data-api/google-play.md#环境与商店通知)，不由内测轨道决定。用户未提供订单号，未将这笔记录与特定账号逐笔匹配。

截至 07:01:38 UTC，正式包 `com.cardai.tcg` 的「谷歌通知消息」分别查询正式购买、测试购买和全部，均为 0 条。Wrangler 和 Cloudflare 部署记录确认生产 Worker `c10dcc28-a173-412a-bb16-ff5a30904b76` 接收 100% 流量，每 5 分钟运行一次的定时任务已配置，但缺少 `GOOGLE_PLAY_TOPIC`、`GOOGLE_PLAY_PUSH_SUBSCRIPTION`、`GOOGLE_PLAY_PUSH_EMAIL`、`GOOGLE_PLAY_PUSH_AUDIENCE`。向 `POST /api/v1/google-play/notifications` 发送无凭据空对象返回 503；核对接收路由，缺配置时会在验签和写入收件箱前返回。订单来自验单与对账，不能代替实时通知。

本轮未改生产配置、交易数据、客户端或 iOS 逻辑。浏览器访问 Play Console 连接中断，生产数据库独立只读预览超时，未确认 Google 端主题、订阅、历史积压及投递情况。接入后须分别验证官方通道测试和实际购买通知。Windows 本地 Workers `vitest run`（排除 `.wrangler`）覆盖 Google Play、合并订单、汇总和 Apple 通知 SKU，4 个文件 41 项通过；Admin `node --test` 覆盖账务及两端通知，4 个文件 11 项通过。测试不代表 Google 生产投递已恢复。

<a id="prod-rtdn-243"></a>

## 2026-12-18 正式包实时通知接入

**配置。** 经用户确认，检查正式应用发现实时通知关闭、默认主题为空。Cloud 项目原有 dev 主题和拉取订阅未改。已创建[生产独立主题、推送订阅和无密钥身份](../03-data-api/google-play.md#prod-实时通知推送)，回读订阅为有效、身份验证已启用、端点和受众一致。Play Console 保存后重新打开，确认通知开关打开、默认主题为 `projects/tcg-card-2072d/topics/play-rtdn-prod`，订阅、作废和一次性商品均已选择，未设置单独的许可测试路由。

**生产发布。** 使用 `wrangler versions secret bulk --env prod` 从线上 `c10dcc28-a173-412a-bb16-ff5a30904b76` 复制版本，仅增加四项推送绑定。ETag 不同，已独立下载两个版本的 `index.js` 逐字节对比，均为 2,417,601 字节，SHA-256 `547efe7ed0795aa63c119b684e436e399849b9f396ddbb195673fb0b54480794`。复核原 44 项绑定描述符、运行时、Smart Placement、静态资源设置和五分钟定时任务未变。先由部署 `53b0fe3a-54e6-4916-a23e-13cf986b21df` 将候选置于 0% 验证。北京时间 15:54:44，部署 `4338a472-151a-4b19-ab1c-0d5d7f9fd022` 将版本 `e720cb04-4904-4d07-b1c6-cb28a9efefa4` 切至 100%。回退到原版本将停止接收推送。未改 Android、iOS、Admin 代码或订单，未重发 Pages、修改计费开关或迁移数据库。

**验证与未通过项。** `production-live-baseline.mjs` 发布前、候选和切流后各 15 项 API 检查均通过，包含 Android、iOS、鉴权和 CORS。双后台各自的 HTML 和引用资源与发布前一致。无凭据回调由 503 变为 401，符合验签前置条件。正式应用保存设置前后各一次官方测试均提示「无法发送测试通知」。当前 Google Cloud 登录账号无权查看主题权限，未能核实或补授 Play 发布权限。北京时间 15:58:04，生产后台清空环境筛选仍为 0 条通知。Android 测试订单已有首笔及两次续期，UTC 时间分别为 06:40:33、07:10:38、07:40:37，均早于本次发布。订单存在不能作为推送证据。仍需管理员确认主题授权后复验官方测试及真实购买通知。

### 2026-12-21 生产通知与订单复核

北京时间 09:16，在生产后台「数据统计 → 订单统计」选 Android、环境「测试」，查到 12 月 18 日 `cardai.pro / cardai-yearly` 首购 1 笔、续期 6 笔，7 个订单号互不重复，当前订阅已过期。按「谷歌通知消息 → 测试购买」查询，6 条通知的原始交易 ID 均与该首购订单号相同。清空环境也只有这 6 条。正式包的测试交易不计入正式收入。

逐条查看详情，来源均为 `projects/tcg-card-2072d/topics/play-rtdn-prod`，范围为 `production:google_play:com.cardai.tcg`，均为「已处理」、尝试 1 次、无最近错误。4 条续期的事件时间与第 4–7 笔订单时间逐秒一致。最早一条（`22947440902824066`）于 08:10:37 UTC 发生，08:33:14 UTC 入库；其余 3 条续期、1 条取消和 1 条过期在事件发生后 1–2 秒入库。首购及前两次续期早于[生产接入](#prod-rtdn-243)，未见对应通知，不据此补账或伪造消息。

复核接收与展示逻辑：测试购买的订阅事件与 `TestNotification` 分开查询。已确认该笔测试订阅的后续事件投递和处理；「通道测试」仍为 0 条，本次访问 Play Console 连接被重置，未发送新测试通知，未独立回读主题 IAM。新首购通知及正式付费交易未验。本次只读核对，未调整权限、订单、客户端或生产部署。

### 2026-12-21 正式包官方通道测试通过

北京时间 09:24，生产后台「谷歌通知消息 → 通道测试」为 0 条。核实正式应用的 Play Console 已启用实时通知、未单设许可测试路由，向 `projects/tcg-card-2072d/topics/play-rtdn-prod` 发送一次测试通知。刷新后列表共 1 条，详情显示消息 ID `23980161236285771`、`TestNotification`、已收到测试通知（`received_test`），来源与生产主题一致，范围为 `production:google_play:com.cardai.tcg`，无最近错误。事件时间 01:25:01 UTC，入库时间 01:25:02 UTC，未关联订单。

本次验证了 Play Console 经生产 Pub/Sub 到 Worker 及后台的投递。首次列表和详情已核实，按消息 ID 单独复查时后台要求重新登录；Cloud 主题权限面板加载失败，未独立核实 IAM 绑定。未重复授权或发布。通道测试不代替接入后的新首购或正式付费验收。


## 2026-12-21 安装反馈本地处理

- Android 登录后的账号详情已移除「Manage subscription in Google Play」。Android 兜底 Page／Modal 按钮上方移除计费行，Google Play 核实的价格、周期及续费说明在按钮下方显示。已发布的自定义说明和 iOS 原布局继续使用原逻辑。
- 正式包许可测试首扣之前只会走正式环境策略，测试收入交付只支持 dev beta。新回归在修复前收到 `singular_delivery: false`，修复后同一订单可领取独立测试回执，交接后不再重复领取。事件名、启用范围及条件见[收入契约](../03-data-api/google-play.md#正式包许可测试收入)。
- 只读请求从生产 Trending 和 Search 取 4 个卡牌 ID，4 个详情均返回成功。用与 243 相同的 Flutter 目录客户端和 Android 业务头在 Windows 复测，4 个真实响应均能解码。另在 Android API 36 只读模拟器用同一客户端对比原生 Cronet 和 Dart IO，两条路径各成功解码 4 张卡牌（Cronet 3.055–3.176 秒，IO 2.431–3.246 秒）。该探针使用独立 debug 安装访问生产只读目录，未覆盖 Play 正式签名包、用户网络或登录态。临时探针、APK 和只读模拟器已清理。现场反馈为任意卡牌均打不开。缺少失败设备的请求和登录态资产证据，当前只补充目录与资产分段诊断，尚无根因或收藏成功证据。首页 Performance 免费开放、个人中心仅皇冠符合已有存量免费策略，新增 Android 组合回归以存量免费策略从空文件夹进入搜索、打开详情并保存卡牌，收藏成功提示出现且无订阅拦截。此测试使用模拟数据，现场会话与收藏夹状态仍需复现。
- 按归档 SHA-256 核对同一份 243 AAB，从 DEX、Manifest 和资源确认 Crashlytics Flutter 插件、原生 Registrar 和 mapping-file ID 均已打包。用 bundletool 回读最终 Manifest，确认正式包 `com.cardai.tcg`、构建号 243、Firebase 初始化 Provider 与 Crashlytics Registrar，并且没有显式关闭 Crashlytics 或 Firebase 默认采集。归档含 R8 映射和三个 ABI 的 Dart 符号。iOS 工程保留 Crashlytics 的 dSYM 上传阶段。未触发真机崩溃或核查 Firebase Console。
- 本地采用 Flutter 3.47.9／Dart 3.13.7，`flutter analyze --no-pub` 和 Android Play、账号、订阅、卡牌详情与收藏相关 6 文件／454 项测试通过。Node 22.20.0 直接运行项目 Vitest 的 Google Play PostgreSQL 专项 25 项及 Workers TypeScript 类型检查均通过。额外已准入的季度 SKU 在补齐命名规则前返回空回执，修复后返回独立测试事件。代码复核通过，核对了 V1 兼容、测试／实付订单隔离、首次正金额、同安装去重、iOS 布局和诊断脱敏。未构建新正式包，未部署、推送或执行真机购买。待在 Play 许可测试设备与 Singular Testing Console 核对实际接收。生产发布预检使用现有 Admin 静态目录执行 Wrangler 4.106.0 `deploy --env prod --dry-run`，Worker 打包成功，临时制品已清理。目录 V1 合同、登录态卡牌资产及 Play 订阅三份服务端测试共 37 项通过。

- 使用模拟 `singular-api` 平台通道补验正式包许可测试回执。`customRevenueWithAttributes` 收到 `yearly_Google_Prod_Test`、原币金额及订单标识和商品 ID。Flutter 的收入交接与 Google Play 控制器共 79 项测试通过，`flutter analyze --no-pub` 通过。模拟通道只能证明交接参数，Singular Testing Console 实际收件仍待验证。

### 2026-12-21 Singular 生产 API 发布

- 经用户授权，从本地 `main@e49e9175` 加未提交修复构建。线上旧版本 `e720cb04-4904-4d07-b1c6-cb28a9efefa4` 的脚本 SHA-256 为 `547efe7ed0795aa63c119b684e436e399849b9f396ddbb195673fb0b54480794`。与候选逐行对比，差异仅在 Google Play 收入回执及确认接口。候选 `271d5556-fced-4d42-beb0-7867baa99580` 的上传模块 SHA-256 `403c57b9a807a80e73cb07abcc8e0f89b2cb2fe2d9ff102582bb857c3ea3d30b` 与本地打包一致。新旧版本的 48 个绑定描述、运行时参数、Placement 和静态资源设置一致。
- 候选通过部署 `6ac5bd59-0c84-45dd-8058-f291f28ea5d1` 以 0% 进行版本覆盖检查。北京时间 16:56:13，部署 `64951cea-1f40-403d-a5be-ea38a8980ce6` 切至 100%，已重新读取流量分配。`production-live-baseline.mjs` 发布前、候选和切流后均为 15/15，收入确认接口的无凭据请求在候选和正式版本均返回 401。两处后台分别对根路径、`index.html` 和 10 项引用资产核对 SHA-256，候选和切流后与各自发布前一致。
- 本次只发布 API Worker。未推送 Git、部署 Pages、执行迁移或发布 App。现有 243 包可触发回执领取，仍需 Play 许可测试账号产生一笔新首扣，并在 Singular Testing Console 对照事件名、金额、币种和商品 ID。卡牌问题与空收藏夹仍需现场复现。

### Android 调试制品验证

- 用 Flutter 3.47.9、JDK 21.0.13 和 `config/test.json` 编译独立测试包。Flutter 构建入口及环境变量重试均在 Kotlin 增量缓存报错，随后直接以 Gradle `assembleDebug` 显式关闭 Kotlin 增量缓存并使用进程内编译，构建通过。`apkanalyzer apk summary` 确认为 `com.kando.kandoApp.beta`、`1.0.9+243`。APK 大小 234,671,725 字节，SHA-256 `ed23e8b338d0496a29a288d34f5529609cda3b794d903c4f4e24a7b605fc65c3`。未安装或上传。
- 两个 Android 兜底展示入口均验证了 Lifetime 购买说明位于按钮下方，Play 控制器与 Singular 平台交接两份测试共 79 项通过。调试包用于本地检查，正式 Play 分发包和现场账号仍待验。
