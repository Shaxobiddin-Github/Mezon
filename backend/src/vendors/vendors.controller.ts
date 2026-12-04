import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { UserRole, VendorCategory } from '@prisma/client';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  CreateProductDto,
  CreateVendorDto,
  UpdateProductDto,
  UpdateVendorDto,
  UpdateVendorStatusDto,
} from './dto/vendor.dto';
import { VendorsService } from './vendors.service';

@ApiTags('Vendors & Menu')
@Controller()
export class VendorsController {
  constructor(private readonly vendorsService: VendorsService) {}

  @Get('vendors')
  @ApiQuery({ name: 'lat', required: false, type: Number })
  @ApiQuery({ name: 'lng', required: false, type: Number })
  @ApiQuery({ name: 'radiusKm', required: false, type: Number })
  @ApiQuery({ name: 'category', required: false, enum: VendorCategory })
  @ApiQuery({ name: 'includeInactive', required: false, type: Boolean })
  listVendors(
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
    @Query('category') category?: VendorCategory,
    @Query('includeInactive') includeInactive?: string,
  ) {
    return this.vendorsService.listVendors({
      lat: lat !== undefined ? Number(lat) : undefined,
      lng: lng !== undefined ? Number(lng) : undefined,
      radiusKm: radiusKm !== undefined ? Number(radiusKm) : undefined,
      category,
      includeInactive: includeInactive === 'true',
    });
  }

  @Get('vendors/:id')
  getVendor(@Param('id') id: string) {
    return this.vendorsService.getVendorById(id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Post('admin/vendors')
  createVendor(@Body() dto: CreateVendorDto) {
    return this.vendorsService.createVendor(dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Patch('admin/vendors/:id')
  updateVendor(@Param('id') id: string, @Body() dto: UpdateVendorDto) {
    return this.vendorsService.updateVendor(id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.VENDOR_OWNER, UserRole.ADMIN)
  @Post('vendors/:id/products')
  addProduct(
    @Param('id') vendorId: string,
    @Body() dto: CreateProductDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vendorsService.addProduct(vendorId, dto, user);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.VENDOR_OWNER, UserRole.ADMIN)
  @Patch('vendors/:id/products/:productId')
  updateProduct(
    @Param('id') vendorId: string,
    @Param('productId') productId: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vendorsService.updateProduct(vendorId, productId, dto, user);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.VENDOR_OWNER, UserRole.ADMIN)
  @Patch('vendors/:id/status')
  setVendorOpen(
    @Param('id') vendorId: string,
    @Body() dto: UpdateVendorStatusDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vendorsService.setVendorOpen(vendorId, dto.isOpen, user);
  }
}
