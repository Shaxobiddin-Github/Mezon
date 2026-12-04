import 'package:flutter/material.dart';
import 'screens/courier_home_screen.dart';
import 'screens/login_screen.dart';
import 'services/api_service.dart';

void main() {
  runApp(const GuzarCourierApp());
}

class GuzarCourierApp extends StatelessWidget {
  const GuzarCourierApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Guzar Kuryer',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF0284C7),
          brightness: Brightness.light,
        ),
        useMaterial3: true,
      ),
      home: const _CourierGate(),
    );
  }
}

class _CourierGate extends StatefulWidget {
  const _CourierGate();

  @override
  State<_CourierGate> createState() => _CourierGateState();
}

class _CourierGateState extends State<_CourierGate> {
  Widget? _screen;

  @override
  void initState() {
    super.initState();
    _check();
  }

  Future<void> _check() async {
    final token = await ApiService.instance.getToken();
    if (!mounted) return;
    setState(() {
      _screen =
          token != null ? const CourierHomeScreen() : const LoginScreen();
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_screen != null) return _screen!;
    return const Scaffold(body: Center(child: CircularProgressIndicator()));
  }
}
