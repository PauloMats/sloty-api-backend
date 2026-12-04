import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AppointmentStatus,
  Prisma,
  ServiceProposalStatus,
  ServiceRequestStatus,
} from '@prisma/client';
import { PRO_SELECT } from '../plans/plans.rules';
import { PrismaService } from '../prisma/prisma.service';
import {
  extendedProUntil,
  firstName,
  newReferralCode,
  normalizeReferralCode,
  REFERRAL_RULES,
} from './referrals.rules';

type Client = Prisma.TransactionClient;

@Injectable()
export class ReferralsService {
  constructor(private readonly prisma: PrismaService) {}

  async getOverview(userId: string) {
    // Recupera prêmio que tenha falhado na hora da conclusão.
    await this.settle({ OR: [{ referrerId: userId }, { referredId: userId }] });

    const [code, made, received, ownsBusiness] = await Promise.all([
      this.ensureCode(userId),
      this.prisma.referral.findMany({
        where: { referrerId: userId },
        include: { referred: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.referral.findUnique({
        where: { referredId: userId },
        include: { referrer: { select: { name: true } } },
      }),
      this.prisma.business.count({ where: { ownerId: userId } }),
    ]);

    const referred = await Promise.all(
      made.map(async (item) => ({
        id: item.id,
        name: firstName(item.referred.name),
        done: await this.progress(item),
        rewarded: Boolean(item.rewardedAt),
        monthsForYou: item.referrerMonths,
      })),
    );

    return {
      code,
      rules: REFERRAL_RULES,
      monthsEarned: made.reduce((sum, item) => sum + item.referrerMonths, 0),
      referred,
      redeemed: received
        ? {
            name: firstName(received.referrer.name),
            done: await this.progress(received),
            rewarded: Boolean(received.rewardedAt),
          }
        : null,
      canRedeem:
        !received &&
        ownsBusiness > 0 &&
        (await this.completedClients(this.prisma, userId, [])) === 0,
    };
  }

  /** Só vale para quem presta serviço e ainda não concluiu nenhum pelo app. */
  async redeem(userId: string, rawCode: string) {
    const referrer = await this.prisma.user.findFirst({
      where: {
        referralCode: normalizeReferralCode(rawCode),
        isActive: true,
      },
      select: { id: true, referredBy: { select: { referrerId: true } } },
    });
    if (!referrer) {
      throw new NotFoundException({
        code: 'REFERRAL_CODE_NOT_FOUND',
        message: 'Referral code not found.',
      });
    }
    if (referrer.id === userId) {
      throw this.refuse('REFERRAL_OWN_CODE', 'This is your own code.');
    }
    if (referrer.referredBy?.referrerId === userId) {
      throw this.refuse(
        'REFERRAL_CIRCULAR',
        'You referred the owner of this code.',
      );
    }
    if (!(await this.prisma.business.count({ where: { ownerId: userId } }))) {
      throw this.refuse(
        'REFERRAL_NEEDS_BUSINESS',
        'Only professionals can use a referral code.',
      );
    }
    if ((await this.completedClients(this.prisma, userId, [])) > 0) {
      throw this.refuse(
        'REFERRAL_TOO_LATE',
        'The code must be used before the first completed service.',
      );
    }

    try {
      await this.prisma.referral.create({
        data: { referrerId: referrer.id, referredId: userId },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw this.refuse(
          'REFERRAL_ALREADY_USED',
          'You already used a referral code.',
        );
      }
      throw error;
    }

    return this.getOverview(userId);
  }

  /** Chamado quando um serviço do negócio é concluído. */
  async settleForBusiness(businessId: string) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    if (business) {
      await this.settle({ referredId: business.ownerId });
    }
  }

  private async settle(where: Prisma.ReferralWhereInput) {
    const pending = await this.prisma.referral.findMany({
      where: { AND: [where, { rewardedAt: null }] },
    });
    for (const referral of pending) {
      if ((await this.progress(referral)) >= REFERRAL_RULES.services) {
        await this.reward(referral.id);
      }
    }
  }

  private reward(referralId: string) {
    return this.prisma.$transaction(async (tx) => {
      const referral = await tx.referral.findUniqueOrThrow({
        where: { id: referralId },
      });
      // Uma premiação por vez para quem indicou, para o teto valer.
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`referral:${referral.referrerId}`}))`,
      );
      const { count } = await tx.referral.updateMany({
        where: { id: referralId, rewardedAt: null },
        data: { rewardedAt: new Date() },
      });
      if (!count) {
        return;
      }

      await this.grantMonths(
        tx,
        referral.referredId,
        REFERRAL_RULES.rewardMonths,
      );

      const earned = await tx.referral.aggregate({
        where: { referrerId: referral.referrerId },
        _sum: { referrerMonths: true },
      });
      const months = Math.min(
        REFERRAL_RULES.rewardMonths,
        REFERRAL_RULES.maxMonths - (earned._sum.referrerMonths ?? 0),
      );
      if (
        months > 0 &&
        (await this.grantMonths(tx, referral.referrerId, months))
      ) {
        await tx.referral.update({
          where: { id: referralId },
          data: { referrerMonths: months },
        });
      }
    });
  }

  /** Devolve falso para quem não tem negócio ativo: não há plano para estender. */
  private async grantMonths(tx: Client, userId: string, months: number) {
    const business = await tx.business.findFirst({
      where: { ownerId: userId, owner: { isActive: true } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!business) {
      return false;
    }
    // A mesma trava das reservas: dois prêmios seguidos somam, não se sobrescrevem.
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`plan:${business.id}`}))`,
    );
    const current = await tx.business.findUniqueOrThrow({
      where: { id: business.id },
      select: PRO_SELECT,
    });
    await tx.business.update({
      where: { id: business.id },
      data: { proUntil: extendedProUntil(current, months) },
    });
    return true;
  }

  private async progress(referral: { referrerId: string; referredId: string }) {
    const clients = await this.completedClients(
      this.prisma,
      referral.referredId,
      [referral.referrerId],
    );
    return Math.min(clients, REFERRAL_RULES.services);
  }

  /** Clientes diferentes atendidos até o fim, em reservas e em orçamentos. */
  private async completedClients(
    db: Client,
    providerId: string,
    ignored: string[],
  ) {
    const clientId = { notIn: [providerId, ...ignored] };
    const [appointments, requests] = await Promise.all([
      db.appointment.findMany({
        where: {
          status: AppointmentStatus.COMPLETED,
          business: { ownerId: providerId },
          clientId,
        },
        distinct: ['clientId'],
        select: { clientId: true },
      }),
      db.serviceRequest.findMany({
        where: {
          status: ServiceRequestStatus.COMPLETED,
          proposals: {
            some: {
              status: ServiceProposalStatus.ACCEPTED,
              business: { ownerId: providerId },
            },
          },
          clientId,
        },
        distinct: ['clientId'],
        select: { clientId: true },
      }),
    ]);
    return new Set([...appointments, ...requests].map((item) => item.clientId))
      .size;
  }

  private async ensureCode(userId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { referralCode: true },
      });
      if (user.referralCode) {
        return user.referralCode;
      }
      try {
        await this.prisma.user.updateMany({
          where: { id: userId, referralCode: null },
          data: { referralCode: newReferralCode() },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }
    }
    throw new Error('Could not create a referral code.');
  }

  private refuse(code: string, message: string) {
    return new BadRequestException({ code, message });
  }
}

function isUniqueViolation(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
