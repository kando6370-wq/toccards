import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:uuid/uuid.dart';

import '../auth/android_play_integrity.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_repository.dart';
import '../auth/auth_session_interceptor.dart';
import '../../shared/api/app_http_transport.dart';
import '../auth/auth_models.dart';
import '../../shared/api/api_environment.dart';
import '../../shared/attribution/app_attribution.dart';
import 'subscription_display_config.dart';
import 'subscription_entitlement_cache.dart';
import 'subscription_revenue_reporter.dart';
import 'subscription_singular_events.dart';

class PlayPolicy {
  const PlayPolicy({
    this.metered,
    this.legacyFree = false,
    this.premium = false,
    this.sales = false,
    this.verifiedBuild,
    this.account,
    this.package,
    this.product,
    this.expires,
    this.renews,
    this.offlineEntitlement,
  });
  // Null until the server identifies this session's access policy.
  final bool? metered;
  final bool legacyFree, premium, sales;
  final int? verifiedBuild;
  final String? account, package, product, expires;
  final bool? renews;
  final VerifiedEntitlementCache? offlineEntitlement;

  AppPremiumState get entitlementState {
    final cached = offlineEntitlement;
    if (cached != null) return cached.effectiveState(DateTime.now());
    if (package == null) return AppPremiumState.unknown;
    if (premium &&
        expires != null &&
        !(DateTime.tryParse(expires!)?.isAfter(DateTime.now()) ?? false)) {
      return AppPremiumState.unknown;
    }
    return premium ? AppPremiumState.premium : AppPremiumState.free;
  }

  bool get showSubscriptionOffer =>
      !legacyFree && entitlementState == AppPremiumState.free;

  factory PlayPolicy.fromJson(Map<String, dynamic> data) => PlayPolicy(
    metered: switch (data['access_policy']) {
      'metered' => true,
      'free_launch' || 'legacy_free' => false,
      _ => throw const FormatException('Invalid Google Play access policy'),
    },
    legacyFree: data['access_policy'] == 'legacy_free',
    premium: data['premium'] == true,
    sales: data['sales_available'] == true,
    verifiedBuild: data['verified_build'] as int?,
    account: data['account_ref'] as String?,
    package: data['package_name'] as String?,
    product: data['product_id'] as String?,
    expires: data['expires_at'] as String?,
    renews: data['auto_renew'] as bool?,
  );
}

extension CurrentPlayPolicy on AsyncValue<PlayPolicy> {
  // Riverpod retains the previous value while it resolves the next signed-in account.
  PlayPolicy? get current => isLoading || hasError ? null : asData?.value;
}

typedef PlayCatalog = ({String title, List<PlayChoice> choices});

Map<String, dynamic> playFallbackConfig(AppEnvironment environment) {
  final prod = environment == AppEnvironment.production;
  return {
    'title': 'Premium',
    'fallback': true,
    'plans': [
      for (final period in ['weekly', 'yearly'])
        {
          'product_id': prod ? 'cardai.pro' : 'cardai.dev',
          'base_plan_id': prod
              ? 'cardai-$period'
              : 'cardai-dev-$period-auto-v2',
          'offer_id': '',
          'label': period == 'weekly' ? 'Weekly' : 'Yearly',
          'is_default': period == 'yearly',
        },
      {
        'product_id': prod ? 'cardai.lifetime' : 'cardaidev1.lifetime',
        'base_plan_id': '',
        'offer_id': 'lifetime',
        'label': 'Lifetime',
        'is_default': false,
      },
    ],
  };
}

String playDisplayId(Map plan) =>
    '${plan['product_id']}/${plan['base_plan_id']}/${plan['offer_id'] ?? ''}';

String _playRenewalLabel(String period) => switch (period) {
  'P1W' || 'P7D' => 'Weekly',
  'P1M' => 'Monthly',
  'P1Y' || 'P12M' => 'Yearly',
  _ => 'Every ${playPeriod(period)}',
};

