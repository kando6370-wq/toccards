import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../shared/platform/app_commercial_policy.dart';
import 'google_play_controller.dart';
import 'subscription_controller.dart';

final subscriptionPageEntryVisibleProvider = Provider<bool>((ref) {
  if (!ref.watch(appCommercialPolicyProvider).isAndroid) return true;
  final policy = ref.watch(playPolicyProvider).current;
  return policy != null && policy.package != null && !policy.legacyFree && !policy.premium;
});
final subscriptionModalEntryVisibleProvider =
    subscriptionPageEntryVisibleProvider;

extension SubscriptionNavigation on BuildContext {
  Future<SubscriptionPaywallResult?> openSubscriptionPaywall(String location) =>
      push<SubscriptionPaywallResult>(location);
}
