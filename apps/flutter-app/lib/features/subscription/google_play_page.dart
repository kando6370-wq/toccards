import 'package:url_launcher/url_launcher.dart';

import 'google_play_controller.dart';

Future<bool> managePlaySubscription(PlayPolicy? policy) => launchUrl(
  Uri.https('play.google.com', '/store/account/subscriptions', {
    if (policy?.package != null && policy?.product != null) ...{
      'package': policy!.package!,
      'sku': policy.product!,
    },
  }),
  mode: LaunchMode.externalApplication,
);
