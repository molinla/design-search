'use strict';
(() => {
  const root = document.documentElement;
  const nav = document.querySelector('.sources');
  const toggle = document.querySelector('#railToggle');
  const narrow = matchMedia('(max-width:770px)');
  const key = 'card-reference-sidebar';
  let desktopExpanded = true;
  try {
    desktopExpanded = localStorage.getItem(key) !== 'collapsed';
  } catch {}
  function displayRail(open) {
    root.classList.toggle('expanded', open);
    toggle.setAttribute('aria-expanded', String(open));
    const label = open ? '收起侧栏' : '展开侧栏';
    toggle.setAttribute('aria-label', label);
    toggle.querySelector('span').textContent = label;
  }
  function restoreRail() {
    root.classList.remove('rail-switched');
    displayRail(!narrow.matches && desktopExpanded);
  }
  const menu = document.querySelector('#sourceMenu');
  document.querySelector('#queueToggle').onclick = () => {
    if (narrow.matches) displayRail(false);
    location.hash = 'queue';
  };
  menu.onclick = (event) => {
    const item = event.target.closest('button');
    if (!item) return;
    if (narrow.matches) displayRail(false);
    if (item.dataset.url) window.open(item.dataset.url, '_blank', 'noopener,noreferrer');
    else if (!item.hasAttribute('aria-current')) location.hash = item.dataset.source;
  };
  restoreRail();
  narrow.addEventListener('change', restoreRail);
  toggle.onclick = () => {
    const open = !root.classList.contains('expanded');
    root.classList.add('rail-switched');
    displayRail(open);
    if (narrow.matches) return;
    desktopExpanded = open;
    try {
      localStorage.setItem(key, open ? 'expanded' : 'collapsed');
    } catch {}
  };
  document.querySelector('#railShade').onclick = () => displayRail(false);
  document.addEventListener('focusin', (event) => {
    if (narrow.matches && !nav.contains(event.target) && root.classList.contains('expanded'))
      displayRail(false);
  });
  document.addEventListener('keydown', (event) => {
    if (narrow.matches && event.key === 'Escape' && root.classList.contains('expanded')) {
      displayRail(false);
      toggle.focus();
    }
  });
})();

