# Android Google Play 订阅与对账

安装证明使用 Play Integrity 已核实的包名、签名、构建号和时间。首次游客会话写入 PostgreSQL，邮箱注册、登录和 Google 登录从当前安装的可信会话承接证明。已有会话可在 `POST /api/v1/entitlements/google/installation` 提交绑定当前会话的新证明。旧版请求仍使用原认证格式。Linux dev 只有在 `APP_ENVIRONMENT=development` 且 `ANDROID_INTEGRITY_ALLOW_DEVELOPMENT=true`、请求未携带 Integrity token 时才走开发认证分支；该分支不写入 `verified_build`。dev 侧载若再显式发送 `X-Play-Dev-Metering: 1`，最多用于测试计量额度，`sales_available`/`can_purchase` 仍要求真实 Play 证明写入的构建号达到批次最低值；非空购买清单同步始终要求安装证明。

`0019_google_play_subscriptions.sql` 为业务环境和 Google package 创建独立的配置、存量资格、购买、订单、通知和审计存储。先在相应环境迁移，再发布调用这些表的服务。回退应用版本时保留表和已入账事实。`GOOGLE_PLAY_PACKAGE_NAME` 与 `APP_ENVIRONMENT` 共同确定 scope。批准存量截止时间和首个计费构建后，通过参数化的 `google_play_prepare_rollout(scope, cutoff, first_build)` 一次性快照该环境的 Android 空间。`metering_enabled` 控制新版额度，`sales_enabled` 控制新售，默认均关闭。新额度只统计预留时记录了本批次的免费扫描。新售取决于计费和新售开关、当前会话的可信构建号，以及是否已有有效购买。从可信计费构建 244 起，旧快照不再产生 `legacy_free` 豁免，已计量的游客和注册账号均取 `metered`。低版本兼容和未获可信构建的安装仍按原规则处理。Android 游客及注册账号通过 Google 验单后，有效的测试购买与正式购买使用相同的会话权益规则。订单按 Google 返回的 `test` 或 `live` 分类，正式收入归因只使用正式交易。

迁移 `0024_drop_google_play_test_space.sql` 删除旧测试名单。发布时先备份并切换到已移除名单查询的 API，再执行该迁移。kd201 的自动部署先执行随包迁移，连续提供服务时分两次发布，先更新 API，再发布删表迁移。回滚到仍依赖名单的 API 时，先从备份恢复名单表及原登记记录。此前因名单受阻的订单可在原账号点 Restore，按 Google 当前返回的购买状态重新验单。

服务端使用独立的 `GOOGLE_PLAY_PUBLISHER_EMAIL` 和 `GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY` 请求 Publisher API。`GOOGLE_PLAY_TOKEN_HASH_KEY` 使用 32 字节随机密钥的无填充 base64url，作为稳定索引密钥保存。`GOOGLE_PLAY_ENCRYPTION_KEYS` 以逗号分隔 `keyId:base64url`，首项用于写入，旧项用于回查历史密文。轮换加密密钥时保留旧项，索引密钥变更需先迁移历史映射。应用和后台均通过服务端访问商店。

以上为当前 `main` 的源码契约；运行环境的实际开关、商店目录、部署版本和远程数据必须引用带日期的交付记录，不能仅由源码推断。

## 当前 Play 购买与会话权益

