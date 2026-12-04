import {
  Body,
  Controller,
  Get,
  Param,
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
import { CreateWithdrawalDto, UpdateWithdrawalDto } from './dto/ledger.dto';
import { LedgerService } from './ledger.service';

@ApiTags('Wallets & Ledger')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class WalletsController {
  constructor(private readonly ledgerService: LedgerService) {}

  @Get('wallets/me')
  getMyWallet(@CurrentUser() user: AuthUser) {
    return this.ledgerService.getMyWallet(user);
  }

  @Post('wallets/withdraw')
  requestWithdrawal(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateWithdrawalDto,
  ) {
    return this.ledgerService.requestWithdrawal(user, dto);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @Get('admin/wallets')
  getPlatformSummary() {
    return this.ledgerService.listPlatformSummary();
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @Patch('admin/withdrawals/:id')
  updateWithdrawal(
    @Param('id') id: string,
    @Body() dto: UpdateWithdrawalDto,
  ) {
    return this.ledgerService.updateWithdrawal(id, dto);
  }
}
