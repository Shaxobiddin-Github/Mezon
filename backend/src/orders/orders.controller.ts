import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  CancelOrderDto,
  CreateOrderDto,
  PinConfirmDto,
  VendorAcceptOrderDto,
} from './dto/order.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @UseGuards(RolesGuard)
  @Roles(UserRole.CUSTOMER)
  @Post()
  createOrder(@CurrentUser() user: AuthUser, @Body() dto: CreateOrderDto) {
    return this.ordersService.createOrder(user, dto);
  }

  @Get('my')
  getMyOrders(@CurrentUser() user: AuthUser) {
    return this.ordersService.getMyOrders(user);
  }

  @Get(':id')
  getOrder(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.ordersService.getOrderById(id, user);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.VENDOR_OWNER, UserRole.ADMIN)
  @Post(':id/vendor-accept')
  vendorAccept(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: VendorAcceptOrderDto,
  ) {
    return this.ordersService.vendorAccept(id, user, dto.prepTimeMin);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.VENDOR_OWNER, UserRole.ADMIN)
  @Post(':id/vendor-reject')
  vendorReject(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.vendorReject(id, user, dto.reason);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.COURIER)
  @Post(':id/courier-accept')
  courierAccept(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.ordersService.courierAccept(id, user);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.COURIER)
  @Post(':id/pickup')
  confirmPickup(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: PinConfirmDto,
  ) {
    return this.ordersService.confirmPickup(id, user, dto.pin);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.COURIER)
  @Post(':id/deliver')
  confirmDelivery(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: PinConfirmDto,
  ) {
    return this.ordersService.confirmDelivery(id, user, dto.pin);
  }

  @Post(':id/cancel')
  cancelOrder(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancelOrder(id, user, dto.reason);
  }
}
