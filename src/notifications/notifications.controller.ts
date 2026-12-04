import { Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationsService.listForUser(user.sub);
  }

  @Patch('read-all')
  readAll(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationsService.markRead(user.sub);
  }

  @Patch(':notificationId/read')
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Param('notificationId') notificationId: string,
  ) {
    return this.notificationsService.markRead(user.sub, notificationId);
  }
}
