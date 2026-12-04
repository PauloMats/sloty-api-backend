import {
  extendedProUntil,
  firstName,
  newReferralCode,
  normalizeReferralCode,
} from './referrals.rules';

const now = new Date('2026-03-10T12:00:00Z');
const free = { proUntil: null, billingSubscription: null };

describe('referral code', () => {
  it('avoids characters that are easy to confuse', () => {
    for (let index = 0; index < 200; index += 1) {
      expect(newReferralCode()).toMatch(/^[A-HJKMNP-Z2-9]{7}$/);
    }
  });

  it('accepts the code as people type it', () => {
    expect(normalizeReferralCode(' k7m2-qxp ')).toBe('K7M2QXP');
  });

  it('shows only the first name', () => {
    expect(firstName('  Maria da Silva ')).toBe('Maria');
  });
});

describe('extendedProUntil', () => {
  it('starts today for a free business', () => {
    expect(extendedProUntil(free, 1, now)).toEqual(
      new Date('2026-04-10T12:00:00Z'),
    );
  });

  it('adds after a courtesy still in force', () => {
    const until = new Date('2026-05-01T12:00:00Z');
    expect(extendedProUntil({ ...free, proUntil: until }, 1, now)).toEqual(
      new Date('2026-06-01T12:00:00Z'),
    );
  });

  it('adds after the paid period', () => {
    const paid = {
      ...free,
      billingSubscription: {
        status: 'active',
        currentPeriodEnd: new Date('2026-03-20T12:00:00Z'),
      },
    };
    expect(extendedProUntil(paid, 1, now)).toEqual(
      new Date('2026-04-20T12:00:00Z'),
    );
  });

  it('ignores what already expired', () => {
    const expired = { ...free, proUntil: new Date('2026-01-01T12:00:00Z') };
    expect(extendedProUntil(expired, 1, now)).toEqual(
      new Date('2026-04-10T12:00:00Z'),
    );
  });
});
