import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { ReportsService } from './reports.service';
import { ListReportsQueryDto, ResolveReportDto } from './safety.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/reports')
export class AdminReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  list(@Query() query: ListReportsQueryDto) {
    return this.reports.list(query.status);
  }

  @Patch(':reportId')
  resolve(@Param('reportId') reportId: string, @Body() dto: ResolveReportDto) {
    return this.reports.resolve(reportId, dto);
  }
}
