import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBlockDto } from './safety.dto';

type Client = Prisma.TransactionClient | PrismaService;

@Injectable()
export class BlocksService {
  constructor(private readonly prisma: PrismaService) {}

  async block(userId: string, dto: CreateBlockDto) {
    const targetId = await this.resolveUserId(dto);
    if (targetId === userId) {
      throw new BadRequestException({
        code: 'BLOCK_SELF',
        message: 'You cannot block yourself.',
      });
    }
    await this.prisma.userBlock.upsert({
      where: {
        blockerId_blockedId: { blockerId: userId, blockedId: targetId },
      },
      create: { blockerId: userId, blockedId: targetId },
      update: {},
    });
    return this.list(userId);
  }

  async unblock(userId: string, blockedId: string) {
    await this.prisma.userBlock.deleteMany({
      where: { blockerId: userId, blockedId },
    });
    return this.list(userId);
  }

  async list(userId: string) {
    const blocks = await this.prisma.userBlock.findMany({
      where: { blockerId: userId },
      orderBy: { createdAt: 'desc' },
      select: {
        createdAt: true,
        blocked: {
          select: {
            id: true,
            name: true,
            isActive: true,
            ownedBusinesses: {
              orderBy: { createdAt: 'asc' },
              take: 1,
              select: { id: true, name: true },
            },
          },
        },
      },
    });
    return blocks.map(({ createdAt, blocked }) => {
      const business = blocked.ownedBusinesses[0];
      return {
        userId: blocked.id,
        businessId: business?.id ?? null,
        // Conta apagada já vem anonimizada, e o nome do negócio é o público.
        name: business?.name ?? blocked.name,
        blockedAt: createdAt,
      };
    });
  }

  /** Quem bloqueou, ou foi bloqueado, não reserva, pede nem conversa com o negócio. */
  async assertNoBlockWithBusiness(
    userId: string,
    businessId: string,
    db: Client = this.prisma,
  ) {
    const business = await db.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    if (business) {
      await this.assertNoBlock(userId, business.ownerId, db);
    }
  }

  async assertNoBlock(userA: string, userB: string, db: Client = this.prisma) {
    if (userA === userB) {
      return;
    }
    const found = await db.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: userA, blockedId: userB },
          { blockerId: userB, blockedId: userA },
        ],
      },
      select: { id: true },
    });
    if (found) {
      throw new ForbiddenException({
        code: 'USER_BLOCKED',
        message: 'This interaction is not available.',
      });
    }
  }

  private async resolveUserId(dto: CreateBlockDto) {
    if (dto.userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: dto.userId },
        select: { id: true },
      });
      if (user) {
        return user.id;
      }
    } else if (dto.businessId) {
      const business = await this.prisma.business.findUnique({
        where: { id: dto.businessId },
        select: { ownerId: true },
      });
      if (business) {
        return business.ownerId;
      }
    } else {
      throw new BadRequestException({
        code: 'BLOCK_TARGET_REQUIRED',
        message: 'Send userId or businessId.',
      });
    }
    throw new NotFoundException({
      code: 'BLOCK_TARGET_NOT_FOUND',
      message: 'Person not found.',
    });
  }
}
