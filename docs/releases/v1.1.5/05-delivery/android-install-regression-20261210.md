# Android 安装反馈回归 · 2026-12-10

本轮在 `codex/dev-andriod-subscribe` 的 `63871971` 上修复 Android 安装测试反馈。客户端与本地 dev 测试包是本次验证范围。

| 反馈 | 定位与修复 | 验证 |
|---|---|---|
| 1 · 锁定卡片透出数据 | 首页和卡片详情共用 `KandoPremiumLockedPanel`。Android 原来把模糊放在预览上方的背景滤镜上。现在直接模糊整张预览，标题、说明和解锁按钮在滤镜外绘制。 | Android 36 模拟器上月份和曲线细节不可辨。iOS 保留原背景滤镜，350 × 427 的既有 Golden 继续作为对照。 |
| 2、4 · Page / Modal 试用开关消失 | 原来用当次 Play 报价同时决定开关是否展示、能否操作。238 包按各入口生效配置显示开关，当时仍要求真实免费报价才能开启。后续修复见下方「试用开关复验」。缺报价的已配置商品仍在原位置显示，并提示价格不可用。 | 两个入口均覆盖基础方案有报价、关联试用缺报价、重新获取报价后开启和关闭试用。结算继续核对商品、基础方案、优惠令牌和价格阶段。 |
| 3、5 · 自定义说明留空仍显示文案 | 原 Android 页脚把商店计费摘要无条件拼进了按钮上方说明。现在按所选方案分别读取自动或自定义文案。当时自定义留空只隐藏了上方说明及间距，下方仍有 Play 计费摘要。后续修复见文末 12 月 16 日复验。 | Page / Modal 均以普通方案自定义留空、试用方案自动说明验证。开关反复切换后显示正确的说明。 |
| 6 · 单张或批量扫描退出 | 大图在 Android 以原尺寸解码，再申请同样大小的 ARGB 像素数组。6000 × 8000 的单个数组就需要约 183 MiB。改为先读取图片尺寸，再以采样方式解码至长边不超过 2048 像素。检测、EXIF 旋转与透视矫正使用相同坐标，队列缩略图按实际显示像素解码。 | Android 36、x86_64、192 MiB 堆上限。修复前单张在 `prepareDetection` 触发内存分配失败。修复后同一张 4800 万像素照片连续识别 10 次，另一次将 10 份独立图片缓冲同时放入识别队列。均完成真实检测、矫正、pHash 和 OCR。队列复测的 10 份哈希相同，进程存活。另测 4096 × 3072 与 1280 × 720 的 EXIF 旋转坐标。 |
| 7 · 回前台会员闪动 | 以前每次异步刷新都会先清除当前 Premium。现在同一会话复核相同购买清单期间保留有效展示。发现清单变化或服务端报告失效时立即进入复核，确认空清单后收回权益。 | 覆盖已购会话回前台、空购买清单、账号切换、商店查询失败和离线有效期。购买、恢复与受保护 API 仍由现有核验结果决定。 |
| 8 · 扫描收藏后 Performance 不刷新 | 扫描确认刷新了首页概览、收藏及搜索，却遗漏独立缓存的 Performance。Android 单卡确认、批量成功及部分成功都通过同一成功回调使该缓存失效，返回首页后按当前文件夹重新加载。 | 用已加载的 Performance 模拟旧页面，从扫描填写单价 12.50、数量 2 并保存到选定收藏夹。验证提交金额、币种、数量和缓存刷新，同时运行 iOS 对照。 |

## 试用开关复验

238 把 Play 免费报价同时作为开关点击和试用购买的条件。后续修复让订阅页和弹窗都能在缺报价时切换已配置的试用。当前方案有有效试用时优先替换当前卡片，其次选第一个有有效试用的方案。所有试用都缺报价时可以预览关联卡片，此时只显示方案名称和价格不可用，试用购买按钮禁用。关闭开关恢复基础方案。刷新时保留选择，撤换试用关联后清除旧选择。

