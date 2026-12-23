# Google Play 正式包内测版 1.0.9+244

2026-12-22 北京时间 11:41，正式包 `com.cardai.tcg` 的 `1.0.9+244` 发布到 Google Play 内部测试轨道。发布后回读轨道和版本详情，Release 11 显示「已面向内部测试人员发布」，仅含版本代码 244，替代 [243](google-play-internal-243.md)。沿用 `Card AI Internal 20261110` 的 6 人名单。未变更公开发布轨道，未发布 dev、iOS 或生产 API。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/11/details)

本版将 Android 兜底订阅页和弹窗的计费说明放在购买按钮下方，移除账号详情中的 Google Play 订阅管理入口，并为卡牌详情增加分段诊断。诊断不代表已复现或修复现场无法打开卡牌的问题。

## 制品与验证

- 从干净的 `main@6ba70475a8e1df7f4be7fdc8efe62faf6503c07b` 构建，归档后同步共享构建号。`CardAI-Prod-1.0.9-244.aab` 为 112,602,606 字节，SHA-256 为 `c0df440ee917d0d6b0c6dcf4af4fbc221b9a03b72e8f13f3e90d169b10fcda1e`。已核对 AAB、R8 映射和三个 ABI 的 Dart 符号文件的校验和。
- 使用 Flutter 3.47.9、Dart 3.13.7 和 JDK 21.0.13+9。Flutter 静态分析、Android／iOS 相关 Flutter 定向测试 281 项、Android 发布与归档测试 26 项通过。
- bundletool 校验通过。566 个有效文件的签名与正式上传证书匹配，按两种方式读取的内容逐项一致。20 个 64 位原生库均通过 16 KB 对齐检查。已核对生产 API、OAuth、Play Integrity、Firebase、Billing 9.1.0 和扫描标记。相对 243，权限、组件和设备范围未变，Play 显示支持 19,364 款设备。
- 正式包继续使用原上传密钥。prod 和 dev 的上传签名材料按包名分开备份，七个文件与各自原件的哈希一致。分别使用备份离线签名并验签，证书各自匹配 `com.cardai.tcg` 和 `com.kando.kandoApp.beta` 的 244 AAB。加密口令受当前 Windows 用户保护，未验证跨机恢复。
- 未从 Play 在真机安装 244，未验证现场卡牌详情与收藏、真实订阅交易及 [Singular 许可测试收入](../03-data-api/google-play.md#正式包许可测试收入)收件。
