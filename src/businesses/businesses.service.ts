import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BusinessStatus, Prisma, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { mediaPath } from '../media/media-path';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateBusinessDto,
  ListBusinessesQueryDto,
  UpdateBusinessDto,
} from './dto/business.dto';

function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

function calculateDistanceKm(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
) {
  const earthRadiusKm = 6371;
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);

  return 2 * earthRadiusKm * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const PUBLIC_BUSINESS_SELECT = {
  id: true,
  categoryId: true,
  mode: true,
  name: true,
  slug: true,
  description: true,
  category: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zipCode: true,
  country: true,
  // O ponto é marcado pelo próprio profissional para aparecer no mapa.
  latitude: true,
  longitude: true,
  timezone: true,
  status: true,
  categoryRef: true,
  // Só a foto do dono sai daqui; veja withRatings.
  owner: { select: { avatarKey: true } },
  services: {
    where: { isActive: true },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.BusinessSelect;

@Injectable()
export class BusinessesService {
  constructor(private readonly prisma: PrismaService) {}

  create(user: AuthenticatedUser, dto: CreateBusinessDto) {
    if (user.role !== UserRole.OWNER && user.role !== UserRole.ADMIN) {
      throw new ForbiddenException({
        code: 'BUSINESS_CREATE_FORBIDDEN',
        message: 'Only owners and admins can create businesses.',
      });
    }

    return this.prisma.business.create({
      data: {
        ...dto,
        ownerId: user.sub,
      },
    });
  }

  async getMyBusiness(user: AuthenticatedUser) {
    const business = await this.findFirstAccessibleBusiness(user);
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'No business found for current user.',
      });
    }

    return business;
  }

  async updateMyBusiness(user: AuthenticatedUser, dto: UpdateBusinessDto) {
    const business = await this.getMyBusiness(user);
    await this.assertCanManageBusiness(user, business.id);
    return this.prisma.business.update({
      where: { id: business.id },
      data: dto,
    });
  }

  /** Acrescenta nota média e quantidade de avaliações. */
  private async withRatings<
    T extends { id: string; owner: { avatarKey: string | null } },
  >(businesses: T[]) {
    if (businesses.length === 0) {
      return [];
    }
    const groups = await this.prisma.review.groupBy({
      by: ['businessId'],
      where: { businessId: { in: businesses.map((item) => item.id) } },
      _avg: { rating: true },
      _count: { _all: true },
    });

    return businesses.map(({ owner, ...business }) => {
      const group = groups.find((item) => item.businessId === business.id);
      return {
        ...business,
        photoUrl: mediaPath(owner.avatarKey),
        ratingAverage: group?._avg.rating ?? 0,
        ratingCount: group?._count._all ?? 0,
      };
    });
  }

  async list(query: ListBusinessesQueryDto = {}) {
    const where: Prisma.BusinessWhereInput = {
      status: BusinessStatus.ACTIVE,
      // O cadastro da conta cria um negócio vazio; só aparece depois do perfil.
      AND: {
        OR: [
          { category: { not: null } },
          { categoryId: { not: null } },
          { services: { some: { isActive: true } } },
        ],
      },
      ...(query.city
        ? {
            city: {
              contains: query.city,
              mode: 'insensitive',
            },
          }
        : {}),
      ...(query.category
        ? {
            OR: [
              {
                category: {
                  contains: query.category,
                  mode: 'insensitive',
                },
              },
              {
                categoryRef: {
                  slug: query.category,
                },
              },
            ],
          }
        : {}),
    };
    const found = await this.prisma.business.findMany({
      where,
      select: PUBLIC_BUSINESS_SELECT,
      orderBy: {
        createdAt: 'desc',
      },
      take: query.limit ?? 50,
    });
    const businesses = await this.withRatings(found);

    if (query.lat === undefined || query.lng === undefined) {
      return businesses;
    }

    const radiusKm = query.radiusKm ?? 25;
    return businesses
      .map((publicBusiness) => {
        const { latitude, longitude } = publicBusiness;
        if (latitude === null || longitude === null) {
          return { ...publicBusiness, distanceKm: null };
        }

        return {
          ...publicBusiness,
          distanceKm: Number(
            calculateDistanceKm(
              { lat: query.lat as number, lng: query.lng as number },
              { lat: latitude, lng: longitude },
            ).toFixed(2),
          ),
        };
      })
      .filter(
        (business) =>
          business.distanceKm === null || business.distanceKm <= radiusKm,
      )
      .sort(
        (left, right) =>
          (left.distanceKm ?? Number.MAX_SAFE_INTEGER) -
          (right.distanceKm ?? Number.MAX_SAFE_INTEGER),
      );
  }

  async getById(businessId: string) {
    const business = await this.prisma.business.findFirstOrThrow({
      where: { id: businessId, status: BusinessStatus.ACTIVE },
      select: PUBLIC_BUSINESS_SELECT,
    });
    return (await this.withRatings([business]))[0];
  }

  async getPublicById(businessId: string) {
    const business = await this.prisma.business.findFirstOrThrow({
      where: { id: businessId, status: BusinessStatus.ACTIVE },
      select: {
        ...PUBLIC_BUSINESS_SELECT,
        weeklyAvailability: {
          where: { isActive: true },
          select: {
            dayOfWeek: true,
            startTime: true,
            endTime: true,
            isActive: true,
          },
        },
      },
    });
    return (await this.withRatings([business]))[0];
  }

  async assertCanManageBusiness(user: AuthenticatedUser, businessId: string) {
    if (user.role === UserRole.ADMIN) {
      return;
    }

    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });

    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found.',
      });
    }

    if (business.ownerId === user.sub) {
      return;
    }

    const membership = await this.prisma.businessMember.findFirst({
      where: {
        businessId,
        userId: user.sub,
        isActive: true,
        role: {
          in: [UserRole.OWNER, UserRole.STAFF],
        },
      },
    });

    if (!membership) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_FORBIDDEN',
        message: 'You do not have access to manage this business.',
      });
    }
  }

  private async findFirstAccessibleBusiness(user: AuthenticatedUser) {
    if (user.role === UserRole.ADMIN) {
      return this.prisma.business.findFirst({
        orderBy: { createdAt: 'asc' },
      });
    }

    const ownedBusiness = await this.prisma.business.findFirst({
      where: { ownerId: user.sub },
      orderBy: { createdAt: 'asc' },
    });

    if (ownedBusiness) {
      return ownedBusiness;
    }

    return this.prisma.business.findFirst({
      where: {
        members: {
          some: {
            userId: user.sub,
            isActive: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }
}
