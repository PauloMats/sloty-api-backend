import {
  AppointmentEventType,
  AppointmentStatus,
  UserRole,
} from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConflictException } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { sha256 } from '../common/utils/hash.util';
import { serializeDeterministic } from '../common/utils/serialization.util';

describe('AppointmentsService', () => {
  const createService = () => {
    const prisma = {
      idempotencyKey: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    const availabilityService = {
      assertSlotAvailable: jest.fn(),
    };
    const businessesService = {
      assertCanManageBusiness: jest.fn(),
    };
    const emitAsync = jest.fn();
    const eventEmitter = {
      emitAsync,
    } as unknown as EventEmitter2;

    const service = new AppointmentsService(
      prisma as never,
      availabilityService as never,
      businessesService as never,
      eventEmitter,
      { assertCanBook: jest.fn() } as never,
      { assertNoBlockWithBusiness: jest.fn() } as never,
    );

    return {
      service,
      prisma,
      availabilityService,
      businessesService,
      emitAsync,
    };
  };

  it('returns cached response when idempotency key already has a stored body', async () => {
    const { service, prisma } = createService();
    const cachedResponse = { id: 'appt_1', status: 'PENDING' };
    const dto = {
      businessId: 'biz_1',
      serviceId: 'svc_1',
      startAt: '2026-04-14T15:00:00.000Z',
    };
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: sha256(
        serializeDeterministic({
          userId: 'user_1',
          dto,
        }),
      ),
      responseBody: cachedResponse,
    });

    const result = await service.create(
      {
        sub: 'user_1',
        email: 'client@example.com',
        role: UserRole.CLIENT,
      },
      dto,
      'idem-1',
    );

    expect(result).toEqual(cachedResponse);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates an appointment inside a transaction and emits an internal event', async () => {
    const { service, prisma, availabilityService, emitAsync } = createService();
    prisma.idempotencyKey.findUnique.mockResolvedValue(null);

    const createdAppointment = {
      id: 'appt_1',
      businessId: 'biz_1',
      serviceId: 'svc_1',
      clientId: 'client_1',
      startAt: new Date('2026-04-14T15:00:00.000Z'),
      endAt: new Date('2026-04-14T15:45:00.000Z'),
      status: AppointmentStatus.PENDING,
      business: {
        id: 'biz_1',
        name: 'Studio SLOTY',
        timezone: 'America/Fortaleza',
      },
      service: {
        id: 'svc_1',
        name: 'Corte',
        durationMinutes: 45,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 0,
      },
      client: { id: 'client_1', name: 'Julia', email: 'client@example.com' },
      staffUser: null,
      events: [],
    };

    const tx = {
      idempotencyKey: {
        upsert: jest.fn(),
        update: jest.fn(),
      },
      $executeRaw: jest.fn(),
      appointment: {
        create: jest.fn().mockResolvedValue(createdAppointment),
        findUniqueOrThrow: jest.fn().mockResolvedValue(createdAppointment),
      },
      appointmentEvent: {
        create: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
    };

    prisma.$transaction.mockImplementation(
      async (callback: (input: typeof tx) => Promise<unknown>) => callback(tx),
    );
    availabilityService.assertSlotAvailable.mockResolvedValue({
      service: { id: 'svc_1' },
      endAt: new Date('2026-04-14T15:45:00.000Z'),
    });

    const result = await service.create(
      {
        sub: 'client_1',
        email: 'client@example.com',
        role: UserRole.CLIENT,
      },
      {
        businessId: 'biz_1',
        serviceId: 'svc_1',
        startAt: '2026-04-14T15:00:00.000Z',
      },
      'idem-2',
    );

    expect(tx.appointment.create).toHaveBeenCalled();
    expect(tx.appointmentEvent.create).toHaveBeenCalledWith({
      data: {
        appointmentId: 'appt_1',
        type: AppointmentEventType.CREATED,
        actorUserId: 'client_1',
        payload: {
          serviceId: 'svc_1',
          startAt: '2026-04-14T15:00:00.000Z',
          endAt: '2026-04-14T15:45:00.000Z',
        },
      },
    });
    expect(emitAsync).toHaveBeenCalledWith('appointment.created', {
      appointmentId: 'appt_1',
    });
    expect(result).toEqual(createdAppointment);
  });

  it('throws conflict when idempotency key is reused with a different payload', async () => {
    const { service, prisma } = createService();
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: 'other-hash',
      responseBody: null,
    });

    await expect(
      service.create(
        {
          sub: 'user_1',
          email: 'client@example.com',
          role: UserRole.CLIENT,
        },
        {
          businessId: 'biz_1',
          serviceId: 'svc_1',
          startAt: '2026-04-14T15:00:00.000Z',
        },
        'idem-3',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe('dia do serviço', () => {
    const owner = {
      sub: 'owner_1',
      email: 'dono@example.com',
      role: UserRole.OWNER,
    };
    const appointment = (patch: Record<string, unknown> = {}) => ({
      id: 'appt_1',
      businessId: 'biz_1',
      clientId: 'client_1',
      status: AppointmentStatus.CONFIRMED,
      startAt: new Date(),
      business: { timezone: 'America/Fortaleza' },
      review: null,
      ...patch,
    });
    const setup = (found: ReturnType<typeof appointment>, count = 1) => {
      const context = createService();
      const tx = {
        appointment: { updateMany: jest.fn().mockResolvedValue({ count }) },
        appointmentEvent: { create: jest.fn() },
      };
      context.prisma.$transaction.mockImplementation((run) => run(tx));
      jest.spyOn(context.service, 'getById').mockResolvedValue(found as never);
      return { ...context, tx };
    };

    it('avisa o cliente quando o profissional sai', async () => {
      const { service, tx, emitAsync } = setup(appointment());

      await service.markOnTheWay(owner, 'appt_1');

      expect(tx.appointmentEvent.create).toHaveBeenCalled();
      expect(emitAsync).toHaveBeenCalledWith('appointment.on-the-way', {
        appointmentId: 'appt_1',
      });
    });

    it('não repete o aviso no segundo toque', async () => {
      const { service, emitAsync } = setup(appointment(), 0);

      await service.markArrived(owner, 'appt_1');

      expect(emitAsync).not.toHaveBeenCalled();
    });

    it('recusa etapa antes do dia marcado', async () => {
      const nextWeek = new Date(Date.now() + 7 * 86400000);
      const { service } = setup(appointment({ startAt: nextWeek }));

      await expect(service.markOnTheWay(owner, 'appt_1')).rejects.toMatchObject(
        {
          response: { code: 'SERVICE_DAY_NOT_REACHED' },
        },
      );
    });

    it('exige confirmação antes de sair', async () => {
      const { service } = setup(
        appointment({ status: AppointmentStatus.PENDING }),
      );

      await expect(service.markOnTheWay(owner, 'appt_1')).rejects.toMatchObject(
        {
          response: { code: 'APPOINTMENT_NOT_CONFIRMED' },
        },
      );
    });

    it('lembra a avaliação uma vez só', async () => {
      const { service } = setup(
        appointment({ status: AppointmentStatus.COMPLETED }),
        0,
      );

      await expect(
        service.requestReview(owner, 'appt_1'),
      ).rejects.toMatchObject({
        response: { code: 'REVIEW_ALREADY_REQUESTED' },
      });
    });
  });

  describe('recebimento', () => {
    const owner = {
      sub: 'owner_1',
      email: 'dono@example.com',
      role: UserRole.OWNER,
    };

    it('só aceita valor de atendimento concluído', async () => {
      const { service } = createService();
      jest
        .spyOn(service, 'getById')
        .mockResolvedValue({ status: AppointmentStatus.CONFIRMED } as never);

      await expect(
        service.recordPayment(owner, 'appt_1', {
          amountCents: 3500,
          method: 'PIX',
        }),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_NOT_ALLOWED' } });
    });

    it('não entrega o recebimento ao cliente', async () => {
      const { service, prisma } = createService();
      Object.assign(prisma, {
        appointment: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { id: 'appt_1', receivedCents: 3500, paymentMethod: 'PIX' },
            ]),
        },
      });

      const [mine] = await service.getMyAppointments(owner);

      expect(mine).toMatchObject({
        id: 'appt_1',
        receivedCents: null,
        paymentMethod: null,
      });
    });
  });
});