let notes = [];
let scope = null;
let taskById;
const select = (selector) => document.querySelector(selector);
const gallery = select('#gallery');
const search = select('#query');
const sources = new Map(
  [...document.querySelectorAll('#sourceMenu [data-source]')].map((button) => [
    button.dataset.source,
    button,
  ]),
);
const filters = select('.filters');
const topics = ['全部', '抽奖得碎片', '集卡活动', '翻牌拼图', '卡片切换', '图鉴收藏', '奖励分享'];
const searches = new Map();
let topic = '全部';
const localTitle = document.title;
let activeSource;
let records = [];
const viewer = select('dialog');
const film = select('.film');
const dots = select('.dots');
const full = select('#full');
const lightbox = select('#lightbox');
const photo = select('#photo');
const storageKey = 'card-reference-favorites-v1';
let current;
let index = 0;
let saved = new Set();
try {
  saved = new Set(JSON.parse(localStorage.getItem(storageKey) || '[]'));
} catch {
  // Some browsers isolate storage for local HTML files.
}
function showAuthor(node, note) {
  node.href = note.profile;
  node.querySelector('img').src = note.avatar;
  const name = node.querySelector('.name');
  name.textContent = note.author;
  name.title = note.author;
}
function markLike(button, note) {
  const marked = saved.has(note.id);
  button.setAttribute('aria-pressed', marked);
  button.title = marked ? '取消本地喜欢' : '添加到本地喜欢';
  button.setAttribute(
    'aria-label',
    button.title + (note.likes == null ? '' : '，原帖获赞 ' + note.likes),
  );
  button.querySelector('span').textContent = note.likes ?? '';
}
const resizeCards = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (!target.hidden)
      target.style.gridRowEnd = 'span ' + Math.ceil(target.getBoundingClientRect().height);
  }
});
function filterButton(label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.dataset.tag = label;
  button.setAttribute('aria-controls', 'gallery');
  button.onclick = () => {
    topic = topic === label ? '全部' : label;
    updateSearch();
    const active = filters.querySelector('[aria-pressed=true]');
    active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    if (!button.isConnected || !filters.contains(button)) active.focus({ preventScroll: true });
  };
  return button;
}
function buildFilters() {
  const available = new Set(records.flatMap((record) => record.labels));
  if (!available.has(topic)) topic = '全部';
  filters.replaceChildren(
    ...topics.filter((label) => label === '全部' || available.has(label)).map(filterButton),
  );
  filters.scrollLeft = 0;
}
function markFilters() {
  const extra = filters.querySelector('.extra');
  if (extra?.dataset.tag !== topic) {
    extra?.remove();
    if (!topics.includes(topic)) {
      const active = filterButton(topic);
      active.className = 'extra';
      active.setAttribute('aria-label', '取消筛选' + topic);
      filters.firstElementChild.after(active);
    }
  }
  for (const button of document.querySelectorAll('[data-tag]')) {
    button.setAttribute('aria-pressed', String(button.dataset.tag === topic));
  }
}
const layouts = document.querySelectorAll('.switch button');
layouts.forEach((button, i) => {
  const icon = button.querySelector('.gridicon');
  for (let n = 0; n < (i ? 4 : 9); n++) icon.append(document.createElement('i'));
  button.onclick = () => {
    gallery.classList.toggle('large', i === 1);
    for (const option of layouts) option.setAttribute('aria-pressed', String(option === button));
    window.scrollTo(0, 0);
  };
});
function makeCard(note) {
  const card = select('#card').content.firstElementChild.cloneNode(true);
  const preview = card.querySelector('.preview');
  preview.setAttribute('aria-label', '预览' + note.title + '，共' + note.images.length + '张');
  preview.href = note.link;
  const cover = preview.querySelector('img');
  cover.loading = 'lazy';
  cover.width = note.dimensions[0][0];
  cover.height = note.dimensions[0][1];
  preview.classList.toggle('tall', cover.height / cover.width > 1.34);
  cover.alt = note.description;
  if (note.coverY != null) cover.style.objectPosition = '50% ' + note.coverY + '%';
  cover.onload = () => preview.classList.toggle('tall', cover.naturalHeight / cover.naturalWidth > 1.34);
  cover.src = note.images[0];
  preview.onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openNote(note);
  };
  const title = card.querySelector('h2 a');
  title.href = note.link;
  title.title = '查看' + sources.get(note.source ?? 'xhs').getAttribute('aria-label') + '原帖';
  title.textContent = note.title;
  showAuthor(card.querySelector('.author'), note);
  card.querySelector('.date').textContent = note.date ?? '';
  card.querySelector('.tags').append(...note.tags.map(filterButton));
  const origin = card.querySelector('.originLink');
  const first = note.origins?.[0];
  origin.querySelector('span').textContent = first?.keyword || '来源待确认';
  origin.title = first ? '首次收录 · ' + first.keyword : '没有可追溯的原始任务';
  if (note.origins?.length > 1) {
    const count = document.createElement('small');
    count.textContent = '+' + (note.origins.length - 1);
    origin.append(count);
  }
  origin.onclick = card.querySelector('.manageNote').onclick = () => materialEditor.open(note.key);
  const heart = card.querySelector('.likes');
  markLike(heart, note);
  heart.onclick = () => {
    if (saved.has(note.id)) saved.delete(note.id);
    else saved.add(note.id);
    markLike(heart, note);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...saved]));
    } catch {}
  };
  gallery.append(card);
  resizeCards.observe(card);
  return card;
}
function showSource(refresh = false) {
  const hash = location.hash.slice(1);
  const queueOpen = hash === 'queue';
  select('#galleryHeader').hidden = select('#library').hidden = queueOpen;
  select('#queuePage').hidden = !queueOpen;
  if (queueOpen) {
    if (activeSource) searches.set(activeSource, { query: search.value, topic });
    activeSource = null;
    scope = null;
    if (lightbox.open) lightbox.close();
    if (viewer.open) viewer.close();
    select('#sourceMenu [aria-current]')?.removeAttribute('aria-current');
    select('#queueToggle').setAttribute('aria-current', 'page');
    document.title = '任务队列 · 设计素材库';
    if (!refresh) window.scrollTo(0, 0);
    return;
  }
  select('#queueToggle').removeAttribute('aria-current');
  const task = hash.startsWith('task/') && taskById(hash.slice(5));
  if (hash.startsWith('task/') && !task) {
    location.hash = 'queue';
    return;
  }
  const next = task || sources.has(hash) ? hash : 'xhs';
  if (next === activeSource && !refresh) return;
  if (scope && scope.source !== next) scope = null;
  if (task)
    scope = {
      id: task.id,
      source: next,
      keyword: task.keyword,
      keys: new Set(task.parts.flatMap((part) => part.results)),
    };
  if (!refresh) {
    if (lightbox.open) lightbox.close();
    if (viewer.open) viewer.close();
  }
  if (activeSource) searches.set(activeSource, { query: search.value, topic });
  activeSource = next;
  const selected = task ? select('#queueToggle') : sources.get(next);
  select('#sourceMenu [aria-current]')?.removeAttribute('aria-current');
  selected.setAttribute('aria-current', 'page');
  const label = task ? task.keyword : selected.getAttribute('aria-label');
  document.title = next === 'xhs' ? localTitle : '设计素材库 · ' + label;
  gallery.setAttribute('aria-label', label + ' 手机端集卡设计参考');
  const state = searches.get(next);
  search.value = state?.query ?? search.defaultValue;
  topic = state?.topic ?? '全部';
  search.placeholder = '搜索图库';
  search.setAttribute(
    'aria-label',
    next === 'xhs' ? '搜索已收录的笔记、作者或标签' : '搜索已收录的作品、作者或标签',
  );
  select('#empty p').textContent = next === 'xhs' ? '没有匹配的笔记' : '没有匹配的作品';
  resizeCards.disconnect();
  gallery.replaceChildren();
  records = notes
    .filter((note) => (task ? scope.keys.has(note.key) : (note.source ?? 'xhs') === next))
    .map((note) => {
      const path = new URL(note.link).pathname;
      const source = note.source ?? 'xhs';
      note.id = source === 'xhs' ? path.split('/').pop() : source + path;
      const labels = [...new Set([...note.tags, ...(note.topics ?? [])])];
      const text = [
        '手机端 UI',
        sources.get(source).getAttribute('aria-label'),
        note.title,
        note.author,
        note.description,
        note.terms,
        ...(note.origins ?? []).flatMap((o) => [o.keyword, o.batch, o.brief]),
        ...labels,
        ...(note.categories ?? []),
      ]
        .join(' ')
        .replaceAll('翻卡拼图', '翻牌拼图')
        .toLowerCase();
      return { note, card: makeCard(note), text, labels };
    });
  buildFilters();
  if (refresh) return render();
  updateSearch();
  filters.querySelector('[aria-pressed=true]').scrollIntoView({ inline: 'nearest', block: 'nearest' });
}
function render() {
  select('#scope').hidden = !scope;
  select('#scope').title = activeSource?.startsWith('task/') ? '返回任务队列' : '清除任务筛选';
  if (scope) select('#scope').textContent = scope.keyword + '  ×';
  const query = search.value.trim().toLowerCase().replaceAll('翻卡拼图', '翻牌拼图');
  const terms = query.split(/\s+/);
  let total = 0;
  let pictures = 0;
  for (const { card, text, labels, note } of records) {
    card.hidden =
      (scope && !scope.keys.has(note.key)) ||
      (topic !== '全部' && !labels.includes(topic)) ||
      !terms.every((term) => text.includes(term));
    if (!card.hidden) {
      total++;
      pictures += note.images.length;
    }
  }
  markFilters();
  select('#count').textContent =
    total + (activeSource === 'xhs' ? ' 篇笔记' : ' 个作品') + '  ·  ' + pictures + ' 张图';
  select('#empty').hidden = total > 0;
  select('#clearText').hidden = !search.value;
}
function updateSearch() {
  render();
  window.scrollTo(0, 0);
}
search.oninput = updateSearch;
select('.search').onsubmit = (event) => {
  event.preventDefault();
  updateSearch();
  search.blur();
};
select('#scope').onclick = select('#reset').onclick = (event) => {
  if (activeSource?.startsWith('task/') && event.currentTarget.id === 'scope') {
    location.hash = 'queue';
    return;
  }
  if (!activeSource?.startsWith('task/')) scope = null;
  search.value = search.defaultValue;
  topic = '全部';
  filters.scrollLeft = 0;
  updateSearch();
};
select('#clearText').onclick = () => {
  search.value = '';
  search.focus();
  updateSearch();
};
window.addEventListener('hashchange', () => showSource());