class PlayChoice {
  PlayChoice(
    this.product,
    this.offer,
    this.label,
    this.isDefault, {
    this.buyOption,
  });
  final GooglePlayProductDetails product;
  final SubscriptionOfferDetailsWrapper? offer;
  final String? buyOption;
  final String label;
  final bool isDefault;
  String get key =>
      '${product.id}/${offer?.basePlanId ?? ''}/${buyOption ?? offer?.offerId ?? ''}';
  String get terms => offer == null
      ? '${product.price}, one-time purchase.'
      : offer!.pricingPhases
            .map((p) {
              final period = playPeriod(p.billingPeriod);
              if (p.recurrenceMode == RecurrenceMode.infiniteRecurring) {
                return '${p.formattedPrice} every $period until canceled';
              }
              if (p.priceAmountMicros == 0 && playPhaseCycles(p) == 1) {
                return 'Free for $period';
              }
              return '${p.formattedPrice} every $period for ${p.billingCycleCount} billing cycles';
            })
            .join(', then ');
  String get priceIdentity => offer == null
      ? '$key/${product.currencyCode}/${product.rawPrice}/${product.price}'
      : offer!.pricingPhases
            .map(
              (p) =>
                  '${p.priceCurrencyCode}/${p.priceAmountMicros}/${p.billingPeriod}/${p.billingCycleCount}/${p.recurrenceMode}/${p.formattedPrice}',
            )
            .join('|');
}

// Billing reports zero cycles for a non-recurring phase that applies once.
int playPhaseCycles(PricingPhaseWrapper phase) =>
    phase.recurrenceMode == RecurrenceMode.nonRecurring
    ? 1
    : phase.billingCycleCount;

String playPeriod(String iso) {
  final m = RegExp(r'^P(\d+)([DWMY])$').firstMatch(iso);
  if (m == null) return iso;
  final unit = const {
    'D': 'day',
    'W': 'week',
    'M': 'month',
    'Y': 'year',
  }[m[2]]!;
  return m[1] == '1' ? '1 $unit' : '${m[1]} ${unit}s';
}

// Purchase tokens and account bindings stay out of the in-app network inspector.
final playDioProvider = Provider<Dio>((ref) {
  final client = createAuthDio(transport: ref.watch(appHttpTransportProvider));
  client.interceptors.add(
    AuthSessionInterceptor(
      dio: client,
      storage: ref.watch(authStorageProvider),
    ),
  );
  ref.onDispose(client.close);
  return client;
});

final playBillingProvider = Provider<InAppPurchasePlatform>((ref) {
  InAppPurchaseAndroidPlatform.registerPlatform();
  return InAppPurchasePlatform.instance;
});
final playBoundEvidenceProvider = Provider(
  (ref) => const MethodChannelAndroidPlayIntegrity().boundEvidence,
);
final playOwnedPurchasesProvider =
    Provider<Future<List<PurchaseDetails>> Function()>((ref) {
      ref.watch(playBillingProvider);
      return () async {
        final addition =
            InAppPurchasePlatformAddition.instance
                as InAppPurchaseAndroidPlatformAddition;
        final owned = await addition.queryPastPurchases();
        if (owned.error != null) throw Exception('Google Play unavailable');
        return owned.pastPurchases;
      };
    });

final playSingularRevenueProvider = Provider<SubscriptionRevenueReporter>((
  ref,
) {
  final environment = AppConfig.environment;
  return SubscriptionRevenueReporter(
    storage: PreferencesSubscriptionRevenueStorage(
      keyPrefix: 'subscription.google_play.singular.${environment.name}',
    ),
    sink: SingularSubscriptionRevenueSink(
      ref.watch(appAttributionEventReporterProvider),
      environment,
    ),
  );
});

final playPolicyProvider = AsyncNotifierProvider<PlayController, PlayPolicy>(
  PlayController.new,
);

// Only display configuration is shared between entry points. Prices and offer
// eligibility still come from Play, including the final check before purchase.
final playDisplayConfigProvider =
    FutureProvider.family<Map<String, dynamic>?, SubscriptionPageType>((
      ref,
      placement,
    ) async {
      final policy = await ref.watch(playPolicyProvider.future);
      if (!ref.mounted ||
          (policy.legacyFree && !policy.sales) ||
          policy.premium ||
          policy.package == null) {
        return null;
      }
      return ref.read(playPolicyProvider.notifier)._displayConfig(placement);
    }, retry: (_, _) => null);

