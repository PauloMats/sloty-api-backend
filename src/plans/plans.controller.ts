import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BusinessesService } from '../businesses/businesses.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { ProInterestDto } from './plans.dto';
import { PlansService } from './plans.service';

@ApiTags('Plans')
@ApiBearerAuth()
@Controller('plans')
export class PlansController {
  constructor(
    private readonly plans: PlansService,
    private readonly businesses: BusinessesService,
  ) {}

  @Get('me')
  async getMine(@CurrentUser() user: AuthenticatedUser) {
    return this.plans.getOverview(await this.managedBusinessId(user));
  }

  @Post('me/interest')
  async interest(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ProInterestDto,
  ) {
    return this.plans.registerInterest(
      await this.managedBusinessId(user),
      dto.cycle,
    );
  }

  private async managedBusinessId(user: AuthenticatedUser) {
    const business = await this.businesses.getMyBusiness(user);
    await this.businesses.assertCanManageBusiness(user, business.id);
    return business.id;
  }
}
