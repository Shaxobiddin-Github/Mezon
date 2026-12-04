import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:latlong2/latlong.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../config/api_config.dart';
import '../models/models.dart';

class ApiService {
  ApiService._();
  static final ApiService instance = ApiService._();

  static const _tokenKey = 'guzar_courier_token';
  static const _userKey = 'guzar_courier_user';

  Future<String?> getToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_tokenKey);
  }

  Future<CourierUser?> getSavedUser() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_userKey);
    if (raw == null) return null;
    try {
      return CourierUser.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  Future<void> _saveAuth(String token, CourierUser user) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_tokenKey, token);
    await prefs.setString(_userKey, jsonEncode(user.toJson()));
  }

  Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_userKey);
  }

  Future<dynamic> _request(
    String path, {
    String method = 'GET',
    Map<String, dynamic>? body,
    bool auth = true,
  }) async {
    final baseUrl = await ApiConfig.getBaseUrl();
    final uri = Uri.parse('$baseUrl/api/v1$path');
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (auth) {
      final token = await getToken();
      if (token != null) headers['Authorization'] = 'Bearer $token';
    }

    late http.Response res;
    if (method == 'GET') {
      res = await http.get(uri, headers: headers);
    } else if (method == 'POST') {
      res = await http.post(
        uri,
        headers: headers,
        body: body != null ? jsonEncode(body) : null,
      );
    } else if (method == 'PATCH') {
      res = await http.patch(
        uri,
        headers: headers,
        body: body != null ? jsonEncode(body) : null,
      );
    } else {
      throw Exception('Unsupported method $method');
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      String msg = 'Server xatoligi (${res.statusCode})';
      try {
        final decoded = jsonDecode(res.body) as Map<String, dynamic>;
        final m = decoded['message'];
        if (m is List) {
          msg = m.join(', ');
        } else if (m is String) {
          msg = m;
        }
      } catch (_) {}
      throw Exception(msg);
    }
    return jsonDecode(res.body);
  }

  Future<CourierUser> login(String phone, String password) async {
    final data = await _request(
      '/auth/login',
      method: 'POST',
      auth: false,
      body: {'phone': phone, 'password': password},
    ) as Map<String, dynamic>;
    final user = CourierUser.fromJson(data['user'] as Map<String, dynamic>);
    if (user.role != 'COURIER' || user.courierId == null) {
      throw Exception('Faqat Kuryer hisobi bilan kirish mumkin');
    }
    await _saveAuth(data['accessToken'] as String, user);
    return user;
  }

  Future<CourierUser> registerCourier({
    required String phone,
    required String fullName,
    required String password,
    required String vehicleType,
    String? vehicleModel,
    String? plateNumber,
  }) async {
    final data = await _request(
      '/auth/register',
      method: 'POST',
      auth: false,
      body: {
        'phone': phone,
        'fullName': fullName,
        'password': password,
        'role': 'COURIER',
        'vehicleType': vehicleType,
        if (vehicleModel != null && vehicleModel.isNotEmpty)
          'vehicleModel': vehicleModel,
        if (plateNumber != null && plateNumber.isNotEmpty)
          'plateNumber': plateNumber,
      },
    ) as Map<String, dynamic>;
    final user = CourierUser.fromJson(data['user'] as Map<String, dynamic>);
    await _saveAuth(data['accessToken'] as String, user);
    return user;
  }

  Future<MapConfigModel> getMapConfig() async {
    final baseUrl = await ApiConfig.getBaseUrl();
    try {
      final data =
          await _request('/geo/map-config', auth: false) as Map<String, dynamic>;
      return MapConfigModel.fromJson(data);
    } catch (_) {
      return MapConfigModel.fallback(baseUrl);
    }
  }

  Future<void> updateStatus(bool isOnline, {double? lat, double? lng}) async {
    await _request(
      '/couriers/me/status',
      method: 'PATCH',
      body: {
        'isOnline': isOnline,
        if (lat != null) 'lat': lat,
        if (lng != null) 'lng': lng,
      },
    );
  }

  Future<void> updateLocation(double lat, double lng) async {
    await _request(
      '/couriers/me/location',
      method: 'POST',
      body: {'lat': lat, 'lng': lng},
    );
  }

  Future<List<CourierOrderModel>> getAvailableOrders() async {
    final data = await _request('/dispatch/available') as List<dynamic>;
    return data
        .map((e) => CourierOrderModel.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<List<CourierOrderModel>> getMyOrders() async {
    final data = await _request('/orders/my') as List<dynamic>;
    return data
        .map((e) => CourierOrderModel.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<CourierOrderModel> getOrderById(String id) async {
    final data = await _request('/orders/$id') as Map<String, dynamic>;
    return CourierOrderModel.fromJson(data);
  }

  Future<({CourierOrderModel order, List<LatLng> courierToVendor})> acceptOrder(
    String orderId,
  ) async {
    final data = await _request(
      '/orders/$orderId/courier-accept',
      method: 'POST',
    ) as Map<String, dynamic>;

    final order =
        CourierOrderModel.fromJson(data['order'] as Map<String, dynamic>);
    final routes = data['routes'] as Map<String, dynamic>? ?? {};
    final c2v = routes['courierToVendor'] as Map<String, dynamic>?;
    final rawPts = c2v?['geometry'] as List<dynamic>? ?? [];
    final pts = rawPts.map((p) {
      final pair = p as List<dynamic>;
      return LatLng((pair[0] as num).toDouble(), (pair[1] as num).toDouble());
    }).toList();

    return (order: order, courierToVendor: pts);
  }

  Future<CourierOrderModel> confirmPickup(String orderId, String pin) async {
    final data = await _request(
      '/orders/$orderId/pickup',
      method: 'POST',
      body: {'pin': pin},
    ) as Map<String, dynamic>;
    return CourierOrderModel.fromJson(data);
  }

  Future<CourierOrderModel> confirmDelivery(String orderId, String pin) async {
    final data = await _request(
      '/orders/$orderId/deliver',
      method: 'POST',
      body: {'pin': pin},
    ) as Map<String, dynamic>;
    return CourierOrderModel.fromJson(data);
  }

  Future<WalletModel> getMyWallet() async {
    final data = await _request('/wallets/me') as Map<String, dynamic>;
    return WalletModel.fromJson(data);
  }

  Future<void> requestWithdrawal(int amountUzs, String destination) async {
    await _request(
      '/wallets/withdraw',
      method: 'POST',
      body: {'amountUzs': amountUzs, 'destination': destination},
    );
  }
}
