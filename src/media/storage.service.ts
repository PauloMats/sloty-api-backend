import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { join, resolve } from 'path';

const KEY_PATTERN = /^[0-9a-f-]{36}\.jpg$/;

/**
 * Guarda as imagens em disco. Para trocar por um armazenamento de objetos,
 * só esta classe precisa mudar: o resto do sistema conhece apenas a chave.
 */
@Injectable()
export class StorageService {
  private readonly directory: string;

  constructor(config: ConfigService) {
    this.directory = resolve(config.get<string>('UPLOADS_DIR') || 'uploads');
  }

  async save(content: Buffer) {
    const key = `${randomUUID()}.jpg`;
    await mkdir(this.directory, { recursive: true });
    await writeFile(join(this.directory, key), content);
    return key;
  }

  async read(key: string) {
    if (!KEY_PATTERN.test(key)) {
      throw this.notFound();
    }

    try {
      return await readFile(join(this.directory, key));
    } catch {
      throw this.notFound();
    }
  }

  /** Arquivo que já sumiu não é erro: o registro é o que importa. */
  async remove(...keys: (string | null | undefined)[]) {
    await Promise.all(
      keys
        .filter((key): key is string => Boolean(key && KEY_PATTERN.test(key)))
        .map((key) => unlink(join(this.directory, key)).catch(() => undefined)),
    );
  }

  private notFound() {
    return new NotFoundException({
      code: 'MEDIA_NOT_FOUND',
      message: 'Image not found.',
    });
  }
}
