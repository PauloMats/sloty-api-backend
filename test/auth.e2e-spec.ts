import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { GoogleAuthService } from '../src/auth/google-auth.service';
import { PasswordResetService } from '../src/auth/password-reset.service';
import { createTestApp } from './test-app.factory';

describe('AuthController (e2e)', () => {
  it('registers a client account', async () => {
    const authService = {
      registerClient: jest.fn().mockResolvedValue({
        user: {
          id: 'user_1',
          email: 'ana@example.com',
        },
        tokens: {
          accessToken: 'access',
          refreshToken: 'refresh',
        },
      }),
    };

    const app = await createTestApp({
      controllers: [AuthController],
      providers: [
        {
          provide: AuthService,
          useValue: authService,
        },
        { provide: GoogleAuthService, useValue: {} },
        { provide: PasswordResetService, useValue: {} },
      ],
    });

    await request(app.getHttpServer())
      .post('/v1/auth/register/client')
      .send({
        name: 'Ana Costa',
        email: 'ana@example.com',
        password: 'StrongPass123!',
      })
      .expect(201)
      .expect((response) => {
        const body = response.body as {
          user: { id: string };
          tokens: { accessToken: string };
        };
        expect(body.user.id).toBe('user_1');
        expect(body.tokens.accessToken).toBe('access');
      });

    await app.close();
  });

  it('accepts the nested business when registering a professional', async () => {
    const authService = { registerBusiness: jest.fn().mockResolvedValue({}) };
    const app = await createTestApp({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: GoogleAuthService, useValue: {} },
        { provide: PasswordResetService, useValue: {} },
      ],
    });

    await request(app.getHttpServer())
      .post('/v1/auth/register/business')
      .send({
        name: 'João Silva',
        email: 'joao@example.com',
        password: 'StrongPass123!',
        business: {
          name: 'João Reparos',
          slug: 'joao-reparos',
          timezone: 'America/Fortaleza',
        },
      })
      .expect(201);

    await app.close();
  });
});
