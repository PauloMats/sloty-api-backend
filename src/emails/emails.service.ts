import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppointmentStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { DateTime } from 'luxon';
import { Resend } from 'resend';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppointmentEmailTemplate,
  renderAppointmentEmailTemplate,
} from './templates/appointment-email.templates';

const REMINDERS = [
  { template: 'appointment-reminder-24h', offsetHours: 24 },
  { template: 'appointment-reminder-2h', offsetHours: 2 },
] as const;

const RETRY_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: 100,
  removeOnFail: 100,
};

function isResendPlaceholderKey(value?: string | null) {
  return !value || value === 're_test_key';
}

export interface AppointmentEmailContext {
  appointmentId: string;
  businessId?: string;
  userId?: string;
  toEmail: string;
  template: AppointmentEmailTemplate;
  businessName: string;
  serviceName: string;
  appointmentStartAt: string;
  appointmentEndAt: string;
  appointmentTimezone: string;
  clientName: string;
}

export interface ResendWebhookPayload {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    to?: string[];
    from?: string;
    subject?: string;
  };
}

@Injectable()
export class EmailsService {
  private readonly logger = new Logger(EmailsService.name);
  private readonly resend: Resend | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @InjectQueue('emails') private readonly emailsQueue: Queue,
    @InjectQueue('reminders') private readonly remindersQueue: Queue,
  ) {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');
    this.resend = isResendPlaceholderKey(apiKey) ? null : new Resend(apiKey);
  }

  async queueAppointmentEmail(payload: AppointmentEmailContext) {
    // O BullMQ não aceita ":" no id. O horário entra para uma remarcação gerar outro e-mail.
    const jobId = [
      payload.template,
      payload.appointmentId,
      new Date(payload.appointmentStartAt).getTime(),
      payload.toEmail,
    ]
      .join('_')
      .replace(/:/g, '-');
    await this.emailsQueue.add('send-appointment-email', payload, {
      jobId,
      ...RETRY_OPTIONS,
    });
  }

  /** Lembretes antigos não precisam ser apagados: são conferidos na hora de enviar. */
  async scheduleAppointmentReminders(appointmentId: string, startAt: Date) {
    for (const reminder of REMINDERS) {
      const delay = DateTime.fromJSDate(startAt)
        .minus({ hours: reminder.offsetHours })
        .diffNow()
        .as('milliseconds');

      if (delay > 0) {
        await this.remindersQueue.add(
          'send-reminder',
          {
            appointmentId,
            template: reminder.template,
            startAt: startAt.toISOString(),
          },
          {
            delay,
            jobId: `${reminder.template}_${appointmentId}_${startAt.getTime()}`,
            ...RETRY_OPTIONS,
          },
        );
      }
    }
  }

  async sendAppointmentEmail(payload: AppointmentEmailContext) {
    const format = (value: string) =>
      DateTime.fromISO(value, { zone: 'utc' })
        .setZone(payload.appointmentTimezone)
        .setLocale('pt-BR')
        .toFormat("cccc, dd/LL/yyyy 'às' HH:mm");
    const appUrl = this.configService.get<string>('FRONTEND_URL');
    const template = renderAppointmentEmailTemplate(payload.template, {
      businessName: payload.businessName,
      serviceName: payload.serviceName,
      appointmentLocalStart: format(payload.appointmentStartAt),
      appointmentLocalEnd: format(payload.appointmentEndAt),
      clientName: payload.clientName,
      link: appUrl
        ? `${appUrl.replace(/\/$/, '')}/appointments/${payload.appointmentId}`
        : undefined,
    });
    const log = {
      businessId: payload.businessId,
      userId: payload.userId,
      appointmentId: payload.appointmentId,
      template: payload.template,
      toEmail: payload.toEmail,
      subject: template.subject,
    };

    const nodeEnv = this.configService.get<string>('NODE_ENV');
    if (nodeEnv === 'test' || nodeEnv === 'development') {
      this.logger.log(`E-mail simulado: ${payload.template}`);
      return this.prisma.emailLog.create({
        data: {
          ...log,
          resendEmailId: `mock_${payload.appointmentId}_${payload.template}_${Date.now()}`,
          status: 'SENT',
        },
      });
    }

    if (!this.resend) {
      throw new ServiceUnavailableException({
        code: 'RESEND_NOT_CONFIGURED',
        message: 'Transactional email is not configured.',
      });
    }

    // O Resend devolve a recusa em `error`, sem lançar exceção.
    const response = await this.resend.emails
      .send({
        from: this.configService.getOrThrow<string>('RESEND_FROM_EMAIL'),
        to: payload.toEmail,
        subject: template.subject,
        html: template.html,
        text: template.text,
      })
      .catch((error: Error) => ({ data: null, error }));

    if (response.error) {
      this.logger.error(`Failed to send email: ${response.error.message}`);
      await this.prisma.emailLog.create({
        data: { ...log, status: 'FAILED', errorMessage: response.error.message },
      });
      // Lançar faz a fila tentar de novo.
      throw new Error(response.error.message);
    }

    return this.prisma.emailLog.create({
      data: { ...log, resendEmailId: response.data?.id ?? null, status: 'SENT' },
    });
  }

  async sendReminder(
    appointmentId: string,
    template: AppointmentEmailTemplate,
    expectedStartAt: string,
  ) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        id: true,
        businessId: true,
        clientId: true,
        status: true,
        startAt: true,
        endAt: true,
        business: {
          select: {
            name: true,
            timezone: true,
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
            notificationPreference: { select: { emailEnabled: true } },
          },
        },
      },
    });

    // Cancelado, remarcado, já passado ou com avisos desligados: não envia.
    if (
      !appointment ||
      (appointment.status !== AppointmentStatus.PENDING &&
        appointment.status !== AppointmentStatus.CONFIRMED) ||
      appointment.startAt.toISOString() !== expectedStartAt ||
      appointment.startAt.getTime() <= Date.now() ||
      appointment.client.notificationPreference?.emailEnabled === false
    ) {
      return;
    }

    await this.queueAppointmentEmail({
      appointmentId: appointment.id,
      businessId: appointment.businessId,
      userId: appointment.clientId,
      toEmail: appointment.client.email,
      template,
      businessName: appointment.business.name,
      serviceName: appointment.service.name,
      appointmentStartAt: appointment.startAt.toISOString(),
      appointmentEndAt: appointment.endAt.toISOString(),
      appointmentTimezone: appointment.business.timezone,
      clientName: appointment.client.name,
    });
  }

  async processResendWebhook(payload: ResendWebhookPayload) {
    const resendEmailId = payload.data?.email_id;
    if (!resendEmailId) {
      return;
    }

    await this.prisma.emailLog.updateMany({
      where: { resendEmailId },
      data: {
        status: payload.type.toUpperCase(),
      },
    });
  }
}
