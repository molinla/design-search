// This file runs inside ego-browser nodejs. The service supplies the constant input.
const { name, source, query, rows } = input;
const task = input.page ? await useTaskSpace(name) : await createTaskSpace(name);
let page = task.page(input.page || 'p1');
const urls = {
  xhs:
    'https://www.xiaohongshu.com/search_result_ai?keyword=' +
    encodeURIComponent(encodeURIComponent(query)) +
    '&source=unknown',
  dribbble: 'https://dribbble.com/search/' + encodeURIComponent((query || '').replace(/\s+/g, '-')),
  behance: 'https://www.behance.net/search/projects?search=' + encodeURIComponent(query),
  layers: 'https://layers.to/search?q=' + encodeURIComponent(query),
};
const targets = {
  xhs: 'section.note-item a.cover',
  dribbble: '.shot2-item-thumbnail a[href*="/shots/"],.shot-thumbnail a[href*="/shots/"]',
  behance: '.js-project-cover a[href*="/gallery/"]',
  layers: 'a[href^="/layers/"]',
};
const result = (data) => console.log('DESIGN_RESULT ' + JSON.stringify({ ...data, page: page.label }));
async function listing() {
  if (!input.page) {
    const first = (await task.tabs()).find((tab) => tab.label === page.label);
    if (/^(chrome|ego|chrome-extension):/.test(first?.url || '')) page = await task.newPage();
  }
  try {
    await page.goto(urls[source], { timeout: 15000 });
  } catch (e) {
    if (/Not allowed/.test(String(e)) && !input.page) {
      page = await task.newPage();
      await page.goto(urls[source], { timeout: 22000 });
    } else if (!/navigation committed/.test(String(e))) throw e;
  }
  const selector = targets[source];
  await page
    .waitForFunction(
      (s) =>
        document.querySelectorAll(s).length >= 4 ||
        /请完成安全检查|确认您是人类|验证后继续|请先登录|登录后查看|Verify you are human|not available in your region/i.test(
          document.body?.innerText || '',
        ),
      selector,
      { timeout: 16000 },
    )
    .catch(() => {});
  const unavailable = await page.evaluate(() =>
    /not available in your region|当前地区暂不支持|您所在的地区暂时无法使用/i.test(
      document.body?.innerText?.slice(0, 500) || '',
    ),
  );
  if (unavailable) return result({ error: '平台提示当前地区暂不可用，已停止本平台搜索' });
  const blocked = await page.evaluate(
    (s) =>
      !document.querySelector(s) &&
      /登录|安全验证|验证后|安全检查|请完成验证|确认您是人类|验证码|verify you are human|sign in to continue/i.test(
        document.body?.innerText || '',
      ),
    selector,
  );
  if (blocked) {
    await task.handOff();
    return result({ needUser: true, error: '平台要求登录或验证，请在服务端 EgoLite 完成后重试' });
  }
  const found = await page.evaluate((source) => {
    const rows = [];
    const clean = (a) => a?.href?.split('?')[0];
    const path = (a) => a?.pathname || '';
    const img = (a) =>
      [a?.currentSrc, a?.src, a?.getAttribute('data-src'), a?.poster].find((u) =>
        u?.startsWith('http'),
      ) || '';
    if (source === 'xhs') {
      for (const el of document.querySelectorAll('section.note-item')) {
        const a = el.querySelector('a.cover'),
          b = el.querySelector('a.author');
        if (!a || !b) continue;
        const id = path(a).split('/').pop();
        if (!/^[a-f0-9]{24}$/.test(id)) continue;
        rows.push({
          title: el.querySelector('a.title')?.textContent || '图片笔记',
          link: location.origin + '/explore/' + id + a.search,
          author: b.innerText.split('\n')[0],
          profile: clean(b),
          avatar: img(b.querySelector('img')),
          image: img(a.querySelector('img')),
          date: b.innerText.split('\n')[1],
          likes: el.querySelector('.count')?.textContent,
        });
      }
    } else if (source === 'layers') {
      for (const a of document.querySelectorAll('a[href^="/layers/"]')) {
        const pic = a.querySelector('img,video[poster]'),
          b = [...a.parentElement.querySelectorAll('a[href]')].find(
            (n) => !path(n).startsWith('/layers/'),
          );
        if (!pic || !b) continue;
        const avatar = b.querySelector('img');
        rows.push({
          title: pic.alt || a.parentElement.innerText,
          link: clean(a),
          image: img(pic),
          profile: clean(b),
          author: avatar?.alt || b.innerText,
          avatar: img(avatar),
        });
      }
    } else if (source === 'behance') {
      for (const el of document.querySelectorAll('.js-project-cover')) {
        const a = el.querySelector('a[href*="/gallery/"]'),
          pic = el.querySelector('img');
        const b = [...el.querySelectorAll('a[href]')].find(
          (n) => !path(n).includes('/gallery/') && n.innerText.trim(),
        );
        if (!a || !b || !pic) continue;
        rows.push({
          title: pic.alt || el.querySelector('[class*="Title-title"]')?.innerText,
          link: clean(a),
          image: img(pic),
          profile: clean(b),
          author: b.innerText,
          avatar: img(b.querySelector('img')),
        });
      }
    } else {
      for (const a of document.querySelectorAll('a[href*="/shots/"]')) {
        const el = a.closest(
          'li,article,.shot2-item,.shot-thumbnail,.shot-container,[data-thumbnail-id]',
        );
        if (!el) continue;
        const pic = el.querySelector('img:not(.avatar):not([src*="avatar"]),video[poster]');
        const b = el.querySelector(
          'a[rel="contact"],.user-information a,.user-information-container a,.shot-user a,a[href]:has(img[src*="avatar"])',
        );
        if (!pic || !b) continue;
        const avatar = b.querySelector('img') || el.querySelector('img[src*="avatar"]');
        rows.push({
          title: el.querySelector('.shot-title')?.textContent || pic.alt || a.getAttribute('aria-label'),
          link: clean(a),
          image: img(pic),
          profile: clean(b),
          author: b.innerText.trim() || avatar?.alt,
          avatar: img(avatar),
        });
      }
    }
    return rows.filter((r) => r.title && r.link && r.image && r.author && r.profile).slice(0, 30);
  }, source);
  return result({ rows: found });
}
// Behance renders the author and project modules inside its on-site preview.
async function behanceDetails() {
  const items = [];
  for (const row of rows) {
    const path = new URL(row.link).pathname;
    const id = path.match(/^\/gallery\/(\d+)\//)?.[1];
    if (!id) continue;
    await page.snapshot();
    try {
      await page.click('a[href*="/gallery/' + id + '/"] >> nth=0');
      await page.waitForFunction(
        (path) => location.pathname === path && document.querySelector('img[src*="/project_modules/"]'),
        path,
        { timeout: 9000 },
      );
      const data = await page.evaluate(() => {
        const images = [...document.querySelectorAll('img[src*="/project_modules/"]')].map((n) => n.src);
        const avatar = document.querySelector('img[src*="pps.services.adobe.com"]')?.src;
        return { avatar, images: [...new Set(images)].slice(0, 10) };
      });
      if (data.images.length) items.push({ link: row.link, ...data });
    } catch (e) {
      if (/user.control|takeover|control of this task space/i.test(String(e))) throw e;
    }
    if (new URL(await page.url()).pathname.startsWith('/gallery/')) {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => location.pathname.startsWith('/search'), null, { timeout: 4500 });
    }
  }
  result({ rows: items });
}
async function details() {
  if (source === 'behance') return behanceDetails();
  const items = [];
  for (const row of rows) {
    try {
      if (new URL(row.link).origin !== new URL(await page.url()).origin) continue;
      const res = await page.fetch(row.link, { timeout: 9000 });
      if (!res.ok || typeof res.body !== 'string') continue;
      const item = await page.evaluate(
        ({ body, source }) => {
          const doc = new DOMParser().parseFromString(body, 'text/html');
          const images = [...doc.querySelectorAll('meta[property="og:image"]')].map((n) => n.content);
          return {
            images: [...new Set(images.filter(Boolean))].slice(0, 8),
            canonical: doc.querySelector('link[rel=canonical]')?.href,
            title: doc.querySelector('#detail-title')?.textContent,
          };
        },
        { body: res.body, source },
      );
      if (source === 'xhs' && item.canonical?.split('?')[0] !== row.link.split('?')[0]) continue;
      if (item.images.length) items.push({ link: row.link, ...item });
    } catch (e) {
      if (/user.control|takeover|control of this task space/i.test(String(e))) throw e;
    }
  }
  result({ rows: items });
}
if (rows) await details();
else await listing();
