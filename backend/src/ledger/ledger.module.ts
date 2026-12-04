import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { WalletsController } from './wallets.controller';

@Global()
@Module({
  controllers: [WalletsController],
  providers: [LedgerService],
  exports: [LedgerService],
})
export class LedgerModule {}
