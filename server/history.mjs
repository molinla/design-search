import { randomUUID } from 'node:crypto';

// First saved result lists for the two searches, in local time.
const collection = '2026-12-16T15:54:12+08:00';
const firstResults = new Map([
  ['import-collection', collection],
  ['import-more', collection],
  ['import-global', collection],
  ['import-puzzle', '2026-12-17T17:22:33+08:00'],
]);

// Called in one transaction. Once linked, a batch ID is no longer an origin ID,
// so removing a job later cannot recreate it on the next restart.
export function importHistory(notes, writeNote, saveJob) {
  const jobs = new Map();
  for (const note of notes) {
    const origin = note.origins.find((o) => firstResults.has(o.id));
    if (!origin) continue;
    const first = firstResults.get(origin.id);
    if (!jobs.has(first)) {
      jobs.set(first, {
        id: randomUUID(),
        keyword: origin.keyword,
        brief: origin.brief,
        imported: true,
        created: Date.parse(first),
        status: 'completed',
        attempt: 1,
        parts: [],
      });
    }
    const job = jobs.get(first);
    let part = job.parts.find((p) => p.source === note.source);
    if (!part) {
      part = {
        source: note.source,
        status: 'completed',
        stage: '历史导入',
        queries: [],
        seen: null,
        results: [],
        images: 0,
        limit: 0,
      };
      job.parts.push(part);
    }
    part.results.push(note.key);
    part.images += note.images.length;
    part.limit++;
    origin.batchId = origin.id;
    origin.id = job.id;
    writeNote(note);
  }
  for (const job of jobs.values()) saveJob(job);
}
