import { ConfigService } from '@nestjs/config';
import { FREE_LIMITS, isPro, planMonth, PRO_LIMITS } from './plans.rules';
import { PlansService } from './plans.service';

const free = { proUntil: null, billingSubscription: null };
const future = new Date(Date.now() + 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe('isPro', () => {
  it.each([
    ['no subscription', free, false],
    ['courtesy in force', { ...free, proUntil: future }, true],
    ['courtesy expired', { ...free, proUntil: past }, false],
    [
      'active subscription',
      {
        ...free,
        billingSubscription: { status: 'active', currentPeriodEnd: future },
      },
      true,
    ],
    [
      'canceled subscription',
      {
        ...free,
        billingSubscription: { status: 'canceled', currentPeriodEnd: future },
      },
      false,
    ],
    [
      'period over',
      {
        ...free,
        billingSubscription: { status: 'active', currentPeriodEnd: past },
      },
      false,
    ],
  ])('%s', (_name, source, expected) => {
    expect(isPro(source)).toBe(expected);
  });
});

describe('planMonth', () => {
  it('turns the month at midnight in São Paulo, not in UTC', () => {
    const month = planMonth(new Date('2026-12-01T01:00:00Z'));

    expect(month.start.toISOString()).toBe('2026-11-01T03:00:00.000Z');
    expect(month.resetsAt.toISOString()).toBe('2026-12-01T03:00:00.000Z');
  });
});

describe('PlansService limits', () => {
  const service = (env: Record<string, string>) =>
    new PlansService(
      {} as never,
      { get: (key: string) => env[key] } as unknown as ConfigService,
    );
  const transaction = (used: number, business: object = free) =>
    ({
      $executeRaw: jest.fn(),
      business: { findUnique: jest.fn().mockResolvedValue(business) },
      appointment: { count: jest.fn().mockResolvedValue(used) },
      serviceRequestProposal: { count: jest.fn().mockResolvedValue(used) },
    }) as never;

  it('lets the free plan book up to the limit and no further', async () => {
    const plans = service({ NODE_ENV: 'test' });

    await expect(
      plans.assertCanBook(transaction(FREE_LIMITS.appointments! - 1), 'b'),
    ).resolves.toBeUndefined();
    await expect(
      plans.assertCanBook(transaction(FREE_LIMITS.appointments!), 'b'),
    ).rejects.toMatchObject({ response: { code: 'PLAN_BOOKING_LIMIT' } });
  });

  it('limits free proposals', async () => {
    await expect(
      service({ NODE_ENV: 'test' }).assertCanPropose(
        transaction(FREE_LIMITS.proposals!),
        'b',
      ),
    ).rejects.toMatchObject({ response: { code: 'PLAN_PROPOSAL_LIMIT' } });
  });

  it('does not limit Pro', async () => {
    await expect(
      service({ NODE_ENV: 'test' }).assertCanBook(
        transaction(999, { ...free, proUntil: future }),
        'b',
      ),
    ).resolves.toBeUndefined();
  });

  it('keeps limits off in production until they are switched on', async () => {
    const launch = service({ NODE_ENV: 'production' });

    expect(launch.limitsEnabled()).toBe(false);
    await expect(
      launch.assertCanBook(transaction(999), 'b'),
    ).resolves.toBeUndefined();
    expect(
      service({
        NODE_ENV: 'production',
        PLAN_LIMITS_ENABLED: 'true',
      }).limitsEnabled(),
    ).toBe(true);
    expect(PRO_LIMITS.appointments).toBeNull();
  });
});
