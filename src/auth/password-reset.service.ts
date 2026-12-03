import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { Resend } from 'resend';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../queue/redis.service';

const CODE_TTL_SECONDS = 600;
const COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 5;

const keys = {
  code: (email: string) => `pwreset:code:${email}`,
  attempts: (email: string) => `pwreset:attempts:${email}`,
  cooldown: (email: string) => `pwreset:cooldown:${email}`,
};

const digest = (email: string, code: string) =>
  createHash('sha256').update(`${email}:${code}`).digest('hex');

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly configService: ConfigService,
  ) {}

  /** A resposta é sempre a mesma, para não revelar quais e-mails têm conta. */
  async requestCode(email: string) {
    const allowed = await this.redis.client.set(
      keys.cooldown(email),
      '1',
      'EX',
      COOLDOWN_SECONDS,
      'NX',
    );

    if (allowed) {
      const user = await this.prisma.user.findUnique({ where: { email } });

      if (user?.isActive) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        await this.redis.client.set(
          keys.code(email),
          digest(email, code),
          'EX',
          CODE_TTL_SECONDS,
        );
        await this.redis.client.del(keys.attempts(email));
        // Sem await: o tempo de resposta não muda quando a conta existe.
        void this.deliver(email, code);
      }
    }

    return { ok: true };
  }

  async reset(email: string, code: string, password: string) {
    const invalid = () =>
      new BadRequestException({
        code: 'INVALID_RESET_CODE',
        message: 'Invalid or expired code.',
      });

    const attempts = await this.redis.client.incr(keys.attempts(email));
    if (attempts === 1) {
      await this.redis.client.expire(keys.attempts(email), CODE_TTL_SECONDS);
    }
    if (attempts > MAX_ATTEMPTS) {
      await this.redis.client.del(keys.code(email));
      throw invalid();
    }

    const stored = await this.redis.client.get(keys.code(email));
    if (
      !stored ||
      !timingSafeEqual(Buffer.from(stored), Buffer.from(digest(email, code)))
    ) {
      throw invalid();
    }

    const user = await this.prisma.user.findUnique({ where: { email } });
    // O del garante uso único mesmo com dois pedidos ao mesmo tempo.
    if (
      !user?.isActive ||
      (await this.redis.client.del(keys.code(email))) !== 1
    ) {
      throw invalid();
    }

    const passwordHash = await argon2.hash(password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.redis.client.del(keys.attempts(email));

    return { ok: true };
  }

  private async deliver(email: string, code: string) {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');
    const from = this.configService.get<string>('RESEND_FROM_EMAIL');

    if (!apiKey || apiKey === 're_test_key' || !from) {
      if (this.configService.get<string>('NODE_ENV') === 'development') {
        this.logger.warn(
          `E-mail não configurado. Código de redefinição (só em desenvolvimento): ${code}`,
        );
      } else {
        this.logger.error('Password reset email is not configured.');
      }
      return;
    }

    try {
      const { error } = await new Resend(apiKey).emails.send({
        from,
        to: email,
        subject: 'Seu código para redefinir a senha do Sloty',
        text: `Seu código é ${code}. Ele vale por 10 minutos. Se você não pediu, ignore este e-mail.`,
      });
      if (error) {
        this.logger.error(`Password reset email failed: ${error.name}`);
      }
    } catch {
      this.logger.error('Password reset email failed.');
    }
  }
}
