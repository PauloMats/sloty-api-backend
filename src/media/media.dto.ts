import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBase64,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

// Cabe no limite de 1 MB do corpo; o aplicativo reduz a foto antes de enviar.
export const MAX_IMAGE_BASE64 = 950_000;

export class UploadImageDto {
  @ApiProperty({ description: 'Image bytes in base64, without data: prefix.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_IMAGE_BASE64)
  @IsBase64()
  data!: string;
}

export class CreatePortfolioPhotoDto extends UploadImageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  caption?: string;
}

export class UpdatePortfolioPhotoDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  caption!: string;
}
