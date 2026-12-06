import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AppointmentEventType,
  AppointmentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { AvailabilityService } from '../availability/availability.service';
import { BusinessesService } from '../businesses/businesses.service';
import { BlocksService } from '../safety/blocks.service';
import { PlansService } from '../plans/plans.service';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { RecordPaymentDto } from '../common/dto/payment.dto';
import {
  hidePayment,
  NO_PAYMENT,
  paymentData,
} from '../common/utils/payment.util';
import { sha256 } from '../common/utils/hash.util';
import { serializeDeterministic } from '../common/utils/serialization.util';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppointmentRangeQueryDto,
  CancelAppointmentDto,
  CreateAppointmentDto,
  RescheduleAppointmentDto,
} from './dto/appointment.dto';

const APPOINTMENT_INCLUDE = {
  business: {
    select: {
      id: true,
      name: true,
      slug: true,
      category: true,
      city: true,
      state: true,
      timezone: true,
    },
  },
  service: true,
  client: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
    },
  },
  staffUser: {
    select: {
      id: true,
      name: true,
    },
  },
  review: {
    select: { id: true, rating: true, comment: true },
  },
  events: {
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
};

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availabilityService: AvailabilityService,
    private readonly businessesService: BusinessesService,
    private readonly eventEmitter: EventEmitter2,
    private readonly plans: PlansService,
    private readonly blocks: BlocksService,
  ) {}

  async create(
    user: AuthenticatedUser,
    dto: CreateAppointmentDto,
    idempotencyKey?: string,
  ) {
    const scope = 'appointments:create';
    const requestHash = sha256(
      serializeDeterministic({
        userId: user.sub,
        dto,
      }),
    );

    if (idempotencyKey) {
      const existingKey = await this.prisma.idempotencyKey.findUnique({
        where: {
          scope_key: {
            scope,
            key: idempotencyKey,
          },
        },
      });

      if (existingKey) {
        if (existingKey.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message:
              'Idempotency key was already used with a different payload.',
          });
        }

        if (existingKey.responseBody) {
          return existingKey.responseBody;
        }
      }
    }

    const appointment = await this.prisma.$transaction(async (tx) => {
      if (idempotencyKey) {
        await tx.idempotencyKey.upsert({
          where: {
            scope_key: {
              scope,
              key: idempotencyKey,
            },
          },
          create: {
            key: idempotencyKey,
            scope,
            requestHash,
          },
          update: {},
        });
      }

      const lockDate = DateTime.fromISO(dto.startAt, {
        zone: 'utc',
      }).toISODate();
      // executeRaw: a função devolve void, que o queryRaw não consegue ler.
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`${dto.businessId}:${lockDate}`}))`,
      );

      const { service, endAt } =
        await this.availabilityService.assertSlotAvailable(
          tx,
          dto.businessId,
          dto.serviceId,
          new Date(dto.startAt),
        );

      await this.plans.assertCanBook(tx, dto.businessId);

      const clientId = await this.resolveClientId(tx, user, dto.clientId);
      await this.blocks.assertNoBlockWithBusiness(clientId, dto.businessId, tx);

      const appointmentRecord = await tx.appointment.create({
        data: {
          businessId: dto.businessId,
          serviceId: dto.serviceId,
          clientId,
          staffUserId: dto.staffUserId,
          startAt: new Date(dto.startAt),
          endAt,
          notes: dto.notes,
          // Mudar o preço na tabela não altera o que já foi marcado.
          priceCents: service.priceCents,
          source: dto.source ?? 'api',
          status: AppointmentStatus.PENDING,
        },
        include: APPOINTMENT_INCLUDE,
      });

      await tx.appointmentEvent.create({
        data: {
          appointmentId: appointmentRecord.id,
          type: AppointmentEventType.CREATED,
          actorUserId: user.sub,
          payload: {
            serviceId: service.id,
            startAt: appointmentRecord.startAt.toISOString(),
            endAt: appointmentRecord.endAt.toISOString(),
          },
        },
      });

      const fullAppointment = await tx.appointment.findUniqueOrThrow({
        where: { id: appointmentRecord.id },
        include: APPOINTMENT_INCLUDE,
      });

      if (idempotencyKey) {
        await tx.idempotencyKey.update({
          where: {
            scope_key: {
              scope,
              key: idempotencyKey,
            },
          },
          data: {
            responseCode: 201,
            responseBody: JSON.parse(
              JSON.stringify(fullAppointment),
            ) as Prisma.InputJsonValue,
          },
        });
      }

      return fullAppointment;
    });

    await this.eventEmitter.emitAsync('appointment.created', {
      appointmentId: appointment.id,
    });

    return appointment;
  }

  async getMyAppointments(user: AuthenticatedUser) {
    const appointments = await this.prisma.appointment.findMany({
      where: {
        clientId: user.sub,
      },
      include: APPOINTMENT_INCLUDE,
      orderBy: { startAt: 'asc' },
    });
    return appointments.map(hidePayment);
  }

  async getById(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: APPOINTMENT_INCLUDE,
    });

    if (!appointment) {
      throw new NotFoundException({
        code: 'APPOINTMENT_NOT_FOUND',
        message: 'Appointment not found.',
      });
    }

    await this.assertCanAccessAppointment(user, appointment);
    return appointment.clientId === user.sub
      ? hidePayment(appointment)
      : appointment;
  }

  async cancel(
    user: AuthenticatedUser,
    appointmentId: string,
    dto: CancelAppointmentDto,
  ) {
    const appointment = await this.getById(user, appointmentId);

    if (appointment.clientId !== user.sub) {
      await this.businessesService.assertCanManageBusiness(
        user,
        appointment.businessId,
      );
    }

    const updated = await this.updateStatus(
      appointmentId,
      AppointmentStatus.CANCELLED,
      AppointmentEventType.CANCELLED,
      user.sub,
      {
        cancellationReason: dto.reason,
        cancelledAt: new Date(),
      },
      {
        reason: dto.reason ?? null,
      },
    );

    await this.eventEmitter.emitAsync('appointment.cancelled', {
      appointmentId: updated.id,
    });
    return updated;
  }

  async reschedule(
    user: AuthenticatedUser,
    appointmentId: string,
    dto: RescheduleAppointmentDto,
  ) {
    const appointment = await this.getById(user, appointmentId);
    const byClient = appointment.clientId === user.sub;

    if (!byClient) {
      await this.businessesService.assertCanManageBusiness(
        user,
        appointment.businessId,
      );
    }

    const startAt = new Date(dto.startAt);
    if (startAt.getTime() <= Date.now()) {
      throw new BadRequestException({
        code: 'APPOINTMENT_IN_THE_PAST',
        message: 'Choose a time in the future.',
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const lockDate = DateTime.fromJSDate(startAt, {
        zone: 'utc',
      }).toISODate();
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`${appointment.businessId}:${lockDate}`}))`,
      );

      const current = await tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
      });
      if (
        current.status !== AppointmentStatus.PENDING &&
        current.status !== AppointmentStatus.CONFIRMED
      ) {
        throw new BadRequestException({
          code: 'APPOINTMENT_FINALIZED',
          message: 'Only open appointments can be rescheduled.',
        });
      }

      const { endAt } = await this.availabilityService.assertSlotAvailable(
        tx,
        current.businessId,
        current.serviceId,
        startAt,
        appointmentId,
      );
      // Quando é o cliente que muda, o profissional precisa confirmar de novo.
      const status = byClient ? AppointmentStatus.PENDING : current.status;

      await tx.appointment.update({
        where: { id: appointmentId },
        data: {
          startAt,
          endAt,
          status,
          // Outro horário, outro atendimento: as etapas recomeçam.
          onTheWayAt: null,
          arrivedAt: null,
          ...(byClient ? { confirmedAt: null } : {}),
        },
      });
      await tx.appointmentEvent.create({
        data: {
          appointmentId,
          type: AppointmentEventType.RESCHEDULED,
          actorUserId: user.sub,
          payload: {
            from: current.startAt.toISOString(),
            to: startAt.toISOString(),
          },
        },
      });

      return tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        include: APPOINTMENT_INCLUDE,
      });
    });

    await this.eventEmitter.emitAsync('appointment.rescheduled', {
      appointmentId,
    });
    return updated;
  }

  async confirm(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.getById(user, appointmentId);
    await this.businessesService.assertCanManageBusiness(
      user,
      appointment.businessId,
    );

    const updated = await this.updateStatus(
      appointmentId,
      AppointmentStatus.CONFIRMED,
      AppointmentEventType.CONFIRMED,
      user.sub,
      {
        confirmedAt: new Date(),
      },
      {},
      [AppointmentStatus.PENDING],
    );
    await this.eventEmitter.emitAsync('appointment.confirmed', {
      appointmentId: updated.id,
    });
    return updated;
  }

  async markOnTheWay(user: AuthenticatedUser, appointmentId: string) {
    return this.markStage(user, appointmentId, {
      unless: { onTheWayAt: null, arrivedAt: null },
      patch: { onTheWayAt: new Date() },
      eventType: AppointmentEventType.ON_THE_WAY,
      domainEvent: 'appointment.on-the-way',
    });
  }

  async markArrived(user: AuthenticatedUser, appointmentId: string) {
    return this.markStage(user, appointmentId, {
      unless: { arrivedAt: null },
      patch: { arrivedAt: new Date() },
      eventType: AppointmentEventType.ARRIVED,
      domainEvent: 'appointment.arrived',
    });
  }

  async complete(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.getManaged(user, appointmentId);
    this.assertServiceDay(appointment);

    const updated = await this.updateStatus(
      appointmentId,
      AppointmentStatus.COMPLETED,
      AppointmentEventType.COMPLETED,
      user.sub,
      {
        completedAt: new Date(),
      },
      {},
      [AppointmentStatus.CONFIRMED],
    );
    // O aviso de conclusão já leva o pedido de avaliação.
    await this.eventEmitter.emitAsync('appointment.completed', {
      appointmentId,
    });
    return updated;
  }

  async recordPayment(
    user: AuthenticatedUser,
    appointmentId: string,
    dto: RecordPaymentDto,
  ) {
    return this.writePayment(user, appointmentId, paymentData(dto));
  }

  async clearPayment(user: AuthenticatedUser, appointmentId: string) {
    return this.writePayment(user, appointmentId, NO_PAYMENT);
  }

  private async writePayment(
    user: AuthenticatedUser,
    appointmentId: string,
    data: Prisma.AppointmentUpdateInput,
  ) {
    const appointment = await this.getManaged(user, appointmentId);
    if (appointment.status !== AppointmentStatus.COMPLETED) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_ALLOWED',
        message: 'Only completed appointments can have a payment.',
      });
    }

    return this.prisma.appointment.update({
      where: { id: appointmentId },
      data,
      include: APPOINTMENT_INCLUDE,
    });
  }

  /** Um lembrete só: insistir irrita o cliente. */
  async requestReview(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.getManaged(user, appointmentId);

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

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.appointment.updateMany({
        where: { id: appointmentId, reviewRequestedAt: null },
        data: { reviewRequestedAt: new Date() },
      });
      if (!count) {
        throw new ConflictException({
          code: 'REVIEW_ALREADY_REQUESTED',
          message: 'The client was already reminded.',
        });
      }
      await tx.appointmentEvent.create({
        data: {
          appointmentId,
          type: AppointmentEventType.REVIEW_REQUESTED,
          actorUserId: user.sub,
          payload: {},
        },
      });
    });

    await this.eventEmitter.emitAsync('appointment.review-requested', {
      appointmentId,
    });
    return this.getById(user, appointmentId);
  }

  async noShow(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.getManaged(user, appointmentId);
    if (appointment.startAt.getTime() > Date.now()) {
      throw new BadRequestException({
        code: 'APPOINTMENT_NOT_STARTED',
        message: 'The appointment time has not arrived yet.',
      });
    }

    return this.updateStatus(
      appointmentId,
      AppointmentStatus.NO_SHOW,
      AppointmentEventType.NO_SHOW,
      user.sub,
      {
        noShowAt: new Date(),
      },
      {},
      [AppointmentStatus.CONFIRMED],
    );
  }

  private async getManaged(user: AuthenticatedUser, appointmentId: string) {
    const appointment = await this.getById(user, appointmentId);
    await this.businessesService.assertCanManageBusiness(
      user,
      appointment.businessId,
    );
    return appointment;
  }

  /** As etapas do atendimento só valem a partir do dia marcado. */
  private assertServiceDay(appointment: {
    startAt: Date;
    business: { timezone: string };
  }) {
    const zone = appointment.business.timezone;
    const day = DateTime.fromJSDate(appointment.startAt).setZone(zone);
    if (day.startOf('day') > DateTime.now().setZone(zone)) {
      throw new BadRequestException({
        code: 'SERVICE_DAY_NOT_REACHED',
        message: 'This is only available on the day of the appointment.',
      });
    }
  }

  private async markStage(
    user: AuthenticatedUser,
    appointmentId: string,
    stage: {
      unless: Prisma.AppointmentWhereInput;
      patch: Prisma.AppointmentUpdateManyMutationInput;
      eventType: AppointmentEventType;
      domainEvent: string;
    },
  ) {
    const appointment = await this.getManaged(user, appointmentId);
    if (appointment.status !== AppointmentStatus.CONFIRMED) {
      throw new BadRequestException({
        code: 'APPOINTMENT_NOT_CONFIRMED',
        message: 'Confirm the appointment first.',
      });
    }
    this.assertServiceDay(appointment);

    // Tocar duas vezes não repete o aviso ao cliente.
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.appointment.updateMany({
        where: {
          id: appointmentId,
          status: AppointmentStatus.CONFIRMED,
          ...stage.unless,
        },
        data: stage.patch,
      });
      if (count) {
        await tx.appointmentEvent.create({
          data: {
            appointmentId,
            type: stage.eventType,
            actorUserId: user.sub,
            payload: {},
          },
        });
      }
      return count > 0;
    });

    if (changed) {
      await this.eventEmitter.emitAsync(stage.domainEvent, { appointmentId });
    }
    return this.getById(user, appointmentId);
  }

  async listBusinessAppointments(
    user: AuthenticatedUser,
    businessId: string,
    query?: AppointmentRangeQueryDto,
  ) {
    await this.businessesService.assertCanManageBusiness(user, businessId);
    return this.prisma.appointment.findMany({
      where: {
        businessId,
        ...(query
          ? {
              startAt: {
                gte: new Date(`${query.startDate}T00:00:00.000Z`),
                lte: new Date(`${query.endDate}T23:59:59.999Z`),
              },
            }
          : {}),
      },
      include: APPOINTMENT_INCLUDE,
      orderBy: { startAt: 'asc' },
    });
  }

  calendar(
    user: AuthenticatedUser,
    businessId: string,
    query: AppointmentRangeQueryDto,
  ) {
    return this.listBusinessAppointments(user, businessId, query);
  }

  private async updateStatus(
    appointmentId: string,
    status: AppointmentStatus,
    eventType: AppointmentEventType,
    actorUserId: string,
    appointmentPatch: Prisma.AppointmentUpdateInput,
    payload: Record<string, unknown> = {},
    from: AppointmentStatus[] = [
      AppointmentStatus.PENDING,
      AppointmentStatus.CONFIRMED,
    ],
  ) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
      });

      if (!from.includes(current.status)) {
        throw new BadRequestException({
          code: 'APPOINTMENT_FINALIZED',
          message: 'This appointment can no longer change to that status.',
        });
      }

      await tx.appointment.update({
        where: { id: appointmentId },
        data: {
          status,
          ...appointmentPatch,
        },
        include: APPOINTMENT_INCLUDE,
      });

      await tx.appointmentEvent.create({
        data: {
          appointmentId,
          type: eventType,
          actorUserId,
          payload: payload as Prisma.InputJsonValue,
        },
      });

      return tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        include: APPOINTMENT_INCLUDE,
      });
    });
  }

  private async resolveClientId(
    tx: Prisma.TransactionClient,
    user: AuthenticatedUser,
    providedClientId?: string,
  ) {
    if (!providedClientId) {
      return user.sub;
    }

    if (
      user.role !== UserRole.ADMIN &&
      user.role !== UserRole.OWNER &&
      user.role !== UserRole.STAFF
    ) {
      throw new ForbiddenException({
        code: 'CLIENT_ASSIGN_FORBIDDEN',
        message: 'Only staff can create appointments for another client.',
      });
    }

    const client = await tx.user.findUnique({
      where: { id: providedClientId },
    });

    if (!client) {
      throw new NotFoundException({
        code: 'CLIENT_NOT_FOUND',
        message: 'Client not found.',
      });
    }

    return client.id;
  }

  private async assertCanAccessAppointment(
    user: AuthenticatedUser,
    appointment: {
      clientId: string;
      businessId: string;
    },
  ) {
    if (user.role === UserRole.ADMIN || appointment.clientId === user.sub) {
      return;
    }

    try {
      await this.businessesService.assertCanManageBusiness(
        user,
        appointment.businessId,
      );
    } catch {
      throw new ForbiddenException({
        code: 'APPOINTMENT_ACCESS_FORBIDDEN',
        message: 'You do not have access to this appointment.',
      });
    }
  }
}