final playCatalogProvider = FutureProvider.autoDispose
    .family<PlayCatalog, SubscriptionPageType>((ref, placement) async {
      final play = ref.watch(playPolicyProvider.notifier);
      final config = await ref.watch(
        playDisplayConfigProvider(placement).future,
      );
      if (!ref.mounted) return (title: 'Premium', choices: <PlayChoice>[]);
      return play.choicesForConfig(config);
    }, retry: (_, _) => null);

class PlayController extends AsyncNotifier<PlayPolicy> {
  AuthSession? _session;
  StreamSubscription<List<PurchaseDetails>>? _purchases;
  Future<PlayPolicy>? _policyLoad;
  int? _inventoryRevision;
  List<String>? _verifiedTokens;
  final _events = StreamController<String>.broadcast();
  Stream<String> get events => _events.stream;
  int _generation = 0;
  late Future<PlayPolicy> _latestRefresh;
  String? _boundSession;
  Timer? _expiry;
  int? _reportingGeneration;
  bool _reportAgain = false;
  @override
  Future<PlayPolicy> build() async {
    final session = ref.watch(authControllerProvider.select((a) => a.session));
    final generation = ++_generation;
    _session = session;
    _policyLoad = null;
    _inventoryRevision = null;
    _verifiedTokens = null;
    _boundSession = null;
    ref.onDispose(() {
      _generation++;
      _expiry?.cancel();
      unawaited(_purchases?.cancel());
      _purchases = null;
    });
    if (kIsWeb ||
        defaultTargetPlatform != TargetPlatform.android ||
        session?.platform != AppPlatform.android) {
      return const PlayPolicy();
    }
    _latestRefresh = _queuePolicy(session!, generation);
    return _latestRefresh;
  }

  Future<PlayPolicy> _queuePolicy(
    AuthSession session,
    int generation, {
    bool verify = false,
  }) {
    final previous = _policyLoad;
    Future<PlayPolicy> load() async {
      if (previous != null) {
        try {
          await previous;
        } catch (_) {
          /* This call retries with a fresh store snapshot. */
        }
      }
      if (generation != _generation) return const PlayPolicy();
      return _loadSessionPolicy(session, generation, verify: verify);
    }

    final next = _policyLoad = load();
    return next.whenComplete(() {
      if (identical(_policyLoad, next)) _policyLoad = null;
    });
  }

  Future<List<String>> _ownedTokens() async {
    final items = await ref.read(playOwnedPurchasesProvider)();
    final tokens = <String>{};
    for (final item in items) {
      if (item.status != PurchaseStatus.purchased &&
          item.status != PurchaseStatus.restored) {
        continue;
      }
      final evidence = item.verificationData;
      if (evidence.source != 'google_play' ||
          evidence.serverVerificationData.isEmpty) {
        throw const FormatException('Missing Google Play purchase token');
      }
      tokens.add(evidence.serverVerificationData);
    }
    return tokens.toList()..sort();
  }

