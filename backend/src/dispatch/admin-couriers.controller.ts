import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { IsBoolean, IsNumber, IsOptional, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DispatchService } from './dispatch.service';

export class VerifyCourierDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isVerified?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0.5)
  maxDistanceKm?: number;
}

@ApiTags('Admin Couriers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/couriers')
export class AdminCouriersController {
  constructor(private readonly dispatchService: DispatchService) {}

  @Get()
  listCouriers() {
    return this.dispatchService.listAllCouriersForAdmin();
  }

  @Patch(':id/verify')
  verifyCourier(@Param('id') id: string, @Body() dto: VerifyCourierDto) {
    return this.dispatchService.verifyCourier(id, dto);
  }
}