- 在旧实现上，两个实际 Flutter 路由的回归用例均在第一次点击开关后失败。修复后测试覆盖点击开关与整行、反复切换、重试和返回前台、拒绝纯折扣和跨基础方案的关联。计费测试替身收到的购买令牌与最终选择的普通或试用报价一致。
- Flutter 3.47.9 全量 1,542 项通过，静态分析通过。Google Play、订阅展示和恢复界面三个文件另行复跑 156 项通过，包含 iOS 既有用例。
- 以正常入口构建 dev Debug APK，在 Android API 36 模拟器连接 kd201。订阅页和首页 Performance 的「Unlock Performance」弹窗均实测关闭 → 开启 → 关闭。两处开关状态及周方案名称随点击切换，弹窗的 Lifetime 卡保留。在这个无报价的测试会话中，选择试用后购买按钮提示 `Trial unavailable on Google Play` 并禁用。
- 从全屏订阅返回首页时模拟器进程曾退出两次。弹窗复验通过正常首页路由进入，再点击 Performance 和解锁按钮。本轮仅验证本地修复，原账号的 Play 试用资格和真实交易待新内测包复验。

## Google Play 内测 239

2026-12-10 17:22（北京时间），`card dev`（`com.kando.kandoApp.beta`）从 238 更新至 `1.0.8+239`。刷新 Play Console 后，内部测试轨道显示「有效」，最新版本为 `239 (1.0.8)`，第 11 条发布记录显示「已面向内部测试人员发布」。已选中的 `Card AI Internal 20261110` 名单含 6 个账号。[测试人员加入](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/11/details)

239 从干净的 `codex/dev-andriod-subscribe@e1b9348d` 构建，包含本节上方的订阅页及弹窗试用切换修复。出包前复跑 Google Play、订阅展示与恢复界面 156 项，全部通过，Flutter 静态分析通过。签名 AAB 为 118,310,339 字节，SHA-256 为 `9c91661e9131ab80b3b4b9e75cdb8b4ade78f4ddf0ba6d304b7166b918f9afd2`。上传证书与 238 一致，两包清单仅 `versionCode` 变化。bundletool、三个 ABI 的 dev API 与 Play Integrity 项目号、20 个 64 位原生库的 16 KB 对齐及 R8 mapping 均已校验。AAB、mapping 和 `verification.json` 已归档。原反馈账号在 239 上的真实试用报价、购买及恢复仍待真机复验。

## Google Play 内测 240

2026-12-14 09:21（北京时间），`card dev`（`com.kando.kandoApp.beta`）从 239 更新至 `1.0.8+240`。刷新 Play Console 后，内部测试轨道显示「有效」，最新版本为 `240 (1.0.8)`，第 12 条发布记录显示「已面向内部测试人员发布」。沿用 `Card AI Internal 20261110` 的 6 人名单。[测试人员加入](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/12/details)

240 从干净的 `codex/dev-andriod-subscribe@3053d0b5` 构建，构建源较 239 只增加了发布记录。Flutter 静态分析和 156 项订阅相关回归通过。签名 AAB 为 118,310,334 字节，SHA-256 为 `a75470b79833ac54cee967ff9bf847a3baeef3ed88271d253bcbac86cec9c7bb`。上传证书与 239 一致，清单仅 `versionCode` 变化。已归档 AAB、R8 mapping 和 `verification.json`。真机安装、原反馈账号的试用续费价格及购买仍待验证。

## 环境核对

只读核对 kd201 的 `development:google_play:com.kando.kandoApp.beta`。Page 配置版本 5，Modal 版本 3，两者均启用周基础方案关联的 `trial-3days`。普通方案的自定义说明长度为 0，试用说明选用自动，Modal 还配置了 Lifetime。另抽查 12 月 7 日以来仍在收藏中且有买入价的 3 条扫描记录，3 条都有最新的带价事件，均能匹配已发布行情。

## 验证与交付边界

