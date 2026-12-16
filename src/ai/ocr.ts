import { tmpdir } from 'node:os';
import { copyFile, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeRequire } from '../runtime.js';

const local = runtimeRequire();
export const maxImage = 10 * 1024 * 1024;
export type Region = { angle: number; top: number; right: number; bottom: number; left: number };
let running = false;

export async function recognizeImage(bytes: Buffer, region?: Region) {
  if (running) throw Error('OCR 忙碌中，請稍後再試。');
  running = true;
  try {
    const sharpModule = local('sharp');
    const sharp = sharpModule.default ?? sharpModule;
    const { createWorker, OEM } = local('tesseract.js');
    const image = sharp(bytes, { limitInputPixels: 32000000 });
    const meta = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(meta.format)) throw Error('unsupported');
    let pixels = await image
      .autoOrient()
      .resize(2400, 2400, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' })
      .png()
      .toBuffer();
    if (region) {
      const { data, info } = await sharp(pixels)
        .rotate(region.angle)
        .png()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = info;
      pixels = await sharp(data)
        .extract({
          left: Math.floor((width * region.left) / 10),
          top: Math.floor((height * region.top) / 10),
          width: Math.floor((width * (10 - region.left - region.right)) / 10),
          height: Math.floor((height * (10 - region.top - region.bottom)) / 10),
        })
        .png()
        .toBuffer();
    }
    const png = await sharp(pixels)
      .resize(1800, 2200, { fit: 'inside' })
      .greyscale()
      .normalize()
      .png()
      .toBuffer();
    const dir = await mkdtemp(join(tmpdir(), 'pickup-ocr-'));
    try {
      await Promise.all(
        ['chi_tra', 'eng'].map(async (code) => {
          const { langPath } = local('@tesseract.js-data/' + code);
          const name = code + '.traineddata.gz';
          await copyFile(join(langPath, '..', '4.0.0_best_int', name), join(dir, name));
        }),
      );
      const worker = await createWorker('chi_tra+eng', OEM.LSTM_ONLY, {
        langPath: dir,
        cacheMethod: 'none',
        errorHandler: () => {},
      });
      try {
        const { data } = await worker.recognize(png);
        return data.text.trim().replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '');
      } finally {
        await worker.terminate();
      }
    } finally {
      for (const name of ['chi_tra', 'eng'])
        await unlink(join(dir, name + '.traineddata.gz')).catch(() => {});
      await rmdir(dir).catch(() => {});
    }
  } finally {
    running = false;
  }
}
