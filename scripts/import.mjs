import sharp from 'sharp';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const html = fs.readFileSync(process.argv[2], 'utf8');
const marker = 'const notes = ';
const start = html.indexOf(marker);
const end = html.indexOf(';\nconst select =', start);
if (start < 0 || end < 0) throw Error('未找到图库数据');
const notes = JSON.parse(html.slice(start + marker.length, end));
fs.mkdirSync('seed/media', { recursive: true });
function store(uri) {
  const [, ext, base64] = /^data:image\/(gif|webp);base64,([\s\S]+)$/.exec(uri);
  const data = Buffer.from(base64, 'base64');
  const key = createHash('sha256').update(data).digest('hex') + '.' + ext;
  fs.writeFileSync('seed/media/' + key, data);
  return '/media/' + key;
}
for (const n of notes) {
  n.source ??= 'xhs';
  n.avatar = store(n.avatar);
  n.images = n.images.map(store);
  n.dimensions = await Promise.all(
    n.images.map(async (url) => {
      const { width, height } = await sharp('seed' + url).metadata();
      return [width, height];
    }),
  );
}
fs.writeFileSync('seed/notes.json', JSON.stringify(notes, null, 2));
console.log(notes.length, '条', notes.flatMap((n) => n.images).length, '图');