- Flutter 3.47.9。在 `apps/flutter-app` 执行 `flutter test --no-pub -j 2 -r expanded` 和 `flutter analyze --no-pub`。修复前的定向回归捕获了两个入口的空说明、会员刷新、锁卡和 Android 收藏缓存问题。最终 1,542 项通过，静态分析无问题，退出码均为 0，包含 Android 和 iOS 的既有回归。
- 使用 Gradle 离线构建正常 App 入口和 `androidTest`，在 API 36 模拟器运行 `AndroidJUnitRunner`。首次默认 Gradle 调试构建在 Windows 跨盘 Kotlin 增量缓存和宿主内存压力下失败。使用单次 Gradle 进程、2 个 worker、1800 MiB 堆、进程内 Kotlin 编译并关闭增量编译后成功。最终正常入口 Debug APK 和测试 APK 构建均成功，原生用例 2/2 通过。
- 代码复核覆盖首页和详情的共用锁卡、两个订阅入口、缺报价与报价变化、Play 会话隔离、扫描四个原生解码入口，以及单张和批量确认后的刷新路径。iOS 沿用原来的布局、StoreKit 购买与权益处理。
- 原反馈机型的崩溃栈仍待对照。本机以有效卡图和模拟器复现了大图内存分配失败，原反馈设备实拍与其本人 Play 账号的试用资格和真实交易需在新内测包复验。本轮交付本地源码，Google Play 轨道、iOS 发布及服务端环境均无写入。

## 锁卡整页对照

Android API 36 模拟器以未订阅测试会话和测试数据打开实际 `HomePage`，从 Overview 点击 Performance。1080 × 2400 整屏截图保留首页渐变和底栏，使用 Impeller OpenGLES 渲染。与用户图一对照，解锁按钮下方都能隐约看到黄绿色走势，月份和折线细节均不可辨。卡片与底栏之间按相同相对区域取样（屏宽 35%–65%、屏高 76%–82%），Android 的 RGB 中位数为 `#10100B`，图一为 `#10110C`。此前单卡截图使用纯色测试背景，省略了首页底栏。

本次定向重跑未订阅首页、Android 模糊范围、锁卡布局和 350 × 427 Golden，共 4 项通过。另用正常入口 `lib/main.dart` 构建的 dev 调试包走新游客流程，已进入订阅页。随后 Windows 模拟器进程以 `0xC0000005` 退出，正常安装包的整屏和原反馈机型仍待复核。以上整屏取自测试会话。

## dev 部署与 238 内测发布

2026-12-10，`1b5988b1` 合入 `dev@d6b98d40`。部署记录提交 `424a61ac` 触发 kd201 重建。11:44（北京时间），回读 `current-release`、运行清单和 `last-deployed-sha`，均对应 `branch-dev-424a61ace161-20261210114000`。部署前预检显示 PostgreSQL 18、无待执行迁移，备份文件为 1,233,075,510 字节。部署结束时 ledger 共 26 项。切换后 API health 返回 `ok`，Admin 首页及 10 个 JS/CSS 资源均返回 200，未登录的 Google 权益请求返回 401。

`com.kando.kandoApp.beta` 的 `1.0.8+238` 从干净的 `d6b98d40` 构建，AAB、R8 mapping 和 `verification.json` 已归档。AAB 为 118,322,863 字节，SHA-256 为 `a5bdc663959238bdf72ccda1f74c6c0faa1f05bf334f6dd8eac7734b7fab1ff1`。上传证书与 237 一致，bundletool 校验通过，三个 ABI 均含 kd201 地址和预期 Play Integrity 项目号，20 个 64 位原生库满足 16 KB 对齐。合并后重跑的 318 项定向测试通过，静态分析无问题。

