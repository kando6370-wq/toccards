# Google Play 正式包内测版 1.0.9+242

2026 年 12 月 16 日 16:56（Play Console 显示时间），Google Play 将 `com.cardai.tcg` 的 `1.0.9+242` 发布给内部测试人员。12 月 18 日回读时，内部测试轨道为「有效」，最新版本是 `242 (1.0.9)`。第 9 条发布记录显示「已面向内部测试人员发布」，242 替代了 241。已选中的 `Card AI Internal 20261110` 名单包含 6 个账号。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/9/details)

本地正式签名包从干净的 `main@fe8c10617b3c8db5009550a94ff7658c58d3f081` 构建。相较 241，本版补回 Lifetime 兜底购买选项，修复试用报价查询、自定义空说明、购买后同步误报和扫描掩膜导致的内存溢出。复现方式及测试边界见[安装反馈回归](android-install-regression-20261210.md)。

## 制品与验证

- 本地归档 `CardAI-Prod-1.0.9-242.aab` 为 112,583,946 字节，SHA-256 为 `53df9b730f870546a578d4d25b14b815bfd1fb0c17a84310d9184debbe6aceef`。AAB、R8 映射和三个 ABI 的符号文件均已核对归档校验和。Play Console 显示 242 已附加 ReTrace 映射和原生调试符号。
- Flutter 静态分析、上传签名、bundletool 和 20 个 64 位原生库的 16 KB ELF 对齐校验通过。与 241 相比，权限、组件、最低 API 24、目标 SDK 36 和竖屏约束未变。三个 ABI 均使用生产 API，Android Firebase 项目为 `card-ai-2e184`。
- 发布 242 时仅更新了 Android 内测轨道，未发布公开版本或 iOS，未变更生产计费开关。12 月 18 日开关变更见下文。通过 Play 安装 242 后的实际试用资格、购买验单、权益恢复和单张／多张扫描仍待真机验收。

<a id="install-feedback-242"></a>

## 2026-12-18 安装反馈：Lifetime 被遮挡、无法购买

**首屏布局。** 反馈截图已有 Lifetime 的 `JP¥14,000` 一次性报价，但只露出卡片上沿。Android 三卡兜底沿用了 [iOS 的固定 86 dp 留白](../../v1.1.3/01-flows/subscription-display.md)。在 Flutter 组件测试的 360×804 视口（顶部 40、底部 24，年订阅默认选中）上，原全屏页的 Lifetime 底边在 696，固定购买栏从 610 开始；弹窗底边在 743.28。旧测试在点击前主动滚动，未验证首屏。现按实际视口压缩间距和权益行，保留卡片、固定购买栏和小屏滚动。

**新售受阻原因。** 北京时间 09:42，经生产 Hyperdrive 的只读事务核对 `production:google_play:com.cardai.tcg`：已有 242 的可信会话和购买清单记录。周、年、Lifetime 均已准入；Page、Modal 均无生效配置，走兜底符合预期。`minimum_build=241`，`metering_enabled=false`、`sales_enabled=false`，因此即使报价和构建验证有效，服务端也不会返回新售资格。这就是已获得报价的 242 仍显示 `New subscriptions unavailable` 的原因。

**客户端刷新。** 使用测试替身模拟服务端允许新售后，原页面重新打开仍使用旧的拒绝结果；回前台时权益与目录并发刷新，按钮文案已变为 `BUY NOW`，但直到 3 秒配置超时后才可点击。现对已验证且无会员的新售拒绝重新查询，复用进行中的权益刷新后再加载目录。真实购买仍须通过服务端资格、Play 报价和购买选项复核。

**本地回归。** Flutter Android 测试覆盖 Page、Modal、360×780／360×804／430×932 视口、底部安全区、Lifetime 直接购买、320×568 且 1.5 倍字号滚动，以及生产形态的 `cardai.pro`／JPY 本地替身；相关 Google Play 用例 57 项通过。Flutter 全量测试 1,551 项通过，`flutter analyze --no-pub` 无问题；Workers Google Play PostgreSQL 回归 22 项通过。iOS 和远程运营配置保持原布局。测试同时验证：服务端拒绝新售时，即使已有真实报价也不能发起结算。

**生产变更。** 2026-12-18 北京时间 10:38:24（02:38:24 UTC），经用户确认，在事务中锁定 `google_play_rollout` 的 `production:google_play:com.cardai.tcg` 行，仅在最低构建仍为 241 且两个开关都关闭时更新。恰好更新 1 行，提交后独立只读回查确认 `minimum_build=241`、`metering_enabled=true`、`sales_enabled=true`。此设置不按 Play 内测名单隔离，达到门槛的可信正式包中，非存量账号按新版免费额度计量，存量免费资格保留。未改动商品准入、展示配置、存量快照、Secret、iOS 或 dev，未执行迁移或生产 Worker 部署。

**资格复核。** 北京时间 10:42:48，另一次只读统计确认，正式包有 1 个未过期、未撤销的 242 可信会话，已提交的购买清单为空，符合服务端新售条件。生产 Worker 的 Google Play 索引、加密及 Publisher 绑定名称均已登记；只核对名称，不读取密钥值。以上不等于已在真机拉起支付或完成验单。

**复测与发布边界。** 已安装的 242 可联网完全退出并重启 App，再进入订阅页复测购买按钮，无需重装。该包不含本次布局和刷新修复，仍可上滑选择 Lifetime。新包发布后应验证默认字号首屏三卡和页面重新打开／切回前台后的按钮状态。当前仅连接旧版模拟器，未在 Play 安装的 242 真机上验证试用、支付、验单、恢复或扫描。
