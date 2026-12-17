import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sites = {
  xhs: ['www.xiaohongshu.com', /^\/explore\/[a-f\d]{24}$/, ['xhscdn.com']],
  dribbble: ['dribbble.com', /^\/shots\/\d+/, ['cdn.dribbble.com', 'cdn.dribbbleusercontent.com']],
  behance: [
    'www.behance.net',
    /^\/gallery\/\d+/,
    ['behance.net', 'pps.services.adobe.com', 'behance.com'],
  ],
  layers: ['layers.to', /^\/layers\/[a-z\d]+/, ['layers-r2.com', 'layers.to']],
};
export function valid(source, row) {
  try {
    const [host, path] = sites[source];
    const urls = [new URL(row.link), new URL(row.profile)];
    return (
      urls.every((u) => u.origin === 'https://' + host && !u.username && !u.password) &&
      path.test(urls[0].pathname) &&
      !!row.title?.trim() &&
      !!row.author?.trim() &&
      !!row.image
    );
  } catch {
    return false;
  }
}
const options = { limitInputPixels: 45e6, failOn: 'error' };
export async function download(source, url, signal) {
  if (!url) return;
  try {
    const u = new URL(url);
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !sites[source][2].some((h) => u.hostname === h || u.hostname.endsWith('.' + h))
    )
      return;
    const r = await fetch(u, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12500)]),
    });
    const max = 12 * 1024 * 1024;
    if (!r.ok || Number(r.headers.get('content-length')) > max) {
      await r.body?.cancel();
      return;
    }
    const parts = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > max) return;
      parts.push(chunk);
    }
    const buf = Buffer.concat(parts);
    if (
      !/^(?:ffd8ff|89504e47|52494646|47494638|[a-f0-9]{8}66747970)/.test(
        buf.subarray(0, 10).toString('hex'),
      )
    )
      return;
    const meta = await sharp(buf, options).metadata();
    if (meta.width >= 24 && meta.height >= 24 && meta.width * meta.height < 45e6) return buf;
  } catch {
    signal.throwIfAborted();
  }
}
export async function mapLimit(rows, limit, fn) {
  const out = [];
  let at = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, rows.length) }, async () => {
      while (at < rows.length) {
        const index = at++;
        out[index] = await fn(rows[index], index);
      }
    }),
  );
  return out;
}
export async function sheet(photos) {
  const width = 248,
    height = 288,
    cols = Math.min(5, photos.length);
  const tiles = await mapLimit(photos, 4, async (buf, i) => ({
    input: await sharp(buf, options)
      .resize(width - 4, height - 4, { fit: 'contain', background: '#f4f4f4' })
      .jpeg()
      .toBuffer(),
    top: Math.floor(i / cols) * height,
    left: (i % cols) * width,
  }));
  return sharp({
    create: {
      width: cols * width,
      height: Math.ceil(tiles.length / cols) * height,
      channels: 3,
      background: 'white',
    },
  })
    .composite(tiles)
    .jpeg({ quality: 87 })
    .toBuffer();
}
export async function storeImage(folder, buf, avatar = false) {
  let pic = sharp(buf, options).rotate();
  if (avatar) pic = pic.resize(80, 80, { fit: 'cover', withoutEnlargement: true });
  const { data, info } = await pic.webp({ quality: 90 }).toBuffer({ resolveWithObject: true });
  const filename = createHash('sha256').update(data).digest('hex') + '.webp';
  await writeFile(join(folder, 'media', filename), data, { flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  return { url: '/media/' + filename, size: [info.width, info.height] };
}
