import { DateTime } from 'luxon';

/** Preços do plano Pro, em centavos. */
export const PRO_PRICES = { monthlyCents: 3990, yearlyCents: 39900 };

/** `null` quer dizer sem limite. */
export type PlanLimits = {
  appointments: number | null;
  proposals: number | null;
  photos: number;
};

export const FREE_LIMITS: PlanLimits = {
  appointments: 15,
  proposals: 5,
  photos: 6,
};

export const PRO_LIMITS: PlanLimits = {
  appointments: null,
  proposals: null,
  photos: 30,
};

/** Um mês só para a plataforma inteira: a contagem zera junto para todos. */
const PLAN_ZONE = 'America/Sao_Paulo';

export function planMonth(now = new Date()) {
  const start = DateTime.fromJSDate(now, { zone: PLAN_ZONE }).startOf('month');
  return {
    start: start.toJSDate(),
    resetsAt: start.plus({ months: 1 }).toJSDate(),
  };
}

export type ProSource = {
  proUntil: Date | null;
  billingSubscription: {
    status: string;
    currentPeriodEnd: Date | null;
  } | null;
};

/** Pro por assinatura em dia ou por cortesia (`proUntil`). */
export function isPro(source: ProSource, now = new Date()) {
  if (source.proUntil && source.proUntil > now) {
    return true;
  }
  const subscription = source.billingSubscription;
  return Boolean(
    subscription &&
    ['active', 'trialing'].includes(subscription.status) &&
    (!subscription.currentPeriodEnd || subscription.currentPeriodEnd > now),
  );
}

export const PRO_SELECT = {
  proUntil: true,
  billingSubscription: { select: { status: true, currentPeriodEnd: true } },
} as const;
