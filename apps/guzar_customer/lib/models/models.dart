import 'package:latlong2/latlong.dart';

class AuthUser {
  final String id;
  final String phone;
  final String fullName;
  final String role;

  AuthUser({
    required this.id,
    required this.phone,
    required this.fullName,
    required this.role,
  });

  factory AuthUser.fromJson(Map<String, dynamic> json) {
    return AuthUser(
      id: json['id'] as String,
      phone: json['phone'] as String,
      fullName: json['fullName'] as String,
      role: json['role'] as String,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'phone': phone,
        'fullName': fullName,
        'role': role,
      };
}

class MapConfigModel {
  final String city;
  final LatLng center;
  final double defaultZoom;
  final double minZoom;
  final double maxZoom;
  final String satelliteUrl;
  final String labelsUrl;
  final String streetsUrl;

  MapConfigModel({
    required this.city,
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
      city: json['city'] as String? ?? "Kattaqo'rg'on",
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
      city: "Kattaqo'rg'on",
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

class ProductModel {
  final String id;
  final String vendorId;
  final String name;
  final String? description;
  final int priceUzs;
  final String categoryName;
  final bool isAvailable;
  final int weightGrams;

  ProductModel({
    required this.id,
    required this.vendorId,
    required this.name,
    this.description,
    required this.priceUzs,
    required this.categoryName,
    required this.isAvailable,
    required this.weightGrams,
  });

  factory ProductModel.fromJson(Map<String, dynamic> json) {
    return ProductModel(
      id: json['id'] as String,
      vendorId: json['vendorId'] as String,
      name: json['name'] as String,
      description: json['description'] as String?,
      priceUzs: (json['priceUzs'] as num).toInt(),
      categoryName: json['categoryName'] as String? ?? 'Asosiy',
      isAvailable: json['isAvailable'] as bool? ?? true,
      weightGrams: (json['weightGrams'] as num?)?.toInt() ?? 300,
    );
  }
}

class VendorModel {
  final String id;
  final String name;
  final String category;
  final String? description;
  final String phone;
  final String addressText;
  final double lat;
  final double lng;
  final bool isOpen;
  final int prepTimeAvgMin;
  final List<ProductModel> products;

  VendorModel({
    required this.id,
    required this.name,
    required this.category,
    this.description,
    required this.phone,
    required this.addressText,
    required this.lat,
    required this.lng,
    required this.isOpen,
    required this.prepTimeAvgMin,
    required this.products,
  });

  LatLng get latLng => LatLng(lat, lng);

  factory VendorModel.fromJson(Map<String, dynamic> json) {
    final rawProducts = json['products'] as List<dynamic>? ?? [];
    return VendorModel(
      id: json['id'] as String,
      name: json['name'] as String,
      category: json['category'] as String,
      description: json['description'] as String?,
      phone: json['phone'] as String? ?? '',
      addressText: json['addressText'] as String? ?? '',
      lat: (json['lat'] as num).toDouble(),
      lng: (json['lng'] as num).toDouble(),
      isOpen: json['isOpen'] as bool? ?? true,
      prepTimeAvgMin: (json['prepTimeAvgMin'] as num?)?.toInt() ?? 15,
      products: rawProducts
          .map((e) => ProductModel.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }
}

class QuoteModel {
  final int distanceMeters;
  final double distanceKm;
  final int estimatedDurationSec;
  final String routingSource;
  final List<LatLng> geometry;
  final int deliveryFeeUzs;
  final int serviceFeeUzs;

  QuoteModel({
    required this.distanceMeters,
    required this.distanceKm,
    required this.estimatedDurationSec,
    required this.routingSource,
    required this.geometry,
    required this.deliveryFeeUzs,
    required this.serviceFeeUzs,
  });

  factory QuoteModel.fromJson(Map<String, dynamic> json) {
    final rawGeom = json['geometry'] as List<dynamic>? ?? [];
    final points = rawGeom.map((p) {
      final pair = p as List<dynamic>;
      return LatLng(
        (pair[0] as num).toDouble(),
        (pair[1] as num).toDouble(),
      );
    }).toList();

    return QuoteModel(
      distanceMeters: (json['distanceMeters'] as num).toInt(),
      distanceKm: (json['distanceKm'] as num).toDouble(),
      estimatedDurationSec: (json['estimatedDurationSec'] as num).toInt(),
      routingSource: json['routingSource'] as String? ?? 'FALLBACK',
      geometry: points,
      deliveryFeeUzs: (json['deliveryFeeUzs'] as num).toInt(),
      serviceFeeUzs: (json['serviceFeeUzs'] as num?)?.toInt() ?? 0,
    );
  }
}

class OrderItemModel {
  final String id;
  final String productNameSnapshot;
  final int unitPriceUzs;
  final int quantity;
  final int lineTotalUzs;

  OrderItemModel({
    required this.id,
    required this.productNameSnapshot,
    required this.unitPriceUzs,
    required this.quantity,
    required this.lineTotalUzs,
  });

  factory OrderItemModel.fromJson(Map<String, dynamic> json) {
    return OrderItemModel(
      id: json['id'] as String,
      productNameSnapshot: json['productNameSnapshot'] as String,
      unitPriceUzs: (json['unitPriceUzs'] as num).toInt(),
      quantity: (json['quantity'] as num).toInt(),
      lineTotalUzs: (json['lineTotalUzs'] as num).toInt(),
    );
  }
}

class OrderModel {
  final String id;
  final String orderNumber;
  final String status;
  final String paymentMethod;
  final String paymentStatus;
  final int itemsSubtotalUzs;
  final int deliveryFeeUzs;
  final int totalUzs;
  final int distanceMeters;
  final int estimatedDurationSec;
  final double dropoffLat;
  final double dropoffLng;
  final String dropoffAddress;
  final String deliveryPin;
  final List<LatLng> routeGeometry;
  final VendorModel? vendor;
  final List<OrderItemModel> items;
  final String createdAt;

  OrderModel({
    required this.id,
    required this.orderNumber,
    required this.status,
    required this.paymentMethod,
    required this.paymentStatus,
    required this.itemsSubtotalUzs,
    required this.deliveryFeeUzs,
    required this.totalUzs,
    required this.distanceMeters,
    required this.estimatedDurationSec,
    required this.dropoffLat,
    required this.dropoffLng,
    required this.dropoffAddress,
    required this.deliveryPin,
    required this.routeGeometry,
    this.vendor,
    required this.items,
    required this.createdAt,
  });

  LatLng get dropoffLatLng => LatLng(dropoffLat, dropoffLng);

  factory OrderModel.fromJson(Map<String, dynamic> json) {
    final rawGeom = json['routeGeometry'] as List<dynamic>? ?? [];
    final points = rawGeom.map((p) {
      final pair = p as List<dynamic>;
      return LatLng(
        (pair[0] as num).toDouble(),
        (pair[1] as num).toDouble(),
      );
    }).toList();

    final rawItems = json['items'] as List<dynamic>? ?? [];

    return OrderModel(
      id: json['id'] as String,
      orderNumber: json['orderNumber'] as String,
      status: json['status'] as String,
      paymentMethod: json['paymentMethod'] as String,
      paymentStatus: json['paymentStatus'] as String,
      itemsSubtotalUzs: (json['itemsSubtotalUzs'] as num).toInt(),
      deliveryFeeUzs: (json['deliveryFeeUzs'] as num).toInt(),
      totalUzs: (json['totalUzs'] as num).toInt(),
      distanceMeters: (json['distanceMeters'] as num).toInt(),
      estimatedDurationSec:
          (json['estimatedDurationSec'] as num?)?.toInt() ?? 300,
      dropoffLat: (json['dropoffLat'] as num).toDouble(),
      dropoffLng: (json['dropoffLng'] as num).toDouble(),
      dropoffAddress: json['dropoffAddress'] as String,
      deliveryPin: json['deliveryPin'] as String? ?? '----',
      routeGeometry: points,
      vendor: json['vendor'] != null
          ? VendorModel.fromJson(json['vendor'] as Map<String, dynamic>)
          : null,
      items: rawItems
          .map((e) => OrderItemModel.fromJson(e as Map<String, dynamic>))
          .toList(),
      createdAt: json['createdAt'] as String? ?? '',
    );
  }
}
