import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../config/api_config.dart';
import '../models/models.dart';

class ApiService {
  ApiService._();
  static final ApiService instance = ApiService._();

  static const _tokenKey = 'guzar_customer_token';
  static const _userKey = 'guzar_customer_user';

  Future<String?> getToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_tokenKey);
  }

  Future<AuthUser?> getSavedUser() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_userKey);
    if (raw == null) return null;
    try {
      return AuthUser.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  Future<void> _saveAuth(String token, AuthUser user) async {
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
      if (token != null) {
        headers['Authorization'] = 'Bearer $token';
      }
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
      throw Exception('Unsupported HTTP method $method');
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

  Future<AuthUser> login(String phone, String password) async {
    final data = await _request(
      '/auth/login',
      method: 'POST',
      auth: false,
      body: {'phone': phone, 'password': password},
    ) as Map<String, dynamic>;
    final user = AuthUser.fromJson(data['user'] as Map<String, dynamic>);
    await _saveAuth(data['accessToken'] as String, user);
    return user;
  }

  Future<AuthUser> register(
    String phone,
    String fullName,
    String password,
  ) async {
    final data = await _request(
      '/auth/register',
      method: 'POST',
      auth: false,
      body: {
        'phone': phone,
        'fullName': fullName,
        'password': password,
        'role': 'CUSTOMER',
      },
    ) as Map<String, dynamic>;
    final user = AuthUser.fromJson(data['user'] as Map<String, dynamic>);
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

  Future<List<VendorModel>> getVendors() async {
    final data = await _request('/vendors', auth: false) as List<dynamic>;
    return data
        .map((e) => VendorModel.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<VendorModel> getVendorDetail(String id) async {
    final data = await _request('/vendors/$id', auth: false) as Map<String, dynamic>;
    return VendorModel.fromJson(data);
  }

  Future<QuoteModel> getDeliveryQuote(
    String vendorId,
    double dropoffLat,
    double dropoffLng,
  ) async {
    final data = await _request(
      '/pricing/quote',
      method: 'POST',
      auth: false,
      body: {
        'vendorId': vendorId,
        'dropoffLat': dropoffLat,
        'dropoffLng': dropoffLng,
      },
    ) as Map<String, dynamic>;
    return QuoteModel.fromJson(data);
  }

  Future<OrderModel> createOrder({
    required String vendorId,
    required List<Map<String, dynamic>> items,
    required String paymentMethod,
    required double dropoffLat,
    required double dropoffLng,
    required String dropoffAddress,
    String? customerNote,
  }) async {
    final data = await _request(
      '/orders',
      method: 'POST',
      body: {
        'vendorId': vendorId,
        'items': items,
        'paymentMethod': paymentMethod,
        'dropoffLat': dropoffLat,
        'dropoffLng': dropoffLng,
        'dropoffAddress': dropoffAddress,
        if (customerNote != null && customerNote.trim().isNotEmpty)
          'customerNote': customerNote.trim(),
      },
    ) as Map<String, dynamic>;
    return OrderModel.fromJson(data['order'] as Map<String, dynamic>);
  }

  Future<OrderModel> confirmSandboxPayment(String orderId) async {
    final data = await _request(
      '/payments/sandbox/confirm/$orderId',
      method: 'POST',
    ) as Map<String, dynamic>;
    return OrderModel.fromJson(data);
  }

  Future<List<OrderModel>> getMyOrders() async {
    final data = await _request('/orders/my') as List<dynamic>;
    return data
        .map((e) => OrderModel.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<OrderModel> getOrderById(String id) async {
    final data = await _request('/orders/$id') as Map<String, dynamic>;
    return OrderModel.fromJson(data);
  }

  Future<OrderModel> cancelOrder(String id, {String? reason}) async {
    final data = await _request(
      '/orders/$id/cancel',
      method: 'POST',
      body: {'reason': reason ?? 'Mijoz tomonidan bekor qilindi'},
    ) as Map<String, dynamic>;
    return OrderModel.fromJson(data);
  }
}
