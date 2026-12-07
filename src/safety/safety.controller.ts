import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { BlocksService } from './blocks.service';
import { ReportsService } from './reports.service';
import { CreateBlockDto, CreateReportDto } from './safety.dto';

@ApiTags('Safety')
@ApiBearerAuth()
@Controller()
export class SafetyController {
  constructor(
    private readonly reports: ReportsService,
    private readonly blocks: BlocksService,
  ) {}

  /** Folga por IP, porque no 4G muita gente divide o mesmo; o limite por conta fica no serviço. */
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @Post('reports')
  report(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateReportDto) {
    return this.reports.create(user.sub, dto);
  }

  @Get('blocks')
  listBlocks(@CurrentUser() user: AuthenticatedUser) {
    return this.blocks.list(user.sub);
  }

  @Post('blocks')
  block(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBlockDto) {
    return this.blocks.block(user.sub, dto);
  }

  @Delete('blocks/:userId')
  unblock(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') userId: string,
  ) {
    return this.blocks.unblock(user.sub, userId);
  }
}
