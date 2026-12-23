import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/cupertino.dart' show CupertinoSwitch;
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:kando_app/app/router.dart';
import 'package:kando_app/app/theme.dart';
import 'package:kando_app/features/card_detail/card_detail_controller.dart';
import 'package:kando_app/features/collection/collection_controller.dart';
import 'package:kando_app/features/home/home_controller.dart';
import 'package:kando_app/features/search/search_controller.dart';
import 'package:kando_app/features/profile/profile_page.dart';
import 'package:kando_app/features/scan/scan_permissions.dart';
import 'package:kando_app/features/subscription/subscription_page.dart';
import 'package:kando_app/features/subscription/startup_subscription_gate.dart';
import 'package:kando_app/features/subscription/scan_quota_controller.dart';
import 'package:kando_app/features/auth/auth_controller.dart';
import 'package:kando_app/features/auth/android_play_integrity.dart';
import 'package:kando_app/features/auth/auth_models.dart';
import 'package:kando_app/features/subscription/google_play_controller.dart';
import 'package:kando_app/features/subscription/google_play_display.dart';
import 'package:kando_app/features/subscription/subscription_display_config.dart';
import 'package:kando_app/features/subscription/subscription_navigation.dart';
import 'package:kando_app/features/subscription/subscription_controller.dart';
import 'package:kando_app/features/subscription/subscription_entitlement_cache.dart';
import 'package:kando_app/features/subscription/subscription_entitlement_lifecycle.dart';
import 'package:kando_app/features/subscription/subscription_revenue_reporter.dart';
import 'package:kando_app/shared/platform/app_commercial_policy.dart';
import 'package:kando_app/shared/api/api_environment.dart';
import 'package:kando_app/shared/portfolio/portfolio_api_client.dart';
import 'package:kando_app/shared/portfolio/portfolio_providers.dart';
import 'package:kando_app/shared/ui/toast.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'subscription_display_fixtures.dart' show displayCopyDto, displayDto;
import 'support/home_fixture_asset_bundle.dart';
import 'support/in_memory_auth_storage.dart';
import 'support/load_inter_fonts.dart';
import 'support/mock_card_detail_repository.dart';
import 'support/mock_collection_repository.dart';
import 'support/mock_home_repository.dart';
import 'support/mock_search_repository.dart';

AuthSession _session(String id, [OwnerType ownerType = OwnerType.user]) =>
    AuthSession(
      ownerType: ownerType,
      platform: AppPlatform.android,
      anonymousId: ownerType == OwnerType.anonymous ? id : null,
      userId: ownerType == OwnerType.user ? id : null,
      dataSpaceId: id,
      accessToken: id,
      refreshToken: 'refresh-$id',
    );

class _Auth extends AuthController {
  @override
  AuthState build() => AuthState.ready(session: _session('first'));
  void use(String id, [OwnerType ownerType = OwnerType.user]) =>
      state = AuthState.ready(session: _session(id, ownerType));
  @override
  Future<void> retryStartup() async {} // Refreshing Profile keeps the same signed-in owner.
}

const _devLifetime = {
  'product_id': 'cardaidev1.lifetime',
  'base_plan_id': '',
  'offer_id': 'lifetime',
};

class _Billing extends InAppPurchasePlatform {
  final events = StreamController<List<PurchaseDetails>>.broadcast();
  int micros = 4990000;
  int? lifetimeMicros;
  String productId = 'premium';
  final periods = <String, String>{};
  final queried = <Set<String>>[];
  Completer<void>? holdNextQuote;
  String? offer = 'welcome';
  List<SubscriptionOfferDetailsWrapper>? storeOffers;
  List<String> basePlans = ['monthly'];
  GooglePlayPurchaseParam? launched;
  @override
  Stream<List<PurchaseDetails>> get purchaseStream => events.stream;
  @override
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids) async {
    queried.add(ids);
    final hold = holdNextQuote;
    holdNextQuote = null;
    if (hold != null) await hold.future;
    final details = ProductDetailsWrapper(
      description: 'Premium',
      name: 'Premium',
      productId: productId,
      productType: ProductType.subs,
      title: 'Premium',
      subscriptionOfferDetails:
          storeOffers ??
          [
            for (final basePlan in basePlans)
              SubscriptionOfferDetailsWrapper(
                basePlanId: basePlan,
                offerId: offer,
                offerIdToken: 'token-$basePlan-$micros',
                offerTags: [],
                pricingPhases: [
                  PricingPhaseWrapper(
                    billingCycleCount: 0,
                    billingPeriod: periods[basePlan] ?? 'P1M',
                    formattedPrice: (micros / 1000000).toStringAsFixed(2),
                    priceAmountMicros: micros,
                    priceCurrencyCode: 'USD',
                    recurrenceMode: RecurrenceMode.infiniteRecurring,
                  ),
                ],
              ),
          ],
    );
    return ProductDetailsResponse(
      productDetails: [
        ...GooglePlayProductDetails.fromProductDetails(details),
        if (lifetimeMicros case final price?
            when ids.contains(_devLifetime['product_id']))
          ...GooglePlayProductDetails.fromProductDetails(
            ProductDetailsWrapper(
              description: 'Unlock once',
              name: 'Card AI Dev Lifetime',
              productId: _devLifetime['product_id']!,
              productType: ProductType.inapp,
              title: 'Card AI Dev Lifetime (card dev)',
              oneTimePurchaseOfferDetails: OneTimePurchaseOfferDetailsWrapper(
                formattedPrice: 'USD ${(price / 1000000).toStringAsFixed(2)}',
                priceAmountMicros: price,
                priceCurrencyCode: 'USD',
              ),
            ),
          ),
      ],
      notFoundIDs: [],
    );
  }

  @override
  Future<bool> buyNonConsumable({required PurchaseParam purchaseParam}) async {
    launched = purchaseParam as GooglePlayPurchaseParam;
    return true;
  }
}

