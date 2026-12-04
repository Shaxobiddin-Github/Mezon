import 'package:latlong2/latlong.dart';

class CourierUser {
  final String id;
  final String phone;
  final String fullName;
  final String role;
  final String? courierId;

  CourierUser({
    required this.id,
    required this.phone,
    required this.fullName,
    required this.role,
    this.courierId,
  });

  factory CourierUser.fromJson(Map<String, dynamic> json) {
    return CourierUser(
      id: json['id'] as String,
      phone: json['phone'] as String,
      fullName: json['fullName'] as String,
      role: json['role'] as String,
      courierId: json['courierId'] as String?,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'phone': phone,
        'fullName': fullName,
        'role': role,
        'courierId': courierId,
      };
}

class MapConfigModel {
  final LatLng center;
  final double defaultZoom;
  final double minZoom;
  final double maxZoom;
  final String satelliteUrl;
  final String labelsUrl;
  final String streetsUrl;

  MapConfigModel({
    required this.center,
    required this.defaultZoom,
    required this.minZoom,
    required this.maxZoom,
    required this.satelliteUrl,
    required this.labelsUrl,
    required this.streetsUrl,
  });

  factory MapConfigModel.fromJson(Map<String, dynamic> json) {
    final center = json['center'] as Map<String, dynamic>;
    final layers = json['layers'] as Map<String, dynamic>;
    return MapConfigModel(
      center: LatLng(
        (center['lat'] as num).toDouble(),
        (center['lng'] as num).toDouble(),
      ),
      defaultZoom: (json['defaultZoom'] as num?)?.toDouble() ?? 14,
      minZoom: (json['minZoom'] as num?)?.toDouble() ?? 11,
      maxZoom: (json['maxZoom'] as num?)?.toDouble() ?? 19,
      satelliteUrl: layers['satellite'] as String,
      labelsUrl: layers['labels'] as String,
      streetsUrl: layers['streets'] as String,
    );
  }

  factory MapConfigModel.fallback(String baseUrl) {
    final clean = baseUrl.replaceAll(RegExp(r'/+$'), '');
    return MapConfigModel(
      center: const LatLng(39.8989, 66.2561),
      defaultZoom: 14,
      minZoom: 11,
      maxZoom: 19,
      satelliteUrl: '$clean/api/v1/geo/tiles/satellite/{z}/{x}/{y}',
      labelsUrl: '$clean/api/v1/geo/tiles/labels/{z}/{x}/{y}',
      streetsUrl: '$clean/api/v1/geo/tiles/streets/{z}/{x}/{y}',
    );
  }
}

class CourierOrderModel {
  final String id;
  final String orderNumber;
  final String status;
  final String paymentMethod;
  final int itemsSubtotalUzs;
  final int deliveryFeeUzs;
  final int totalUzs;
  final int distanceMeters;
  final double vendorLat;
  final double vendorLng;
  final String vendorName;
  final String vendorAddress;
  final double dropoffLat;
  final double dropoffLng;
  final String dropoffAddress;
  final String? customerNote;
  final List<LatLng> routeGeometry;
  final List<String> itemSummaries;

  CourierOrderModel({
    required this.id,
    required this.orderNumber,
    required this.status,
    required this.paymentMethod,
    required this.itemsSubtotalUzs,
    required this.deliveryFeeUzs,
    required this.totalUzs,
    required this.distanceMeters,
    required this.vendorLat,
    required this.vendorLng,
    required this.vendorName,
    required this.vendorAddress,
    required this.dropoffLat,
    required this.dropoffLng,
    required this.dropoffAddress,
    this.customerNote,
    required this.routeGeometry,
    required this.itemSummaries,
  });

  LatLng get vendorLatLng => LatLng(vendorLat, vendorLng);
  LatLng get dropoffLatLng => LatLng(dropoffLat, dropoffLng);

  factory CourierOrderModel.fromJson(Map<String, dynamic> json) {
    final vendor = json['vendor'] as Map<String, dynamic>? ?? {};
    final rawGeom = json['routeGeometry'] as List<dynamic>? ?? [];
    final points = rawGeom.map((p) {
      final pair = p as List<dynamic>;
      return LatLng((pair[0] as num).toDouble(), (pair[1] as num).toDouble());
    }).toList();

    final rawItems = json['items'] as List<dynamic>? ?? [];
    final summaries = rawItems.map((e) {
      final m = e as Map<String, dynamic>;
      return '${m['quantity']} × ${m['productNameSnapshot']}';
    }).toList();

    return CourierOrderModel(
      id: json['id'] as String,
      orderNumber: json['orderNumber'] as String,
      status: json['status'] as String,
      paymentMethod: json['paymentMethod'] as String,
      itemsSubtotalUzs: (json['itemsSubtotalUzs'] as num).toInt(),
      deliveryFeeUzs: (json['deliveryFeeUzs'] as num).toInt(),
      totalUzs: (json['totalUzs'] as num).toInt(),
      distanceMeters: (json['distanceMeters'] as num).toInt(),
      vendorLat: (vendor['lat'] as num?)?.toDouble() ?? 39.8989,
      vendorLng: (vendor['lng'] as num?)?.toDouble() ?? 66.2561,
      vendorName: vendor['name'] as String? ?? 'Do‘kon',
      vendorAddress: vendor['addressText'] as String? ?? '',
      dropoffLat: (json['dropoffLat'] as num).toDouble(),
      dropoffLng: (json['dropoffLng'] as num).toDouble(),
      dropoffAddress: json['dropoffAddress'] as String,
      customerNote: json['customerNote'] as String?,
      routeGeometry: points,
      itemSummaries: summaries,
    );
  }
}

class WalletModel {
  final int balanceUzs;
  final List<Map<String, dynamic>> entries;

  WalletModel({required this.balanceUzs, required this.entries});

  factory WalletModel.fromJson(Map<String, dynamic> json) {
    final wallet = json['wallet'] as Map<String, dynamic>;
    final entries = (json['entries'] as List<dynamic>? ?? [])
        .map((e) => e as Map<String, dynamic>)
        .toList();
    return WalletModel(
      balanceUzs: (wallet['balanceUzs'] as num).toInt(),
      entries: entries,
    );
  }
}