2026-12-10 13:43（北京时间），Google Play 将 `card dev` 的 `238 (1.0.8)` 发布到内部测试轨道。控制台显示轨道「有效」、最新版本为 238，发布记录显示「已面向内部测试人员发布」。已选中的 `Card AI Internal 20261110` 内测名单包含 6 个账号。原反馈机型的扫描与该 Play 账号的试用、购买仍待真机复验。[测试人员加入](https://play.google.com/apps/internaltest/4701638122655801385) · [Play Console 版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/10/details)

## 2026-12-16 试用、购买说明、支付回调和扫描复验

基于 `codex/dev-andriod-subscribe@21224f7f` 的本地改动。订阅用例运行实际 Flutter Page 和 Modal 路由，商店、购买清单和验单响应由测试替身提供。扫描复现使用 Android API 36 x86_64 模拟器，Java 堆上限 192 MiB，包名 `com.kando.kandoApp.beta`，版本 `1.0.8+240`。

| 反馈 | 修复前证据 | 修复与复验 |
|---|---|---|
| 开启三天试用提示不可用 | 首次缺报价后点击开关没有重新查询。即使随后只返回同一基础方案的完整免费试用报价，旧逻辑仍要求另有普通报价。两个入口的试用用例均未取到预期商品。 | 缺报价时开启试用重新查询，允许匹配的独立试用报价。复验三天免费阶段、续费价和实际传给 Billing 替身的优惠令牌。关闭时未完成的查询不能重新打开试用，纯折扣、跨基础方案和失效报价均不能用于试用购买。 |
| 自定义空说明移到按钮下方 | 上方已按配置隐藏，下方仍按自定义模式追加商店摘要。两个入口均找到含 `until canceled` 的文案。 | 空值或纯空白时同步隐藏上下计费说明。两个入口都验证了普通方案留空、试用方案自动说明及切回普通方案。保留独立的存量资格说明和法律链接。 |
| 购买成功仍提示同步并停在订阅页 | 暂停支付回调的购买清单查询，触发前台刷新后放行。先发起的请求因序号过期返回空策略，两条路由均复现 `Purchase is syncing. You can retry from Profile.`。dev 和 prod 共用该逻辑。 | 同一会话的购买请求等待最新刷新结果，保留串行查询和会话隔离。核验成功仅发出一次成功事件，全屏进入成功页，弹窗返回已解锁。另验证最新清单为空时不沿用先前的付费结果，验单失败不授予会员。 |
| 单张及多张扫描闪退 | 已有大图采样后，旧调试探针使用 `grid5.jpg` 两次在主线程发生致命 OOM。`ScanModelRuntime.kt:38` 回传浮点掩膜，`StandardMethodCodec.encodeSuccessEnvelope` 经 `ByteArrayOutputStream.grow` 尝试扩容约 128 MiB。极密集的 `grid10.jpg` 还可在 ONNX 复制浮点缓冲时申请约 156 MiB。 | Android 以原阈值 0.5 将全部候选的掩膜按每像素 1 bit 打包，掩膜传输量约为原来的 1/32。浮点缓冲预计超过 Java 堆上限一半时，在复制前提示重拍。Dart 兼容位图与 iOS 原浮点输入。原崩溃图单次及三份独立缓冲入队均完成矫正、pHash、OCR。另测单卡、取景框裁剪、多候选及十份大图入队。极密集图提示重拍后，同一进程再扫普通单卡成功，哈希与基准相同。 |

### 验证和代码复核

- Flutter 3.47.9、Dart 3.13.7，在 `apps/flutter-app` 执行 `flutter analyze --no-pub` 无问题。订阅、恢复、权益生命周期、识别、掩膜和扫描页共 7 个测试文件 346 项通过。最终串行执行 `flutter test --no-pub -j 1 -r expanded`，1,549 项通过，含 iOS 回归。上述最终检查退出码均为 0。并行构建时曾出现宿主 JIT 内存不足，失败轮次未计入通过结果。
- Temurin 21.0.13+9，在 `apps/flutter-app/android` 使用 `gradlew.bat --offline --no-daemon --max-workers=2 -Ptarget-platform=android-x64 -Ptarget=<入口绝对路径> :app:compileFlutterBuildDebug --rerun :app:assembleDebug :app:assembleDebugAndroidTest`。切换入口时强制重编译以免复用旧探针。扫描探针通过后重新构建 `lib/main.dart`，核对 Debug APK 不含探针标记。运行 `adb -s emulator-5586 shell am instrument -w com.kando.kandoApp.beta.test/androidx.test.runner.AndroidJUnitRunner`，原生用例 3/3 通过。最终构建与原生测试退出码均为 0。
- Code Review 通过。复核了试用开关与报价的先后顺序、最终结算复核、自定义与自动文案切换、会话隔离及空清单撤权。扫描检查了候选偏移、阈值边界、首个候选无效时继续查找及 iOS 浮点掩膜兼容。未改动 StoreKit、iOS 样式、活动扫描队列、服务端或数据库。
- 当前 kd201 只读连接缺少所需的临时 SSH 密钥，未重新核对后台配置。需由移动端测试在 Play 安装包上用原反馈账号确认三天优惠是否实际下发、购买验单和自动退出，再用原机实拍及批量复验。尚无原机崩溃栈，模拟器结果仅覆盖上述内存路径。Windows 环境未执行 iOS 原生构建或真机测试。本轮未上传商店或部署服务端。

<a id="dev-beta-240-regression"></a>
## 2026-12-21 · dev 内测 240 对照与 Singular 测试收入

本地归档的 beta `1.0.8+240` AAB 与校验清单 SHA-256 一致，构建源为干净的 `3053d0b5`。本次用该提交的代码对照 `2008743a` 及本地增量，不将正式包的内测记录当作 beta 已更新。测试人员实际安装号、原机堆栈及 Play 账号资格未独立确认。

| 问题 | 复现与修复验证 |
|---|---|
| 试用、购买说明和支付回调 | 旧源码的开关方法同步返回，隔离测试只适配等待方式。Page 和 Modal 各复现 3 项失败：缺报价时未重查、自定义留空仍显示续费摘要、支付回调与前台刷新重叠时误报同步中。`2008743a` 已处理这三项，本轮复跑 6 项均通过，并补测了纯空白说明。支付竞争不区分 dev/prod。只有实际免费报价才可试用；验单成功后全屏进入成功页、弹窗返回已解锁，核验失败不发成功事件。 |
| Singular 无测试收入 | 原服务只为正式交易生成回执，测试开关断言得到 `false`。Flutter 复现购买前空回执请求挡住新查询，预期 1 条实际 0 条。新增[独立测试收入配置](../03-data-api/google-play.md#dev-beta-singular)、按需查单及同会话补查。复核中复现定时对账抢先写入导致 409，已改为领取先完成的核验结果。内存 PostgreSQL 验证后台事件优先、周方案兜底、金额、零元不报、跨安装去重和正式开关隔离。隔离测试用真实 Dart 上报链和模拟 SDK 通道，在确认请求丢失后只观察到一次 `customRevenueWithAttributes`，事件 `weekly_Google_Test`、USD 4.99。 |
| 单张及批量扫描 | Android API 36 x86_64、192 MiB 应用堆、只读模拟器、独立 `.scancheck` 调试包。旧源码用 `grid5.jpg` 单次及三份缓冲入队均在 `ScanModelRuntime.kt:38` 主线程编码掩膜时申请 134,217,744 字节并 OOM。换为已有位图修复后，同图单次和三份均完成并得到相同哈希。单卡和取景框裁剪完成，十份大图均完成且哈希一致；极密集图受控提示重拍，进程存活。未改变 iOS 浮点掩膜或活动队列。 |

Windows 下最终检查退出码均为 0：Flutter 3.47.9 / Dart 3.13.7 执行 `flutter test --no-pub -j 1 -r expanded` 通过 1,550 项（含 iOS），补充纯空白输入后重跑 `test/google_play_controller_test.dart` 56 项、两文件 `dart format --output=none --set-exit-if-changed` 和 `flutter analyze --no-pub` 通过。Temurin 21.0.13+9 沿用上节 Gradle 命令切换探针和正常入口，`adb shell am instrument -w com.kando.kandoApp.beta.scancheck.test/androidx.test.runner.AndroidJUnitRunner` 通过 3 项。

Node 22.23.4 / pnpm 11.28.10 执行 `pnpm --filter @kando/workers-api test src/google-play src/linux/config.test.ts src/entitlements src/subscription-config src/admin/billing-order-report.postgres.test.ts --maxWorkers=1` 通过 21 文件 248 项。修正临时 pnpm 启动路径后重新运行，未把启动失败或非零退出轮次计入。`pnpm lint`、`pnpm type-check`、Workers 单包类型检查、`node --test scripts/test-linux-bundle.mjs`（3 项）及 `wrangler deploy --env prod --dry-run` 通过。

Code Review 已核对实际结算令牌、成功路由、失败不授予权益、付款空间、测试与正式回执分离、并发写入及扫描内存边界，未发现阻断项。本轮仅只读确认 dev 公开配置含 SDK 初始化参数，无可用的 kd201 配置 SSH 密钥。未部署、改远端配置或发布内测包。需运维确认测试应用隔离并启用测试开关，移动端测试用新 Play 包复验三天优惠、支付和原机扫描，运营回读 Singular；Windows 未执行 iOS 原生构建或实购。

## dev 合并与 Google Play 内测候选 244（2026-12-21）

`c81e37ee` 已合入 `dev@0ddfa402a392b2426989fa0c2d6b159f68e336f5`，北京时间 11:22 回读 `github/dev` 与本地一致。合并后 Flutter 12 文件 229 项、`flutter analyze --no-pub`、Workers 12 文件 150 项和类型检查、Linux 预检与 Web 13 项、`deploy:dry-run:dev`（含 3 项打包测试）均通过。Linux 清单为干净的 `dev@0ddfa402`，没有新增迁移。

11:26 回读 kd201：health 和 Android、iOS 配置均为 200，未登录的 Google 权益与 Page、Modal 目录均为 401。Admin 的 10 个 JS/CSS 与本地构建逐字节一致，HTML 仅相差 12 个 CR 字符。这些结果不证明 API 已切换到新提交。推送包含 watcher 监听的 API 变更，但 SSH 别名缺少临时密钥，未能回读部署清单、备份及容器状态；未并发发起手工部署。Singular 需要登录，未确认 Android beta 应用、测试设备及正式报表的隔离，本轮未改动[测试收入开关](../03-data-api/google-play.md#dev-beta-singular)或正式收入配置。

从同一提交隔离构建 `com.kando.kandoApp.beta` 的 `1.0.9+244`，Flutter 3.47.9、Gradle 9.1.0、JDK 21.0.13+9。签名 AAB 为 118,353,464 字节，SHA-256 为 `865ad3af4bc91ef9ffbb24b4a8b3e901922c105c46be92d828df275d6b10af51`。AAB、R8 mapping 和 `verification.json` 已归档并回读。上传证书与 240 一致，应用清单只变更版本名和构建号。首次校验误把编译后方向值当作文本；按 SDK 36 定义核对 `1=portrait` 后，完整重验通过。三个 ABI 均含 kd201 地址、Play Integrity 项目号、扫描掩膜和收入接口；Billing 9.1.0、bundletool、签名及 20 个 64 位库的 16 KB 对齐通过。

11:34，`card dev` 的内部测试轨道最新仍为 `240 (1.0.8)`，`Card AI Internal 20261110` 名单有 6 人。[第 13 条发布草稿](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/13/prepare)已建立，浏览器扩展未获本地文件访问权限，244 尚未上传或发布。原机试用、购买退出、扫描及 Singular 实际收数均待验。

## Google Play 内测 244（2026-12-21）

北京时间 11:49，`card dev`（`com.kando.kandoApp.beta`）内部测试从 240 更新至 `1.0.9+244`。刷新后轨道显示「有效」、最新版本 `244 (1.0.9)`，第 13 条记录为「已面向内部测试人员发布」。`Card AI Internal 20261110` 仍已选中，共 6 人。[测试人员加入](https://play.google.com/apps/internaltest/4701638122655801385) · [版本详情](https://play.google.com/console/u/0/developers/7335509243736440723/app/4974197878942584909/tracks/4701638122655801385/releases/13/details)

草稿最初未关联新包，重新上传提示版本号已占用。Play 内容库已有 11:37 上传的 244，下载其原始 AAB 核对，字节数和 SHA-256 均与上节归档一致，故复用该制品。发布后已回读归档校验记录，AAB 和 mapping 哈希未变。未重新构建或操作正式轨道。

Play 控制台只读核对：`cardai.dev` 周方案 `cardai-dev-weekly-auto-v2` 的 `trial-3days` 有效，免费 3 天，覆盖 175/175 个国家或地区。资格为「新客户获取 → 从未订阅过此内容」，并非所有测试账号均可领取。旧 `cardai-dev-weekly-auto` 下的同名优惠已失效。复验时需使用符合资格的账号，并单独核对原反馈账号实际收到的报价。

kd201 的 health、Android 和 iOS 配置返回 200，未登录的 Google 权益和 Page、Modal 目录均返回 401。部署别名缺少临时密钥，未核实运行版本；Singular 需登录，尚未核实测试隔离或开启[测试收入](../03-data-api/google-play.md#dev-beta-singular)。未改正式收入开关。原机单张与批量扫描、按钮上下空说明、实际支付后退出及首笔正金额的控制台入账仍待复验。

## Singular 应用隔离核对（2026-12-21 13:45）

已登录 Singular，只读核对 Apps Configuration：`card Google test` 是 Android 应用，Bundle ID 为 `com.kando.kandoApp.beta`，状态为 `Receiving events`；`card ai- Google` 是正式 Android 应用，Bundle ID 为 `com.cardai.tcg`；`card ai test` 是 iOS beta 应用。由此确认本次测试收入应进入 `card Google test`，不应查看正式 Android 应用的报表。

Testing Console 已有一台登记的 Android AIFA 设备，但当前可见记录属于 `card ai- Google`／`com.cardai.tcg`，尚未观察到 beta 包的首扣收入事件。当前没有新的真实 beta 许可测试购买，不能据此判断上报代码失败。报表中 `card Google test` 的历史 Revenue 查询没有数据，与尚未完成真实首扣一致。

kd201 health 仍返回 200，但 `codex-kd201-deploy` 配置的临时密钥文件仍不存在，无法回读 `GOOGLE_PLAY_SINGULAR_TEST_FROM`、备份私有环境或确认 API 运行版本；本轮没有修改 `GOOGLE_PLAY_SINGULAR_SDK_FROM` 或其他正式收入配置。恢复该 SSH 入口后，应先备份 `shared/.env`，仅设置 beta 测试开关并安全重载 API，再用 244 包完成一次新的 Google 测试首扣，最后在 `card Google test` 的 Testing Console 核对事件名、币种和金额。

## Android 内测 244 复验说明（2026-12-21）

上一节的访问阻塞已解除，服务端和[测试收入隔离](../03-data-api/google-play.md#dev-beta-singular)已核对。Android、iOS 配置及未登录鉴权检查符合预期。Linux 配置和 Google 交易的本地回归通过，不能代替应用商店和真机验收。

- **试用与说明**：从 Play 内测更新到 244。用从未订阅过该商品的许可测试账号，在关联三天试用的订阅页切换开关，核对结算页的免费阶段和续费价格。选中自定义说明留空的方案时，按钮上下均不应出现计费说明。未启用运营模板的弹窗使用本地兜底，不能替代订阅页复验。
- **购买与收入**：验单成功后，全屏应进入成功页，弹窗应关闭。免费阶段不应产生收入。新测试首扣后让应用回到前台，在对应 Android 测试应用中对照事件名、币种和金额，再用恢复购买检查去重。事件名优先匹配扣款当期的后台商品、基础方案和优惠，不能只搜兜底名称。
- **扫描**：在原反馈设备上用同一批图片分别进行单张和连续多张扫描，检查进程是否存活、队列能否继续。若再次闪退，请记录机型、系统版本、应用构建号、图片尺寸和发生时间。

本轮无连接真机，未执行实际购买、控制台首扣核对、原机扫描或 iOS 原生构建。
