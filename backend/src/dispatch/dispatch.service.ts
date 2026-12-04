import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Order, OrderStatus, VehicleType, Vendor } from '@prisma/client';
import { GeoService, RoutingProfile } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { RedisService } from '../redis/redis.service';

const COURIERS_GEO_KEY = 'couriers:online';

const PROFILE_BY_VEHICLE: Record<VehicleType, RoutingProfile> = {
  CAR: 'driving',
  SCOOTER: 'driving',
  BIKE: 'bike',
  WALK: 'foot',
};

@Injectable()
export class DispatchService implements OnModuleDestroy {
  private readonly radarTimers = new Map<string, NodeJS.Timeout[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly geoService: GeoService,
    private readonly realtime: RealtimeGateway,
  ) {}

  onModuleDestroy() {
    for (const timers of this.radarTimers.values()) {
      for (const timer of timers) {
        clearTimeout(timer);
      }
    }
    this.radarTimers.clear();
  }

  stopRadar(orderId: string) {
    const timers = this.radarTimers.get(orderId);
    if (timers) {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      this.radarTimers.delete(orderId);
    }
  }

  async updateCourierStatus(
    courierId: string,
    isOnline: boolean,
    lat?: number,
    lng?: number,
  ) {
    const courier = await this.prisma.courier.update({
      where: { id: courierId },
      data: {
        isOnline,
        ...(typeof lat === 'number' && typeof lng === 'number'
          ? { lastLat: lat, lastLng: lng, lastLocationAt: new Date() }
          : {}),
      },
    });

    if (isOnline) {
      const targetLat = lat ?? courier.lastLat;
      const targetLng = lng ?? courier.lastLng;
      if (typeof targetLat === 'number' && typeof targetLng === 'number') {
        await this.redis.client.geoadd(
          COURIERS_GEO_KEY,
          targetLng,
          targetLat,
          courierId,
        );
      }
    } else {
      await this.redis.client.zrem(COURIERS_GEO_KEY, courierId);
    }

    return courier;
  }

  async updateCourierLocation(courierId: string, lat: number, lng: number) {
    const courier = await this.prisma.courier.update({
      where: { id: courierId },
      data: {
        lastLat: lat,
        lastLng: lng,
        lastLocationAt: new Date(),
      },
    });

    if (courier.isOnline) {
      await this.redis.client.geoadd(COURIERS_GEO_KEY, lng, lat, courierId);
    }

    const activeOrders = await this.prisma.order.findMany({
      where: {
        courierId,
        status: { in: [OrderStatus.COURIER_ASSIGNED, OrderStatus.PICKED_UP] },
      },
      select: { id: true },
    });

    for (const active of activeOrders) {
      this.realtime.emitToOrder(active.id, 'order:courier_location', {
        orderId: active.id,
        courierId,
        lat,
        lng,
        updatedAt: new Date().toISOString(),
      });
    }

    this.realtime.emitToAdmin('courier:location', {
      courierId,
      vehicleType: courier.vehicleType,
      lat,
      lng,
    });

    return { ok: true, lat, lng };
  }

  async findEligibleCouriers(
    vendorLat: number,
    vendorLng: number,
    orderDistanceKm: number,
    radiusKm: number,
  ) {
    const raw = (await this.redis.client.geosearch(
      COURIERS_GEO_KEY,
      'FROMLONLAT',
      vendorLng,
      vendorLat,
      'BYRADIUS',
      radiusKm,
      'km',
      'WITHDIST',
      'ASC',
    )) as [string, string][];

    if (!raw || raw.length === 0) {
      return [];
    }

    const distById = new Map<string, number>();
    const ids: string[] = [];
    for (const [id, distStr] of raw) {
      ids.push(id);
      distById.set(id, Number(distStr));
    }

    const couriers = await this.prisma.courier.findMany({
      where: {
        id: { in: ids },
        isOnline: true,
        isVerified: true,
        maxDistanceKm: { gte: orderDistanceKm },
      },
      include: {
        orders: {
          where: {
            status: { in: [OrderStatus.COURIER_ASSIGNED, OrderStatus.PICKED_UP] },
          },
          select: { id: true },
        },
      },
    });

    return couriers
      .filter((c) => c.orders.length === 0)
      .map((c) => ({
        courier: c,
        distanceToVendorKm: distById.get(c.id) ?? 0,
      }))
      .sort((a, b) => a.distanceToVendorKm - b.distanceToVendorKm);
  }

