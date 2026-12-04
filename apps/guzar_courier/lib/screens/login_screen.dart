import 'package:flutter/material.dart';
import '../config/api_config.dart';
import '../services/api_service.dart';
import 'courier_home_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _phoneCtrl = TextEditingController(text: '+998903333331');
  final _nameCtrl = TextEditingController();
  final _passCtrl = TextEditingController(text: '123456');
  final _serverCtrl = TextEditingController();

  bool _isRegister = false;
  String _vehicleType = 'CAR';
  bool _loading = false;
  bool _showServer = false;
  String? _error;

  static const _demoCouriers = [
    {'label': '🚕 Jasur (Taksi)', 'phone': '+998903333331'},
    {'label': '🛵 Bekzod (Skuter)', 'phone': '+998903333332'},
    {'label': '🚲 Ali (Velo)', 'phone': '+998903333333'},
    {'label': '🚶 Dilshod (Piyoda)', 'phone': '+998903333334'},
  ];

  @override
  void initState() {
    super.initState();
    ApiConfig.getBaseUrl().then((u) {
      if (mounted) _serverCtrl.text = u;
    });
  }

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _nameCtrl.dispose();
    _passCtrl.dispose();
    _serverCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      if (_serverCtrl.text.trim().isNotEmpty) {
        await ApiConfig.setBaseUrl(_serverCtrl.text);
      }
      if (_isRegister) {
        await ApiService.instance.registerCourier(
          phone: _phoneCtrl.text.trim(),
          fullName: _nameCtrl.text.trim(),
          password: _passCtrl.text,
          vehicleType: _vehicleType,
        );
      } else {
        await ApiService.instance.login(
          _phoneCtrl.text.trim(),
          _passCtrl.text,
        );
      }
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute(builder: (_) => const CourierHomeScreen()),
      );
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0F172A),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Card(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(20),
              ),
              child: Padding(
                padding: const EdgeInsets.all(22),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Container(
                          width: 46,
                          height: 46,
                          decoration: BoxDecoration(
                            color: const Color(0xFF0284C7),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: const Icon(
                            Icons.local_shipping,
                            color: Colors.white,
                          ),
                        ),
                        const SizedBox(width: 12),
                        const Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Guzar Kuryer',
                              style: TextStyle(
                                fontSize: 21,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              'Kattaqo‘rg‘on haydovchi va kuryerlari',
                              style: TextStyle(
                                fontSize: 12,
                                color: Colors.black54,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                    const SizedBox(height: 20),
                    if (_isRegister) ...[
                      TextField(
                        controller: _nameCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Ism-familiya',
                          border: OutlineInputBorder(),
                        ),
                      ),
                      const SizedBox(height: 12),
                      DropdownButtonFormField<String>(
                        initialValue: _vehicleType,
                        decoration: const InputDecoration(
                          labelText: 'Transport turi',
                          border: OutlineInputBorder(),
                        ),
                        items: const [
                          DropdownMenuItem(value: 'CAR', child: Text('🚕 Avtomobil / Taksi')),
                          DropdownMenuItem(value: 'SCOOTER', child: Text('🛵 Skuter / Moto')),
                          DropdownMenuItem(value: 'BIKE', child: Text('🚲 Velosiped')),
                          DropdownMenuItem(value: 'WALK', child: Text('🚶 Piyoda')),
                        ],
                        onChanged: (v) => setState(() => _vehicleType = v!),
                      ),
                      const SizedBox(height: 12),
                    ],
                    TextField(
                      controller: _phoneCtrl,
                      keyboardType: TextInputType.phone,
                      decoration: const InputDecoration(
                        labelText: 'Telefon raqami',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _passCtrl,
                      obscureText: true,
                      decoration: const InputDecoration(
                        labelText: 'Parol',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 8),
                    InkWell(
                      onTap: () => setState(() => _showServer = !_showServer),
                      child: const Padding(
                        padding: EdgeInsets.symmetric(vertical: 6),
                        child: Text(
                          'Server manzili (Wi-Fi / Emulator)',
                          style: TextStyle(fontSize: 12, color: Colors.black54),
                        ),
                      ),
                    ),
                    if (_showServer)
                      TextField(
                        controller: _serverCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Backend URL',
                          border: OutlineInputBorder(),
                          isDense: true,
                        ),
                      ),
                    if (_error != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        _error!,
                        style: const TextStyle(color: Colors.red, fontSize: 13),
                      ),
                    ],
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: _loading ? null : _submit,
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF0284C7),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      child: _loading
                          ? const SizedBox(
                              height: 18,
                              width: 18,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : Text(_isRegister ? 'Ro‘yxatdan o‘tish' : 'Kirish'),
                    ),
                    TextButton(
                      onPressed: () =>
                          setState(() => _isRegister = !_isRegister),
                      child: Text(
                        _isRegister
                            ? 'Hisobingiz bormi? Kirish'
                            : 'Yangi kuryermisiz? Ro‘yxatdan o‘tish',
                      ),
                    ),
                    const Divider(),
                    const Text(
                      'Tezkor demo kuryerlar (parol: 123456):',
                      style: TextStyle(fontSize: 11, color: Colors.black54),
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: _demoCouriers.map((c) {
                        return ActionChip(
                          label: Text(
                            c['label']!,
                            style: const TextStyle(fontSize: 11),
                          ),
                          onPressed: () {
                            _phoneCtrl.text = c['phone']!;
                            _passCtrl.text = '123456';
                          },
                        );
                      }).toList(),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