Android 冷启动、切换 Kando 身份、回到前台、购买回调和手动 Restore 都使用 Play Billing 为此应用返回的完整订阅及一次性购买列表。在多 Google 账号设备上，验收以 Billing 实际返回的购买为准，Play 商店界面切换头像后需核对该应用的结算账号。[Google Play 结算测试](https://developer.android.com/google/play/billing/test)

新版客户端请求携带 `X-Play-Current-Purchases: 1`。首次同步前，服务端仅按既有的免费策略提供功能。`GET /api/v1/entitlements/google/play` 提供会话绑定和 `inventory_revision`。同一路径的 POST 接受 `session_id`、`expected_revision` 和完整的 `purchase_tokens`。非空清单需要 Play Integrity 证明，绑定此会话、版本及全部 token，并逐笔用 Publisher 核验。扫描额度、文件夹和 Performance 都读取同一会话与仍然有效的购买。明确的空清单撤下旧权益，较早请求的结果在版本发生变化后失效。商店查询失败时保留未知状态。离线展示仅采用与当前购买清单匹配且仍有效的本地核验记录。

订单、退款和收入归因继续使用原购买空间。各环境先应用 PostgreSQL 迁移 `0025_google_play_session_inventory.sql`，再更新 API 和 Android 客户端。迁移仅新增随会话清理的表，旧客户端可继续调用原 verify 接口。回退 API 前需配套回退使用新协议的 Android 客户端，保留新表和交易数据。

## 环境与商店通知

Linux kd201 的 `development` 使用独立 PostgreSQL。Cloudflare 的 `production` 使用生产 PostgreSQL。各自在发布 API 前依次执行 `0019`、`0020` 和 `0021`。`0019` 提供计费、通知和账务表，`0020` 为 Google 订单增加商店服务周期和首笔扣款归因，`0021` 为 Google 通知增加可空的脱敏 JSON 字段。旧服务仍可写入收件箱，回退时保留该字段和已有快照。Billing 制品、Play 发布轨道、业务环境、Google 标记的测试交易是不同维度。每个环境按实际安装包配置 package 和自己的密钥。

kd201 从 dev Pub/Sub 订阅拉取。使用推送的环境通过 `POST /api/v1/google-play/notifications` 接收，配置 `GOOGLE_PLAY_PUSH_AUDIENCE`、`GOOGLE_PLAY_PUSH_EMAIL`、`GOOGLE_PLAY_PUSH_SUBSCRIPTION` 和 `GOOGLE_PLAY_TOPIC`。服务端验证 Google 签名、受众、服务账号、订阅名和 package，以 topic 和消息 ID 去重。测试消息只验通道，退款审核消息单独隔离。已支持的订阅事件和订阅商品的作废事件触发商店回查。作废回扫按页保存进度，完成时间窗后保留一天重叠范围。已绑定的过期 token 可以凭真实订单号补账。生产回查、测试下单和价格配置需使用对应环境的授权账号。

### prod 实时通知推送

正式包 `com.cardai.tcg` 的 Play Console 已启用订阅、作废及全部一次性商品通知。许可测试购买没有单独路由，和正式购买共用生产主题。后台按 Google 验单后的 `test`／`live` 区分购买，不能用主题代替验单。生产推送与 kd201 的 dev 拉取相互独立。

生产 Worker `toccards-api-prod` 以四个 Secret 绑定接收推送，后续发布须保留：

| 绑定 | 与 Google Cloud 对应的配置 |
| --- | --- |
| `GOOGLE_PLAY_TOPIC` | `projects/tcg-card-2072d/topics/play-rtdn-prod` |
| `GOOGLE_PLAY_PUSH_SUBSCRIPTION` | `projects/tcg-card-2072d/subscriptions/play-rtdn-prod-push` |
| `GOOGLE_PLAY_PUSH_EMAIL` | `card-prod-rtdn-push@tcg-card-2072d.iam.gserviceaccount.com`，仅用作无密钥 OIDC 推送身份 |
| `GOOGLE_PLAY_PUSH_AUDIENCE` | 与推送端点一致：`https://api.tcgcard.fun/api/v1/google-play/notifications` |

推送保留 Pub/Sub JSON 包装，确认期限 30 秒，未确认消息保留 7 天，订阅永不过期。主题管理员须在**该主题**上为 `google-play-developer-notifications@system.gserviceaccount.com` 核实或授予 `roles/pubsub.publisher`。这是 Play 向主题发布的身份，不是推送到 Worker 的身份。[Google 配置说明](https://developer.android.com/google/play/billing/getting-ready#configure-rtdn)

验收时从 Play Console 发送测试通知，在生产后台按「通道测试」查询 `received_test`；再用真实测试购买或续期核对「测试购买」的事件与订单。仅收到无凭据请求的 401 不代表推送成功。[243 配置及待验项](../05-delivery/google-play-internal-243.md#prod-rtdn-243)

### dev 实时通知接入与验收

2026-12-08 排查 `card dev`（`com.kando.kandoApp.beta`）时，kd201 的收件箱有 9 条 `topic=voided-purchases` 的主动回扫记录，实时推送为 0。Play Console 的实时开发者通知开关关闭、主题为空，kd201 缺少四项推送配置，内网 API 返回 503。公网回调当时只接收 Apple Sandbox，Google 路径返回 404。Admin 支持按订阅、一次性商品、退款和通道测试查询。

1. **Google Play 发布。** 在主题 `projects/tcg-card-2072d/topics/play-rtdn-dev` 上给 `google-play-developer-notifications@system.gserviceaccount.com` 授予 `roles/pubsub.publisher`。在 Play Console 的 `card dev` 创收设置使用这个完整主题名，并保存所有通知类别。[Play 官方配置](https://developer.android.com/google/play/billing/getting-ready#configure-rtdn)
2. **kd201 拉取。** 在同一主题的原订阅 `play-rtdn-dev-push` 上选择传送类型「拉取」，保留原 ID 和积压。在该订阅上给 `card-dev-play-publisher@tcg-card-2072d.iam.gserviceaccount.com` 授予 `roles/pubsub.subscriber`。在 kd201 私有环境填写 `GOOGLE_PLAY_TOPIC` 和 `GOOGLE_PLAY_PULL_SUBSCRIPTION` 的完整资源名，沿用现有 dev 验单账号和购买令牌加密配置，重新创建 API 容器。kd201 通过出站 HTTPS 拉取，消息写入内网 PostgreSQL 后才确认。无效消息或写入失败的消息留待重新投递。保留期内需处理积压。[Google 拉取权限](https://cloud.google.com/pubsub/docs/pull-messages) · [Linux 环境样例](../../../../deploy/linux/.env.example)
3. **真实投递验收。** 用 Play Console 的「发送测试通知」触发官方消息。在 dev Admin「谷歌通知消息」选「通道测试」并查询，核对 topic、消息 ID 和 `received_test`。再用许可测试订阅的首购或续费，在「测试购买」中把 `subscription:4` 或 `subscription:2` 及购买标识与订单对上。尚未核实的交易先清空环境筛选。`voided-purchases` 行来自主动回扫。

**早期推送方案的实测记录（2026-12-08）。** 以下结果对应改用拉取前的配置。

2026-12-08 本地验证使用 Node 22.23.4、测试签发的 OIDC 令牌和内存 PostgreSQL。经 Worker、Linux 网关与 API 投递的首购、续费、一次性商品和通道测试各入库一条，Admin 按消息 ID 可查。重复投递仍为一条，错误 audience 返回 401。审查覆盖了 Google 专用 HTTPS 回源、回调白名单和入库确认，Apple Sandbox 的回归通过。当时公网回源及官方投递待验。

**2026-12-08 dev 部署与实测。** `codex/dev-andriod-subscribe@10922f51` 已合入 `dev@a3cae592`。kd201 watcher 发布 `branch-dev-a3cae5926d57-20261208133959`，运行 API 和 11 个 Admin 静态文件与 release 一致。API 已加载上述四项配置，内网 Google 入口对无令牌 POST 返回 401。独立 dev 回调 Worker `54537a5b-a731-4203-9aef-001a35ab5120` 承接 100% 流量。公网 Google 入口返回 `503 CALLBACK_ORIGIN_NOT_CONFIGURED`，Apple Sandbox 对空 JSON 返回 400。主机网关已同步并保留原文件，重启 `toccards-callback-gateway.service` 需要交互式管理员认证，Google 专用 HTTPS 回源仍待配置。

`card dev` 已保存全部通知类别，主题为 `projects/tcg-card-2072d/topics/play-rtdn-dev`。推送订阅 `play-rtdn-dev-push` 使用无密钥身份 `card-dev-rtdn-push@tcg-card-2072d.iam.gserviceaccount.com`，保留 JSON 包装，端点与 audience 均为上述公网地址。Play 官方测试提示“无法发送测试通知”。当前 Cloud 账号无法查看该主题的 IAM 策略，需由主题管理员核对并授予 Google Play 发布身份 `roles/pubsub.publisher`。

登录 dev Admin 后，清空“环境”并点击“查询”显示 9 条退款／作废，选择“通道测试”后为 0 条。kd201 按 beta 包只读核对，9 条均来自 `voided-purchases`，实时主题为 0 条。北京时间 14:24 回查，kd201 已验单并记录同一笔 `cardai-dev-weekly-auto-v2` 测试订阅的首期订单（14:14:48）和首次续费订单（14:19:53）。按购买标识或订单号匹配，两笔订单对应的实时通知均为 0 条，官方通道测试的消息 ID 仍待取得。

**2026-12-08 切换 kd201 拉取后的实测。** 修复 `778fff50` 已由 `codex/dev-andriod-subscribe` 推送并快进合入 `dev`。Google Cloud 回读原订阅 `play-rtdn-dev-push` 的传送类型为「拉取」，消息保留 7 天。北京时间 15:50 在 kd201 核对 release `branch-dev-778fff505186-20261208154608`、manifest 及 watcher 的 `last-deployed-sha`。API、数据库均健康，运行 API 的 SHA-256 和 11 个 Admin HTML/JS/CSS 文件与该 release 一致。迁移预检 `pendingMigrations=[]`。本地 Workers 994 项、Admin 104 项测试通过。

运行中的 API 已加载 dev 订阅并向 Pub/Sub 拉取，Google 返回 HTTP 403。使用同一服务账号对该订阅执行 `testIamPermissions`，响应中没有 `pubsub.subscriptions.consume`。Play Console 发送官方测试通知仍提示「无法发送测试通知」。当前操作账号无权查看主题策略，Google Play 发布身份的有效权限仍需管理员核对。部署后在 dev Admin 清空筛选，9 条均为退款／作废，选择「通道测试」得到 0 条；与 dev PostgreSQL 按 beta 包、topic 的只读计数一致。正式验收仍需一条官方测试消息和一条能匹配订单的首购或续费通知。

**2026-12-09 管理员执行 Pub/Sub 授权后的实测。** kd201 运行的 `778fff50` 以自身服务账号调用 `testIamPermissions`，Google 返回 HTTP 200 和 `pubsub.subscriptions.consume`。该账号读取主题和订阅的 IAM 策略均返回 403。北京时间 10:35，dev PostgreSQL 中上述实时主题已有 7 条 `processed` 测试购买通知，分别为首购 1、续费 3、取消 1、到期 2。另有 9 条 `voided-purchases` 主动回扫记录。实时主题中的这些商店事件发生于 12 月 8 日，12 月 9 日由 kd201 收到。

首购 `22803928830797046`、续费 `23741423610695467` 均按同一 dev scope、测试环境及购买标识匹配到对应订单，商店事件与扣款时间分别相差 28 毫秒和 59 毫秒。当时 dev Admin 默认筛选「正式购买」，查看这些记录需手动选择「测试购买」后点击「查询」。本轮复验时 Admin 要求重新登录。Play Console 的「发送测试通知」两次返回 `6795D11F`，截至上述时点，`kind=test`、`state=received_test` 的消息数为 0，通道测试消息 ID 与登录后的页面复核仍待补齐。

**2026-12-09 官方测试通知与 dev Admin 验收通过。** Play Console 显示发送成功。kd201 从 dev 主题收到两条 `testNotification`，状态均为 `received_test`。按北京时间，消息 `23652893582550646` 于 10:49:08.923 触发，10:49:10.160 入库。消息 `23654061413936173` 于 10:49:21.617 触发，10:49:27.888 入库，耗时 6.271 秒。

在已登录的 dev Admin「数据统计 → 谷歌通知消息」，选择「通道测试」并按消息 ID `23654061413936173` 查询，列表返回 1 条。详情显示 `TestNotification`、`已收到测试通知`，来源为 `projects/tcg-card-2072d/topics/play-rtdn-dev`，包名为 `com.kando.kandoApp.beta`。在「测试购买」按 `22803928830797046` 查询也返回 1 条。详情显示 `SUBSCRIPTION_PURCHASED · 4`、`新订阅购买`、`已处理`，订单号与已对账的首购订单一致。

### dev 周订阅与年订阅（2026-12-02）

Google Play 回读 `com.kando.kandoApp.beta` 的 `cardai.dev`，`cardai-dev-weekly-auto-v2` 为 `ACTIVE / P1W`，`cardai-dev-yearly-auto-v2` 为 `ACTIVE / P1Y`。美国区分别为每周 USD 4.99、每年 USD 69.99。旧的两个 `-auto` 方案均为 `INACTIVE / P1M`。其他地区以 Play 设备报价为准。

当时的 Page、Modal 无配置时仅展示两个无优惠基础方案。2026-12-14 起的本地三卡规则见下节。服务端对周、年基础方案精确匹配环境、包名、商品、基础方案及空优惠 ID。旧方案和单独优惠依原商品准入规则验单与恢复。收入事件仍依赖商品绑定。

在 kd201，开启开发安装豁免的 beta 侧载包可测试免费皇冠、Performance 锁定、一个自定义收藏夹和相机／相册共用的 10 次成功扫描。测试标志仅用于对新版侧载会话施加限制。已登记的存量用户继续使用原资格。真实结算需要可信 Play 构建及已启用的新售和计费开关。2026-12-02 回查时，rollout、测试空间与可信构建均为空，Play Integrity 包名、证书与服务账号尚待配置。

<a id="android-lifetime-fallback"></a>
### Android 兜底补回 Lifetime（2026-12-14）

`7cd82d1a` 的 `playFallbackConfig` 只生成周、年方案，展示转换固定按订阅拼接空优惠，部分报价返回时页面还会隐藏无报价的兜底卡片。用 Dart 3.13.7 直接运行原函数，两个环境均返回 `[Weekly, Yearly]`，检查一次性选项失败（退出码 1）。

Page、Modal 分别读取配置。无配置或全部停用时展示 Weekly、Yearly（默认）和 Lifetime。Play Console 只读核对两个包的 `lifetime` 购买选项均有效、向后兼容。dev 使用 `cardaidev1.lifetime//lifetime`，prod 使用 `cardai.lifetime//lifetime`。中间的基础方案 ID 为空，末段是购买选项 ID。缺少报价时保留卡片并允许重试，不能以其他方案代购。

Lifetime 属于非消耗型一次性商品。购买前 App 请求当前入口的 `GET /google-play/catalog?placement=…&presentation=1&checkout=1`，要求兜底商品完整匹配服务端 `products` 中已准入且仍可售的选项，并重新核对设备报价。周、年的固定验单范围、已启用的运营配置、iOS 和 V1 接口保持不变。商店商品有效不代表后台已准入。

本地验证与代码审查（Windows，2026-12-14）

- 同一 Dart 复现脚本修复后在两个环境均返回 `[Weekly, Yearly, Lifetime]`，退出码 0。Flutter 3.47.9 在 `apps/flutter-app` 运行 `flutter test --no-pub --reporter expanded test/google_play_controller_test.dart --name 'Lifetime|unconfigured Play|retry replaces|cold start|offline startup Page|cached Android Page'`。首轮 9 项通过，2 项在模拟拉起支付后等待动画结束超时。改为等待模拟商店收到购买请求并检查参数，复跑 11 项通过（退出码 0）。
- `flutter test --no-pub --reporter expanded` 指定 `test/` 下的 `google_play_controller`、`startup_subscription_gate`、`subscription_android_free_policy`、`subscription_display`、`subscription_restore_ui`、`subscription_product_registry`、`subscription_entitlement_cache`、`subscription_analytics`、`subscription_server_entitlement_sync` 九个 `_test.dart` 文件，189 项通过（含上述 11 项）。`flutter analyze --no-pub` 无问题。Node 22.23.4 和 pnpm 11.28.10 在仓库根目录运行 `pnpm --filter @kando/workers-api exec vitest run src/google-play/subscriptions.postgres.test.ts --maxWorkers=1`，22 项通过。以上命令退出码均为 0。
- 代码审查通过。已核对两个入口的优先级、缺报价占位、年订阅默认选择、一次性计费说明和结算参数。失效、选项变更或变价时无法拉起原报价付款。共享界面的改动仅命中 Google Play，未改 StoreKit、服务端或商品准入数据。
- 测试使用模拟 Billing 和 Publisher 响应。dev 后台会话过期，kd201 的本地 SSH 身份文件不可用，未确认 dev、prod 商品准入。`adb devices -l` 未列出设备，Windows 环境未运行 iOS 真机。发布前由运营确认两个环境的商品准入，由移动端 QA 在 Play 安装包验证实际报价、一次性购买、权益与恢复。未打包或发布。

### 后台查询通知

在「数据统计 → 谷歌通知消息」，首次进入或点击「重置」，dev 默认查询「测试购买」，prod 默认查询「正式购买」。清空环境后点击「查询」可查看全部购买类型，也可单独选择「通道测试」或「未核实」。业务环境和包名由当前 API 决定，筛选选项、分页、详情和重试均限定在该范围。

生产环境尚未配置 `GOOGLE_PLAY_PACKAGE_NAME` 时，通知列表、筛选选项和详情可使用 Play Integrity 已配置的 `ANDROID_PLAY_PACKAGE_NAME` 查询对应正式包。显式配置的 Google Play 包名优先。通知接收、重试、计费和应用购买清单仍使用各自现有的 Google Play 配置。

列表和详情的订阅 SKU 显示「商品 ID / 基础方案 ID」，例如 `cardai.dev / cardai-dev-weekly-auto-v2`。有订单号时优先取同一购买凭证的对应订单。无订单号时，使用同一商品和凭证的验单方案。若该凭证下已记录过不同方案，或仅有通知中的商品 ID，则只显示父商品。一次性商品显示其 SKU。SKU 筛选可选择具体方案，也可选择父商品查看其所有方案。

谷歌通知还可按 UID、原始交易 ID、订单 ID、消息类别、通知类型、处理状态、消息 ID 和 UTC 创建时间查询。原始交易 ID 取同一购买链最早已核实的订单。详情分别展示原始交易 ID、通知携带的订单 ID 和该购买最近的订单。订单 ID 还可匹配同一购买凭证的已核实关联订单。

通知名称按产品《订阅通知状态.csv》展示，覆盖 19 个订阅事件、2 个一次性商品事件、2 种退款类型、拒付待审核、通道测试和未知通知。详情包含处理结果与脱敏通知快照。退款原因值 `7` 显示「拒付申请待审核」，历史消息缺少原因时显示「退款待审核（未确认原因）」。一次性商品通知和待审核退款供排查，已核实的交易继续由原账务流程入账。历史作废消息和主动回扫若缺少退款类型，显示「未记录退款类型」。

运营可在详情查看并复制新收到的脱敏 JSON。购买与退款令牌、账号标识和推送认证信息均从快照排除。历史记录及主动回扫显示现有字段和快照缺失原因。只有超级管理员可说明原因后重新处理失败消息。

2026-12-09 用同一组用例在本地回放 `af7a76fa`。旧通知页在 dev 固定发送 `store_kind=live`，旧查询只匹配父商品 ID，按完整周方案查到 0 条。修复后同一查询返回周订阅及其退款两条记录。代码复核确认列表、详情和筛选使用相同的 SKU，关联订单限于同一环境、包名、购买类型和凭证。

本地 Node 22.23.4 下，Admin 的 `node --test test/*.test.mjs` 通过 107 项，Workers 的 `vitest run --maxWorkers=1 src/admin/billing-order-report.postgres.test.ts src/google-play/subscriptions.postgres.test.ts` 通过 29 项。Admin 和 Workers 的 `tsc --noEmit -p tsconfig.json` 均通过，Admin 的 development、production 两种模式均完成内存构建。dev 和 prod 的登录态页面待部署后复核。

2026-11-26 本地核对了 25 条通知映射。Admin 99 项测试和服务端 4 个文件的 79 项专项测试通过，覆盖 Google 签名投递、幂等、脱敏、环境隔离、受控重试，以及 Apple 通知和订单汇总。dev 与 prod 的 Admin 构建通过。本机浏览器使用模拟通知验证了查询、重置、刷新和退款详情，真实 Play 推送仍待联调。

### Linux dev 后台配置与查询（2026-11-27）

kd201 上的管理员打开 Google Play 通知或订阅配置时，通知列表、筛选选项、商品和展示配置接口均返回 `503 GOOGLE_PLAY_NOT_CONFIGURED`。运行容器缺少 `GOOGLE_PLAY_PACKAGE_NAME`，独立数据库的迁移已到 `0021`。在 `shared/.env` 补入 Android 测试包名 `com.kando.kandoApp.beta` 后，仅用当前镜像重建 API，health 返回 200。Linux 配置样例已补入相同包名。该设置决定后台读取的环境和包名，新售和计费仍由对应开关控制。

功能分支提交 `a2af9ab1` 将 Google 配置写入和订单补账改为调用后台已有的 `createRequestId()`，支持内网 HTTP。本地登录回归覆盖通知、筛选选项、商品、配置和订单五个入口，空数据均返回 200，显式刷新商店目录仍要求 `GOOGLE_PLAY_PUBLISHER_EMAIL` 和 `GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY`。测试包的真实通知投递还需要配置该环境的 Pub/Sub。Admin 100 项和服务端专项 88 项通过，代码复核确认请求权限、幂等字段和 Apple 业务路径沿用原实现。

管理员重新登录 kd201 后，Google 通知列表、筛选选项、商品、展示配置和订单五个接口均返回 HTTP 200。通知页显示开发环境和测试包名，列表为空。订阅页和弹窗均显示「未启用 · 版本 0」。订单统计默认显示正式购买，订单数为 0。iOS 订阅配置、苹果通知及原订单统计的读取接口也返回 200。

复验时远端 `dev` 为 `c337da8a`，尚未包含 `a2af9ab1`。kd201 实际加载的 `index-CPmA0NRy.js` 在保存 Google 配置和订单补账时仍直接调用 `crypto.randomUUID()`，内网 HTTP 页面没有此方法。这两项需在修复发布至 dev 后复验。本次仅查询后台，未保存或启用配置、补账或发起商店交易。

### 从 Play 刷新目录

打开配置页时，后台从当前环境的数据库读取已审批商品和展示配置。点击「从 Play 刷新目录」后，服务端才加载实时目录。审批商品和启用展示配置时，服务端会再次核对在售状态。2026-11-27 在 kd201 的 API 容器和持久配置中分别核对变量是否有值，确认测试包名为 `com.kando.kandoApp.beta`，Publisher 邮箱和私钥均缺失。截图中的 `GOOGLE_PLAY_UNAVAILABLE` 发生在请求 Google 之前。

1. 由管理员在服务账号所属 Google Cloud 项目启用 Google Play Developer API，并在 Play Console「用户和权限」中给该账号授予目标测试应用的目录访问权限。Google 按包名列出订阅。此前发布的 Internal 221 属于 `com.cardai.tcg`，kd201 查询的是 `com.kando.kandoApp.beta`。[内部测试包记录](../05-delivery/google-play-internal-221.md)
2. 通过私有配置渠道将同一服务账号 JSON 的 `client_email` 和 `private_key` 分别写入 kd201 的 `~/apps/toccards-test/shared/.env` 中的 `GOOGLE_PLAY_PUBLISHER_EMAIL` 和 `GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY`。重建当前 release 的 API 容器，使新配置生效。
3. 重新进入 Google Play 订阅配置，点击刷新。成功时显示可向新订阅者销售的自动续订方案。返回空目录时核对测试包下基础方案的激活状态和可售地区。缺少凭据时接口返回 `503 GOOGLE_PLAY_PUBLISHER_NOT_CONFIGURED`。Google 拒绝访问时返回 `GOOGLE_PLAY_PUBLISHER_PERMISSION`。后台在商品目录卡片中保留原因供排查和重试。

本地验证通过 Admin 101 项、Workers 6 个相关文件 82 项、Linux 预检 8 项、Admin/API 类型检查及 dev/prod Admin 构建。首次运行 Workers 专项时额外命中了 `.wrangler` 中历史源码副本的 2 个失败用例。上述 82 项为按仓库正式测试范围排除该目录后的结果。Linux dev 发布包 dry-run 通过，包含 3 项 bundle 测试。真实后台构建配合模拟商店响应，在浏览器验证了首次打开只读已审批商品、刷新失败后重试、成功空目录、返回在售方案及再次失败后禁用旧选项。代码复核覆盖目录调用方和 iOS 订阅配置错误处理。kd201 实际页面的本轮浏览器会话已回到登录页。真实测试包的刷新仍待 Publisher 授权和注入后用管理员会话复验。

### 测试包空目录的实测结果（2026-11-27）

`card dev` 的服务账号仅获得 `com.kando.kandoApp.beta` 的应用只读权限。kd201 使用本机生成的私钥，Google Cloud 保存对应的公钥证书，有效期至 2027-11-27。轮换时须在到期前向同一服务账号添加新证书，更新 dev 私钥、重建 API 并实测刷新后再撤销旧证书。

服务账号 OAuth 返回 200。测试包没有订阅时，Google 的实时订阅列表返回 HTTP 204，响应体为空。旧版后台把空响应视为无效目录，实测刷新返回 `503 GOOGLE_PLAY_CATALOG_UNAVAILABLE`。现在目录分页遇到 204 时返回已读到的条目，首个订阅列表为空时显示空目录，优惠列表为空时保留在售基础方案。HTTP 200 返回 JSON `null` 仍报目录异常，拒绝访问仍报权限错误。订单、验单和 Apple 路径的校验保持独立。

kd201 的 watcher 已发布 `dev@f5bf69d1`。API 健康，实际预检无待迁移项。在运行容器内执行同提交的目录读取，使用容器自带的 dev 凭据访问 Google，得到 0 条记录。修复前已在登录态后台点刷新复现 503；部署后重新登录 kd201，在「Google Play 订阅配置」点击「从 Play 刷新目录」，`GET /api/v1/admin/google-play/products?refresh=1` 返回 HTTP 200，页面显示「当前应用没有可向新订阅者销售的自动续订方案」，未显示异常提示。Google、Apple 订阅及权益服务端回归共 216 项通过，Linux 打包专项 3 项通过。

同日已将 `card dev` 的 `1.0.8+222` 发布到内部测试轨道，Play Console 的订阅页已出现可用的「创建订阅内容」。该包使用独立 beta 上传证书和 kd201 API，包含 Billing Library 9.1.0 及 `com.android.vending.BILLING`。包名、签名和 20 个 64 位原生库的 16 KB 对齐均已核对。AAB 来源为 `c84f23e8`，SHA-256 为 `8305f678b303a0c7817f021da39330513193b83a5c0b6b781e0c9b899490fa49`。发布时测试人员列表为空，商品定价、基础方案、真机购买与 RTDN 联调待完成。

## 订单与收入

在「数据统计 → 订单统计」统一查询 iOS 和 Android 订单，默认查看正式购买。按平台切换国家和 SKU 选项，同一国家兼容两端的两位和三位代码。`GET /admin/billing/orders`、`/options` 和 `/export` 使用当前环境授权的 Apple 商品与 Google 包名。分页按订单时间倒序，合计和 XLSX 使用已应用的筛选条件。订单列表保留扣款原额和累计成功退款金额，顶部金额合计按 USD 净额计算。金额未核实的订单在汇总标记待对账，已核实的部分退款金额仍计入退款合计。

生产环境尚未配置 `GOOGLE_PLAY_PACKAGE_NAME` 时，订单列表、筛选选项、导出及 Android 账务明细使用 Play Integrity 已配置的 `ANDROID_PLAY_PACKAGE_NAME` 读取该正式包已入库的订单。订单列表的 `google_play_configured` 表示报表可读取 Android 来源，筛选接口的同名字段继续控制补账入口。查询范围仍区分正式和测试购买。

Android 订单的安装时间取服务端首次记录该安装的 UTC 时间（`app_installation.first_seen_at`）。游客订单保留 `guest:<UID>`，通过原 Android 游客的 `device_id` 对应安装记录，即使安装当前关联的 UID 已变更，也能查到原来的时间。注册账号订单按其 UID 取最早的 Android 安装记录。缺少对应安装记录时，列表显示 `--`。安装日期筛选与 XLSX 导出使用同一字段。

Google 按完整订单号合并账务事件。订单时间取最近的成功退款时间、扣款时间或已核实周期开始时间，扣款次数根据链上已核实的正金额扣款计算。点击 Android 订单 ID 可查看扣款、成功退款和汇率快照。超级管理员可从订单统计发起报告订单补账。原 Apple 统计接口及 Google 事件明细接口继续供既有调用方使用。新增接口限 Admin，复用 `0019` 至 `0021` 的已有关联数据。

Android 的 Firebase 收入使用 Play 与 Analytics 的自动集成。Flutter 的 Apple 手动收入通道继续只处理 App Store 交易。若选择 **Singular SDK** 作为 Google 首次付费的上报方，财务先核对该应用的现有自动导入，再在对应环境设置 `GOOGLE_PLAY_SINGULAR_SDK_FROM` 为 UTC 切换时间，例如 `2026-12-01T00:00:00Z`。默认关闭。时间只用于划分上报责任，实际启用日由运营确定。

正式收入只接受 Google 已验证的正式订单、已处理且大于零的金额，以及能由商店服务周期确定的首次付费。订阅的首期按 `period_start <= started_at < period_end` 判断。若缺少结束时间，仅沿用起点完全相等的旧判定。后台订单的首次付款分类使用同一首期判断。若首期为已核实的零元试用，仅其结束时间与下一付费期起点相接的正金额扣款可生成首扣回执，支持两笔订单倒序到达。商品准入配置优先提供正式事件名。周、年和 Lifetime 的兜底 SKU 缺少配置时，正式包使用 `weekly_Google`、`yearly_Google`、`lifetime_Google`，dev 使用相应的 `_Google_Dev` 事件。正式 SDK 上报仍按原切换时间生效。事件键包含业务环境、商店、包名和完整订单号。当前 Android 账号下的一个安装负责交给 Singular，回执确认中断后由同一安装重试，另一台设备恢复购买不会重新发送。SDK 本地接收和供应商后台入账分别验收。续费及退款记录以服务端账本为准。

<a id="dev-beta-singular"></a>
### dev 内测收入（2026-12-21）

- **启用与停用。** 在 Singular 确认 beta 应用、测试设备和正式报表隔离后，仅在 kd201 私有环境中把 `GOOGLE_PLAY_SINGULAR_TEST_FROM` 设为本轮测试开始的 UTC 时间（ISO 8601，含 `Z`），使 API 重新加载配置。未设置或无效时关闭，清空并重新加载即可停用。不要为此设置或调整正式的 `GOOGLE_PLAY_SINGULAR_SDK_FROM`。无新增迁移，停用或回退保留原始订单和回执。
- **范围与事件名。** 只有 `development:google_play:com.kando.kandoApp.beta` 下由 Google 判定为 `test`、扣款时间不早于上述时间的首笔正金额才可上报。免费阶段不发送收入，转付费仍须满足首扣证据。优先使用商品、基础方案及优惠精确匹配的后台 Singular 事件名。周、年、Lifetime 的兜底 SKU 缺少配置时，分别使用 `weekly_Google_Test`、`yearly_Google_Test`、`lifetime_Google_Test`。测试回执的 `scope` 额外带 `:test`，不改业务账本、正式回执或 Apple 归因。
- **交付。** 复用 V1 的 `singular_delivery` 与 `POST /entitlements/google/attribution`。没有可领回执时，最多即时核查一笔当前会话已验单、属于本付款空间且尚未对账的测试订单。报价和客户端自报金额不能作为收入。定时对账先写入时只读其已提交结果。Flutter 在同一会话合并重叠的回执查询，不阻塞购买成功反馈。
- **验收。** 用 Play 安装的 beta 包发起新的许可测试购买，在 dev 订单统计选择「测试购买」，对照测试设备的 Singular Testing Console 收入事件名、币种和金额。恢复购买不重复记账。服务端 `sdk_handoff_at` 只表示客户端确认交接，不证明供应商已入账。见[本地复验和未验证项](../05-delivery/android-install-regression-20261210.md#dev-beta-240-regression)。

<a id="play-244-feedback"></a>

### 244 内测反馈：历史豁免与 Singular 首扣（2026-12-22）

- 生产只读检查（`transaction_read_only=on`）：计量和新售开启，最低可信构建为 241。截图账号在 244 的会话清单为空，无有效购买，但命中历史免费快照。旧逻辑即使 `premium=false` 仍返回 `legacy_free`，使首页没有皇冠且高级功能仍可用。用户明确取消当前版本豁免后，服务端从可信计费构建 244 起统一计量。旧包兼容、V1 字段、原付款空间、存量记录和两个开关均不修改。无需迁移。
- 客户端：Android 账号详情和购买按钮下方不再出现两处额外说明，商店计费摘要照常保留。首页下拉原来只刷新资产，现同时重新核验 Play 购买。空 Restore、重新登录和冷启动沿用同一会话核验，不将网络错误判作无购买。iOS 不变。
- 正式包测试环境的三笔首购，服务周期分别早于订阅生效时间 285、360、242 毫秒，旧 SQL 的精确相等判断漏掉全部三笔。按上述半开区间对照，三笔首购均命中，六笔续期均不命中。12 月 22 日的周订阅为游客订单，已收到到期通知且 `granted=false`。三笔首购均未生成首扣回执。不能据此认定当天订单属于截图邮箱账号。Singular Testing Console 可见当天正式包会话，未见对应收入。修复仅更正首期匹配，不放宽金额、试用、商品、归属、时间开关与去重条件，不主动补账。
- 修复前，Flutter 复现两处文案和下拉后未恢复皇冠，PostgreSQL 回归复现 244 登录后命中 `legacy_free`、周订阅及试用转付费回执为空。代码审查另发现后台把有毫秒差的首购归为普通扣款，且仅改用区间会漏掉缺少结束时间、起点相同的历史订单。两项先复现失败，再同步更正。复审已核对 243／244／245、游客升级、空清单与迟到验单、服务期终点、续期、试用和回执去重，未发现阻断项。
- 本地验证（Windows，Node 22.23.4、pnpm 11.28.10、Flutter 3.47.9、Dart 3.13.7，以下最终命令均退出 0）：`pnpm --filter @kando/workers-api test` 定向运行 `src/google-play`、`src/entitlements`、`src/portfolio`、扫描路由及 Android 额度、平台身份及账号流程、Android 价格历史和订单报表（`--maxWorkers=2`），36 文件 377 项通过。`flutter test --no-pub --reporter expanded` 覆盖 `subscription_*_test.dart`、Google Play、账号、首页、平台策略、启动、皇冠、Singular 和扫描额度，25 文件 570 项通过。`flutter analyze --no-pub`、Workers `type-check`、根 `pnpm lint`／`pnpm type-check`、`pnpm test:app-compatibility`（当前 API 8 项，1.0.4／1.0.5 各 24 项源码合同）和 `wrangler deploy --env prod --dry-run` 通过。后者复用现有 Admin 静态产物，未发布。
- 生效与未验证范围：生产 API 发布后已有可信 244 会话重新核验即可使用新策略；账号文案和首页下拉需要新 Android 包。现有定时对账可能重新识别历史首扣，但回执仍受付款空间、有效账号和安装绑定约束，不保证历史补发。本轮未部署、未修改生产数据、未发包。未连接 Android 设备，Windows 未构建 iOS；需由内测人员在修复版 Play 安装上验证真实购买、过期、空 Restore、重启和重登，并由运营核对 Singular 实收及去重，自动化不替代实机验收。

<a id="play-244-prod-api"></a>

### 244 订阅与首扣修复生产发布（2026-12-22）

北京时间 15:36:25，`toccards-api-prod` 的部署 `763786c4-dffe-47c1-9d51-244edce219b6` 将 Worker `51396774-6f2a-4517-aee9-a64dbeaa5c20` 切至 100%。来源为 `main@6ba70475` 加本地未提交修复。与回退版本 `271d5556-fced-4d42-beb0-7867baa99580` 的实际脚本相比，仅变更 244 起的计量、Play 首扣回执与后台首购分类。线上脚本 2,421,460 字节，SHA-256 `162644fc443ee82e8b320294ef7e67c44ee91f17f6b14b36e4e9935f6fb5e865`，与冻结产物逐字节一致。

- 候选以 0% 流量部署（`e00f0f71-d261-45d7-b3fc-b7024f40e8fb`）。切流前、带候选版本覆盖头和切流后的 15 项只读检查均通过，含双端配置、订阅商品、鉴权及 CORS；状态码和响应体哈希一致。两个 Admin 入口各 12 个 URL（根、入口文件和 10 个静态资源）的哈希各自不变。仅上传 API 脚本，未替换线上 Admin 静态文件或重发 Pages。
- 48 项绑定描述符（含 26 个 Secret 名称及四项 Google 推送绑定）、运行时、资产配置、Smart Placement 和缓存配置与原版本一致，定时任务回读为 `*/5 * * * *`。未读取 Secret 明文，未执行迁移、手工补账或修改计费与新售开关。已安装的可信 244 会话可在联网重查时获取新策略。线上检查不等于新购买、RTDN 实际投递、Singular 收件或设备验收。

### 正式包许可测试收入

`production:google_play:com.cardai.tcg` 的周、年及 Lifetime 兜底 SKU，许可测试首扣从 2026-12-18 00:00 UTC 开始可生成 `:test` 回执。事件分别为 `weekly_Google_Prod`、`yearly_Google_Prod`、`lifetime_Google_Prod`。内置 SKU 的测试事件独立于商品事件配置。其他已准入的 SKU 用配置的事件名前八字符、商品／基础方案／优惠标识的六位摘要和 `_Google_Prod` 后缀生成不超过 27 字符的测试事件名。两者均独立于 Page／Modal 发布状态和正式 SDK 切换时间。验单、正金额、同安装交付和订单去重沿用 V1。零元试用不生成收入，生产实付和 Apple 继续使用各自的收入通道。需用 Play 内测安装发起许可测试购买，在 Singular Testing Console 逐笔核对事件名、金额和币种。

按 [245 内测反馈](../05-delivery/google-play-internal-245.md#play-245-feedback)，正式包许可测试事件不再追加 `_Test`。`POST /api/v1/entitlements/google/attribution` 对该包 `:test` 作用域内尚未交接的旧回执，仅在返回时将末尾 `_Google_Prod_Test` 转为 `_Google_Prod`。保留原始记录、安装绑定及 `scope/order_id` 去重键，已交接的收入不重发。dev beta 的 `_Google_Test`、正式实付配置和 Apple 事件均不变。

<a id="play-245-prod-api"></a>

### 245 正式包 Singular 事件改名生产发布（2026-12-22）

北京时间 17:05:40，`toccards-api-prod` 部署 `d9247cb4-cb5d-4b6c-96a3-5138091a40a5` 将 Worker `4ae90d27-4488-4173-991f-199ac9fcc2c3` 切至 100%。构建来自 `main@6ba70475` 加本地未提交改动。与切流前版本 `51396774-6f2a-4517-aee9-a64dbeaa5c20` 的实际脚本相比，仅修改上述正式包许可测试事件名及未交接旧回执的返回值。新脚本 2,421,734 字节，SHA-256 `0a8307f6624268b3ff83ca7652f5c0235690faca2c2e946a86876c8471ba6630`，与批准产物一致。

- 发布前复跑 Google Play 订阅 PostgreSQL 测试 27 项、当前 API 兼容合同 8 项、旧版 1.0.4 和 1.0.5 源码合同各 24 项，均通过。上传后发现内容下载接口返回最新上传件，不能用来判断流量。以部署记录确定实际版本与占比，再核对版本 ETag、上传前冻结的旧脚本及新脚本字节。
- 先以 0% 流量部署候选（`2274587e-f230-44b8-9089-c367fd241c32`）。发布前、指定候选版本及切流后分别通过 15 项只读检查，双端配置、订阅、鉴权及 CORS 的状态码和响应体哈希一致。两个 Admin 入口各 12 个 URL 的哈希各自不变，未发布 Pages 或替换静态资源。带新查询参数的健康检查返回 `ok`。
- 48 项绑定描述符（含 26 个 Secret 名称和四项 Google 推送绑定）、运行时、资产、Smart Placement、缓存配置均匹配，定时任务仍为 `*/5 * * * *`。没有执行迁移、主动补报或修改收入开关。已交接事件不会改名或重发；新首扣实际收件和 RTDN 真实投递须另验。

### Android 游客订单安装时间核对（2026-12-07）

kd201 的 `dev@42a66197` 直接用订单 `owner_id` 匹配安装 `uid`。在同一只读事务内对照 dev beta 的 14 笔游客测试订单，旧查询全部返回空，去掉 `guest:` 前缀只能匹配 12 笔，另外 2 笔的安装已关联其他 UID。按原游客的安装标识读取后，14 笔均取到首次时间，逐单核对只有安装时间这一列变化。

Windows 本地使用 Node 22.23.4 和 pnpm 11.28.10。修复前 `billing-order-report.postgres.test.ts` 有 3 项失败，修复后 6 项全部通过。Workers 账务、订阅和账号相关回归共 137 项通过，Admin 全量 104 项通过，两者的 `type-check` 均通过。代码复核确认游客查询按 Android 平台和安装主键匹配，注册账号继续取同 UID 最早的 Android 安装时间。

13:45（北京时间），kd201 已部署 `dev@20298965`。API 和数据库健康，迁移记录仍为 24 项。登录 dev 后台，在「数据统计 → 订单统计」筛选 Android 测试订单，14 笔均显示安装时间（UTC+0）。截图中前两笔为 `2026-12-04 06:07:07`，后两笔为 `2026-12-04 01:27:08`，与数据库记录逐笔一致。

## Android 后台展示配置

「订阅配置 → Google Play」沿用 iOS 后台的配置列表、编辑工具栏与 SKU 卡片样式。按订阅页和订阅大弹窗分别进入编辑，选择已审批的商品、基础方案和优惠，设置展示顺序与默认项，预览后保存草稿。启用草稿和停用在列表单独操作，写操作提交原因和预期版本。商品目录仍可从 Play 手动刷新，对应的收入事件名由超级管理员审批。

### Google Play 免费试用关联（2026-12-02）

在订阅页或订阅大弹窗的编辑器中，开启试用切换，选择一个基础方案，再从「关联免费试用优惠」选择 Offer ID。候选来自同一订阅和基础方案，要求优惠已启用、在有效期内，且至少一个向新订阅者开放的地区有免费的首个价格阶段。纯折扣和本配置中已占用的优惠不会出现在候选中。目标以完整的 `订阅 ID/基础方案 ID/优惠 ID` 保存，切换周、年方案时须重新选择，即使两个方案用同一个 Offer ID 也不能沿用。基础方案及其关联优惠均需准入才能启用配置。

此前编辑器、服务端和 Flutter 都按 Apple 的订阅组、周期及等级判断试用，导致 Play 折扣优惠也能作为关联起点。现在保存和启用均按 Play 实时目录校验。12 月 2 日版本仅在当前账号的商店报价包含所关联的免费阶段时显示试用开关。12 月 10 日的客户端先改为按生效配置展示开关，后续回归将切换方案与结算分开。两个入口即使缺报价也可打开和关闭开关，试用结算需复核同一基础方案的免费阶段，并使用 Google 返回的对应优惠令牌。iOS 按 StoreKit 商品所在组、周期、等级和免费试用信息匹配。

12 月 2 日通过 kd201 只读复查 `cardai.dev`，周基础方案 `cardai-dev-weekly-auto-v2` 的 `trial-3days` 已从草稿变为 `ACTIVE`，首阶段免费 3 天，覆盖香港在内的 174 个地区。年基础方案 `cardai-dev-yearly-auto-v2` 的优惠列表为空。用 `2ea65df0` 的 Admin 候选筛选和 API 校验读取这份真实目录，Page 和 Modal 均能选中周方案试用，均拒绝把该优惠关联到年方案。

本地回归先复现了合法优惠缺少 Apple 等级时被拒，以及 App 允许从折扣优惠再关联试用。修复后，实际 Admin dev 构建配合本地目录样例在浏览器验证了周方案的空状态、刷新后选择 `trial-3days`，以及切换到年方案时清除同名关联。代码复核覆盖 Page/Modal 的保存、启用、商品准入和支付前报价复查。内存 PostgreSQL 集成测试覆盖优惠在启用前失效，Flutter 测试覆盖当前账号失去优惠后的结账拦截和 iOS 试用回归。

使用 Node 22.23.4 和 Flutter 3.47.9，本地 Admin `node --test test/*.test.mjs` 通过 104 项，Workers 的 `src/subscription-config`、`src/google-play`、`src/entitlements` 通过 223 项，Flutter 的 Google Play、订阅展示、启动、平台策略及恢复相关 7 个测试文件通过 147 项。两项 `tsc --noEmit`、依赖方向检查、Admin dev 构建和 `flutter analyze --no-pub` 均通过。kd201 的 Page 和 Modal 均无生效配置，商品准入、计费批次、可信构建会话和测试账号空间记录均为 0。真机免费试用交易待 dev 配置 Play Integrity、开放测试购买并登记测试账号后验收。

### 2026-12-02 dev 购买联调与扫描额度验收

从 `33754c34` 构建了 `com.kando.kandoApp.beta` 的 `1.0.8+228`，使用 kd201 API、Play 云项目号 `1030914046373` 和独立 beta 上传证书。AAB 的 Billing Library 9.1.0、结算权限、签名、包名和 20 个 64 位库的 16 KB 对齐检查通过，SHA-256 为 `37a54c999a1be03f0f7ac442059efa5ac752ff81d4ba78684dab4a5d289591f8`。`card dev` 内部测试的第 2 个 release 已保存 228 草稿，已发布版本仍为 222。Google Publisher 对 228 生成的 APK 返回 dev 分发证书 SHA-256 `49BE4273A3BCBBB1FA6CB3E5C2B358ACB9A32D2E85CF86115025E97E34423F68`。Play Console 的项目关联页要求同意服务条款，当前测试名单均未选中。真机结算需要完成项目关联、接入独立的 dev Integrity 服务账号、设置测试计费批次并登记许可测试账号。

在 kd201 用独立 Android dev 游客和仓库的卡图走预留与识别，10 次成功后余量由 10 降至 0，第 10 次按相同请求 ID 重发仍消费 10 次，第 11 次预留返回 HTTP 403 `SCAN_QUOTA_EXHAUSTED`。PostgreSQL 回查有 10 次已消费和 10 条识别成功记录。该游客访问 Performance 返回 HTTP 403 `PREMIUM_REQUIRED`。MediaCraft API 36 的隔离用户用 227 测试包调用后置相机，成功识别后界面由 10 降至 9，失败的相册导入保留 9，后续拍照可继续扣至 7。模拟器在连续拍摄过程中退出，模拟器上的耗尽弹窗仍待复验。小米 14 Pro 此前已实际验证相册成功识别由 10 降至 9。Flutter 扫描页和 Google Play 相关 193 项回归通过。真实购买、恢复与购买后的无限扫描仍待测试账号联调。

### 订阅按钮与 Android 三键导航（2026-12-03）

Page 和 Modal 都可以切换 Google Play 已报价的方案。服务端通过 `sales_available` 决定本次会话能否购买。已选中真实报价但当前安装尚未通过验证时，按钮显示 `Google Play verification required`。已验证安装在新售不可用时显示 `New subscriptions unavailable`。允许新售后按钮显示所选方案的购买文案，点击会重新检查资格、方案和报价。Restore 仍可使用。

小米 14 Pro 的 dev `1.0.8+229` 可显示每周 HK$39.90、每年 HK$548.00，但两个入口都只显示灰色 `SUBSCRIBE`。kd201 只读查询确认该环境的测试包新售批次、`229` 可信构建会话和测试空间均为 0。页脚原来只留了 16 个逻辑像素，Terms 与 Privacy 在真机上落在 y=3085–3141，进入了从 y=3035 开始的导航栏。Android 页脚现在将系统报告的底部安全区加入原有间距，方案列表在剩余空间内滚动。iOS 使用原有的页脚位置。

小米 14 Pro 通过 ADB 覆盖安装 dev `1.0.8+230` 后，周、年方案仍有上述报价，两个入口都显示 `Google Play verification required`。kd201 只读核对的 `230` 可信构建会话、dev 测试包的计费批次和测试账号空间均为 0。API 缺少 Play Integrity 的包名、Play 应用签名证书摘要及服务账号邮箱、私钥。代码复核确认，侧载 dev 会话可以测试免费扫描额度，购买则要求可信构建达到批次最低版本，且启用计费和新售。登记测试账号空间用于测试交易验单与权益发放。内部测试安装后，应核对 `verified_build` 与手机安装版本一致、`sales_available=true`，再发起测试订单。

在同一台小米的三键导航模式下，`+230` 全屏页和 Performance 弹窗的协议链接均位于 y=2920–2976，链接底边距导航栏上沿 59 个物理像素。分别点击全屏页的 Terms of Use 和弹窗的 Privacy Policy，均成功打开浏览器。修复前覆盖两个入口的 4 个回归用例失败，修复后 138 项 Flutter 订阅相关测试以及 `flutter analyze --no-pub` 通过。真实测试购买、购买后权益及 iOS 真机仍待验收。

### kd201 与 Google Play 内部测试 230（2026-12-03）

kd201 强制重发 `dev@a395b838`，release 为 `branch-dev-a395b8381317-20261203102439`。发布清单、`current` 与 watcher 记录一致。API 和数据库健康，内网 health 与 Admin 均返回 200。预检没有待执行迁移，发布后 ledger 为 24 项，最新 `0023`。发布前备份通过 `pg_restore --list` 检查。

同一提交生成 `com.kando.kandoApp.beta` 的 `1.0.8+230`，AAB 的 SHA-256 为 `4bd17b72a023397038a97fa6ba226b9f5ee49c7d084bb1ab94470a6dcb13822a`。独立 beta 上传签名、kd201 API、Billing 9.1.0 及 20 个 64 位库的 16 KB 对齐均已核对。Flutter 静态分析和 75 项订阅相关测试通过。

北京时间 11:31，Play Console 的 `card dev` 内部测试第 2 个发布版本显示 `230 (1.0.8)`「已面向内部测试人员发布」。轨道现有的 6 人名单 `Card AI Internal 20261110` 未勾选，测试账号需要先获分配才能下载。通过 Google Play 安装和真实订阅交易待实机验证。[测试人员加入页](https://play.google.com/apps/internaltest/4701638122655801385)

北京时间 14:24，kd201 已加载 `com.kando.kandoApp.beta` 的 Play Integrity 配置。通过 Google Publisher 回读 `230` 分发签名，与 `228` 记录的 SHA-256 一致。云项目 `tcg-card-2072d`（`1030914046373`）已启用 Play Integrity API。独立 dev 验证服务账号使用在 kd201 生成的私钥，Google Cloud 上的公钥有效至 2027-12-03。仅重建当前 release 的 API 容器，镜像与其余环境变量一致。API 健康检查通过，DB、Web 与 migrate 容器 ID 保持一致。

新 API 容器使用 dev 验证账号申请 Play Integrity OAuth 令牌返回 200。Play Console 仍显示 `card dev` 尚未关联云项目，用无效样本调用解码接口返回 `403 PERMISSION_DENIED`。控制台提示关联项目即同意服务条款。项目已选至确认页，待确认关联后由已通过 Play 安装 `230` 的设备复验。此时受信 `230` 会话数与已开启新售的批次数均为 0。

### 相册的最后一个队列位置（2026-12-02）

MediaCraft API 36 上的 `1.0.8+227` 在同一队列连续成功识别 9 张后还有 1 次免费额度。再次点相册，系统选图器没有打开，队列直接增加一条 `Failed`。相册根据队列剩余位置传入选图上限，`image_picker` 的多选接口拒绝 `limit=1`。Android 与 iOS 共用的适配器现在在只剩一个位置时调用单选相册，取消选图不生成扫描记录，两个以上的位置继续使用多选。

回归用例在修复前抛出 `Invalid argument (limit): cannot be lower than 2: 1`，修复后通过。Flutter 3.47.9 扫描、额度和 Google Play 专项 220 项以及 `flutter analyze --no-pub` 通过。dev 调试包 `1.0.8+229` 已在小米 14 Pro 上覆盖安装。隔离模拟器覆盖安装后，同一游客保留 1 次额度，成功识别后显示 0 次。点击拍照和相册均打开含恢复入口的订阅页，关闭后仍为 0 次。iOS 真机尚待复验。

在 `+229` 上用新的隔离游客连续从相册识别 9 张。第 10 个队列位置打开系统单选，取消后队列仍为 `9/9`、余量 1 次，重新选择成功后为 `10/10`、余量 0 次。原 MediaCraft API 36 和小米 14 Pro 均已覆盖安装 dev `+229`。从 `a4be3169` 构建的独立 beta 签名 AAB 已通过 Billing 9.1.0、签名与 16 KB 对齐校验。Play Console 内部测试第 2 个发布版本已保存为 `229 (1.0.8)` 草稿，已发布版本仍为 `222`。真实测试交易和恢复待项目关联、dev 销售批次与许可测试账号就绪后验收。

kd201 已部署 `dev@67edaff0` 的 Google Play 试用关联修复。发布清单、当前版本和 watcher 记录一致，API 与数据库健康，迁移进程退出码 0。后台 11 个 HTTP 静态文件以及 API 容器的服务端文件与对应发布产物逐字节一致。订阅页与弹窗的生效配置、测试新售批次和可信会话记录各为 0。

### 2026-11-30 本地验证

浏览器使用本地模拟数据打开合并订单统计，验证了 Android 筛选、账务明细、苹果通知抽屉、谷歌原始交易查询和脱敏详情。Android 配置验证了离开未保存编辑的提示、保存草稿，以及订阅页单独启用和停用。Admin 101 项和服务端 6 个文件的 78 项专项测试通过，覆盖跨端分页、国家代码、扣款与退款、XLSX、通知筛选与隔离、旧订单和订阅配置。`pnpm lint`、`pnpm type-check`、Linux 和生产模式的 Admin 本地构建均通过。命令使用 Node 22.20.0 和 pnpm 11.28.10，pnpm 提示当前 Node 低于仓库声明的版本。

### 2026-11-30 Linux dev 发布与 Android 真机烟测

订阅后台功能提交 `c4976db6` 经 `e4fa5ee6` 合入 `dev`。kd201 watcher 发布 `branch-dev-e4fa5ee67d1b-20261130100602`，运行清单与 watcher 状态均指向 `e4fa5ee6`。API 与 PostgreSQL 健康，Admin 的 11 个静态文件与发布包一致，预检无待执行迁移。合并后 Admin 101 项、API 专项 225 项、类型检查及依赖方向检查通过。

从同一 `dev` 提交构建 Android Debug 包，经无线 ADB 将真机上的 `com.kando.kandoApp.beta` 从 `1.0.8+221` 覆盖升级到 `1.0.8+223`。已核对包名、版本、签名和 16 KB 对齐。App 启动后，kd201 的配置和收藏请求均返回 HTTP 200。本次改动在已部署后台的登录态操作、真实商店交易和实时通知仍待验，prod 配套发布待执行。

### Google Play 内部测试 231 重打包（2026-12-03）

从 `dev@a395b83813173bfa9cb4b1ecd9a355d4034df3ba` 重新构建 `com.kando.kandoApp.beta` 的 `1.0.8+231`。AAB 使用独立 beta 上传证书，SHA-256 为 `42d45ee8e36469bdce4ba2083412cf39c860afb59dcb4dde31389f29afaed820`，归档路径为 `D:/Downloads/CardAI-Packages/com.kando.kandoApp.beta/Android/CardAI-Beta-1.0.8-231/CardAI-Beta-1.0.8-231.aab`。包内 Manifest 回读包名为 `com.kando.kandoApp.beta`，使用测试网络配置和 kd201 API，Billing Library 为 `9.1.0`，20 个 64 位库通过 16 KB 对齐检查。Flutter `analyze` 和 70 项 Play Integrity、Google Play 订阅及订阅展示专项测试通过。

北京时间 15:07，Play Console 的 `card dev` 内部测试轨道已发布 `231 (1.0.8)`，状态为「有效」「已面向内部测试人员发布」。本次操作只涉及测试包和 `card dev` 内部测试轨道，正式包 `com.cardai.tcg`、正式 Play 轨道、正式签名、生产 API 和生产部署未变。

小米 14 Pro 的 Google Play 下载曾因下载服务连接超时停在 0 字节。`231` 发布后需要重新连接无线 ADB，再核对商店显示的版本和 `com.android.vending` 安装来源。手机端安装、冷启动、Play Integrity 真实回执和真实订阅交易目前未宣称通过。
## 客户端兼容与本地验证

设备平台决定登录方式、账号空间及商店。登录完成后，Android 按本次安装的服务器策略展示免费能力和购买入口。首次启动可以先建立游客会话。切换账号时立即撤下上一个账号的权益，购买前重新检查方案、资格和全部价格阶段。Android 删号弹窗提示在 Google Play 取消续订。iOS 继续使用 StoreKit 购买、恢复和到期刷新。

新版 Android 冷启动及订阅入口按实际 iOS 流程进入 Page 或 Modal。两个位置独立启停，停用、目录为空、商店离线时可以查看兜底页和关闭、恢复或重试。Play 新售开关、受信构建及报价复核决定能否付款。已核实的游客购买可随注册承接。运营配置步骤、旧草稿转换及 Lifetime 范围见[订阅实际调用链](../01-flows/subscription-parity.md)。

2026-11-26 使用仓库工具链完成本地验证。

| 验证 | 结果 |
| --- | --- |
| Flutter 3.47.9 / Dart 3.13.7 | 两个包静态分析通过。App 1,486 项、subscription-core 15 项测试通过。覆盖变价、优惠失效、待付款、恢复、换账号和收入回执重试。 |
| 旧版 iOS 源码合同 | 固定 `1.0.4+161` 和 `1.0.5+163` 各通过 24 项。 |
| 服务端、后台、官网 | Workers 118 个文件、974 项，Admin 97 项，官网 234 项。PostgreSQL 用例覆盖签名与重放、替换链、历史退款、并发写回、试用转付费与测试交易隔离。根依赖方向和 TypeScript 类型检查通过。 |
| 本地构建 | Android debug APK 的包名为 `com.kando.kandoApp.beta`，`aapt` 回读到 `com.android.vending.BILLING` 及 Billing Library `9.1.0`。Cloudflare prod 与 Linux dev 的发布包完成 dry-run。 |

### Android 订阅入口回归（2026-11-26）

修复前，个人中心只根据新售总开关展示订阅页入口，扫描达到上限时直接打开弹窗。用 Flutter 实际路由和页面测试四种启停组合，修复前三种失败，仅两者同时启用通过。修复后四种组合全部通过，两个位置停用时仍可由个人中心提交已购凭据并取得测试权益。测试同时覆盖运营临时停用、下拉刷新、直接链接、网络异常后重试和换账号。代码复核确认付款前仍重新核对商店报价与本位置商品，iOS 入口继续进入原 StoreKit 页面。

本轮 `flutter analyze` 通过，Flutter App 全量 1,493 项、共享订阅包 15 项通过。旧版兼容回归的当前 API 8 项通过，固定 iOS `1.0.4+161` 与 `1.0.5+163` 各通过 24 项。Flutter 页面测试使用模拟的 Play 目录和购买记录。

商店联调仍需具备商品管理权限的账号、已配置的测试商品及真机。验收范围包括一笔 Play 购买、服务端确认、RTDN、后台导出和归因平台回读，以及 iOS 实机购买与恢复。存量截止时间、首个计费构建号、价格、市场及真实交易开放时间由产品和运营确定。

### 内部测试 231 的首页、订阅配置与下载体积（2026-12-03）

- 首页皇冠可见时，360 dp 默认字号的旧布局把货币按钮推到了第二行，两个控件的中心相差 50 dp。Flutter 修复在这个宽度收紧货币按钮内边距，保留完整标签、皇冠、币种符号和下拉入口。新增回归覆盖 320、360、393 dp 和放大字号，首页及 Play 相关 120 项测试和静态分析通过。该修复仍在本地开发分支，小米实机复验待进行。
- 北京时间 16:00 只读核对 kd201。`development:google_play:com.kando.kandoApp.beta` 的「订阅大弹窗」已启用 `Test订阅大弹窗`，版本 1。「订阅页」的生效版本为 0，首页皇冠打开全屏页时显示周、年基础方案。要更改全屏页，在 dev 后台选择 Google Play，新增「订阅页」配置，保存后在列表启用，再重新打开皇冠。当时 231 有 2 个已验证会话，该包的新售批次和测试账号空间均为 0。
- 用归档的 `1.0.8+231` AAB 和 `bundletool 1.18.3` 按 ARM64、中文、640 dpi、API 35 的示例配置生成 4 个 APK，文件合计 68,998,323 字节。`get-size total` 估算压缩下载为 40,596,451 字节，与测试人员看到的 69 MB 和 40.43 MB 相符。该估算使用本地设备规格样本。

### 测试购买与存量免费账号（2026-12-07）

- `kd201` 的 `dev@20298965` 仍使用旧测试名单。只读核对时计费与新售已开启，最低可信构建为 231。存量快照有 35 个游客、1 个注册账号。10 笔购买记录均为 `test / EXPIRED`，已有的 16 条订单均归属于游客。
- 本地先用旧购买策略复现，存量游客和注册账号在可信构建上的 `can_purchase=false`、`account_ref=null`，Profile 没有恢复入口。调整后，存量用户保留原扫描额度与首页行为，可以从 Profile 的 PRO 查看真实报价，使用 Restore 恢复本人尚有效的订阅。游客升级注册后由同一购买归属记录承接权益。
- 用 Node 22.23.4 运行 Workers 的 Google Play、权益、扫描、订单汇总与订阅配置专项通过 291 项。Flutter 3.47.9 的 Play 控制器、免费策略、皇冠入口、恢复 UI 和登录/Profile 回归通过 259 项。Workers 类型检查、依赖方向检查及 Flutter 静态分析通过。验单和商店报价使用测试响应。
- 审查了按环境、包名和构建校验新售、按账号绑定的验单、`test/live` 分账，以及旧 API 的迁移顺序。真机需从 Play 安装对应内测版，用游客和注册账号依次完成独立购买并在 Admin 回读订单。kd201 的 Pub/Sub Topic、推送订阅、受众和服务账号邮箱均待配置，实时续订与撤销通知待实测。

### kd201 内测包开启新购（2026-12-03）

- 北京时间 17:08:16.800709，以 kd201 数据库事务时间为截止，为 `development:google_play:com.kando.kandoApp.beta` 建立批次。提交后独立回读确认 `minimum_build=231`、`metering_enabled=true`、`sales_enabled=true`。截止前的 35 个活跃 Android 游客和 1 个活跃 Android 注册账号均保留免费资格，按账号逐一比对完全匹配。
- 当时已有的 2 个 231 版可信会话都属于存量免费账号，已登记测试账号数为 0。新购可用独立新账号在 Play 安装的 231 或更高版本上验证。从存量游客升级注册会继承免费资格。Google Play 服务端专项 18 项通过，测试订单及真机会员到账待新测试账号登记后验收。

### Google Play 内部测试 232（2026-12-03）

北京时间 17:50，Google Play 将 `card dev`（`com.kando.kandoApp.beta`）的 `1.0.8+232` 发布到内部测试轨道。刷新后显示「有效」「已面向内部测试人员发布」。`Card AI Internal 20261110` 名单已选中，共 6 人。[测试人员加入页](https://play.google.com/apps/internaltest/4701638122655801385)

构建来自干净的 `dev@f06d95db7e91fed201cf4392c18d0d70300dd782`，包含 Android 首页窄屏布局修复。AAB 的 SHA-256 为 `17395189305ad137d4dac69188e99373fd07acb69e369345854c6de52e24b31a`。包名、beta 上传证书、kd201 API、Play 云项目号、Billing Library `9.1.0` 和 20 个 64 位库的 16 KB 对齐均已校验。制品、R8 mapping 和校验记录归档在 `D:/Downloads/CardAI-Packages/com.kando.kandoApp.beta/Android/CardAI-Beta-1.0.8-232/`。

Flutter 静态分析及 164 项首页、订阅、Play Integrity 回归测试通过。首次构建遇到 C 盘依赖和 D 盘工作区的 Kotlin 增量缓存错误，本次构建关闭增量编译后成功。kd201 回读确认最低构建号为 231，计费和新购均已开启。232 的小米真机更新、首页显示和测试购买待实机复验。
