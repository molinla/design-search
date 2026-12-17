import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { valid } from '../server/media.mjs';

const AsyncFunction = (async () => {}).constructor;
const script = readFileSync('server/collect.ego.js', 'utf8');
async function simulate(input, html, detail) {
  const window = new JSDOM('<body>' + html + '</body>', {
    url: input.source === 'layers' ? 'https://layers.to/' : 'https://www.xiaohongshu.com/',
    runScripts: 'outside-only',
  }).window;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() {
      return this.textContent;
    },
  });
  const page = {
    label: 'p1',
    url: async () => window.location.href,
    goto: async (url) => {
      assert.equal(new URL(url).protocol, 'https:');
    },
    waitForFunction: async () => true,
    fetch: async () => ({ ok: true, body: detail }),
    evaluate: (fn, arg) => window.eval('(' + fn.toString() + ')')(arg),
  };
  let result,
    handed = false;
  const task = {
    page: () => page,
    tabs: async () => [],
    handOff: async () => {
      handed = true;
    },
  };
  try {
    await new AsyncFunction('input', 'createTaskSpace', 'useTaskSpace', 'console', script)(
      input,
      async () => task,
      async () => task,
      {
        log: (s) => {
          result = JSON.parse(s.slice(14));
        },
      },
    );
    return { ...result, handed };
  } finally {
    window.close();
  }
}
const id = 'abcdef0123456789abcdef01';
const post = 'https://www.xiaohongshu.com/explore/' + id;
test('小红书列表及组图读取，平台验证不会被记为搜索完成', async () => {
  const { rows } = await simulate(
    { source: 'xhs', query: '奶茶活动' },
    '<section class="note-item"><a class="cover" href="/search_result/' +
      id +
      '?xsec_source=sample"><img src="https://sns-webpic-qc.xhscdn.com/test"></a><a class="title">饮品集章</a><a class="author" href="/user/profile/abc"><img src="https://sns-avatar-qc.xhscdn.com/1">设计师</a></section>',
  );
  assert.ok(valid('xhs', rows[0]));
  assert.equal(rows[0].link, post + '?xsec_source=sample');
  const data = await simulate(
    { source: 'xhs', page: 'p1', rows },
    '',
    '<link rel="canonical" href="' +
      post +
      '"><meta property="og:image" content="https://sns-webpic-qc.xhscdn.com/cover"><div id="detail-title">标题</div>',
  );
  assert.equal(data.rows[0].title, '标题');
  assert.equal(data.rows[0].images.length, 1);
  const check = await simulate({ source: 'dribbble', query: 'rewards' }, '我们需要确认您是人类');
  assert.ok(check.error && check.needUser && check.handed);
  const region = await simulate(
    { source: 'behance', query: 'loyalty' },
    'Sorry, our service is currently not available in your region',
  );
  assert.match(region.error, /地区暂不可用/);
  assert.equal(region.handed, false);
});
test('海外三站的作品、作者和链接解析', async () => {
  const samples = {
    behance:
      '<div class="js-project-cover"><a href="https://www.behance.net/gallery/123/cards"><img alt="Cards" src="https://mir-s3-cdn-cf.behance.net/a"></a><a href="https://www.behance.net/artist">Artist</a></div>',
    layers:
      '<div><a href="/layers/abc-layer"><img alt="Cards" src="https://layers-r2.com/pic"></a><a href="/artist"><img alt="Artist" src="https://layers-r2.com/avatar"></a></div>',
    dribbble:
      '<li class="shot-thumbnail"><a href="https://dribbble.com/shots/42-loyalty"><img alt="loyalty" src="https://cdn.dribbble.com/photo"></a><a rel="contact" href="https://dribbble.com/artist">Artist</a></li>',
  };
  for (const [source, html] of Object.entries(samples)) {
    const { rows } = await simulate({ source, query: 'loyalty' }, html);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].author, 'Artist');
    assert.ok(valid(source, rows[0]));
  }
});

test('EgoLite 写入 stderr 的结果超过 4KB 时仍能解析，关键词只作为 JSON 数据传递', async (t) => {
  const { Browser } = await import('../server/browser.mjs');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  const old = process.env.EGO_BIN;
  t.after(() => {
    if (old) process.env.EGO_BIN = old;
    else delete process.env.EGO_BIN;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.EGO_BIN = join(dir, 'ego-test');
  writeFileSync(
    process.env.EGO_BIN,
    `#!/usr/bin/env node
const source=require('node:fs').readFileSync(0,'utf8');
const data=JSON.parse(source.split('\\n')[0].slice(12,-1));
console.error('DESIGN_RESULT '+JSON.stringify({rows:[{image:'a'.repeat(12000),title:data.query}],page:'p1'}));
console.error('ready');
`,
    { mode: 0o755 },
  );
  const q = '咖啡 " \\n集章';
  const [row] = await new Browser().call('xhs', { query: q }, AbortSignal.timeout(4000));
  assert.equal(row.title, q);
  assert.equal(row.image.length, 12000);
});
