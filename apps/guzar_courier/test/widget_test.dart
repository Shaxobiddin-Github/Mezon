import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:guzar_courier/main.dart';

void main() {
  testWidgets('GuzarCourierApp renders Login screen when unauthenticated',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const GuzarCourierApp());
    await tester.pumpAndSettle();

    expect(find.text('Guzar Kuryer'), findsOneWidget);
    expect(find.text('Kirish'), findsOneWidget);
  });
}