  async broadcastOrderToRadius(
    order: Order & { vendor: Vendor },
    radiusKm: number,
  ) {
    const freshOrder = await this.prisma.order.findUnique({
      where: { id: order.id },
      select: { status: true, courierId: true },
    });
    if (
      !freshOrder ||
      freshOrder.status !== OrderStatus.SEARCHING_COURIER ||
      freshOrder.courierId
    ) {
      this.stopRadar(order.id);
      return;
    }

    const orderDistanceKm = order.distanceMeters / 1000;
    const eligible = await this.findEligibleCouriers(
      order.vendor.lat,
      order.vendor.lng,
      orderDistanceKm,
      radiusKm,
    );

    for (const item of eligible) {
      this.realtime.emitToCourier(item.courier.id, 'dispatch:new_order', {
        orderId: order.id,
        orderNumber: order.orderNumber,
        vendorName: order.vendor.name,
        vendorAddress: order.vendor.addressText,
        vendorLat: order.vendor.lat,
        vendorLng: order.vendor.lng,
        dropoffAddress: order.dropoffAddress,
        dropoffLat: order.dropoffLat,
        dropoffLng: order.dropoffLng,
        deliveryFeeUzs: order.deliveryFeeUzs,
        paymentMethod: order.paymentMethod,
        distanceKm: Number(orderDistanceKm.toFixed(2)),
        distanceToVendorKm: item.distanceToVendorKm,
        radiusKm,
      });
    }
  }

  startExpandingRadar(order: Order & { vendor: Vendor }) {
    this.stopRadar(order.id);

    // Stage 1: immediate 1.5 km radar
    void this.broadcastOrderToRadius(order, 1.5);

    // Stage 2: expand to 3.0 km after 30s
    const t30 = setTimeout(() => {
      void this.broadcastOrderToRadius(order, 3.0);
    }, 30_000);

    // Stage 3: expand to 6.0 km after 60s
    const t60 = setTimeout(() => {
      void this.broadcastOrderToRadius(order, 6.0);
    }, 60_000);

    t30.unref?.();
    t60.unref?.();
    this.radarTimers.set(order.id, [t30, t60]);
  }

  async getAvailableOrdersForCourier(courierId: string) {
    const courier = await this.prisma.courier.findUnique({
      where: { id: courierId },
    });
    if (!courier) {
      throw new NotFoundException('Kuryer profili topilmadi');
    }
    if (!courier.isOnline) {
      return [];
    }

    const searchingOrders = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.SEARCHING_COURIER,
        courierId: null,
      },
      include: {
        vendor: true,
        items: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    return searchingOrders
      .filter((o) => {
        const orderDistKm = o.distanceMeters / 1000;
        if (orderDistKm > courier.maxDistanceKm) {
          return false;
        }
        if (
          typeof courier.lastLat === 'number' &&
          typeof courier.lastLng === 'number'
        ) {
          const distToVendorKm =
            this.geoService.haversineMeters(
              courier.lastLat,
              courier.lastLng,
              o.vendor.lat,
              o.vendor.lng,
            ) / 1000;
          return distToVendorKm <= 6.0;
        }
        return true;
      })
      .map((o) => ({
        ...o,
        distanceKm: Number((o.distanceMeters / 1000).toFixed(2)),
      }));
  }

