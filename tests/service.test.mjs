import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { createApp } from '../server/http.mjs';
import { createStore, Queue, parseJob } from '../server/store.mjs';
import { createSearch } from '../server/search.mjs';
import { config, searchModels } from '../server/codex.mjs';
import { valid, download } from '../server/media.mjs';
import { sampleNotes, fixtureStore, sampleImage } from './fixtures.mjs';

const temp = (t) => {
  const path = mkdtempSync(join(tmpdir(), 'gallery-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const sample = sampleNotes().slice(0, 4);
const until = async (fn) => {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await tick();
  }
  assert.fail('状态未更新');
};
const blocked = async (signal) =>
  new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
async function endpoint(app) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  return async (path, method = 'GET', body, headers = {}) =>
    fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
      method,
      ...(method === 'GET'
        ? {}
        : {
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body || {}),
          }),
    });
}
test(
  '两个 SSE 客户端共享 FIFO 队列、任务控制与入库结果，删除不删除图片',
  { timeout: 8000 },
  async (t) => {
    const dir = temp(t);
    const run = async ({ job, part, signal, add, progress }) => {
      if (job.keyword === '停住') {
        await blocked(signal);
        return;
      }
      progress('正在筛选', { queries: ['九宫格'], seen: 4 });
      add(sample[0]);
      add(sample[0]);
      if (job.attempt === 1) {
        await blocked(signal);
        assert.throws(() => add(sample[2]));
        return;
      }
      add(sample[1]);
    };
    const app = createApp({ dir, run, seed: false });
    const req = await endpoint(app);
    const readers = [];
    try {
      for (let i = 0; i < 2; i++) {
        const s = await req('events');
        assert.match(s.headers.get('content-type'), /event-stream/);
        readers.push(s.body.pipeThrough(new TextDecoderStream()).getReader());
      }
      const job = await (await req('jobs', 'POST', { keyword: '消费拼图', limit: 2 })).json();
      const path = 'jobs/' + job.id;
      const get = () => app.queue.jobs.get(job.id);
      for (const reader of readers) {
        let text = '';
        while (!text.includes('已收录 1')) text += (await reader.read()).value;
        assert.ok(text.includes('正在筛选') && text.includes(job.id));
      }
      assert.equal(get().status, 'running');
      assert.equal(get().parts[0].results.length, 1);
      const next = await (await req('jobs', 'POST', { keyword: '任务2' })).json();
      assert.equal(next.status, 'queued');
      assert.equal((await (await req('jobs/' + next.id + '/cancel', 'POST')).json()).status, 'cancelled');
      await req(path + '/interrupt', 'POST');
      assert.equal(get().status, 'interrupted');
      await req(path + '/retry', 'POST');
      await until(() => get().status === 'completed');
      assert.equal(get().attempt, 2);
      assert.equal(get().parts[0].results.length, 2);
      await req(path, 'DELETE');
      assert.equal(get(), undefined);
      const task = await (await req('jobs', 'POST', { keyword: '停住' })).json();
      await req('jobs/' + task.id, 'DELETE');
      await until(() => !app.queue.active);
      assert.equal(app.queue.jobs.has(task.id), false);
      assert.equal((await (await req('notes')).json()).notes.length, 2);
      assert.equal(
        (await req('jobs', 'POST', { keyword: 'x' }, { origin: 'https://bad.example' })).status,
        403,
      );
      assert.equal((await req('jobs', 'POST', { keyword: 'x', sources: ['__proto__'] })).status, 400);
    } finally {
      for (const r of readers) await r.cancel();
      await app.close();
    }
    const db = createStore(dir, false);
    assert.equal(db.notes().length, 2);
    assert.equal(db.jobs()[0].status, 'cancelled');
    db.close();
  },
);
test('中断重启，保留已完成平台，重试不会重复已保存素材', async (t) => {
  const dir = temp(t);
  let store = createStore(dir, false);
  const q = new Queue(store, async () => {});
  const j = q.submit({ keyword: '测试', sources: ['xhs', 'layers'], limit: 1 });
  q.stopping = true;
  j.status = 'running';
  j.parts[0].status = 'completed';
  j.parts[0].results = ['xhs:1'];
  j.parts[1].status = 'running';
  store.save(j);
  store.close();
  store = createStore(dir, false);
  const calls = [];
  const q2 = new Queue(store, async ({ part, add }) => {
    calls.push(part.source);
    add({ ...sample[1], link: 'https://layers.to/layers/abc-title' });
  });
  q2.start();
  assert.equal(q2.jobs.get(j.id).status, 'interrupted');
  q2.action(j.id, 'retry');
  await tick();
  assert.deepEqual(calls, ['layers']);
  assert.equal(q2.jobs.get(j.id).status, 'completed');
  store.close();
});
test('平台失败不会阻塞下个平台，取消后旧回调不能写入', async (t) => {
  const db = createStore(temp(t), false);
  const q = new Queue(db, async ({ job, part, add, signal }) => {
    if (part.source === 'xhs') throw Error('需要验证');
    if (job.keyword === 'cancel') {
      await blocked(signal);
      assert.throws(() => add(sample[0]));
      return;
    }
    add({ ...sample[0], link: 'https://layers.to/layers/ccc-example' });
  });
  const job = q.submit({ keyword: 'abc', sources: ['xhs', 'layers'], limit: 1 });
  await tick();
  assert.equal(job.status, 'partial');
  assert.equal(job.parts[0].stage, '需要验证');
  const cancel = q.submit({ keyword: 'cancel', sources: ['layers'] });
  await tick();
  q.action(cancel.id, 'cancel');
  await tick();
  assert.equal(cancel.status, 'cancelled');
  assert.equal(db.notes().length, 1);
  db.close();
});
test('模型目录只包含可见视觉模型，按任务校验强度，重试保留配置', async (t) => {
  const model = {
    model: 'test-vision',
    displayName: 'Vision',
    inputModalities: ['text', 'image'],
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
    defaultReasoningEffort: 'low',
  };
  const models = searchModels([
    model,
    { ...model, model: 'hidden', hidden: true },
    { ...model, model: 'text', inputModalities: ['text'] },
  ]);
  assert.deepEqual(models, [
    { id: 'test-vision', name: 'Vision', efforts: ['low', 'high'], defaultEffort: 'low' },
  ]);
  let calls = 0;
  const app = createApp({
    dir: temp(t),
    seed: false,
    loadModels: async () => {
      calls++;
      return models;
    },
    run: ({ signal }) => blocked(signal),
  });
  const req = await endpoint(app);
  try {
    assert.deepEqual((await (await req('models')).json()).models, models);
    const input = { keyword: '拼图', model: 'test-vision', effort: 'high' };
    for (const change of [
      { model: 'hidden' },
      { model: 'text' },
      { model: '__proto__' },
      { effort: 'ultra' },
    ])
      assert.equal((await req('jobs', 'POST', { ...input, ...change })).status, 400);
    const submit = async (data) => (await req('jobs', 'POST', data)).json();
    const selected = await submit(input);
    assert.equal(selected.model, 'test-vision');
    assert.equal(selected.effort, 'high');
    assert.equal((await submit(input)).id, selected.id);
    assert.notEqual((await submit({ ...input, effort: 'low' })).id, selected.id);
    const defaults = await submit({ keyword: '拼图' });
    assert.equal(defaults.model, config.model);
    assert.equal(defaults.effort, config.effort);
    assert.notEqual(defaults.id, selected.id);
    await req('jobs/' + selected.id + '/interrupt', 'POST');
    const retry = await (await req('jobs/' + selected.id + '/retry', 'POST')).json();
    assert.equal(retry.model, selected.model);
    assert.equal(retry.effort, selected.effort);
    assert.equal(calls, 1);
  } finally {
    await app.close();
  }
});

