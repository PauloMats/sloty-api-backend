import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { EmailsService } from '../emails/emails.service';
import {
  appointmentCopy,
  AppointmentEmailTemplate,
} from '../emails/templates/appointment-email.templates';
import { NotificationsService } from './notifications.service';

interface AppointmentDomainEvent {
  appointmentId: string;
}

@Injectable()
export class AppointmentEventsListener {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailsService: EmailsService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @OnEvent('appointment.created')
  async onAppointmentCreated(event: AppointmentDomainEvent) {
    const appointment = await this.notify(
      event.appointmentId,
      'appointment-created-client',
      'appointment-created-business',
    );
    await this.emailsService.scheduleAppointmentReminders(
      appointment.id,
      appointment.startAt,
    );
  }

  @OnEvent('appointment.confirmed')
  async onAppointmentConfirmed(event: AppointmentDomainEvent) {
    await this.notify(event.appointmentId, 'appointment-confirmed-client');
  }

  @OnEvent('appointment.cancelled')
  async onAppointmentCancelled(event: AppointmentDomainEvent) {
    await this.notify(
      event.appointmentId,
      'appointment-cancelled-client',
      'appointment-cancelled-business',
    );
  }

  @OnEvent('appointment.rescheduled')
  async onAppointmentRescheduled(event: AppointmentDomainEvent) {
    const appointment = await this.notify(
      event.appointmentId,
      'appointment-rescheduled-client',
      'appointment-rescheduled-business',
    );
    await this.emailsService.scheduleAppointmentReminders(
      appointment.id,
      appointment.startAt,
    );
  }

  @OnEvent('appointment.on-the-way')
  async onAppointmentOnTheWay(event: AppointmentDomainEvent) {
    await this.notify(event.appointmentId, 'appointment-on-the-way-client');
  }

  /** Quem chegou está na porta: o aviso no app basta, sem e-mail. */
  @OnEvent('appointment.arrived')
  async onAppointmentArrived(event: AppointmentDomainEvent) {
    await this.notify(
      event.appointmentId,
      'appointment-arrived-client',
      undefined,
      false,
    );
  }

  @OnEvent('appointment.completed')
  async onAppointmentCompleted(event: AppointmentDomainEvent) {
    await this.notify(event.appointmentId, 'appointment-completed-client');
  }

  @OnEvent('appointment.review-requested')
  async onReviewRequested(event: AppointmentDomainEvent) {
    await this.notify(event.appointmentId, 'appointment-review-request-client');
  }

  private async notify(
    appointmentId: string,
    clientTemplate: AppointmentEmailTemplate,
    businessTemplate?: AppointmentEmailTemplate,
    emailClient = true,
  ) {
    const appointment = await this.loadAppointment(appointmentId);
    const context = {
      appointmentId: appointment.id,
      businessId: appointment.businessId,
      businessName: appointment.business.name,
      serviceName: appointment.service.name,
      appointmentStartAt: appointment.startAt.toISOString(),
      appointmentEndAt: appointment.endAt.toISOString(),
      appointmentTimezone: appointment.business.timezone,
      clientName: appointment.client.name,
    };
    const notification =
      await this.notificationsService.createEmailNotification(
        appointment.clientId,
        clientTemplate,
        this.noticePayload(clientTemplate, context),
      );
    if (emailClient) {
      await this.emailsService.queueAppointmentEmail({
        ...context,
        userId: appointment.clientId,
        toEmail: appointment.client.email,
        template: clientTemplate,
      });
    }
    await this.notificationsService.markNotificationSent(notification.id);

    if (businessTemplate) {
      const own = await this.notificationsService.createEmailNotification(
        appointment.business.owner.id,
        businessTemplate,
        this.noticePayload(businessTemplate, context),
      );
      await this.notificationsService.markNotificationSent(own.id);
    }

    // Sem e-mail próprio do negócio, o aviso vai para o dono da conta.
    const businessEmail =
      appointment.business.email || appointment.business.owner.email;
    if (businessTemplate && businessEmail) {
      await this.emailsService.queueAppointmentEmail({
        ...context,
        toEmail: businessEmail,
        template: businessTemplate,
      });
    }

    return appointment;
  }

  /** O texto fica gravado para a tela de avisos não depender do modelo de e-mail. */
  private noticePayload(
    template: AppointmentEmailTemplate,
    context: {
      appointmentId: string;
      businessName: string;
      serviceName: string;
      clientName: string;
    },
  ) {
    const copy = appointmentCopy(template, context);
    return {
      appointmentId: context.appointmentId,
      title: copy.title,
      body: `${context.serviceName}: ${copy.message}`,
    };
  }

  private loadAppointment(appointmentId: string) {
    return this.prisma.appointment.findUniqueOrThrow({
      where: { id: appointmentId },
      select: {
        id: true,
        businessId: true,
        clientId: true,
        startAt: true,
        endAt: true,
        business: {
          select: {
            name: true,
            email: true,
            timezone: true,
            owner: { select: { id: true, email: true } },
          },
        },
        service: {
          select: {
            name: true,
          },
        },
        client: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    });
  }
}
