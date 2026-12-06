import { Global, Module } from '@nestjs/common';
import { AdminReportsController } from './admin-reports.controller';
import { BlocksService } from './blocks.service';
import { ReportsService } from './reports.service';
import { SafetyController } from './safety.controller';

/** Global: reservas, pedidos e conversas consultam os bloqueios. */
@Global()
@Module({
  controllers: [SafetyController, AdminReportsController],
  providers: [BlocksService, ReportsService],
  exports: [BlocksService],
})
export class SafetyModule {}
