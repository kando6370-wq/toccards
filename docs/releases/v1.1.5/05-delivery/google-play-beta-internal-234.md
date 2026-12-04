# Google Play beta 内测版 1.0.8+234

2026-12-04 16:35（北京时间），`card dev`（`com.kando.kandoApp.beta`）的 `1.0.8+234` 发布到 Google Play 内部测试轨道。16:38 刷新后，轨道显示「有效」，最新版本为 `234 (1.0.8)`，第 6 条发布记录显示「已面向内部测试人员发布」。`Card AI Internal 20261110` 内测名单已选中，含 6 个账号。[Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/6/details) · [内测加入链接](https://play.google.com/apps/internaltest/4701638122655801385)

发布源为 `codex/dev-andriod-subscribe@9ad6f8c3b47b8f2ed556787846dcba33dffbbf77`。Android 的 Profile → SUBSCRIBE 仅保留 `Restore`。订阅页和弹窗遇到断网刷新时保留同一账号上次展示的方案，测试购买缺少资格时显示对应提示。[订阅流程](../01-flows/subscription-parity.md)

## 制品与验证

- 签名 AAB `CardAI-Beta-1.0.8-234.aab` 共 118,253,812 字节，SHA-256 为 `c993d4a86c71e5e0082da0c2aa22d0ff17fddb6cdc6b822d55674d0e1793f774`。AAB、配套 R8 mapping 和 `verification.json` 已归档。
- `bundletool validate` 与签名校验通过，上传证书与 233 一致。成品包含 Billing Library `9.1.0` 及结算权限，三个 ABI 均包含 dev API 和预期的 Play Integrity 云项目号，20 个 64 位原生库均通过 16 KB ELF 对齐检查。
- Flutter 静态分析及 293 项定向测试通过。234 的 Play 真机安装、购买、服务端验单、权益、Admin 订单同步和 Restore 仍待实测。[233 的独立交易记录](google-play-beta-internal-233.md)
