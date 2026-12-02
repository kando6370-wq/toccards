import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart' as picker;
import 'package:kando_app/features/auth/auth_models.dart';
import 'package:kando_app/features/scan/scan_result_source.dart';
import 'package:kando_app/shared/scan/scan_api_client.dart';
import 'package:kando_app/shared/scan/scan_card_recognizer.dart';

void main() {
  test('the final gallery queue slot can be cancelled and used again', () async {
    final native = _SingleGalleryPicker();
    final gallery = ImagePickerScanImagePicker(imagePicker: native);
    expect(await gallery.pickMany(ScanImageSource.gallery, limit: 1), isEmpty);

    final bytes = Uint8List.fromList([1, 2, 3]);
    native.selection = picker.XFile.fromData(bytes, path: 'last-card.jpg');
    final images = await gallery.pickMany(ScanImageSource.gallery, limit: 1);
    expect(images.single.fileName, 'last-card.jpg');
    expect(images.single.bytes, bytes);
  });

  test('photo sends the cropped-card OCR text with the pHash result', () async {
    final api = _FakeScanApi(_matchedRecognition);
    final picker = _FakeScanImagePicker();
    final cardRecognizer = _FakeScanCardRecognizer();
    final source = ApiScanResultSource(
      api: api,
      session: () => _session,
      imagePicker: picker,
      cardRecognizer: cardRecognizer,
      appInfo: () async =>
          const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
    );

    final result = await source.photo();

    expect(result.kind, ScanResolutionKind.matched);
    expect(result.scanId, 'scan-1');
    expect(result.cardRef, '1');
    expect(result.matchName, 'Bushi Tenderfoot');
    expect(result.candidates, ['Bushi Tenderfoot', 'Devoted Retainer']);
    expect(result.candidateCardRefs, ['1', '2']);
    expect(result.candidateDetails.first.setName, 'Champions of Kamigawa');
    expect(result.candidateDetails.first.objectType, 'tcg');
    expect(result.imageBytes, Uint8List.fromList([1, 2, 3]));
    expect(result.displayImageBytes, Uint8List.fromList([4, 5, 6]));
    expect(cardRecognizer.lastBytes, Uint8List.fromList([1, 2, 3]));
    expect(api.lastHashes?.cardImageBytes, Uint8List.fromList([4, 5, 6]));
    expect(
      api.lastHashes?.ocrText,
      'LEAFEON EX 200/187 \u30EA\u30FC\u30D5\u30A3\u30A2',
    );
    expect(api.lastPlatform, 'iOS');
    expect(api.lastCardNumber, isNull);
    expect(picker.sources, [ScanImageSource.camera]);
    expect(cardRecognizer.lastAllowCropFallback, isFalse);
  });

  test(
    'only a viewfinder-cropped photo can use the detector fallback on retry',
    () async {
      final recognizer = _FakeScanCardRecognizer();
      final source = ApiScanResultSource(
        api: _FakeScanApi(_matchedRecognition),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: recognizer,
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );
      final crop = Uint8List.fromList([1, 2, 3]);
      await source.recognize(
        ScanImage(bytes: crop, fileName: 'camera.jpg', viewfinderCropped: true),
      );
      expect(recognizer.lastBytes, same(crop));
      expect(recognizer.lastAllowCropFallback, isTrue);
      await source.retry(
        imageBytes: crop,
        fileName: 'camera.jpg',
        viewfinderCropped: true,
      );
      expect(recognizer.lastAllowCropFallback, isTrue);
      await source.recognize(ScanImage(bytes: crop, fileName: 'gallery.jpg'));
      expect(recognizer.lastAllowCropFallback, isFalse);
    },
  );

  test('selected Sports Card type reaches the scan API', () async {
    final api = _FakeScanApi(_matchedRecognition);
    final source = ApiScanResultSource(
      api: api,
      session: () => _session,
      imagePicker: _FakeScanImagePicker(),
      cardRecognizer: _FakeScanCardRecognizer(),
      appInfo: () async =>
          const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
    );

    await source.photo(cardType: ScanCardType.sports);

    expect(api.lastCardType, ScanCardType.sports);
  });

  test(
    'recognize uses the model-corrected card while preserving the original photo for retry',
    () async {
      final cardRecognizer = _FakeScanCardRecognizer();
      final source = ApiScanResultSource(
        api: _FakeScanApi(_matchedRecognition),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: cardRecognizer,
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      Uint8List? displayedBytes;
      final result = await source.recognize(
        ScanImage(bytes: Uint8List.fromList([1, 2, 3]), fileName: 'camera.jpg'),
        onDisplayImageReady: (bytes) => displayedBytes = bytes,
      );

      expect(
        result.imageBytes,
        Uint8List.fromList([1, 2, 3]),
        reason: 'Retry must retain the original camera file.',
      );
      expect(
        result.displayImageBytes,
        Uint8List.fromList([4, 5, 6]),
        reason: 'Recognition previews must use the model-corrected card.',
      );
      expect(displayedBytes, Uint8List.fromList([4, 5, 6]));
    },
  );

  test(
    'library returns noMatch because unmatched scans cannot enter review',
    () async {
      final source = ApiScanResultSource(
        api: _FakeScanApi(
          const ScanRecognitionDto(
            scanId: 'scan-2',
            recognitionStatus: 'no_match',
            results: [],
            quota: _freeQuota,
          ),
        ),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final results = await source.library();
      expect((await results.single).kind, ScanResolutionKind.noMatch);
    },
  );

  test(
    'failed server recognition cannot enter review even if a stale callback still contains a candidate',
    () async {
      final source = ApiScanResultSource(
        api: _FakeScanApi(
          const ScanRecognitionDto(
            scanId: 'scan-failed',
            recognitionStatus: 'failed',
            results: [
              ScanResultDto(
                index: 1,
                matched: true,
                candidates: [
                  ScanCandidateDto(
                    cardRef: 'incomplete-card',
                    name: 'Recognized Name Only',
                    setName: 'Test Set',
                    objectType: 'tcg',
                    setCode: 'TST',
                    cardNumber: '001/100',
                    confidence: 95,
                  ),
                ],
              ),
            ],
            quota: _freeQuota,
          ),
        ),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final result = await source.photo();

      expect(result.kind, ScanResolutionKind.failed);
      expect(result.cardRef, isNull);
    },
  );

  test(
    'retry reuses the failed image because retry must not reopen capture',
    () async {
      final picker = _FakeScanImagePicker();
      final api = _FakeScanApi(_matchedRecognition);
      final cardRecognizer = _FakeScanCardRecognizer();
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: picker,
        cardRecognizer: cardRecognizer,
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final first = await source.photo();
      await source.retry(
        imageBytes: first.imageBytes,
        fileName: first.imageFileName,
      );

      expect(picker.sources, [ScanImageSource.camera]);
      expect(api.callCount, 2);
      expect(cardRecognizer.lastBytes, Uint8List.fromList([1, 2, 3]));
    },
  );

  test(
    'retry reuses an uncertain request id because a late success must not spend Free quota twice',
    () async {
      final api = _FakeScanApi(
        _matchedRecognition,
        failures: const [
          ScanApiException(
            scanRequestTimeoutMessage,
            code: scanRequestTimeoutCode,
          ),
        ],
      );
      final recognizer = _FakeScanCardRecognizer();
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: recognizer,
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final failed = await source.photo();
      await source.retry(
        imageBytes: failed.imageBytes,
        fileName: failed.imageFileName,
      );

      expect(api.requestIds, hasLength(2));
      expect(api.requestIds[1], api.requestIds[0]);
      expect(
        recognizer.processCount,
        1,
        reason: 'Network retry reuses completed local recognition.',
      );
      await source.retry(
        imageBytes: failed.imageBytes,
        fileName: failed.imageFileName,
      );
      expect(recognizer.processCount, 2, reason: 'Successful recognition releases retry work.');
      expect(api.requestIds[2], isNot(api.requestIds[1]));
    },
  );

  test('removing an in-flight image prevents a late failure from retaining retry work', () async {
    final gate = Completer<void>();
    final api = _FakeScanApi(
      _matchedRecognition,
      failures: const [
        ScanApiException(scanRequestTimeoutMessage, code: scanRequestTimeoutCode),
      ],
      beforeResult: gate.future,
    );
    final recognizer = _FakeScanCardRecognizer();
    final source = ApiScanResultSource(
      api: api,
      session: () => _session,
      imagePicker: _FakeScanImagePicker(),
      cardRecognizer: recognizer,
      appInfo: () async => const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
    );
    final image = ScanImage(bytes: Uint8List.fromList([1, 2, 3]), fileName: 'removed.jpg');

    final first = source.recognize(image);
    while (api.callCount == 0) {
      await Future<void>.delayed(Duration.zero);
    }
    source.releaseImage(image.bytes);
    gate.complete();
    expect((await first).kind, ScanResolutionKind.failed);
    expect((await source.retry(imageBytes: image.bytes, fileName: image.fileName)).kind,
        ScanResolutionKind.matched);
    expect(recognizer.processCount, 2);
    expect(api.requestIds[1], isNot(api.requestIds[0]));
  });

  test(
    'retry reuses the request id when a consumed success has no usable result because a new id would double charge',
    () async {
      final api = _FakeScanApi(
        const ScanRecognitionDto(
          scanId: 'scan-inconsistent',
          recognitionStatus: 'success',
          results: [],
          quota: _freeQuota,
        ),
      );
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final failed = await source.photo();
      expect(failed.kind, ScanResolutionKind.failed);
      await source.retry(
        imageBytes: failed.imageBytes,
        fileName: failed.imageFileName,
      );

      expect(api.requestIds, hasLength(2));
      expect(api.requestIds[1], api.requestIds[0]);
    },
  );

  test(
    'retry reuses the request id when a success response cannot be parsed because the server may already have charged it',
    () async {
      final api = _FakeScanApi(
        _matchedRecognition,
        failures: const [
          ScanApiException('Invalid success response.', statusCode: 200),
        ],
      );
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final failed = await source.photo();
      expect(failed.kind, ScanResolutionKind.failed);
      await source.retry(
        imageBytes: failed.imageBytes,
        fileName: failed.imageFileName,
      );

      expect(api.requestIds, hasLength(2));
      expect(api.requestIds[1], api.requestIds[0]);
    },
  );

  test(
    'picker cancellation does not call recognition because cancelling capture is not a failed scan',
    () async {
      final api = _FakeScanApi(_matchedRecognition);
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: _FakeScanImagePicker(cancelled: true),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      expect(await source.library(), isEmpty);
      expect(api.callCount, 0);
    },
  );

  test(
    'recognition failure keeps the selected image because Retry must resend the same card',
    () async {
      final source = ApiScanResultSource(
        api: _FakeScanApi(_matchedRecognition, failure: StateError('offline')),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final result = await source.photo();

      expect(result.kind, ScanResolutionKind.failed);
      expect(result.imageBytes, Uint8List.fromList([1, 2, 3]));
      expect(result.imageFileName, 'scan.jpg');
    },
  );

  test(
    'library recognizes up to ten selected images independently because each imported card needs its own scan record',
    () async {
      final picker = _FakeScanImagePicker(batchCount: 12);
      final api = _FakeScanApi(_matchedRecognition);
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: picker,
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final pendingResults = await source.library();
      final results = await Future.wait(pendingResults);

      expect(picker.batchLimits, [10]);
      expect(results, hasLength(10));
      expect(
        results.every((result) => result.kind == ScanResolutionKind.matched),
        isTrue,
      );
      expect(api.callCount, 10);
    },
  );

  test(
    'gallery queues the first photo before the next selected photo finishes reading',
    () async {
      final picker = _ProgressiveScanImagePicker();
      final selected = <String>[];
      final source = ApiScanResultSource(
        api: _FakeScanApi(_matchedRecognition),
        session: () => _session,
        imagePicker: picker,
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final library = source.library(
        maxItems: 2,
        onSelected: (image, _) => selected.add(image.fileName),
      );
      await picker.firstDelivered.future;
      expect(selected, ['scan-0.jpg']);
      picker.releaseSecond.complete();
      final pending = await library;
      expect(selected, ['scan-0.jpg', 'scan-1.jpg']);
      expect(await Future.wait(pending), hasLength(2));
    },
  );

  test(
    'library submits reservations in picker order because the last Free slots belong to the earliest Queue items',
    () async {
      final firstHash = Completer<void>();
      final api = _FakeScanApi(_matchedRecognition);
      final source = ApiScanResultSource(
        api: api,
        session: () => _session,
        imagePicker: _FakeScanImagePicker(batchCount: 2),
        cardRecognizer: _OrderedScanCardRecognizer(firstHash.future),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
      );

      final pending = await source.library();
      await Future<void>.delayed(Duration.zero);
      expect(api.fileNames, isEmpty);

      firstHash.complete();
      await Future.wait(pending);
      expect(api.fileNames, ['scan-0.jpg', 'scan-1.jpg']);
    },
  );

  test(
    'server reservation updates quota before recognition settles because Processing must show available slots',
    () async {
      final quotas = <ScanQuotaDto>[];
      final source = ApiScanResultSource(
        api: _FakeScanApi(_matchedRecognition),
        session: () => _session,
        imagePicker: _FakeScanImagePicker(),
        cardRecognizer: _FakeScanCardRecognizer(),
        appInfo: () async =>
            const ScanAppInfo(platform: 'iOS', appVersion: '1.0.0'),
        onQuotaChanged: quotas.add,
      );

      await source.photo();

      expect(quotas, [_reservedQuota]);
    },
  );
}

const _session = AuthSession(
  ownerType: OwnerType.anonymous,
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  anonymousId: 'anon-1',
);

const _matchedRecognition = ScanRecognitionDto(
  scanId: 'scan-1',
  recognitionStatus: 'success',
  quota: _freeQuota,
  results: [
    ScanResultDto(
      index: 1,
      matched: true,
      candidates: [
        ScanCandidateDto(
          cardRef: '1',
          name: 'Bushi Tenderfoot',
          setName: 'Champions of Kamigawa',
          objectType: 'tcg',
          setCode: 'CHK',
          cardNumber: '1',
          confidence: 90,
        ),
        ScanCandidateDto(
          cardRef: '2',
          name: 'Devoted Retainer',
          setName: 'Champions of Kamigawa',
          objectType: 'tcg',
          setCode: 'CHK',
          cardNumber: '2',
          confidence: 80,
        ),
      ],
    ),
  ],
);

const _freeQuota = ScanQuotaDto(
  access: ScanQuotaAccess.free,
  limit: 10,
  reserved: 0,
  consumed: 1,
  remaining: 9,
  unlimited: false,
);

const _reservedQuota = ScanQuotaDto(
  access: ScanQuotaAccess.free,
  limit: 10,
  reserved: 1,
  consumed: 0,
  remaining: 9,
  unlimited: false,
);

class _SingleGalleryPicker extends picker.ImagePicker {
  picker.XFile? selection;

  @override
  Future<picker.XFile?> pickImage({
    required picker.ImageSource source,
    double? maxWidth,
    double? maxHeight,
    int? imageQuality,
    picker.CameraDevice preferredCameraDevice = picker.CameraDevice.rear,
    bool requestFullMetadata = true,
  }) async {
    expect(source, picker.ImageSource.gallery);
    expect(requestFullMetadata, isFalse);
    return selection;
  }
}

class _FakeScanImagePicker implements ScanImagePicker {
  _FakeScanImagePicker({this.cancelled = false, this.batchCount = 1});

  final bool cancelled;
  final int batchCount;
  final sources = <ScanImageSource>[];
  final batchLimits = <int>[];

  @override
  Future<ScanImage?> pick(ScanImageSource source) async {
    sources.add(source);
    if (cancelled) return null;
    return ScanImage(
      bytes: Uint8List.fromList([1, 2, 3]),
      fileName: 'scan.jpg',
    );
  }

  @override
  Future<List<ScanImage>> pickMany(
    ScanImageSource source, {
    required int limit,
  }) async {
    sources.add(source);
    batchLimits.add(limit);
    if (cancelled) return const [];
    return [
      for (var index = 0; index < batchCount; index += 1)
        ScanImage(
          bytes: Uint8List.fromList([index + 1]),
          fileName: 'scan-$index.jpg',
        ),
    ];
  }
}

class _ProgressiveScanImagePicker extends _FakeScanImagePicker
    implements StreamingScanImagePicker {
  _ProgressiveScanImagePicker() : super(batchCount: 2);

  final firstDelivered = Completer<void>();
  final releaseSecond = Completer<void>();

  @override
  Future<void> pickManyStreaming(
    ScanImageSource source, {
    required int limit,
    required void Function(ScanImage image) onImage,
  }) async {
    final first = ScanImage(
      bytes: Uint8List.fromList([1]),
      fileName: 'scan-0.jpg',
    );
    onImage(first);
    firstDelivered.complete();
    await releaseSecond.future;
    if (limit > 1) {
      onImage(
        ScanImage(bytes: Uint8List.fromList([2]), fileName: 'scan-1.jpg'),
      );
    }
  }
}

const _hash = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

class _FakeScanApi implements ScanApi, ScanQuotaReservationApi {
  _FakeScanApi(this.result, {this.failure, this.failures = const [], this.beforeResult});

  final ScanRecognitionDto result;
  final Object? failure;
  final List<Object> failures;
  final Future<void>? beforeResult;
  ScanCardHashes? lastHashes;
  String? lastPlatform;
  String? lastCardNumber;
  ScanCardType? lastCardType;
  final requestIds = <String>[];
  final fileNames = <String>[];
  var callCount = 0;
  var reservationCount = 0;

  @override
  Future<ScanQuotaDto> reserveQuota(
    AuthSession session, {
    required String requestId,
    bool localPremiumVerified = false,
  }) async {
    reservationCount += 1;
    return _reservedQuota;
  }

  @override
  Future<ScanQuotaDto> getQuota(
    AuthSession session, {
    bool localPremiumVerified = false,
  }) async => _freeQuota;

  @override
  Future<ScanConfirmationDto> confirmMatch(
    AuthSession session, {
    required String scanId,
    required ScanCollectionItemInput item,
  }) {
    throw UnimplementedError();
  }

  @override
  Future<ScanRecognitionDto> recognizeImage(
    AuthSession session, {
    required ScanCardHashes hashes,
    required String fileName,
    required String platform,
    required String appVersion,
    required String requestId,
    bool localPremiumVerified = false,
    String? cardNumber,
    String? deviceModel,
    String? osVersion,
    ScanCardType cardType = ScanCardType.tcg,
  }) async {
    callCount += 1;
    requestIds.add(requestId);
    fileNames.add(fileName);
    lastHashes = hashes;
    lastPlatform = platform;
    lastCardNumber = cardNumber;
    lastCardType = cardType;
    await beforeResult;
    if (callCount <= failures.length) throw failures[callCount - 1];
    final failure = this.failure;
    if (failure != null) throw failure;
    return result;
  }
}

class _OrderedScanCardRecognizer implements ScanCardRecognizer {
  _OrderedScanCardRecognizer(this.firstReady);

  final Future<void> firstReady;

  @override
  Future<ScanCardHashes> process(
    Uint8List imageBytes, {
    bool allowCropFallback = false,
  }) async {
    if (imageBytes.single == 1) await firstReady;
    return ScanCardHashes(
      r: _hash,
      g: _hash,
      b: _hash,
      cardImageBytes: Uint8List.fromList([4, 5, 6]),
    );
  }
}

class _FakeScanCardRecognizer implements ScanCardRecognizer {
  Uint8List? lastBytes;
  bool? lastAllowCropFallback;
  var processCount = 0;

  @override
  Future<ScanCardHashes> process(
    Uint8List imageBytes, {
    bool allowCropFallback = false,
  }) async {
    processCount += 1;
    lastBytes = imageBytes;
    lastAllowCropFallback = allowCropFallback;
    return ScanCardHashes(
      r: _hash,
      g: _hash,
      b: _hash,
      ocrText: 'LEAFEON EX 200/187 \u30EA\u30FC\u30D5\u30A3\u30A2',
      cardImageBytes: Uint8List.fromList([4, 5, 6]),
    );
  }
}
