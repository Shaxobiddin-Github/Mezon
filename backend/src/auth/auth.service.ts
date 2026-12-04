import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserRole, VehicleType, WalletOwnerType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './dto/auth.dto';

const DEFAULT_MAX_DISTANCE_KM: Record<VehicleType, number> = {
  WALK: 1.5,
  BIKE: 3.5,
  SCOOTER: 7.0,
  CAR: 50.0,
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const existing = await this.prisma.user.findUnique({
      where: { phone: dto.phone },
    });
    if (existing) {
      throw new ConflictException('Bu telefon raqami allaqachon ro‘yxatdan o‘tgan');
    }

    const role = dto.role ?? UserRole.CUSTOMER;
    if (role === UserRole.ADMIN) {
      throw new BadRequestException('Admin yaratishga ruxsat yo‘q');
    }
    if (role === UserRole.COURIER && !dto.vehicleType) {
      throw new BadRequestException('Kuryer uchun transport turi (vehicleType) majburiy');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    const result = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          phone: dto.phone,
          fullName: dto.fullName,
          passwordHash,
          role,
        },
      });

      let courierId: string | null = null;
      if (role === UserRole.COURIER && dto.vehicleType) {
        const courier = await tx.courier.create({
          data: {
            userId: user.id,
            vehicleType: dto.vehicleType,
            vehicleModel: dto.vehicleModel,
            plateNumber: dto.plateNumber,
            maxDistanceKm: DEFAULT_MAX_DISTANCE_KM[dto.vehicleType],
            isVerified: true,
          },
        });
        courierId = courier.id;
        await tx.wallet.create({
          data: {
            ownerType: WalletOwnerType.COURIER,
            ownerId: courier.id,
            balanceUzs: 0,
          },
        });
      } else if (role === UserRole.CUSTOMER) {
        await tx.wallet.create({
          data: {
            ownerType: WalletOwnerType.CUSTOMER,
            ownerId: user.id,
            balanceUzs: 0,
          },
        });
      }

      return { user, courierId };
    });

    return this.buildAuthResponse(
      result.user.id,
      result.user.phone,
      result.user.fullName,
      result.user.role,
      null,
      result.courierId,
    );
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { phone: dto.phone },
      include: { vendor: true, courier: true },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Telefon yoki parol noto‘g‘ri');
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Telefon yoki parol noto‘g‘ri');
    }

    return this.buildAuthResponse(
      user.id,
      user.phone,
      user.fullName,
      user.role,
      user.vendor?.id ?? null,
      user.courier?.id ?? null,
    );
  }

  private buildAuthResponse(
    id: string,
    phone: string,
    fullName: string,
    role: UserRole,
    vendorId: string | null,
    courierId: string | null,
  ) {
    const accessToken = this.jwtService.sign({
      sub: id,
      phone,
      role,
    });
    return {
      accessToken,
      user: {
        id,
        phone,
        fullName,
        role,
        vendorId,
        courierId,
      },
    };
  }
}
