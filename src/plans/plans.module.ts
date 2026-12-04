import { Global, Module } from '@nestjs/common';
import { PlansService } from './plans.service';

/** Global: reservas, propostas, fotos e a busca consultam o plano. */
@Global()
@Module({
  providers: [PlansService],
  exports: [PlansService],
})
export class PlansModule {}