  Future<PlayPolicy> _loadSessionPolicy(
    AuthSession session,
    int generation, {
    required bool verify,
  }) async {
    final owner = session.dataSpaceId;
    final scope = owner == null || owner.isEmpty
        ? null
        : 'google_play:${AppConfig.environment.name}:${session.ownerType.name}:$owner';
    const storage = SecureSubscriptionEntitlementCacheStorage();
    List<String>? tokens;
    // Paid evidence follows the store. Free offers and legacy-free eligibility belong to the app account.
    String cacheScope() => tokens?.isNotEmpty == true
        ? 'google_play:${AppConfig.environment.name}:current-purchases'
        : scope!;
    String? inventoryKey(AppPremiumState state) => tokens == null
        ? null
        : const Uuid().v5(
            Namespace.url.value,
            [if (state != AppPremiumState.premium) scope, ...tokens].join('\n'),
          );
    final PlayPolicy policy;
    try {
      var data = await _readPolicy(session, generation);
      if (generation != _generation) return const PlayPolicy();
      final binding = data['installation_binding'];
      if (binding is String) {
        try {
          tokens = await _ownedTokens();
        } on Exception {
          final policy = PlayPolicy.fromJson(data);
          if (policy.metered != false) rethrow;
          return PlayPolicy(metered: false, legacyFree: policy.legacyFree);
        }
        if (generation != _generation) return const PlayPolicy();
        // Keep a verified subscriber visible during rechecks of the same Play inventory.
        if (state.current?.entitlementState == AppPremiumState.premium &&
            (data['premium'] != true || !listEquals(_verifiedTokens, tokens))) {
          state = const AsyncLoading();
        }
        final revision = data['inventory_revision'];
        if (revision is! int) {
          throw const FormatException('Missing Google Play inventory revision');
        }
        if (revision != _inventoryRevision ||
            !listEquals(_verifiedTokens, tokens) ||
            (verify && tokens.isNotEmpty)) {
          final body = <String, Object?>{
            'session_id': binding,
            'expected_revision': revision,
            'purchase_tokens': tokens,
          };
          if (tokens.isNotEmpty) {
            try {
              final device = await ref
                  .read(authStorageProvider)
                  .readOrCreateDeviceId();
              if (generation != _generation) return const PlayPolicy();
              final proof = await ref.read(playBoundEvidenceProvider)(
                deviceId: device,
                sessionId: binding,
                requestContext: [
                  'current-purchases',
                  revision,
                  ...tokens,
                ].join('\n'),
              );
              body.addAll({
                'device_id': device,
                'request_nonce': proof?.requestNonce,
                'integrity_token': proof?.token,
              });
            } on Exception {
              // Submit the observed list so the server can still remove purchases absent from this account.
              debugPrint('Unable to attest the current Google Play purchases');
            }
          }
          if (generation != _generation) return const PlayPolicy();
          data = await _call(
            session,
            'POST',
            '/entitlements/google/play',
            body: body,
          );
          if (generation != _generation) return const PlayPolicy();
          if (data['inventory_revision'] != revision + 1) {
            throw const FormatException('Stale Google Play inventory');
          }
          _inventoryRevision = revision + 1;
          _verifiedTokens = tokens;
        }
      }
      policy = PlayPolicy.fromJson(data);
      if (data['singular_delivery'] == true) {
        unawaited(_reportFirstCharge(session, generation));
      }
    } on DioException catch (error) {
      final unavailable = switch (error.type) {
        DioExceptionType.badResponse =>
          (error.response?.statusCode ?? 0) >= 500,
        DioExceptionType.cancel || DioExceptionType.badCertificate => false,
        _ => true,
      };
      if (!unavailable || generation != _generation || scope == null) rethrow;
      tokens ??= await _ownedTokens();
      if (generation != _generation) rethrow;
      final cached = await storage.readForScope(cacheScope());
      if (cached == null ||
          generation != _generation ||
          cached.originalTransactionId != inventoryKey(cached.state)) {
        rethrow;
      }
      _scheduleExpiry(cached.expiresAt, generation);
      // Offline evidence controls presentation only. No sales, build or quota policy is restored.
      return PlayPolicy(offlineEntitlement: cached);
    }
    if (generation != _generation) return policy;
    if (scope != null) {
      final verifiedState = policy.legacyFree && !policy.premium
          ? AppPremiumState.unknown
          : policy.entitlementState;
      final cached = VerifiedEntitlementCache(
        state: verifiedState,
        verifiedAt: DateTime.now().toUtc(),
        productId: policy.product,
        originalTransactionId: inventoryKey(verifiedState),
        expiresAt: DateTime.tryParse(policy.expires ?? ''),
        isLifetime:
            policy.premium &&
            policy.expires == null &&
            (policy.product?.isNotEmpty ?? false),
      );
      try {
        await storage.writeForScope(cacheScope(), cached);
      } on Exception {
        debugPrint('Unable to cache Google Play entitlement');
      }
    }
    if (generation != _generation) return policy;
    _scheduleExpiry(
      policy.premium ? DateTime.tryParse(policy.expires ?? '') : null,
      generation,
    );
    if (policy.package != null && _purchases == null) {
      _purchases = ref
          .read(playBillingProvider)
          .purchaseStream
          .listen(
            (items) async {
              try {
                final result = await _process(items, generation);
                if (result != null && generation == _generation) {
                  _events.add(result);
                }
              } catch (_) {
                if (generation == _generation) {
                  _events.add(
                    'Purchase is syncing. You can retry from Profile.',
                  );
                }
              }
            },
            onError: (Object e) {
              if (generation == _generation) {
                _events.add('Google Play is unavailable. Please retry.');
              }
            },
          );
    }
    return policy;
  }

