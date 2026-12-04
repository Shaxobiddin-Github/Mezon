import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole, VendorCategory, WalletOwnerType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuthUser } from '../auth/current-user.decorator';
import { GeoService } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateProductDto,
  CreateVendorDto,
  UpdateProductDto,
  UpdateVendorDto,
} from './dto/vendor.dto';

@Injectable()
export class VendorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geoService: GeoService,
  ) {}

  async listVendors(query: {
    lat?: number;
    lng?: number;
    radiusKm?: number;
    category?: VendorCategory;
    includeInactive?: boolean;
  }) {
    const vendors = await this.prisma.vendor.findMany({
      where: {
        ...(query.includeInactive ? {} : { isActive: true }),
        ...(query.category ? { category: query.category } : {}),
      },
      include: {
        products: {
          where: { isAvailable: true },
          take: 10,
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    const enriched = vendors.map((v) => {
      let distanceMeters: number | null = null;
      if (
        typeof query.lat === 'number' &&
        !Number.isNaN(query.lat) &&
        typeof query.lng === 'number' &&
        !Number.isNaN(query.lng)
      ) {
        distanceMeters = this.geoService.haversineMeters(
          query.lat,
          query.lng,
          v.lat,
          v.lng,
        );
      }
      return {
        ...v,
        distanceMeters,
        distanceKm:
          distanceMeters !== null
            ? Number((distanceMeters / 1000).toFixed(2))
            : null,
      };
    });

    const filtered =
      typeof query.radiusKm === 'number' && !Number.isNaN(query.radiusKm)
        ? enriched.filter(
            (v) =>
              v.distanceMeters === null ||
              v.distanceMeters <= query.radiusKm! * 1000,
          )
        : enriched;

    return filtered.sort((a, b) => {
      if (a.distanceMeters !== null && b.distanceMeters !== null) {
        return a.distanceMeters - b.distanceMeters;
      }
      return a.name.localeCompare(b.name);
    });
  }

  async getVendorById(id: string) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id },
      include: {
        products: {
          orderBy: [{ categoryName: 'asc' }, { name: 'asc' }],
        },
      },
    });
    if (!vendor) {
      throw new NotFoundException('Do‘kon yoki kafe topilmadi');
    }
    return vendor;
  }

  async createVendor(dto: CreateVendorDto) {
    const existingPhone = await this.prisma.user.findUnique({
      where: { phone: dto.ownerPhone },
    });
    if (existingPhone) {
      throw new ConflictException('Bu telefon raqami band');
    }

    const passwordHash = await bcrypt.hash(dto.ownerPassword ?? '123456', 10);

    return this.prisma.$transaction(async (tx) => {
      const owner = await tx.user.create({
        data: {
          phone: dto.ownerPhone,
          fullName: dto.ownerFullName,
          passwordHash,
          role: UserRole.VENDOR_OWNER,
        },
      });

      const vendor = await tx.vendor.create({
        data: {
          ownerId: owner.id,
          name: dto.name,
          category: dto.category,
          description: dto.description,
          logoUrl: dto.logoUrl,
          phone: dto.phone,
          addressText: dto.addressText,
          lat: dto.lat,
          lng: dto.lng,
          commissionRate: dto.commissionRate ?? 0,
          prepTimeAvgMin: dto.prepTimeAvgMin ?? 15,
        },
      });

      await tx.wallet.create({
        data: {
          ownerType: WalletOwnerType.VENDOR,
          ownerId: vendor.id,
          balanceUzs: 0,
        },
      });

      return vendor;
    });
  }

  private async assertVendorPermission(vendorId: string, user: AuthUser) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
    });
    if (!vendor) {
      throw new NotFoundException('Do‘kon topilmadi');
    }
    if (user.role !== UserRole.ADMIN && vendor.ownerId !== user.id) {
      throw new ForbiddenException('Siz faqat o‘z do‘koningizni boshqara olasiz');
    }
    return vendor;
  }

  async addProduct(vendorId: string, dto: CreateProductDto, user: AuthUser) {
    await this.assertVendorPermission(vendorId, user);
    return this.prisma.product.create({
      data: {
        vendorId,
        name: dto.name,
        description: dto.description,
        priceUzs: dto.priceUzs,
        imageUrl: dto.imageUrl,
        categoryName: dto.categoryName ?? 'Asosiy',
        isAvailable: dto.isAvailable ?? true,
        weightGrams: dto.weightGrams ?? 300,
      },
    });
  }

  async updateProduct(
    vendorId: string,
    productId: string,
    dto: UpdateProductDto,
    user: AuthUser,
  ) {
    await this.assertVendorPermission(vendorId, user);
    const product = await this.prisma.product.findFirst({
      where: { id: productId, vendorId },
    });
    if (!product) {
      throw new NotFoundException('Mahsulot topilmadi');
    }
    return this.prisma.product.update({
      where: { id: productId },
      data: dto,
    });
  }

  async setVendorOpen(vendorId: string, isOpen: boolean, user: AuthUser) {
    await this.assertVendorPermission(vendorId, user);
    return this.prisma.vendor.update({
      where: { id: vendorId },
      data: { isOpen },
    });
  }

  async updateVendor(vendorId: string, dto: UpdateVendorDto) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
    });
    if (!vendor) {
      throw new NotFoundException('Do‘kon topilmadi');
    }
    return this.prisma.vendor.update({
      where: { id: vendorId },
      data: dto,
    });
  }
}
