import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:kando_app/app/router.dart';
import 'package:kando_app/app/theme.dart';
import 'package:kando_app/features/home/home_controller.dart';
import 'package:kando_app/features/profile/profile_page.dart';
import 'package:kando_app/features/scan/scan_permissions.dart';
import 'package:kando_app/features/subscription/subscription_page.dart';
import 'package:kando_app/features/subscription/startup_subscription_gate.dart';
import 'package:kando_app/features/subscription/scan_quota_controller.dart';
import 'package:kando_app/features/auth/auth_controller.dart';
import 'package:kando_app/features/auth/auth_models.dart';
import 'package:kando_app/features/subscription/google_play_controller.dart';
import 'package:kando_app/features/subscription/subscription_display_config.dart';
import 'package:kando_app/features/subscription/subscription_navigation.dart';
import 'package:kando_app/features/subscription/subscription_controller.dart';
import 'package:kando_app/features/subscription/subscription_entitlement_cache.dart';
import 'package:kando_app/features/subscription/subscription_revenue_reporter.dart';
import 'package:kando_app/shared/platform/app_commercial_policy.dart';
import 'package:kando_app/shared/portfolio/portfolio_api_client.dart';
import 'package:kando_app/shared/portfolio/portfolio_providers.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/home_fixture_asset_bundle.dart';
import 'support/in_memory_auth_storage.dart';
import 'support/mock_home_repository.dart';

AuthSession _user(String id) => AuthSession(
  ownerType: OwnerType.user,
  platform: AppPlatform.android,
  userId: id,
  dataSpaceId: id,
  accessToken: id,
  refreshToken: 'refresh-$id',
);

class _Auth extends AuthController {
  @override
  AuthState build() => AuthState.ready(session: _user('first'));
  void use(String id) => state = AuthState.ready(session: _user(id));
  @override
  Future<void> retryStartup() async {} // Refreshing Profile keeps the same signed-in owner.
}

