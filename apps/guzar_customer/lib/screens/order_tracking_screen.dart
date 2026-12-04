import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import '../config/api_config.dart';
import '../models/models.dart';
import '../services/api_service.dart';
import '../widgets/sputnik_map.dart';

const Map<String, String> _statusUz = {
  'PENDING_PAYMENT': 'To‘lov kutilmoqda',
  'WAITING_VENDOR': 'Kafe tasdiqlashi kutilmoqda',
  'PREPARING': 'Taom tayyorlanmoqda',
  'SEARCHING_COURIER': 'Yaqin kuryer qidirilmoqda...',
  'COURIER_ASSIGNED': 'Kuryer kafega yo‘l oldi',
  'PICKED_UP': 'Kuryer buyurtmani olib kelmoqda!',
  'DELIVERED': 'Yetkazib berildi ✓',
  'CANCELLED': 'Bekor qilindi',
};

class OrderTrackingScreen extends StatefulWidget {
  final String orderId;
  final MapConfigModel? mapConfig;

  const OrderTrackingScreen({
    super.key,
    required this.orderId,
    this.mapConfig,
  });

  @override
  State<OrderTrackingScreen> createState() => _OrderTrackingScreenState();
}

class _OrderTrackingScreenState extends State<OrderTrackingScreen> {
  OrderModel? _order;
  MapConfigModel? _mapConfig;
  LatLng? _courierPoint;
  io.Socket? _socket;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    try {
      final order = await ApiService.instance.getOrderById(widget.orderId);
      final mapCfg =
          widget.mapConfig ?? await ApiService.instance.getMapConfig();
      if (!mounted) return;
      setState(() {
        _order = order;
        _mapConfig = mapCfg;
        _loading = false;
      });
      _connectSocket();
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _connectSocket() async {
    final baseUrl = await ApiConfig.getBaseUrl();
    final socket = io.io(
      baseUrl,
      io.OptionBuilder().setTransports(['websocket', 'polling']).build(),
    );
    socket.onConnect((_) {
      socket.emit('join', {'room': 'order:${widget.orderId}'});
    });
    socket.on('order:status_changed', (_) {
      _refreshOrder();
    });
    socket.on('order:courier_location', (data) {
      if (data is Map && mounted) {
        final lat = (data['lat'] as num?)?.toDouble();
        final lng = (data['lng'] as num?)?.toDouble();
        if (lat != null && lng != null) {
          setState(() => _courierPoint = LatLng(lat, lng));
        }
      }
    });
    _socket = socket;
  }

  Future<void> _refreshOrder() async {
    try {
      final order = await ApiService.instance.getOrderById(widget.orderId);
      if (mounted) setState(() => _order = order);
    } catch (_) {}
  }

  @override
  void dispose() {
    _socket?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_loading || _order == null || _mapConfig == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Buyurtma kuzatuvi')),
        body: const Center(child: CircularProgressIndicator()),
      );
    }

    final o = _order!;
    final canCancel = [
      'PENDING_PAYMENT',
      'WAITING_VENDOR',
      'PREPARING',
      'SEARCHING_COURIER',
      'COURIER_ASSIGNED',
    ].contains(o.status);

    return Scaffold(
      appBar: AppBar(
        title: Text('Buyurtma ${o.orderNumber}'),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: _refreshOrder,
          ),
        ],
      ),
      body: Column(
        children: [
          SizedBox(
            height: 270,
            child: SputnikMap(
              mapConfig: _mapConfig!,
              vendors: o.vendor != null ? [o.vendor!] : [],
              dropoffPoint: o.dropoffLatLng,
              courierPoint: _courierPoint,
              routePoints: o.routeGeometry,
              initialCenter: o.dropoffLatLng,
            ),
          ),
          Expanded(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: const Color(0xFFECFDF5),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: const Color(0xFFA7F3D0)),
                    ),
                    child: Column(
                      children: [
                        Text(
                          _statusUz[o.status] ?? o.status,
                          style: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                            color: Color(0xFF065F46),
                          ),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          '${o.paymentMethod} • ${o.paymentStatus} • ${formatUzs(o.totalUzs)}',
                          style: const TextStyle(
                            fontSize: 12,
                            color: Colors.black54,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  if (o.status != 'DELIVERED' && o.status != 'CANCELLED')
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF3C7),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: Colors.amber.shade400),
                      ),
                      child: Column(
                        children: [
                          const Text(
                            'Kuryerga topshirish kodi (Delivery PIN)',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            o.deliveryPin,
                            style: const TextStyle(
                              fontSize: 30,
                              fontWeight: FontWeight.w900,
                              letterSpacing: 6,
                            ),
                          ),
                        ],
                      ),
                    ),
                  const SizedBox(height: 14),
                  const Text(
                    'Buyurtma tarkibi',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  ...o.items.map(
                    (i) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 3),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text('${i.quantity} × ${i.productNameSnapshot}'),
                          Text(formatUzs(i.lineTotalUzs)),
                        ],
                      ),
                    ),
                  ),
                  const Divider(),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Yetkazib berish:'),
                      Text(formatUzs(o.deliveryFeeUzs)),
                    ],
                  ),
                  if (canCancel) ...[
                    const SizedBox(height: 18),
                    OutlinedButton(
                      onPressed: () async {
                        await ApiService.instance.cancelOrder(o.id);
                        await _refreshOrder();
                      },
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red,
                      ),
                      child: const Text('Buyurtmani bekor qilish'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