class _Server implements HttpClientAdapter {
  bool premium = false,
      sales = true,
      metered = true,
      pagePublished = true,
      modalPublished = true,
      report = false,
      acknowledgeFailed = false;
  String? unavailablePlacement;
  Map<String, Object?>? editorConfig;
  bool policyUnavailable = false, legacyFree = false;
  String? expires;
  int? policyDenial;
  String? verifyDenial;
  int? verifiedBuild;
  int performanceReads = 0;
  final catalogs = <String>[];
  final checkouts = <String>[];
  final admitted = <Map<String, String>>[];
  int verifications = 0, acknowledgements = 0;
  final grants = <Object?, bool>{};
  final revisions = <Object?, int>{};
  final secondOwner = Completer<void>();
  final firstHandoff = Completer<void>();
  Completer<void>? holdEmptyClaim;
  final receipt = {
    'scope': 'production:google_play:com.example.cards',
    'order_id': 'GPA.first',
    'product_id': 'premium',
    'event_name': 'first_charge',
    'currency': 'USD',
    'amount_micros': '4990000',
  };
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? body,
    Future<void>? cancel,
  ) async {
    final who = options.headers['Authorization'];
    Object? data;
    if (options.path == '/entitlements/google/play') {
      if (policyDenial != null) {
        return ResponseBody.fromString('', policyDenial!);
      }
      if (policyUnavailable) return ResponseBody.fromString('', 503);
      if (who == 'Bearer second') await secondOwner.future;
      if (options.method == 'POST') {
        final tokens = options.data['purchase_tokens'] as List<String>;
        final revision = revisions[who] ?? 0;
        expectSync(options.data['expected_revision'], revision);
        expectSync(options.data['session_id'], who);
        revisions[who] = revision + 1;
        if (tokens.isNotEmpty) {
          verifications++;
          expectSync(
            options.data['integrity_token'],
            ['current-purchases', revision, ...tokens].join('\n'),
          );
          if (verifyDenial != null) return ResponseBody.fromString('', 403);
        }
        grants[who] = tokens.contains('verified-token');
      }
      final entitled = grants[who] ?? (who == 'Bearer first' && premium);
      data = {
        'installation_binding': who,
        'inventory_revision': revisions[who] ?? 0,
        'access_policy': legacyFree
            ? 'legacy_free'
            : metered
            ? 'metered'
            : 'free_launch',
        'sales_available': sales,
        'verified_build': verifiedBuild,
        'account_ref': sales ? 'owner-ref' : null,
        'premium': entitled,
        'product_id': entitled ? 'premium' : null,
        'expires_at': expires,
        'package_name': 'com.example.cards',
        'singular_delivery': report,
      };
    } else if (options.path == '/portfolio/performance') {
      performanceReads++;
      expectSync(options.headers['X-Local-Premium-State'], isNull);
      data = {
        'range': options.queryParameters['range'],
        'range_start': '2026-11-01',
        'range_end': '2026-12-01',
        'item_count': 0,
        'purchase_price_item_count': 0,
        'market_price_status': 'missing',
        'purchase_price_status': 'missing',
        'current': {'date': '2026-12-01', 'market_value_usd': 0, 'quantity': 0},
        'series': [],
      };
    } else if (options.path.startsWith('/google-play/catalog')) {
      final placement = options.uri.queryParameters['placement']!;
      catalogs.add(placement);
      if (options.uri.queryParameters['checkout'] == '1') {
        checkouts.add(placement);
      }
      if (placement == unavailablePlacement) {
        return ResponseBody.fromString('', 503);
      }
      final published = placement == 'modal' ? modalPublished : pagePublished;
      data = {
        'status': published ? 'configured' : 'unconfigured',
        'products': admitted,
        'config': !published
            ? null
            : editorConfig ??
                  {
                    'title': 'Premium',
                    'plans': [
                      {
                        'product_id': 'premium',
                        'base_plan_id': 'monthly',
                        'offer_id': 'welcome',
                        'label': 'Monthly',
                        'is_default': true,
                      },
                    ],
                  },
      };
    } else if (options.path.endsWith('/attribution')) {
      if (options.data['handed_off_order'] != null) {
        acknowledgements++;
        if (!firstHandoff.isCompleted) firstHandoff.complete();
        if (!acknowledgeFailed) {
          acknowledgeFailed = true;
          return ResponseBody.fromString('', 503);
        }
        data = {};
      } else if (holdEmptyClaim case final hold?) {
        holdEmptyClaim = null;
        await hold.future;
        data = {'receipt': null};
      } else {
        data = {'receipt': receipt};
      }
    } else {
      throw StateError('Unexpected path ${options.path}');
    }
    return ResponseBody.fromString(
      jsonEncode({'success': true, 'data': data}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _ExhaustedQuota extends ScanQuotaController {
  @override
  ScanQuotaState build() => const ScanQuotaState(
    limit: 10,
    remainingScans: 0,
    isServerAuthoritative: true,
  );
  @override
  Future<bool> refresh() async => true;
}

class _CameraPermission extends Fake implements ScanPermissionGateway {
  @override
  Future<ScanPermissionResult> requestCamera() async =>
      ScanPermissionResult.denied;
}

class _RevenueSink implements SubscriptionRevenueSink {
  final sent = <SubscriptionRevenueRecord>[];
  @override
  Future<void> report(SubscriptionRevenueRecord record) async {
    sent.add(record);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadKandoLayoutFonts);
  late ProviderContainer container;
  late _Billing billing;
  late _Server server;
  late _RevenueSink sink;
  late List<PurchaseDetails> owned;
  Completer<void>? holdInventory;
  var storeAvailable = true;
  setUp(() {
    PackageInfo.setMockInitialValues(
      appName: 'Fixture',
      packageName: 'com.example.cards',
      version: '1',
      buildNumber: '235',
      buildSignature: '',
    );
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    billing = _Billing();
    server = _Server();
    sink = _RevenueSink();
    owned = [];
    holdInventory = null;
    storeAvailable = true;
    final dio = Dio(BaseOptions(baseUrl: 'https://fixture.invalid/api/v1'))
      ..httpClientAdapter = server;
    container = ProviderContainer(
      retry: (_, _) => null,
      overrides: [
        authControllerProvider.overrideWith(_Auth.new),
        cardDetailRepositoryProvider.overrideWithValue(
          const MockCardDetailRepository(),
        ),
        collectionRepositoryProvider.overrideWithValue(
          const MockCollectionRepository(),
        ),
        homeRepositoryProvider.overrideWithValue(const MockHomeRepository()),
        searchRepositoryProvider.overrideWithValue(
          const MockSearchRepository(),
        ),
        portfolioApiClientProvider.overrideWithValue(PortfolioApiClient(dio)),
        profileVersionProvider.overrideWith((_) async => '1.0.8'),
        scanQuotaControllerProvider.overrideWith(_ExhaustedQuota.new),
        scanPermissionGatewayProvider.overrideWithValue(_CameraPermission()),
        authStorageProvider.overrideWithValue(InMemoryAuthStorage()),
        playDioProvider.overrideWithValue(dio),
        playBillingProvider.overrideWithValue(billing),
        playBoundEvidenceProvider.overrideWithValue(
          ({required deviceId, sessionId, requestContext}) async =>
              AndroidIntegrityEvidence(
                token: requestContext,
                requestNonce: 'fixture-request-nonce',
              ),
        ),
        playOwnedPurchasesProvider.overrideWithValue(() async {
          if (!storeAvailable) throw Exception('Billing unavailable');
          final snapshot = owned;
          final hold = holdInventory;
          holdInventory = null;
          if (hold != null) await hold.future;
          return snapshot;
        }),
        playSingularRevenueProvider.overrideWithValue(
          SubscriptionRevenueReporter(
            storage: const PreferencesSubscriptionRevenueStorage(
              keyPrefix: 'play-fixture',
            ),
            sink: sink,
          ),
        ),
      ],
    );
  });
  tearDown(() async {
    container.dispose();
    await billing.events.close();
    debugDefaultTargetPlatformOverride = null;
  });
  Future<PlayController> controller() async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    await container.read(playPolicyProvider.future);
    return container.read(playPolicyProvider.notifier);
  }

  PurchaseDetails purchase(PurchaseStatus status) => PurchaseDetails(
    productID: 'premium',
    transactionDate: null,
    status: status,
    verificationData: PurchaseVerificationData(
      localVerificationData: '',
      serverVerificationData: 'verified-token',
      source: 'google_play',
    ),
  );

  void usePhoneScreen(WidgetTester tester) {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 932);
    addTearDown(tester.view.reset);
  }

  Future<GoRouter> openRoute(
    WidgetTester tester, [
    String location = '/profile',
  ]) async {
    usePhoneScreen(tester);
    final router = container.read(appRouterProvider)..go(location);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(
          theme: buildKandoTheme(),
          routerConfig: router,
          builder: (_, child) => SubscriptionEntitlementLifecycleObserver(
            child: DefaultAssetBundle(
              bundle: homeFixtureAssetBundle,
              child: child!,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return router;
  }

  testWidgets(
    'metered Android Home opens the crown Page, locks Performance, then loads it after verified Premium',
    (tester) async {
      final router = await openRoute(tester, '/home');
      final crown = find.byKey(const Key('home-premium-top-entry'));
      await tester.tap(crown);
      await tester.pumpAndSettle();
      expect(
        tester.widget<SubscriptionPage>(find.byType(SubscriptionPage)).sheet,
        isFalse,
      );
      router.pop();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('home-performance-tab')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('home-performance-locked')), findsOneWidget);
      expect(server.performanceReads, 0);
      final unlock = find.byKey(const Key('home-unlock-performance'));
      await tester.ensureVisible(unlock);
      await tester.tap(unlock);
      await tester.pumpAndSettle();
      expect(
        tester.widget<SubscriptionPage>(find.byType(SubscriptionPage)).sheet,
        isTrue,
      );
      router.pop();
      await tester.pumpAndSettle();
      owned = [purchase(PurchaseStatus.restored)];
      server.premium = true;
      final refresh = container.read(playPolicyProvider.notifier).refresh();
      await tester.pumpAndSettle();
      await refresh;
      expect(
        container.read(playPolicyProvider).current?.premium,
        isTrue,
        reason: '${container.read(playPolicyProvider).error}',
      );
      await tester.pumpAndSettle();
      expect(crown, findsNothing);
      expect(find.byKey(const Key('home-performance-empty')), findsOneWidget);
      expect(server.performanceReads, 1);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  for (final page in [false, true]) {
    for (final modal in [false, true]) {
      testWidgets(
        'Free users can open both placements even without a published configuration: page=$page modal=$modal',
        (tester) async {
          server.pagePublished = page;
          server.modalPublished = modal;
          final router = await openRoute(tester);
          await tester.tap(find.byKey(const Key('profile-premium-top-entry')));
          await tester.pumpAndSettle();
          expect(
            tester
                .widget<SubscriptionPage>(find.byType(SubscriptionPage))
                .sheet,
            isFalse,
          );
          expect(find.text('Choose Your Plan'), findsOneWidget);
          expect(find.text('Monthly'), page ? findsOneWidget : findsNothing);
          if (!page) expect(find.text('Yearly'), findsOneWidget);
          router.go('/scan');
          await tester.pumpAndSettle();
          await tester.tap(find.byTooltip('Take Photo'));
          await tester.pumpAndSettle();
          expect(
            tester
                .widget<SubscriptionPage>(find.byType(SubscriptionPage))
                .sheet,
            isTrue,
          );
          expect(find.text('Monthly'), modal ? findsOneWidget : findsNothing);
          if (!modal) expect(find.text('Yearly'), findsOneWidget);
        },
        variant: TargetPlatformVariant.only(TargetPlatform.android),
      );
    }
  }
  for (final sheet in [false, true]) {
    testWidgets(
      'unconfigured Play keeps Lifetime visible without a quote and defaults to Yearly: sheet=$sheet',
      (tester) async {
        server.pagePublished = server.modalPublished = false;
        server.admitted.add({
          'product_id': 'premium',
          'base_plan_id': 'monthly',
          'offer_id': 'welcome',
        });
        billing.productId = 'cardai.dev';
        billing.offer = null;
        billing.basePlans = [
          'cardai-dev-weekly-auto',
          'cardai-dev-weekly-auto-v2',
          'cardai-dev-yearly-auto-v2',
        ];
        billing.periods.addAll({
          'cardai-dev-weekly-auto-v2': 'P1W',
          'cardai-dev-yearly-auto-v2': 'P1Y',
        });
        final router = await openRoute(tester);
        router.go(sheet ? '/subscription?presentation=sheet' : '/subscription');
        await tester.pumpAndSettle();
        expect(billing.queried.last, {'cardai.dev', 'cardaidev1.lifetime'});
        expect(find.text('Weekly'), findsOneWidget);
        expect(find.text('Yearly'), findsOneWidget);
        expect(find.text('Lifetime'), findsOneWidget);
        final missing = find.byKey(
          const Key(
            'subscription-offline-product-cardaidev1.lifetime//lifetime',
          ),
        );
        expect(tester.widget<InkWell>(missing).onTap, isNull);
        expect(find.text('Price unavailable'), findsOneWidget);
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        await tester.ensureVisible(checkout);
        expect(tester.widget<FilledButton>(checkout).onPressed, isNotNull);
        await tester.tap(checkout);
        for (var i = 0; i < 10 && billing.launched == null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(billing.launched?.productDetails.id, 'cardai.dev');
        expect(
          billing.launched?.offerToken,
          'token-cardai-dev-yearly-auto-v2-${billing.micros}',
        );
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );

    testWidgets(
      'Play fallback can scroll to Lifetime with large text without moving checkout: sheet=$sheet',
      (tester) async {
        server.pagePublished = server.modalPublished = false;
        billing.lifetimeMicros = 79990000;
        final router = await openRoute(tester);
        tester.view.physicalSize = const Size(320, 568);
        tester.platformDispatcher.textScaleFactorTestValue = 1.5;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        router.go(sheet ? '/subscription?presentation=sheet' : '/subscription');
        await tester.pumpAndSettle();
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        final before = tester.getRect(checkout);
        final scroll = find.descendant(
          of: find.byType(SubscriptionPage),
          matching: find.byType(CustomScrollView),
        );
        await tester.drag(scroll, const Offset(0, -500));
        await tester.pumpAndSettle();
        expect(find.text('Lifetime').hitTestable(), findsOneWidget);
        expect(tester.getRect(checkout), before);
        expect(find.text('Privacy Policy').hitTestable(), findsOneWidget);
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );

    testWidgets(
      'Play fallback shows all plans above checkout before scrolling and buys Lifetime once: sheet=$sheet',
      (tester) async {
        server.pagePublished = server.modalPublished = false;
        server.admitted.add(_devLifetime);
        billing.productId = 'cardai.dev';
        billing.offer = null;
        billing.basePlans = [
          'cardai-dev-weekly-auto-v2',
          'cardai-dev-yearly-auto-v2',
        ];
        billing.periods.addAll({
          'cardai-dev-weekly-auto-v2': 'P1W',
          'cardai-dev-yearly-auto-v2': 'P1Y',
        });
        billing.lifetimeMicros = 79990000;
        server.verifiedBuild = 235;
        server.metered = server.sales = false;
        final router = await openRoute(tester);
        router.go(sheet ? '/subscription?presentation=sheet' : '/subscription');
        final footer = find.byKey(const Key('subscription-purchase-footer'));
        final lifetime = find.byKey(
          const Key(
            'subscription-config-product-cardaidev1.lifetime//lifetime',
          ),
          skipOffstage: false,
        );
        for (final (size, top, bottom) in [
          (const Size(360, 780), 24.0, 48.0),
          (const Size(430, 932), 40.0, 24.0),
          (const Size(360, 804), 40.0, 24.0),
        ]) {
          tester.view.physicalSize = size;
          final insets = FakeViewPadding(top: top, bottom: bottom);
          tester.view.padding = tester.view.viewPadding = insets;
          await tester.pumpAndSettle();
          // SliverList also builds cards below the viewport. A loaded price
          // does not mean the user can see the last option above the footer.
          expect(
            tester.getRect(lifetime).bottom,
            lessThanOrEqualTo(tester.getRect(footer).top),
            reason: 'Lifetime must fit on the initial $size viewport',
          );
          for (final label in ['Weekly', 'Yearly', 'Lifetime']) {
            expect(find.text(label).hitTestable(), findsOneWidget);
          }
        }
        expect(find.text('Price unavailable'), findsNothing);
        expect(find.text('per year'), findsOneWidget);
        expect(find.textContaining('until canceled'), findsNothing);
        await tester.tap(find.text('Weekly'));
        await tester.pumpAndSettle();
        expect(find.text('per week'), findsOneWidget);
        expect(find.textContaining('until canceled'), findsNothing);
        await tester.tap(lifetime);
        await tester.pumpAndSettle();
        expect(find.text('USD 79.99'), findsOneWidget);
        expect(find.textContaining('one-time purchase'), findsNothing);
        expect(
          tester.getRect(lifetime).bottom,
          lessThanOrEqualTo(tester.getRect(footer).top),
        );
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        expect(find.text('New subscriptions unavailable'), findsOneWidget);
        expect(tester.widget<FilledButton>(checkout).onPressed, isNull);
        expect(billing.launched, isNull);

        // A verified installation and a real price do not authorize a sale.
        // Resume must pick up the server rollout without losing the selection.
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        server.metered = server.sales = true;
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(find.text('SUBSCRIBE'), findsOneWidget);
        expect(find.textContaining('one-time purchase'), findsNothing);
        expect(find.text('Terms of Use').hitTestable(), findsOneWidget);
        expect(find.text('Privacy Policy').hitTestable(), findsOneWidget);
        expect(tester.widget<FilledButton>(checkout).onPressed, isNotNull);
        await tester.tap(checkout);
        for (var i = 0; i < 10 && billing.launched == null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(server.checkouts, [sheet ? 'modal' : 'page']);
        expect(billing.launched?.productDetails.id, 'cardaidev1.lifetime');
        expect(billing.launched?.offerToken, isNull);
        expect(billing.launched?.applicationUserName, 'owner-ref');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );
  }

  testWidgets(
    'signed-in Android account leaves purchase management to the subscription page',
    (tester) async {
      await tester.runAsync(controller);
      await openRoute(tester, '/account');
      expect(container.read(playPolicyProvider).current?.package, isNotNull);
      expect(find.byKey(const Key('account-content-list')), findsOneWidget);
      expect(find.text('Manage subscription in Google Play'), findsNothing);
      expect(
        find.textContaining('Your verified email and password'),
        findsNothing,
      );
      expect(
        find.textContaining('subscription benefits remain separate'),
        findsNothing,
      );
      expect(find.text('Log Out'), findsOneWidget);
      expect(find.text('Delete Account'), findsOneWidget);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  test(
    'Lifetime checkout rejects a missing or changed buy option and price',
    () async {
      final play = await controller();
      server.pagePublished = false;
      server.admitted.add(_devLifetime);
      billing.lifetimeMicros = 79990000;
      const page = SubscriptionPageType.page;
      final choice = (await play.choices(page)).choices.single;
      expect(choice.key, 'cardaidev1.lifetime//lifetime');
      server.admitted.clear();
      expect(await play.buy(page, choice), isFalse);
      server.admitted.add({..._devLifetime, 'offer_id': 'another'});
      expect(await play.buy(page, choice), isFalse);
      server.admitted.add(_devLifetime);
      billing.lifetimeMicros = 89990000;
      expect(await play.buy(page, choice), isFalse);
      expect(billing.launched, isNull);
    },
  );

  test(
    'prod and dev defaults use their own two base plans and Lifetime buy option',
    () {
      for (final (env, product, bases, lifetime) in [
        (
          AppEnvironment.production,
          'cardai.pro',
          ['cardai-weekly', 'cardai-yearly'],
          'cardai.lifetime',
        ),
        (
          AppEnvironment.test,
          'cardai.dev',
          ['cardai-dev-weekly-auto-v2', 'cardai-dev-yearly-auto-v2'],
          'cardaidev1.lifetime',
        ),
      ]) {
        final plans = (playFallbackConfig(env)['plans'] as List).cast<Map>();
        expect(
          plans.map((p) => [p['product_id'], p['base_plan_id'], p['offer_id']]),
          [
            for (final base in bases) [product, base, ''],
            [lifetime, '', 'lifetime'],
          ],
        );
      }
    },
  );

  testWidgets(
    'Play fallback keeps the true period on the cards and rechecks a changed quote',
    (tester) async {
      server.pagePublished = false;
      billing.productId = 'cardai.dev';
      billing.offer = null;
      billing.basePlans = [
        'cardai-dev-weekly-auto-v2',
        'cardai-dev-yearly-auto-v2',
      ];
      await openRoute(tester, '/subscription');
      expect(find.text('Monthly'), findsNWidgets(2));
      expect(find.text('Weekly'), findsNothing);
      expect(
        find.byKey(const Key('subscription-billing-summary')),
        findsNothing,
      );
      expect(find.text('per month'), findsNWidgets(2));
      expect(find.textContaining('until canceled'), findsNothing);
      final play = container.read(playPolicyProvider.notifier);
      await tester.runAsync(() async {
        final selected = (await play.choices(
          SubscriptionPageType.page,
        )).choices.last;
        billing.periods['cardai-dev-yearly-auto-v2'] = 'P1Y';
        expect(await play.buy(SubscriptionPageType.page, selected), isFalse);
      });
      expect(billing.launched, isNull);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'retry replaces an unavailable published Page when the operator disables it',
    (tester) async {
      billing.productId = 'cardai.dev';
      billing.offer = null;
      billing.basePlans = ['cardai-dev-weekly-auto-v2'];
      billing.periods['cardai-dev-weekly-auto-v2'] = 'P1W';
      await openRoute(tester, '/subscription');
      expect(find.text('Monthly'), findsOneWidget);
      expect(find.text('Lifetime'), findsNothing);
      expect(find.text('Price unavailable'), findsOneWidget);
      expect(find.text('Weekly'), findsNothing);
      final button = find.byKey(const Key('subscription-purchase-button'));
      expect(tester.widget<FilledButton>(button).onPressed, isNull);
      server.pagePublished = false;
      final retry = find.byKey(const Key('subscription-products-retry'));
      await tester.ensureVisible(retry);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(find.text('Weekly'), findsOneWidget);
      expect(find.text('Lifetime'), findsOneWidget);
      expect(find.text('Monthly'), findsNothing);
      expect(tester.widget<FilledButton>(button).onPressed, isNotNull);
      expect(billing.launched, isNull);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'an unavailable Play service still leaves a closable full paywall with Restore and a retry',
    (tester) async {
      server.unavailablePlacement = 'page';
      final router = await openRoute(tester);
      router.go('/subscription');
      await tester.pumpAndSettle();
      expect(find.text('Choose Your Plan'), findsOneWidget);
      expect(find.text('Restore'), findsOneWidget);
      expect(
        find.byKey(const Key('subscription-products-retry')),
        findsOneWidget,
      );
      router.go('/profile');
      await tester.pumpAndSettle();
      expect(find.byType(ProfilePage), findsOneWidget);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  for (final sheet in [false, true]) {
    final location = sheet
        ? '/subscription?presentation=sheet'
        : '/subscription';
    testWidgets(
      'published Lifetime copy and Play terms survive fallback changes: sheet=$sheet',
      (tester) async {
        billing.lifetimeMicros = 79990000;
        server.editorConfig = {
          'title': 'Premium',
          'plans': [
            {..._devLifetime, 'label': 'Lifetime', 'is_default': true},
          ],
          'display': {
            ...displayDto(),
            'page_type': sheet ? 'modal' : 'page',
            'skus': [
              {
                ...displayCopyDto(),
                'product_id': 'cardaidev1.lifetime//lifetime',
                'product_type': 'non_consumable',
                'price_mode': 'actual',
                'is_default': true,
                'cta': 'UNLOCK',
                'billing_note_mode': 'custom',
                'billing_note': 'Pay once',
              },
            ],
          },
        };
        await openRoute(tester, location);
        final button = find.byKey(const Key('subscription-purchase-button'));
        expect(find.text('UNLOCK'), findsOneWidget);
        expect(
          tester.getBottomLeft(find.text('Pay once')).dy,
          lessThan(tester.getTopLeft(button).dy),
        );
        expect(
          tester.getTopLeft(find.text('USD 79.99, one-time purchase.')).dy,
          greaterThan(tester.getBottomLeft(button).dy),
        );
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );

    testWidgets(
      'Android can switch trial on and off before and after Play quotes arrive: sheet=$sheet',
      (tester) async {
        billing.offer = null;
        server.editorConfig = {
          'title': 'Premium',
          'plans': [
            for (final offer in ['', 'trial'])
              {
                'product_id': 'premium',
                'base_plan_id': 'monthly',
                'offer_id': offer,
                'label': 'Monthly',
                'is_default': offer.isEmpty,
              },
          ],
          'display': {
            ...displayDto(),
            'page_type': sheet ? 'modal' : 'page',
            'trial_enabled': true,
            'trial_toggle_text': 'Enable free trial',
            'skus': [
              {
                ...displayCopyDto(),
                'product_id': 'premium/monthly/',
                'product_type': 'subscription',
                'price_mode': 'actual',
                'is_default': true,
                'billing_note_mode': 'custom',
                'billing_note': sheet ? '   ' : '',
                'trial': {
                  ...displayCopyDto(),
                  'product_id': 'premium/monthly/trial',
                  'name': 'Trial plan',
                  'cta': 'START TRIAL',
                },
              },
              if (sheet)
                {
                  ...displayCopyDto(),
                  'product_id': 'lifetime//buy',
                  'product_type': 'non_consumable',
                  'name': 'Lifetime',
                  'price_mode': 'actual',
                  'is_default': false,
                },
            ],
          },
        };
        await openRoute(tester, location);
        expect(
          find.byKey(const Key('subscription-billing-custom-note')),
          findsNothing,
          reason:
              'An intentionally empty operator note must leave no line above checkout.',
        );
        expect(
          find.textContaining('until canceled'),
          findsNothing,
          reason: 'A blank custom note must hide both sides of checkout.',
        );
        final toggle = find.byKey(const Key('subscription-trial-switch'));
        final thumb = find.descendant(
          of: toggle,
          matching: find.byType(CupertinoSwitch),
        );
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        await tester.ensureVisible(toggle);
        expect(tester.widget<CupertinoSwitch>(thumb).value, isFalse);
        await tester.tap(thumb);
        await tester.pumpAndSettle();
        expect(tester.widget<CupertinoSwitch>(thumb).value, isTrue);
        expect(find.text('Trial plan'), findsOneWidget);
        expect(find.text('Trial unavailable on Google Play'), findsOneWidget);
        expect(
          tester.widget<FilledButton>(checkout).onPressed,
          isNull,
          reason:
              'Choosing an unquoted trial must never start the paid base plan.',
        );
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(tester.widget<CupertinoSwitch>(thumb).value, isFalse);
        expect(find.text('Trial plan'), findsNothing);
        expect(tester.widget<FilledButton>(checkout).onPressed, isNotNull);
        expect(billing.launched, isNull);
        if (sheet) {
          final missing = find.byKey(
            const Key('subscription-offline-product-lifetime//buy'),
          );
          await tester.ensureVisible(missing);
          expect(tester.widget<InkWell>(missing).onTap, isNull);
        }
        final base =
            (await billing.queryProductDetails({
                  'premium',
                })).productDetails.single
                as GooglePlayProductDetails;
        final baseOffer = base.productDetails.subscriptionOfferDetails!.single;
        await tester.ensureVisible(toggle);
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        billing.basePlans = [];
        final retry = find.byKey(const Key('subscription-products-retry'));
        await tester.ensureVisible(retry);
        await tester.tap(retry);
        await tester.pumpAndSettle();
        expect(tester.widget<CupertinoSwitch>(thumb).value, isTrue);
        expect(tester.widget<FilledButton>(checkout).onPressed, isNull);
        await tester.ensureVisible(thumb);
        await tester.tap(thumb);
        await tester.pumpAndSettle();
        expect(tester.widget<CupertinoSwitch>(thumb).value, isFalse);
        await tester.tap(thumb);
        await tester.pumpAndSettle();
        expect(tester.widget<CupertinoSwitch>(thumb).value, isTrue);
        billing.storeOffers = [
          baseOffer,
          SubscriptionOfferDetailsWrapper(
            basePlanId: 'monthly',
            offerId: 'trial',
            offerIdToken: 'trial-token',
            offerTags: [],
            pricingPhases: [
              const PricingPhaseWrapper(
                billingCycleCount: 0,
                billingPeriod: 'P3D',
                formattedPrice: 'Free',
                priceAmountMicros: 0,
                priceCurrencyCode: 'USD',
                recurrenceMode: RecurrenceMode.nonRecurring,
              ),
              ...baseOffer.pricingPhases,
            ],
          ),
        ];
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        await tester.ensureVisible(toggle);
        expect(
          tester.widget<CupertinoSwitch>(thumb).value,
          isTrue,
          reason: 'A quote refresh must honor the current trial selection.',
        );
        expect(find.text('Trial plan'), findsOneWidget);
        expect(find.text('START TRIAL'), findsOneWidget);
        expect(
          find.byKey(const Key('subscription-billing-summary')),
          findsOneWidget,
        );
        expect(find.textContaining('Free for 3 days'), findsOneWidget);
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(find.text('Trial plan'), findsNothing);
        expect(
          find.byKey(const Key('subscription-billing-summary')),
          findsNothing,
        );
        expect(find.textContaining('until canceled'), findsNothing);
        if (sheet) {
          await tester.tap(thumb);
          await tester.pumpAndSettle();
        }
        await tester.ensureVisible(checkout);
        await tester.tap(checkout);
        for (var i = 0; i < 10 && billing.launched == null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(
          billing.launched?.offerToken,
          sheet ? 'trial-token' : baseOffer.offerIdToken,
        );
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );

    testWidgets(
      'Play purchase verification survives a concurrent foreground refresh: sheet=$sheet',
      (tester) async {
        final router = await openRoute(tester);
        final result = router.push<SubscriptionPaywallResult>(location);
        await tester.pumpAndSettle();
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        await tester.ensureVisible(checkout);
        await tester.tap(checkout);
        for (var i = 0; i < 10 && billing.launched == null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(billing.launched, isNotNull);
        final hold = holdInventory = Completer<void>();
        owned = [purchase(PurchaseStatus.purchased)];
        billing.events.add(owned);
        for (var i = 0; i < 10 && holdInventory != null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(holdInventory, isNull);
        final resume = container
            .read(playPolicyProvider.notifier)
            .refresh(verify: true);
        expect(container.read(playPolicyProvider).current?.premium, isFalse);
        hold.complete();
        await tester.pumpAndSettle();
        await resume;
        expect(container.read(playPolicyProvider).current?.premium, isTrue);
        final state = container.read(subscriptionControllerProvider);
        expect(state.errorMessage, isNull);
        expect(state.resultEvent, SubscriptionResultEvent.purchaseSuccess);
        expect(state.resultEventCount, 1);
        expect(find.byType(SubscriptionPage), findsNothing);
        if (sheet) {
          expect(await result, SubscriptionPaywallResult.premiumUnlocked);
        } else {
          expect(find.byType(SubscriptionSuccessPage), findsOneWidget);
        }
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );

    testWidgets(
      'Android paywall explains blocked checkout after SKU selection: sheet=$sheet',
      (tester) async {
        server.sales = false;
        final router = await openRoute(tester, location);
        await tester.tap(find.text('Monthly'));
        await tester.pumpAndSettle();
        final button = find.byKey(const Key('subscription-purchase-button'));
        expect(find.text('Restore'), findsOneWidget);
        expect(tester.widget<FilledButton>(button).onPressed, isNull);
        expect(find.text('Google Play verification required'), findsOneWidget);

        server.verifiedBuild = 235;
        final verified = container.read(playPolicyProvider.notifier).refresh();
        await tester.pumpAndSettle();
        await verified;
        expect(find.text('New subscriptions unavailable'), findsOneWidget);
        expect(tester.widget<FilledButton>(button).onPressed, isNull);
        expect(billing.launched, isNull);

        // Reopening without an app resume must not pin a stale rollout denial.
        router.go('/profile');
        await tester.pumpAndSettle();
        server.sales = true;
        router.go(location);
        await tester.pumpAndSettle();
        expect(find.text('SUBSCRIBE'), findsOneWidget);
        expect(tester.widget<FilledButton>(button).onPressed, isNotNull);
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );
    testWidgets(
      'Android paywall keeps legal links above the system navigation buttons: sheet=$sheet',
      (tester) async {
        await openRoute(tester, location);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        for (final (size, scale) in [
          (const Size(360, 640), 1.0),
          (const Size(320, 568), 1.5),
        ]) {
          tester.view.physicalSize = size;
          tester.platformDispatcher.textScaleFactorTestValue = scale;
          final baseline = <String, double>{};
          for (final inset in [0.0, 24.0, 48.0]) {
            tester.view.padding = FakeViewPadding(bottom: inset);
            tester.view.viewPadding = FakeViewPadding(bottom: inset);
            await tester.pumpAndSettle();
            for (final label in ['Terms of Use', 'Privacy Policy']) {
              final link = find.text(label);
              expect(link.hitTestable(), findsOneWidget);
              final bottom = tester.getRect(link).bottom;
              baseline.putIfAbsent(label, () => bottom);
              expect(bottom, closeTo(baseline[label]! - inset, 0.1));
              expect(bottom, lessThanOrEqualTo(size.height - inset - 16));
            }
          }
        }
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );
  }

  testWidgets(
    'Android Profile upgrade copy and action stay separate with large type',
    (tester) async {
      await openRoute(tester);
      tester.view.physicalSize = const Size(320, 568);
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.pumpAndSettle();
      final title = find.text('Upgrade to Pro');
      final body = find.text('Unlock the full potential of your collection.');
      final action = find.text('Upgrade Now');
      expect(
        tester.getRect(title).bottom,
        lessThanOrEqualTo(tester.getRect(body).top),
      );
      expect(
        tester.getRect(body).bottom,
        lessThanOrEqualTo(tester.getRect(action).top),
      );
      expect(action.hitTestable(), findsOneWidget);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'Android loads a full fallback on cold start, while an already premium account goes home',
    (tester) async {
      usePhoneScreen(tester);
      server.pagePublished = false;
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: StartupSubscriptionGate(
              source: 'cold_start',
              home: Text('Home ready'),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Choose Your Plan'), findsOneWidget);
      expect(find.text('Yearly'), findsOneWidget);
      expect(find.text('Weekly'), findsOneWidget);
      expect(find.text('Lifetime'), findsOneWidget);
      expect(find.text('Price unavailable'), findsNWidgets(3));
      expect(
        tester
            .widget<FilledButton>(
              find.byKey(const Key('subscription-purchase-button')),
            )
            .onPressed,
        isNull,
      );
      final weekly = find.byKey(
        const Key(
          'subscription-offline-product-cardai.dev/cardai-dev-weekly-auto-v2/',
        ),
      );
      await tester.ensureVisible(weekly);
      await tester.tap(weekly);
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<Semantics>(
              find.ancestor(of: weekly, matching: find.byType(Semantics)).first,
            )
            .properties
            .selected,
        isTrue,
      );
      final retry = find.byKey(const Key('subscription-products-retry'));
      await tester.ensureVisible(retry);
      server.pagePublished = true;
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(find.text('Monthly'), findsOneWidget);
      expect(billing.launched, isNull);
      await tester.pumpWidget(const SizedBox());
      owned = [purchase(PurchaseStatus.restored)];
      server.premium = true;
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: StartupSubscriptionGate(
              source: 'cold_start',
              home: Text('Home ready'),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Home ready'), findsOneWidget);
      expect(find.byType(SubscriptionPage), findsNothing);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  for (final premiumOnRecheck in [false, true]) {
    testWidgets(
      'the offline startup Page restores the live offer or returns a verified subscriber to Home: premium=$premiumOnRecheck',
      (tester) async {
        usePhoneScreen(tester);
        await tester.runAsync(() => container.read(playPolicyProvider.future));
        server.policyUnavailable = true;
        container.invalidate(playPolicyProvider);
        final router = GoRouter(
          routes: [
            GoRoute(
              path: '/',
              builder: (_, _) => const StartupSubscriptionGate(
                source: 'onboarding',
                home: Text('Home ready'),
              ),
            ),
            GoRoute(path: '/home', builder: (_, _) => const Text('Home ready')),
          ],
        );
        addTearDown(router.dispose);
        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp.router(routerConfig: router),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Weekly'), findsOneWidget);
        expect(find.text('Yearly'), findsOneWidget);
        expect(find.text('Lifetime'), findsOneWidget);
        expect(find.text('Price unavailable'), findsNWidgets(3));
        expect(find.text('Restore'), findsOneWidget);
        expect(
          tester
              .widget<FilledButton>(
                find.byKey(const Key('subscription-purchase-button')),
              )
              .onPressed,
          isNull,
        );
        expect(container.read(subscriptionPageEntryVisibleProvider), isTrue);
        expect(
          container.read(subscriptionAccessPolicyProvider).playMetered,
          isNull,
        );
        expect(
          container.read(subscriptionAccessPolicyProvider).playSales,
          isFalse,
        );
        expect(billing.queried, isEmpty);

        server.policyUnavailable = false;
        owned = premiumOnRecheck ? [purchase(PurchaseStatus.restored)] : [];
        server.premium = premiumOnRecheck;
        await tester.pump(const Duration(seconds: 15));
        await tester.pumpAndSettle();
        if (!premiumOnRecheck) {
          expect(find.text('Monthly'), findsOneWidget);
          await tester.tap(find.byTooltip('Close'));
          await tester.pumpAndSettle();
        }
        expect(find.text('Home ready'), findsOneWidget);
        expect(find.byType(SubscriptionPage), findsNothing);
        expect(billing.launched, isNull);
        if (premiumOnRecheck) await tester.pump(const Duration(seconds: 3));
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );
  }

  test(
    'offline display honors subscription expiry, verified revocation and legacy status without granting a sales or quota policy',
    () async {
      owned = [purchase(PurchaseStatus.restored)];
      server.premium = true;
      await controller();
      Future<PlayPolicy> coldStartOffline() {
        server.policyUnavailable = true;
        return container.refresh(playPolicyProvider.future);
      }

      // A verified one-time purchase has no expiry. A renewed subscription does.
      for (final expiry in [
        null,
        DateTime.now().add(const Duration(days: 3)),
      ]) {
        server.policyUnavailable = false;
        server.expires = expiry?.toUtc().toIso8601String();
        await container.refresh(playPolicyProvider.future);
        final offline = await coldStartOffline();
        expect(offline.entitlementState, AppPremiumState.premium);
        expect(offline.showSubscriptionOffer, isFalse);
        expect(offline.sales, isFalse);
        expect(offline.metered, isNull);
      }
      server.policyUnavailable = false;
      server.expires = DateTime.now()
          .subtract(const Duration(seconds: 1))
          .toUtc()
          .toIso8601String();
      await container.refresh(playPolicyProvider.future);
      expect(
        (await coldStartOffline()).entitlementState,
        AppPremiumState.unknown,
      );
      server.policyUnavailable = false;
      server.expires = null;
      owned = [];
      server.premium = false;
      await container.refresh(playPolicyProvider.future);
      expect((await coldStartOffline()).showSubscriptionOffer, isTrue);
      server.policyUnavailable = false;
      server.legacyFree = true;
      await container.refresh(playPolicyProvider.future);
      expect((await coldStartOffline()).showSubscriptionOffer, isFalse);
    },
  );

  test(
    'foreground verification keeps the current subscriber visible until Play answers',
    () async {
      owned = [purchase(PurchaseStatus.restored)];
      final play = await controller();
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
      final refresh = play.refresh(verify: true);
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
      await refresh;
      owned = [];
      await play.refresh(verify: true);
      expect(
        container.read(playPolicyProvider).current?.entitlementState,
        AppPremiumState.free,
      );
    },
  );

  test(
    'a successful empty Play query overrides the last paid inventory even during an API outage',
    () async {
      owned = [purchase(PurchaseStatus.restored)];
      final play = await controller();
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
      server.policyUnavailable = true;
      await play.refresh();
      expect(
        container.read(playPolicyProvider).current?.entitlementState,
        AppPremiumState.premium,
      );
      owned = [];
      await play.refresh();
      expect(container.read(playPolicyProvider).hasError, isTrue);
      expect(container.read(playPolicyProvider).current, isNull);
      server.policyUnavailable = false;
      await play.refresh();
      expect(
        container.read(playPolicyProvider).current?.entitlementState,
        AppPremiumState.free,
      );
    },
  );

  test(
    'a verified subscriber can change app identity during an API outage only with the same Play purchases',
    () async {
      final auth = container.read(authControllerProvider.notifier) as _Auth;
      auth.use('first', OwnerType.anonymous);
      owned = [purchase(PurchaseStatus.restored)];
      await controller();
      server.policyUnavailable = true;
      auth.use('second');
      final offline = await container.read(playPolicyProvider.future);
      expect(offline.entitlementState, AppPremiumState.premium);
      expect(offline.metered, isNull);
      owned = [];
      await container.read(playPolicyProvider.notifier).refresh();
      expect(container.read(playPolicyProvider).current, isNull);
    },
  );

  test(
    'legacy-free features survive an unavailable store without presenting a paid subscription',
    () async {
      server.legacyFree = true;
      storeAvailable = false;
      final play = await controller();
      expect(
        container.read(subscriptionAccessPolicyProvider).hasFreePremiumFeatures,
        isTrue,
      );
      expect(
        container.read(playPolicyProvider).current?.entitlementState,
        AppPremiumState.unknown,
      );
      expect(await play.restore(), contains('Unable to sync'));
    },
  );

  test(
    'a failed billing query reports unknown and never submits an empty inventory',
    () async {
      owned = [purchase(PurchaseStatus.restored)];
      final play = await controller();
      expect(server.grants['Bearer first'], isTrue);
      final revision = server.revisions['Bearer first'];
      storeAvailable = false;
      await play.refresh();
      expect(container.read(playPolicyProvider).current, isNull);
      expect(await play.restore(), contains('Unable to sync'));
      expect(server.revisions['Bearer first'], revision);
    },
  );

  test(
    'no prior owner or authorization failure can supply an offline offer',
    () async {
      final play = await controller();
      server.policyDenial = 403;
      await play.refresh();
      expect(container.read(subscriptionPageEntryVisibleProvider), isFalse);
      server.policyDenial = null;
      server.policyUnavailable = true;
      (container.read(authControllerProvider.notifier) as _Auth).use('second');
      await expectLater(
        container.read(playPolicyProvider.future),
        throwsA(isA<DioException>()),
      );
      expect(container.read(subscriptionPageEntryVisibleProvider), isFalse);
      expect(
        await container
            .read(subscriptionControllerProvider.notifier)
            .refreshEntitlement(),
        AppPremiumState.unknown,
      );
    },
  );

  test(
    'switching accounts hides the prior offer until the next account resolves its own policy',
    () async {
      await controller();
      container.listen(subscriptionPageEntryVisibleProvider, (_, _) {});
      final page = playDisplayConfigProvider(SubscriptionPageType.page);
      await container.read(page.future);
      server.pagePublished = false;
      (container.read(authControllerProvider.notifier) as _Auth).use('second');
      expect(container.read(subscriptionPageEntryVisibleProvider), isFalse);
      server.secondOwner.complete();
      expect(
        await container.read(page.future),
        playFallbackConfig(AppEnvironment.test),
      );
      expect(container.read(subscriptionPageEntryVisibleProvider), isTrue);
    },
  );

  for (final placement in SubscriptionPageType.values) {
    test(
      'Play trial switch uses only the current account offer on its own base plan: $placement',
      () async {
        final play = await controller();
        SubscriptionOfferDetailsWrapper quote(
          String base,
          String? id, {
          bool free = false,
        }) => SubscriptionOfferDetailsWrapper(
          basePlanId: base,
          offerId: id,
          offerIdToken: 'token-$base-$id',
          offerTags: [],
          pricingPhases: [
            if (id != null)
              PricingPhaseWrapper(
                billingCycleCount: placement == SubscriptionPageType.modal
                    ? 0
                    : 1,
                billingPeriod: 'P3D',
                formattedPrice: free ? 'Free' : r'$0.99',
                priceAmountMicros: free ? 0 : 990000,
                priceCurrencyCode: 'USD',
                recurrenceMode: placement == SubscriptionPageType.modal
                    ? RecurrenceMode.nonRecurring
                    : RecurrenceMode.finiteRecurring,
              ),
            const PricingPhaseWrapper(
              billingCycleCount: 0,
              billingPeriod: 'P1W',
              formattedPrice: r'$4.99',
              priceAmountMicros: 4990000,
              priceCurrencyCode: 'USD',
              recurrenceMode: RecurrenceMode.infiniteRecurring,
            ),
          ],
        );
        billing.storeOffers = [
          quote('weekly', null),
          quote('weekly', 'trial', free: true),
          quote('weekly', 'discount'),
          quote('weekly-plus', null),
          quote('weekly-plus', 'trial', free: true),
        ];
        final sku = {
          ...displayCopyDto(),
          'product_type': 'subscription',
          'price_mode': 'actual',
          'is_default': true,
        };
        void configure(
          String source,
          String target, {
          bool secondTrial = false,
        }) {
          server.editorConfig = {
            'title': 'Premium',
            'plans': [
              for (final id in [
                source,
                target,
                'weekly-plus/',
                if (secondTrial) 'weekly-plus/trial',
              ])
                {
                  'product_id': 'premium',
                  'base_plan_id': id.split('/')[0],
                  'offer_id': id.split('/')[1],
                  'label': 'Premium',
                  'is_default': id == source,
                },
            ],
            'display': {
              ...displayDto(),
              'page_type': placement.name,
              'trial_enabled': true,
              'trial_toggle_text': 'Try free',
              'skus': [
                {
                  ...sku,
                  'product_id': 'premium/$source',
                  'trial': {
                    ...displayCopyDto(),
                    'product_id': 'premium/$target',
                  },
                },
                {
                  ...sku,
                  'is_default': false,
                  'product_id': 'premium/weekly-plus/',
                  if (secondTrial)
                    'trial': {
                      ...displayCopyDto(),
                      'product_id': 'premium/weekly-plus/trial',
                    },
                },
              ],
            },
          };
        }

        final display = container.read(playSubscriptionDisplayFactoryProvider)(
          placement,
        );
        addTearDown(display.dispose);
        configure('weekly/discount', 'weekly/trial');
        await display.load();
        expect(display.showTrialSwitch, isFalse);
        configure('weekly/', 'weekly-plus/trial');
        await display.load(refreshConfig: true);
        expect(display.showTrialSwitch, isFalse);
        configure('weekly/', 'weekly/discount');
        await display.load(refreshConfig: true);
        display.toggleTrial(true);
        expect(display.trialOn, isTrue);
        expect(
          display.canPurchase,
          isFalse,
          reason: 'A paid discount cannot fulfill a displayed free trial.',
        );
        expect(await display.confirmPurchase(), isNull);
        configure('weekly/', 'weekly/trial');
        await display.load(refreshConfig: true);
        expect(display.showTrialSwitch, isTrue);
        expect(
          display.trialOn,
          isFalse,
          reason: 'A replacement offer requires a new selection.',
        );
        display.toggleTrial(true);
        display.select('premium/weekly-plus/');
        await display.load(refreshConfig: true);
        expect(display.selectedCard?.product.id, 'premium/weekly-plus/');
        expect(
          display.trialOn,
          isTrue,
          reason:
              'Selecting an unrelated plan keeps the original trial slot on after resume.',
        );
        display.select('premium/weekly/');
        final selected =
            (await display.confirmPurchase())!.storeData as PlayChoice;
        expect(selected.terms, contains('Free for 3 days'));
        expect(await play.buy(placement, selected), isTrue);
        expect(billing.launched?.offerToken, 'token-weekly-trial');
        billing.storeOffers!.removeWhere(
          (o) => o.basePlanId == 'weekly' && o.offerId == 'trial',
        );
        billing.launched = null;
        expect(await play.buy(placement, selected), isFalse);
        expect(billing.launched, isNull);
        expect(await display.confirmPurchase(), isNull);
        expect(display.trialOn, isTrue);
        display.toggleTrial(false);
        expect(display.showTrialSwitch, isTrue);
        expect(display.selectedCard?.product.id, 'premium/weekly/');
        final hold = billing.holdNextQuote = Completer<void>();
        final pendingTrial = display.toggleTrial(true);
        await pumpEventQueue();
        expect(billing.holdNextQuote, isNull);
        expect(display.canPurchase, isFalse);
        await display.toggleTrial(false);
        hold.complete();
        await pendingTrial;
        expect(display.trialOn, isFalse);
        expect(display.selectedCard?.product.id, 'premium/weekly/');
        billing.storeOffers = [quote('weekly', 'trial', free: true)];
        await display.toggleTrial(true);
        expect(
          display.selectedCard?.product.id,
          'premium/weekly/trial',
          reason: 'A newly eligible trial includes its own renewal price.',
        );
        expect(display.showOfflineFallback, isFalse);
        expect(display.canPurchase, isTrue);
        final trialOnly =
            display.selectedCard!.product.product.storeData as PlayChoice;
        expect(await play.buy(placement, trialOnly), isTrue);
        expect(billing.launched?.offerToken, 'token-weekly-trial');
        display.toggleTrial(false);
        expect(display.canPurchase, isFalse);
        billing.storeOffers = [
          quote('weekly', null),
          quote('weekly-plus', null),
          quote('weekly-plus', 'trial', free: true),
        ];
        configure('weekly/', 'weekly/trial', secondTrial: true);
        await display.load(refreshConfig: true);
        display.toggleTrial(true);
        expect(
          display.selectedCard?.product.id,
          'premium/weekly-plus/trial',
          reason: 'As on iOS, prefer an available trial over an unquoted slot.',
        );
        server.pagePublished = server.modalPublished = false;
        await display.load(refreshConfig: true);
        expect(display.showTrialSwitch, isFalse);
        expect(display.trialOn, isFalse);
      },
    );
  }

  test(
    'Play charges only after reconfirming the current account offer and price',
    () async {
      final play = await controller();
      final displayed = (await play.choices(
        SubscriptionPageType.page,
      )).choices.single;
      billing.micros = 5990000;
      expect(await play.buy(SubscriptionPageType.page, displayed), isFalse);
      expect(billing.launched, isNull);
      final fresh = (await play.choices(
        SubscriptionPageType.page,
      )).choices.single;
      billing.offer = null;
      expect(await play.buy(SubscriptionPageType.page, fresh), isFalse);
      billing.offer = 'welcome';
      expect(await play.buy(SubscriptionPageType.page, fresh), isTrue);
      expect(billing.launched?.offerToken, 'token-monthly-5990000');
      expect(billing.launched?.applicationUserName, 'owner-ref');
    },
  );
  for (final ownerType in OwnerType.values) {
    test(
      'a ${ownerType.name} session gets Premium only after Play verification on purchase and Restore',
      () async {
        (container.read(authControllerProvider.notifier) as _Auth).use(
          'first',
          ownerType,
        );
        final play = await controller();
        const placement = SubscriptionPageType.page;
        final choice = (await play.choices(placement)).choices.single;
        expect(await play.buy(placement, choice), isTrue);
        expect(billing.launched?.applicationUserName, 'owner-ref');
        expect(container.read(playPolicyProvider).current?.premium, isFalse);

        final confirmed = play.events.first;
        owned = [purchase(PurchaseStatus.purchased)];
        billing.events.add([purchase(PurchaseStatus.purchased)]);
        expect(await confirmed, 'Premium is active');
        expect(container.read(playPolicyProvider).current?.premium, isTrue);
        owned = [purchase(PurchaseStatus.restored)];
        expect(await play.restore(), 'Premium is active');
        expect(server.verifications, 2);
      },
    );
  }
  test(
    'a newer empty Play inventory supersedes an in-flight paid snapshot',
    () async {
      final play = await controller();
      final result = play.events.first;
      final hold = holdInventory = Completer<void>();
      owned = [purchase(PurchaseStatus.purchased)];
      billing.events.add(owned);
      await pumpEventQueue();
      expect(holdInventory, isNull);
      owned = [];
      final resume = play.refresh(verify: true);
      hold.complete();
      await resume;
      expect(server.verifications, 1);
      expect(await result, 'Purchase synced');
      expect(container.read(playPolicyProvider).current?.premium, isFalse);
    },
  );

  test(
    'an unverifiable Play purchase grants no access on purchase or restore',
    () async {
      final play = await controller();
      server.verifyDenial = 'GOOGLE_PLAY_BUILD_UNVERIFIED';
      final result = play.events.first;
      owned = [purchase(PurchaseStatus.purchased)];
      billing.events.add([purchase(PurchaseStatus.purchased)]);
      expect(await result, contains('syncing'));
      owned = [purchase(PurchaseStatus.restored)];
      expect(await play.restore(), contains('could not verify'));
      expect(container.read(playPolicyProvider).hasError, isTrue);
      expect(container.read(playPolicyProvider).current, isNull);
      server.verifyDenial = null;
      expect(await play.restore(), 'Premium is active');
      expect(billing.launched, isNull);
    },
  );

  for (final placement in SubscriptionPageType.values) {
    test(
      'a transient catalog error keeps the published $placement cards across refresh and reopen',
      () async {
        await controller();
        final factory = container.read(playSubscriptionDisplayFactoryProvider);
        final display = factory(placement);
        addTearDown(display.dispose);
        await display.load();
        expect(display.selectedCard?.copy.name, 'Monthly');
        final snapshots = <List<String>>[];
        display.addListener(
          () => snapshots.add([
            for (final sku
                in display.config?.skus ?? <SubscriptionDisplaySku>[])
              sku.copy.name,
          ]),
        );
        server.unavailablePlacement = placement.name;
        await display.load(refreshConfig: true);
        expect(snapshots, everyElement(['Monthly']));
        expect(display.selectedCard?.copy.name, 'Monthly');
        final reopened = factory(placement);
        addTearDown(reopened.dispose);
        await reopened.load();
        expect(reopened.selectedCard?.copy.name, 'Monthly');
        billing.basePlans = [];
        await reopened.load(refreshConfig: true);
        expect(reopened.showOfflineFallback, isTrue);
        expect(reopened.selectedSku?.copy.name, 'Monthly');
        expect(reopened.canPurchase, isFalse);
        server.unavailablePlacement = null;
        server.pagePublished = server.modalPublished = false;
        await reopened.load(refreshConfig: true);
        expect(reopened.config?.isLocalFallback, isTrue);
        expect(reopened.selectedSku?.copy.name, 'Yearly');
      },
    );
  }

  test(
    'Android commits a placement change together with its quotes and ignores the late response',
    () async {
      await controller();
      final display = container.read(playSubscriptionDisplayFactoryProvider)(
        SubscriptionPageType.page,
      );
      addTearDown(display.dispose);
      await display.load();
      final hold = billing.holdNextQuote = Completer<void>();
      server.pagePublished = false;
      final stale = display.load(refreshConfig: true);
      await pumpEventQueue();
      expect(billing.holdNextQuote, isNull);
      expect(display.selectedCard?.copy.name, 'Monthly');
      server.pagePublished = true;
      await display.load(refreshConfig: true);
      hold.complete();
      await stale;
      expect(display.selectedCard?.copy.name, 'Monthly');
      expect(display.config?.isLocalFallback, isFalse);
    },
  );

  test(
    'a cached Android Page cannot seed another placement or another account',
    () async {
      await controller();
      final first = container.read(playSubscriptionDisplayFactoryProvider);
      final page = first(SubscriptionPageType.page);
      addTearDown(page.dispose);
      await page.load();
      expect(page.selectedCard?.copy.name, 'Monthly');
      server.unavailablePlacement = 'modal';
      final modal = first(SubscriptionPageType.modal);
      addTearDown(modal.dispose);
      await modal.load();
      expect(modal.config?.isLocalFallback, isTrue);
      (container.read(authControllerProvider.notifier) as _Auth).use('second');
      server.secondOwner.complete();
      await container.read(playPolicyProvider.future);
      server.unavailablePlacement = 'page';
      final other = container.read(playSubscriptionDisplayFactoryProvider)(
        SubscriptionPageType.page,
      );
      addTearDown(other.dispose);
      await other.load();
      expect(other.config?.isLocalFallback, isTrue);
      expect(other.config?.skus.map((s) => s.copy.name), [
        'Weekly',
        'Yearly',
        'Lifetime',
      ]);
    },
  );

  testWidgets(
    'Android legacy-free users can search and collect a card from an empty folder without subscribing',
    (tester) async {
      server.legacyFree = true;
      server.verifiedBuild = 243;
      await tester.runAsync(controller);
      final router = await openRoute(tester, '/collection');
      final collection = container.read(collectionControllerProvider.notifier);
      expect(await collection.selectFolder('empty'), isTrue);
      await tester.pumpAndSettle();

      expect(find.text('Start your portfolio'), findsOneWidget);
      expect(
        find.byKey(const Key('collection-premium-top-entry')),
        findsNothing,
      );
      await tester.tap(find.text('SEARCH A CARD'));
      await tester.pumpAndSettle();
      expect(router.routeInformationProvider.value.uri.path, '/search');

      await tester.tap(find.text('Squirtle').first);
      await tester.pumpAndSettle();
      final add = find.byKey(
        const Key('card-detail-add-to-portfolio-squirtle'),
      );
      await tester.ensureVisible(add);
      await tester.tap(add);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('card-detail-item-submit')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('card-detail-add-item-sheet')), findsNothing);
      expect(
        container
            .read(cardDetailControllerProvider('squirtle'))
            .detail
            .isCollected,
        isTrue,
      );
      expect(container.read(playPolicyProvider).current?.premium, isFalse);
      expect(find.byType(KandoCenteredSuccessToast), findsOneWidget);
      await tester.pump(kandoCenteredSuccessToastDuration);
      await tester.pumpAndSettle();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  for (final ownerType in OwnerType.values) {
    testWidgets(
      'legacy $ownerType can subscribe voluntarily from Profile and restore without losing free features',
      (tester) async {
        (container.read(authControllerProvider.notifier) as _Auth).use(
          'first',
          ownerType,
        );
        server.legacyFree = true;
        server.verifiedBuild = 235;
        final router = await openRoute(tester);
        expect(
          container
              .read(subscriptionAccessPolicyProvider)
              .hasFreePremiumFeatures,
          isTrue,
        );
        expect(find.byKey(const Key('profile-upgrade-banner')), findsNothing);
        expect(find.text('Restore'), findsOneWidget);
        await tester.tap(find.byKey(const Key('profile-premium-top-entry')));
        await tester.pumpAndSettle();
        expect(find.text('Monthly'), findsOneWidget);
        expect(
          find.textContaining('Your existing free features stay available'),
          findsNothing,
        );
        final checkout = find.byKey(const Key('subscription-purchase-button'));
        await tester.ensureVisible(checkout);
        await tester.tap(checkout);
        for (var i = 0; i < 10 && billing.launched == null; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(billing.launched?.applicationUserName, 'owner-ref');
        expect(container.read(playPolicyProvider).current?.premium, isFalse);
        owned = [purchase(PurchaseStatus.purchased)];
        billing.events.add([purchase(PurchaseStatus.purchased)]);
        await tester.pumpAndSettle();
        expect(container.read(playPolicyProvider).current?.premium, isTrue);
        router.go('/profile');
        await tester.pumpAndSettle();
        expect(
          find.byKey(const Key('profile-premium-top-entry')),
          findsNothing,
        );
        owned = [purchase(PurchaseStatus.restored)];
        await tester.tap(find.text('Restore'));
        await tester.pumpAndSettle();
        expect(find.text('Premium restored'), findsOneWidget);
        expect(server.verifications, 2);
        await tester.pump(const Duration(seconds: 3));
      },
      variant: TargetPlatformVariant.only(TargetPlatform.android),
    );
  }

  testWidgets(
    'pulling Home refreshes expired Android membership as well as portfolio data',
    (tester) async {
      server.verifiedBuild = 244;
      owned = [purchase(PurchaseStatus.restored)];
      await openRoute(tester, '/home');
      final crown = find.byKey(const Key('home-premium-top-entry'));
      expect(container.read(subscriptionControllerProvider).isPro, isTrue);
      expect(crown, findsNothing);

      owned = [];
      await tester.drag(
        find.byKey(const Key('home-normal-content')),
        const Offset(0, 450),
      );
      await tester.pumpAndSettle();
      expect(crown, findsOneWidget);
      expect(container.read(subscriptionControllerProvider).isPro, isFalse);
      await tester.tap(find.byKey(const Key('home-performance-tab')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('home-performance-locked')), findsOneWidget);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'empty Restore on build 244 stays unsubscribed after reload, logout and email login',
    (tester) async {
      server.verifiedBuild = 244;
      owned = [purchase(PurchaseStatus.restored)];
      final router = await openRoute(tester);
      final banner = find.byKey(const Key('profile-upgrade-banner'));
      expect(container.read(subscriptionControllerProvider).isPro, isTrue);
      expect(banner, findsNothing);
      owned = [];
      await tester.tap(find.text('Restore'));
      await tester.pumpAndSettle();
      expect(find.text('No subscription found'), findsOneWidget);
      expect(banner, findsOneWidget);
      await tester.pump(const Duration(seconds: 4));
      router.go('/home');
      await tester.pumpAndSettle();
      final auth = container.read(authControllerProvider.notifier) as _Auth;
      for (final action in <void Function()>[
        () => container.invalidate(playPolicyProvider),
        () => auth.use('guest', OwnerType.anonymous),
        () => auth.use('first'),
      ]) {
        action();
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('home-premium-top-entry')), findsOneWidget);
        expect(container.read(subscriptionControllerProvider).isPro, isFalse);
        expect(
          container
              .read(subscriptionAccessPolicyProvider)
              .hasFreePremiumFeatures,
          isFalse,
        );
      }
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'Android Profile keeps Restore as the only subscription row for Premium users',
    (tester) async {
      owned = [purchase(PurchaseStatus.restored)];
      server.premium = true;
      await openRoute(tester);
      final labels = tester
          .widgetList<Text>(find.byType(Text))
          .map((text) => text.data);
      expect(
        labels
            .skipWhile((label) => label != 'SUBSCRIBE')
            .skip(1)
            .takeWhile((label) => label != 'SUPPORT'),
        ['Restore'],
      );

      owned = [purchase(PurchaseStatus.restored)];
      await tester.tap(find.text('Restore'));
      await tester.pumpAndSettle();
      expect(server.verifications, 2);
      expect(find.text('Premium restored'), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  testWidgets(
    'manual Android restore reports a rejected purchase once on the paywall',
    (tester) async {
      await openRoute(tester, '/subscription');
      owned = [purchase(PurchaseStatus.restored)];
      server.verifyDenial = 'GOOGLE_PLAY_BUILD_UNVERIFIED';
      await tester.tap(find.text('Restore'));
      await tester.pumpAndSettle();
      expect(find.text('Restore failed'), findsOneWidget);
      await tester.pump(const Duration(seconds: 5));
      expect(container.read(playPolicyProvider).hasError, isTrue);
      expect(container.read(playPolicyProvider).current, isNull);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );

  test(
    'a guest purchase follows the billing account through email login, logout and a Play account switch',
    () async {
      final auth = container.read(authControllerProvider.notifier) as _Auth;
      auth.use('first', OwnerType.anonymous);
      owned = [purchase(PurchaseStatus.restored)];
      server.premium = true;
      final play = await controller();
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
      server.secondOwner.complete();
      auth.use('second');
      expect((await container.read(playPolicyProvider.future)).premium, isTrue);
      auth.use('first', OwnerType.anonymous);
      expect((await container.read(playPolicyProvider.future)).premium, isTrue);
      owned = [];
      await play.refresh();
      expect(container.read(playPolicyProvider).current?.premium, isFalse);
      owned = [purchase(PurchaseStatus.restored)];
      await play.refresh();
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
    },
  );

  test(
    'pending payments stay free and an empty Play account cannot inherit a restored purchase',
    () async {
      final play = await controller();
      final pending = play.events.first;
      billing.events.add([purchase(PurchaseStatus.pending)]);
      expect(await pending, 'Payment pending');
      expect(server.verifications, 0);
      expect(container.read(playPolicyProvider).current?.premium, isFalse);
      owned = [purchase(PurchaseStatus.restored)];
      expect(await play.restore(), 'Premium is active');
      expect(server.verifications, 1);
      expect(container.read(playPolicyProvider).current?.premium, isTrue);
      owned = [];
      (container.read(authControllerProvider.notifier) as _Auth).use('second');
      expect(container.read(playPolicyProvider).current?.premium, isNot(true));
      server.secondOwner.complete();
      expect(
        (await container.read(playPolicyProvider.future)).premium,
        isFalse,
      );
    },
  );
  test(
    'switching away from a free-launch account waits for the new scan and Performance policy',
    () async {
      server.metered = false;
      await controller();
      expect(
        container.read(subscriptionAccessPolicyProvider).hasFreePremiumFeatures,
        isTrue,
      );
      server.metered = true;
      (container.read(authControllerProvider.notifier) as _Auth).use('second');
      expect(
        container.read(subscriptionAccessPolicyProvider).hasFreePremiumFeatures,
        isFalse,
      );
      server.secondOwner.complete();
      await container.read(playPolicyProvider.future);
      expect(
        container.read(subscriptionAccessPolicyProvider).hasFreePremiumFeatures,
        isFalse,
      );
      expect(container.read(subscriptionPageEntryVisibleProvider), isTrue);
    },
  );

  test(
    'an unavailable Play policy keeps restricted actions unknown until the server recovers',
    () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      server.policyUnavailable = true;
      await expectLater(
        container.read(playPolicyProvider.future),
        throwsA(isA<DioException>()),
      );
      expect(
        container.read(subscriptionAccessPolicyProvider).hasFreePremiumFeatures,
        isFalse,
      );
      expect(container.read(subscriptionPageEntryVisibleProvider), isFalse);
      final subscriptions = container.read(
        subscriptionControllerProvider.notifier,
      );
      expect(await subscriptions.refreshEntitlement(), AppPremiumState.unknown);
      server.policyUnavailable = false;
      expect(await subscriptions.refreshEntitlement(), AppPremiumState.free);
      expect(container.read(subscriptionPageEntryVisibleProvider), isTrue);
    },
  );

  test(
    'a free-launch installation keeps its features and the Android login path',
    () async {
      server.metered = false;
      server.sales = false;
      await controller();
      final policy = container.read(subscriptionAccessPolicyProvider);
      expect(policy.hasFreePremiumFeatures, isTrue);
      expect(policy.usesAppleSubscription, isFalse);
      expect(policy.playSales, isFalse);
    },
  );
  test(
    'a slow pre-purchase claim cannot hide a new beta charge until the next resume',
    () async {
      server.report = true;
      server.acknowledgeFailed = true;
      server.receipt.addAll({
        'scope': 'development:google_play:com.kando.kandoApp.beta:test',
        'product_id': 'cardai.dev',
        'event_name': 'weekly_Google_Test',
      });
      final hold = server.holdEmptyClaim = Completer<void>();
      final play = await controller();
      await pumpEventQueue();
      expect(server.holdEmptyClaim, isNull);
      final result = play.events.first;
      owned = [purchase(PurchaseStatus.purchased)];
      billing.events.add(owned);
      expect(await result, 'Premium is active');
      expect(
        sink.sent,
        isEmpty,
        reason: 'Attribution must not block checkout.',
      );
      hold.complete();
      await pumpEventQueue();
      expect(sink.sent, hasLength(1));
      expect(sink.sent.single.singularEventName, 'weekly_Google_Test');
      expect(sink.sent.single.value, 4.99);
      expect(sink.sent.single.currency, 'USD');
      expect(server.acknowledgements, 1);
    },
  );
  test(
    'retrying a lost handoff acknowledgment never sends a second Singular charge',
    () async {
      server.report = true;
      final play = await controller();
      await server.firstHandoff.future.timeout(const Duration(seconds: 3));
      for (var i = 0; i < 30 && server.acknowledgements < 2; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
        await play.refresh();
      }
      expect(server.acknowledgements, greaterThanOrEqualTo(2));
      expect(sink.sent.map((r) => r.transactionId), [
        'production:google_play:com.example.cards/GPA.first',
      ]);
      expect(sink.sent.single.value, 4.99);
    },
  );
}
