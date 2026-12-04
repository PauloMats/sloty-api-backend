import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ProInterestDto {
  @ApiProperty({ enum: ['monthly', 'yearly'] })
  @IsIn(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';
}
