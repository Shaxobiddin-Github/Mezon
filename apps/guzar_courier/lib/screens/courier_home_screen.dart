import 'package:flutter/material.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import '../config/api_config.dart';
import '../models/models.dart';
import '../services/api_service.dart';
import 'active_order_screen.dart';
import 'login_screen.dart';

class CourierHomeScreen extends StatefulWidget {
  const CourierHomeScreen({super.key});

  @override
  State<CourierHomeScreen> createState() => _CourierHomeScreenState();
}

class _CourierHomeScreenState extends State<CourierHomeScreen> {
  int _tabIndex = 0;
  bool _isOnline = false;
  bool _loading = true;
  CourierUser? _user;
  MapConfigModel? _mapConfig;
  List<CourierOrderModel> _available = [];
  List<CourierOrderModel> _myOrders = [];
  WalletModel? _wallet;
  io.Socket? _socket;

  final _withdrawAmountCtrl = TextEditingController(text: '5000');
  final _withdrawDestCtrl = TextEditingController(text: '8600 ');

  @override
  void initState() {
    super.initState();
    _init();
  }

  @override
  void dispose() {
    _socket?.dispose();
    _withdrawAmountCtrl.dispose();
    _withdrawDestCtrl.dispose();
    super.dispose();
  }

  Future<void> _init() async {
    final user = await ApiService.instance.getSavedUser();
    final mapCfg = await ApiService.instance.getMapConfig();
    if (!mounted) return;
    setState(() {
      _user = user;
      _mapConfig = mapCfg;
      _loading = false;
    });
    await _refreshAll();
    _connectSocket();
  }

  Future<void> _connectSocket() async {
    if (_user?.courierId == null) return;
    final baseUrl = await ApiConfig.getBaseUrl();
    final socket = io.io(
      baseUrl,
      io.OptionBuilder().setTransports(['websocket', 'polling']).build(),
    );
    socket.onConnect((_) {
      socket.emit('join', {'room': 'courier:${_user!.courierId}'});
    });
    socket.on('dispatch:new_order', (_) {
      _refreshAll();
    });
    socket.on('dispatch:order_taken', (_) {
      _refreshAll();
    });
    _socket = socket;
  }

  Future<void> _refreshAll() async {
    try {
      final results = await Future.wait([
        ApiService.instance.getAvailableOrders(),
        ApiService.instance.getMyOrders(),
        ApiService.instance.getMyWallet(),
      ]);
      if (!mounted) return;
      setState(() {
        _available = results[0] as List<CourierOrderModel>;
        _myOrders = results[1] as List<CourierOrderModel>;
        _wallet = results[2] as WalletModel;
      });
    } catch (_) {}
  }

