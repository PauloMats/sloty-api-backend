import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { CreateReviewDto } from './review.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('Reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post('appointments/:appointmentId/review')
  @ApiBearerAuth()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.create(user, appointmentId, dto);
  }

  @Public()
  @Get('businesses/:businessId/reviews')
  list(@Param('businessId') businessId: string) {
    return this.reviewsService.listByBusiness(businessId);
  }
}