function showImage(next) {
  const total = current.images.length;
  if (next < 0 || next >= total) return;
  index = next;
  full.src = current.images[index];
  full.alt = current.title + '，第' + (index + 1) + '张';
  select('#counter').textContent = index + 1 + '/' + total;
  select('#prev').disabled = index === 0;
  select('#next').disabled = index === total - 1;
  for (const strip of [film, dots]) {
    for (const button of strip.children)
      button.setAttribute('aria-current', button === strip.children[index]);
  }
  if (total > 1) film.children[index].scrollIntoView({ inline: 'nearest', block: 'nearest' });
}
function openNote(note) {
  current = note;
  const cover = records.find((record) => record.note === note).card.querySelector('.preview img');
  const [width, height] = note.dimensions[0];
  const ratio = cover.naturalWidth / cover.naturalHeight || width / height;
  select('.panel').classList.toggle('single', note.images.length === 1);
  select('#stage').style.setProperty('--ratio', ratio || 0.75);
  showAuthor(select('dialog .author'), note);
  select('#source').href = note.link;
  viewer.setAttribute('aria-label', note.title);
  film.replaceChildren();
  dots.replaceChildren();
  note.images.forEach((src, i) => {
    const dot = document.createElement('button');
    dot.setAttribute('aria-label', '第' + (i + 1) + '张');
    const button = document.createElement('button');
    button.setAttribute('aria-label', '查看第' + (i + 1) + '张');
    if (note.source && note.dimensions[i][0] > note.dimensions[i][1]) button.classList.add('landscape');
    const thumb = new Image();
    thumb.src = src;
    thumb.alt = '';
    button.append(thumb);
    button.onclick = dot.onclick = () => showImage(i);
    film.append(button);
    dots.append(dot);
  });
  viewer.showModal();
  showImage(0);
}
select('#prev').onclick = () => showImage(index - 1);
select('#next').onclick = () => showImage(index + 1);
select('#dismiss').onclick = () => viewer.close();
select('#managePreview').onclick = () => materialEditor.open(current.key);
viewer.onclick = (event) => {
  if (event.target === viewer) viewer.close();
};

