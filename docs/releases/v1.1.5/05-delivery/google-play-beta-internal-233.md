# Google Play beta 内测版 1.0.8+233

2026-12-04 14:39（北京时间），Google Play 将 `card dev`（`com.kando.kandoApp.beta`）的 `1.0.8+233` 发布到内部测试轨道。刷新 Play Console 后，轨道显示「有效」，最新版本为 `233 (1.0.8)`，状态为「已面向内部测试人员发布」。内测名单 `Card AI Internal 20261110` 已选中，含 6 个账号。[内测加入链接](https://play.google.com/apps/internaltest/4701638122655801385)

本版包含 Android 启动订阅流程与离线方案展示修复。发布源为 `codex/dev-andriod-subscribe@9f5f609c5c95f347d529edc2f9f5d6be6af15216`。[订阅流程](../01-flows/subscription-parity.md)

## 制品与验证

- 签名 AAB `CardAI-Beta-1.0.8-233.aab` 共 118,213,478 字节，SHA-256 为 `af19f119cdbb8a35bd65dc09699f1fd783db513c70200744aa6e7aa74e95e0a1`。AAB、配套 R8 mapping 和 `verification.json` 已归档。
- `bundletool validate` 与签名校验通过，上传证书与 232 一致。三个 ABI 的 Dart 制品均含 dev API 和既有 Play Integrity 云项目号。成品含 Billing Library `9.1.0` 和结算权限，20 个 64 位原生库均通过 16 KB ELF 对齐检查。
- Flutter 静态分析通过，138 项定向测试通过。233 的 Play 真机安装、购买、服务端验单、权益生效与恢复仍待实测。

## 内测真机回查（2026-12-04，北京时间）

- 14:46，Play 安装的 233 发起 `cardai.dev / cardai-dev-weekly-auto-v2` 测试购买。Publisher 验单返回 `ACTIVE`。kd201 已记录购买与订单，随后因当前游客空间缺少测试资格返回 `403 GOOGLE_PLAY_TEST_SPACE_REQUIRED`。该单过期后，15:24 的作废回扫记录了通知，订单台账有扣款和退款两个事件。
- 仅为这笔订单归属的 dev beta 游客空间登记测试资格。15:25，同一空间的新测试单返回 `ACTIVE`、`granted=true`、`ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED`。订单台账随后自动记录 USD 4.99 扣款，以及 15:30 的首次测试续费。Admin 的「订单统计」可按 Android、测试环境查询。
- 截图中的 4 条通知均来自 14:24 的 `voided-purchases` 作废回扫。Play Console 的 `card dev` 在「创收设置」中关闭了实时开发者通知，主题为空。kd201 的 `GOOGLE_PLAY_TOPIC`、`GOOGLE_PLAY_PUSH_SUBSCRIPTION`、`GOOGLE_PLAY_PUSH_AUDIENCE` 和 `GOOGLE_PLAY_PUSH_EMAIL` 均未配置，dev 通知接口返回 503。现有 `dev-callback.tcgcard.fun` 的同一 Google 通知路径返回 404。实时首购、续费通知需接通 dev 的 HTTPS 推送入口，并用 Play 官方测试消息验收。
- 233 在目录刷新返回 503 时会把已展示的运营方案替换成周、年兜底。本地修复将 Page 与 Modal 按账号分别缓存，整批提交当次的配置和报价，并区分测试资格拒绝和临时验单错误。Flutter 静态分析、全量 1,522 项与服务端 Google 订阅专项 18 项通过。Android 35 模拟器通过真实入口验证了全屏页 1 张周卡和 Home → Performance 弹窗的周卡、Lifetime 两张卡。断网等待自动刷新并重连后，两处均保留原卡片，缺少 Play 报价时购买按钮保持禁用。此修复属于后续客户端版本。
