import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStore, keyFor } from '../server/store.mjs';

// Reproduce the batch sizes used by the migration and gallery tests without
// downloaded media, author profiles or signed links.
export function sampleNotes() {
  const notes = [];
  const batches = [
    ['import-puzzle', 'xhs', [1, 1, 2, 3, 3, 2, 4, 1, 2, 2]],
    ['import-more', 'xhs', Array.from({ length: 20 }, (_, i) => (i < 6 ? 5 : 4))],
    ['import-collection', 'xhs', [6, ...Array(9).fill(5)]],
    ['import-global', 'dribbble', Array(10).fill(1)],
    ['import-global', 'behance', [5, 5, ...Array(8).fill(4)]],
    ['import-global', 'layers', Array(10).fill(1)],
  ];
  for (const [batch, source, counts] of batches) {
    for (const count of counts) {
      const i = notes.length + 1;
      const link = {
        xhs: 'https://www.xiaohongshu.com/explore/' + String(i).padStart(24, '0'),
        dribbble: 'https://dribbble.com/shots/' + i + '-test',
        behance: 'https://www.behance.net/gallery/' + i + '/test',
        layers: 'https://layers.to/layers/' + i + '-test',
      }[source];
      const images = Array.from({ length: count }, (_, j) => '/media/test-' + i + '-' + j + '.webp');
      notes.push({
        key: keyFor(source, link),
        source,
        link,
        images,
        title: '测试素材 ' + i,
        author: '示例作者',
        avatar: '/author.svg',
        profile: new URL('/example', link).href,
        description: '移动端活动',
        dimensions: images.map(() => [320, 480]),
        tags: [i <= 11 ? '抽奖得碎片' : '集卡活动', '移动端'],
        origins: [
          {
            id: batch,
            batch,
            keyword: batch === 'import-puzzle' ? '活动运营用拼图 抽奖获得碎片' : '集卡活动',
          },
        ],
      });
    }
  }
  return notes;
}

export function fixtureStore(dir) {
  const batches = new Map();
  const notes = sampleNotes().map(({ origins: [origin], ...note }) => {
    if (!batches.has(origin.id)) batches.set(origin.id, { ...origin, keys: [] });
    batches.get(origin.id).keys.push(note.key);
    return note;
  });
  writeFileSync(join(dir, 'notes.json'), JSON.stringify(notes));
  writeFileSync(join(dir, 'origins.json'), JSON.stringify([...batches.values()]));
  return createStore(dir, true, dir);
}

export async function sampleImage() {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480"><defs><pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="12" cy="12" r="8" fill="#e53570"/></pattern></defs><rect width="320" height="480" fill="url(#grid)"/></svg>',
  );
}