test('限制来源、模型和文件地址', async () => {
  assert.deepEqual(parseJob({ keyword: ' 测试 ' }).sources, ['xhs']);
  for (const opt of [
    { sources: [] },
    { engine: 'shell' },
    { limit: -1 },
    { sources: ['http://localhost'] },
    { keyword: ' ' },
  ])
    assert.throws(() => parseJob({ keyword: 'test', ...opt }));
  assert.equal(valid('xhs', { ...sample[0], link: 'https://evil.example/explore/f', image: 'x' }), false);
  for (const url of [
    'https://127.0.0.1/',
    'https://xhscdn.com@127.0.0.1/',
    'https://xhscdn.com.bad.example/',
  ])
    assert.equal(await download('xhs', url, new AbortController().signal), undefined);
});
test('采集、视觉筛选、组图、头像与去重的本地回放', async (t) => {
  const dir = temp(t),
    db = createStore(dir, false);
  class Agent {
    constructor(signal, options) {
      assert.deepEqual(options, { model: 'test-vision', effort: 'low' });
    }
    init() {}
    close() {}
    ask(prompt, schema, buf) {
      if (!buf) return { queries: ['活动'] };
      assert.ok(buf.length > 1000);
      return {
        matches: [1, 0, 0, 13].map((index) => ({
          index,
          tags: ['移动端', '移动端', '抽奖得碎片'],
          description: '拼图活动',
        })),
      };
    }
  }
  const rows = sample.map((n) => ({ ...n, image: n.images[0] }));
  class Collector {
    close() {}
    call(source, { query, rows: links }) {
      return query ? rows : rows.filter((r) => links.some((l) => l.link === r.link));
    }
  }
  const run = createSearch(dir, { Agent, Collector, fetchImg: sampleImage });
  const q = new Queue(db, run);
  const j = q.submit({ keyword: '品牌礼品', limit: 2, model: 'test-vision', effort: 'low' }, [
    { id: 'test-vision', efforts: ['low'] },
  ]);
  await q.pump();
  assert.equal(j.status, 'completed', j.parts[0].stage);
  assert.equal(db.notes().length, 2);
  assert.equal(j.parts[0].images, 2);
  for (const n of db.notes()) {
    assert.ok(n.tags.length === 2);
    assert.ok(readFileSync(join(dir, n.images[0])).length > 1000);
  }
  db.close();
});

