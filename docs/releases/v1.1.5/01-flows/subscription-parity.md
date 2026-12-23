# iOS 订阅业务与 Android 对齐

2026-11-30 按当前 Flutter、Admin 和 API 源码核对。范围从首次引导、冷启动、权益入口一直到支付、恢复、订单和通知。以下 iOS 流程是实现基线，文末单列真机与商店需要验证的事项。

## 用户从哪里看到订阅

| 时机 | iOS 的行为 | 代码证据 |
|---|---|---|
| 首次引导结束、再次冷启动 | 等待权益刷新。明确免费时进入全屏订阅，Premium 进入首页。认证失败、权益未知或刷新超过 25 秒时进入首页。关闭启动付费页进入首页。 | `OnboardingGate`、`StartupSubscriptionGate`、`SubscriptionController.refreshEntitlement` |
| Profile、各主页面的 PRO 入口 | 用户主动打开全屏 Page。保存来源，关闭回到原页。购买成功显示成功页。 | `premium_top_entry.dart`、`profile_page.dart`、`KandoSubscriptionPage` |
| 扫描额度、建夹、Performance、扩展价格历史 | 达到限制时打开 Modal，恢复或购买的结果回到发起页重新判断权益。Page 与 Modal 各有自己的启用配置。 | `subscription_navigation.dart`、`router.dart`、`SubscriptionPaywallResult` |

iOS 在 Profile 登录成功后会再次刷新权益。只有同一账号仍停留在原路由、权益明确为免费时，才打开来源为 `profile/login` 的全屏页。扫描页上的 PRO 卡也开全屏，达到扫描额度则开弹窗。依据为 [Profile 登录回调](../../../../apps/flutter-app/lib/features/profile/profile_page.dart)、[扫描页面](../../../../apps/flutter-app/lib/features/scan/scan_page.dart) 和 [启动判断](../../../../apps/flutter-app/lib/features/subscription/startup_subscription_gate.dart)。

## 后台谁配置什么

运营在配置列表新增或编辑，选择 Page 或 Modal，设置商品顺序、默认项、文案、按钮、试用关联、价格展示和关闭延迟。保存后在列表启用。同一位置只有一份生效配置。超级管理员可以在编辑器内将商店商品准入，并绑定 Singular 收入事件。准入决定哪些商品能参与计费，启用决定 App 在这个位置显示哪份运营配置。并发编辑按 revision 检测，重复提交按 request_id 回查原操作结果。商品与配置按业务环境和商店应用隔离。

依据为 `SubscriptionConfigPage`、`createSubscriptionConfigAdminRoutes`、`readActiveConfig`、`writeMutation`。

## App 展示、扣款与恢复

1. Page/Modal 分别加载配置。iOS 在配置关闭、返回空或读取失败时采用本地方案。在商店暂时无价格时可以显示离线卡片，真正发起支付前重新核对商店报价。长期注册的商品可供恢复，即使当前页面没有展示它们。当前 iOS 兜底包含周订阅、年试用和 Lifetime，具体 SKU 取相应环境的注册表。
2. 运营配置最多展示三张卡片、一个默认项。试用切换只作用于符合条件的关联商品。价格、周期及免费试用来自商店。命中试用后再显示试用条款。全屏和弹窗共享权益列表、方案卡、购买按钮、Restore、隐私与条款链接，弹窗另有关闭手势。
3. 用户确认后发起商店交易。iOS 尝试申请 purchase challenge，支付前复验所选商品，处理 StoreKit 的 pending、取消、失败及签名交易。服务端将经核实的 Apple 购买链与会话权益关联。成功、恢复、外部权益变化都有独立反馈。个人中心可恢复，商店订阅管理由实际商店处理。
4. Apple 通知更新交易和权益。后台以环境、准入商品、通知来源查询订单。Google 通过 Publisher 验证购买 token，按 package、基础方案和优惠匹配，RTDN 触发回查。测试与正式交易、Apple 与 Google 账号空间分别归属。合并报表按筛选条件汇总扣款及实际成功退款。收入归因以已核实的交易事实为准。

依据为 `SubscriptionDisplayController`、`legacySubscriptionFallback`、`SubscriptionPage`、`purchaseDisplayProduct`、`restore-routes.ts`、`apple-notification-routes.ts`、`google-play/purchases.ts` 和 `billingOrders`。

### 游客、断网和恢复的实际行为