// The foreground preview has its own page. Sync the note only on return.
const actual = select('#actual');
const download = select('#saveImage');
const pointers = new Map();
let slide, width, height, fit, scale, angle, offsetX, offsetY;
let dragged = false;
let lastWheel = -Infinity;
function fitScale() {
  const available = Math.min(1, (innerWidth - 48) / width, (innerHeight - 112) / height);
  return Math.max(innerWidth <= 770 ? 0.01 : 0.1, available);
}
function placeImage() {
  photo.style.transform =
    'translate(-50%, -50%) translate(' + offsetX + 'px,' + offsetY + 'px) rotate(' + angle + 'deg)';
}
function setScale(value, center = false) {
  const minimum = Math.min(0.1, fit);
  scale = Math.min(3, Math.max(minimum, value));
  if (center || scale <= fit) offsetX = offsetY = 0;
  photo.style.width = width * scale + 'px';
  photo.style.height = height * scale + 'px';
  placeImage();
  select('#percent').textContent = Math.round(scale * 100) + '%';
  select('#smaller').disabled = scale <= minimum;
  select('#larger').disabled = scale >= 3;
  actual.setAttribute('aria-label', scale === fit && fit !== 1 ? '原始尺寸' : '适应页面');
}
function adjustScale(step) {
  setScale(Math.round((scale + step) * 100) / 100);
}
function showLarge(next) {
  const count = current.images.length;
  if (next < 0 || next >= count) return;
  slide = next;
  angle = 0;
  photo.classList.remove('turn', 'moving');
  photo.src = current.images[slide];
  photo.alt = current.title + '，第' + (slide + 1) + '张';
  [width, height] = current.dimensions[slide];
  fit = fitScale();
  setScale(fit, true);
  select('#position').textContent = slide + 1 + '/' + count;
  select('#backImage').disabled = slide === 0;
  select('#forwardImage').disabled = slide === count - 1;
  download.href = current.images[slide];
  const extension = current.images[slide].endsWith('.gif') ? '.gif' : '.webp';
  download.download =
    '设计素材-' + current.author.replace(/[\\/:*?"<>|]/g, '_') + '-' + (slide + 1) + extension;
}
function openLarge() {
  dragged = false;
  lastWheel = -Infinity;
  showLarge(index);
  lightbox.showModal();
}
full.onclick = openLarge;
select('#exitPreview').onclick = () => lightbox.close();
lightbox.onclose = () => {
  pointers.clear();
  if (viewer.open && !lightbox.open && index !== slide) showImage(slide);
};
select('#backImage').onclick = () => showLarge(slide - 1);
select('#forwardImage').onclick = () => showLarge(slide + 1);
select('#smaller').onclick = () => adjustScale(-0.25);
select('#larger').onclick = () => adjustScale(0.25);
actual.onclick = () => setScale(scale === fit ? 1 : fit, true);
select('#rotate').onclick = () => {
  photo.classList.add('turn');
  angle += 90;
  placeImage();
};
photo.ontransitionend = () => photo.classList.remove('turn');
window.addEventListener('resize', () => {
  if (!lightbox.open) return;
  const wasFit = scale === fit;
  fit = fitScale();
  setScale(wasFit ? fit : scale, wasFit);
});
lightbox.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    if (!event.deltaY) return;
    if (event.ctrlKey) {
      adjustScale(event.deltaY < 0 ? 0.02 : -0.02);
      return;
    }
    const now = performance.now();
    if (now - lastWheel < 240) return;
    lastWheel = now;
    showLarge(slide + Math.sign(event.deltaY));
  },
  { passive: false },
);

