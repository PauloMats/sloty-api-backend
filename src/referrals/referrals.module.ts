import { Module } from '@nestjs/common';
import { ReferralsController } from './referrals.controller';
import { ReferralsListener } from './referrals.listener';
import { ReferralsService } from './referrals.service';

@Module({
  controllers: [ReferralsController],
  providers: [ReferralsService, ReferralsListener],
})
export class ReferralsModule {}
