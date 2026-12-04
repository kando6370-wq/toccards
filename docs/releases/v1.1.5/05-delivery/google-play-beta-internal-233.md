# Google Play beta 内测版 1.0.8+233

2026-12-04 14:39（北京时间），Google Play 将 `card dev`（`com.kando.kandoApp.beta`）的 `1.0.8+233` 发布到内部测试轨道。刷新 Play Console 后，轨道显示「有效」，最新版本为 `233 (1.0.8)`，状态为「已面向内部测试人员发布」。内测名单 `Card AI Internal 20261110` 已选中，含 6 个账号。[内测加入链接](https://play.google.com/apps/internaltest/4701638122655801385)

本版包含 Android 启动订阅流程与离线方案展示修复。发布源为 `codex/dev-andriod-subscribe@9f5f609c5c95f347d529edc2f9f5d6be6af15216`。[订阅流程](../01-flows/subscription-parity.md)

## 制品与验证

- 签名 AAB `CardAI-Beta-1.0.8-233.aab` 共 118,213,478 字节，SHA-256 为 `af19f119cdbb8a35bd65dc09699f1fd783db513c70200744aa6e7aa74e95e0a1`。AAB、配套 R8 mapping 和 `verification.json` 已归档。
- `bundletool validate` 与签名校验通过，上传证书与 232 一致。三个 ABI 的 Dart 制品均含 dev API 和既有 Play Integrity 云项目号。成品含 Billing Library `9.1.0` 和结算权限，20 个 64 位原生库均通过 16 KB ELF 对齐检查。
- Flutter 静态分析通过，138 项定向测试通过。233 的 Play 真机安装、购买、服务端验单、权益生效与恢复仍待实测。
