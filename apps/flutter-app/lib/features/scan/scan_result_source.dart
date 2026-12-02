import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart' as picker;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:uuid/uuid.dart';

import '../../shared/scan/scan_api_client.dart';
import '../../shared/scan/scan_card_recognizer.dart';
import '../../shared/scan/scan_providers.dart';
import '../../shared/platform/app_commercial_policy.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../subscription/scan_quota_controller.dart';
import '../subscription/subscription_controller.dart';

enum ScanResolutionKind {
  matched,
  failed,
  noMatch,
  cancelled,
  quotaExhausted,
  entitlementSyncRequired,
}

class ScanResolution {
  const ScanResolution.matched({
    required this.scanId,
    required this.cardRef,
    required this.matchName,
    required this.candidates,
    this.candidateCardRefs = const [],
    this.candidateDetails = const [],
    this.imageBytes,
    this.displayImageBytes,
    this.imageFileName,
    this.quota,
  }) : kind = ScanResolutionKind.matched;

  const ScanResolution.failed({
    this.imageBytes,
    this.displayImageBytes,
    this.imageFileName,
    this.quota,
  }) : kind = ScanResolutionKind.failed,
       scanId = null,
       cardRef = null,
       matchName = null,
       candidates = const [],
       candidateCardRefs = const [],
       candidateDetails = const [];

  const ScanResolution.noMatch({
    this.imageBytes,
    this.displayImageBytes,
    this.imageFileName,
    this.quota,
  }) : kind = ScanResolutionKind.noMatch,
       scanId = null,
       cardRef = null,
       matchName = null,
       candidates = const [],
       candidateCardRefs = const [],
       candidateDetails = const [];

  const ScanResolution.cancelled()
    : kind = ScanResolutionKind.cancelled,
      scanId = null,
      cardRef = null,
      matchName = null,
      candidates = const [],
      candidateCardRefs = const [],
      candidateDetails = const [],
      imageBytes = null,
      displayImageBytes = null,
      imageFileName = null,
      quota = null;

  const ScanResolution.quotaExhausted({
    required this.imageBytes,
    required this.displayImageBytes,
    required this.imageFileName,
    required this.quota,
  }) : kind = ScanResolutionKind.quotaExhausted,
       scanId = null,
       cardRef = null,
       matchName = null,
       candidates = const [],
       candidateCardRefs = const [],
       candidateDetails = const [];

  const ScanResolution.entitlementSyncRequired({
    required this.imageBytes,
    required this.displayImageBytes,
    required this.imageFileName,
  }) : kind = ScanResolutionKind.entitlementSyncRequired,
       scanId = null,
       cardRef = null,
       matchName = null,
       candidates = const [],
       candidateCardRefs = const [],
       candidateDetails = const [],
       quota = null;

  final ScanResolutionKind kind;
  final String? scanId;
  final String? cardRef;
  final String? matchName;
  final List<String> candidates;
  final List<String> candidateCardRefs;
  final List<ScanCandidateDto> candidateDetails;
  final Uint8List? imageBytes;
  final Uint8List? displayImageBytes;
  final String? imageFileName;
  final ScanQuotaDto? quota;
}

abstract interface class ScanResultSource {
  Future<ScanResolution> photo({ScanCardType cardType = ScanCardType.tcg});
  Future<List<Future<ScanResolution>>> library({
    int maxItems = 10,
    void Function(ScanImage image, Future<ScanResolution> resolution)?
    onSelected,
    ScanCardType cardType = ScanCardType.tcg,
  });
  Future<ScanResolution> recognize(
    ScanImage image, {
    ValueChanged<Uint8List>? onDisplayImageReady,
    ScanCardType cardType = ScanCardType.tcg,
  });
  Future<ScanResolution> retry({
    Uint8List? imageBytes,
    String? fileName,
    ScanCardType cardType = ScanCardType.tcg,
    bool viewfinderCropped = false,
  });
}

abstract interface class ReleasableScanResultSource {
  void releaseImage(Uint8List imageBytes);
}

final scanLocalPremiumVerifiedProvider = Provider<bool>((ref) {
  if (!ref.watch(appCommercialPolicyProvider).usesAppleSubscription) {
    return false;
  }
  return ref.watch(subscriptionControllerProvider).isPro ||
      ref.watch(scanQuotaControllerProvider).unlimited;
});

