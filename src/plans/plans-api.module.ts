import { Module } from '@nestjs/common';
import { BusinessesModule } from '../businesses/businesses.module';
import { PlansController } from './plans.controller';

@Module({
  imports: [BusinessesModule],
  controllers: [PlansController],
})
export class PlansApiModule {}
