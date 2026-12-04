import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DispatchService } from './dispatch.service';
import {
  UpdateCourierLocationDto,
  UpdateCourierStatusDto,
} from './dto/dispatch.dto';

@ApiTags('Courier & Dispatch')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.COURIER)
@Controller()
export class CourierController {
  constructor(private readonly dispatchService: DispatchService) {}

  @Patch('couriers/me/status')
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateCourierStatusDto,
  ) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }
    return this.dispatchService.updateCourierStatus(
      user.courierId,
      dto.isOnline,
      dto.lat,
      dto.lng,
    );
  }

  @Post('couriers/me/location')
  updateLocation(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateCourierLocationDto,
  ) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }
    return this.dispatchService.updateCourierLocation(
      user.courierId,
      dto.lat,
      dto.lng,
    );
  }

  @Get('dispatch/available')
  getAvailable(@CurrentUser() user: AuthUser) {
    if (!user.courierId) {
      throw new BadRequestException('Kuryer profili topilmadi');
    }
    return this.dispatchService.getAvailableOrdersForCourier(user.courierId);
  }
}
