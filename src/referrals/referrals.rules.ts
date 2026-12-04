import { randomInt } from 'node:crypto';
import { DateTime } from 'luxon';
import { ProSource } from '../plans/plans.rules';

/** Regra do programa: ver `docs/planos.md` no app. */
export const REFERRAL_RULES = {
  services: 3,
  rewardMonths: 1,
  maxMonths: 12,
};

/** Sem 0, O, 1, I e L: o código é ditado e digitado à mão. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 7;

export function newReferralCode() {
  return Array.from(
    { length: CODE_LENGTH },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
}

/** Aceita o código com espaços, hífen ou em minúsculas. */
export function normalizeReferralCode(value: string) {
  return value.replace(/[\s-]/g, '').toUpperCase();
}

/** O mês ganho começa quando o Pro atual (cortesia ou assinatura) termina. */
export function extendedProUntil(
  source: ProSource,
  months: number,
  now = new Date(),
) {
  const subscription = source.billingSubscription;
  const paidUntil =
    subscription && ['active', 'trialing'].includes(subscription.status)
      ? subscription.currentPeriodEnd
      : null;
  const from = new Date(
    Math.max(
      now.getTime(),
      source.proUntil?.getTime() ?? 0,
      paidUntil?.getTime() ?? 0,
    ),
  );
  return DateTime.fromJSDate(from, { zone: 'America/Sao_Paulo' })
    .plus({ months })
    .toJSDate();
}

export function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? '';
}
