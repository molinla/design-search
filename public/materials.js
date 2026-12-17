'use strict';

function createMaterialEditor({ request, jobs, locateJob }) {
  const dialog = select('#materialDialog');
  const form = select('#materialForm');
  const input = select('#tagInput');
  const save = select('#saveMaterial');
  const remove = select('#removeNote');
  const error = select('#materialError');
  let note,
    draft,
    deleting,
    pending = false,
    toastTimer;

  function button(label, action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = action;
    return b;
  }
  function warn(text = '') {
    error.hidden = !text;
    error.textContent = text;
  }
  function toast(text) {
    const box = select('#materialNotice');
    box.textContent = text;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (box.hidden = true), 2300);
  }
  function leavePreview() {
    if (lightbox.open) lightbox.close();
    if (viewer.open) viewer.close();
  }
  function showRelated(origin) {
    dialog.close();
    leavePreview();
    const originId = origin.batchId ?? origin.id;
    scope = {
      originId,
      source: note.source,
      keyword: origin.keyword,
      keys: new Set(
        notes.filter((n) => n.origins?.some((o) => (o.batchId ?? o.id) === originId)).map((n) => n.key),
      ),
    };
    topic = '全部';
    search.value = '';
    if (activeSource !== note.source) {
      searches.delete(note.source);
      location.hash = note.source;
      return;
    }
    updateSearch();
  }
  function renderOrigins(origins = []) {
    const list = select('#origins');
    list.replaceChildren();
    if (!origins.length) list.textContent = '没有可追溯的原始任务';
    for (const [index, origin] of origins.entries()) {
      const row = document.createElement('section');
      const meta = document.createElement('div');
      const label = document.createElement('span');
      const job = jobs().find((j) => j.id === origin.id);
      const time = origin.created
        ? new Date(origin.created).toLocaleString('zh-CN', { hour12: false })
        : '';
      label.textContent =
        (index === 0 ? '首次收录' : '再次匹配') +
        (origin.batch ? ' · 历史导入 · ' + origin.batch : ' · ' + time + (job ? '' : ' · 任务已删除'));
      meta.append(label);
      if (origin.batch || !job) meta.append(button('同批素材', () => showRelated(origin)));
      if (job) {
        meta.append(
          button('定位任务', () => {
            dialog.close();
            leavePreview();
            locateJob(origin.id);
          }),
        );
      }
      const keyword = document.createElement('p');
      keyword.textContent = origin.keyword;
      row.append(meta, keyword);
      if (origin.brief) {
        const brief = document.createElement('small');
        brief.textContent = origin.brief;
        row.append(brief);
      }
      list.append(row);
    }
  }
  function renderTags() {
    const tags = draft.map((tag) => {
      const chip = button(tag, () => {
        draft = draft.filter((t) => t !== tag);
        warn();
        renderTags();
        input.focus();
      });
      chip.setAttribute('aria-label', '移除标签 ' + tag);
      return chip;
    });
    select('#tagList').replaceChildren(...tags);
    const counts = new Map();
    for (const n of notes) for (const tag of n.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    const suggestions = [...counts.keys()]
      .filter((t) => !draft.includes(t))
      .sort((a, b) => counts.get(b) - counts.get(a))
      .slice(0, 5);
    select('#suggestTags').replaceChildren(...suggestions.map((tag) => button(tag, () => addTag(tag))));
    updateButtons();
  }
  function updateButtons() {
    const value = input.value.trim();
    select('#addTag').disabled = pending || !value;
    save.disabled =
      pending || (!deleting && !value && JSON.stringify(note.tags) === JSON.stringify(draft));
  }
  function addTag(value) {
    const tag = value.trim().replace(/^#+/, '').trim();
    if (!tag || tag === '全部' || tag.length > 20) {
      warn('请输入 1 至 20 个字符，不能使用“全部”');
      return false;
    }
    if (!draft.includes(tag)) {
      if (draft.length >= 12) {
        warn('最多添加 12 个标签');
        return false;
      }
      draft.push(tag);
    }
    if (value === input.value) input.value = '';
    warn();
    renderTags();
    input.focus();
    return true;
  }
  function mode(confirm) {
    deleting = confirm;
    warn();
    select('#materialBody').hidden = confirm;
    select('#deleteWarning').hidden = !confirm;
    remove.hidden = confirm;
    save.textContent = confirm ? '确认删除' : '保存标签';
    updateButtons();
    if (confirm) select('#cancelMaterial').focus();
  }
  function open(key) {
    if (pending) return;
    note = notes.find((n) => n.key === key);
    if (!note) return toast('素材已被删除');
    draft = [...note.tags];
    select('#materialCover').src = note.images[0];
    select('#materialName').textContent = note.title;
    renderOrigins(note.origins);
    input.value = '';
    mode(false);
    renderTags();
    dialog.showModal();
    select('#materialBody').scrollTop = 0;
    select('#origins').scrollTop = 0;
  }
  function refresh() {
    if (viewer.open && current && !notes.some((n) => n.key === current.key)) leavePreview();
    if (!dialog.open || pending) return;
    const latest = notes.find((n) => n.key === note.key);
    if (!latest) {
      dialog.close();
      toast('这条素材已被删除');
      return;
    }
    renderOrigins(latest.origins);
    if (JSON.stringify(latest.tags) !== JSON.stringify(note.tags))
      warn('标签已被其他人修改，请重新打开后编辑');
  }
  function refreshJobs() {
    if (!dialog.open || pending || deleting) return;
    const latest = notes.find((n) => n.key === note.key);
    if (latest) renderOrigins(latest.origins);
  }
  input.oninput = () => {
    warn();
    updateButtons();
  };
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      if (input.value.trim()) addTag(input.value);
    }
  };
  select('#addTag').onclick = () => addTag(input.value);
  remove.onclick = () => mode(true);
  select('#materialClose').onclick = () => dialog.close();
  select('#cancelMaterial').onclick = () => (deleting ? mode(false) : dialog.close());
  dialog.onclick = (event) => {
    if (event.target === dialog && !pending) dialog.close();
  };
  dialog.oncancel = (event) => {
    if (pending || deleting) event.preventDefault();
    if (!pending && deleting) mode(false);
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (pending) return;
    if (!deleting && input.value.trim() && !addTag(input.value)) return;
    if (save.disabled) return;
    pending = true;
    form.inert = true;
    warn();
    try {
      const url = '/api/notes/' + encodeURIComponent(note.key);
      if (deleting) await request(url, 'DELETE');
      else await request(url, 'PATCH', { tags: draft, previous: note.tags });
      dialog.close();
      if (deleting) leavePreview();
      toast(deleting ? '已从共享图库删除' : '标签已保存');
    } catch (e) {
      warn(e.message);
    } finally {
      pending = false;
      form.inert = false;
      updateButtons();
    }
  };
  return { open, refresh, refreshJobs };
}