test('多个任务匹配同一作品，保留首个业务诉求、手工标签及已删除任务的来源', async (t) => {
  const dir = temp(t);
  const run = async ({ add }) => add(sample[0]);
  const app = createApp({ dir, seed: false, run });
  const req = await endpoint(app);
  try {
    const submit = async (keyword) => {
      const j = app.queue.submit({ keyword, limit: 1 });
      await until(() => j.status === 'completed');
      return j;
    };
    const first = await submit('买两杯翻一张卡');
    const note = (await (await req('notes')).json()).notes[0];
    const url = 'notes/' + encodeURIComponent(note.key);
    const version = app.queue.version;
    const edit = await req(url, 'PATCH', { previous: note.tags, tags: ['#可参考', '可参考', '九宫格'] });
    assert.equal(edit.status, 200);
    assert.deepEqual((await edit.json()).tags, ['可参考', '九宫格']);
    assert.notEqual(version, app.queue.version);
    assert.equal((await req(url, 'PATCH', { previous: note.tags, tags: ['冲突'] })).status, 409);
    for (const tags of [null, ['全部'], ['a'.repeat(21)], [''], Array(13).fill('1'), [{}]]) {
      assert.equal((await req(url, 'PATCH', { previous: ['可参考', '九宫格'], tags })).status, 400);
    }
    const second = await submit('IP 卡册');
    assert.equal(app.queue.known.size, 1);
    await req('jobs/' + first.id, 'DELETE');
    const saved = (await (await req('notes')).json()).notes[0];
    assert.deepEqual(saved.tags, ['可参考', '九宫格']);
    assert.deepEqual(
      saved.origins.map((o) => [o.id, o.keyword]),
      [
        [first.id, first.keyword],
        [second.id, second.keyword],
      ],
    );
  } finally {
    await app.close();
  }
  const db = createStore(dir, false);
  assert.equal(db.notes()[0].origins[0].keyword, '买两杯翻一张卡');
  assert.deepEqual(db.notes()[0].tags, ['可参考', '九宫格']);
  db.close();
});

