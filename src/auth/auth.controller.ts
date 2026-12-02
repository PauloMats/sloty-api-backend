import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Redirect,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import {
  GoogleExchangeDto,
  LoginDto,
  LogoutDto,
  RefreshTokenDto,
  RegisterBusinessDto,
  RegisterClientDto,
} from './dto/auth.dto';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly googleAuthService: GoogleAuthService,
  ) {}

  @Public()
  @Post('register/client')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Register a client account' })
  registerClient(@Body() dto: RegisterClientDto) {
    return this.authService.registerClient(dto);
  }

  @Public()
  @Post('register/business')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Register a business owner and business' })
  registerBusiness(@Body() dto: RegisterBusinessDto) {
    return this.authService.registerBusiness(dto);
  }

  @Public()
  @Post('login')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Login with email and password' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Get('google')
  @Redirect()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Start the Google sign-in (redirects to Google)' })
  google(@Query('role') role?: string, @Query('returnTo') returnTo?: string) {
    if (role !== undefined && role !== 'client' && role !== 'business') {
      throw new BadRequestException('role must be client or business.');
    }

    return {
      url: this.googleAuthService.buildAuthorizationUrl(
        role ?? 'client',
        returnTo,
      ),
      statusCode: 302,
    };
  }

  @Public()
  @Get('google/callback')
  @Redirect()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Google callback; sends the app a one-time code' })
  async googleCallback(
    @Query('code') code?: string,
    @Query('state') state?: string,
  ) {
    return {
      url: await this.googleAuthService.handleCallback(code, state),
      statusCode: 302,
    };
  }

  @Public()
  @Post('google/exchange')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Trade the one-time code for a session' })
  googleExchange(@Body() dto: GoogleExchangeDto) {
    return this.googleAuthService.exchangeOneTimeCode(dto.code);
  }

  @Public()
  @Post('refresh')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Rotate refresh token and issue a new session' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto);
  }

  @Public()
  @Post('logout')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Revoke a refresh token' })
  logout(@Body() dto: LogoutDto) {
    return this.authService.logout(dto);
  }

  @Get('me')
  @ApiBearerAuth()
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.me(user);
  }
}