  Future<Map<String, dynamic>> _call(
    AuthSession session,
    String method,
    String path, {
    Map<String, Object?>? body,
  }) async {
    final result = await ref
        .read(playDioProvider)
        .request<Map<String, dynamic>>(
          path,
          data: body,
          options: Options(
            method: method,
            validateStatus: (code) =>
                code == 401 || (code != null && code >= 200 && code < 300),
            headers: {'Authorization': 'Bearer ${session.accessToken}'},
          ),
        );
    if (result.statusCode == 401) {
      throw DioException.badResponse(
        statusCode: 401,
        requestOptions: result.requestOptions,
        response: result,
      );
    }
    if (result.data?['success'] != true) {
      throw const FormatException('Invalid Google Play response');
    }
    return (result.data?['data'] as Map?)?.cast<String, dynamic>() ?? {};
  }

  Future<Map<String, dynamic>> _readPolicy(
    AuthSession session,
    int generation,
  ) async {
    var data = await _call(session, 'GET', '/entitlements/google/play');
    final binding = data['installation_binding'];
    if (generation == _generation &&
        binding is String &&
        _boundSession != binding) {
      try {
        final local = await PackageInfo.fromPlatform();
        final installedBuild = int.tryParse(local.buildNumber);
        if (installedBuild != null &&
            installedBuild != data['verified_build']) {
          final device = await ref
              .read(authStorageProvider)
              .readOrCreateDeviceId();
          final proof = await ref.read(playBoundEvidenceProvider)(
            deviceId: device,
            sessionId: binding,
          );
          if (proof?.token != null && generation == _generation) {
            await _call(
              session,
              'POST',
              '/entitlements/google/installation',
              body: {
                'device_id': device,
                'request_nonce': proof!.requestNonce,
                'integrity_token': proof.token,
              },
            );
            data = await _call(session, 'GET', '/entitlements/google/play');
          }
        }
        if (generation == _generation &&
            installedBuild != null &&
            installedBuild == data['verified_build']) {
          _boundSession = binding;
        }
      } on Exception {
        /* Keep the server's last verified policy and retry on resume. */
      }
    }
    return data;
  }

  void _scheduleExpiry(DateTime? expiry, int generation) {
    _expiry?.cancel();
    if (expiry == null || !expiry.isAfter(DateTime.now())) return;
    _expiry = Timer(expiry.difference(DateTime.now()), () {
      if (generation != _generation) return;
      state = const AsyncData(PlayPolicy());
      unawaited(refresh(verify: true));
    });
  }

  Future<void> _reportFirstCharge(AuthSession session, int generation) async {
    // A lookup started before checkout may still return an empty receipt.
    if (_reportingGeneration == generation) {
      _reportAgain = true;
      return;
    }
    _reportAgain = false;
    _reportingGeneration = generation;
    try {
      final device = await ref.read(authStorageProvider).readOrCreateDeviceId();
      if (generation != _generation) return;
      const path = '/entitlements/google/attribution';
      final result = await _call(
        session,
        'POST',
        path,
        body: {'installation_id': device},
      );
      final data = result['receipt'];
      if (generation != _generation || data is! Map) return;
      final order = data['order_id'];
      final scope = data['scope'];
      final event = data['event_name'];
      final amount = int.tryParse('${data['amount_micros']}');
      if (order is! String ||
          scope is! String ||
          event is! String ||
          amount == null ||
          amount <= 0) {
        return;
      }
      final record = SubscriptionRevenueRecord.fromJson({
        'transaction_id': '$scope/$order',
        'product_id': data['product_id'],
        'plan_type': 'google_play',
        'value': amount / 1000000,
        'currency': data['currency'],
        'singular_event_name': event,
      });
      if (record == null) return;
      await ref.read(playSingularRevenueProvider).enqueueVerifiedRecord(record);
      if (generation == _generation) {
        await _call(
          session,
          'POST',
          path,
          body: {'installation_id': device, 'handed_off_order': order},
        );
      }
    } catch (_) {
      // The same installation reclaims the receipt on resume, including an interrupted acknowledgement.
      debugPrint('Google Play attribution handoff pending');
    } finally {
      if (_reportingGeneration == generation) {
        _reportingGeneration = null;
        if (_reportAgain && generation == _generation) {
          unawaited(_reportFirstCharge(session, generation));
        }
      }
    }
  }

