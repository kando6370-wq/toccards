# Google Play beta 内测版 1.0.8+235

2026-12-07 09:18（北京时间），Google Play 将 `card dev`（`com.kando.kandoApp.beta`）的 `1.0.8+235` 发布给内部测试人员。发布后重新打开轨道，状态为「有效」，最新版本为 `235 (1.0.8)`，第 7 条发布记录显示「已面向内部测试人员发布」。已选中的 `Card AI Internal 20261110` 名单有 6 个账号。[内测加入链接](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/7/details)

本版从干净的 `dev@c8d285b8a2bb19557b21063c7d4523e73655e84b` 构建。Android 用户输入已注册邮箱后，密码页保留登录和找回密码入口，隐藏「Don't have an account? Create account」。新邮箱继续走验证码注册流程。

## 制品与验证

- 签名 AAB `CardAI-Beta-1.0.8-235.aab` 共 118,229,973 字节，SHA-256 为 `a197e56f1ea86801ce2b19f2964192ee99d238d85b24acbc35eb0d1180a1a09f`。AAB、R8 mapping 和 `verification.json` 已归档。
- `bundletool validate` 和签名校验通过。上传证书与 234 一致，应用清单仅 `versionCode` 变化。成品含 Billing Library `9.1.0` 和结算权限，三个 ABI 均含 dev API 和预期的 Play Integrity 云项目号，20 个 64 位原生库通过 16 KB ELF 对齐检查。
- 项目指定的 Flutter 3.47.9 静态分析和 145 项认证及 Profile 测试通过，覆盖 Android 隐藏提示及 iOS 保留提示。235 从 Play 安装后的真机登录、购买和 Restore 待实测。
