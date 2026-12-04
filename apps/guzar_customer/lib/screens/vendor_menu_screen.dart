import 'package:flutter/material.dart';
import '../config/api_config.dart';
import '../models/models.dart';
import '../services/api_service.dart';
import 'checkout_map_screen.dart';

class VendorMenuScreen extends StatefulWidget {
  final String vendorId;
  final VendorModel initialVendor;
  final MapConfigModel mapConfig;

  const VendorMenuScreen({
    super.key,
    required this.vendorId,
    required this.initialVendor,
    required this.mapConfig,
  });

  @override
  State<VendorMenuScreen> createState() => _VendorMenuScreenState();
}

class _VendorMenuScreenState extends State<VendorMenuScreen> {
  late VendorModel _vendor;
  bool _loading = true;
  final Map<String, int> _cart = {};

  @override
  void initState() {
    super.initState();
    _vendor = widget.initialVendor;
    _fetchDetail();
  }

  Future<void> _fetchDetail() async {
    try {
      final detail = await ApiService.instance.getVendorDetail(widget.vendorId);
      if (mounted) {
        setState(() {
          _vendor = detail;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  int get _totalItems => _cart.values.fold(0, (a, b) => a + b);

  int get _subtotalUzs {
    int sum = 0;
    for (final p in _vendor.products) {
      final qty = _cart[p.id] ?? 0;
      sum += p.priceUzs * qty;
    }
    return sum;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(_vendor.name),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : Column(
              children: [
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(16),
                  color: const Color(0xFFECFDF5),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _vendor.addressText,
                        style: const TextStyle(
                          fontWeight: FontWeight.w600,
                          fontSize: 13,
                        ),
                      ),
                      if (_vendor.description != null) ...[
                        const SizedBox(height: 4),
                        Text(
                          _vendor.description!,
                          style: const TextStyle(
                            fontSize: 12,
                            color: Colors.black54,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                Expanded(
                  child: ListView.separated(
                    padding: const EdgeInsets.all(14),
                    itemCount: _vendor.products.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 10),
                    itemBuilder: (context, idx) {
                      final product = _vendor.products[idx];
                      final qty = _cart[product.id] ?? 0;
                      return Card(
                        elevation: 1,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      product.categoryName,
                                      style: const TextStyle(
                                        fontSize: 11,
                                        color: Colors.black45,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      product.name,
                                      style: TextStyle(
                                        fontSize: 16,
                                        fontWeight: FontWeight.w700,
                                        color: product.isAvailable
                                            ? Colors.black87
                                            : Colors.black38,
                                      ),
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      formatUzs(product.priceUzs),
                                      style: const TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w700,
                                        color: Color(0xFF059669),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (!product.isAvailable)
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.red.shade50,
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    'Stop-listda',
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: Colors.red.shade700,
                                    ),
                                  ),
                                )
                              else if (qty == 0)
                                FilledButton.tonal(
                                  onPressed: () =>
                                      setState(() => _cart[product.id] = 1),
                                  child: const Text('+ Qo‘shish'),
                                )
                              else
                                Row(
                                  children: [
                                    IconButton.filledTonal(
                                      onPressed: () {
                                        setState(() {
                                          if (qty <= 1) {
                                            _cart.remove(product.id);
                                          } else {
                                            _cart[product.id] = qty - 1;
                                          }
                                        });
                                      },
                                      icon: const Icon(Icons.remove, size: 18),
                                    ),
                                    Padding(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                      ),
                                      child: Text(
                                        '$qty',
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w800,
                                          fontSize: 16,
                                        ),
                                      ),
                                    ),
                                    IconButton.filled(
                                      onPressed: () => setState(
                                        () => _cart[product.id] = qty + 1,
                                      ),
                                      icon: const Icon(Icons.add, size: 18),
                                    ),
                                  ],
                                ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ],
            ),
      bottomNavigationBar: _totalItems > 0
          ? SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: FilledButton(
                  onPressed: !_vendor.isOpen
                      ? null
                      : () {
                          final selectedItems = _vendor.products
                              .where((p) => (_cart[p.id] ?? 0) > 0)
                              .map((p) => {
                                    'product': p,
                                    'quantity': _cart[p.id]!,
                                  })
                              .toList();
                          Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => CheckoutMapScreen(
                                vendor: _vendor,
                                mapConfig: widget.mapConfig,
                                cartItems: selectedItems,
                                subtotalUzs: _subtotalUzs,
                              ),
                            ),
                          );
                        },
                  style: FilledButton.styleFrom(
                    backgroundColor: const Color(0xFF059669),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 20,
                      vertical: 15,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        '$_totalItems ta mahsulot • Manzilni tanlash',
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      Text(
                        formatUzs(_subtotalUzs),
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                    ],
                  ),
                ),
              ),
            )
          : null,
    );
  }
}
