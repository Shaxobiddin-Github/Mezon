import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';
import '../config/api_config.dart';
import '../models/models.dart';
import '../services/api_service.dart';

class ActiveOrderScreen extends StatefulWidget {
  final CourierOrderModel order;
  final MapConfigModel mapConfig;
  final List<LatLng> courierToVendorRoute;

  const ActiveOrderScreen({
    super.key,
    required this.order,
    required this.mapConfig,
    this.courierToVendorRoute = const [],
  });

  @override
  State<ActiveOrderScreen> createState() => _ActiveOrderScreenState();
}

class _ActiveOrderScreenState extends State<ActiveOrderScreen> {
  late CourierOrderModel _order;
  LatLng _courierPos = const LatLng(39.8992, 66.2565);
  bool _satellite = true;
  bool _busy = false;
  final _pinCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _order = widget.order;
  }

  @override
  void dispose() {
    _pinCtrl.dispose();
    super.dispose();
  }

  Future<void> _openNavigator(bool toVendor) async {
    final target = toVendor ? _order.vendorLatLng : _order.dropoffLatLng;
    final yandexUri = Uri.parse(
      'yandexnavi://build_route_on_map?lat_to=${target.latitude}&lon_to=${target.longitude}',
    );
    final googleUri = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${target.latitude},${target.longitude}',
    );

    if (await canLaunchUrl(yandexUri)) {
      await launchUrl(yandexUri, mode: LaunchMode.externalApplication);
    } else {
      await launchUrl(googleUri, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _simulateStep() async {
    final target = _order.status == 'COURIER_ASSIGNED'
        ? _order.vendorLatLng
        : _order.dropoffLatLng;
    final nextLat =
        _courierPos.latitude + (target.latitude - _courierPos.latitude) * 0.4;
    final nextLng = _courierPos.longitude +
        (target.longitude - _courierPos.longitude) * 0.4;

    setState(() => _courierPos = LatLng(nextLat, nextLng));
    try {
      await ApiService.instance.updateLocation(nextLat, nextLng);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('GPS lokatsiya mijozga yuborildi!')),
        );
      }
    } catch (_) {}
  }

  Future<void> _submitPin() async {
    final pin = _pinCtrl.text.trim();
    if (pin.length < 4) return;
    setState(() => _busy = true);
    try {
      late CourierOrderModel updated;
      if (_order.status == 'COURIER_ASSIGNED') {
        updated = await ApiService.instance.confirmPickup(_order.id, pin);
      } else {
        updated = await ApiService.instance.confirmDelivery(_order.id, pin);
      }
      _pinCtrl.clear();
      if (!mounted) return;
      setState(() => _order = updated);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            updated.status == 'PICKED_UP'
                ? 'Mahsulot olindi! Endi mijozga yetkazing.'
                : 'Buyurtma topshirildi! Balansingizga qo‘shildi.',
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isGoingToVendor = _order.status == 'COURIER_ASSIGNED';
    final isGoingToCustomer = _order.status == 'PICKED_UP';

    return Scaffold(
      appBar: AppBar(title: Text('Buyurtma ${_order.orderNumber}')),
      body: Column(
        children: [
          SizedBox(
            height: 270,
            child: Stack(
              children: [
                FlutterMap(
                  options: MapOptions(
                    initialCenter: _order.vendorLatLng,
                    initialZoom: 13.5,
                  ),
                  children: [
                    if (_satellite) ...[
                      TileLayer(
                        urlTemplate: widget.mapConfig.satelliteUrl,
                        userAgentPackageName: 'uz.guzarexpress.courier',
                      ),
                      TileLayer(
                        urlTemplate: widget.mapConfig.labelsUrl,
                        userAgentPackageName: 'uz.guzarexpress.courier',
                      ),
                    ] else
                      TileLayer(
                        urlTemplate: widget.mapConfig.streetsUrl,
                        userAgentPackageName: 'uz.guzarexpress.courier',
                      ),
                    if (widget.courierToVendorRoute.length > 1)
                      PolylineLayer(
                        polylines: [
                          Polyline(
                            points: widget.courierToVendorRoute,
                            color: Colors.lightBlueAccent,
                            strokeWidth: 4,
                          ),
                        ],
                      ),
                    if (_order.routeGeometry.length > 1)
                      PolylineLayer(
                        polylines: [
                          Polyline(
                            points: _order.routeGeometry,
                            color: Colors.amber,
                            strokeWidth: 5,
                          ),
                        ],
                      ),
                    MarkerLayer(
                      markers: [
                        Marker(
                          point: _courierPos,
                          width: 38,
                          height: 38,
                          child: Container(
                            decoration: BoxDecoration(
                              color: Colors.blue.shade700,
                              shape: BoxShape.circle,
                              border: Border.all(color: Colors.white, width: 2),
                            ),
                            child: const Icon(
                              Icons.delivery_dining,
                              color: Colors.white,
                              size: 20,
                            ),
                          ),
                        ),
                        Marker(
                          point: _order.vendorLatLng,
                          width: 38,
                          height: 38,
                          child: const Icon(
                            Icons.store,
                            color: Color(0xFF059669),
                            size: 34,
                          ),
                        ),
                        Marker(
                          point: _order.dropoffLatLng,
                          width: 38,
                          height: 38,
                          child: const Icon(
                            Icons.location_pin,
                            color: Colors.redAccent,
                            size: 36,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                Positioned(
                  top: 10,
                  right: 10,
                  child: FilledButton.tonal(
                    onPressed: () => setState(() => _satellite = !_satellite),
                    child: Text(_satellite ? '🛰️ Sputnik' : '🗺️ Ko‘cha'),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            isGoingToVendor
                                ? '1-bosqich: Kafega boring (${_order.vendorName})'
                                : isGoingToCustomer
                                    ? '2-bosqich: Mijozga yetkazing'
                                    : 'Holat: ${_order.status}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 16,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text('🍽️ Kafe: ${_order.vendorAddress}'),
                          Text('🏠 Mijoz: ${_order.dropoffAddress}'),
                          const SizedBox(height: 6),
                          Text(
                            'Daromad: ${formatUzs(_order.deliveryFeeUzs)} • To‘lov: ${_order.paymentMethod}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w700,
                              color: Color(0xFF059669),
                            ),
                          ),
                          if (_order.paymentMethod == 'CASH')
                            Text(
                              'Naqd yig‘ish: ${formatUzs(_order.totalUzs)} (Kafega: ${formatUzs(_order.itemsSubtotalUzs)})',
                              style: const TextStyle(
                                fontSize: 12,
                                color: Colors.deepOrange,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () => _openNavigator(isGoingToVendor),
                          icon: const Icon(Icons.navigation),
                          label: const Text('Navigatorni ochish'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _simulateStep,
                          icon: const Icon(Icons.my_location),
                          label: const Text('GPS siljitish'),
                        ),
                      ),
                    ],
                  ),
                  if (isGoingToVendor || isGoingToCustomer) ...[
                    const SizedBox(height: 16),
                    TextField(
                      controller: _pinCtrl,
                      keyboardType: TextInputType.number,
                      maxLength: 4,
                      decoration: InputDecoration(
                        labelText: isGoingToVendor
                            ? 'Kafe ekranidagi 4 xonali Pickup PIN'
                            : 'Mijoz ekranidagi 4 xonali Delivery PIN',
                        border: const OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 8),
                    FilledButton(
                      onPressed: _busy ? null : _submitPin,
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF059669),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      child: _busy
                          ? const CircularProgressIndicator(color: Colors.white)
                          : Text(
                              isGoingToVendor
                                  ? 'Kafedan oldim (PIN tasdiqlash)'
                                  : 'Mijozga topshirdim (PIN tasdiqlash)',
                              style: const TextStyle(fontWeight: FontWeight.w700),
                            ),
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