  Future<PlayPolicy> _refreshCurrent({bool verify = false}) {
    final session = _session, generation = _generation;
    if (session?.platform != AppPlatform.android) {
      return Future.value(const PlayPolicy());
    }
    // Checkout and resume can overlap. Queue store reads independently but let
    // superseded callers observe the newest result for this session only.
    late final Future<PlayPolicy> current;
    Future<PlayPolicy> refresh() async {
      final PlayPolicy policy;
      try {
        policy = await _queuePolicy(session!, generation, verify: verify);
      } catch (error, stack) {
        if (generation != _generation) return const PlayPolicy();
        if (!identical(current, _latestRefresh)) return _latestRefresh;
        state = AsyncError(error, stack);
        rethrow;
      }
      if (generation != _generation) return const PlayPolicy();
      if (!identical(current, _latestRefresh)) return _latestRefresh;
      state = AsyncData(policy);
      return policy;
    }

    current = refresh();
    _latestRefresh = current;
    return current;
  }

  Future<void> refresh({bool verify = false}) async {
    try {
      await _refreshCurrent(verify: verify);
    } on Exception {
      // Callers read the failed policy as unknown until the next refresh.
    }
  }

  Future<void> prepareDisplayPolicy() async {
    if (_policyLoad != null) {
      // Resume refreshes both the policy and the page. Let the policy settle
      // before it can invalidate the catalog request we are about to start.
      await _latestRefresh;
      return;
    }
    final policy = state.current;
    if (policy == null) return;
    if (policy.offlineEntitlement != null ||
        (!policy.sales && !policy.premium && policy.verifiedBuild != null)) {
      await refresh();
    }
  }

  Future<Map<String, dynamic>?> _displayConfig(
    SubscriptionPageType placement, {
    String? oneTimeCheckout,
  }) async {
    final data = await _call(
      _session!,
      'GET',
      '/google-play/catalog?placement=${placement.name}&presentation=1${oneTimeCheckout != null ? '&checkout=1' : ''}',
    );
    if (data['status'] == 'not_applicable') return null;
    if (data['status'] == 'unconfigured') {
      // Only the renewal plans have permanent admission. Checkout must still
      // confirm the exact buy option against the server's live Play catalog.
      if (oneTimeCheckout != null) {
        final products = data['products'];
        if (products is! List ||
            !products
                .whereType<Map>()
                .map(playDisplayId)
                .contains(oneTimeCheckout)) {
          return null;
        }
      }
      return playFallbackConfig(AppConfig.environment);
    }
    final config = data['config'];
    if (data['status'] != 'configured' ||
        config is! Map<String, dynamic> ||
        config['title'] is! String ||
        config['plans'] is! List ||
        (config['plans'] as List).isEmpty) {
      throw const FormatException('Invalid Google Play display configuration');
    }
    return config;
  }

  Future<PlayCatalog> choices(SubscriptionPageType placement) async =>
      choicesForConfig(await _displayConfig(placement));

  Future<PlayCatalog> choicesForConfig(Map<String, dynamic>? config) async {
    if (config == null) {
      return (title: 'Premium', choices: <PlayChoice>[]);
    }
    return (
      title: config['title'] as String,
      choices: await _quotedPlans(
        (config['plans'] as List).whereType<Map>(),
        storeLabels: config['fallback'] == true,
      ),
    );
  }

  Future<List<PlayChoice>> displayQuotes(Set<String> ids) => _quotedPlans([
    for (final id in ids)
      if (id.split('/') case [final product, final base, final offer])
        {'product_id': product, 'base_plan_id': base, 'offer_id': offer},
  ], storeLabels: true);

