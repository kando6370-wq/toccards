# Google Play 正式包内测版 1.0.9+246

2026-12-22 北京时间 17:05:40，[正式包 Singular 事件改名的生产 API](../03-data-api/google-play.md#play-245-prod-api) 已切至 100%。17:25，Google Play 内测轨道和 Release 13 详情均显示「已面向内部测试人员发布」。正式包 `com.cardai.tcg` 仅分发 `246 (1.0.9)`，替代 [245](google-play-internal-245.md)，沿用 `Card AI Internal 20261110` 的 6 人名单。未更改公开轨道，未发布 dev 或 iOS。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/13/details)

Android 兜底订阅页与弹窗不再在按钮和条款链接之间重复展示计费说明。周、年和 Lifetime 可购买时均显示 `SUBSCRIBE`，Lifetime 仍为一次性购买。运营配置及 iOS 展示规则不变。正式包许可测试首扣事件由服务端返回，不再追加 `_Test`，仍与真实收入隔离。根因和 523 项相关回归的范围见 [245 安装反馈](google-play-internal-245.md#play-245-feedback)。

## 制品与验证

- 在 245 构建快照上仅纳入两份订阅源码、两份相关测试及归档后的构建号 245，得到本地独立快照 `245bad3beb351309b8b38a972e05afc43d3c7e73`，未合入或推送。使用 `tool/release_android.py --env production --build-number 246` 构建，归档后同步共享构建号。首次因新检出目录缺少忽略的 `gradlew.bat` 停止；从指定 Flutter SDK 补齐与 245 哈希相同的 Gradle 启动脚本后重跑成功。
- `CardAI-Prod-1.0.9-246.aab` 为 112,595,516 字节，SHA-256 `9001658dc32edd14928dd2cee9611bd1e6709bcd8bae4120a55e316065ae1317`。AAB、映射文件及三个 ABI 的 Dart 符号文件均复核通过。发布脚本按既有规则保留 7 个正式版本，220 已移入可恢复目录。
- Windows 使用 Flutter 3.47.9、Dart 3.13.7、Gradle 9.1.0 和 JDK 21.0.13+9。26 项发布及归档测试、Flutter 静态分析、bundletool 校验通过。针对 JDK 流式读取警告，独立验证了 566 个有效文件的签名均匹配批准的上传证书，两种读取方式的内容一致。20 个 64 位原生库通过 16 KB 对齐检查。
- 与 245 对比，权限、组件及设备特性未变。核对了正向竖屏、Billing 9.1.0、生产 API、Firebase、OAuth、Play Integrity 及三个 ABI 的订阅文案标记。用户手动上传后，Play 显示一个新 AAB，版本代码 246，最低 API 24、目标 SDK 36。七类设备新增和不再支持的数量均为 0；发布详情显示覆盖 19,364 款设备。以上哈希来自本地签名归档，不是从 Play 下载的分发包哈希。
- 尚未用真机安装 246。请测试人员核对两处兜底界面及 Lifetime 结算类型，用新的正金额许可测试首扣在 Singular 核对 `weekly_Google_Prod`、`yearly_Google_Prod` 或 `lifetime_Google_Prod` 的事件名、金额、币种及去重。历史已交接事件不会重发。
