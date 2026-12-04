import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { FastifyReply } from 'fastify';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import {
  CreatePortfolioPhotoDto,
  UpdatePortfolioPhotoDto,
  UploadImageDto,
} from './media.dto';
import { MediaService } from './media.service';
import { StorageService } from './storage.service';

const UPLOAD_LIMIT = { default: { limit: 20, ttl: 60_000 } };

@ApiTags('Media')
@Controller()
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly storage: StorageService,
  ) {}

  @Public()
  @SkipThrottle()
  @Get('media/:key')
  async serve(@Param('key') key: string, @Res() reply: FastifyReply) {
    const content = await this.storage.read(key);
    return (
      reply
        .header('Content-Type', 'image/jpeg')
        // A chave muda a cada envio, então o arquivo nunca é reescrito.
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        // O aplicativo web fica em outra origem.
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .send(content)
    );
  }

  @ApiBearerAuth()
  @Throttle(UPLOAD_LIMIT)
  @Put('users/me/avatar')
  setAvatar(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UploadImageDto,
  ) {
    return this.media.setAvatar(user.sub, dto);
  }

  @ApiBearerAuth()
  @Delete('users/me/avatar')
  removeAvatar(@CurrentUser() user: AuthenticatedUser) {
    return this.media.removeAvatar(user.sub);
  }

  @ApiBearerAuth()
  @Get('businesses/me/portfolio')
  listMine(@CurrentUser() user: AuthenticatedUser) {
    return this.media.listMyPortfolio(user);
  }

  @ApiBearerAuth()
  @Throttle(UPLOAD_LIMIT)
  @Post('businesses/me/portfolio')
  add(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePortfolioPhotoDto,
  ) {
    return this.media.addPhoto(user, dto);
  }

  @ApiBearerAuth()
  @Patch('businesses/me/portfolio/:photoId')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('photoId') photoId: string,
    @Body() dto: UpdatePortfolioPhotoDto,
  ) {
    return this.media.updateCaption(user, photoId, dto.caption);
  }

  @ApiBearerAuth()
  @Delete('businesses/me/portfolio/:photoId')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('photoId') photoId: string,
  ) {
    return this.media.removePhoto(user, photoId);
  }

  @Public()
  @Get('businesses/:businessId/portfolio')
  listPublic(@Param('businessId') businessId: string) {
    return this.media.listPublicPortfolio(businessId);
  }
}
