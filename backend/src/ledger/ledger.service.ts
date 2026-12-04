import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LedgerEntryType,
  Order,
  Prisma,
  UserRole,
  Vendor,
  Wallet,
  WalletOwnerType,
  WithdrawalStatus,
} from '@prisma/client';
import { AuthUser } from '../auth/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWithdrawalDto, UpdateWithdrawalDto } from './dto/ledger.dto';

export type TxClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateWallet(
    tx: TxClient,
    ownerType: WalletOwnerType,
    ownerId: string,
  ): Promise<Wallet> {
    return tx.wallet.upsert({
      where: {
        ownerType_ownerId: {
          ownerType,
          ownerId,
        },
      },
      update: {},
      create: {
        ownerType,
        ownerId,
        balanceUzs: 0,
      },
    });
  }

  async postEntry(
    tx: TxClient,
    params: {
      orderId?: string;
      debitWalletId: string;
      creditWalletId: string;
      amountUzs: number;
      entryType: LedgerEntryType;
      description: string;
      idempotencyKey: string;
    },
  ) {
    if (params.amountUzs <= 0) {
      return null;
    }

    const existing = await tx.ledgerEntry.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });
    if (existing) {
      return existing;
    }

    if (params.debitWalletId !== params.creditWalletId) {
      await tx.wallet.update({
        where: { id: params.debitWalletId },
        data: { balanceUzs: { decrement: params.amountUzs } },
      });
      await tx.wallet.update({
        where: { id: params.creditWalletId },
        data: { balanceUzs: { increment: params.amountUzs } },
      });
    }

    return tx.ledgerEntry.create({
      data: {
        orderId: params.orderId,
        debitWalletId: params.debitWalletId,
        creditWalletId: params.creditWalletId,
        amountUzs: params.amountUzs,
        entryType: params.entryType,
        description: params.description,
        idempotencyKey: params.idempotencyKey,
      },
    });
  }

  async holdOnlineOrderPayment(tx: TxClient, order: Order) {
    const gatewayWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
      'PLATFORM',
    );
    const escrowWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.PLATFORM_ESCROW,
      'PLATFORM',
    );

    return this.postEntry(tx, {
      orderId: order.id,
      debitWalletId: gatewayWallet.id,
      creditWalletId: escrowWallet.id,
      amountUzs: order.totalUzs,
      entryType: LedgerEntryType.ONLINE_PAYMENT_HOLD,
      description: `Buyurtma #${order.orderNumber} uchun onlayn to‘lov escrow hisobiga olindi`,
      idempotencyKey: `hold:${order.id}`,
    });
  }

  async settlePickup(tx: TxClient, order: Order, vendor: Vendor) {
    if (order.paymentMethod === 'ONLINE') {
      const escrowWallet = await this.getOrCreateWallet(
        tx,
        WalletOwnerType.PLATFORM_ESCROW,
        'PLATFORM',
      );
      const vendorWallet = await this.getOrCreateWallet(
        tx,
        WalletOwnerType.VENDOR,
        vendor.id,
      );

      const commissionUzs = Math.round(
        order.itemsSubtotalUzs * (vendor.commissionRate ?? 0),
      );
      const vendorCreditUzs = order.itemsSubtotalUzs - commissionUzs;

      await this.postEntry(tx, {
        orderId: order.id,
        debitWalletId: escrowWallet.id,
        creditWalletId: vendorWallet.id,
        amountUzs: vendorCreditUzs,
        entryType: LedgerEntryType.VENDOR_PAYOUT_CREDIT,
        description: `Buyurtma #${order.orderNumber} mahsulot puli do‘kon balansiga o‘tdi`,
        idempotencyKey: `pickup:vendor:${order.id}`,
      });

      if (commissionUzs > 0) {
        const revenueWallet = await this.getOrCreateWallet(
          tx,
          WalletOwnerType.PLATFORM_REVENUE,
          'PLATFORM',
        );
        await this.postEntry(tx, {
          orderId: order.id,
          debitWalletId: escrowWallet.id,
          creditWalletId: revenueWallet.id,
          amountUzs: commissionUzs,
          entryType: LedgerEntryType.PLATFORM_COMMISSION,
          description: `Buyurtma #${order.orderNumber} platforma komissiyasi`,
          idempotencyKey: `pickup:commission:${order.id}`,
        });
      }
      return;
    }

    // CASH order audit entry (net zero on online wallets)
    const cashWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
      'PLATFORM',
    );
    await this.postEntry(tx, {
      orderId: order.id,
      debitWalletId: cashWallet.id,
      creditWalletId: cashWallet.id,
      amountUzs: order.itemsSubtotalUzs,
      entryType: LedgerEntryType.CASH_ORDER_RECORD,
      description: `Naqd buyurtma #${order.orderNumber}: kuryer do‘kondan mahsulotni oldi`,
      idempotencyKey: `pickup:cash:${order.id}`,
    });
  }

  async settleDelivery(tx: TxClient, order: Order) {
    if (!order.courierId) {
      throw new BadRequestException('Buyurtmaga kuryer biriktirilmagan');
    }

    if (order.paymentMethod === 'ONLINE') {
      const escrowWallet = await this.getOrCreateWallet(
        tx,
        WalletOwnerType.PLATFORM_ESCROW,
        'PLATFORM',
      );
      const courierWallet = await this.getOrCreateWallet(
        tx,
        WalletOwnerType.COURIER,
        order.courierId,
      );

      await this.postEntry(tx, {
        orderId: order.id,
        debitWalletId: escrowWallet.id,
        creditWalletId: courierWallet.id,
        amountUzs: order.deliveryFeeUzs,
        entryType: LedgerEntryType.COURIER_PAYOUT_CREDIT,
        description: `Buyurtma #${order.orderNumber} yetkazib berish haqi kuryer balansiga o‘tdi`,
        idempotencyKey: `deliver:courier:${order.id}`,
      });

      if (order.serviceFeeUzs > 0) {
        const revenueWallet = await this.getOrCreateWallet(
          tx,
          WalletOwnerType.PLATFORM_REVENUE,
          'PLATFORM',
        );
        await this.postEntry(tx, {
          orderId: order.id,
          debitWalletId: escrowWallet.id,
          creditWalletId: revenueWallet.id,
          amountUzs: order.serviceFeeUzs,
          entryType: LedgerEntryType.PLATFORM_COMMISSION,
          description: `Buyurtma #${order.orderNumber} xizmat haqi`,
          idempotencyKey: `deliver:service:${order.id}`,
        });
      }
      return;
    }

    const cashWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
      'PLATFORM',
    );
    await this.postEntry(tx, {
      orderId: order.id,
      debitWalletId: cashWallet.id,
      creditWalletId: cashWallet.id,
      amountUzs: order.deliveryFeeUzs,
      entryType: LedgerEntryType.CASH_ORDER_RECORD,
      description: `Naqd buyurtma #${order.orderNumber}: kuryer mijozga yetkazdi`,
      idempotencyKey: `deliver:cash:${order.id}`,
    });
  }

  async refundOnlineOrder(tx: TxClient, order: Order) {
    if (order.paymentMethod !== 'ONLINE' || order.paymentStatus !== 'HELD_IN_ESCROW') {
      return null;
    }
    const escrowWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.PLATFORM_ESCROW,
      'PLATFORM',
    );
    const customerWallet = await this.getOrCreateWallet(
      tx,
      WalletOwnerType.CUSTOMER,
      order.customerId,
    );

    return this.postEntry(tx, {
      orderId: order.id,
      debitWalletId: escrowWallet.id,
      creditWalletId: customerWallet.id,
      amountUzs: order.totalUzs,
      entryType: LedgerEntryType.REFUND,
      description: `Bekor qilingan buyurtma #${order.orderNumber} uchun mablag‘ qaytarildi`,
      idempotencyKey: `refund:${order.id}`,
    });
  }

  async getMyWallet(user: AuthUser) {
    let ownerType: WalletOwnerType;
    let ownerId: string;

    if (user.role === UserRole.VENDOR_OWNER && user.vendorId) {
      ownerType = WalletOwnerType.VENDOR;
      ownerId = user.vendorId;
    } else if (user.role === UserRole.COURIER && user.courierId) {
      ownerType = WalletOwnerType.COURIER;
      ownerId = user.courierId;
    } else if (user.role === UserRole.ADMIN) {
      ownerType = WalletOwnerType.PLATFORM_REVENUE;
      ownerId = 'PLATFORM';
    } else {
      ownerType = WalletOwnerType.CUSTOMER;
      ownerId = user.id;
    }

    const wallet = await this.getOrCreateWallet(this.prisma, ownerType, ownerId);
    const entries = await this.prisma.ledgerEntry.findMany({
      where: {
        OR: [{ debitWalletId: wallet.id }, { creditWalletId: wallet.id }],
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    return { wallet, entries };
  }

  async requestWithdrawal(user: AuthUser, dto: CreateWithdrawalDto) {
    const { wallet } = await this.getMyWallet(user);
    if (wallet.balanceUzs < dto.amountUzs) {
      throw new BadRequestException('Balansda yetarli mablag‘ yo‘q');
    }

    return this.prisma.$transaction(async (tx) => {
      const freshWallet = await tx.wallet.findUniqueOrThrow({
        where: { id: wallet.id },
      });
      if (freshWallet.balanceUzs < dto.amountUzs) {
        throw new BadRequestException('Balansda yetarli mablag‘ yo‘q');
      }

      const gatewayWallet = await this.getOrCreateWallet(
        tx,
        WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
        'PLATFORM',
      );

      const withdrawal = await tx.withdrawalRequest.create({
        data: {
          walletId: freshWallet.id,
          amountUzs: dto.amountUzs,
          destination: dto.destination,
          status: WithdrawalStatus.PENDING,
          note: dto.note,
        },
      });

      await this.postEntry(tx, {
        debitWalletId: freshWallet.id,
        creditWalletId: gatewayWallet.id,
        amountUzs: dto.amountUzs,
        entryType: LedgerEntryType.WITHDRAWAL,
        description: `Pul yechish so‘rovi (${dto.destination})`,
        idempotencyKey: `withdraw:${withdrawal.id}`,
      });

      return withdrawal;
    });
  }

  async listPlatformSummary() {
    const wallets = await this.prisma.wallet.findMany({
      orderBy: { ownerType: 'asc' },
    });
    const withdrawals = await this.prisma.withdrawalRequest.findMany({
      include: {
        wallet: {
          select: { ownerType: true, ownerId: true, balanceUzs: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const escrowWallet = wallets.find(
      (w) => w.ownerType === WalletOwnerType.PLATFORM_ESCROW,
    );
    const revenueWallet = wallets.find(
      (w) => w.ownerType === WalletOwnerType.PLATFORM_REVENUE,
    );
    return {
      escrowBalanceUzs: escrowWallet?.balanceUzs ?? 0,
      revenueBalanceUzs: revenueWallet?.balanceUzs ?? 0,
      wallets,
      withdrawals,
    };
  }

  async updateWithdrawal(id: string, dto: UpdateWithdrawalDto) {
    const withdrawal = await this.prisma.withdrawalRequest.findUnique({
      where: { id },
    });
    if (!withdrawal) {
      throw new NotFoundException('So‘rov topilmadi');
    }

    return this.prisma.$transaction(async (tx) => {
      if (
        dto.status === WithdrawalStatus.REJECTED &&
        withdrawal.status !== WithdrawalStatus.REJECTED
      ) {
        const gatewayWallet = await this.getOrCreateWallet(
          tx,
          WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
          'PLATFORM',
        );
        await this.postEntry(tx, {
          debitWalletId: gatewayWallet.id,
          creditWalletId: withdrawal.walletId,
          amountUzs: withdrawal.amountUzs,
          entryType: LedgerEntryType.REFUND,
          description: `Rad etilgan yechish so‘rovi qaytarildi (${withdrawal.id})`,
          idempotencyKey: `withdraw:reject:${withdrawal.id}`,
        });
      }

      return tx.withdrawalRequest.update({
        where: { id },
        data: {
          status: dto.status,
          note: dto.note ?? withdrawal.note,
        },
      });
    });
  }
}
