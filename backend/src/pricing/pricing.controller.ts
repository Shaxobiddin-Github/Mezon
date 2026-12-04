import { Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { QuoteDeliveryDto, UpdatePricingRuleDto } from './dto/pricing.dto';
import { PricingService } from './pricing.service';

@ApiTags('Pricing')
@Controller()
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  @Post('pricing/quote')
  quote(@Body() dto: QuoteDeliveryDto) {
    return this.pricingService.calculateQuote(
      dto.vendorId,
      dto.dropoffLat,
      dto.dropoffLng,
    );
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Get('admin/pricing-rules')
  getRule() {
    return this.pricingService.getActiveRule();
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Patch('admin/pricing-rules')
  updateRule(@Body() dto: UpdatePricingRuleDto) {
    return this.pricingService.updateRule(dto);
  }
}