test('删除素材同步移除多任务结果，重启后和正在运行的任务均无法重新收录，重试能补充新作品', async (t) => {
  const dir = temp(t);
  let release;
  const app = createApp({
    dir,
    seed: false,
    run: async ({ job, add }) => {
      add(sample[0]);
      if (job.keyword === '进行中') {
        await new Promise((resolve) => (release = resolve));
        add(sample[0]);
        add(sample[1]);
      }
    },
  });
  const req = await endpoint(app);
  try {
    const first = app.queue.submit({ keyword: '集卡', limit: 1 });
    const other = app.queue.submit({ keyword: '集卡二', limit: 1 });
    const live = app.queue.submit({ keyword: '进行中', limit: 2 });
    await until(() => release);
    const key = first.parts[0].results[0];
    const url = 'notes/' + encodeURIComponent(key);
    const before = app.queue.version;
    assert.equal((await req(url, 'DELETE')).status, 200);
    assert.notEqual(app.queue.version, before);
    assert.equal((await req(url, 'DELETE')).status, 404);
    assert.equal((await req(url, 'PATCH', { previous: [], tags: [] })).status, 404);
    assert.equal((await (await req('notes')).json()).notes.length, 0);
    for (const j of [first, other, live]) {
      assert.deepEqual(j.parts[0].results, []);
      assert.equal(j.parts[0].images, 0);
      assert.equal(j.status, j === live ? 'running' : 'partial');
    }
    release();
    await until(() => !app.queue.active);
    assert.equal(live.parts[0].results.length, 1);
    assert.ok(!live.parts[0].results.includes(key));
    assert.equal(app.queue.known.has(key), false);
  } finally {
    release?.();
    await app.close();
  }
  const db = createStore(dir, false);
  const q = new Queue(db, async ({ add, excluded }) => {
    assert.equal(excluded.size, 1);
    add(sample[0]);
    add(sample[2]);
  });
  const job = [...q.jobs.values()].find((j) => j.keyword === '集卡');
  assert.equal(job.status, 'partial');
  q.action(job.id, 'retry');
  await tick();
  assert.equal(job.status, 'completed');
  assert.ok(db.notes().every((n) => n.link !== sample[0].link));
  assert.equal(db.notes().length, 2);
  db.close();
});

test('导入批次匹配全部 70 条旧素材，全部删除后不再自动导入', (t) => {
  const dir = temp(t);
  const db = fixtureStore(dir);
  const notes = db.notes();
  const batches = {};
  for (const n of notes) {
    assert.equal(n.origins.length, 1);
    const id = n.origins[0].batchId;
    batches[id] = (batches[id] || 0) + 1;
  }
  assert.deepEqual(batches, {
    'import-puzzle': 10,
    'import-more': 20,
    'import-collection': 10,
    'import-global': 30,
  });
  const q = new Queue(db, async () => {});
  for (const n of notes) q.removeNote(n.key);
  db.close();
  const reopened = fixtureStore(dir);
  assert.equal(reopened.notes().length, 0);
  assert.equal(reopened.excluded.size, 70);
  reopened.close();
});

test('历史任务按业务汇总各平台，重启不重复，删除任务后保留来源', async (t) => {
  const dir = temp(t);
  let db = fixtureStore(dir);
  const [puzzle, collection] = db.jobs();
  assert.equal(db.jobs().length, 2);
  assert.deepEqual(
    puzzle.parts.map((p) => [p.source, p.limit, p.images]),
    [['xhs', 10, 21]],
  );
  assert.deepEqual(
    collection.parts.map((p) => [p.source, p.limit, p.images]),
    [
      ['xhs', 30, 137],
      ['dribbble', 10, 10],
      ['behance', 10, 42],
      ['layers', 10, 10],
    ],
  );
  for (const job of [puzzle, collection]) {
    assert.equal(job.status, 'completed');
    for (const part of job.parts) {
      const links = db.notes().filter((n) => n.source === part.source && n.origins[0].id === job.id);
      assert.deepEqual(
        part.results,
        links.map((n) => n.key),
      );
      assert.equal(part.limit, links.length);
    }
  }
  db.close();
  db = fixtureStore(dir);
  assert.deepEqual(db.jobs(), [puzzle, collection]);
  const calls = [];
  const q = new Queue(db, async ({ part, add }) => {
    calls.push(part.source);
    add({ ...sample[2], link: 'https://www.xiaohongshu.com/explore/ab123456789' });
  });
  q.start();
  await tick();
  assert.deepEqual(calls, []);
  q.removeNote(collection.parts[0].results[0]);
  q.action(collection.id, 'retry');
  await tick();
  assert.deepEqual(calls, ['xhs']);
  assert.equal(q.jobs.get(collection.id).parts[0].results.length, 30);
  assert.equal(q.jobs.get(collection.id).status, 'completed');
  q.action(puzzle.id, 'delete');
  db.close();
  db = fixtureStore(dir);
  assert.deepEqual(
    db.jobs().map((j) => j.id),
    [collection.id],
  );
  assert.equal(db.notes().filter((n) => n.origins[0].id === puzzle.id).length, 10);
  db.close();
});
