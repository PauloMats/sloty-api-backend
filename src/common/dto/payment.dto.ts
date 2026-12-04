import { ApiProperty } from '@nestjs/swagger';
import { PaymentMethod } from '@prisma/client';
import { IsEnum, IsInt, Max, Min } from 'class-validator';

export class RecordPaymentDto {
  @ApiProperty({ example: 3500 })
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  amountCents!: number;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;
}
