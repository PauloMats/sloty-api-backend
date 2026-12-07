import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BusinessStatus,
  Prisma,
  ReportStatus,
  ReportTargetType,
} from '@prisma/client';
import { StorageService } from '../media/storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReportDto, ReportAction, ResolveReportDto } from './safety.dto';

/** Denúncias novas por conta em uma hora: denúncia em massa também é abuso. */
export const REPORTS_PER_HOUR = 10;

type Target = {
  targetUserId: string | null;
  businessId: string | null;
  snapshot: Prisma.InputJsonValue;
};

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async create(userId: string, dto: CreateReportDto) {
    const target = await this.resolveTarget(userId, dto);
    if (target.targetUserId === userId) {
      throw new BadRequestException({
        code: 'REPORT_SELF',
        message: 'You cannot report yourself.',
      });
    }

    // Repetir a denúncia enquanto ela está aberta não cria outra.
    const open = await this.prisma.report.findFirst({
      where: {
        reporterId: userId,
        targetType: dto.targetType,
        targetId: dto.targetId,
        status: ReportStatus.OPEN,
      },
      select: { id: true, status: true, createdAt: true },
    });
    if (open) {
      return open;
    }

    const recent = await this.prisma.report.count({
      where: {
        reporterId: userId,
        createdAt: { gte: new Date(Date.now() - 3_600_000) },
      },
    });
    if (recent >= REPORTS_PER_HOUR) {
      throw new HttpException(
        {
          code: 'REPORT_RATE_LIMIT',
          message: 'Too many reports. Try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.prisma.report.create({
      data: {
        reporterId: userId,
        targetType: dto.targetType,
        targetId: dto.targetId,
        reason: dto.reason,
        details: dto.details || undefined,
        ...target,
      },
      select: { id: true, status: true, createdAt: true },
    });
  }

  list(status: ReportStatus = ReportStatus.OPEN) {
    return this.prisma.report.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: {
        reporter: { select: { id: true, name: true, email: true } },
        targetUser: { select: { id: true, name: true, email: true } },
      },
    });
  }

  async resolve(reportId: string, dto: ResolveReportDto) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) {
      throw new NotFoundException({
        code: 'REPORT_NOT_FOUND',
        message: 'Report not found.',
      });
    }
    const action: ReportAction = dto.action ?? 'NONE';
    if (dto.status === 'DISMISSED' && action !== 'NONE') {
      throw new BadRequestException({
        code: 'REPORT_DISMISS_WITH_ACTION',
        message: 'A dismissed report cannot carry an action.',
      });
    }

    const removed = await this.prisma.$transaction(async (tx) => {
      const photoKey = await this.apply(tx, report, action);
      await tx.report.update({
        where: { id: reportId },
        data: {
          status: dto.status,
          action,
          resolution: dto.resolution || null,
          resolvedAt: new Date(),
        },
      });
      return photoKey;
    });
    await this.storage.remove(removed);
    return this.prisma.report.findUniqueOrThrow({ where: { id: reportId } });
  }

  /** Devolve a chave da foto apagada, para o arquivo sair do disco depois. */
  private async apply(
    tx: Prisma.TransactionClient,
    report: {
      targetType: ReportTargetType;
      targetId: string;
      targetUserId: string | null;
      businessId: string | null;
    },
    action: ReportAction,
  ) {
    if (action === 'HIDE_BUSINESS') {
      await this.hideBusinesses(tx, report);
    } else if (action === 'SUSPEND_USER') {
      if (!report.targetUserId) {
        throw this.noTarget();
      }
      await tx.user.update({
        where: { id: report.targetUserId },
        data: { isActive: false },
      });
      await tx.refreshToken.updateMany({
        where: { userId: report.targetUserId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.business.updateMany({
        where: { ownerId: report.targetUserId },
        data: { status: BusinessStatus.INACTIVE },
      });
    } else if (action === 'REMOVE_CONTENT') {
      if (report.targetType === ReportTargetType.MESSAGE) {
        await tx.message.updateMany({
          where: { id: report.targetId },
          data: { body: '[mensagem removida pela moderação]' },
        });
      } else if (report.targetType === ReportTargetType.REVIEW) {
        await tx.review.deleteMany({ where: { id: report.targetId } });
      } else if (report.targetType === ReportTargetType.PHOTO) {
        const photo = await tx.portfolioPhoto.findUnique({
          where: { id: report.targetId },
          select: { key: true },
        });
        await tx.portfolioPhoto.deleteMany({ where: { id: report.targetId } });
        return photo?.key;
      } else {
        throw new BadRequestException({
          code: 'REPORT_NOTHING_TO_REMOVE',
          message: 'Only messages, reviews and photos can be removed.',
        });
      }
    }
    return undefined;
  }

  private async hideBusinesses(
    tx: Prisma.TransactionClient,
    report: { targetUserId: string | null; businessId: string | null },
  ) {
    if (!report.businessId && !report.targetUserId) {
      throw this.noTarget();
    }
    await tx.business.updateMany({
      where: report.businessId
        ? { id: report.businessId }
        : { ownerId: report.targetUserId! },
      data: { status: BusinessStatus.INACTIVE },
    });
  }

  private noTarget() {
    return new BadRequestException({
      code: 'REPORT_NO_TARGET',
      message: 'The reported account no longer exists.',
    });
  }

  private async resolveTarget(
    userId: string,
    dto: CreateReportDto,
  ): Promise<Target> {
    const missing = () =>
      new NotFoundException({
        code: 'REPORT_TARGET_NOT_FOUND',
        message: 'What you tried to report was not found.',
      });

    switch (dto.targetType) {
      case ReportTargetType.BUSINESS: {
        const business = await this.prisma.business.findUnique({
          where: { id: dto.targetId },
          select: { id: true, ownerId: true, name: true, description: true },
        });
        if (!business) throw missing();
        return {
          targetUserId: business.ownerId,
          businessId: business.id,
          snapshot: { name: business.name, description: business.description },
        };
      }
      case ReportTargetType.USER: {
        const user = await this.prisma.user.findUnique({
          where: { id: dto.targetId },
          select: { id: true, name: true },
        });
        if (!user) throw missing();
        return {
          targetUserId: user.id,
          businessId: null,
          snapshot: { name: user.name },
        };
      }
      case ReportTargetType.MESSAGE: {
        const message = await this.prisma.message.findUnique({
          where: { id: dto.targetId },
          select: {
            body: true,
            senderId: true,
            createdAt: true,
            conversation: {
              select: {
                clientId: true,
                businessId: true,
                business: { select: { ownerId: true } },
              },
            },
          },
        });
        const { conversation } = message ?? {};
        // Só quem participa da conversa a vê, então só ela pode denunciar.
        if (
          !message ||
          !conversation ||
          (conversation.clientId !== userId &&
            conversation.business.ownerId !== userId)
        ) {
          throw missing();
        }
        return {
          targetUserId: message.senderId,
          businessId: conversation.businessId,
          snapshot: { body: message.body, sentAt: message.createdAt },
        };
      }
      case ReportTargetType.REVIEW: {
        const review = await this.prisma.review.findUnique({
          where: { id: dto.targetId },
          select: {
            clientId: true,
            businessId: true,
            rating: true,
            comment: true,
          },
        });
        if (!review) throw missing();
        return {
          targetUserId: review.clientId,
          businessId: review.businessId,
          snapshot: { rating: review.rating, comment: review.comment },
        };
      }
      case ReportTargetType.PHOTO: {
        const photo = await this.prisma.portfolioPhoto.findUnique({
          where: { id: dto.targetId },
          select: {
            key: true,
            caption: true,
            businessId: true,
            business: { select: { ownerId: true } },
          },
        });
        if (!photo) throw missing();
        return {
          targetUserId: photo.business.ownerId,
          businessId: photo.businessId,
          snapshot: { key: photo.key, caption: photo.caption },
        };
      }
    }
  }
}
