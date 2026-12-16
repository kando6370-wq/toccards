import 'dart:typed_data';

import 'package:flutter/services.dart';

import 'scan_card_recognizer_contract.dart';

class ScanModelDetectionOutputs {
  const ScanModelDetectionOutputs({
    required this.detections,
    required this.detectionShape,
    required this.masks,
    required this.maskShape,
  });

  final Float32List detections;
  final List<int> detectionShape;
  // Float32List probabilities on iOS, bit-packed foreground pixels on Android.
  final List<num> masks;
  final List<int> maskShape;
}

class ScanModelRuntime {
  const ScanModelRuntime();

  static const maskThreshold = 0.5;
  static const _channel = MethodChannel('com.cardai.tcg/scan-model-runtime');

  Future<ScanModelDetectionOutputs> runDetection(Float32List tensor) async {
    try {
      final result = await _channel.invokeMapMethod<Object?, Object?>(
        'runDetection',
        {'tensor': tensor, 'mask_threshold': maskThreshold},
      );
      if (result == null) throw const FormatException();
      final detections = result['dets'];
      final detectionShape = result['dets_shape'];
      final masks = result['masks'];
      final bits = result['mask_bits'];
      final maskShape = result['masks_shape'];
      if (detections is! Float32List ||
          detectionShape is! List ||
          (masks is! Float32List && bits is! Uint8List) ||
          maskShape is! List) {
        throw const FormatException();
      }
      return ScanModelDetectionOutputs(
        detections: detections,
        detectionShape: _shape(detectionShape),
        masks: bits is Uint8List ? bits : masks as Float32List,
        maskShape: _shape(maskShape),
      );
    } on PlatformException catch (error) {
      throw ScanImageProcessingException(
        error.message ?? 'The card detector could not run on this device.',
      );
    } on FormatException {
      throw const ScanImageProcessingException(
        'The native card detector returned an invalid result.',
      );
    }
  }

  static List<int> _shape(List<Object?> values) {
    final shape = <int>[];
    for (final value in values) {
      if (value is! int || value <= 0) throw const FormatException();
      shape.add(value);
    }
    return shape;
  }
}
