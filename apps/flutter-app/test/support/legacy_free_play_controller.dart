import 'package:kando_app/features/subscription/google_play_controller.dart';

class LegacyFreePlayController extends PlayController {
  @override
  Future<PlayPolicy> build() async => PlayPolicy.fromJson({
    'access_policy': 'legacy_free',
    'package_name': 'fixture.play',
  });
}
