import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../queue/redis.service';
import { AuthService } from './auth.service';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const STATE_TTL_SECONDS = 600;
const CODE_TTL_SECONDS = 60;
const CODE_PREFIX = 'auth:google:code:';

type SignupRole = 'client' | 'business';
type GoogleClaims = {
  sub: string;
  email: string;
  email_verified?: boolean | string;
  name?: string;
  aud: string;
  iss: string;
  exp: number;
};

/**
 * Login com Google pelo fluxo de código, sem passar token na URL: o callback
 * devolve ao app só um código de uso único (60 s), que o app troca pela sessão.
 */
@Injectable()
export class GoogleAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
    private readonly authService: AuthService,
  ) {}

  buildAuthorizationUrl(role: SignupRole, returnTo?: string) {
    const clientId = this.requireClientId();
    const state = this.jwtService.sign(
      {
        role,
        returnTo: this.resolveReturnTo(returnTo),
        nonce: randomBytes(8).toString('hex'),
      },
      { secret: this.stateSecret(), expiresIn: STATE_TTL_SECONDS },
    );
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.callbackUrl(),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });

    return `${GOOGLE_AUTH_URL}?${query.toString()}`;
  }

  /** Devolve a URL do app para onde o navegador deve voltar. */
  async handleCallback(code: string | undefined, state: string | undefined) {
    const fallback = this.resolveReturnTo(undefined);
    let returnTo = fallback;

    try {
      if (!code || !state) {
        throw new BadRequestException('Missing code or state.');
      }

      const parsed = this.jwtService.verify<{
        role: SignupRole;
        returnTo: string;
      }>(state, { secret: this.stateSecret() });
      returnTo = this.resolveReturnTo(parsed.returnTo);

      const claims = await this.exchangeGoogleCode(code);
      const user = await this.findOrCreateUser(claims, parsed.role);
      const session = await this.authService.startSession(user);
      const oneTimeCode = randomBytes(32).toString('base64url');

      await this.redis.client.set(
        CODE_PREFIX + oneTimeCode,
        JSON.stringify(session),
        'EX',
        CODE_TTL_SECONDS,
      );

      return this.withParams(returnTo, { code: oneTimeCode });
    } catch {
      // Nunca detalhamos o motivo na URL; o app mostra uma mensagem simples.
      return this.withParams(returnTo, { error: 'google_failed' });
    }
  }

  async exchangeOneTimeCode(code: string) {
    // GETDEL garante uso único mesmo com dois pedidos ao mesmo tempo.
    const stored = await this.redis.client.getdel(CODE_PREFIX + code);

    if (!stored) {
      throw new UnauthorizedException({
        code: 'GOOGLE_CODE_INVALID',
        message: 'Login code is invalid or expired.',
      });
    }

    return JSON.parse(stored) as Awaited<
      ReturnType<AuthService['startSession']>
    >;
  }

  private async exchangeGoogleCode(code: string) {
    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.requireClientId(),
        client_secret: this.configService.getOrThrow<string>(
          'GOOGLE_CLIENT_SECRET',
        ),
        redirect_uri: this.callbackUrl(),
        grant_type: 'authorization_code',
      }),
    });

    if (!response.ok) {
      throw new UnauthorizedException('Google rejected the code.');
    }

    // O id_token veio direto do endpoint do Google por TLS; ainda conferimos os campos.
    const { id_token: idToken } = (await response.json()) as {
      id_token?: string;
    };
    const claims = this.decodeClaims(idToken);
    const verified =
      claims.email_verified === true || claims.email_verified === 'true';

    if (
      claims.aud !== this.requireClientId() ||
      !GOOGLE_ISSUERS.includes(claims.iss) ||
      claims.exp * 1000 < Date.now() ||
      !claims.sub ||
      !claims.email ||
      !verified
    ) {
      throw new UnauthorizedException('Google identity could not be verified.');
    }

    return claims;
  }

  private decodeClaims(idToken?: string): GoogleClaims {
    const payload = idToken?.split('.')[1];

    if (!payload) {
      throw new UnauthorizedException('Missing id token.');
    }

    return JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as GoogleClaims;
  }

  private async findOrCreateUser(claims: GoogleClaims, role: SignupRole) {
    const email = claims.email.trim().toLowerCase();
    const byGoogle = await this.prisma.user.findUnique({
      where: { googleId: claims.sub },
    });

    if (byGoogle) {
      return byGoogle;
    }

    const byEmail = await this.prisma.user.findUnique({ where: { email } });

    if (byEmail) {
      // O Google já confirmou que o e-mail é de quem entrou: vinculamos a conta.
      return this.prisma.user.update({
        where: { id: byEmail.id },
        data: { googleId: claims.sub },
      });
    }

    return this.prisma.user.create({
      data: {
        name: (claims.name ?? email.split('@')[0]).slice(0, 120),
        email,
        googleId: claims.sub,
        role: role === 'business' ? UserRole.OWNER : UserRole.CLIENT,
      },
    });
  }

  /** O app só pode receber o retorno em endereços que a API conhece. */
  private resolveReturnTo(returnTo?: string) {
    const frontend = this.configService.getOrThrow<string>('FRONTEND_URL');
    const fallback = new URL('/google-callback', frontend).toString();

    if (!returnTo) {
      return fallback;
    }

    try {
      const url = new URL(returnTo);
      const allowedOrigins = [
        new URL(frontend).origin,
        ...(this.configService.get<string>('CORS_ORIGINS') ?? '')
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ];

      if (url.protocol === 'sloty:' || allowedOrigins.includes(url.origin)) {
        return url.toString();
      }
    } catch {
      // cai no endereço padrão
    }

    return fallback;
  }

  private withParams(base: string, params: Record<string, string>) {
    const url = new URL(base);
    Object.entries(params).forEach(([key, value]) =>
      url.searchParams.set(key, value),
    );
    return url.toString();
  }

  private callbackUrl() {
    return `${this.configService.getOrThrow<string>('APP_URL')}/v1/auth/google/callback`;
  }

  private requireClientId() {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID');

    if (!clientId || !this.configService.get<string>('GOOGLE_CLIENT_SECRET')) {
      throw new ServiceUnavailableException({
        code: 'GOOGLE_LOGIN_DISABLED',
        message: 'Google login is not configured.',
      });
    }

    return clientId;
  }

  private stateSecret() {
    return `${this.configService.getOrThrow<string>('JWT_ACCESS_SECRET')}:google-state`;
  }
}