final scanResultSourceProvider = Provider<ScanResultSource>(
  (ref) => ApiScanResultSource(
    api: ref.watch(scanApiClientProvider),
    session: () => ref.read(authControllerProvider).session,
    imagePicker: ImagePickerScanImagePicker(),
    cardRecognizer: createScanCardRecognizer(),
    appInfo: _readScanAppInfo,
    localPremiumVerified: () => ref.read(scanLocalPremiumVerifiedProvider),
    onQuotaChanged: (quota) {
      if (ref.mounted) {
        ref
            .read(scanQuotaControllerProvider.notifier)
            .applyServerQuota(quota, syncDisplayedRemaining: false);
      }
    },
  ),
);

enum ScanImageSource { camera, gallery }

class ScanImage {
  const ScanImage({
    required this.bytes,
    required this.fileName,
    this.viewfinderCropped = false,
  });

  final Uint8List bytes;
  final String fileName;
  final bool viewfinderCropped;
}

abstract interface class ScanImagePicker {
  Future<ScanImage?> pick(ScanImageSource source);
  Future<List<ScanImage>> pickMany(
    ScanImageSource source, {
    required int limit,
  });
}

abstract interface class StreamingScanImagePicker implements ScanImagePicker {
  Future<void> pickManyStreaming(
    ScanImageSource source, {
    required int limit,
    required void Function(ScanImage image) onImage,
  });
}

class ImagePickerScanImagePicker implements StreamingScanImagePicker {
  ImagePickerScanImagePicker({picker.ImagePicker? imagePicker})
    : _imagePicker = imagePicker ?? picker.ImagePicker();

  final picker.ImagePicker _imagePicker;

  @override
  Future<ScanImage?> pick(ScanImageSource source) async {
    final image = await _imagePicker.pickImage(
      source: source == ScanImageSource.camera
          ? picker.ImageSource.camera
          : picker.ImageSource.gallery,
      requestFullMetadata: false,
    );
    if (image == null) return null;
    return ScanImage(bytes: await image.readAsBytes(), fileName: image.name);
  }

  @override
  Future<List<ScanImage>> pickMany(
    ScanImageSource source, {
    required int limit,
  }) async {
    final selected = <ScanImage>[];
    await pickManyStreaming(source, limit: limit, onImage: selected.add);
    return selected;
  }

  @override
  Future<void> pickManyStreaming(
    ScanImageSource source, {
    required int limit,
    required void Function(ScanImage image) onImage,
  }) async {
    if (source != ScanImageSource.gallery) {
      throw ArgumentError.value(
        source,
        'source',
        'Only gallery supports batches.',
      );
    }
    if (limit == 1) {
      final image = await pick(source);
      if (image != null) onImage(image);
      return;
    }
    final images = await _imagePicker.pickMultiImage(
      requestFullMetadata: false,
      limit: limit,
    );
    for (final image in images.take(limit)) {
      onImage(
        ScanImage(bytes: await image.readAsBytes(), fileName: image.name),
      );
    }
  }
}

class ScanAppInfo {
  const ScanAppInfo({required this.platform, required this.appVersion});

  final String platform;
  final String appVersion;
}

