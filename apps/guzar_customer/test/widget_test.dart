import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:guzar_customer/main.dart';

void main() {
  testWidgets('GuzarCustomerApp renders Login screen when unauthenticated',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const GuzarCustomerApp());
    await tester.pumpAndSettle();

    expect(find.text('Guzar Express'), findsOneWidget);
    expect(find.text('Kirish'), findsOneWidget);
  });
}
