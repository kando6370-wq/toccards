import 'package:flutter/material.dart';

/// Keeps collection actions side by side when both labels fit at system size.
class CollectionBulkActions extends StatelessWidget {
  const CollectionBulkActions({
    super.key,
    required this.add,
    required this.delete,
  });

  final OutlinedButton add;
  final OutlinedButton delete;

  @override
  Widget build(BuildContext context) {
    const gap = 10.0;
    if (Theme.of(context).platform != TargetPlatform.android) {
      return Row(
        children: [
          Expanded(child: add),
          const SizedBox(width: gap),
          Expanded(child: delete),
        ],
      );
    }
    return LayoutBuilder(
      builder: (context, constraints) {
        final half = BoxConstraints(minWidth: (constraints.maxWidth - gap) / 2);
        return OutlinedButtonTheme(
          data: OutlinedButtonThemeData(
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 8),
            ),
          ),
          child: OverflowBar(
            spacing: gap,
            overflowSpacing: 4,
            overflowAlignment: OverflowBarAlignment.center,
            children: [
              ConstrainedBox(constraints: half, child: add),
              ConstrainedBox(constraints: half, child: delete),
            ],
          ),
        );
      },
    );
  }
}
