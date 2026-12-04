import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { LedgerService } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  PaymentInitiationResult,
  PaymentProviderAdapter,
} from './payment-provider.interface';

@Injectable()
export class SandboxPaymentProvider implements PaymentProviderAdapter {
  readonly name = 'SANDBOX' as const;

  initiatePayment(orderId: string, amountUzs: number): PaymentInitiationResult {
    return {
      provider: this.name,
      checkoutUrl: `/api/v1/payments/sandbox/confirm/${orderId}?amount=${amountUzs}`,
      externalTxId: `sbx_${orderId}`,
    };
  }
}

@Injectable()
export class PaymentsService {
  private readonly sandbox = new SandboxPaymentProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly realtime: RealtimeGateway,
  ) {}

  initiateOrderPayment(orderId: string, amountUzs: number) {
    return this.sandbox.initiatePayment(orderId, amountUzs);
  }

  async confirmSandboxPayment(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, vendor: true },
    });
    if (!order) {
      throw new NotFoundException('Buyurtma topilmadi');
    }
    if (order.paymentMethod !== PaymentMethod.ONLINE) {
      throw new BadRequestException('Ushbu buyurtma onlayn to‘lov emas');
    }
    if (order.paymentStatus === PaymentStatus.HELD_IN_ESCROW) {
      return order;
    }
    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('Buyurtma to‘lov holatida emas');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.ledger.holdOnlineOrderPayment(tx, order);
      return tx.order.update({
        where: { id: order.id },
        data: {
          paymentStatus: PaymentStatus.HELD_IN_ESCROW,
          status: OrderStatus.WAITING_VENDOR,
        },
        include: { items: true, vendor: true },
      });
    });

    this.realtime.emitToVendor(order.vendorId, 'order:new_for_vendor', updated);
    this.realtime.emitToOrder(order.id, 'order:status_changed', updated);
    this.realtime.emitToAdmin('order:updated', updated);

    return updated;
  }
}
