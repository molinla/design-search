import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { config } from './codex.mjs';
import { importHistory } from './history.mjs';

export const platforms = { xhs: '小红书', dribbble: 'Dribbble', behance: 'Behance', layers: 'Layers' };
export const fail = (status, message) => Object.assign(new Error(message), { status });
export function keyFor(source, link) {
  const path = new URL(link).pathname.split('/').filter(Boolean);
  return source + ':' + (source === 'xhs' ? path.at(-1) : path[1].split('-')[0]);
}
function jobOrigin(job) {
  return { id: job.id, keyword: job.keyword, created: job.created };
}

function cleanTags(tags) {
  if (!Array.isArray(tags) || tags.length > 12) throw fail(400, '最多添加 12 个标签');
  return [
    ...new Set(
      tags.map((value) => {
        const tag = typeof value === 'string' ? value.trim().replace(/^#+/, '').trim() : '';
        if (!tag || tag === '全部' || tag.length > 20 || /[\x00-\x1f]/.test(tag))
          throw fail(400, '标签须为 1 至 20 个字符，不能使用“全部”');
        return tag;
      }),
    ),
  ];
}
export function parseJob(input, models = [{ id: config.model, efforts: [config.effort] }]) {
  if (!input || typeof input !== 'object') throw fail(400, '请输入业务关键词');
  const { sources = ['xhs'], limit = 10, engine = 'codex' } = input;
  const keyword = typeof input.keyword === 'string' ? input.keyword.trim().replace(/\s+/g, ' ') : '';
  if (!keyword || keyword.length > 160 || /[\x00-\x1f]/.test(keyword))
    throw fail(400, '关键词须在 1 至 160 字之间');
  if (
    !Array.isArray(sources) ||
    !sources.length ||
    sources.length > 4 ||
    sources.some((s) => typeof s !== 'string' || !Object.hasOwn(platforms, s))
  )
    throw fail(400, '请选择有效的素材平台');
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw fail(400, '每个平台可选 1 至 20 条');
  if (engine !== 'codex') throw fail(400, '当前只支持 Codex');
  const { model = config.model, effort = config.effort } = input;
  const selected = models.find((m) => m.id === model);
  if (!selected?.efforts.includes(effort)) throw fail(400, '当前模型或思考强度不可用，请重新选择');
  return { keyword, sources: [...new Set(sources)], limit, engine, model, effort };
}
export function createStore(
  dir,
  seed = true,
  seedDir = fileURLToPath(new URL('../seed/', import.meta.url)),
) {
  mkdirSync(join(dir, 'media'), { recursive: true });
  const db = new DatabaseSync(join(dir, 'library.sqlite'));
  db.exec(
    `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS excluded (key TEXT PRIMARY KEY);`,
  );
  const insert = db.prepare('INSERT OR IGNORE INTO notes VALUES (?,?)');
  const update = db.prepare('UPDATE notes SET payload=? WHERE key=?');
  const writeNote = (n) => update.run(JSON.stringify(n), n.key);
  const put = db.prepare('INSERT OR REPLACE INTO jobs VALUES (?,?)');
  const list = (table) =>
    db
      .prepare('SELECT payload FROM ' + table + ' ORDER BY rowid DESC')
      .all()
      .map((r) => JSON.parse(r.payload));
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const excluded = new Set(
    db
      .prepare('SELECT key FROM excluded')
      .all()
      .map((row) => row.key),
  );
  const seedFile = join(seedDir, 'notes.json');
  if (
    seed &&
    existsSync(seedFile) &&
    !excluded.size &&
    !db.prepare('SELECT 1 FROM notes LIMIT 1').get()
  ) {
    const items = JSON.parse(readFileSync(seedFile));
    transaction(() => {
      for (const n of items.reverse()) {
        n.key = keyFor(n.source, n.link);
        insert.run(n.key, JSON.stringify(n));
      }
    });
  }
  // Older libraries have only the forward links from job parts to note keys.
  const legacy = db
    .prepare("SELECT payload FROM notes WHERE json_type(payload,'$.origins') IS NULL")
    .all();
  if (legacy.length) {
    const byKey = new Map();
    const originsFile = join(seedDir, 'origins.json');
    if (seed && existsSync(originsFile)) {
      const batches = JSON.parse(readFileSync(originsFile));
      for (const { keys, ...batch } of batches) for (const key of keys) byKey.set(key, [batch]);
    }
    for (const job of list('jobs').sort((a, b) => a.created - b.created)) {
      for (const part of job.parts)
        for (const key of part.results) {
          if (!byKey.has(key)) byKey.set(key, []);
          byKey.get(key).push(jobOrigin(job));
        }
    }
    transaction(() => {
      for (const row of legacy) {
        const note = JSON.parse(row.payload);
        writeNote({ ...note, origins: byKey.get(note.key) ?? [] });
      }
    });
  }
  const save = (j) => put.run(j.id, JSON.stringify(j));
  if (seed) {
    const batches = db
      .prepare(
        "SELECT payload FROM notes WHERE json_extract(payload,'$.origins[0].id') GLOB 'import-*' ORDER BY rowid DESC",
      )
      .all();
    if (batches.length)
      transaction(() =>
        importHistory(
          batches.map((row) => JSON.parse(row.payload)),
          writeNote,
          save,
        ),
      );
  }
  return {
    jobs: () => list('jobs').sort((a, b) => b.created - a.created),
    notes: () => list('notes'),
    save,
    excluded,
    writeNote,
    delete: (id) => db.prepare('DELETE FROM jobs WHERE id=?').run(id),
    add(j, n) {
      transaction(() => {
        if (!insert.run(n.key, JSON.stringify(n)).changes) writeNote(n);
        save(j);
      });
    },
    removeNote(key, jobs) {
      transaction(() => {
        db.prepare('INSERT INTO excluded VALUES (?)').run(key);
        db.prepare('DELETE FROM notes WHERE key=?').run(key);
        for (const job of jobs) save(job);
      });
      excluded.add(key);
    },
    close: () => db.close(),
  };
}

export class Queue {
  constructor(store, run, notify = () => {}) {
    this.store = store;
    this.run = run;
    this.notify = notify;
    this.jobs = new Map(store.jobs().map((j) => [j.id, j]));
    this.known = new Map(store.notes().map((n) => [n.key, n]));
    this.version = randomUUID();
    this.active = null;
    this.stopping = false;
  }
  start() {
    for (const j of this.jobs.values()) {
      if (j.status === 'running') this.stop(j, 'interrupted', '服务重启，可重试未完成的平台');
    }
    this.schedule();
  }
  snapshot() {
    return {
      version: this.version,
      config,
      platforms,
      jobs: [...this.jobs.values()].sort((a, b) => b.created - a.created),
    };
  }
  save(j) {
    j.updated = Date.now();
    this.store.save(j);
    this.notify();
  }
  notesChanged() {
    this.version = randomUUID();
    this.notify();
  }
  editTags(key, input) {
    const note = this.known.get(key);
    if (!note) throw fail(404, '素材已被删除');
    const tags = cleanTags(input?.tags);
    if (JSON.stringify(input.previous) !== JSON.stringify(note.tags))
      throw fail(409, '标签已被其他人修改，请重新打开后编辑');
    const next = { ...note, tags };
    this.store.writeNote(next);
    this.known.set(key, next);
    this.notesChanged();
    return next;
  }
  removeNote(key) {
    const note = this.known.get(key);
    if (!note) throw fail(404, '素材已被删除');
    const updates = [];
    for (const job of this.jobs.values()) {
      const part = job.parts.find((p) => p.results.includes(key));
      if (!part) continue;
      const results = part.results.filter((k) => k !== key);
      const changes = { results, images: Math.max(0, part.images - note.images.length) };
      if (['completed', 'partial'].includes(part.status)) {
        changes.status = 'partial';
        changes.stage = '素材已删除，可重试补充';
      } else if (part.status === 'running' && part.stage.startsWith('已收录')) {
        changes.stage = '已收录 ' + results.length + ' / ' + (part.limit ?? job.limit) + ' 条';
      }
      const meta = { updated: Date.now(), status: job.status === 'completed' ? 'partial' : job.status };
      updates.push({ job, part, meta, changes });
    }
    this.store.removeNote(
      key,
      updates.map(({ job, part, meta, changes }) => ({
        ...job,
        ...meta,
        parts: job.parts.map((p) => (p === part ? { ...p, ...changes } : p)),
      })),
    );
    // The active runner holds these objects across awaits.
    for (const { job, part, meta, changes } of updates) {
      Object.assign(job, meta);
      Object.assign(part, changes);
    }
    this.known.delete(key);
    this.notesChanged();
  }
  submit(input, models) {
    const { keyword, sources, limit, engine, model, effort } = parseJob(input, models);
    const pending = [...this.jobs.values()].filter((j) => ['queued', 'running'].includes(j.status));
    const duplicate = pending.find(
      (j) =>
        j.keyword === keyword &&
        j.model === model &&
        j.effort === effort &&
        j.limit === limit &&
        j.parts
          .map((p) => p.source)
          .sort()
          .join() === sources.toSorted().join(),
    );
    if (duplicate) return duplicate;
    if (pending.length >= 40) throw fail(429, '队列已满，请稍后提交');
    const j = {
      id: randomUUID(),
      keyword,
      limit,
      engine,
      model,
      effort,
      status: 'queued',
      attempt: 1,
      created: Date.now(),
      queued: Date.now(),
      parts: sources.map((source) => ({
        source,
        status: 'queued',
        stage: '等待搜索',
        queries: [],
        seen: 0,
        results: [],
        images: 0,
      })),
    };
    this.jobs.set(j.id, j);
    this.save(j);
    this.schedule();
    return j;
  }
  stop(j, status, message) {
    j.status = status;
    for (const p of j.parts)
      if (['queued', 'running', 'interrupted'].includes(p.status)) {
        p.status = status;
        p.stage = message;
      }
    this.save(j);
    if (this.active?.job === j) this.active.controller.abort();
  }
  action(id, op) {
    const j = this.jobs.get(id);
    if (!j) throw fail(404, '任务已删除');
    if (op === 'delete') {
      if (this.active?.job === j) this.active.controller.abort();
      this.jobs.delete(id);
      this.store.delete(id);
      this.notify();
      return;
    }
    if (op === 'interrupt' && j.status === 'running')
      this.stop(j, 'interrupted', '已打断，保留已入库素材');
    else if (op === 'cancel' && ['running', 'queued', 'interrupted'].includes(j.status))
      this.stop(j, 'cancelled', '已取消');
    else if (op === 'retry' && !['running', 'queued'].includes(j.status)) {
      if ([...this.jobs.values()].filter((t) => ['queued', 'running'].includes(t.status)).length >= 40)
        throw fail(429, '队列已满');
      if (j.parts.every((p) => p.results.length >= (p.limit ?? j.limit))) throw fail(409, '素材已经集齐');
      if (j.imported && !j.engine) Object.assign(j, config);
      Object.assign(j, { status: 'queued', queued: Date.now(), attempt: j.attempt + 1 });
      for (const p of j.parts)
        if (p.results.length < (p.limit ?? j.limit))
          Object.assign(p, { status: 'queued', stage: '等待重试', queries: [], seen: 0 });
      this.save(j);
      this.schedule();
    } else throw fail(409, '当前状态不支持该操作');
    return j;
  }
  schedule() {
    queueMicrotask(() => this.pump());
  }
  async pump() {
    if (this.active || this.stopping) return;
    const j = [...this.jobs.values()]
      .filter((t) => t.status === 'queued')
      .sort((a, b) => a.queued - b.queued)[0];
    if (!j) return;
    const controller = new AbortController();
    const alive = () => !controller.signal.aborted && this.jobs.get(j.id) === j;
    this.active = { job: j, controller };
    j.status = 'running';
    this.save(j);
    try {
      for (const part of j.parts) {
        if (!alive()) return;
        if (part.status !== 'queued') continue;
        const limit = part.limit ?? j.limit;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000)]);
        const progress = (stage, extra = {}) => {
          signal.throwIfAborted();
          Object.assign(part, extra, { stage });
          this.save(j);
        };
        const add = (note) => {
          signal.throwIfAborted();
          const key = keyFor(part.source, note.link);
          if (this.store.excluded.has(key) || part.results.includes(key) || part.results.length >= limit)
            return;
          const prior = this.known.get(key);
          const origins = prior?.origins ?? [];
          const saved = {
            ...(prior ?? note),
            key,
            source: part.source,
            origins: origins.some((o) => o.id === j.id) ? origins : [...origins, jobOrigin(j)],
          };
          part.results.push(key);
          part.images += saved.images.length;
          part.stage = '已收录 ' + part.results.length + ' / ' + limit + ' 条';
          j.updated = Date.now();
          this.store.add(j, saved);
          this.known.set(key, saved);
          this.notesChanged();
        };
        progress('正在连接 Codex', { status: 'running' });
        try {
          await this.run({
            job: j,
            part,
            progress,
            add,
            signal,
            known: this.known,
            excluded: this.store.excluded,
          });
          if (!alive()) return;
          signal.throwIfAborted();
          part.status =
            part.results.length >= limit ? 'completed' : part.results.length ? 'partial' : 'failed';
          part.stage =
            part.status === 'completed'
              ? '搜索完成'
              : part.results.length
                ? '匹配的素材不足，可重试补充'
                : '未找到符合条件的移动端素材';
        } catch (e) {
          if (!alive()) return;
          part.status = part.results.length ? 'partial' : 'failed';
          part.stage = signal.aborted ? '平台搜索超时，可重试' : e.message.slice(0, 200);
        }
        this.save(j);
      }
      if (alive()) {
        j.status = j.parts.every((p) => p.status === 'completed')
          ? 'completed'
          : j.parts.some((p) => p.results.length)
            ? 'partial'
            : 'failed';
        this.save(j);
      }
    } finally {
      this.active = null;
      this.schedule();
    }
  }
  shutdown() {
    this.stopping = true;
    if (this.active?.job.status === 'running')
      this.stop(this.active.job, 'interrupted', '服务已关闭，可重试');
  }
}
