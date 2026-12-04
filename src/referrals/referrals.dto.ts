import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class RedeemReferralDto {
  @ApiProperty({ example: 'K7M2QXP' })
  @IsString()
  @Length(4, 20)
  code!: string;
}
