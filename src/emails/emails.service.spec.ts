import { ConfigService } from '@nestjs/config';
import { AppointmentStatus } from '@prisma/client';
import { EmailsService } from './emails.service';
import { renderAppointmentEmailTemplate } from './templates/appointment-email.templates';

describe('EmailsService', () => {
  const startAt = new Date(Date.now() + 3 * 86_400_000);

  const createService = (appointment: object = {}) => {
    const prisma = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'appt_1',
          businessId: 'biz_1',
          clientId: 'cli_1',
          status: AppointmentStatus.CONFIRMED,
          startAt,
          endAt: startAt,
          business: { name: 'Studio', timezone: 'America/Fortaleza' },
          service: { name: 'Corte' },
          client: { name: 'Ana', email: 'ana@example.com' },
          ...appointment,
        }),
      },
    };
    const emails = { add: jest.fn() };
    const reminders = { add: jest.fn() };
    const config = { get: jest.fn() } as unknown as ConfigService;
    const service = new EmailsService(
      prisma as never,
      config,
      emails as never,
      reminders as never,
    );
    return { service, emails, reminders };
  };

  it('creates job ids that the queue accepts', async () => {
    const { service, reminders } = createService();
    await service.scheduleAppointmentReminders('appt_1', startAt);

    expect(reminders.add).toHaveBeenCalledTimes(2);
    for (const [, , options] of reminders.add.mock.calls) {
      expect((options as { jobId: string }).jobId).not.toContain(':');
    }
  });

  it('sends the reminder for an active appointment', async () => {
    const { service, emails } = createService();
    await service.sendReminder(
      'appt_1',
      'appointment-reminder-24h',
      startAt.toISOString(),
    );
    expect(emails.add).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cancelled', { status: AppointmentStatus.CANCELLED }],
    ['rescheduled', { startAt: new Date(startAt.getTime() + 3_600_000) }],
    [
      'muted',
      {
        client: {
          name: 'Ana',
          email: 'ana@example.com',
          notificationPreference: { emailEnabled: false },
        },
      },
    ],
  ])('skips the reminder when %s', async (_, patch) => {
    const { service, emails } = createService(patch);
    await service.sendReminder(
      'appt_1',
      'appointment-reminder-24h',
      startAt.toISOString(),
    );
    expect(emails.add).not.toHaveBeenCalled();
  });

  it('escapes user text in the HTML', () => {
    const { html } = renderAppointmentEmailTemplate(
      'appointment-created-business',
      {
        businessName: 'Studio',
        serviceName: 'Corte',
        clientName: '<img src=x>',
        appointmentLocalStart: 'a',
        appointmentLocalEnd: 'b',
      },
    );
    expect(html).not.toContain('<img');
  });
});
