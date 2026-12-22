# Google Play 正式包内测版 1.0.9+245

2026-12-22 北京时间 15:36:25，[订阅与首扣修复的生产 API](../03-data-api/google-play.md#play-244-prod-api) 切至 100% 流量。16:00，Google Play 将正式包 `com.cardai.tcg` 的 `1.0.9+245` 发布到内部测试轨道。轨道列表与 Release 12 详情均显示「已面向内部测试人员发布」，仅含版本代码 245，替代 [244](google-play-internal-244.md)。沿用 `Card AI Internal 20261110` 的 6 人名单，未修改公开轨道，未发布 dev 或 iOS。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/12/details)

Android 移除账号详情的跨平台说明和订阅按钮下的免费权益说明，首页下拉同时重查当前 Play 购买。生产 API 从可信计费构建 244 起取消历史免费豁免，并修正首扣回执与首购分类。根因、适用范围和回归结果见 [244 内测反馈](../03-data-api/google-play.md#play-244-feedback)。

## 制品与验证

- 基于 `main@6ba70475` 创建本地独立构建快照 `34aed3b3c2aa91f7d1ea7e3ffc3c1e64fabba591`，仅含三份 Flutter 修复源码、两份测试及构建号 244。构建时显式指定 245，归档后同步共享构建号。快照未合入或推送到远端。
- `CardAI-Prod-1.0.9-245.aab` 为 112,597,461 字节，SHA-256 为 `24a5fbbc2832ebfa81a51131a4b5d86432bf483f395ecced6c627f0318e597cf`。归档的 AAB、R8 映射和三个 ABI 的 Dart 符号文件均已复核校验和。
- Windows 使用 Flutter 3.47.9、Dart 3.13.7 和 JDK 21.0.13+9。Flutter 静态分析、26 项 Android 发布与归档测试及 bundletool 校验通过。针对 JDK 流式读取警告，独立核对 566 个有效文件的签名均匹配批准的上传证书，两种读取方式的内容逐项一致。20 个 64 位原生库均通过 16 KB 对齐检查。
- 与 244 相比，权限、组件和设备特性未变。已核对最低 API 24、目标 SDK 36、正向竖屏、Billing 9.1.0、正式 Firebase、生产 API、OAuth、Play Integrity 和扫描标记。Play 预览显示七类设备新增和不再支持数量均为 0；发布详情显示已面向 19,364 款设备发布。
- 尚未在真机从 Play 安装 245。需用未订阅账号核对两处文案和首页皇冠，用已登录且订阅过期的账号验证空 Restore、下拉刷新、冷启动和重登后均为未订阅；另需用新许可测试首扣核对 [Singular 测试收入](../03-data-api/google-play.md#正式包许可测试收入)的事件、金额、币种及去重。本次没有手工补账，不能据此认定历史订单已补报。

<a id="play-245-feedback"></a>

## 245 安装反馈：兜底购买栏和正式包 Singular 事件（2026-12-22）

用户提供的 245 截图显示，Weekly 和 Lifetime 均在按钮下方重复展示 Play 计费摘要，Lifetime 按钮单独显示 `BUY NOW`。原 Page 与 Modal 共用购买栏，兜底时主动追加摘要，且本地 SKU 对一次性商品指定了独立按钮文案。按本次要求改为[兜底三卡统一按钮、仅在卡片内展示价格和适用周期](../01-flows/subscription-parity.md)，保留运营配置、报价复核、结算类型和 iOS 行为。

正式包许可测试的周订阅事件由服务端生成，旧规则也作用于年订阅、Lifetime 和其他已准入商品。新规则见[正式包许可测试收入](../03-data-api/google-play.md#正式包许可测试收入)。仅改名称，不把许可测试计入真实收入。以上为 245 发布后的源码调整；界面需新 Android 包，事件名需部署 API，不代表已发布的 245 或线上服务已更新。

**本次反馈的本地验证与审查。** 245 截图、源码及原测试均明确体现旧规则，本次按新的展示和命名要求调整，未将原断言记作修复前的失败测试。

- Windows，Flutter 3.47.9／Dart 3.13.7：`flutter test --no-pub -j 2 -r expanded` 运行 Play 控制器、订阅、归因及 Singular 相关 18 个文件，282 项通过。`flutter analyze --no-pub` 通过。`dart format --output=none --set-exit-if-changed` 对购买页和两份测试通过；`google_play_display.dart` 的四处既有格式差异与 245 快照一致，未改动无关行。
- Node 22.23.4／pnpm 11.28.10：`pnpm --filter @kando/workers-api test src/google-play src/entitlements src/admin/billing-order-report.postgres.test.ts src/subscription-config --maxWorkers=2` 运行 20 个文件，241 项通过。`pnpm lint`、Workers 类型检查、`pnpm --filter @kando/workers-api exec wrangler deploy --env prod --dry-run` 均通过。根 `pnpm type-check` 首次因失效的本机 pnpm 路径未通过，仅为当前进程指定仓库启动器后重跑，9/9 通过。上述通过项退出码均为 0。
- 代码复审未发现阻断问题。核对了 Page 与 Modal 的三种兜底方案、已启用的自定义文案、Lifetime 一次性结算和 iOS 分支。服务端覆盖周、年、Lifetime、其他准入 SKU 及旧回执重领，确认改名不改变测试与实付分账、交易标识或已交接状态。Flutter 通过模拟 SDK 通道核对参数，未验证 Singular 实际收件。
- 本次未部署 API、未构建或发布新内测包。`adb devices` 无设备，Windows 未构建 iOS。上线后需由测试人员用 Play 安装新包复核两处界面、一次性购买和订阅，并在 Singular 核对新首扣的事件名、金额、币种及去重。

后续已按授权先发布 [Singular 事件改名生产 API](../03-data-api/google-play.md#play-245-prod-api)，再发布 [Android 1.0.9+246 内测包](google-play-internal-246.md)。上述未发布状态仅指本地验证阶段。
