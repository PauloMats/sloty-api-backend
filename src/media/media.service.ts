import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BusinessStatus } from '@prisma/client';
import { BusinessesService } from '../businesses/businesses.service';
import { PlansService } from '../plans/plans.service';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeImage } from './image.util';
import { CreatePortfolioPhotoDto, UploadImageDto } from './media.dto';
import { mediaPath } from './media-path';
import { StorageService } from './storage.service';

const PHOTO_SELECT = {
  id: true,
  key: true,
  caption: true,
  createdAt: true,
} as const;

function toPhoto<T extends { key: string }>({ key, ...photo }: T) {
  return { ...photo, url: mediaPath(key) };
}

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly businesses: BusinessesService,
    private readonly plans: PlansService,
  ) {}

  async setAvatar(userId: string, dto: UploadImageDto) {
    const content = await normalizeImage(dto.data, 'avatar');
    const key = await this.storage.save(content);
    const previous = await this.replaceAvatarKey(userId, key);
    await this.storage.remove(previous);
    return { avatarUrl: mediaPath(key) };
  }

  async removeAvatar(userId: string) {
    const previous = await this.replaceAvatarKey(userId, null);
    await this.storage.remove(previous);
    return { avatarUrl: null };
  }

  async listPublicPortfolio(businessId: string) {
    const photos = await this.prisma.portfolioPhoto.findMany({
      where: { businessId, business: { status: BusinessStatus.ACTIVE } },
      orderBy: { createdAt: 'desc' },
      select: PHOTO_SELECT,
    });
    return photos.map(toPhoto);
  }

  async listMyPortfolio(user: AuthenticatedUser) {
    const businessId = await this.managedBusinessId(user);
    const photos = await this.prisma.portfolioPhoto.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      select: PHOTO_SELECT,
    });
    return photos.map(toPhoto);
  }

  async addPhoto(user: AuthenticatedUser, dto: CreatePortfolioPhotoDto) {
    const businessId = await this.managedBusinessId(user);
    const count = await this.prisma.portfolioPhoto.count({
      where: { businessId },
    });
    const limit = await this.plans.photoLimit(businessId);
    if (count >= limit) {
      throw new BadRequestException({
        code: 'PORTFOLIO_FULL',
        message: `The portfolio holds up to ${limit} photos.`,
      });
    }

    const content = await normalizeImage(dto.data, 'photo');
    const key = await this.storage.save(content);
    try {
      const photo = await this.prisma.portfolioPhoto.create({
        data: { businessId, key, caption: dto.caption?.trim() || null },
        select: PHOTO_SELECT,
      });
      return toPhoto(photo);
    } catch (error) {
      await this.storage.remove(key);
      throw error;
    }
  }

  async updateCaption(
    user: AuthenticatedUser,
    photoId: string,
    caption: string,
  ) {
    const photo = await this.findMyPhoto(user, photoId);
    const updated = await this.prisma.portfolioPhoto.update({
      where: { id: photo.id },
      data: { caption: caption.trim() || null },
      select: PHOTO_SELECT,
    });
    return toPhoto(updated);
  }

  async removePhoto(user: AuthenticatedUser, photoId: string) {
    const photo = await this.findMyPhoto(user, photoId);
    await this.prisma.portfolioPhoto.delete({ where: { id: photo.id } });
    await this.storage.remove(photo.key);
    return { success: true };
  }

  private async replaceAvatarKey(userId: string, key: string | null) {
    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { avatarKey: true },
    });
    await this.prisma.user.update({
      where: { id: userId },
      data: { avatarKey: key },
    });
    return current.avatarKey;
  }

  private async managedBusinessId(user: AuthenticatedUser) {
    const business = await this.businesses.getMyBusiness(user);
    await this.businesses.assertCanManageBusiness(user, business.id);
    return business.id;
  }

  private async findMyPhoto(user: AuthenticatedUser, photoId: string) {
    const businessId = await this.managedBusinessId(user);
    const photo = await this.prisma.portfolioPhoto.findFirst({
      where: { id: photoId, businessId },
    });
    if (!photo) {
      throw new NotFoundException({
        code: 'PHOTO_NOT_FOUND',
        message: 'Photo not found.',
      });
    }
    return photo;
  }
}
