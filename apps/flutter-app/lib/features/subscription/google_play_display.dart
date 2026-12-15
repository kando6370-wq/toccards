import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:subscription_core/subscription_core.dart';

import '../../shared/api/api_environment.dart';
import '../auth/auth_controller.dart';
import 'google_play_controller.dart';
import 'subscription_display_config.dart';
import 'subscription_display_controller.dart';
import 'subscription_store_product.dart';

final playSubscriptionDisplayFactoryProvider = Provider((ref) {
  ref.watch(authControllerProvider.select((a) => (
    a.session?.ownerType,
    a.session?.dataSpaceId,
    a.session?.userId,
    a.session?.anonymousId,
  )));
  final confirmed = <SubscriptionPageType, SubscriptionDisplayConfig?>{};
  return (SubscriptionPageType type) {
    final defaults = playFallbackConfig(AppConfig.environment);
    return SubscriptionDisplayController(
      fallback: SubscriptionDisplayConfig(
        pageType: type,
        isLocalFallback: true,
        skus: [
          for (final plan in (defaults['plans'] as List).cast<Map>())
            SubscriptionDisplaySku(
              productId: playDisplayId(plan),
              type: plan['base_plan_id'] == ''
                  ? DisplayProductType.nonConsumable
                  : DisplayProductType.subscription,
              isDefault: plan['is_default'] as bool,
              copy: SubscriptionCopy(
                name: plan['label'] as String,
                cta: plan['base_plan_id'] == '' ? 'BUY NOW' : '',
              ),
              offlinePrice: 'Price unavailable',
              offlineFullPrice: '',
            ),
        ],
      ),
      previewConfiguredSkus: true,
      previousPlayConfig: confirmed[type],
      storeUnavailableMessage:
          'No plans are available from Google Play. Check your account and retry.',
      retryDelays: const [],
      loadConfig: (_) async {
        if (ref.read(playPolicyProvider).current?.offlineEntitlement != null) {
          await ref.read(playPolicyProvider.notifier).refresh();
        }
        final provider = playDisplayConfigProvider(type);
        final config = await ref.refresh(provider.future);
        if (ref.read(playPolicyProvider).current?.offlineEntitlement != null) {
          throw StateError('Play configuration is offline');
        }
        SubscriptionDisplayConfig? display;
        if (config != null && config['fallback'] != true) {
          display = config['display'] is Map
              ? SubscriptionDisplayConfig.fromJson(config['display'], type)
              : SubscriptionDisplayConfig(
                  pageType: type,
                  skus: [
                    for (final plan in (config['plans'] as List).whereType<Map>())
                      SubscriptionDisplaySku(
                        productId: playDisplayId(plan),
                        isDefault: plan['is_default'] == true,
                        type: plan['base_plan_id'] == ''
                            ? DisplayProductType.nonConsumable
                            : DisplayProductType.subscription,
                        copy: SubscriptionCopy(name: plan['label'] as String),
                      ),
                  ],
                );
        }
        if (identical(ref.read(provider).asData?.value, config)) {
          confirmed[type] = display;
        }
        return display;
      },
      loadProducts: (requested) async {
        if (ref.read(playPolicyProvider).current?.package == null) return [];
        // Each lookup uses the IDs from its own configuration, even if another refresh finishes late.
        final quotes = await ref.read(playPolicyProvider.notifier).displayQuotes(requested);
        return [
          for (final choice in quotes)
            if (playStoreProduct(choice) case final product?) product,
        ];
      },
      loadEligibility: (_) async => TrialEligibility.unknown,
    );
  };
});

(int, String)? _period(String iso) {
  final match = RegExp(r'^P([1-9][0-9]*)([DWMY])$').firstMatch(iso);
  if (match == null) return null;
  return (
    int.parse(match[1]!),
    const {'D': 'day', 'W': 'week', 'M': 'month', 'Y': 'year'}[match[2]]!,
  );
}

SubscriptionStoreProduct? playStoreProduct(PlayChoice choice) {
  final offer = choice.offer;
  if (offer == null) {
    final item = choice.product;
    return SubscriptionStoreProduct(
      product: SubscriptionProduct(
        store: SubscriptionStore.googlePlay,
        storeProductId: choice.key,
        title: choice.label,
        description: choice.terms,
        displayPrice: item.price,
        rawPrice: item.rawPrice,
        currencyCode: item.currencyCode,
        storeData: choice,
      ),
      type: DisplayProductType.nonConsumable,
      decimalPrice: item.rawPrice.toString(),
      storeBillingTerms: choice.terms,
      quoteIdentity: choice.priceIdentity,
    );
  }
  final phases = offer.pricingPhases;
  final renewal = phases.last;
  final period = _period(renewal.billingPeriod);
  if (period == null ||
      renewal.recurrenceMode != RecurrenceMode.infiniteRecurring) {
    return null;
  }
  final first = phases.first;
  final trialCycles = playPhaseCycles(first);
  final trial = offer.offerId?.isNotEmpty == true &&
          first.priceAmountMicros == 0 && trialCycles > 0
      ? _period(first.billingPeriod)
      : null;
  final amount = renewal.priceAmountMicros / 1000000;
  // Same half-up rule as StoreKit. All reference prices derive from this Play quote.
  String reference(int numerator, int divisor) {
    final denominator = divisor * 10000;
    final cents =
        (renewal.priceAmountMicros * numerator + denominator ~/ 2) ~/
        denominator;
    return '${renewal.priceCurrencyCode} ${cents ~/ 100}.${(cents % 100).toString().padLeft(2, '0')}';
  }

  final weekly = switch (renewal.billingPeriod) {
    'P1W' || 'P7D' => reference(1, 1),
    'P1M' => reference(12, 52),
    'P3M' => reference(4, 52),
    'P1Y' || 'P12M' => reference(1, 52),
    _ => null,
  };
  return SubscriptionStoreProduct(
    product: SubscriptionProduct(
      store: SubscriptionStore.googlePlay,
      storeProductId: choice.key,
      title: choice.label,
      description: choice.terms,
      displayPrice: renewal.formattedPrice,
      rawPrice: amount,
      currencyCode: renewal.priceCurrencyCode,
      storeData: choice,
    ),
    type: DisplayProductType.subscription,
    decimalPrice: amount.toString(),
    weeklyPrice: weekly,
    fourWeekPrice: renewal.billingPeriod == 'P1M' ? reference(1, 4) : null,
    periodValue: period.$1,
    periodUnit: period.$2,
    trialValue: trial == null ? null : trial.$1 * trialCycles,
    trialUnit: trial?.$2,
    isTrialProduct: trial != null,
    storeBillingTerms: choice.terms,
    quoteIdentity: choice.priceIdentity,
  );
}