- iOS 的 `purchaseDisplayProduct` 没有注册用户判断。游客会话也能申请 challenge。业务 API 申请失败时仍可进入 StoreKit。Flutter 接收已验证的 StoreKit 2 交易后更新本地 Premium。属于主动购买、含 appAccountToken 且已有会话的凭据进入同步队列。权益入库和屏幕上的成功反馈可能发生在不同时间。[购买与验单](../../../../apps/flutter-app/lib/features/subscription/subscription_controller.dart)
- 启动先读当前会话的已验证权益缓存，再读取 StoreKit 当前权益并应用服务端生命周期修正。验证结果为空时记为免费，有有效凭据时取最合适的 Premium 权益。异常时取仍有效的缓存，没有缓存时是 unknown。用户换账号会使旧刷新结果失效。[权益判断与缓存](../../../../apps/flutter-app/lib/features/subscription/subscription_controller.dart)
- Restore 用当前端的长期商品注册表回查 StoreKit。找到有效凭据时立即反馈并缓存，具备会话和凭据时异步提交 Apple Restore 证明。未找到与查询失败有不同反馈。支付成功时启动页前往成功页，普通全屏来源可保留原页面，弹窗向发起方返回解锁结果。恢复成功走恢复反馈和返回路径。[结果处理](../../../../apps/flutter-app/lib/features/subscription/subscription_page.dart) · [服务端恢复](../../../../apps/workers-api/src/entitlements/restore-routes.ts)
- iOS 试用读取实际商品的免费试用条款。`canUseTrial` 直接取 `hasFreeTrial`，代码当前关闭了账户级 eligibility 查询。后台说明与此处有差异，复验应以实际分支为准。[商店商品判断](../../../../apps/flutter-app/lib/features/subscription/subscription_store_product.dart)

## Android 原实现与本次要求的差异

- Android 的根路由直接进入首页，只有 iOS 经过启动权益判断。Android 的入口还要求新售开启且对应配置已发布，导致后台停用时连订阅页都看不到。
- Android 使用单独的简版表单和 Flutter 付费页。Google 商品由商品 ID、基础方案 ID、可选优惠 ID 三项共同确定。一个商品 ID 可以有多个报价，直接用 Apple 商品 ID 或价格替换会导致错误下单。
- 已发布的 Android 免费首版及登记的存量免费资格由服务端管理。展示兜底页和发放付费权益是两个动作。有可用 Google 报价时显示当地价格和完整阶段，待支付、取消、报价失效或验单失败时应保留正确的权益。

## Android 对齐后的行为

