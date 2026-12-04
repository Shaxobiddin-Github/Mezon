import { Global, Module } from '@nestjs/common';
import { AdminCouriersController } from './admin-couriers.controller';
import { CourierController } from './courier.controller';
import { DispatchService } from './dispatch.service';

@Global()
@Module({
  controllers: [CourierController, AdminCouriersController],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
