# v1.1.5 开发文档

状态：已归档。启用日期：2026-11-26（Asia/Shanghai），归档日期：2026-12-23（Asia/Shanghai）。创建基线为 `main@47a7ec9a`。后续开发入口为 [v1.1.6](../v1.1.6/README.md)。

v1.1.4 已于 2026-11-26 原位归档。本版本承接自本日期起的新增、变更、移除和实际验证；未变化的产品、兼容、订阅、部署及历史验收继续引用 v1.1.4、v1.1.3、v1.1.2 或更早版本，不复制整套历史文档。

文档版本切换只更新记录入口。代码、数据库、环境、App 制品和 Git tag 分别按各自的发布记录管理。

## 当前基线

- [v1.1.4 开发归档](../v1.1.4/README.md)保留上一阶段的产品输入、架构、业务、API、Admin、官网、测试、构建、部署和验收记录。
- v1.1.4 及更早版本的结论按原检查日期理解。后续新证据在本版本按日期补充，并链接原记录。
- App 向后兼容规则继续引用 v1.1.2 的[人员阅读版](../v1.1.2/05-delivery/app-backward-compatibility-plan.md)和[AI 执行版](../v1.1.2/03-data-api/app-backward-compatibility-ai-guide.md)。
- Flutter UI 继续遵循 [v1.0.0 UI 设计系统](../v1.0.0/00-product/ui-design-system.md)及已经生效的增量合同。

## 当前源码核对（2026-12-22）

- 当前 `main` 为 `ffa34921655ffa9ef29af0db6e0b875386db576c`；`apps/flutter-app/pubspec.yaml` 的源码版本为 `1.0.9+246`。该核对只描述仓库源码，不等同于商店分发版本、目标环境运行版本或真实设备验收。
- 当前服务端代码以 `production`/`development` 为环境值，Linux 入口明确只接受 `development`；PostgreSQL migration 当前到 `0025_google_play_session_inventory.sql`。
- Android Google Play 的可执行规则已落在 `apps/workers-api/src/google-play/access.ts`、`routes.ts` 与 Flutter `google_play_controller.dart`：`244` 是可信计费构建的历史免费豁免分界；购买还必须满足服务端计量、新售、可信构建和当前购买状态，详见 [Google Play 订阅与对账](03-data-api/google-play.md)。
- 当前官网实现位于 `apps/cardscanfox-web`；PVUV 浏览统计和已识别爬虫网络元数据上报属于官网 Worker 的独立观测路径，不接入 App 账号或业务写接口，详见[官网说明](../../../apps/cardscanfox-web/README.md)。

## 本期方案

- Android [邮箱注册与登录](../v1.0.0/00-product/modules/auth.md)遇到已注册邮箱时，密码页仅提供登录和找回密码。新邮箱继续进入验证码注册流程。

- [iOS 订阅实际调用链与 Android 对齐](01-flows/subscription-parity.md)涵盖启动、本地兜底、商品审批、购买和恢复。

- [Android 安装反馈回归（2026-12-10）](05-delivery/android-install-regression-20261210.md)记录订阅展示、前台核验、大图扫描和收藏后的首页刷新。

- [Android Google Play 订阅与上架方案](01-flows/google-play-subscription.md)是 2026-11-26 的评审/方案稿；其中的交易开放参数不代表当前开关状态，实际代码行为、环境开关和已验证边界以[Google Play 订阅与对账](03-data-api/google-play.md)为准。

- [Google Play 订阅配置内部包 1.0.8+221](05-delivery/google-play-internal-221.md)记录已发布的 Internal 版本、订阅入口及账号权限。

- [Linux dev 重新部署验收（2026-11-27）](05-delivery/linux-dev-redeploy-20261127.md)记录 `dev@682c092a` 推送、watcher 发布、运行回读及手工发布的 Node 版本边界。

- [Google Play beta 内测版 1.0.8+233](05-delivery/google-play-beta-internal-233.md)记录 Android 启动订阅与离线展示修复的内测发布。

- [Google Play beta 内测版 1.0.8+234](05-delivery/google-play-beta-internal-234.md)记录 Profile 恢复购买入口、断网刷新和测试购买资格提示的内测发布。

- [Google Play beta 内测版 1.0.8+235](05-delivery/google-play-beta-internal-235.md)记录 Android 已注册邮箱登录页修复的内测发布。

- [Google Play 正式包内测版 1.0.9+243](05-delivery/google-play-internal-243.md)记录 [242 安装反馈](05-delivery/google-play-internal-242.md#install-feedback-242)对应的订阅布局与新售资格刷新修复。

- [Google Play 正式包内测版 1.0.9+244](05-delivery/google-play-internal-244.md)记录订阅说明与卡牌详情诊断增量、内测发布和两套上传签名备份的验证范围。

- [Google Play 正式包内测版 1.0.9+245](05-delivery/google-play-internal-245.md)记录 [244 反馈修复的生产 API 发布](03-data-api/google-play.md#play-244-prod-api)、Android 内测发布与真机复测范围。

- [Google Play 正式包内测版 1.0.9+246](05-delivery/google-play-internal-246.md)记录 [245 反馈对应的生产 API 发布](03-data-api/google-play.md#play-245-prod-api)、兜底购买栏和 Lifetime 按钮调整及内测验收范围。

- 客户端、服务端与后台的本地实现、默认开关、双端回归和商业化验收见 [Google Play 订阅与对账](03-data-api/google-play.md)。

- Android 搜索待收藏和扫描复核按可用宽度排列批量操作。小屏、字号、键盘和 iOS 对照用例见[小屏布局验证](05-delivery/android-compact-layout.md)。
- [CardScanFox 官网 PVUV 与爬虫命中上报](../../../apps/cardscanfox-web/README.md)记录当前官网 Worker 的浏览统计脚本、爬虫筛选、网络元数据上报和失败边界。

## 文档路由

| 目录 | 记录范围 |
|---|---|
| `00-product/` | 新产品输入和明确批准的需求补充；不复制旧 PRD |
| `01-flows/` | 新增或变化的用户流程、状态和跨端行为 |
| `02-architecture/` | 新架构决策、部署拓扑和运行边界 |
| `03-data-api/` | 新数据模型、迁移、接口和兼容增量 |
| `04-admin/` | Admin 新功能和操作合同 |
| `05-delivery/` | 测试、构建、部署、回退和验收证据 |

当前增量：

- [Card keyword cycle Phase 2 implementation](05-delivery/card-keyword-cycle-phase2.md)

没有对应增量时不创建占位文档。新增文档必须从本 README 提供入口；已有合同未变化时直接引用历史版本。

## 记录规则

- 本版本的新增、变更、移除和实际验证已冻结在 `docs/releases/v1.1.5/`；后续开发资料写入 [v1.1.6](../v1.1.6/README.md)，不得继续向 v1.1.5 或更早归档版本追加新功能或新日期检查点。
- 本地验证、CI、dev、prod、商店发布、用户反馈和 Agent 独立验收必须分别标记，未执行项不得写成通过。
- 实现类文档以对应版本的代码、Schema／迁移、运行配置和测试为主证据，并保留检查日期、来源提交和环境边界。
- 行为、Schema、API、配置、架构或运维变化应在同一任务同步相关文档。
- 不在正式 docs 中保存执行日志、任务快照、截图、Secret、Token、私钥或原始生产响应。
- 文档版本、App 版本、API 版本、Git 提交和环境运行版本分别管理；创建 v1.1.5 不代表代码、数据库或环境发生变化。
