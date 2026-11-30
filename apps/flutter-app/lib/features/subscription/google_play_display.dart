import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:subscription_core/subscription_core.dart';

import 'google_play_controller.dart';
import 'subscription_display_config.dart';
import 'subscription_display_controller.dart';
import 'subscription_store_product.dart';

final playSubscriptionDisplayFactoryProvider = Provider((ref) {
  return (SubscriptionPageType type) {
    Map<String, dynamic>? presentation;
    final play = ref.read(playPolicyProvider.notifier);
    return SubscriptionDisplayController(
      fallback: SubscriptionDisplayConfig(
        pageType: type,
        isLocalFallback: true,
        skus: const [
          // Preview keys never go to Play. Checkout requires an admitted, device-priced offer.
          SubscriptionDisplaySku(
            productId: 'preview:weekly',
            type: DisplayProductType.subscription,
            copy: SubscriptionCopy(name: 'Weekly'),
            offlinePrice: 'Price unavailable',
            offlineFullPrice: '',
          ),
          SubscriptionDisplaySku(
            productId: 'preview:yearly',
            type: DisplayProductType.subscription,
            isDefault: true,
            copy: SubscriptionCopy(name: 'Yearly'),
            offlinePrice: 'Price unavailable',
            offlineFullPrice: '',
          ),
          SubscriptionDisplaySku(
            productId: 'preview:lifetime',
            type: DisplayProductType.nonConsumable,
            copy: SubscriptionCopy(name: 'Lifetime'),
            offlinePrice: 'Price unavailable',
            offlineFullPrice: '',
          ),
        ],
      ),
      storeUnavailableMessage:
          'No plans are available from Google Play. Check your account and retry.',
      retryDelays: const [],
      loadConfig: (_) async {
        presentation = await ref.refresh(
          playDisplayConfigProvider(type).future,
        );
        final config = presentation;
        if (config == null) return null;
        if (config['display'] case final Map display) {
          return SubscriptionDisplayConfig.fromJson(display, type);
        }
        return SubscriptionDisplayConfig(
          pageType: type,
          isLocalFallback: config['fallback'] == true,
          skus: [
            for (final plan in (config['plans'] as List).whereType<Map>())
              SubscriptionDisplaySku(
                productId:
                    '${plan['product_id']}/${plan['base_plan_id']}/${plan['offer_id'] ?? ''}',
                isDefault: plan['is_default'] == true,
                type: plan['base_plan_id'] == ''
                    ? DisplayProductType.nonConsumable
                    : DisplayProductType.subscription,
                copy: SubscriptionCopy(name: plan['label'] as String),
              ),
          ],
        );
      },
      loadProducts: (requested) async {
        final config = presentation;
        if (config == null ||
            requested.every((id) => id.startsWith('preview:'))) {
          return [];
        }
        final catalog = await play.choicesForConfig(config);
        final products = [
          for (final choice in catalog.choices)
            if (requested.contains(choice.key))
              if (playStoreProduct(choice) case final product?) product,
        ];
        // A published editor configuration can reference trial offers in addition to its three cards.
        return config['display'] == null ? products.take(3).toList() : products;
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
  final trial = first.priceAmountMicros == 0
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
    groupId: '${choice.product.id}/${offer.basePlanId}',
    groupLevel: 1,
    trialValue: trial == null ? null : trial.$1 * first.billingCycleCount,
    trialUnit: trial?.$2,
    isTrialProduct: trial != null,
    storeBillingTerms: choice.terms,
    quoteIdentity: choice.priceIdentity,
  );
}
