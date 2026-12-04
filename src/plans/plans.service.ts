import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppointmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FREE_LIMITS,
  isPro,
  planMonth,
  PlanLimits,
  PRO_LIMITS,
  PRO_PRICES,
  PRO_SELECT,
} from './plans.rules';

type Client = Prisma.TransactionClient;

@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Sem a variável, os limites valem fora de produção; no ar, precisam ser ligados. */
  limitsEnabled() {
    const flag = this.config.get<string>('PLAN_LIMITS_ENABLED');
    if (flag) {
      return flag === 'true';
    }
    return this.config.get<string>('NODE_ENV') !== 'production';
  }

  async getOverview(businessId: string) {
    const business = await this.prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { ...PRO_SELECT, proInterestAt: true, proInterestCycle: true },
    });
    const pro = isPro(business);
    const month = planMonth();
    const [appointments, proposals, photos] = await Promise.all([
      this.countAppointments(this.prisma, businessId, month.start),
      this.countProposals(this.prisma, businessId, month.start),
      this.prisma.portfolioPhoto.count({ where: { businessId } }),
    ]);

    return {
      plan: pro ? 'pro' : 'free',
      proUntil:
        business.proUntil ??
        business.billingSubscription?.currentPeriodEnd ??
        null,
      limitsEnabled: this.limitsEnabled(),
      limits: this.limitsFor(pro),
      freeLimits: FREE_LIMITS,
      proLimits: PRO_LIMITS,
      usage: { appointments, proposals, photos },
      resetsAt: month.resetsAt,
      prices: PRO_PRICES,
      interest: business.proInterestAt
        ? { cycle: business.proInterestCycle, at: business.proInterestAt }
        : null,
    };
  }

  /** Enquanto não há cobrança, guarda quem quer assinar e em qual ciclo. */
  async registerInterest(businessId: string, cycle: string) {
    await this.prisma.business.update({
      where: { id: businessId },
      data: { proInterestAt: new Date(), proInterestCycle: cycle },
    });
    return this.getOverview(businessId);
  }

  async photoLimit(businessId: string) {
    const business = await this.prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: PRO_SELECT,
    });
    return this.limitsFor(isPro(business)).photos;
  }

  /** Dentro da transação da reserva, para duas ao mesmo tempo não furarem o limite. */
  async assertCanBook(tx: Client, businessId: string) {
    const limit = await this.lockedLimits(tx, businessId);
    if (limit.appointments === null) {
      return;
    }
    const used = await this.countAppointments(
      tx,
      businessId,
      planMonth().start,
    );
    if (used >= limit.appointments) {
      throw new ForbiddenException({
        code: 'PLAN_BOOKING_LIMIT',
        message: 'This professional is not taking new bookings this month.',
      });
    }
  }

  async assertCanPropose(tx: Client, businessId: string) {
    const limit = await this.lockedLimits(tx, businessId);
    if (limit.proposals === null) {
      return;
    }
    const used = await this.countProposals(tx, businessId, planMonth().start);
    if (used >= limit.proposals) {
      throw new ForbiddenException({
        code: 'PLAN_PROPOSAL_LIMIT',
        message: 'The monthly proposal limit of the free plan was reached.',
      });
    }
  }

  /** Marca quem está em destaque e quem ainda aceita reservas neste mês. */
  async publicFlags(
    businesses: Array<{ id: string } & Parameters<typeof isPro>[0]>,
  ) {
    const limit = this.limitsEnabled() ? FREE_LIMITS.appointments : null;
    const free = businesses
      .filter((item) => !isPro(item))
      .map((item) => item.id);
    const counts =
      limit !== null && free.length > 0
        ? await this.prisma.appointment.groupBy({
            by: ['businessId'],
            where: {
              businessId: { in: free },
              createdAt: { gte: planMonth().start },
              status: { not: AppointmentStatus.CANCELLED },
            },
            _count: { _all: true },
          })
        : [];
    const full = new Set(
      counts
        .filter((group) => group._count._all >= (limit as number))
        .map((group) => group.businessId),
    );

    return new Map(
      businesses.map((item) => [
        item.id,
        { featured: isPro(item), acceptingBookings: !full.has(item.id) },
      ]),
    );
  }

  private limitsFor(pro: boolean): PlanLimits {
    return pro || !this.limitsEnabled() ? PRO_LIMITS : FREE_LIMITS;
  }

  private async lockedLimits(tx: Client, businessId: string) {
    if (!this.limitsEnabled()) {
      return PRO_LIMITS;
    }
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`plan:${businessId}`}))`,
    );
    const business = await tx.business.findUnique({
      where: { id: businessId },
      select: PRO_SELECT,
    });
    // Negócio inexistente: quem chama responde com o próprio erro.
    return business ? this.limitsFor(isPro(business)) : PRO_LIMITS;
  }

  private countAppointments(db: Client, businessId: string, since: Date) {
    return db.appointment.count({
      where: {
        businessId,
        createdAt: { gte: since },
        status: { not: AppointmentStatus.CANCELLED },
      },
    });
  }

  /** Corrigir uma proposta já enviada não conta de novo. */
  private countProposals(db: Client, businessId: string, since: Date) {
    return db.serviceRequestProposal.count({
      where: { businessId, createdAt: { gte: since } },
    });
  }
}
