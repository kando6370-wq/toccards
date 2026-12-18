# Google Play 正式包内测版 1.0.9+242

2026 年 12 月 16 日 16:56（Play Console 显示时间），Google Play 将 `com.cardai.tcg` 的 `1.0.9+242` 发布给内部测试人员。12 月 18 日回读时，内部测试轨道为「有效」，最新版本是 `242 (1.0.9)`。第 9 条发布记录显示「已面向内部测试人员发布」，242 替代了 241。已选中的 `Card AI Internal 20261110` 名单包含 6 个账号。[加入内测](https://play.google.com/apps/internaltest/4699832920920642226) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974515041695299034/tracks/4699832920920642226/releases/9/details)

本地正式签名包从干净的 `main@fe8c10617b3c8db5009550a94ff7658c58d3f081` 构建。相较 241，本版补回 Lifetime 兜底购买选项，修复试用报价查询、自定义空说明、购买后同步误报和扫描掩膜导致的内存溢出。复现方式及测试边界见[安装反馈回归](android-install-regression-20261210.md)。

## 制品与验证

- 本地归档 `CardAI-Prod-1.0.9-242.aab` 为 112,583,946 字节，SHA-256 为 `53df9b730f870546a578d4d25b14b815bfd1fb0c17a84310d9184debbe6aceef`。AAB、R8 映射和三个 ABI 的符号文件均已核对归档校验和。Play Console 显示 242 已附加 ReTrace 映射和原生调试符号。
- Flutter 静态分析、上传签名、bundletool 和 20 个 64 位原生库的 16 KB ELF 对齐校验通过。与 241 相比，权限、组件、最低 API 24、目标 SDK 36 和竖屏约束未变。三个 ABI 均使用生产 API，Android Firebase 项目为 `card-ai-2e184`。
- 本次仅核实 Android 内测分发，未发布公开版本或 iOS，未修改生产服务端或计费开关。通过 Play 安装 242 后的实际试用资格、购买验单、权益恢复和单张／多张扫描仍待真机验收。
