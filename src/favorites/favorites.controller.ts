import { Controller, Delete, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BusinessStatus } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('Favorites')
@ApiBearerAuth()
@Controller('users/me/favorites')
export class FavoritesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    const favorites = await this.prisma.favorite.findMany({
      where: { userId: user.sub, business: { status: BusinessStatus.ACTIVE } },
      orderBy: { createdAt: 'desc' },
      select: { businessId: true },
    });
    return favorites.map((item) => item.businessId);
  }

  @Put(':businessId')
  async add(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
  ) {
    await this.prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    await this.prisma.favorite.upsert({
      where: { userId_businessId: { userId: user.sub, businessId } },
      create: { userId: user.sub, businessId },
      update: {},
    });
    return { success: true };
  }

  @Delete(':businessId')
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
  ) {
    await this.prisma.favorite.deleteMany({
      where: { userId: user.sub, businessId },
    });
    return { success: true };
  }
}
