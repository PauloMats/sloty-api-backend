import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { normalizeImage } from './image.util';
import { StorageService } from './storage.service';

async function sample(width: number, height: number) {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: '#5b3ad6' },
  })
    .withExif({ IFD0: { Copyright: 'segredo' } })
    .png()
    .toBuffer();
  return buffer.toString('base64');
}

describe('normalizeImage', () => {
  it('re-encodes as JPEG, limits the size and drops metadata', async () => {
    const result = await normalizeImage(await sample(2000, 1000), 'photo');
    const metadata = await sharp(result).metadata();

    expect(metadata.format).toBe('jpeg');
    expect(metadata.width).toBe(1280);
    expect(metadata.height).toBe(640);
    expect(metadata.exif).toBeUndefined();
  });

  it('crops avatars to a square', async () => {
    const result = await normalizeImage(await sample(900, 300), 'avatar');
    const metadata = await sharp(result).metadata();

    expect([metadata.width, metadata.height]).toEqual([400, 400]);
  });

  it.each(['not an image', '<svg xmlns="http://www.w3.org/2000/svg"/>'])(
    'rejects %s',
    async (content) => {
      await expect(
        normalizeImage(Buffer.from(content).toString('base64'), 'photo'),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
});

describe('StorageService', () => {
  let directory: string;
  let storage: StorageService;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'sloty-media-'));
    storage = new StorageService({
      get: () => directory,
    } as unknown as ConfigService);
  });

  afterAll(() => rm(directory, { recursive: true, force: true }));

  it('saves, reads and removes a file', async () => {
    const key = await storage.save(Buffer.from('abc'));
    expect((await storage.read(key)).toString()).toBe('abc');
    await storage.remove(key, null);
    await expect(storage.read(key)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses keys that could leave the directory', async () => {
    await expect(storage.read('../.env')).rejects.toMatchObject({
      status: 404,
    });
  });
});
