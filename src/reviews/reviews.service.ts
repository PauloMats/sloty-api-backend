import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AppointmentStatus } from '@prisma/client';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReviewDto } from './review.dto';

@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    user: AuthenticatedUser,
    appointmentId: string,
    dto: CreateReviewDto,
  ) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { review: true },
    });

    if (!appointment || appointment.clientId !== user.sub) {
      throw new ForbiddenException({
        code: 'REVIEW_FORBIDDEN',
        message: 'Only the client of the appointment can review it.',
      });
    }

    if (appointment.status !== AppointmentStatus.COMPLETED) {
      throw new BadRequestException({
        code: 'REVIEW_NOT_ALLOWED',
        message: 'Only completed appointments can be reviewed.',
      });
    }

    if (appointment.review) {
      throw new ConflictException({
        code: 'REVIEW_EXISTS',
        message: 'This appointment was already reviewed.',
      });
    }

    return this.prisma.review.create({
      data: {
        appointmentId,
        businessId: appointment.businessId,
        clientId: user.sub,
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
      },
      select: { id: true, rating: true, comment: true, createdAt: true },
    });
  }

  async listByBusiness(businessId: string) {
    const reviews = await this.prisma.review.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        rating: true,
        comment: true,
        createdAt: true,
        client: { select: { name: true } },
      },
    });

    // A lista é pública, então só o primeiro nome aparece.
    return reviews.map(({ client, ...review }) => ({
      ...review,
      clientName: client.name.trim().split(/\s+/)[0],
    }));
  }
}
