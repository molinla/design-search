'use strict';
let materialEditor;
(() => {
  const drawer = select('#createDialog'),
    form = select('#jobForm'),
    keyword = select('#keyword'),
    conn = select('#connection'),
    table = select('#jobs');
  const status = {
    queued: '排队中',
    running: '搜索中',
    completed: '已完成',
    failed: '失败',
    interrupted: '已打断',
    partial: '部分完成',
    cancelled: '已取消',
  };
  let latest,
    loaded,
    loading = false,
    changed = false,
    submitting = false;
  taskById = (id) => latest?.jobs.find((j) => j.id === id);
  let noteByKey = new Map();

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(label, action, cls) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  function message(id, text = '') {
    select(id).textContent = text;
    select(id).hidden = !text;
  }

  // The same single-selection popover is used in the filters and the drawer.
  let openPicker;
  function closePicker(restoreFocus = false) {
    if (!openPicker) return;
    const { button, list } = openPicker;
    openPicker = null;
    button.setAttribute('aria-expanded', 'false');
    list.hidden = true;
    if (restoreFocus) button.focus({ preventScroll: true });
  }
  function picker(id, label, choices, initial, onChange) {
    const root = select('#' + id);
    const button = btn('', toggle, 'pickerButton');
    button.id = id + 'Button';
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    const list = el('div', 'pickerList');
    list.id = id + 'List';
    list.hidden = true;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    button.setAttribute('aria-controls', list.id);
    root.replaceChildren(button, list);
    const options = Object.entries(choices).map(([key, name]) => {
      const item = el('div', 'pickerOption', name);
      item.setAttribute('role', 'option');
      item.tabIndex = -1;
      item.dataset.value = key;
      item.onclick = () => {
        set(key);
        closePicker(true);
        onChange?.();
      };
      list.append(item);
      return item;
    });
    function set(key) {
      button.value = key;
      const text = choices[key] ?? '请选择' + label;
      button.textContent = text;
      button.setAttribute('aria-label', label + '，' + text);
      for (const item of options) item.setAttribute('aria-selected', String(item.dataset.value === key));
    }
    function focusOption(item) {
      item.focus({ preventScroll: true });
      const top = item.offsetTop;
      if (top < list.scrollTop + 4) list.scrollTop = top - 4;
      else if (top + item.offsetHeight + 4 > list.scrollTop + list.clientHeight)
        list.scrollTop = top + item.offsetHeight + 4 - list.clientHeight;
    }
    function toggle() {
      if (!list.hidden) return closePicker(true);
      closePicker();
      const rect = root.getBoundingClientRect();
      const bounds = root.closest('#queueBody')?.getBoundingClientRect();
      const below = (bounds?.bottom ?? innerHeight) - rect.bottom - 12;
      const above = rect.top - (bounds?.top ?? 0) - 12;
      // Each 32px option has a 4px gap, with 4px padding on both ends.
      const up = below < Math.min(256, options.length * 36 + 4) && above > below;
      list.classList.toggle('above', up);
      const rows = Math.max(1, Math.min(7, Math.floor(((up ? above : below) - 4) / 36)));
      list.style.maxHeight = rows * 36 + 4 + 'px';
      button.setAttribute('aria-expanded', 'true');
      list.hidden = false;
      openPicker = { root, button, list };
      const selected = list.querySelector('[aria-selected="true"]') || options[0];
      list.scrollTop = selected.offsetTop - 4 - Math.floor(rows / 2) * 36;
      focusOption(selected);
    }
    root.onkeydown = (event) => {
      const key = event.key;
      if (list.hidden) {
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          event.preventDefault();
          toggle();
        }
        return;
      }
      if (key === 'Tab') return closePicker(true);
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Escape') return closePicker(true);
      if (key === 'Enter' || key === ' ') return event.target.click();
      const current = options.indexOf(document.activeElement);
      const next =
        key === 'Home'
          ? 0
          : key === 'End'
            ? options.length - 1
            : current + (key === 'ArrowDown' ? 1 : -1);
      focusOption(options[(next + options.length) % options.length]);
    };
    set(initial);
    return { button, set };
  }
  function outsidePicker(event) {
    if (openPicker && !openPicker.root.contains(event.target)) closePicker();
  }
  document.addEventListener('pointerdown', outsidePicker);
  document.addEventListener('focusin', outsidePicker);
  window.addEventListener('resize', () => closePicker());
  window.addEventListener('hashchange', () => {
    closePicker();
    if (drawer.open) drawer.close();
  });

  const stateFilter = picker(
    'statusFilter',
    '任务状态',
    { all: '全部状态', ...status },
    'all',
    renderJobs,
  );
  let sourceFilter;
  function clearFilters() {
    stateFilter.set('all');
    sourceFilter?.set('all');
    renderJobs();
  }
  select('#clearFilters').onclick = clearFilters;
  const engine = picker('engine', '搜索引擎', { codex: 'Codex' }, 'codex', showEngineOptions);
  const effortNames = {
    none: '无',
    minimal: '最低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: 'Max',
    ultra: 'Ultra',
  };
  let models = [],
    model,
    effort,
    loadingModels = false,
    loadedModelsAt = 0;
  function showEngineOptions() {
    const codex = engine.button.value === 'codex';
    select('#codexOptions').hidden = !codex;
    if (codex) loadModels();
  }
  function setEfforts(preferred) {
    const item = models.find((m) => m.id === model.button.value);
    if (!item) {
      effort = picker('effort', '思考强度', {}, '');
      effort.button.disabled = true;
      select('.run').disabled = true;
      return;
    }
    const choices = Object.fromEntries(item.efforts.map((key) => [key, effortNames[key] || key]));
    const selected = item.efforts.includes(preferred)
      ? preferred
      : item.efforts.includes(item.defaultEffort)
        ? item.defaultEffort
        : item.efforts[0];
    effort = picker('effort', '思考强度', choices, selected);
    select('.run').disabled = submitting;
  }
  function setModel(preferred, level) {
    const names = Object.fromEntries(models.map((m) => [m.id, m.name]));
    model = picker('model', '模型', names, preferred, () => setEfforts(effort.button.value));
    setEfforts(level);
  }
  async function loadModels() {
    if (!latest || loadingModels || Date.now() - loadedModelsAt < 60_000) return;
    loadingModels = true;
    model.button.disabled = effort.button.disabled = select('.run').disabled = true;
    select('#modelNotice').hidden = true;
    try {
      const result = await request('/api/models');
      if (!result.models?.length) throw Error('模型列表为空');
      const preferred = model.button.value;
      const level = effort.button.value;
      if (openPicker && select('#codexOptions').contains(openPicker.root)) closePicker();
      models = result.models;
      loadedModelsAt = Date.now();
      setModel(models.some((m) => m.id === preferred) ? preferred : '', level);
    } catch {
      select('#modelNotice').hidden = false;
      // A server with only the default configuration can still queue a default search.
      if (!loadedModelsAt) select('.run').disabled = submitting;
    } finally {
      loadingModels = false;
    }
  }
  select('#retryModels').onclick = loadModels;
  const limits = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 1, i + 1 + ' 条']));
  const limit = picker('limit', '每个平台的素材数', limits, '10');
  function updateLength() {
    select('#length').textContent = keyword.value.length + ' / 160';
  }
  keyword.oninput = updateLength;
  form.addEventListener('input', () => message('#jobError'));
  function openForm() {
    message('#jobError');
    if (
      matchMedia('(max-width:770px)').matches &&
      document.documentElement.classList.contains('expanded')
    )
      select('#railToggle').click();
    if (activeSource && !keyword.value) keyword.value = search.value.trim().slice(0, 160);
    updateLength();
    drawer.showModal();
    showEngineOptions();
    select('#queueBody').scrollTop = 0;
    keyword.focus();
  }
  select('#newJob').onclick = select('#createJob').onclick = openForm;
  select('#queueClose').onclick = select('#cancelCreate').onclick = () => drawer.close();
  drawer.onclose = () => closePicker();
  drawer.onclick = (e) => {
    if (e.target === drawer) drawer.close();
  };
  function platformName(source) {
    const label = el('span', 'platformName');
    const icon = sources.get(source)?.querySelector('svg');
    if (icon) label.append(icon.cloneNode(true));
    label.append(latest.platforms[source] || source);
    return label;
  }
  function initControls() {
    sourceFilter = picker(
      'platformFilter',
      '搜索平台',
      { all: '全部平台', ...latest.platforms },
      'all',
      renderJobs,
    );
    for (const source of Object.keys(latest.platforms)) {
      const label = el('label'),
        input = el('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-label', latest.platforms[source]);
      input.name = 'source';
      input.value = source;
      input.defaultChecked = source === 'xhs';
      label.append(platformName(source), input);
      select('#platforms').append(label);
    }
    const defaults = latest.config;
    models = [
      {
        id: defaults.model,
        name: defaults.model === 'gpt-6.3-astra' ? 'GPT-6.3 Astra' : defaults.model,
        efforts: [defaults.effort],
      },
    ];
    setModel(defaults.model, defaults.effort);
    if (drawer.open) showEngineOptions();
  }
  async function request(path, method = 'GET', body) {
    const options =
      method === 'GET'
        ? {}
        : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) };
    const r = await fetch(path, options);
    if (!r.ok) throw Error((await r.json()).error || '操作失败');
    return r.json();
  }
  async function act(job, op, button) {
    if (
      op === 'delete' &&
      !confirm('删除任务「' + job.keyword + '」？正在进行的搜索将停止，已入库素材会保留。')
    )
      return;
    if (op === 'cancel' && !confirm('取消「' + job.keyword + '」的剩余搜索？已入库素材会保留。')) return;
    button.disabled = true;
    message('#queueError');
    try {
      const path = '/api/jobs/' + job.id;
      if (op === 'delete') await request(path, 'DELETE');
      else await request(path + '/' + op, 'POST');
    } catch (e) {
      message('#queueError', e.message);
      button.disabled = false;
    }
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submitting || !latest || select('.run').disabled) return;
    const platforms = [...form.querySelectorAll('[name=source]:checked')].map((i) => i.value);
    if (!keyword.value.trim()) {
      keyword.focus();
      return message('#jobError', '请填写业务关键词');
    }
    if (!platforms.length) return message('#jobError', '请至少开启一个搜索平台');
    message('#jobError');
    submitting = true;
    select('.run').disabled = true;
    try {
      await request('/api/jobs', 'POST', {
        keyword: keyword.value.trim(),
        sources: platforms,
        engine: engine.button.value,
        ...(loadedModelsAt ? { model: model.button.value, effort: effort.button.value } : {}),
        limit: Number(limit.button.value),
      });
      form.reset();
      limit.set('10');
      setModel(
        models.some((m) => m.id === latest.config.model) ? latest.config.model : '',
        latest.config.effort,
      );
      drawer.close();
      message('#queueError');
      clearFilters();
      if (location.hash !== '#queue') location.hash = 'queue';
      else window.scrollTo(0, 0);
    } catch (e) {
      message(
        drawer.open ? '#jobError' : location.hash === '#queue' ? '#queueError' : '#notice',
        e.message,
      );
    } finally {
      submitting = false;
      select('.run').disabled = !model.button.value;
    }
  };

  function results(job, part) {
    scope = { id: job.id, source: part.source, keyword: job.keyword, keys: new Set(part.results) };
    searches.delete(part.source);
    location.hash = part.source;
  }
  const tip = select('#jobTip');
  function hideTip() {
    tip.hidden = true;
  }
  function showTip(button) {
    const rect = button.getBoundingClientRect();
    tip.textContent = button.dataset.tip;
    tip.hidden = false;
    const x = rect.left + rect.width / 2 - tip.offsetWidth / 2;
    tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x)) + 'px';
    tip.style.top =
      (rect.top > tip.offsetHeight + 12 ? rect.top - tip.offsetHeight - 8 : rect.bottom + 8) + 'px';
  }
  function iconButton(label, action, cls, details = label) {
    const b = btn('', action, cls);
    b.setAttribute('aria-label', label);
    b.dataset.tip = details;
    if (details !== label) b.setAttribute('aria-description', details);
    b.onmouseenter = () => showTip(b);
    b.onfocus = () => {
      if (b.matches(':focus-visible')) showTip(b);
    };
    b.onmouseleave = b.onblur = b.onpointerdown = hideTip;
    return b;
  }
  window.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
  window.addEventListener('hashchange', hideTip);
  table.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideTip();
  });

  const actionPaths = {
    view: 'M2 12S5.5 5 12 5s10 7 10 7-3.5 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    interrupt: 'M8.5 8v8m7-8v8M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
    cancel: 'm9 9 6 6m0-6-6 6M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
    retry: 'M3 4v6h6M3.7 9a8.6 8.6 0 1 1 .4 7',
    delete:
      'M3.5 6.5h17M9 6.5V4.7c0-.94.76-1.7 1.7-1.7h2.6c.94 0 1.7.76 1.7 1.7v1.8M5.8 6.5l.85 12.4A2.25 2.25 0 0 0 8.9 21h6.2a2.25 2.25 0 0 0 2.25-2.1l.85-12.4M10 10.5v6.3m4-6.3v6.3',
  };
  function allResults(job) {
    const route = 'task/' + job.id;
    searches.delete(route);
    location.hash = route;
  }
  function actionsFor(job, count) {
    const actions = el('div', 'jobActions');
    function action(op, label) {
      const b = iconButton(
        label,
        (e) => (op === 'view' ? allResults(job) : act(job, op, e.currentTarget)),
        op,
      );
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', actionPaths[op]);
      svg.append(path);
      b.append(svg);
      actions.append(b);
    }
    if (count) action('view', '查看全部素材');
    if (job.status === 'running') action('interrupt', '打断');
    if (['queued', 'running', 'interrupted'].includes(job.status)) action('cancel', '取消');
    if (['interrupted', 'failed', 'partial', 'cancelled'].includes(job.status)) action('retry', '重试');
    action('delete', '删除');
    return actions;
  }
  function platformCell(job) {
    const cell = el('td');
    const icons = el('div', 'jobPlatforms');
    for (const p of job.parts) {
      const name = latest.platforms[p.source];
      const info = [
        name + ' · ' + p.results.length + ' / ' + (p.limit ?? job.limit) + ' 条 · ' + p.images + ' 张图',
        p.stage,
      ];
      if (p.queries.length) info.push('已查 ' + p.seen + ' 条候选 · ' + p.queries.join('、'));
      const b = iconButton(
        p.results.length ? '查看' + name + '素材' : name + ' · ' + status[p.status],
        () => {
          if (p.results.length) results(job, p);
          else showTip(b);
        },
        'platformButton',
        info.join('\n'),
      );
      b.dataset.platform = p.source;
      b.dataset.status = p.status;
      if (!p.results.length) b.setAttribute('aria-disabled', 'true');
      const logo = sources.get(p.source).querySelector('.railIcon img').cloneNode();
      b.append(logo);
      icons.append(b);
    }
    cell.append(icons);
    return cell;
  }
  function sampleImages(parts) {
    // Visit each platform once per round. Prefer distinct covers before using other slides.
    const groups = parts.map((p) => p.results.map((key) => noteByKey.get(key)).filter(Boolean));
    const picked = new Map();
    const target = Math.max(4, groups.length);
    const covers = groups.map((group) => group.map((note) => ({ url: note.images[0], note })));
    const slides = groups.map((group) =>
      group.flatMap((note) => note.images.slice(1).map((url) => ({ url, note }))),
    );
    function pick(pool) {
      while (pool.length && picked.has(pool[0].url)) pool.shift();
      const photo = pool.shift();
      if (photo) picked.set(photo.url, photo.note);
      return !!photo;
    }
    for (const [i, pool] of covers.entries()) {
      if (!pick(pool)) pick(slides[i]);
    }
    for (const pools of [covers, slides]) {
      while (picked.size < target && pools.some((pool) => pool.length)) {
        for (const pool of pools) {
          if (picked.size >= target) break;
          pick(pool);
        }
      }
    }
    return picked;
  }
  function samplesCell(job, count) {
    const cell = el('td', 'sampleCell');
    const picked = sampleImages(job.parts);
    if (!picked.size) {
      cell.append(el('span', 'noSamples', count ? '加载中…' : '—'));
      return cell;
    }
    const deck = btn('', () => allResults(job), 'viewResults sampleDeck');
    deck.setAttribute('aria-label', '查看全部 ' + count + ' 条素材');
    for (const [url, note] of picked) {
      const img = el('img');
      img.loading = 'lazy';
      img.src = url;
      img.alt = '';
      img.dataset.platform = note.source;
      if (url === note.images[0] && note.coverY != null)
        img.style.objectPosition = '50% ' + note.coverY + '%';
      deck.append(img);
    }
    cell.append(deck);
    return cell;
  }
  function stateCell(job) {
    const cell = el('td', 'jobStage');
    cell.append(el('span', 'jobState', status[job.status]));
    const current =
      job.parts.find((p) => p.status === 'running') ??
      job.parts.find((p) => p.status === 'failed' || p.status === 'partial') ??
      job.parts.find((p) => p.status === job.status);
    if (current && !['completed', 'cancelled', 'interrupted'].includes(job.status)) {
      const detail = el('div', 'jobMeta stageTitle', current.stage);
      detail.title = current.stage;
      cell.append(detail);
      if (current.queries.length) {
        const text = '已查 ' + current.seen + ' 条候选 · ' + current.queries.join('、');
        const queries = el('div', 'jobMeta queryList', text);
        queries.title = text;
        cell.append(queries);
      }
    }
    return cell;
  }
  function progressCell(job, count) {
    const cell = el('td', 'jobProgress');
    const target = job.parts.reduce((sum, p) => sum + (p.limit ?? job.limit), 0);
    const images = job.parts.reduce((sum, p) => sum + p.images, 0);
    const numbers = el('div', 'progressNumbers');
    numbers.append(el('strong', '', count), ' / ' + target + ' 条', el('span', '', images + ' 张图'));
    const track = el('progress');
    track.max = target;
    track.value = count;
    track.setAttribute('aria-label', '任务素材进度');
    cell.append(numbers, track);
    return cell;
  }
  function jobNode(job) {
    const group = el('tbody', 'job');
    group.dataset.job = job.id;
    group.dataset.status = job.status;
    const date = new Date(job.created).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      ...(!job.imported && { hour: '2-digit', minute: '2-digit' }),
      hour12: false,
    });
    const title = el('th', 'jobTitle');
    title.scope = 'row';
    const count = job.parts.reduce((sum, p) => sum + p.results.length, 0);
    const info =
      date +
      (job.imported ? ' · 历史导入' : '') +
      (job.attempt > 1 ? ' · 第 ' + job.attempt + ' 次' : '');
    const keyword = el('strong', '', job.keyword);
    keyword.title = job.keyword;
    title.append(keyword, el('div', 'jobMeta', info));
    const row = el('tr');
    const actions = el('td');
    actions.append(actionsFor(job, count));
    row.append(
      title,
      samplesCell(job, count),
      platformCell(job),
      stateCell(job),
      progressCell(job, count),
      actions,
    );
    group.append(row);
    return group;
  }
  function renderJobs() {
    if (!latest) return;
    const state = stateFilter.button.value;
    const source = sourceFilter.button.value;
    const filtered = state !== 'all' || source !== 'all';
    select('#clearFilters').hidden = !filtered;
    const count = latest.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length;
    message('#pending', count ? String(count) : '');
    const groups = [];
    for (const job of latest.jobs) {
      if (state !== 'all' && job.status !== state) continue;
      if (source !== 'all' && !job.parts.some((p) => p.source === source)) continue;
      groups.push(jobNode(job));
    }
    select('#jobCount').textContent = '共 ' + groups.length + ' 个任务';
    hideTip();
    table.replaceChildren(table.tHead, ...groups);
    select('#noJobs').hidden = !!groups.length;
    select('#noJobs p').textContent = filtered ? '没有符合筛选条件的任务' : '暂无搜索任务';
  }
  function setScope() {
    if (!scope) return;
    if (scope.originId) {
      scope.keys = new Set(
        notes
          .filter((n) => n.origins?.some((o) => (o.batchId ?? o.id) === scope.originId))
          .map((n) => n.key),
      );
      render();
      return;
    }
    const job = taskById(scope.id);
    if (scope.source.startsWith('task/')) {
      if (!job) location.hash = 'queue';
      else {
        scope.keys = new Set(job.parts.flatMap((p) => p.results));
        render();
      }
      return;
    }
    const p = job?.parts.find((p) => p.source === scope.source);
    if (p) scope.keys = new Set(p.results);
    else scope = null;
    render();
  }
  async function sync() {
    if (loading) {
      changed = true;
      return;
    }
    if (loaded === latest.version) return;
    loading = true;
    try {
      const r = await request('/api/notes');
      notes = r.notes;
      noteByKey = new Map(notes.map((note) => [note.key, note]));
      loaded = r.version;
      renderJobs();
      materialEditor.refresh();
      if (scope?.originId) setScope();
      if (location.hash !== '#queue') showSource(!!activeSource);
      message('#notice');
    } catch {
      message('#notice', '暂时无法读取素材，正在重连…');
      setTimeout(sync, 4000);
    } finally {
      loading = false;
      if (changed) {
        changed = false;
        sync();
      }
    }
  }
  materialEditor = createMaterialEditor({
    request,
    jobs: () => latest?.jobs ?? [],
    locateJob(id) {
      clearFilters();
      window.addEventListener(
        'hashchange',
        () => {
          const row = [...table.tBodies].find((n) => n.dataset.job === id);
          if (!row) return;
          row.tabIndex = -1;
          row.focus({ preventScroll: true });
          row.scrollIntoView({ block: 'center' });
        },
        { once: true },
      );
      location.hash = 'queue';
    },
  });
  if (location.hash === '#queue') showSource();
  const events = new EventSource('/api/events');
  events.onmessage = (e) => {
    const initial = !latest;
    const previousJobs = latest?.jobs;
    latest = JSON.parse(e.data);
    if (initial) initControls();
    conn.textContent = '实时同步';
    conn.className = 'live';
    message('#notice');
    renderJobs();
    if (!initial && previousJobs.some((job, i) => latest.jobs[i]?.id !== job.id))
      materialEditor.refreshJobs();
    setScope();
    sync();
  };
  events.onerror = () => {
    conn.textContent = '正在重连';
    conn.className = '';
    message('#notice', '共享服务连接中断，正在重连…');
  };
})();
