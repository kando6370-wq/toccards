import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_controller.dart';
import 'subscription_controller.dart';
import 'google_play_controller.dart';
import '../../shared/platform/app_commercial_policy.dart';

class SubscriptionEntitlementLifecycleObserver extends ConsumerStatefulWidget {
  const SubscriptionEntitlementLifecycleObserver({
    required this.child,
    super.key,
  });

  final Widget child;

  @override
  ConsumerState<SubscriptionEntitlementLifecycleObserver> createState() =>
      _SubscriptionEntitlementLifecycleObserverState();
}

class _SubscriptionEntitlementLifecycleObserverState
    extends ConsumerState<SubscriptionEntitlementLifecycleObserver>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshEntitlement());
    }
  }

  Future<void> _refreshEntitlement() async {
    try {
      if (ref.read(appCommercialPolicyProvider).isAndroid) {
        if (ref.read(authControllerProvider).hasError) {
          await ref.read(authControllerProvider.notifier).retryStartup();
          if (!mounted) return;
        }
        final play = ref.read(playPolicyProvider.notifier);
        await play.refresh();
        if (mounted && ref.read(playPolicyProvider).current?.package != null) await play.restore(silent: true);
        return;
      }
      await ref
          .read(subscriptionControllerProvider.notifier)
          .refreshEntitlement(showFailure: false);
    } on Object catch (error, stackTrace) {
      debugPrint(
        'Unable to refresh subscription entitlement on resume: '
        '$error\n$stackTrace',
      );
    }
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
