// Local integration check: real App Server and media pipeline, recorded source data, temporary SQLite.
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createSearch } from '../server/search.mjs';
import { createStore, Queue } from '../server/store.mjs';

const dir = mkdtempSync(join(tmpdir(), 'design-search-codex-'));
const db = createStore(dir, false);
const sample = JSON.parse(readFileSync('seed/notes.json'))
  .slice(0, 8)
  .map((n) => ({ ...n, image: n.images[0] }));
class RecordedResults {
  call(source, input) {
    return input.query ? sample : sample.filter((item) => input.rows.some((r) => r.link === item.link));
  }
  close() {}
}
try {
  const run = createSearch(dir, {
    Collector: RecordedResults,
    fetchImg: async (s, u) => readFileSync('seed' + u),
  });
  const queue = new Queue(db, run);
  const job = queue.submit({ keyword: '饮品下单抽碎片，集齐兑换礼物', limit: 2 });
  await queue.pump();
  console.log(job.model, job.effort, job.status, job.parts[0].queries, job.parts[0].stage);
  assert.equal(job.status, 'completed');
  assert.equal(db.notes().length, 2);
  for (const n of db.notes()) console.log(n.title, n.tags, n.images.length + ' 张图');
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
