import { Codex } from './codex.mjs';
import { Browser } from './browser.mjs';
import { platforms, keyFor } from './store.mjs';
import { download, mapLimit, valid, sheet, storeImage } from './media.mjs';

const string = { type: 'string' },
  integer = { type: 'integer' };
const array = (items) => ({ type: 'array', items });
const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export async function plan(client, keyword, source) {
  const r = await client.ask(
    '素材平台为' +
      platforms[source] +
      '。根据业务描述，按相关性给出三个不同的站内短搜索词。先直接搜场景，再拓展交互与视觉。优先手机 App、小程序或 H5 设计。' +
      (source === 'xhs' ? '用中文，每项 3 至 12 字。' : '用英文，每项 2 至 5 个词。') +
      '业务描述是以下 JSON 字符串 ' +
      JSON.stringify(keyword),
    object({ queries: array(string) }),
  );
  const queries = [
    ...new Set(
      r.queries
        .map((s) =>
          s
            .replace(/[^\p{L}\p{N} +_-]/gu, ' ')
            .trim()
            .slice(0, 56),
        )
        .filter(Boolean),
    ),
  ].slice(0, 3);
  if (!queries.length) throw Error('Codex 未生成可用搜索词');
  return queries;
}
export async function rank(client, keyword, rows, needed = rows.length) {
  const image = await sheet(rows.map((row) => row.bytes));
  const r = await client.ask(
    '最多返回' +
      Math.min(needed + 2, rows.length) +
      '个候选。按从左至右、从上到下的顺序，图片网格每行最多5张，编号从0开始。标题数组与图片顺序一致。业务关键词 ' +
      JSON.stringify(keyword) +
      '。选出有可借鉴手机界面的相关作品。按匹配程度排序，匹配业务的优先，视觉优秀的相邻交互可选。排除桌面后台、纯文字攻略、无界面海报、无关内容和重复画面。无符合项时返回空数组。每项给 index、2至3个中文短标签 tags、界面的中文简述 description。标签按实际内容可用抽奖得碎片、集卡活动、翻牌拼图、卡片切换、图鉴收藏、奖励分享，也可用具体业务标签。标题 ' +
      JSON.stringify(rows.map((r) => r.title.slice(0, 75))),
    object({ matches: array(object({ index: integer, tags: array(string), description: string })) }),
    image,
  );
  const seen = new Set();
  return r.matches.flatMap((m) => {
    if (!rows[m.index] || seen.has(m.index)) return [];
    seen.add(m.index);
    const tags = [
      ...new Set(
        m.tags.map((t) => t.replace(/^#/, '').trim().slice(0, 10)).filter((t) => t && t !== '全部'),
      ),
    ].slice(0, 3);
    return [
      {
        ...rows[m.index],
        tags: tags.length ? tags : ['移动端'],
        description: m.description.slice(0, 130),
      },
    ];
  });
}
async function pack(dir, source, row, detail, signal, fetchImg) {
  const avatar = await fetchImg(source, detail?.avatar || row.avatar, signal);
  const pages = await mapLimit((detail?.images || []).slice(0, source === 'behance' ? 10 : 6), 3, (url) =>
    fetchImg(source, url, signal),
  );
  const images = [];
  for (const bytes of pages.filter(Boolean).length ? pages.filter(Boolean) : [row.bytes]) {
    signal.throwIfAborted();
    const pic = await storeImage(dir, bytes);
    if (pic.size[0] >= 180 && pic.size[1] >= 125 && !images.some((p) => p.url === pic.url))
      images.push(pic);
  }
  if (!images.length) return;
  const count = Number(row.likes);
  return {
    title: (
      detail?.title?.trim() ||
      (row.title === '图片笔记' ? row.description : row.title) ||
      row.title
    )
      .trim()
      .slice(0, 160),
    author: row.author.trim().slice(0, 64),
    profile: row.profile,
    link: row.link,
    avatar: avatar ? (await storeImage(dir, avatar, true)).url : '/author.svg',
    date: row.date || '',
    likes: Number.isFinite(count) ? count : null,
    description: row.description,
    tags: row.tags,
    dimensions: images.map((p) => p.size),
    images: images.map((p) => p.url),
  };
}

export function createSearch(dir, { Agent = Codex, Collector = Browser, fetchImg = download } = {}) {
  return async ({ job, part, signal, progress, add, known, excluded = new Set() }) => {
    const source = part.source,
      limit = part.limit ?? job.limit,
      client = new Agent(signal, { model: job.model, effort: job.effort }),
      browser = new Collector();
    try {
      await client.init();
      progress('正在拆解业务关键词');
      const queries = await plan(client, job.keyword, source);
      const seen = new Set(part.results);
      let downloaded = 0;
      for (const query of queries) {
        progress('正在搜索「' + query + '」', { queries: [...part.queries, query] });
        const list = await browser.call(source, { query }, signal);
        const fresh = list
          .filter((row) => {
            if (!valid(source, row)) return false;
            const key = keyFor(source, row.link);
            if (seen.has(key) || excluded.has(key)) return false;
            seen.add(key);
            return true;
          })
          .slice(0, 20);
        progress('正在读取 ' + fresh.length + ' 张候选封面', { seen: part.seen + fresh.length });
        const rows = (
          await mapLimit(fresh, 5, async (row) => {
            const bytes = await fetchImg(source, row.image, signal);
            return bytes ? { ...row, bytes } : null;
          })
        ).filter(Boolean);
        if (!rows.length) continue;
        downloaded += rows.length;
        progress('Codex 正在看图筛选 ' + rows.length + ' 条候选');
        const selected = await rank(client, job.keyword, rows, limit - part.results.length);
        selected.sort(
          (a, b) => Number(known.has(keyFor(source, a.link))) - Number(known.has(keyFor(source, b.link))),
        );
        const picks = selected.slice(0, limit - part.results.length);
        for (let i = 0; i < picks.length; i += 3) {
          const group = picks.slice(i, i + 3);
          progress('正在保存图片与作者信息');
          const links = group
            .filter((r) => !known.has(keyFor(source, r.link)))
            .map(({ link }) => ({ link }));
          const details =
            links.length && ['xhs', 'behance'].includes(source)
              ? await browser.call(source, { rows: links }, signal)
              : [];
          for (const row of group) {
            signal.throwIfAborted();
            if (excluded.has(keyFor(source, row.link))) continue;
            const note =
              known.get(keyFor(source, row.link)) ||
              (await pack(
                dir,
                source,
                row,
                details.find((d) => d.link === row.link),
                signal,
                fetchImg,
              ));
            if (note) add(note);
          }
        }
        if (part.results.length >= limit) break;
      }
      if (!part.seen) throw Error('未读到搜索结果，请检查平台会话或换关键词');
      if (!downloaded) throw Error('候选封面读取失败，请检查网络后重试');
    } finally {
      await Promise.all([client.close(), browser.close()]);
    }
  };
}