class _Billing extends InAppPurchasePlatform {
  final events = StreamController<List<PurchaseDetails>>.broadcast();
  int micros = 4990000;
  String? offer = 'welcome';
  List<String> basePlans = ['monthly'];
  GooglePlayPurchaseParam? launched;
  @override
  Stream<List<PurchaseDetails>> get purchaseStream => events.stream;
  @override
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids) async {
    final details = ProductDetailsWrapper(
      description: 'Premium',
      name: 'Premium',
      productId: 'premium',
      productType: ProductType.subs,
      title: 'Premium',
      subscriptionOfferDetails: [
        for (final basePlan in basePlans)
          SubscriptionOfferDetailsWrapper(
            basePlanId: basePlan,
            offerId: offer,
            offerIdToken: 'token-$micros',
            offerTags: [],
            pricingPhases: [
              PricingPhaseWrapper(
                billingCycleCount: 0,
                billingPeriod: 'P1M',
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
      productDetails: GooglePlayProductDetails.fromProductDetails(details),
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
  bool policyUnavailable = false;
  int performanceReads = 0;
  final catalogs = <String>[];
  final admitted = <Map<String, String>>[];
  int verifications = 0, acknowledgements = 0;
  final secondOwner = Completer<void>();
  final firstHandoff = Completer<void>();
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? body,
    Future<void>? cancel,
  ) async {
    final who = options.headers['Authorization'];
    Object? data;
    if (options.path == '/entitlements/google/play') {
      if (policyUnavailable) return ResponseBody.fromString('', 503);
      if (who == 'Bearer second') await secondOwner.future;
      data = {
        'access_policy': metered ? 'metered' : 'free_launch',
        'sales_available': sales,
        'account_ref': 'owner-ref',
        'premium': who == 'Bearer first' && premium,
        'package_name': 'com.example.cards',
        'singular_delivery': report,
      };
    } else if (options.path == '/portfolio/performance') {
      performanceReads++;
      expect(options.headers['X-Local-Premium-State'], isNull);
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
      if (placement == unavailablePlacement) {
        return ResponseBody.fromString('', 503);
      }
      final published = placement == 'modal' ? modalPublished : pagePublished;
      data = {
        'status': published ? 'configured' : 'unconfigured',
        'products': admitted,
        'config': !published
            ? null
            : {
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
    } else if (options.path.endsWith('/verify')) {
      verifications++;
      expect(who, 'Bearer first');
      expect(options.data['purchase_token'], 'verified-token');
      expect(options.headers['Idempotency-Key'], isNotEmpty);
      premium = true;
      data = {'premium': true, 'state': 'ACTIVE'};
    } else if (options.path.endsWith('/attribution')) {
      if (options.data['handed_off_order'] != null) {
        acknowledgements++;
        if (!firstHandoff.isCompleted) firstHandoff.complete();
        if (!acknowledgeFailed) {
          acknowledgeFailed = true;
          return ResponseBody.fromString('', 503);
        }
        data = {};
      } else {
        data = {
          'receipt': {
            'scope': 'production:google_play:com.example.cards',
            'order_id': 'GPA.first',
            'product_id': 'premium',
            'event_name': 'first_charge',
            'currency': 'USD',
            'amount_micros': '4990000',
          },
        };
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
  late ProviderContainer container;
  late _Billing billing;
  late _Server server;
  late _RevenueSink sink;
  late List<PurchaseDetails> owned;
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    billing = _Billing();
    server = _Server();
    sink = _RevenueSink();
    owned = [];
    final dio = Dio(BaseOptions(baseUrl: 'https://fixture.invalid/api/v1'))
      ..httpClientAdapter = server;
    container = ProviderContainer(
      retry: (_, _) => null,
      overrides: [
        authControllerProvider.overrideWith(_Auth.new),
        homeRepositoryProvider.overrideWithValue(const MockHomeRepository()),
        portfolioApiClientProvider.overrideWithValue(PortfolioApiClient(dio)),
        profileVersionProvider.overrideWith((_) async => '1.0.8'),
        scanQuotaControllerProvider.overrideWith(_ExhaustedQuota.new),
        scanPermissionGatewayProvider.overrideWithValue(_CameraPermission()),
        authStorageProvider.overrideWithValue(InMemoryAuthStorage()),
        playDioProvider.overrideWithValue(dio),
        playBillingProvider.overrideWithValue(billing),
        playOwnedPurchasesProvider.overrideWithValue(() async => owned),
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
          builder: (_, child) =>
              DefaultAssetBundle(bundle: homeFixtureAssetBundle, child: child!),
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
      server.premium = true;
      final refresh = container.read(playPolicyProvider.notifier).refresh();
      await tester.pumpAndSettle();
      await refresh;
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
  testWidgets(
    'a disabled placement still sells an admitted offer after three unavailable plans',
    (tester) async {
      server.pagePublished = false;
      for (final product in [
        'a-retired',
        'b-other-region',
        'c-unavailable',
        'premium',
      ]) {
        server.admitted.add({
          'product_id': product,
          'base_plan_id': 'monthly',
          'offer_id': 'welcome',
        });
      }
      billing.basePlans.addAll(['monthly-b', 'monthly-c', 'monthly-d']);
      for (final basePlan in billing.basePlans.skip(1)) {
        server.admitted.add({
          'product_id': 'premium',
          'base_plan_id': basePlan,
          'offer_id': 'welcome',
        });
      }
      final router = await openRoute(tester);
      router.go('/subscription');
      await tester.pumpAndSettle();
      expect(find.text('monthly'), findsOneWidget);
      expect(find.text('monthly-b'), findsOneWidget);
      expect(find.text('monthly-c'), findsOneWidget);
      expect(find.text('monthly-d'), findsNothing);
      expect(find.text('Price unavailable'), findsNothing);
      final checkout = find.byKey(const Key('subscription-purchase-button'));
      await tester.ensureVisible(checkout);
      expect(tester.widget<FilledButton>(checkout).onPressed, isNotNull);
      await tester.tap(checkout);
      for (var i = 0; i < 10 && billing.launched == null; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(billing.launched?.productDetails.id, 'premium');
      expect(billing.launched?.offerToken, 'token-${billing.micros}');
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

  testWidgets(
    'turning off sales preserves restore, the shared design and verified access, while disabling checkout',
    (tester) async {
      server.sales = false;
      final router = await openRoute(tester);
      expect(find.text('Restore'), findsOneWidget);
      router.go('/subscription?presentation=sheet');
      await tester.pumpAndSettle();
      expect(find.text('Choose Your Plan'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(
              find.byKey(const Key('subscription-purchase-button')),
            )
            .onPressed,
        isNull,
      );
      expect(billing.launched, isNull);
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
        const Key('subscription-offline-product-preview:weekly'),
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
      expect(await container.read(page.future), isNull);
      expect(container.read(subscriptionPageEntryVisibleProvider), isTrue);
    },
  );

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
      expect(billing.launched?.offerToken, 'token-5990000');
      expect(billing.launched?.applicationUserName, 'owner-ref');
    },
  );
  test(
    'pending payments stay free and an Android restore grants only the verified owner',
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
