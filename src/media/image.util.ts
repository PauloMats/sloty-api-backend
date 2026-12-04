import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

const ACCEPTED = ['jpeg', 'png', 'webp'];

function invalid() {
  return new BadRequestException({
    code: 'IMAGE_INVALID',
    message: 'Send a valid JPEG, PNG or WebP image.',
  });
}

/**
 * Refaz a imagem antes de guardar: confirma que é mesmo uma imagem, limita o
 * tamanho e descarta os metadados (inclusive a localização GPS da câmera).
 */
export async function normalizeImage(
  base64: string,
  shape: 'avatar' | 'photo',
) {
  const input = Buffer.from(base64, 'base64');

  try {
    const image = sharp(input, { limitInputPixels: 40_000_000 });
    const { format } = await image.metadata();
    if (!format || !ACCEPTED.includes(format)) {
      throw invalid();
    }

    return await image
      .rotate()
      .resize(
        shape === 'avatar'
          ? { width: 400, height: 400, fit: 'cover' }
          : {
              width: 1280,
              height: 1280,
              fit: 'inside',
              withoutEnlargement: true,
            },
      )
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    throw invalid();
  }
}
