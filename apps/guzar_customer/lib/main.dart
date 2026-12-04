import 'package:flutter/material.dart';
import 'screens/home_map_screen.dart';
import 'screens/login_screen.dart';
import 'services/api_service.dart';

void main() {
  runApp(const GuzarCustomerApp());
}

class GuzarCustomerApp extends StatelessWidget {
  const GuzarCustomerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Guzar Express',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF059669),
          brightness: Brightness.light,
        ),
        useMaterial3: true,
      ),
      home: const _StartupGate(),
    );
  }
}

class _StartupGate extends StatefulWidget {
  const _StartupGate();

  @override
  State<_StartupGate> createState() => _StartupGateState();
}

class _StartupGateState extends State<_StartupGate> {
  Widget? _screen;

  @override
  void initState() {
    super.initState();
    _checkAuth();
  }

  Future<void> _checkAuth() async {
    final token = await ApiService.instance.getToken();
    if (!mounted) return;
    setState(() {
      _screen = token != null ? const HomeMapScreen() : const LoginScreen();
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_screen != null) return _screen!;
    return const Scaffold(
      body: Center(child: CircularProgressIndicator()),
    );
  }
}
