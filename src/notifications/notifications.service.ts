import { Injectable } from '@nestjs/common';
import { NotificationChannel, NotificationStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  createEmailNotification(
    userId: string,
    template: string,
    payload: Record<string, unknown>,
  ) {
    return this.prisma.notification.create({
      data: {
        userId,
        channel: NotificationChannel.EMAIL,
        template,
        status: NotificationStatus.PENDING,
        payload: payload as never,
      },
    });
  }

  async listForUser(userId: string) {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return rows.map((row) => {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const text = (key: string) =>
        typeof payload[key] === 'string' ? (payload[key] as string) : undefined;
      return {
        id: row.id,
        kind: 'appointment',
        role: 'all',
        title: text('title') ?? 'Atualização do agendamento',
        body: text('body') ?? 'Toque para ver os detalhes.',
        appointmentId: text('appointmentId'),
        read: Boolean(row.readAt),
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  /** Sem id, marca todos. O filtro por dono impede mexer no aviso de outra pessoa. */
  async markRead(userId: string, notificationId?: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, id: notificationId },
      data: { readAt: new Date() },
    });
    return { updated: count };
  }

  async markNotificationSent(notificationId: string) {
    return this.prisma.notification.update({
      where: { id: notificationId },
      data: {
        status: NotificationStatus.SENT,
        sentAt: new Date(),
      },
    });
  }
}