// Capture the pointer so a drag can continue outside the image.
lightbox.onpointerdown = (event) => {
  if (event.target !== lightbox && event.target !== photo) return;
  if (event.button !== 0) return;
  if (!pointers.size) dragged = false;
  if (event.target !== photo && event.pointerType === 'mouse') return;
  photo.classList.remove('turn');
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pointers.size > 1) dragged = true;
  lightbox.setPointerCapture(event.pointerId);
};
lightbox.onpointermove = (event) => {
  const point = pointers.get(event.pointerId);
  if (!point) return;
  const dx = event.clientX - point.x,
    dy = event.clientY - point.y;
  if (!dragged && Math.hypot(dx, dy) < 4) return;
  dragged = true;
  photo.classList.add('moving');
  if (pointers.size === 1) {
    offsetX += dx;
    offsetY += dy;
    placeImage();
  } else if (pointers.size === 2) {
    const [first, second] = pointers.values();
    const other = point === first ? second : first;
    const distance = Math.hypot(point.x - other.x, point.y - other.y);
    const nextDistance = Math.hypot(event.clientX - other.x, event.clientY - other.y);
    if (distance > 0) setScale((scale * nextDistance) / distance);
  }
  point.x = event.clientX;
  point.y = event.clientY;
};
lightbox.onlostpointercapture = (event) => {
  pointers.delete(event.pointerId);
  if (!pointers.size) photo.classList.remove('moving');
};
lightbox.onclick = (event) => {
  if (!dragged && (event.target === lightbox || event.target === photo)) lightbox.close();
};

let touch;
full.ontouchstart = (event) => {
  touch = event.touches.length === 1 ? event.touches[0] : null;
};
full.addEventListener(
  'touchend',
  (event) => {
    if (!touch || event.touches.length) return;
    const dx = event.changedTouches[0].clientX - touch.clientX;
    const dy = event.changedTouches[0].clientY - touch.clientY;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      event.preventDefault();
      showImage(index + (dx < 0 ? 1 : -1));
    }
    touch = null;
  },
  { passive: false },
);
document.addEventListener('keydown', (event) => {
  if (
    select('#createDialog').open ||
    select('#materialDialog').open ||
    location.hash === '#queue' ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.isComposing
  )
    return;
  if (viewer.open) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      if (lightbox.open) showLarge(slide + direction);
      else showImage(index + direction);
    } else if (event.target === full && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      openLarge();
    }
  } else if (event.key === '/' && event.target !== search) {
    event.preventDefault();
    search.focus();
  }
});
