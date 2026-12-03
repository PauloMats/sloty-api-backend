/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
import { BadRequestException, Logger } from '@nestjs/common';
import { PasswordResetService } from './password-reset.service';

function setup(user: { id: string; isActive: boolean } | null) {
  const store = new Map<string, string>();
  const client = {
    set: jest.fn((key: string, value: string, ...rest: unknown[]) => {
      if (rest.includes('NX') && store.has(key)) return Promise.resolve(null);
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    del: jest.fn((key: string) => Promise.resolve(store.delete(key) ? 1 : 0)),
    incr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    expire: jest.fn().mockResolvedValue(1),
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn(),
    },
    refreshToken: { updateMany: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const config = {
    get: (key: string) => (key === 'NODE_ENV' ? 'development' : undefined),
  };
  let code = '';
  jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: any) => {
    code = String(message).slice(-6);
  });
  const service = new PasswordResetService(
    prisma as any,
    { client } as any,
    config as any,
  );
  return { service, prisma, store, code: () => code };
}

describe('PasswordResetService', () => {
  const email = 'ana@example.com';
  const password = 'StrongPass123!';

  it('answers the same for unknown emails and stores nothing', async () => {
    const { service, store } = setup(null);
    await expect(service.requestCode(email)).resolves.toEqual({ ok: true });
    expect(store.has(`pwreset:code:${email}`)).toBe(false);
  });

  it('resets once with the right code and revokes sessions', async () => {
    const { service, prisma, code } = setup({ id: 'u1', isActive: true });
    await service.requestCode(email);
    await expect(service.reset(email, code(), password)).resolves.toEqual({
      ok: true,
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    await expect(service.reset(email, code(), password)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('burns the code after five wrong attempts', async () => {
    const { service, code } = setup({ id: 'u1', isActive: true });
    await service.requestCode(email);
    const wrong = code() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await expect(service.reset(email, wrong, password)).rejects.toThrow();
    }
    await expect(service.reset(email, code(), password)).rejects.toThrow();
  });
});
