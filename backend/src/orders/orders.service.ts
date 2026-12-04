import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  UserRole,
} from '@prisma/client';
import { AuthUser } from '../auth/current-user.decorator';
import { DispatchService } from '../dispatch/dispatch.service';
import { LedgerService } from '../ledger/ledger.service';
import { PaymentsService } from '../payments/payments.service';
import { PricingService } from '../pricing/pricing.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { CreateOrderDto } from './dto/order.dto';

function generatePin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function generateOrderNumber(): string {
  const rnd = Math.floor(1000 + Math.random() * 9000);
  return `GZR-${Date.now().toString().slice(-6)}-${rnd}`;
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricingService: PricingService,
    private readonly paymentsService: PaymentsService,
    private readonly ledgerService: LedgerService,
    private readonly dispatchService: DispatchService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async createOrder(user: AuthUser, dto: CreateOrderDto) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: dto.vendorId },
    });
    if (!vendor || !vendor.isActive) {
      throw new NotFoundException('Do‘kon yoki kafe topilmadi');
    }
    if (!vendor.isOpen) {
      throw new BadRequestException('Do‘kon hozir yopiq');
    }

    const productIds = dto.items.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: {
        id: { in: productIds },
        vendorId: vendor.id,
      },
    });
    const productMap = new Map(products.map((p) => [p.id, p]));

    let itemsSubtotalUzs = 0;
    const itemLines = dto.items.map((item) => {
      const product = productMap.get(item.productId);
      if (!product) {
        throw new BadRequestException(
          `Mahsulot (${item.productId}) ushbu do‘konga tegishli emas`,
        );
      }
      if (!product.isAvailable) {
        throw new BadRequestException(
          `"${product.name}" hozir stop-listda (mavjud emas)`,
        );
      }
      const lineTotalUzs = product.priceUzs * item.quantity;
      itemsSubtotalUzs += lineTotalUzs;
      return {
        productId: product.id,
        productNameSnapshot: product.name,
        unitPriceUzs: product.priceUzs,
        quantity: item.quantity,
        lineTotalUzs,
      };
    });

    const quote = await this.pricingService.calculateQuote(
      vendor.id,
      dto.dropoffLat,
      dto.dropoffLng,
    );

    const platformCommissionUzs = Math.round(
      itemsSubtotalUzs * (vendor.commissionRate ?? 0),
    );
    const totalUzs =
      itemsSubtotalUzs + quote.deliveryFeeUzs + quote.serviceFeeUzs;

    const initialStatus =
      dto.paymentMethod === PaymentMethod.CASH
        ? OrderStatus.WAITING_VENDOR
        : OrderStatus.PENDING_PAYMENT;

    const order = await this.prisma.order.create({
      data: {
        orderNumber: generateOrderNumber(),
        customerId: user.id,
        vendorId: vendor.id,
        status: initialStatus,
        paymentMethod: dto.paymentMethod,
        paymentStatus: PaymentStatus.PENDING,
        itemsSubtotalUzs,
        deliveryFeeUzs: quote.deliveryFeeUzs,
        serviceFeeUzs: quote.serviceFeeUzs,
        platformCommissionUzs,
        totalUzs,
        distanceMeters: quote.distanceMeters,
        estimatedDurationSec: quote.estimatedDurationSec,
        routingSource: quote.routingSource,
        routeGeometry: quote.geometry,
        dropoffLat: dto.dropoffLat,
        dropoffLng: dto.dropoffLng,
        dropoffAddress: dto.dropoffAddress,
        customerNote: dto.customerNote,
        pickupPin: generatePin(),
        deliveryPin: generatePin(),
        items: {
          create: itemLines,
        },
      },
      include: {
        items: true,
        vendor: true,
      },
    });

    if (dto.paymentMethod === PaymentMethod.CASH) {
      this.realtime.emitToVendor(vendor.id, 'order:new_for_vendor', order);
      this.realtime.emitToAdmin('order:updated', order);
    }

    const payment =
      dto.paymentMethod === PaymentMethod.ONLINE
        ? this.paymentsService.initiateOrderPayment(order.id, order.totalUzs)
        : null;

    return {
      order,
      payment,
    };
  }

  async vendorAccept(orderId: string, user: AuthUser, prepTimeMin?: number) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { vendor: true, items: true },
    });
    if (!order) {
      throw new NotFoundException('Buyurtma topilmadi');
    }
    if (
      user.role !== UserRole.ADMIN &&
      order.vendor.ownerId !== user.id
    ) {
      throw new ForbiddenException('Siz faqat o‘z do‘koningiz buyurtmalarini boshqara olasiz');
    }
    if (order.status !== OrderStatus.WAITING_VENDOR) {
      throw new BadRequestException(
        `Buyurtma qabul qilish holatida emas (hozirgi holat: ${order.status})`,
      );
    }

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.SEARCHING_COURIER,
        prepTimeMin: prepTimeMin ?? order.vendor.prepTimeAvgMin,
        acceptedAt: new Date(),
      },
      include: { vendor: true, items: true },
    });

    this.dispatchService.startExpandingRadar(updated);
    this.realtime.emitToOrder(order.id, 'order:status_changed', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }

  async vendorReject(orderId: string, user: AuthUser, reason?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { vendor: true },
    });
    if (!order) {
      throw new NotFoundException('Buyurtma topilmadi');
    }
    if (
      user.role !== UserRole.ADMIN &&
      order.vendor.ownerId !== user.id
    ) {
      throw new ForbiddenException('Ruxsat yo‘q');
    }
    if (
      order.status !== OrderStatus.WAITING_VENDOR &&
      order.status !== OrderStatus.PREPARING
    ) {
      throw new BadRequestException('Buyurtmani ushbu bosqichda rad etib bo‘lmaydi');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      let paymentStatus = order.paymentStatus;
      if (order.paymentStatus === PaymentStatus.HELD_IN_ESCROW) {
        await this.ledgerService.refundOnlineOrder(tx, order);
        paymentStatus = PaymentStatus.REFUNDED;
      }
      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CANCELLED,
          paymentStatus,
          cancelledAt: new Date(),
          cancelReason: reason ?? 'Do‘kon tomonidan rad etildi',
        },
        include: { vendor: true, items: true },
      });
    });

    this.dispatchService.stopRadar(order.id);
    this.realtime.emitToOrder(order.id, 'order:status_changed', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }

  async courierAccept(orderId: string, user: AuthUser) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }
    return this.dispatchService.claimOrderAtomically(orderId, user.courierId);
  }

  async confirmPickup(orderId: string, user: AuthUser, pin: string) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { vendor: true, items: true },
      });
      if (!order) {
        throw new NotFoundException('Buyurtma topilmadi');
      }
      if (order.courierId !== user.courierId) {
        throw new ForbiddenException('Bu buyurtma sizga biriktirilmagan');
      }
      if (order.status !== OrderStatus.COURIER_ASSIGNED) {
        throw new BadRequestException(
          `Buyurtma olish holatida emas (hozirgi holat: ${order.status})`,
        );
      }
      if (order.pickupPin !== pin) {
        throw new BadRequestException('Do‘kon PIN kodi noto‘g‘ri');
      }

      const nextOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.PICKED_UP,
          pickedUpAt: new Date(),
        },
        include: { vendor: true, items: true },
      });

      await this.ledgerService.settlePickup(tx, nextOrder, order.vendor);
      return nextOrder;
    });

    this.realtime.emitToOrder(orderId, 'order:status_changed', updated);
    this.realtime.emitToVendor(updated.vendorId, 'order:picked_up', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }

  async confirmDelivery(orderId: string, user: AuthUser, pin: string) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { vendor: true, items: true },
      });
      if (!order) {
        throw new NotFoundException('Buyurtma topilmadi');
      }
      if (order.courierId !== user.courierId) {
        throw new ForbiddenException('Bu buyurtma sizga biriktirilmagan');
      }
      if (order.status !== OrderStatus.PICKED_UP) {
        throw new BadRequestException(
          `Buyurtma topshirish holatida emas (hozirgi holat: ${order.status})`,
        );
      }
      if (order.deliveryPin !== pin) {
        throw new BadRequestException('Mijoz PIN kodi noto‘g‘ri');
      }

      const nextOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.SETTLED,
          deliveredAt: new Date(),
        },
        include: { vendor: true, items: true },
      });

      await this.ledgerService.settleDelivery(tx, nextOrder);
      return nextOrder;
    });

    this.realtime.emitToOrder(orderId, 'order:status_changed', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }

  async cancelOrder(orderId: string, user: AuthUser, reason?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('Buyurtma topilmadi');
    }
    if (user.role !== UserRole.ADMIN && order.customerId !== user.id) {
      throw new ForbiddenException('Siz bu buyurtmani bekor qila olmaysiz');
    }

    const cancellable: OrderStatus[] = [
      OrderStatus.PENDING_PAYMENT,
      OrderStatus.WAITING_VENDOR,
      OrderStatus.PREPARING,
      OrderStatus.SEARCHING_COURIER,
      OrderStatus.COURIER_ASSIGNED,
    ];
    if (!cancellable.includes(order.status)) {
      throw new BadRequestException(
        'Buyurtma kuryer qo‘lida yoki yakunlangan — bekor qilib bo‘lmaydi',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      let paymentStatus = order.paymentStatus;
      if (order.paymentStatus === PaymentStatus.HELD_IN_ESCROW) {
        await this.ledgerService.refundOnlineOrder(tx, order);
        paymentStatus = PaymentStatus.REFUNDED;
      }
      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CANCELLED,
          paymentStatus,
          cancelledAt: new Date(),
          cancelReason: reason ?? 'Mijoz tomonidan bekor qilindi',
        },
        include: { vendor: true, items: true },
      });
    });

    this.dispatchService.stopRadar(order.id);
    this.realtime.emitToOrder(order.id, 'order:status_changed', updated);
    this.realtime.emitToVendor(order.vendorId, 'order:cancelled', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }

  async getMyOrders(user: AuthUser) {
    if (user.role === UserRole.ADMIN) {
      return this.prisma.order.findMany({
        include: { vendor: true, items: true, courier: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    }
    if (user.role === UserRole.VENDOR_OWNER && user.vendorId) {
      return this.prisma.order.findMany({
        where: { vendorId: user.vendorId },
        include: { items: true, courier: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
    }
    if (user.role === UserRole.COURIER && user.courierId) {
      return this.prisma.order.findMany({
        where: { courierId: user.courierId },
        include: { vendor: true, items: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
    }
    return this.prisma.order.findMany({
      where: { customerId: user.id },
      include: { vendor: true, items: true, courier: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async getOrderById(orderId: string, user: AuthUser) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        vendor: true,
        items: true,
        courier: { include: { user: { select: { fullName: true, phone: true } } } },
        ledgerEntries: true,
      },
    });
    if (!order) {
      throw new NotFoundException('Buyurtma topilmadi');
    }
    const isOwner =
      user.role === UserRole.ADMIN ||
      order.customerId === user.id ||
      (user.vendorId && order.vendorId === user.vendorId) ||
      (user.courierId && order.courierId === user.courierId);

    if (!isOwner) {
      throw new ForbiddenException('Ushbu buyurtmani ko‘rishga ruxsat yo‘q');
    }
    return order;
  }
}