  async claimOrderAtomically(orderId: string, courierId: string) {
    const courier = await this.prisma.courier.findUnique({
      where: { id: courierId },
    });
    if (!courier || !courier.isVerified) {
      throw new BadRequestException('Tasdiqlangan kuryer topilmadi');
    }

    const activeOrder = await this.prisma.order.findFirst({
      where: {
        courierId,
        status: { in: [OrderStatus.COURIER_ASSIGNED, OrderStatus.PICKED_UP] },
      },
    });
    if (activeOrder) {
      throw new ConflictException('Sizda hozir faol buyurtma bor');
    }

    const lockKey = `order:lock:${orderId}`;
    const lockAcquired = await this.redis.client.set(
      lockKey,
      courierId,
      'EX',
      15,
      'NX',
    );
    if (!lockAcquired) {
      throw new ConflictException(
        'Buyurtma boshqa kuryer tomonidan olinmoqda',
      );
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: { vendor: true, items: true },
        });
        if (!order) {
          throw new NotFoundException('Buyurtma topilmadi');
        }
        if (order.status !== OrderStatus.SEARCHING_COURIER || order.courierId) {
          throw new ConflictException(
            'Buyurtma allaqachon boshqa kuryerga biriktirilgan',
          );
        }
        const orderDistanceKm = order.distanceMeters / 1000;
        if (orderDistanceKm > courier.maxDistanceKm) {
          throw new BadRequestException(
            'Ushbu buyurtma masofasi sizning transport chegarangizdan katta',
          );
        }

        return tx.order.update({
          where: { id: orderId },
          data: {
            courierId,
            status: OrderStatus.COURIER_ASSIGNED,
          },
          include: { vendor: true, items: true },
        });
      });

      this.stopRadar(orderId);

      const profile = PROFILE_BY_VEHICLE[courier.vehicleType] ?? 'driving';
      const courierToVendor =
        typeof courier.lastLat === 'number' && typeof courier.lastLng === 'number'
          ? await this.geoService.calculateRoute(
              courier.lastLat,
              courier.lastLng,
              updated.vendor.lat,
              updated.vendor.lng,
              profile,
            )
          : null;

      const vendorToCustomer = await this.geoService.calculateRoute(
        updated.vendor.lat,
        updated.vendor.lng,
        updated.dropoffLat,
        updated.dropoffLng,
        profile,
      );

      this.realtime.emitToOrder(orderId, 'order:status_changed', updated);
      this.realtime.emitToVendor(updated.vendorId, 'order:courier_assigned', {
        orderId,
        courierId,
      });
      this.realtime.emitToAdmin('order:updated', updated);

      return {
        order: updated,
        routes: {
          courierToVendor,
          vendorToCustomer,
        },
      };
    } finally {
      await this.redis.client.del(lockKey);
    }
  }

  async listAllCouriersForAdmin() {
    const couriers = await this.prisma.courier.findMany({
      include: {
        user: { select: { id: true, fullName: true, phone: true, isActive: true } },
        orders: {
          where: {
            status: { in: [OrderStatus.COURIER_ASSIGNED, OrderStatus.PICKED_UP] },
          },
          select: { id: true, orderNumber: true, status: true },
        },
      },
      orderBy: [{ isOnline: 'desc' }, { createdAt: 'asc' }],
    });
    return couriers;
  }

  async verifyCourier(
    id: string,
    dto: { isVerified?: boolean; maxDistanceKm?: number },
  ) {
    const existing = await this.prisma.courier.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Kuryer topilmadi');
    }
    return this.prisma.courier.update({
      where: { id },
      data: {
        ...(typeof dto.isVerified === 'boolean'
          ? { isVerified: dto.isVerified }
          : {}),
        ...(typeof dto.maxDistanceKm === 'number'
          ? { maxDistanceKm: dto.maxDistanceKm }
          : {}),
      },
      include: {
        user: { select: { id: true, fullName: true, phone: true, isActive: true } },
      },
    });
  }
}
