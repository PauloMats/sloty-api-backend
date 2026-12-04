import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { RecordPaymentDto } from '../common/dto/payment.dto';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import {
  CreateServiceProposalDto,
  CreateServiceRequestDto,
  ListServiceRequestsQueryDto,
} from './dto/service-request.dto';
import { ServiceRequestsService } from './service-requests.service';

@ApiTags('Service Requests')
@Controller('service-requests')
export class ServiceRequestsController {
  constructor(
    private readonly serviceRequestsService: ServiceRequestsService,
  ) {}

  @Post()
  @ApiBearerAuth()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateServiceRequestDto,
  ) {
    return this.serviceRequestsService.create(user, dto);
  }

  @Public()
  @Get('open')
  listOpen(@Query() query: ListServiceRequestsQueryDto) {
    return this.serviceRequestsService.listOpen(query);
  }

  @Get('me')
  @ApiBearerAuth()
  listMine(@CurrentUser() user: AuthenticatedUser) {
    return this.serviceRequestsService.listMine(user);
  }

  @Get('inbox/:businessId')
  @ApiBearerAuth()
  listInbox(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
  ) {
    return this.serviceRequestsService.listInbox(user, businessId);
  }

  @Patch(':requestId/cancel')
  @ApiBearerAuth()
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
  ) {
    return this.serviceRequestsService.cancel(user, requestId);
  }

  @Patch(':requestId/complete')
  @ApiBearerAuth()
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
  ) {
    return this.serviceRequestsService.complete(user, requestId);
  }

  @Patch(':requestId/payment')
  @ApiBearerAuth()
  recordPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
    @Body() dto: RecordPaymentDto,
  ) {
    return this.serviceRequestsService.recordPayment(user, requestId, dto);
  }

  @Delete(':requestId/payment')
  @ApiBearerAuth()
  clearPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
  ) {
    return this.serviceRequestsService.clearPayment(user, requestId);
  }

  @Get(':requestId')
  @ApiBearerAuth()
  getById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
  ) {
    return this.serviceRequestsService.getById(user, requestId);
  }

  @Post(':requestId/proposals')
  @ApiBearerAuth()
  createProposal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
    @Body() dto: CreateServiceProposalDto,
  ) {
    return this.serviceRequestsService.createProposal(user, requestId, dto);
  }

  @Patch(':requestId/proposals/:proposalId/accept')
  @ApiBearerAuth()
  acceptProposal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
    @Param('proposalId') proposalId: string,
  ) {
    return this.serviceRequestsService.acceptProposal(
      user,
      requestId,
      proposalId,
    );
  }
}
