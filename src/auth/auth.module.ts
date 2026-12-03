import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAccessStrategy } from './jwt-access.strategy';
import { BusinessesModule } from '../businesses/businesses.module';
import { QueueModule } from '../queue/queue.module';
import { GoogleAuthService } from './google-auth.service';
import { PasswordResetService } from './password-reset.service';

@Module({
  imports: [
    JwtModule.register({}),
    PassportModule,
    BusinessesModule,
    QueueModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    GoogleAuthService,
    PasswordResetService,
    JwtAccessStrategy,
  ],
  exports: [AuthService],
})
export class AuthModule {}