class ApiScanResultSource
    implements ScanResultSource, ReleasableScanResultSource {
  ApiScanResultSource({
    required ScanApi api,
    required AuthSession? Function() session,
    required ScanImagePicker imagePicker,
    required ScanCardRecognizer cardRecognizer,
    required Future<ScanAppInfo> Function() appInfo,
    bool Function()? localPremiumVerified,
    ValueChanged<ScanQuotaDto>? onQuotaChanged,
  }) : _api = api,
       _session = session,
       _imagePicker = imagePicker,
       _cardRecognizer = cardRecognizer,
       _appInfo = appInfo,
       _localPremiumVerified = localPremiumVerified ?? _false,
       _onQuotaChanged = onQuotaChanged;

  final ScanApi _api;
  final AuthSession? Function() _session;
  final ScanImagePicker _imagePicker;
  final ScanCardRecognizer _cardRecognizer;
  final Future<ScanAppInfo> Function() _appInfo;
  final bool Function() _localPremiumVerified;
  final ValueChanged<ScanQuotaDto>? _onQuotaChanged;
  Future<void> _reservationTail = Future<void>.value();
  final Expando<String> _retryRequestIds = Expando<String>(
    'scanRetryRequestId',
  );
  final Expando<ScanCardHashes> _retryHashes = Expando<ScanCardHashes>(
    'scanRetryHashes',
  );
  final Expando<bool> _releasedImages = Expando<bool>('releasedScanImages');

  @override
  void releaseImage(Uint8List imageBytes) {
    _releasedImages[imageBytes] = true;
    _retryHashes[imageBytes] = null;
    _retryRequestIds[imageBytes] = null;
  }

  @override
  Future<ScanResolution> photo({ScanCardType cardType = ScanCardType.tcg}) =>
      _pickAndRecognize(ScanImageSource.camera, cardType: cardType);

  @override
  Future<List<Future<ScanResolution>>> library({
    int maxItems = 10,
    void Function(ScanImage image, Future<ScanResolution> resolution)?
    onSelected,
    ScanCardType cardType = ScanCardType.tcg,
  }) async {
    if (maxItems <= 0) return const [];
    if (_imagePicker is StreamingScanImagePicker) {
      final pending = <Future<ScanResolution>>[];
      await _imagePicker.pickManyStreaming(
        ScanImageSource.gallery,
        limit: maxItems,
        onImage: (image) {
          final resolution = recognize(image, cardType: cardType);
          pending.add(resolution);
          onSelected?.call(image, resolution);
        },
      );
      return pending;
    }
    final images = await _imagePicker.pickMany(
      ScanImageSource.gallery,
      limit: maxItems,
    );
    final selectedImages = images.take(maxItems).toList();
    if (selectedImages.isEmpty) return const [];
    return [
      for (final image in selectedImages)
        () {
          final resolution = recognize(image, cardType: cardType);
          onSelected?.call(image, resolution);
          return resolution;
        }(),
    ];
  }

  @override
  Future<ScanResolution> retry({
    Uint8List? imageBytes,
    String? fileName,
    ScanCardType cardType = ScanCardType.tcg,
    bool viewfinderCropped = false,
  }) {
    if (imageBytes == null || fileName == null) {
      return Future.value(const ScanResolution.failed());
    }
    return recognize(
      ScanImage(
        bytes: imageBytes,
        fileName: fileName,
        viewfinderCropped: viewfinderCropped,
      ),
      cardType: cardType,
    );
  }

  Future<ScanResolution> _pickAndRecognize(
    ScanImageSource source, {
    required ScanCardType cardType,
  }) async {
    final image = await _imagePicker.pick(source);
    if (image == null) return const ScanResolution.cancelled();
    return recognize(image, cardType: cardType);
  }

  @override
  Future<ScanResolution> recognize(
    ScanImage image, {
    ValueChanged<Uint8List>? onDisplayImageReady,
    ScanCardType cardType = ScanCardType.tcg,
  }) async {
    _releasedImages[image.bytes] = null;
    final previousReservation = _reservationTail;
    final reservationFinished = Completer<void>();
    _reservationTail = reservationFinished.future;
    var reservationTurnReleased = false;
    void releaseReservationTurn() {
      if (reservationTurnReleased) return;
      reservationTurnReleased = true;
      reservationFinished.complete();
    }

    Uint8List? displayImageBytes = image.bytes;
    final requestId = _retryRequestIds[image.bytes] ?? const Uuid().v4();
    ScanCardHashes? processedHashes;
    final ScanRecognitionDto recognition;
    try {
      final session = _session();
      if (session == null) {
        return ScanResolution.failed(
          imageBytes: image.bytes,
          displayImageBytes: displayImageBytes,
          imageFileName: image.fileName,
        );
      }
      final info = await _appInfo();
      final hashes =
          _retryHashes[image.bytes] ??
          await _cardRecognizer.process(
            image.bytes,
            allowCropFallback: image.viewfinderCropped,
          );
      processedHashes = hashes;
      displayImageBytes = hashes.cardImageBytes;
      onDisplayImageReady?.call(displayImageBytes);
      await previousReservation;
      try {
        final reservationApi = _api is ScanQuotaReservationApi
            ? _api as ScanQuotaReservationApi
            : null;
        if (reservationApi != null) {
          final quota = await reservationApi.reserveQuota(
            session,
            requestId: requestId,
            localPremiumVerified: _localPremiumVerified(),
          );
          _onQuotaChanged?.call(quota);
        }
      } finally {
        releaseReservationTurn();
      }
      recognition = await _api.recognizeImage(
        session,
        hashes: hashes,
        fileName: image.fileName,
        platform: info.platform,
        appVersion: info.appVersion,
        requestId: requestId,
        localPremiumVerified: _localPremiumVerified(),
        cardType: cardType,
      );
    } on ScanApiException catch (error) {
      if (error.code == 'SCAN_QUOTA_EXHAUSTED' && error.quota != null) {
        releaseImage(image.bytes);
        return ScanResolution.quotaExhausted(
          imageBytes: image.bytes,
          displayImageBytes: displayImageBytes,
          imageFileName: image.fileName,
          quota: error.quota!,
        );
      }
      if (error.statusCode == 409 &&
          error.code == 'ENTITLEMENT_SYNC_REQUIRED') {
        releaseImage(image.bytes);
        return ScanResolution.entitlementSyncRequired(
          imageBytes: image.bytes,
          displayImageBytes: displayImageBytes,
          imageFileName: image.fileName,
        );
      }
      if (_releasedImages[image.bytes] != true) {
        _retryRequestIds[image.bytes] =
            error.code == scanRequestTimeoutCode ||
                error.code == 'SCAN_REQUEST_CONFLICT' ||
                error.code == null
            ? requestId
            : null;
        _retryHashes[image.bytes] = processedHashes;
      }
      return ScanResolution.failed(
        imageBytes: image.bytes,
        displayImageBytes: displayImageBytes,
        imageFileName: image.fileName,
        quota: error.quota,
      );
    } on Object {
      if (_releasedImages[image.bytes] != true) {
        _retryRequestIds[image.bytes] = requestId;
        _retryHashes[image.bytes] = processedHashes;
      }
      return ScanResolution.failed(
        imageBytes: image.bytes,
        displayImageBytes: displayImageBytes,
        imageFileName: image.fileName,
      );
    } finally {
      if (!reservationTurnReleased) {
        await previousReservation;
        releaseReservationTurn();
      }
    }
    if (recognition.recognitionStatus != 'success') {
      releaseImage(image.bytes);
      if (recognition.recognitionStatus == 'no_match') {
        return ScanResolution.noMatch(
          imageBytes: image.bytes,
          displayImageBytes: displayImageBytes,
          imageFileName: image.fileName,
          quota: recognition.quota,
        );
      }
      return ScanResolution.failed(
        imageBytes: image.bytes,
        displayImageBytes: displayImageBytes,
        imageFileName: image.fileName,
        quota: recognition.quota,
      );
    }
    final matchedResults = recognition.results.where(
      (result) => result.matched && result.candidates.isNotEmpty,
    );
    if (matchedResults.isEmpty) {
      if (_releasedImages[image.bytes] != true) {
        _retryRequestIds[image.bytes] = requestId;
        _retryHashes[image.bytes] = processedHashes;
      }
      return ScanResolution.failed(
        imageBytes: image.bytes,
        displayImageBytes: displayImageBytes,
        imageFileName: image.fileName,
        quota: recognition.quota,
      );
    }
    releaseImage(image.bytes);
    final candidates = matchedResults.first.candidates;
    return ScanResolution.matched(
      scanId: recognition.scanId,
      cardRef: candidates.first.cardRef,
      matchName: candidates.first.name,
      candidates: candidates.map((candidate) => candidate.name).toList(),
      candidateCardRefs: candidates
          .map((candidate) => candidate.cardRef)
          .toList(),
      candidateDetails: candidates,
      imageBytes: image.bytes,
      displayImageBytes: displayImageBytes,
      imageFileName: image.fileName,
      quota: recognition.quota,
    );
  }
}

bool _false() => false;

Future<ScanAppInfo> _readScanAppInfo() async {
  final packageInfo = await PackageInfo.fromPlatform();
  final platform = kIsWeb
      ? 'web'
      : switch (defaultTargetPlatform) {
          TargetPlatform.iOS => 'iOS',
          TargetPlatform.android => 'Android',
          TargetPlatform.macOS => 'macOS',
          TargetPlatform.windows => 'Windows',
          TargetPlatform.linux => 'Linux',
          TargetPlatform.fuchsia => 'Fuchsia',
        };
  return ScanAppInfo(platform: platform, appVersion: packageInfo.version);
}
