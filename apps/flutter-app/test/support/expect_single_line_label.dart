import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

void expectSingleLineLabel(WidgetTester tester, String label) {
  final paragraph = tester.renderObject<RenderParagraph>(find.text(label));
  final boxes = paragraph.getBoxesForSelection(
    TextSelection(baseOffset: 0, extentOffset: label.length),
  );
  expect(boxes.map((box) => box.top).toSet(), hasLength(1), reason: label);
  expect(paragraph.didExceedMaxLines, isFalse, reason: label);
  expect(
    boxes.last.right,
    lessThanOrEqualTo(paragraph.size.width + 0.5),
    reason: label,
  );
  expect(
    boxes.last.bottom,
    lessThanOrEqualTo(paragraph.size.height + 0.5),
    reason: label,
  );
}