  Future<List<PlayChoice>> _quotedPlans(
    Iterable<Map> plans, {
    required bool storeLabels,
  }) async {
    final store = await ref
        .read(playBillingProvider)
        .queryProductDetails(
          plans.map((p) => p['product_id'] as String).toSet(),
        );
    if (store.error != null) {
      throw StateError('Google Play catalog unavailable');
    }
    final choices = <PlayChoice>[];
    for (final plan in plans) {
      for (final product
          in store.productDetails.whereType<GooglePlayProductDetails>()) {
        if (product.id == plan['product_id'] &&
            plan['base_plan_id'] == '' &&
            product.productDetails.productType == ProductType.inapp &&
            product.productDetails.oneTimePurchaseOfferDetails != null) {
          choices.add(
            PlayChoice(
              product,
              null,
              plan['label'] as String? ?? product.title,
              plan['is_default'] == true,
              buyOption: plan['offer_id'] as String,
            ),
          );
          continue;
        }
        final i = product.subscriptionIndex,
            offers = product.productDetails.subscriptionOfferDetails;
        if (i == null || offers == null || i >= offers.length) continue;
        final offer = offers[i];
        if (product.id == plan['product_id'] &&
            offer.basePlanId == plan['base_plan_id'] &&
            (offer.offerId ?? '') == plan['offer_id'] &&
            offer.offerIdToken.isNotEmpty &&
            offer.pricingPhases.isNotEmpty &&
            offer.pricingPhases.last.recurrenceMode ==
                RecurrenceMode.infiniteRecurring &&
            offer.installmentPlanDetails == null) {
          choices.add(
            PlayChoice(
              product,
              offer,
              storeLabels
                  ? _playRenewalLabel(offer.pricingPhases.last.billingPeriod)
                  : plan['label'] as String,
              plan['is_default'] == true,
            ),
          );
        }
      }
    }
    return choices;
  }

  Future<bool> buy(SubscriptionPageType placement, PlayChoice selected) async {
    final generation = _generation, session = _session;
    if (session == null) return false;
    final policy = await _refreshCurrent();
    if (generation != _generation || policy.account == null || !policy.sales) {
      return false;
    }
    final catalog = await choicesForConfig(
      await _displayConfig(
        placement,
        oneTimeCheckout: selected.buyOption == null ? null : selected.key,
      ),
    );
    final fresh = catalog.choices
        .where(
          (c) =>
              c.key == selected.key &&
              c.priceIdentity == selected.priceIdentity,
        )
        .firstOrNull;
    if (fresh == null || generation != _generation) return false;
    return ref
        .read(playBillingProvider)
        .buyNonConsumable(
          purchaseParam: GooglePlayPurchaseParam(
            productDetails: fresh.product,
            offerToken: fresh.offer?.offerIdToken,
            applicationUserName: policy.account,
          ),
        );
  }

  Future<String?> _process(List<PurchaseDetails> items, int generation) async {
    String? status;
    for (final item in items) {
      if (generation != _generation) return null;
      switch (item.status) {
        case PurchaseStatus.pending:
          status = 'Payment pending';
        case PurchaseStatus.canceled:
          status = 'Purchase canceled';
        case PurchaseStatus.error:
          status = 'Purchase could not be completed';
        case PurchaseStatus.purchased:
        case PurchaseStatus.restored:
          if (item.verificationData.source == 'google_play' &&
              item.verificationData.serverVerificationData.isNotEmpty) {
            final policy = await _refreshCurrent(verify: true);
            if (policy.package == null) {
              throw Exception('Google Play verification unavailable');
            }
            return policy.premium ? 'Premium is active' : 'Purchase synced';
          }
      }
    }
    return status;
  }

  Future<String> restore() async {
    try {
      final policy = await _refreshCurrent(verify: true);
      if (policy.premium) return 'Premium is active';
      if (policy.package != null) {
        return 'No subscription found. Check your Google Play account.';
      }
    } on DioException catch (error) {
      if (error.response?.statusCode == 403) {
        return 'Google Play could not verify this purchase. Please retry.';
      }
    } on Exception {
      // Billing or device verification is unavailable. Do not report an empty store inventory.
    }
    return 'Unable to sync with Google Play. Please retry.';
  }
}
