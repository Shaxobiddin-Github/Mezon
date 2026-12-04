import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import '../config/api_config.dart';
import '../models/models.dart';
import '../services/api_service.dart';
import '../widgets/sputnik_map.dart';
import 'order_tracking_screen.dart';

class CheckoutMapScreen extends StatefulWidget {
  final VendorModel vendor;
  final MapConfigModel mapConfig;
  final List<Map<String, dynamic>> cartItems;
  final int subtotalUzs;

  const CheckoutMapScreen({
    super.key,
    required this.vendor,
    required this.mapConfig,
    required this.cartItems,
    required this.subtotalUzs,
  });

  @override
  State<CheckoutMapScreen> createState() => _CheckoutMapScreenState();
}

class _CheckoutMapScreenState extends State<CheckoutMapScreen> {
  LatLng? _dropoffPoint;
  QuoteModel? _quote;
  bool _quoting = false;
  bool _submitting = false;
  String _paymentMethod = 'ONLINE';

  final _addressController =
      TextEditingController(text: 'Kattaqo‘rg‘on sh., ');
  final _noteController = TextEditingController();

  @override
  void initState() {
    super.initState();
    // Default sample dropoff ~2km from vendor so user sees immediate quote
    final initialDrop = LatLng(
      widget.vendor.lat + 0.012,
      widget.vendor.lng + 0.012,
    );
    _selectDropoff(initialDrop);
  }

  @override
  void dispose() {
    _addressController.dispose();
    _noteController.dispose();
    super.dispose();
  }

  Future<void> _selectDropoff(LatLng point) async {
    setState(() {
      _dropoffPoint = point;
      _quoting = true;
    });
    try {
      final quote = await ApiService.instance.getDeliveryQuote(
        widget.vendor.id,
        point.latitude,
        point.longitude,
      );
      if (mounted) {
        setState(() {
          _quote = quote;
          _quoting = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => _quoting = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString())),
        );
      }
    }
  }

  Future<void> _placeOrder() async {
    if (_dropoffPoint == null || _quote == null) return;
    setState(() => _submitting = true);

    try {
      final itemsPayload = widget.cartItems.map((entry) {
        final product = entry['product'] as ProductModel;
        return {
          'productId': product.id,
          'quantity': entry['quantity'] as int,
        };
      }).toList();

      OrderModel order = await ApiService.instance.createOrder(
        vendorId: widget.vendor.id,
        items: itemsPayload,
        paymentMethod: _paymentMethod,
        dropoffLat: _dropoffPoint!.latitude,
        dropoffLng: _dropoffPoint!.longitude,
        dropoffAddress: _addressController.text.trim().isEmpty
            ? 'Xaritada belgilangan nuqta'
            : _addressController.text.trim(),
        customerNote: _noteController.text,
      );

      if (_paymentMethod == 'ONLINE' && mounted) {
        final confirmed = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (ctx) => AlertDialog(
            title: const Text('Onlayn To‘lov (Escrow)'),
            content: Text(
              'Jami summa: ${formatUzs(order.totalUzs)}\n\n'
              'Pul xavfsiz Escrow hisobida ushlab turiladi: ovqat olingach kafega (${formatUzs(order.itemsSubtotalUzs)}), '
              'yetkazilgach kuryerga (${formatUzs(order.deliveryFeeUzs)}) o‘tkaziladi.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Keyinroq'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('To‘lovni tasdiqlash'),
              ),
            ],
          ),
        );

        if (confirmed == true) {
          order = await ApiService.instance.confirmSandboxPayment(order.id);
        }
      }

      if (!mounted) return;
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(
          builder: (_) => OrderTrackingScreen(
            orderId: order.id,
            mapConfig: widget.mapConfig,
          ),
        ),
        (route) => route.isFirst,
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(e.toString().replaceFirst('Exception: ', '')),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final deliveryFee = _quote?.deliveryFeeUzs ?? 0;
    final total = widget.subtotalUzs + deliveryFee;

    return Scaffold(
      appBar: AppBar(title: const Text('Yetkazish manzili va to‘lov')),
      body: Column(
        children: [
          SizedBox(
            height: 270,
            child: Stack(
              children: [
                SputnikMap(
                  mapConfig: widget.mapConfig,
                  vendors: [widget.vendor],
                  dropoffPoint: _dropoffPoint,
                  routePoints: _quote?.geometry ?? [],
                  initialCenter: widget.vendor.latLng,
                  onMapTap: _selectDropoff,
                ),
                Positioned(
                  bottom: 10,
                  left: 10,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.black87,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: const Text(
                      'Yetkazish joyini tanlash uchun xaritani bosing',
                      style: TextStyle(color: Colors.white, fontSize: 11),
                    ),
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
                  if (_quoting)
                    const LinearProgressIndicator()
                  else if (_quote != null)
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF3C7),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: Colors.amber.shade300),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            'Masofa: ${_quote!.distanceKm} km (${_quote!.routingSource})',
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          Text(
                            '~${(_quote!.estimatedDurationSec / 60).ceil()} daq • ${formatUzs(deliveryFee)}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              color: Color(0xFF065F46),
                            ),
                          ),
                        ],
                      ),
                    ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: _addressController,
                    decoration: const InputDecoration(
                      labelText: 'Aniq manzil (mahalla, ko‘cha, uy)',
                      border: OutlineInputBorder(),
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _noteController,
                    decoration: const InputDecoration(
                      labelText: 'Kafe yoki kuryerga izoh (ixtiyoriy)',
                      border: OutlineInputBorder(),
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 14),
                  const Text(
                    'To‘lov turi',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 8),
                  SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(
                        value: 'ONLINE',
                        icon: Icon(Icons.credit_card),
                        label: Text('Onlayn (Escrow)'),
                      ),
                      ButtonSegment(
                        value: 'CASH',
                        icon: Icon(Icons.payments_outlined),
                        label: Text('Naqd pul'),
                      ),
                    ],
                    selected: {_paymentMethod},
                    onSelectionChanged: (sel) =>
                        setState(() => _paymentMethod = sel.first),
                  ),
                  const Divider(),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Mahsulotlar:'),
                      Text(formatUzs(widget.subtotalUzs)),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Yetkazib berish:'),
                      Text(formatUzs(deliveryFee)),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text(
                        'Jami to‘lov:',
                        style: TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      Text(
                        formatUzs(total),
                        style: const TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                          color: Color(0xFF059669),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  FilledButton(
                    onPressed: (_submitting || _quote == null)
                        ? null
                        : _placeOrder,
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF059669),
                      padding: const EdgeInsets.symmetric(vertical: 15),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                    ),
                    child: _submitting
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : Text(
                            'Buyurtma berish • ${formatUzs(total)}',
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
