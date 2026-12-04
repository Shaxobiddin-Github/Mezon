import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import '../models/models.dart';

class SputnikMap extends StatefulWidget {
  final MapConfigModel mapConfig;
  final List<VendorModel> vendors;
  final LatLng? dropoffPoint;
  final LatLng? courierPoint;
  final List<LatLng> routePoints;
  final LatLng? initialCenter;
  final ValueChanged<VendorModel>? onVendorTap;
  final ValueChanged<LatLng>? onMapTap;

  const SputnikMap({
    super.key,
    required this.mapConfig,
    this.vendors = const [],
    this.dropoffPoint,
    this.courierPoint,
    this.routePoints = const [],
    this.initialCenter,
    this.onVendorTap,
    this.onMapTap,
  });

  @override
  State<SputnikMap> createState() => _SputnikMapState();
}

class _SputnikMapState extends State<SputnikMap> {
  bool _satelliteMode = true;

  @override
  Widget build(BuildContext context) {
    final center = widget.initialCenter ?? widget.mapConfig.center;

    return Stack(
      children: [
        FlutterMap(
          options: MapOptions(
            initialCenter: center,
            initialZoom: widget.mapConfig.defaultZoom,
            minZoom: widget.mapConfig.minZoom,
            maxZoom: widget.mapConfig.maxZoom,
            onTap: (_, point) {
              widget.onMapTap?.call(point);
            },
          ),
          children: [
            if (_satelliteMode) ...[
              TileLayer(
                urlTemplate: widget.mapConfig.satelliteUrl,
                userAgentPackageName: 'uz.guzarexpress.customer',
              ),
              TileLayer(
                urlTemplate: widget.mapConfig.labelsUrl,
                userAgentPackageName: 'uz.guzarexpress.customer',
              ),
            ] else
              TileLayer(
                urlTemplate: widget.mapConfig.streetsUrl,
                userAgentPackageName: 'uz.guzarexpress.customer',
              ),
            if (widget.routePoints.length > 1)
              PolylineLayer(
                polylines: [
                  Polyline(
                    points: widget.routePoints,
                    color: Colors.amber.shade600,
                    strokeWidth: 5,
                  ),
                ],
              ),
            MarkerLayer(
              markers: [
                ...widget.vendors.map((v) {
                  return Marker(
                    point: v.latLng,
                    width: 140,
                    height: 36,
                    child: GestureDetector(
                      onTap: () => widget.onVendorTap?.call(v),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: v.isOpen
                              ? const Color(0xFF065F46)
                              : Colors.blueGrey.shade700,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: Colors.white, width: 2),
                          boxShadow: const [
                            BoxShadow(
                              color: Colors.black38,
                              blurRadius: 4,
                              offset: Offset(0, 2),
                            ),
                          ],
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(
                              Icons.restaurant,
                              color: Colors.amber,
                              size: 14,
                            ),
                            const SizedBox(width: 4),
                            Flexible(
                              child: Text(
                                v.name,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                }),
                if (widget.dropoffPoint != null)
                  Marker(
                    point: widget.dropoffPoint!,
                    width: 40,
                    height: 40,
                    child: const Icon(
                      Icons.location_pin,
                      color: Colors.redAccent,
                      size: 38,
                    ),
                  ),
                if (widget.courierPoint != null)
                  Marker(
                    point: widget.courierPoint!,
                    width: 42,
                    height: 42,
                    child: Container(
                      decoration: BoxDecoration(
                        color: Colors.lightBlue.shade700,
                        shape: BoxShape.circle,
                        border: Border.all(color: Colors.white, width: 2.5),
                      ),
                      child: const Icon(
                        Icons.delivery_dining,
                        color: Colors.white,
                        size: 22,
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ),
        Positioned(
          top: 12,
          right: 12,
          child: Material(
            elevation: 3,
            borderRadius: BorderRadius.circular(10),
            color: Colors.white.withValues(alpha: 0.94),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                InkWell(
                  onTap: () => setState(() => _satelliteMode = true),
                  borderRadius: const BorderRadius.horizontal(
                    left: Radius.circular(10),
                  ),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: _satelliteMode
                          ? const Color(0xFF059669)
                          : Colors.transparent,
                      borderRadius: const BorderRadius.horizontal(
                        left: Radius.circular(10),
                      ),
                    ),
                    child: Text(
                      '🛰️ Sputnik',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: _satelliteMode ? Colors.white : Colors.black87,
                      ),
                    ),
                  ),
                ),
                InkWell(
                  onTap: () => setState(() => _satelliteMode = false),
                  borderRadius: const BorderRadius.horizontal(
                    right: Radius.circular(10),
                  ),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: !_satelliteMode
                          ? const Color(0xFF059669)
                          : Colors.transparent,
                      borderRadius: const BorderRadius.horizontal(
                        right: Radius.circular(10),
                      ),
                    ),
                    child: Text(
                      '🗺️ Ko‘cha',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: !_satelliteMode ? Colors.white : Colors.black87,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
