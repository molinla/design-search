import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setImmediate as tick } from 'node:timers/promises';
import { platforms } from '../server/store.mjs';
import { sampleNotes } from './fixtures.mjs';
import { config } from '../server/codex.mjs';

const read = (p) => readFileSync(p, 'utf8');
test('共享图库、标签筛选、任务表单与跨平台结果跳转', async (t) => {
  const dom = new JSDOM(read('public/index.html'), {
    runScripts: 'outside-only',
    url: 'http://localhost:4318/',
  });
  const { window: w } = dom;
  t.after(() => w.close());
  let events, body;
  const actions = [];
  const notes = sampleNotes();
  const edits = [];
  w.EventSource = class {
    constructor() {
      events = this;
    }
  };
  w.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.scrollTo = () => {};
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.fetch = async (url, opts) => {
    if (url === '/api/models')
      return {
        ok: true,
        json: async () => ({
          models: [
            {
              id: config.model,
              name: 'GPT-6.3 Astra',
              efforts: ['low', 'xhigh', 'ultra'],
              defaultEffort: 'low',
            },
            {
              id: 'test-vision',
              name: 'Test Vision',
              efforts: ['medium', 'high'],
              defaultEffort: 'medium',
            },
          ],
        }),
      };
    if (url === '/api/jobs') body = JSON.parse(opts.body);
    else if (url.startsWith('/api/jobs/')) actions.push([url, opts.method]);
    else if (url.startsWith('/api/notes/')) edits.push([url, opts.method, JSON.parse(opts.body)]);
    return { ok: true, json: async () => ({ notes, version: '1' }) };
  };
  w.eval(['gallery', 'materials', 'tasks'].map((name) => read('public/' + name + '.js')).join('\n'));
  const $ = (s) => w.document.querySelector(s),
    count = (s) => w.document.querySelectorAll(s).length;
  const notify = (jobs) =>
    events.onmessage({ data: JSON.stringify({ jobs, config, platforms, version: '1' }) });
  const routeChange = () =>
    new Promise((resolve) => w.addEventListener('hashchange', resolve, { once: true }));
  const press = (target, key) =>
    $(target).dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  notify([]);
  await tick();
  assert.equal(count('article'), 40);
  assert.equal(count('article .tags'), 40);
  assert.equal(count('article .originLink'), 40);
  $('article .originLink').click();
  assert.equal($('#materialDialog').open, true);
  assert.match($('#origins').textContent, /活动运营用拼图 抽奖获得碎片/);
  $('#origins button').click();
  assert.equal(count('article:not([hidden])'), 10);
  $('#scope').click();
  $('article .manageNote').click();
  $('#tagList button').click();
  $('#tagInput').value = '推荐参考';
  press('#tagInput', 'Enter');
  $('#saveMaterial').click();
  await tick();
  const url = '/api/notes/' + encodeURIComponent(notes[0].key);
  assert.deepEqual(edits[0], [
    url,
    'PATCH',
    { previous: notes[0].tags, tags: [...notes[0].tags.slice(1), '推荐参考'] },
  ]);
  $('article .manageNote').click();
  $('#removeNote').click();
  assert.equal($('#deleteWarning').hidden, false);
  $('#cancelMaterial').click();
  assert.equal(edits.length, 1);
  assert.equal($('#deleteWarning').hidden, true);
  $('#removeNote').click();
  $('#saveMaterial').click();
  await tick();
  assert.deepEqual(edits[1], [url, 'DELETE', {}]);
  assert.equal($('#materialDialog').open, false);
  $('.filters [data-tag="抽奖得碎片"]').click();
  assert.equal(count('article:not([hidden])'), 11);
  $('article .preview').click();
  assert.ok($('dialog').open);
  $('#dismiss').click();
  assert.ok(!$('dialog').open);
  const queue = routeChange();
  $('#queueToggle').click();
  await queue;
  assert.equal(w.location.hash, '#queue');
  assert.equal($('#queuePage').hidden, false);
  assert.equal($('#library').hidden, true);
  assert.equal($('#queueToggle').getAttribute('aria-current'), 'page');
  assert.equal($('#createDialog').open, false);
  assert.equal(count('#jobs thead th'), 6);
  assert.equal($('#noJobs').hidden, false);
  $('#createJob').click();
  assert.equal($('#createDialog').open, true);
  assert.equal(count('#createDialog table'), 0);
  $('#cancelCreate').click();
  assert.equal($('#createDialog').open, false);
  const gallery = routeChange();
  $('[data-source=xhs]').click();
  await gallery;
  assert.equal(count('article:not([hidden])'), 11);
  $('#newJob').click();
  assert.equal($('#createDialog').open, true);
  assert.equal(count('#platforms [role=switch][aria-label]'), 4);
  assert.equal(count('#platforms input:checked'), 1);
  assert.equal($('#platforms input:checked').value, 'xhs');
  await tick();
  assert.equal($('#modelButton').textContent, 'GPT-6.3 Astra');
  assert.equal($('#effortButton').textContent, '极高');
  $('#modelButton').click();
  $('#modelList [data-value="test-vision"]').click();
  assert.equal($('#effortButton').value, 'medium');
  assert.equal(count('#effortList [role=option]'), 2);
  assert.equal($('#effortList [data-value="ultra"]'), null);
  $('#effortButton').click();
  $('#effortList [data-value="high"]').click();
  assert.equal($('#effortButton').textContent, '高');
  $('#keyword').value = '饮品抽奖';
  $('#engineButton').click();
  assert.equal($('#engineButton').getAttribute('aria-expanded'), 'true');
  assert.equal($('#engineList [aria-selected=true]').textContent, 'Codex');
  press('#engineList [aria-selected=true]', 'Escape');
  assert.equal($('#engineList').hidden, true);
  assert.ok($('#createDialog').open);
  $('#platforms input[value=xhs]').click();
  $('.run').click();
  assert.match($('#jobError').textContent, /至少开启一个/);
  assert.equal(body, undefined);
  $('#platforms input[value=xhs]').click();
  $('#platforms input[value=layers]').click();
  assert.equal(count('#limitList [role=option]'), 20);
  $('#limitButton').click();
  press('#limitList [aria-selected=true]', 'ArrowDown');
  press('#limitList [data-value="11"]', 'Enter');
  assert.equal($('#limitButton').value, '11');
  const created = routeChange();
  $('.run').click();
  await created;
  assert.equal($('#createDialog').open, false);
  assert.equal(w.location.hash, '#queue');
  assert.deepEqual(body, {
    keyword: '饮品抽奖',
    sources: ['xhs', 'layers'],
    engine: 'codex',
    model: 'test-vision',
    effort: 'high',
    limit: 11,
  });
  assert.equal($('#modelButton').value, config.model);
  assert.equal($('#effortButton').value, config.effort);
  assert.equal($('#limitButton').value, '10');
  const note = notes.find((n) => n.source === 'layers');
  const jobs = [
    {
      keyword: '<img onerror=alert(1)>',
      status: 'running',
      id: 'job',
      created: Date.now(),
      attempt: 1,
      limit: 10,
      parts: [
        {
          source: 'xhs',
          status: 'completed',
          stage: '搜索完成',
          queries: [],
          seen: 20,
          images: 10,
          results: notes.slice(0, 10).map((n) => n.key),
        },
        {
          source: 'layers',
          stage: '选图中',
          status: 'running',
          queries: ['rewards'],
          seen: 8,
          images: 2,
          results: [note.key],
        },
      ],
    },
  ];
  const [xhs, layers] = jobs[0].parts;
  const sample = (parts) => {
    notify([{ ...jobs[0], parts }]);
    return [...w.document.querySelectorAll('.sampleDeck img')];
  };
  assert.equal(sample([{ ...xhs, results: [] }]).length, 0);
  assert.equal(sample([{ ...xhs, results: [notes[0].key] }]).length, 1);
  assert.equal(sample([{ ...xhs, results: [notes[2].key] }]).length, 2);
  assert.equal(sample([{ ...xhs, results: [notes[2].key, notes[1].key] }]).length, 3);
  assert.equal(sample([{ ...xhs, results: [notes[6].key] }]).length, 4);
  assert.equal(sample([xhs, { ...layers, results: [] }]).length, 4);
  assert.equal(count('.platformButton[aria-disabled=true]'), 1);
  const full = sample([
    xhs,
    layers,
    ...['dribbble', 'behance'].map((source) => ({
      ...xhs,
      source,
      results: notes.filter((n) => n.source === source).map((n) => n.key),
    })),
  ]);
  assert.deepEqual(
    full.map((i) => i.dataset.platform),
    ['xhs', 'layers', 'dribbble', 'behance'],
  );
  assert.equal(count('.jobPlatforms img'), 4);
  assert.equal(count('tbody.job tr'), 1);
  const covers = sample([xhs, layers]);
  assert.deepEqual(
    covers.map((i) => i.dataset.platform),
    ['xhs', 'layers', 'xhs', 'xhs'],
  );
  assert.equal(new Set(covers.map((i) => i.src)).size, 4);
  assert.equal(count('.jobTitle img'), 0);
  assert.equal($('#pending').textContent, '1');
  assert.equal(count('.jobActions button[aria-label] svg'), 4);
  assert.equal($('.jobActions').textContent, '');
  assert.equal($('.jobPlatforms').textContent, '');
  assert.equal(count('table#jobs tbody.job tr'), 1);
  assert.equal(count('.job [rowspan]'), 0);
  assert.equal($('.jobState').textContent, '搜索中');
  assert.equal($('.job .stageTitle').textContent, '选图中');
  assert.equal($('.job progress').value, 11);
  assert.equal($('.job progress').max, 20);
  const all = routeChange();
  $('.sampleDeck').click();
  await all;
  assert.equal(w.location.hash, '#task/job');
  assert.equal(count('article:not([hidden])'), 11);
  assert.equal(count('article h2 a[title="查看Layers原帖"]'), 1);
  const back = routeChange();
  $('#scope').click();
  await back;
  assert.equal(w.location.hash, '#queue');
  $('#statusFilterButton').click();
  $('#statusFilterList [data-value=completed]').click();
  assert.equal(count('.job'), 0);
  assert.equal($('#noJobs').hidden, false);
  $('#clearFilters').click();
  $('#platformFilterButton').click();
  $('#platformFilterList [data-value=layers]').click();
  assert.equal(count('.job tr'), 1);
  assert.equal($('.jobTitle').rowSpan, 1);
  assert.equal(count('.jobPlatforms img'), 2);
  assert.equal($('.job progress').value, 11);
  assert.match($('.queryList').textContent, /8 条候选 · rewards/);
  $('.jobActions .interrupt').click();
  assert.deepEqual(actions, [['/api/jobs/job/interrupt', 'POST']]);
  notify([{ ...jobs[0], status: 'interrupted' }]);
  assert.equal(count('.job tr'), 1);
  $('.jobActions .retry').click();
  assert.deepEqual(actions.at(-1), ['/api/jobs/job/retry', 'POST']);
  const changed = routeChange();
  $('.platformButton[data-platform=layers]').click();
  await changed;
  assert.equal(w.location.hash, '#layers');
  assert.equal(count('article:not([hidden])'), 1);
  $('#scope').click();
  assert.equal(count('article:not([hidden])'), 10);
  notify([]);
  assert.equal($('#pending').hidden, true);
  w.confirm = () => false;
  notify(jobs);
  $('.jobActions .cancel').click();
  $('.jobActions .delete').click();
  assert.equal(actions.length, 2);
  w.confirm = () => true;
  $('.jobActions .cancel').click();
  $('.jobActions .delete').click();
  assert.deepEqual(actions.slice(2), [
    ['/api/jobs/job/cancel', 'POST'],
    ['/api/jobs/job', 'DELETE'],
  ]);
});
