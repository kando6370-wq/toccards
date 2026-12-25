# Google Play dev 内测版 1.0.9+247

2026-12-23 北京时间 17:02，`card dev`（`com.kando.kandoApp.beta`）内部测试从 [244](../../v1.1.5/05-delivery/android-install-regression-20261210.md#google-play-内测-2442026-12-21) 更新至 `247 (1.0.9)`。发布后回读轨道为「有效」，Release 14 显示「已面向内部测试人员发布」，仅含版本代码 247。沿用 `Card AI Internal 20261110` 的 6 人名单，未调整测试权限或公开轨道。[加入内测](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/14/details)

## 构建与制品

- 来源为 `dev@e2dc5bcc724843bd2b14df5856738de7ac4a8d4c`，构建时仅 `apps/flutter-app/pubspec.yaml` 的共享版本从 `1.0.9+246` 改为 `1.0.9+247`，未提交。使用 Flutter 3.47.9、Dart 3.13.7、Gradle 9.1.0、JDK 21.0.13+9，Android release AAB 使用 `config/test.json` 和 beta 专用上传证书。测试设备需能访问 kd201 内网 API `http://192.168.50.201:8080/api/v1`。
- 首次候选遗漏 `ANDROID_PLAY_CLOUD_PROJECT_NUMBER`，只搜索数字会误匹配 Google OAuth 客户端 ID 的前缀。该候选未上传。重建时单独传入此编译参数，逐一核对三个 ABI 的独立项目号、OAuth 客户端 ID、Integrity 调用标记和 dev 地址。未将本地配置检查视为真实 Play 证明。
- 签名包 `CardAI-Beta-1.0.9-247.aab` 共 118,367,640 字节，SHA-256 为 `2ce390c9f7a58d0d32a20239b770abf6d00cb3b7accd8f62692a72450154041f`。发布前从 Play 下载 247 原始文件，大小和 SHA-256 均与归档一致。AAB 内嵌 R8 mapping 与归档 `mapping.txt` 字节一致。

## 验证边界

- `bundletool validate`、上传证书与 566 个有效载荷的签名核对通过。JDK 提示自签证书、证书链不受信任且无时间戳，证书指纹与 dev 244 一致。应用清单仅 `versionCode` 变化；主 Activity 正向竖屏、API 24+、目标 SDK 36、Billing 9.1.0 和结算权限均已核对。20 个 64 位原生库通过 16 KB 对齐检查。Play 显示支持 19,365 款设备，七类设备新增和不再支持数均为 0。
- `flutter analyze --no-pub`、471 项 Flutter 定向测试和 26 项 Android 发布及归档工具测试通过，覆盖 Google Play 订阅、账号、首页、卡牌详情及 iOS 相关展示分支。全量 Flutter 测试在 `+1444` 后长时间无进展，人工中止，未跑完。dev `/api/v1/health` 返回 `ok`，未部署服务端或修改数据库。
- 未操作 `com.cardai.tcg`，未构建或发布 iOS。尚需测试人员从 Play 安装 247，验证登录与 Integrity、首页下拉刷新权益、许可测试购买、恢复和 Singular 首扣；控制台发布状态不代表真机验收通过。
