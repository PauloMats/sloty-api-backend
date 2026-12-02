/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-return */
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import { GoogleAuthService } from './google-auth.service';

const env: Record<string, string> = {
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  APP_URL: 'http://api.test',
  FRONTEND_URL: 'http://app.test',
  CORS_ORIGINS: 'http://other.test',
  JWT_ACCESS_SECRET: 'access-secret-for-tests',
};

function idToken(claims: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `x.${body}.y`;
}

describe('GoogleAuthService', () => {
  let store: Map<string, string>;
  let users: Array<Record<string, any>>;
  let service: GoogleAuthService;
  const validClaims = () => ({
    sub: 'g-1',
    email: 'Ana@Example.com',
    email_verified: true,
    name: 'Ana Costa',
    aud: 'client-id',
    iss: 'https://accounts.google.com',
    exp: Math.floor(Date.now() / 1000) + 600,
  });

  beforeEach(() => {
    store = new Map();
    users = [];
    const prisma = {
      user: {
        findUnique: jest.fn(
          async ({ where }) =>
            users.find((u) =>
              where.googleId
                ? u.googleId === where.googleId
                : u.email === where.email,
            ) ?? null,
        ),
        update: jest.fn(async ({ where, data }) => {
          const user = users.find((u) => u.id === where.id)!;
          return Object.assign(user, data);
        }),
        create: jest.fn(async ({ data }) => {
          const user = { id: `u${users.length + 1}`, isActive: true, ...data };
          users.push(user);
          return user;
        }),
      },
    };
    const redis = {
      client: {
        set: jest.fn(
          async (key: string, value: string) => void store.set(key, value),
        ),
        getdel: jest.fn(async (key: string) => {
          const value = store.get(key) ?? null;
          store.delete(key);
          return value;
        }),
      },
    };
    const auth = {
      startSession: jest.fn(async (user) => ({
        user: { id: user.id, role: user.role },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      })),
    };
    service = new GoogleAuthService(
      prisma as never,
      new JwtService({}),
      {
        get: (k: string) => env[k],
        getOrThrow: (k: string) => env[k],
      } as unknown as ConfigService,
      redis as never,
      auth as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  function mockGoogle(claims: Record<string, unknown>, ok = true) {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok,
      json: async () => ({ id_token: idToken(claims) }),
    } as Response);
  }

  async function stateFor(role: 'client' | 'business', returnTo?: string) {
    const url = new URL(service.buildAuthorizationUrl(role, returnTo));
    return url.searchParams.get('state')!;
  }

  it('monta a URL do Google com o callback da API e sem expor o segredo', () => {
    const url = new URL(service.buildAuthorizationUrl('client'));
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://api.test/v1/auth/google/callback',
    );
    expect(url.toString()).not.toContain('client-secret');
  });

  it('cria a conta, entrega só um código de uso único e não põe token na URL', async () => {
    mockGoogle(validClaims());
    const back = new URL(
      await service.handleCallback('abc', await stateFor('business')),
    );

    expect(back.origin).toBe('http://app.test');
    expect(back.search).not.toContain('accessToken');
    expect(users[0]).toMatchObject({
      email: 'ana@example.com',
      googleId: 'g-1',
      role: 'OWNER',
    });

    const code = back.searchParams.get('code')!;
    await expect(service.exchangeOneTimeCode(code)).resolves.toMatchObject({
      tokens: { accessToken: 'a' },
    });
    await expect(service.exchangeOneTimeCode(code)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('vincula a conta que já existe com o mesmo e-mail em vez de duplicar', async () => {
    users.push({
      id: 'u0',
      email: 'ana@example.com',
      role: 'CLIENT',
      isActive: true,
    });
    mockGoogle(validClaims());
    await service.handleCallback('abc', await stateFor('client'));

    expect(users).toHaveLength(1);
    expect(users[0].googleId).toBe('g-1');
  });

  it.each([
    ['e-mail não verificado', { email_verified: false }],
    ['público errado', { aud: 'outro' }],
    ['emissor errado', { iss: 'https://evil.test' }],
    ['token vencido', { exp: 1 }],
  ])('recusa %s', async (_name, patch) => {
    mockGoogle({ ...validClaims(), ...patch });
    const back = new URL(
      await service.handleCallback('abc', await stateFor('client')),
    );

    expect(back.searchParams.get('error')).toBe('google_failed');
    expect(users).toHaveLength(0);
  });

  it('recusa state falso e código recusado pelo Google', async () => {
    const forged = new URL(await service.handleCallback('abc', 'falso'));
    expect(forged.searchParams.get('error')).toBe('google_failed');

    mockGoogle(validClaims(), false);
    const rejected = new URL(
      await service.handleCallback('abc', await stateFor('client')),
    );
    expect(rejected.searchParams.get('error')).toBe('google_failed');
  });

  it('só volta para endereços conhecidos', async () => {
    mockGoogle(validClaims());
    const evil = new URL(
      await service.handleCallback(
        'a',
        await stateFor('client', 'https://evil.test/x'),
      ),
    );
    expect(evil.origin).toBe('http://app.test');

    const known = new URL(
      await service.handleCallback(
        'a',
        await stateFor('client', 'http://other.test/ok'),
      ),
    );
    expect(known.origin).toBe('http://other.test');
    const native = new URL(
      await service.handleCallback(
        'a',
        await stateFor('client', 'sloty://google-callback'),
      ),
    );
    expect(native.protocol).toBe('sloty:');
  });
});