  Future<void> _toggleOnline(bool value) async {
    try {
      await ApiService.instance.updateStatus(
        value,
        lat: 39.8992,
        lng: 66.2565,
      );
      if (!mounted) return;
      setState(() => _isOnline = value);
      await _refreshAll();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _claimOrder(CourierOrderModel order) async {
    try {
      final res = await ApiService.instance.acceptOrder(order.id);
      if (!mounted) return;
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => ActiveOrderScreen(
            order: res.order,
            mapConfig: _mapConfig!,
            courierToVendorRoute: res.courierToVendor,
          ),
        ),
      );
      await _refreshAll();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
      await _refreshAll();
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _user?.fullName ?? 'Kuryer',
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
            ),
            Text(
              _isOnline ? '● Online (Buyurtmalar keladi)' : '○ Offline',
              style: TextStyle(
                fontSize: 11,
                color: _isOnline ? const Color(0xFF059669) : Colors.black54,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
        actions: [
          Switch(
            value: _isOnline,
            activeTrackColor: const Color(0xFF059669),
            onChanged: _toggleOnline,
          ),
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: _refreshAll,
          ),
          IconButton(
            icon: const Icon(Icons.logout),
            onPressed: () async {
              await ApiService.instance.logout();
              if (!context.mounted) return;
              Navigator.of(context).pushReplacement(
                MaterialPageRoute(builder: (_) => const LoginScreen()),
              );
            },
          ),
        ],
      ),
      body: IndexedStack(
        index: _tabIndex,
        children: [
          // TAB 0: RADAR
          RefreshIndicator(
            onRefresh: _refreshAll,
            child: !_isOnline
                ? ListView(
                    padding: const EdgeInsets.all(24),
                    children: [
                      const SizedBox(height: 60),
                      const Icon(
                        Icons.wifi_off,
                        size: 56,
                        color: Colors.black38,
                      ),
                      const SizedBox(height: 12),
                      const Text(
                        'Buyurtmalarni ko‘rish uchun yuqoridagi Online tugmasini yoqing',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 15, color: Colors.black54),
                      ),
                      const SizedBox(height: 16),
                      Center(
                        child: FilledButton(
                          onPressed: () => _toggleOnline(true),
                          child: const Text('Ishga chiqish (Online)'),
                        ),
                      ),
                    ],
                  )
                : _available.isEmpty
                    ? ListView(
                        padding: const EdgeInsets.all(24),
                        children: const [
                          SizedBox(height: 80),
                          Icon(Icons.radar, size: 56, color: Color(0xFF0284C7)),
                          SizedBox(height: 12),
                          Text(
                            'Yaqin radiusda hozircha bo‘sh buyurtma yo‘q.\nYangi buyurtma tushishi bilan shu yerda chiqadi.',
                            textAlign: TextAlign.center,
                          ),
                        ],
                      )
                    : ListView.separated(
                        padding: const EdgeInsets.all(14),
                        itemCount: _available.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 12),
                        itemBuilder: (context, idx) {
                          final o = _available[idx];
                          final distKm =
                              (o.distanceMeters / 1000).toStringAsFixed(2);
                          return Card(
                            elevation: 3,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(16),
                            ),
                            child: Padding(
                              padding: const EdgeInsets.all(16),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Row(
                                    mainAxisAlignment:
                                        MainAxisAlignment.spaceBetween,
                                    children: [
                                      Text(
                                        o.vendorName,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w800,
                                          fontSize: 17,
                                        ),
                                      ),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 10,
                                          vertical: 4,
                                        ),
                                        decoration: BoxDecoration(
                                          color: const Color(0xFFDCFCE7),
                                          borderRadius:
                                              BorderRadius.circular(10),
                                        ),
                                        child: Text(
                                          '+${formatUzs(o.deliveryFeeUzs)}',
                                          style: const TextStyle(
                                            fontWeight: FontWeight.w800,
                                            color: Color(0xFF166534),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    '📍 Olish: ${o.vendorAddress}',
                                    style: const TextStyle(fontSize: 13),
                                  ),
                                  Text(
                                    '🏁 Manzil: ${o.dropoffAddress}',
                                    style: const TextStyle(fontSize: 13),
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    'Masofa: $distKm km • To‘lov: ${o.paymentMethod}',
                                    style: const TextStyle(
                                      fontSize: 12,
                                      color: Colors.black54,
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  FilledButton(
                                    onPressed: () => _claimOrder(o),
                                    style: FilledButton.styleFrom(
                                      backgroundColor: const Color(0xFF0284C7),
                                      padding: const EdgeInsets.symmetric(
                                        vertical: 13,
                                      ),
                                    ),
                                    child: const Text(
                                      'Buyurtmani Qabul Qilish',
                                      style: TextStyle(
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          );
                        },
                      ),
          ),

          // TAB 1: MY ORDERS
          RefreshIndicator(
            onRefresh: _refreshAll,
            child: _myOrders.isEmpty
                ? const Center(child: Text('Sizda buyurtmalar yo‘q'))
                : ListView.separated(
                    padding: const EdgeInsets.all(14),
                    itemCount: _myOrders.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 10),
                    itemBuilder: (context, idx) {
                      final o = _myOrders[idx];
                      return Card(
                        child: ListTile(
                          title: Text(
                            '${o.vendorName} • ${o.orderNumber}',
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          subtitle: Text(
                            '${o.status} • Daromad: ${formatUzs(o.deliveryFeeUzs)}',
                          ),
                          trailing: const Icon(Icons.chevron_right),
                          onTap: () async {
                            await Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) => ActiveOrderScreen(
                                  order: o,
                                  mapConfig: _mapConfig!,
                                ),
                              ),
                            );
                            await _refreshAll();
                          },
                        ),
                      );
                    },
                  ),
          ),

          // TAB 2: WALLET
          SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  padding: const EdgeInsets.all(20),
                  decoration: BoxDecoration(
                    gradient: const LinearGradient(
                      colors: [Color(0xFF0284C7), Color(0xFF0369A1)],
                    ),
                    borderRadius: BorderRadius.circular(18),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Kuryer balansi (0% komissiya)',
                        style: TextStyle(color: Colors.white70, fontSize: 13),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        formatUzs(_wallet?.balanceUzs ?? 0),
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 28,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Text(
                          'Kartaga pul chiqarish',
                          style: TextStyle(fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _withdrawAmountCtrl,
                          keyboardType: TextInputType.number,
                          decoration: const InputDecoration(
                            labelText: 'Summa (so‘m)',
                            border: OutlineInputBorder(),
                            isDense: true,
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _withdrawDestCtrl,
                          decoration: const InputDecoration(
                            labelText: 'Karta raqami',
                            border: OutlineInputBorder(),
                            isDense: true,
                          ),
                        ),
                        const SizedBox(height: 10),
                        FilledButton(
                          onPressed: () async {
                            try {
                              await ApiService.instance.requestWithdrawal(
                                int.parse(_withdrawAmountCtrl.text.trim()),
                                _withdrawDestCtrl.text.trim(),
                              );
                              await _refreshAll();
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text('So‘rov yuborildi!'),
                                  ),
                                );
                              }
                            } catch (e) {
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(
                                    content: Text(
                                      e.toString().replaceFirst('Exception: ', ''),
                                    ),
                                  ),
                                );
                              }
                            }
                          },
                          child: const Text('Yechib olish so‘rovi'),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (i) => setState(() => _tabIndex = i),
        destinations: [
          NavigationDestination(
            icon: Badge(
              isLabelVisible: _available.isNotEmpty,
              label: Text('${_available.length}'),
              child: const Icon(Icons.radar),
            ),
            label: 'Radar',
          ),
          const NavigationDestination(
            icon: Icon(Icons.list_alt),
            label: 'Buyurtmalar',
          ),
          const NavigationDestination(
            icon: Icon(Icons.account_balance_wallet),
            label: 'Hamyon',
          ),
        ],
      ),
    );
  }
}