2026-12-22 起的源码规则：在开启计量的可信 244 及以上构建，所有游客、邮箱账号和从游客升级的账号统一走订阅流程。历史免费快照不再隐藏皇冠、跳过付费页或放行受限功能。确认未订阅后，首页显示皇冠，Performance 和扩展价格历史受限，建夹、扫描按非会员额度执行。首页下拉同时刷新资产和 Play 当前购买。下文涉及存量豁免的历史验证仅适用于旧策略。[244 反馈与验证](../03-data-api/google-play.md#play-244-feedback)

- 运营从「订阅配置 → Google Play」新增 Page 或 Modal。在 SKU 卡片选择商店商品，超级管理员可就地审批并绑定收入事件。保存草稿后回列表启用。Apple 与 Google 的配置、准入和权益按环境和应用分别保存。
- 首次引导和冷启动共用权益判断。确认未订阅的用户看到共享订阅页面，Premium、认证失败和权益未知的用户进入首页。Page 和 Modal 独立读取已启用配置。该入口没有生效配置时，按顺序展示周订阅、年订阅（默认）和 Lifetime 一次性购买。有生效配置时只展示运营选择的方案。设备报价决定当地价格和续费周期。缺报价的卡片保留原位置并显示「Price unavailable」，保留重试、恢复和关闭入口。结算需要真实报价与服务端销售资格。Lifetime 使用[对应环境的购买选项](../03-data-api/google-play.md#android-lifetime-fallback)，购买前复核商品准入和可售状态。
- Android 的三卡兜底按扣除标题、安全区和固定购买栏后的可用高度安排间距。先缩短权益与方案之间的留白和卡间距，仍不足时收紧权益行，保留商品卡尺寸。小屏或大字号放不下时仍可滚动。iOS 继续使用[原兜底布局](../../v1.1.3/01-flows/subscription-display.md)，运营配置不采用 Android 兜底间距。
- Android 已验证构建的非会员上次被拒绝新售时，重新进入 Page 或 Modal 会重查销售资格。回前台有正在进行的权益刷新时，先等刷新完成再读展示配置和报价。仅有商店报价不代表允许新售；服务端仍拒绝时，购买按钮保持禁用。见 [242 安装反馈](../05-delivery/google-play-internal-242.md#install-feedback-242)。
- Android 在设备上保存最近核验的权益。离线展示 Premium 须匹配当前 Play 购买清单，未订阅记录还须匹配当前 App 账号。弱网或服务暂不可用时，上次已确认未订阅的账号仍能看到三张本地兜底卡片。有效会员进入首页，离线已到期的订阅回到未知，联网核实已过期后按未订阅处理。安装后从未联网、没有可识别会话或核验记录时，沿用 iOS 的未知分流，首页首次版本检查失败会显示重试。离线展示不包含销售资格、可信构建或无限额度。
- Android 在同一次 App 运行中按账号分别记住 Page 和 Modal 最近确认的配置。短暂断网或目录错误时保留对应入口的卡片，缺少报价时禁用购买。首次打开该入口且取不到配置，或后台明确停用该入口时，展示三张本地兜底卡片。恢复联网后原页刷新运营配置和 Play 报价。如果服务端此时确认用户已有会员，启动订阅页返回首页。恢复和购买仍使用原商店验单流程。
- 运营启用关联试用后，Android 订阅页和弹窗均可切换试用。开启只替换一个位置，优先选当前有有效试用报价的关联方案，其次选第一个有有效报价的关联方案。都缺报价时预览当前或第一个关联方案，并重新查询配置和 Play 报价。查询中显示 `Checking Google Play...`，仍无匹配报价时禁用试用购买。关闭后恢复普通方案，迟到的报价不会重新打开开关。返回前台或重试保留选择，后台撤换关联时清除旧选择。
- 试用报价须匹配商品、基础方案和已配置的优惠，包含免费阶段、续费价格和有效购买令牌。Play 单独返回完整试用报价时也可选用，关闭试用后不能用它代替普通报价。结算前仍复核当前报价和销售资格。
- Android 本地兜底 Page 和 Modal 的 Weekly、Yearly、Lifetime 在可购买时统一显示 `SUBSCRIBE`。价格和适用的续费周期显示在方案卡内，购买按钮下方直接保留 `Terms of Use` 和 `Privacy Policy`，不再重复计费说明。Lifetime 仍走非消耗型一次性购买。报价或资格不可用时沿用原禁用状态和提示。
- 已启用运营配置时，按钮上方说明随当前普通方案或试用方案的配置切换。自动模式展示商店计费摘要。自定义有内容时在上方展示文案、下方展示 Play 计费摘要。自定义为空或仅有空白时，按钮上下均不显示计费说明。保留条款和隐私链接，不再追加存量免费提示。Android 账号详情移除跨平台数据提示，iOS 保持原样。
- 回前台复核同一会话时保留有效会员展示。购买回调与回前台刷新重叠时，以同一会话最新的核验结果为准。确认 Premium 后，全屏订阅进入成功页，弹窗关闭并向发起页返回已解锁。最新购买清单为空时收回会话权益，验单失败仍提示同步问题。切换 App 登录会话须独立核验。
- 在通过 Play 验证的计费构建上开放新售后，已有 Android 游客和注册账号都可以购买。启动、登录、退出、回到前台和 Profile 的 Restore 都读取此应用的 Play Billing 当前购买清单。只要 Google 验单有效，游客和登录已有邮箱的会话都能使用 Premium。清单变空时收回该会话的 Premium，切回订阅账号后重新核验即可恢复。查询失败时权益为未知。一次性 Lifetime 使用 Play 向旧 Billing 客户端公开的单件永久购买选项。已核实的退款撤销权益。
- 迁移 `0022` 支持注册账号和游客的购买归属，`0023` 将既有 Play 草稿与当前发布文案导入编辑器，`0024` 移除测试账号名单。`0025` 将会话使用权与付款空间分开，正式购买和测试购买均按 Play 状态与有效期核验。大于三张卡的历史配置保留全部内容，运营调整到三张以内后可启用新版配置。
- 订单筛选改用 PostgreSQL `JSONB_AGG`。Linux 驱动关闭自动类型发现时，旧 `ARRAY_AGG(text)` 返回字符串，并在国家筛选调用 `.map` 时使订单页报错。测试驱动按相同方式返回文本数组，覆盖列表、筛选、跨端汇总和导出。

## dev 验证（2026-11-30）

在 kd201 的 `85877af8` 上，登录 Admin 打开「订单统计」，列表和筛选接口均返回 200。「订阅配置 → Google Play → 新增」可读取订阅和一次性商品目录。已审批商品、已启用的展示配置和已开启新售的记录均为 0。

Android 测试包 `com.kando.kandoApp.beta` 的 `1.0.8+224` 连接该环境，在独立的 Android 36 模拟器上以游客完成引导，进入全屏订阅。再次冷启动也进入同一页。无报价时实测能选择周、年和 Lifetime 预览卡，点击重试保留页面，点击关闭返回首页。点击 Restore 得到“未找到有效购买”的反馈。

停用配置而仍有准入商品时，兜底页按 Google Play 在当前设备返回的可买报价选择前三张卡。专项回归覆盖前三项均无报价、后续四项有报价的目录，验证能展示三项且点击后传递选中方案的报价令牌。后台另覆盖了代理直接返回纯文本 500 的情况，筛选错误提示保留 HTTP 状态码。

`dev@6c5b0194` 已由 kd201 watcher 发布。登录态打开订单统计时，订单列表及筛选选项均返回 200。Google 配置编辑器列出 `cardai.dev` 的周订阅 `cardai-dev-weekly-auto`、对应的 `trial-3days` 优惠和年订阅 `cardai-dev-yearly-auto`。选择周订阅可打开 dev 准入表单，填写经确认的 Singular 收入事件后才可审批。一次性商品目录返回 200，结果为空。本次仅查看表单。

同提交的 Android dev `1.0.8+225` 已在模拟器从 224 覆盖升级，冷启动展示三张兜底卡，关闭返回首页。已核对测试包签名、Billing 权限和 16 KB 对齐。Flutter 全量 1,494 项、Admin 102 项、相关 PostgreSQL 回归 20 项通过。首页 PRO 入口的组件回归通过，额外的模拟器连续跳转检查因模拟器退出中断。手机无线地址拒绝连接，实机覆盖升级和这个入口待补验。

仅在 kd201 初始化了验单用的稳定索引密钥和令牌加密密钥，写入前确认现有商店账号引用、订单和购买令牌均为 0。原私有配置已有备份，API 重建后健康，运行容器内的 HMAC 和 AES-GCM 往返校验通过。dev 的已准入商品、已发布配置、已开启新售和已登记测试空间仍各为 0，RTDN 的 dev Pub/Sub 参数有待接入。
## 首页皇冠、Performance 和扫描额度（2026-12-01）

MediaCraft API 36 上的正式包 `com.cardai.tcg` `1.0.8+221` 对应 `05782287` 的首版免费策略。该包隐藏皇冠，开放 Performance 和扫描。新版 Android 与 iOS 共用首页的 `PremiumTopEntry` 和 Performance 锁定面板。对已进入计费批次的账号，服务端确认免费后显示皇冠，点击进入全屏订阅页。切到 Performance 可以看到锁定面板，点击 `Unlock Performance` 打开弹窗。有效订阅直接加载数据。免费账号累计有 10 次成功识别额度，第 11 次预留返回 `403 SCAN_QUOTA_EXHAUSTED`。未匹配和识别失败释放预留。有效订阅及明确享有首版或存量免费资格的账号可以继续扫描。

修复前，换账号等待 Play 策略和首次读取返回 503 都被客户端当作首版免费。另一个复现是在换账号后收到上一个账号迟到的无限额度响应。修复后只在服务端明确返回 `free_launch` 或 `legacy_free` 时放行免费能力，权益未知时可以重查。扫描刷新绑定发起请求的账号，迟到的响应无法覆盖新账号。同一账号的预留、结算和 iOS StoreKit 流程继续使用原调用链。

本地验证通过实际首页及订阅路由点击、账号切换、接口恢复，以及本地 PostgreSQL 上经过鉴权的 Performance 和扫描预留接口。模拟 Play 验单后，原先返回 403 的 Performance 返回 200，扫描预留返回 `unlimited: true`。MediaCraft API 36 已覆盖安装并冷启动 dev 包 `com.kando.kandoApp.beta` `1.0.8+226`。本轮模拟器连接 kd201 的 `192.168.50.201:8080` 超时，生产 Google 权益路径返回 404。在线计费、真实 Play 购买及 iOS 真机交易待相应环境和测试账号补验。

`flutter analyze --no-pub` 和全量 `flutter test --no-pub` 通过，Flutter 共 1,497 项。Vitest 使用仓库的 `.wrangler` 排除项和单 worker，扫描路由 58 项、Google 订阅与 Performance 及旧版扫描额度 21 项通过。审查了首页订阅入口、扫描预检、服务端准入及账号切换的异步调用链。dev APK 按标准 `config/test.json` 构建，APK 签名与已装 225 测试包一致。模拟器上的计费验收需要 Play 认可的构建、已启用计费的 dev 环境及非存量测试账号。

## 首次启动与断网验证（2026-12-04）

MediaCraft API 36 模拟器覆盖安装 dev `com.kando.kandoApp.beta` `1.0.8+230`。独立测试用户联网完成首次引导后看到订阅页，关闭后回到首页，Overview、Performance、皇冠和 USD 同行。确认免费后开启飞行模式并冷启动，周、年卡片显示 `Price unavailable`，可选方案、重试、恢复和关闭，购买按钮禁用。恢复网络后同一页自动显示 dev 已启用配置。全新用户在飞行模式下完成引导后进入首页版本检查的重试界面。

Flutter 全量 1,516 项和静态分析通过。自动化覆盖离线会员、到期、撤销、存量免费、切换账号和重连时确认会员。模拟器使用本地侧载包，Google Play 内测发布及真实交易另行验收。

## 游客订阅后登录已有邮箱（2026-12-09）

修复前，在 Flutter 控制器中令 Play 持续返回同一个有效 token，游客显示 Premium，切到已有邮箱后首次权益结果为免费。旧 API 按付款数据空间取权益，空的商店查询也未撤销该空间的权益。修复后，登录、退出及回前台均读取当前购买。原订单由原付款空间持有，受限操作使用本会话核验过的购买。[接口和迁移顺序](../03-data-api/google-play.md#当前-play-购买与会话权益)

- Flutter 3.47.9：`flutter test --no-pub test/google_play_controller_test.dart test/auth_session_interceptor_test.dart test/android_play_integrity_test.dart` 通过 54 项。覆盖实际页面及 iOS 订阅、认证、扫描和收藏 API 的相关测试合计通过 566 项。`flutter analyze --no-pub` 通过。
- Node 22.23.4：Google Play、认证、Apple 权益、扫描与收藏接口的 Vitest 测试通过 37 个文件、381 项。最后调整权益查询后，重跑 `pnpm --filter @kando/workers-api exec vitest run src/google-play/subscriptions.postgres.test.ts src/entitlements/platform-access.test.ts --maxWorkers=1` 通过 23 项。PostgreSQL 集成用例经过真实的邮箱登录、退出和 Performance 路由，商店与安装证明使用测试响应。
- `pnpm lint`、`pnpm type-check`、Linux API 打包与生产 Worker dry-run 通过。代码复核确认旧 verify、iOS 验单和订单归属保持原契约，空清单与迟到验单的竞争由会话版本处理。

移动端 QA 需在 Play 内测包上用两个实际结算账号验收游客购买、登录已有邮箱、退出、切到无订阅账号及切回。开发时 ADB 设备列表为空。

2026-12-09，功能分支快进合入 `dev@63871971`。kd201 watcher 发布 `branch-dev-63871971e7a7-20261209135402`。当前运行清单和 `last-deployed-sha` 均指向该提交。独立回读 dev PostgreSQL 确认迁移共 26 项，最新为 `0025_google_play_session_inventory.sql`，新表已存在。API health、后台首页和 10 个静态资源返回 200，新权益接口拒绝未登录请求（401）。beta 新售已启用，最低可信构建号为 231。

从同一干净提交构建了 `com.kando.kandoApp.beta` 的 `1.0.8+237`。AAB 的 SHA-256 为 `56a3b737b7d7b29548d9ff76d6489f68b9cc218c9bf4aac3467762416f0045b6`。已核对 beta 上传证书、Billing 9.1.0、三个 ABI 的 kd201 地址和 Play Integrity 项目号、20 个 64 位原生库的 16 KB 对齐。54 项订阅与认证专项测试通过。签名包和 R8 mapping 已归档。2026-12-09 14:11（北京时间），Google Play 将 `237 (1.0.8)` 发布到 `card dev` 内部测试轨道。刷新后轨道显示「有效」「已面向内部测试人员发布」。`Card AI Internal 20261110` 名单已选中，共 6 个账号。双 Play 账号切换权益仍待真机验收。[测试人员加入](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/9/details)

## 商店联调条件

真实测试交易需要目标包下可售的 Play 商品和测试账号。确切商品、周期、试用和市场取当前 Google Play 目录。一次性 Lifetime 在 Apple 属于非消耗型商品，在 Google 需对应的一次性商品及验单路径。账号和商品条件具备后，验收启动、购买、恢复、到期、退款、实时通知和后台对账。
