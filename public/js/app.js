

import { t, getLang, toggleLang, onLangChange, applyStatic, formatDate } from './i18n.js';

const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const state = { jobs: new Map(), types: new Set() };

const VIEW_KEYS = ['documents', 'profiles', 'matching', 'positions', 'insights'];
let currentView = 'documents';

const VIEW_ACTION = {
  documents: { id: 'actUpload', label: 'act.upload', kind: 'primary' },
  profiles: { id: 'actRebuild', label: 'talent.rebuild', kind: 'primary' },
  matching: null,
  positions: { id: 'actRecalc', label: 'pos.recalcAll', kind: 'ghost' },
  insights: { id: 'actReload', label: 'jobs.refresh', kind: 'ghost' },
};

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const label = (k) => String(k || '').replace(/_/g, ' ');

const when = formatDate;

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('is-error', isError);
  el.classList.add('is-up');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-up'), 4200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    throw new Error(payload.error || `Richiesta fallita (${response.status})`);
  }
  return payload;
}

const skeleton = (n = 3) => Array.from({ length: n },
  () => '<div class="skeleton"><span></span><span></span><span></span></div>').join('');

const empty = (text) => `<p class="empty">${esc(text)}</p>`;
const humanSize = (bytes) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return u === 0 ? `${Math.round(v)} B` : `${v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)} ${units[u]}`;
};

function highlight(text, terms) {
  let html = esc(text);
  for (const term of terms.filter((x) => x && x.length > 2)) {
    const safe = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(`(${safe})`, 'gi'), '<mark>$1</mark>');
  }
  return html;
}

const tier = (score) => (score >= 55 ? 'strong' : score >= 35 ? 'partial' : 'weak');

function ring(score) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const offset = c - (Math.max(0, Math.min(100, score)) / 100) * c;
  return `<div class="ring ring--${tier(score)}">
    <svg viewBox="0 0 62 62">
      <circle class="ring__track" cx="31" cy="31" r="${r}" fill="none" stroke-width="5"/>
      <circle class="ring__fill" cx="31" cy="31" r="${r}" fill="none" stroke-width="5"
              stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"/>
    </svg>
    <span class="ring__num">${score}</span>
  </div>`;
}

function bars(entries, scale = 1) {
  if (!entries?.length) return '';
  const max = Math.max(...entries.map((e) => Math.abs(e.amount)), 0.001);
  const rows = entries.slice(0, 8).map((e) => {
    const width = (Math.abs(e.amount) / max) * 100;
    const negative = e.amount < 0;
    return `<div class="bar">
      <div>
        <div class="bar__label">${esc(e.label)}</div>
        <div class="bar__track"><span class="bar__fill${negative ? ' is-neg' : ''}" style="width:${width.toFixed(0)}%"></span></div>
      </div>
      <span class="bar__val">${e.amount > 0 ? '+' : ''}${(e.amount * scale).toFixed(scale === 1 ? 3 : 0)}</span>
    </div>`;
  }).join('');
  return `<details class="explain"><summary>${t('factor.details')}</summary><div class="bars">${rows}</div></details>`;
}

function showView(view) {
  currentView = view;
  $$('.nav__item').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.dataset.view === view));
  $('#viewTitle').textContent = t(`view.${view}.title`);
  $('#viewLede').textContent = t(`view.${view}.lede`);
  paintHeadAction(view);
}

function paintHeadAction(view) {
  const slot = $('#headActions');
  const action = VIEW_ACTION[view];
  slot.innerHTML = action
    ? `<button class="btn btn--${action.kind}" id="${action.id}">${esc(t(action.label))}</button>`
    : '';
  if (!action) return;

  const handlers = {
    actUpload: () => $('#fileInput').click(),
    actRebuild: rebuildProfiles,
    actRecalc: recalcAllPositions,
    actReload: loadAnalytics,
  };
  $(`#${action.id}`).addEventListener('click', handlers[action.id]);
}

$$('.nav__item').forEach((button) => {
  button.addEventListener('click', () => {
    const view = button.dataset.view;
    showView(view);
    if (view === 'documents') loadDocuments();
    if (view === 'profiles') loadProfiles();
    if (view === 'positions') loadPositions();
    if (view === 'insights') loadAnalytics();
  });
});

function paintLangSwitch() {
  const lang = getLang();
  $$('#langSwitch [data-lang]').forEach((el) => el.classList.toggle('is-on', el.dataset.lang === lang));
}

$('#langSwitch').addEventListener('click', toggleLang);

onLangChange(() => {
  paintLangSwitch();
  showView(currentView);
  renderJobs();
  paintConnection();
  if (currentView === 'documents') loadDocuments();
  if (currentView === 'profiles' && profileCache.length) paintProfiles();
});

const dropzone = $('#dropzone');
const fileInput = $('#fileInput');

dropzone.addEventListener('click', () => fileInput.click());

['dragenter', 'dragover'].forEach((e) => dropzone.addEventListener(e, (ev) => {
  ev.preventDefault(); dropzone.classList.add('is-hot');
}));
['dragleave', 'drop'].forEach((e) => dropzone.addEventListener(e, (ev) => {
  ev.preventDefault(); dropzone.classList.remove('is-hot');
}));

dropzone.addEventListener('drop', (e) => uploadFiles([...e.dataTransfer.files]));
fileInput.addEventListener('change', () => { uploadFiles([...fileInput.files]); fileInput.value = ''; });

async function uploadFiles(files) {
  if (!files.length) return;
  const form = new FormData();
  files.forEach((f) => form.append('files', f));

  try {
    const result = await api('/api/upload_multiple', { method: 'POST', body: form });
    toast(t('jobs.queued', result.queued));
    result.jobs.forEach((j) => state.jobs.set(j.job_id, {
      id: j.job_id, file_name: j.file_name, status: 'queued', phase: 'In coda', progress: 0,
    }));
    renderJobs();
  } catch (err) { toast(err.message, true); }
}

const STATUS_KIND = {
  queued: 'neutral', processing: 'info', completed: 'ok', error: 'err', cancelled: 'neutral',
};

const phaseLabel = (job) => (job.phase_key ? t(`phase.${job.phase_key}`) : (job.phase || '—'));

function renderJobs() {
  const list = $('#jobList');
  const jobs = [...state.jobs.values()].sort((a, b) => b.id - a.id);

  if (!jobs.length) {
    list.innerHTML = empty(t('jobs.empty'));
    return;
  }

  list.innerHTML = jobs.map((job) => {
    const kind = STATUS_KIND[job.status] || 'neutral';
    const text = t(`status.${job.status}`);
    const done = job.status === 'completed';
    const failed = job.status === 'error';
    return `<div class="item">
      <div class="item__body">
        <div class="item__title">${esc(job.file_name)}</div>
        <div class="item__meta">${esc(phaseLabel(job))}${failed && job.error_message ? ` · ${esc(job.error_message.slice(0, 110))}` : ''}</div>
        <div class="progress">
          <span class="progress__bar${done ? ' is-done' : failed ? ' is-error' : ''}"
                style="width:${done || failed ? 100 : (job.progress || 0)}%"></span>
        </div>
      </div>
      <div class="item__aside">
        <span class="badge badge--${kind}">${text}</span>
        ${['queued', 'processing'].includes(job.status)
          ? `<button class="btn-link btn-link--muted" data-cancel="${job.id}">${t('jobs.cancel')}</button>` : ''}
        ${failed ? `<button class="btn-link" data-retry="${job.id}">${t('jobs.retry')}</button>` : ''}
      </div>
    </div>`;
  }).join('');

  $$('[data-cancel]', list).forEach((b) => b.addEventListener('click', () => act(`/api/jobs/${b.dataset.cancel}/cancel`, t('jobs.cancelled'))));
  $$('[data-retry]', list).forEach((b) => b.addEventListener('click', () => act(`/api/jobs/${b.dataset.retry}/retry`, t('jobs.retried'))));
}

async function act(path, message) {
  try { await api(path, { method: 'POST' }); toast(message); }
  catch (err) { toast(err.message, true); }
}

async function loadJobs() {
  $('#jobList').innerHTML = skeleton(2);
  try {
    const { jobs } = await api('/api/jobs?limit=40');
    state.jobs.clear();
    jobs.forEach((j) => state.jobs.set(j.id, j));
    renderJobs();
  } catch (err) { $('#jobList').innerHTML = empty(err.message); }
}

$('#refreshJobs').addEventListener('click', loadJobs);

const PAGE_SIZE = 25;
let documentPage = 0;
let documentTotal = 0;

async function loadDocuments({ page = documentPage } = {}) {
  const list = $('#documentList');
  documentPage = Math.max(0, page);
  list.innerHTML = `<tr><td colspan="8" style="padding:24px;text-align:center;color:var(--slate-400)">…</td></tr>`;

  const params = new URLSearchParams();
  const tipo = $('#typeFilter').value;
  const q = $('#nameFilter').value.trim();
  if (tipo) params.set('tipo', tipo);
  if (q) params.set('q', q);
  params.set('limit', PAGE_SIZE);
  params.set('offset', documentPage * PAGE_SIZE);

  try {
    const { documents, total } = await api(`/api/documents?${params}`);
    documentTotal = total;
    documents.forEach((d) => d.tipo_documento && state.types.add(d.tipo_documento));
    syncTypeFilter();

    if (!documents.length && documentPage > 0) {
      return loadDocuments({ page: 0 });
    }

    if (!documents.length) {
      list.innerHTML = `<tr><td colspan="8" style="padding:24px;text-align:center;color:var(--slate-400)">${esc(t('docs.empty'))}</td></tr>`;
      renderPagination(0);
      return;
    }

    list.innerHTML = documents.map((doc) => {
      const ext = (doc.extension || '').toUpperCase();
      const missing = doc.has_file === false;
      const extKind = ['DOCX', 'DOC'].includes(ext) ? 'doc'
        : ['JPG', 'JPEG', 'PNG', 'WEBP', 'TIFF', 'TIF', 'BMP'].includes(ext) ? 'img' : 'pdf';
      return `<tr data-doc="${doc.id}" class="item--click">
        <td class="mono" style="color:var(--slate-500)">${doc.id}</td>
        <td><b style="color:var(--blue-600)">${esc(doc.tipo_documento || 'generico')}</b></td>
        <td class="nm" title="${esc(doc.file_name)}">${esc(doc.file_name || '—')}</td>
        <td>${ext ? `<span class="docext docext--${extKind}">${esc(ext)}</span>` : '—'}</td>
        <td class="mono" style="text-align:right${missing ? ';color:var(--slate-300)' : ''}">${humanSize(doc.size_bytes)}</td>
        <td class="mono" style="color:var(--slate-500)">${when(doc.data_creazione)}</td>
        <td style="text-align:center">
          <button class="docicon" data-view="${doc.id}" ${missing ? 'disabled' : ''}
            title="${missing ? 'File non disponibile' : t('docs.original')}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
          </button>
        </td>
        <td style="text-align:right">
          <button class="docicon docicon--danger" data-del="${doc.id}" title="${t('docs.delete')}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
          </button>
        </td>
      </tr>`;
    }).join('');

    $$('[data-stat="documents"]').forEach((el) => { el.textContent = total; });
    renderPagination(total);

    $$('[data-doc]', list).forEach((el) => el.addEventListener('click', (ev) => {

      if (ev.target.closest('a, button')) return;
      openDocument(Number(el.dataset.doc));
    }));

    $$('[data-view]', list).forEach((b) => b.addEventListener('click',
      () => window.open(`/api/documents/${b.dataset.view}/file`, '_blank', 'noopener')));

    $$('[data-del]', list).forEach((b) => b.addEventListener('click', async () => {
      const doc = documents.find((d) => d.id === Number(b.dataset.del));
      if (!confirm(t('docs.deleteConfirm', doc ? doc.file_name : b.dataset.del))) return;
      try {
        await api(`/api/documents/${b.dataset.del}`, { method: 'DELETE' });
        toast(t('docs.deleted'));
        loadDocuments();
        loadStats();
      } catch (err) { toast(err.message, true); }
    }));
  } catch (err) { list.innerHTML = empty(err.message); renderPagination(0); }
}

function renderPagination(total) {
  const box = $('#docPager');
  if (!box) return;

  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) { box.innerHTML = ''; return; }

  const from = documentPage * PAGE_SIZE + 1;
  const to = Math.min(total, (documentPage + 1) * PAGE_SIZE);

  box.innerHTML = `
    <button class="btn btn--ghost btn--sm" id="pagePrev" ${documentPage === 0 ? 'disabled' : ''}>${t('page.prev')}</button>
    <span class="item__meta mono">${t('page.range', from, to, total)}</span>
    <button class="btn btn--ghost btn--sm" id="pageNext" ${documentPage + 1 >= pages ? 'disabled' : ''}>${t('page.next')}</button>`;

  $('#pagePrev')?.addEventListener('click', () => loadDocuments({ page: documentPage - 1 }));
  $('#pageNext')?.addEventListener('click', () => loadDocuments({ page: documentPage + 1 }));
}

function syncTypeFilter() {
  const select = $('#typeFilter');
  const current = select.value;
  select.innerHTML = [`<option value="">${t('docs.alltypes')}</option>`,
    ...[...state.types].sort().map((type) => `<option value="${esc(type)}">${esc(type)}</option>`)].join('');
  select.value = current;
}

$('#applyFilter').addEventListener('click', () => loadDocuments({ page: 0 }));
$('#nameFilter').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadDocuments({ page: 0 }); } });
$('#typeFilter').addEventListener('change', () => loadDocuments({ page: 0 }));

async function openDocument(id) {
  const drawer = $('#drawer');

  drawer.innerHTML = `
    <div class="drawer__head">
      <div style="flex:1"><h2 style="font-size:1.1rem">${t('docs.detail')}</h2></div>
      <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button>
    </div>
    <div class="drawer__sec">${skeleton(3)}</div>`;

  $('#scrim').classList.add('on');
  document.body.style.overflow = 'hidden';
  $('#drawerClose').addEventListener('click', closeInsights);

  try {
    const { document: doc } = await api(`/api/documents/${id}`);
    drawer.innerHTML = renderDocument(doc);
    wireDocumentDrawer(doc);
  } catch (err) {
    drawer.innerHTML = `
      <div class="drawer__head"><div style="flex:1"><h2 style="font-size:1.1rem">${t('docs.detail')}</h2></div>
        <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button></div>
      <div class="drawer__sec"><p class="item__meta">${esc(err.message)}</p></div>`;
    $('#drawerClose').addEventListener('click', closeInsights);
  }
}

function renderDocument(doc) {
  const fields = doc.fields || {};
  const keys = Object.keys(fields).sort();
  const canonical = new Set(Object.keys(doc.campi_canonici || {}));

  const rows = keys.length ? keys.map((key) => `
    <div class="fieldrow">
      <label class="fieldrow__k" for="f_${esc(key)}">${esc(label(key))}${
        canonical.has(key) ? ` <span class="chip chip--key">${t('docs.canonical')}</span>` : ''}</label>
      <input class="fieldrow__v" id="f_${esc(key)}" data-field="${esc(key)}"
             value="${esc(fields[key])}" maxlength="255">
    </div>`).join('') : `<p class="item__meta">${t('docs.noFields')}</p>`;

  const ocr = (doc.ocr_text || '').slice(0, 4000);

  return `
  <div class="drawer__head">
    <div style="flex:1">
      <h2 style="font-size:1.1rem">${esc(doc.file_name)}</h2>
      <p class="item__meta">${esc(doc.tipo_documento || 'generico')} · ${when(doc.data_creazione)}</p>
    </div>
    <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('docs.fieldsTitle')}</span>
      <span class="mono" style="font-size:.72rem">${keys.length}</span></div>
    <p class="item__meta" style="margin-bottom:11px">${t('docs.editHint')}</p>
    <div id="docFields">${rows}</div>
    <div class="row-actions">
      <button class="btn btn--primary btn--sm" id="docSave">${t('docs.save')}</button>
      <button class="btn btn--ghost btn--sm" id="docAddField">${t('docs.addField')}</button>
    </div>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('docs.actions')}</span></div>
    <div class="row-actions">
      <a class="btn btn--ghost btn--sm" href="/api/documents/${doc.id}/word">${t('common.word')}</a>
      <a class="btn btn--ghost btn--sm" href="/api/documents/${doc.id}/file">${t('docs.original')}</a>
      <button class="btn btn--ghost btn--sm" id="docReprocess">${t('docs.reprocess')}</button>
      <button class="btn btn--ghost btn--sm" id="docDelete" style="color:var(--red)">${t('docs.delete')}</button>
    </div>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('docs.ocr')}</span></div>
    <pre class="ocr">${esc(ocr) || `<i>${t('docs.noOcr')}</i>`}</pre>
  </div>`;
}

function wireDocumentDrawer(doc) {
  $('#drawerClose').addEventListener('click', closeInsights);

  $('#docAddField').addEventListener('click', () => {
    const name = prompt(t('docs.newFieldName'));
    if (!name) return;
    const key = normalize(name).replace(/\s+/g, '_');
    if (!key || $(`[data-field="${key}"]`)) return;
    $('#docFields').insertAdjacentHTML('beforeend', `
      <div class="fieldrow">
        <label class="fieldrow__k" for="f_${esc(key)}">${esc(label(key))}</label>
        <input class="fieldrow__v" id="f_${esc(key)}" data-field="${esc(key)}" value="" maxlength="255">
      </div>`);
    $(`[data-field="${key}"]`).focus();
  });

  $('#docSave').addEventListener('click', async (e) => {
    e.target.disabled = true;

    const fields = {};
    $$('[data-field]').forEach((input) => { fields[input.dataset.field] = input.value; });

    try {
      await api(`/api/documents/${doc.id}/fields`, {
        method: 'POST', body: JSON.stringify({ fields }),
      });
      toast(t('docs.saved'));
      await loadDocuments();
      await openDocument(doc.id);
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });

  $('#docReprocess').addEventListener('click', async (e) => {
    if (!confirm(t('docs.reprocessConfirm'))) return;
    e.target.disabled = true;
    try {
      await api(`/api/documents/${doc.id}/reprocess`, { method: 'POST' });
      toast(t('docs.reprocessing'));
      closeInsights();
      await loadJobs();
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });

  $('#docDelete').addEventListener('click', async (e) => {
    if (!confirm(t('docs.deleteConfirm', doc.file_name))) return;
    e.target.disabled = true;
    try {
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
      toast(t('docs.deleted'));
      closeInsights();
      await loadDocuments();
      await loadStats();
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });
}

$$('.sugg').forEach((b) => b.addEventListener('click', () => {
  $('#searchInput').value = b.textContent;
  $('#searchForm').requestSubmit();
}));

$('#searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = $('#searchInput').value.trim();
  if (!query) return;

  const list = $('#searchList');
  list.innerHTML = skeleton(3);
  $('#searchPlan').hidden = true;

  try {
    const { parsedQuery, results, took_ms: took } = await api(
      `/api/search?query=${encodeURIComponent(query)}&top_k=20`);

    renderPlan(parsedQuery, results.length, took);

    if (!results.length) {
      list.innerHTML = empty(t('search.empty'));
      return;
    }

    const terms = [parsedQuery.persona, ...(parsedQuery.keywords || [])].filter(Boolean);

    list.innerHTML = results.map((r) => {

      const score = Math.min(100, Math.round(r.score * 100));
      return `<div class="item">
        <div class="item__body">
          <div class="item__title">${esc(r.file_name)}</div>
          <div class="item__meta">
            ${esc(r.tipo_documento || 'generico')} · ${when(r.data_creazione)}
            ${r.matched_person ? ` · <b>${t('search.personFound')}</b>` : ''}${r.matched_field ? ` · <b>${t('search.filterMet')}</b>` : ''}
          </div>
          ${r.snippet ? `<div class="item__snippet">${highlight(r.snippet, terms)}</div>` : ''}
          ${bars(r.explain, 100)}
        </div>
        <div class="item__aside">
          <span class="scorepill scorepill--${tier(score)}">${score}</span>
          <a class="btn-link" href="/api/documents/${r.document_id}/word">${t('common.word')}</a>
        </div>
      </div>`;
    }).join('');
  } catch (err) { list.innerHTML = empty(err.message); }
});

function renderPlan(parsed, count, took) {
  const groups = [];
  const push = (key, value) => value && groups.push(
    `<div class="interp__group"><span class="interp__key">${key}</span><span class="interp__val">${value}</span></div>`);

  push(t('interp.tipo'), parsed.tipo_documento ? `<span class="chip chip--key">${esc(parsed.tipo_documento)}</span>` : '');
  push(t('interp.persona'), parsed.persona ? esc(parsed.persona) : '');
  push(t('interp.file'), parsed.nome_file ? esc(parsed.nome_file) : '');
  push(t('interp.filtro'), parsed.campo_target
    ? `<span class="mono">${esc(parsed.campo_target)} ${esc(parsed.operatore || '=')} ${esc(parsed.valore_target ?? `${parsed.data_da} → ${parsed.data_a}`)}</span>`
    : '');
  push(t('interp.esclusi'), (parsed.exclude_tipo_documento || []).map((x) => `<span class="chip chip--miss">${esc(x)}</span>`).join(''));
  push(t('interp.keywords'), (parsed.keywords || []).map((k) => `<span class="chip">${esc(k)}</span>`).join(''));
  push(t('interp.esito'), `<span class="mono">${esc(t('interp.result', count, took, Math.round((parsed.confidence || 0) * 100)))}</span>`);

  const plan = $('#searchPlan');
  plan.innerHTML = groups.join('');
  plan.hidden = false;
}

function summaryText(result) {
  const s = result.summary_key;
  if (!s?.key) return result.summary || '';
  if (s.key === 'must_missing') return t('sum.must_missing', (s.missing || []).join(', '));
  if (s.key === 'partial') return t('sum.partial', (s.matched || []).join(', '), (s.missing || []).join(', '));
  return t(`sum.${s.key}`);
}

$('#runMatch').addEventListener('click', async () => {
  const jobDescription = $('#jobInput').value.trim();
  if (!jobDescription) return toast(t('talent.noJob'), true);

  const button = $('#runMatch');
  const list = $('#matchList');
  button.disabled = true;
  list.innerHTML = skeleton(3);

  try {
    const { requirements, results } = await api('/api/match', {
      method: 'POST', body: JSON.stringify({ job_description: jobDescription }),
    });

    renderRequirements(requirements);
    openPositions = [{
      id: null,
      title: requirements.role_title || 'Posizione corrente',
      description: jobDescription,
      skills: requirements.skills,
      must_have_skills: requirements.must_have_skills,
      years_experience: requirements.years_experience,
    }];

    if (!results.length) {
      list.innerHTML = empty(t('talent.empty'));
      return;
    }

    list.innerHTML = results.map((r) => {
      const kind = r.score >= 55 ? 'ok' : r.score >= 35 ? 'warn' : 'neutral';
      return `<div class="item">
        ${ring(r.score)}
        <div class="item__body">
          <div class="item__title">${esc(r.full_name)}</div>
          <div class="item__meta">
            ${esc(r.role || t('talent.noRole'))}
            ${r.years_experience != null ? ` · ${esc(t('talent.yearsValue', r.years_experience))}` : ''}
            ${r.profile_origin ? ` · ${esc(r.profile_origin.toLowerCase().replace(/_/g, ' '))}` : ''}
          </div>
          <div class="item__snippet">
            ${r.matching_skills.map((s) => `<span class="chip chip--hit">${esc(s)}</span>`).join('')}
            ${r.missing_skills.map((s) => `<span class="chip chip--miss">${esc(s)}</span>`).join('')}
          </div>
          <div class="item__meta">${esc(summaryText(r))}</div>
          ${bars(Object.entries(r.breakdown).map(([k, v]) => ({ label: t(`factor.${k}`), amount: v / 100 })), 100)}
        </div>
        <div class="item__aside" style="flex-direction:column;align-items:flex-end;gap:7px">
          <span class="badge badge--${kind}">${esc(r.recommendation_key ? t(`rec.${r.recommendation_key}`) : r.recommendation)}</span>
          <button class="btn-link" data-insights="${r.profile_id}" data-name="${esc(r.full_name)}">${t('insights.open')}</button>
        </div>
      </div>`;
    }).join('');
    $$('[data-insights]', list).forEach((b) => b.addEventListener('click',
      () => openInsights(Number(b.dataset.insights), b.dataset.name)));
  } catch (err) { list.innerHTML = empty(err.message); }
  finally { button.disabled = false; }
});

function renderRequirements(req) {
  if (!req) return;
  const chips = (values, cls = '') => values?.length
    ? values.map((s) => `<span class="chip ${cls}">${esc(s)}</span>`).join('')
    : '<span class="item__meta">—</span>';

  $('#requirements').innerHTML = `
    <div class="interp__group"><span class="interp__key">${t('talent.role')}</span>
      <span class="interp__val">${esc(req.role_title || '—')}</span></div>
    <div class="interp__group" style="margin-top:14px"><span class="interp__key">${t('talent.must')}</span>
      <span class="interp__val">${chips(req.must_have_skills, 'chip--key')}</span></div>
    <div class="interp__group" style="margin-top:14px"><span class="interp__key">${t('talent.nice')}</span>
      <span class="interp__val">${chips(req.nice_to_have_skills)}</span></div>
    <div class="interp__group" style="margin-top:14px"><span class="interp__key">${t('talent.years')}</span>
      <span class="interp__val">${req.years_experience ? esc(t('talent.yearsValue', req.years_experience)) : t('talent.yearsNone')}</span></div>`;
  $('#reqCard').hidden = false;
}

async function rebuildProfiles() {
  const button = $('#actRebuild') || $('#rebuildProfiles');
  if (button) button.disabled = true;
  toast(t('talent.rebuilding'));
  try {
    const r = await api('/api/profiles/rebuild', { method: 'POST' });
    toast(t('talent.rebuilt', r.profiles, r.documents));
    if (currentView === 'profiles') loadProfiles();
  } catch (err) { toast(err.message, true); }
  finally { if (button) button.disabled = false; }
}

const rebuildBtn = $('#rebuildProfiles');
if (rebuildBtn) rebuildBtn.addEventListener('click', rebuildProfiles);

async function recalcAllPositions() {
  const b = $('#actRecalc');
  if (b) b.disabled = true;
  try {
    await api('/api/positions/recalculate_all', { method: 'POST' });
    toast(t('pos.processing'));
    setTimeout(loadPositions, 8000);
  } catch (err) { toast(err.message, true); }
  finally { if (b) b.disabled = false; }
}

async function loadProfileCount() {
  try {
    const { total } = await api('/api/profiles');
    $$('[data-stat="profiles"]').forEach((el) => { el.textContent = total; });
  } catch {  }
}

let profileCache = [];

async function loadProfiles() {
  const body = $('#profileRows');
  body.innerHTML = `<tr><td colspan="8">${skeleton(2)}</td></tr>`;
  try {
    const { profiles } = await api('/api/profiles');
    profileCache = profiles;
    paintProfiles();
  } catch (err) {
    body.innerHTML = `<tr><td colspan="8" style="padding:26px;text-align:center;color:var(--slate-500)">${esc(err.message)}</td></tr>`;
  }
}

function paintProfiles() {
  const body = $('#profileRows');
  const q = normalize($('#profileFilter').value);
  const type = $('#profileType').value;
  const cv = $('#profileCv').value;

  const rows = profileCache.filter((p) => {
    if (type && p.profile_type !== type) return false;
    if (cv === 'y' && !p.has_cv) return false;
    if (cv === 'n' && p.has_cv) return false;
    if (!q) return true;
    return normalize(`${p.full_name} ${p.role || ''} ${(p.skills || []).join(' ')}`).includes(q);
  });

  $('#profileCount').textContent = t('talent.profileCount', rows.length);

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" style="padding:30px;text-align:center;color:var(--slate-500)">${esc(t('talent.noProfiles'))}</td></tr>`;
    return;
  }

  body.innerHTML = rows.map((p) => {
    const c = p.completeness ?? 0;
    const col = c >= 80 ? 'var(--green)' : c >= 50 ? 'var(--amber)' : 'var(--red)';
    const b = p.best_match;
    return `<tr>
      <td class="mono" style="color:var(--slate-400)">${p.id}</td>
      <td><div class="nm">${esc(p.full_name)}</div>${p.email ? `<div class="sub">${esc(p.email)}</div>` : ''}</td>
      <td>${p.role ? esc(p.role) : `<span class="sub">${t('talent.noRole')}</span>`}</td>
      <td><span class="badge badge--${p.profile_type === 'employee' ? 'info' : 'neutral'}">${t(`pf.${p.profile_type === 'employee' ? 'employee' : 'candidate'}`)}</span></td>
      <td>
        <div class="meter">
          <span class="meter__track"><span class="meter__fill" style="width:${c}%;background:${col}"></span></span>
          <span class="meter__val" style="color:${col}">${c}%</span>
        </div>
        ${!p.has_cv ? `<div class="sub" style="color:var(--red)">${t('pf.noCv')}</div>` : ''}
      </td>
      <td>${(p.skills || []).slice(0, 3).map((sk) => `<span class="chip">${esc(sk)}</span>`).join('')}${
        p.skill_count > 3 ? `<span class="chip" style="color:var(--slate-400)">+${p.skill_count - 3}</span>` : ''}${
        p.skill_count ? '' : `<span class="sub">${t('insights.none')}</span>`}</td>
      <td>${b
        ? `<div class="sub" style="color:var(--slate-700)">${esc(b.title)}</div>
           <span class="badge badge--${b.score >= 55 ? 'ok' : b.score >= 35 ? 'warn' : 'neutral'} mono" style="margin-top:3px">${b.score}%</span>
           ${b.is_stale ? `<div class="sub" style="color:var(--amber)">${t('pos.stale')}</div>` : ''}`
        : `<span class="sub">${t('pf.noMatch')}</span>`}</td>
      <td><button class="btn-link" data-insights="${p.id}" data-name="${esc(p.full_name)}">${t('insights.open')}</button></td>
    </tr>`;
  }).join('');

  $$('[data-insights]', body).forEach((btn) => btn.addEventListener('click',
    () => openInsights(Number(btn.dataset.insights), btn.dataset.name)));
}

const normalize = (v) => String(v || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

['#profileFilter', '#profileType', '#profileCv'].forEach((sel) =>
  $(sel).addEventListener('input', paintProfiles));
$('#reloadProfiles').addEventListener('click', loadProfiles);

let positions = [];
let selectedPosition = null;

const POS_KIND = { pending: 'warn', completed: 'ok', error: 'err' };

async function loadPositions() {
  const list = $('#posList');
  list.innerHTML = skeleton(3);
  try {
    const r = await api('/api/positions');
    positions = r.jobs;
    $('#posCount').textContent = r.total;
    paintPositions();
  } catch (err) { list.innerHTML = empty(err.message); }
}

function paintPositions() {
  const list = $('#posList');
  if (!positions.length) {
    list.innerHTML = empty(t('pos.empty'));
    $('#posPanel').innerHTML = '';
    return;
  }

  list.innerHTML = positions.map((p) => `
    <div class="item" data-pos="${p.id}" style="cursor:pointer${p.id === selectedPosition ? ';background:var(--blue-50)' : ''}">
      <div class="item__body">
        <div class="item__title">${esc(p.title)}</div>
        <div class="item__meta">${when(p.published_at)}${p.match_count != null ? ` · ${p.match_count} candidati` : ''}</div>
      </div>
      <div class="item__aside">
        ${p.best_score != null ? `<span class="scorepill scorepill--${tier(p.best_score)}">${p.best_score}</span>` : ''}
        <span class="badge badge--${POS_KIND[p.status] || 'neutral'}">${t(`pos.status.${p.status}`)}</span>
      </div>
    </div>`).join('');

  $$('[data-pos]', list).forEach((el) => el.addEventListener('click', () => {
    selectedPosition = Number(el.dataset.pos);
    paintPositions();
    loadPositionDetail(selectedPosition);
  }));

  if (selectedPosition == null) $('#posPanel').innerHTML = `<div class="card"><div class="card__body">${empty(t('pos.select'))}</div></div>`;
}

async function loadPositionDetail(id) {
  const panel = $('#posPanel');
  panel.innerHTML = `<div class="card"><div class="card__body">${skeleton(2)}</div></div>`;
  try {
    const { job } = await api(`/api/positions/${id}`);
    panel.innerHTML = renderPosition(job);
    wirePositionActions(job);
  } catch (err) { panel.innerHTML = `<div class="card"><div class="card__body">${empty(err.message)}</div></div>`; }
}

function renderPosition(job) {
  const chips = (v, cls = '') => (v?.length
    ? v.map((x) => `<span class="chip ${cls}">${esc(x)}</span>`).join('')
    : `<span class="item__meta">—</span>`);

  if (job.status === 'error') {
    return `<div class="card">
      <div class="card__head"><h2>${esc(job.title)}</h2><span class="badge badge--err">${t('pos.status.error')}</span></div>
      <div class="card__body">
        <p class="item__meta">${esc(job.description.slice(0, 300))}</p>
        <div style="margin-top:12px;padding:12px 14px;background:var(--red-bg);border-left:3px solid var(--red);font-size:.83rem;color:#7F1D1D">${esc(job.error_message || '')}</div>
        <div class="row-actions"><button class="btn btn--ghost btn--sm" data-act="process">${t('pos.processNow')}</button>
        <button class="btn btn--ghost btn--sm" data-act="delete">${t('pos.delete')}</button></div>
      </div></div>`;
  }

  if (job.status === 'pending') {
    return `<div class="card">
      <div class="card__head"><h2>${esc(job.title)}</h2><span class="badge badge--warn">${t('pos.status.pending')}</span></div>
      <div class="card__body"><p class="item__meta">${t('pos.pendingMsg')}</p>
        <div class="row-actions"><button class="btn btn--primary btn--sm" data-act="process">${t('pos.processNow')}</button></div>
      </div></div>`;
  }

  const above = (job.matches || []).filter((m) => m.score >= 55).length;

  return `<div class="card">
    <div class="card__head">
      <div><h2>${esc(job.title)}</h2><p class="item__meta">${when(job.processed_at)}</p></div>
      <span class="badge badge--ok">${t('pos.status.completed')}</span>
    </div>
    <div class="card__body">
      <div class="dsec__k">${t('talent.must')}</div><div>${chips(job.must_have_skills, 'chip--key')}</div>
      <div class="dsec__k" style="margin-top:12px">${t('talent.nice')}</div><div>${chips(job.nice_to_have_skills)}</div>
      <p class="item__meta" style="margin-top:12px">${t('talent.years')}: ${job.years_experience ? t('talent.yearsValue', job.years_experience) : t('talent.yearsNone')}</p>
    </div>
    <div class="card__head" style="border-top:1px solid var(--slate-200)">
      <h2>${t('pos.candidates')}</h2>
      <span class="item__meta">${t('pos.aboveThreshold', above, (job.matches || []).length)}</span>
    </div>
    <div class="list">${(job.matches || []).length ? job.matches.map((m) => `
      <div class="item">
        <div class="item__body">
          <div class="item__title">${esc(m.full_name)}${m.is_stale ? ` <span class="badge badge--warn">${t('pos.stale')}</span>` : ''}</div>
          <div class="item__snippet">
            ${m.matching_skills.map((sk) => `<span class="chip chip--hit">${esc(sk)}</span>`).join('')}
            ${m.missing_skills.map((sk) => `<span class="chip chip--miss">${esc(sk)}</span>`).join('')}
          </div>
        </div>
        <div class="item__aside">
          <span class="scorepill scorepill--${tier(m.score)}">${m.score}</span>
          <button class="btn-link" data-insights="${m.profile_id}" data-name="${esc(m.full_name)}">${t('insights.open')}</button>
        </div>
      </div>`).join('') : empty(t('pos.noCandidates'))}</div>
    <div class="card__body" style="border-top:1px solid var(--slate-200);display:flex;gap:8px">
      <button class="btn btn--ghost btn--sm" data-act="process">${t('pos.recalc')}</button>
      <button class="btn btn--ghost btn--sm" data-act="delete">${t('pos.delete')}</button>
    </div></div>`;
}

function wirePositionActions(job) {
  const panel = $('#posPanel');
  $$('[data-insights]', panel).forEach((b) => b.addEventListener('click',
    () => openInsights(Number(b.dataset.insights), b.dataset.name)));

  $$('[data-act]', panel).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      if (b.dataset.act === 'process') {
        b.textContent = t('pos.processing');
        await api(`/api/positions/${job.id}/process`, { method: 'POST' });
        await loadPositions();
        await loadPositionDetail(job.id);
      } else {
        await api(`/api/positions/${job.id}`, { method: 'DELETE' });
        toast(t('pos.deleted'));
        selectedPosition = null;
        await loadPositions();
      }
    } catch (err) { toast(err.message, true); b.disabled = false; }
  }));
}

$('#posPublish').addEventListener('click', async () => {
  const description = $('#posDesc').value.trim();
  if (!description) return toast(t('pos.noDesc'), true);

  const b = $('#posPublish');
  b.disabled = true;
  try {
    await api('/api/positions', {
      method: 'POST',
      body: JSON.stringify({ title: $('#posTitle').value.trim(), description }),
    });
    toast(t('pos.published'));
    $('#posTitle').value = '';
    $('#posDesc').value = '';
    await loadPositions();

    setTimeout(loadPositions, 6000);
  } catch (err) { toast(err.message, true); }
  finally { b.disabled = false; }
});

$('#posPending').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try { await api('/api/positions/process_pending', { method: 'POST' }); toast(t('pos.processing')); setTimeout(loadPositions, 5000); }
  catch (err) { toast(err.message, true); }
  finally { e.target.disabled = false; }
});

$('#posRecalc').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try { await api('/api/positions/recalculate_all', { method: 'POST' }); toast(t('pos.processing')); setTimeout(loadPositions, 8000); }
  catch (err) { toast(err.message, true); }
  finally { e.target.disabled = false; }
});

const PALETTE = ['#2563EB', '#3B82F6', '#7C3AED', '#16A34A', '#D97706', '#64748B', '#0EA5E9'];

async function loadAnalytics() {
  $('#insKpis').innerHTML = skeleton(1);
  try {
    const a = await api('/api/analytics');
    paintKpis(a.kpis);
    paintGap(a.skill_gap);
    paintDistribution(a.score_distribution, a.total_matches);
    paintTypes(a.documents_by_type);
    paintTopMatches(a.top_matches);
    paintAlerts(a.alerts);
  } catch (err) {
    $('#insKpis').innerHTML = empty(err.message);
  }
}

function paintKpis(k) {
  const order = ['profiles_total', 'profiles_with_cv', 'candidates', 'employees', 'published_jobs', 'stale_matches', 'documents_total'];
  $('#insKpis').innerHTML = order.map((key) => `
    <div class="card" style="padding:14px 16px">
      <div class="item__meta">${t(`ins.kpi.${key}`)}</div>
      <div class="mono" style="font-size:1.75rem;font-weight:700;line-height:1.2;color:${key === 'stale_matches' && k[key] ? 'var(--amber)' : 'var(--slate-900)'}">${k[key] ?? 0}</div>
    </div>`).join('');
}

function paintGap(gap) {
  const box = $('#insGap');
  if (!gap?.length) { box.innerHTML = empty(t('ins.noGap')); return; }

  const max = Math.max(...gap.map((g) => g.demand), 1);
  box.innerHTML = `<div style="display:flex;gap:15px;margin-bottom:13px;font-size:.75rem;color:var(--slate-500)">
      <span><span style="display:inline-block;width:9px;height:9px;background:var(--blue-600);border-radius:2px;margin-right:5px"></span>${t('ins.demand')}</span>
      <span><span style="display:inline-block;width:9px;height:9px;background:var(--slate-300);border-radius:2px;margin-right:5px"></span>${t('ins.supply')}</span>
    </div>`
    + gap.map((g) => `
      <div style="display:grid;grid-template-columns:130px 1fr 52px;gap:11px;align-items:center;margin-bottom:9px">
        <span style="font-size:.79rem">${esc(g.skill)}</span>
        <span style="position:relative;height:20px">
          <span style="position:absolute;left:0;top:0;height:9px;width:${g.demand / max * 100}%;background:var(--blue-600);border-radius:99px"></span>
          <span style="position:absolute;left:0;top:11px;height:9px;width:${g.supply / max * 100}%;background:var(--slate-300);border-radius:99px"></span>
        </span>
        <span class="mono" style="font-size:.74rem;text-align:right;color:${g.shortfall >= 4 ? 'var(--red)' : g.shortfall >= 2 ? 'var(--amber)' : 'var(--slate-400)'}">${g.shortfall > 0 ? `−${g.shortfall}` : '✓'}</span>
      </div>`).join('');
}

function paintDistribution(dist, total) {
  const box = $('#insDist');
  if (!total) { box.innerHTML = empty(t('ins.noData')); return; }

  const max = Math.max(...dist.map((d) => d.n), 1);
  box.innerHTML = `<div style="display:flex;align-items:flex-end;gap:8px;height:148px">`
    + dist.map((d) => {
      const c = ['70-84', '85-100'].includes(d.band) ? 'var(--green)' : d.band === '55-69' ? 'var(--blue-500)' : 'var(--slate-300)';
      return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end">
        <span class="mono" style="font-size:.72rem;color:var(--slate-500)">${d.n}</span>
        <span style="width:100%;height:${d.n / max * 100}%;background:${c};border-radius:4px 4px 0 0;min-height:3px"></span>
        <span style="font-size:.68rem;color:var(--slate-400)">${d.band}</span></div>`;
    }).join('')
    + `</div><p class="item__meta" style="margin-top:12px">${t('ins.distLede', total)}</p>`;
}

function paintTypes(types) {
  const box = $('#insTypes');
  if (!types?.length) { box.innerHTML = empty(t('ins.noData')); return; }

  const total = types.reduce((a, b) => a + b.count, 0);
  box.innerHTML = `<div style="display:flex;height:11px;border-radius:99px;overflow:hidden;margin-bottom:15px">`
    + types.map((x, i) => `<span style="width:${x.count / total * 100}%;background:${PALETTE[i % PALETTE.length]}"></span>`).join('')
    + `</div>`
    + types.map((x, i) => `<div style="display:flex;align-items:center;gap:9px;margin-bottom:6px">
        <span style="width:9px;height:9px;border-radius:2px;background:${PALETTE[i % PALETTE.length]};flex:none"></span>
        <span style="flex:1;font-size:.82rem">${esc(x.tipo)}</span>
        <span class="mono" style="font-size:.76rem;color:var(--slate-500)">${x.count}</span>
        <span class="mono" style="font-size:.76rem;color:var(--slate-400);width:38px;text-align:right">${Math.round(x.count / total * 100)}%</span>
      </div>`).join('');
}

function paintTopMatches(top) {
  const box = $('#insTop');
  if (!top?.length) { box.innerHTML = empty(t('ins.noData')); return; }

  box.innerHTML = top.map((m) => `
    <div class="item">
      <div class="item__body">
        <div class="item__title">${esc(m.full_name)}</div>
        <div class="item__meta">${esc(m.job_title)}</div>
        ${m.missing?.length ? `<div class="item__snippet">${m.missing.map((x) => `<span class="chip chip--miss">${esc(x)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="item__aside"><span class="scorepill scorepill--${tier(m.score)}">${m.score}</span></div>
    </div>`).join('');
}

function paintAlerts(alerts) {
  const box = $('#insAlerts');
  if (!alerts?.length) { box.innerHTML = empty(t('ins.noAlerts')); return; }

  box.innerHTML = alerts.map((a) => `
    <div class="item">
      <div class="item__aside"><span class="badge badge--${a.tone === 'error' ? 'err' : a.tone === 'warn' ? 'warn' : 'neutral'}">${a.count}</span></div>
      <div class="item__body">
        <div style="font-size:.87rem">${esc(t(`alert.${a.key}`, a.count))}</div>
        ${a.detail ? `<div class="item__meta">${esc(a.detail)}</div>` : ''}
      </div>
    </div>`).join('');
}

async function loadSession() {
  try {
    const r = await api('/api/auth/me');
    if (!r.authenticated) { location.replace('/login'); return; }
    const initials = (r.user.full_name || r.user.username)
      .split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    $('#avatar').textContent = initials || '?';

    $('#accountName').textContent = r.user.full_name || r.user.username;
    $('#accountRole').textContent = r.user.username;
    $('#account').hidden = false;
  } catch {
    location.replace('/login');
  }
}

$('#logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {  }
  location.replace('/login');
});

let openPositions = [];

const CONF_COLOR = { Alta: 'var(--green)', Media: 'var(--amber)', Bassa: 'var(--red)' };
const ALIGN_KIND = { ok: 'ok', partial: 'warn', divergent: 'err', unknown: 'neutral' };

async function openInsights(profileId, fallbackName = '') {
  const scrim = $('#scrim');
  const drawer = $('#drawer');

  drawer.innerHTML = `
    <div class="drawer__head">
      <div style="flex:1"><h2 style="font-size:1.1rem">${esc(fallbackName)}</h2>
        <p class="item__meta">${t('insights.title')}</p></div>
      <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button>
    </div>
    <div class="drawer__sec">${skeleton(3)}
      <p class="item__meta" style="text-align:center">${t('insights.loading')}</p></div>`;

  scrim.classList.add('on');
  document.body.style.overflow = 'hidden';
  $('#drawerClose').addEventListener('click', closeInsights);

  try {
    const { insights: i } = await api(`/api/profiles/${profileId}/insights`, {
      method: 'POST',
      body: JSON.stringify({ positions: openPositions }),
    });
    drawer.innerHTML = renderInsights(i);
    $('#drawerClose').addEventListener('click', closeInsights);
  } catch (err) {
    drawer.innerHTML = `
      <div class="drawer__head">
        <div style="flex:1"><h2 style="font-size:1.1rem">${esc(fallbackName)}</h2></div>
        <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button></div>
      <div class="drawer__sec"><p class="item__meta">${esc(err.message)}</p></div>`;
    $('#drawerClose').addEventListener('click', closeInsights);
  }
}

function closeInsights() {
  $('#scrim').classList.remove('on');
  document.body.style.overflow = '';
}

$('#scrim').addEventListener('click', (e) => { if (e.target === $('#scrim')) closeInsights(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeInsights(); });

function renderInsights(i) {
  const conf = i.confidence || {};
  const align = i.role_alignment || {};
  const confLabel = t(`conf.${conf.level}`);

  const chips = (values, cls) => (values?.length
    ? values.map((v) => `<span class="chip ${cls}">${esc(v)}</span>`).join('')
    : `<span class="item__meta">${t('insights.none')}</span>`);

  return `
  <div class="drawer__head">
    <div style="flex:1">
      <h2 style="font-size:1.15rem">${esc(i.full_name)}</h2>
      <p class="item__meta">${esc(i.role || '')}${i.years_experience != null ? ` · ${esc(t('talent.yearsValue', i.years_experience))}` : ''}</p>
    </div>
    <button class="btn btn--ghost btn--sm" id="drawerClose">${t('insights.close')}</button>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('insights.summary')}</span></div>
    <p class="summary">${i.summary ? esc(i.summary) : `<i>${t('insights.noSummary')}</i>`}</p>
    <div style="margin-top:13px">${chips(i.headline_skills, 'chip--key')}</div>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('insights.confidence')}</span>
      <span class="badge badge--${conf.level === 'Alta' ? 'ok' : conf.level === 'Media' ? 'warn' : 'err'}">${confLabel}</span></div>
    <div class="gauge">
      <span class="gauge__track"><span class="gauge__fill"
        style="width:${conf.score || 0}%;background:${CONF_COLOR[conf.level] || 'var(--slate-400)'}"></span></span>
      <span class="mono" style="font-size:.8rem;color:var(--slate-500)">${conf.score || 0}</span>
    </div>
    <div style="margin-top:9px">${(conf.signals || []).map((sig) => `<div class="signal">${esc(sig)}</div>`).join('')}</div>
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('insights.alignment')}</span>
      <span class="badge badge--${ALIGN_KIND[align.status] || 'neutral'}">${t(`align.${align.status || 'unknown'}`)}</span></div>
    <p class="item__meta" style="margin-bottom:9px">${esc(align.note || '')}</p>
    ${align.current_role ? `<div class="opp__row"><b>${t('insights.currentRole')}</b>${esc(align.current_role)}</div>` : ''}
    ${align.score != null ? `<div class="opp__row"><b>${t('insights.alignScore')}</b><span class="mono">${align.score}%</span></div>` : ''}
    ${align.best_fit ? `<div class="opp__row"><b>${t('insights.bestFit')}</b>${esc(align.best_fit.title)} <span class="mono">(${align.best_fit.score}%)</span></div>` : ''}
  </div>

  <div class="drawer__sec">
    <div class="drawer__label"><span>${t('insights.opportunities')}</span>
      <span class="mono" style="font-size:.72rem">${(i.opportunities || []).length}</span></div>
    ${(i.opportunities || []).length ? i.opportunities.map((o) => `
      <div class="opp">
        <div class="opp__head">
          <span class="opp__title">${esc(o.title)}</span>
          <span class="scorepill scorepill--${tier(o.compatibility)}">${o.compatibility}</span>
        </div>
        <div class="item__meta">${t('insights.compatibility')} ${o.compatibility}% · ${t(`rec.${o.recommendation_key}`)}</div>
        <div class="opp__row"><b>${t('insights.matching')}</b></div>
        <div>${chips(o.matching_skills, 'chip--hit')}</div>
        <div class="opp__row"><b>${t('insights.gap')}</b></div>
        <div>${chips(o.skill_gap, 'chip--miss')}</div>
      </div>`).join('')
    : `<p class="item__meta">${t('insights.noOpp')}</p>`}
  </div>`;
}

async function loadStats() {
  try {
    const s = await api('/api/stats');
    $$('[data-stat="documents"]').forEach((el) => { el.textContent = s.total_documents; });
    $$('[data-stat="queue"]').forEach((el) => { el.textContent = s.queue.running + s.queue.queued; });
    $$('[data-stat="vectors"]').forEach((el) => { el.textContent = s.index.documents + s.index.chunks; });
    $$('[data-stat="last"]').forEach((el) => { el.textContent = s.last_upload ? when(s.last_upload) : '—'; });
    s.by_type.forEach((row) => row.tipo_documento && state.types.add(row.tipo_documento));
    syncTypeFilter();
  } catch {  }
}

const socket = io();

let connected = null;

function paintConnection() {
  const dot = $('#connDot');
  const label = $('#connLabel');
  dot.className = `dot ${connected === true ? 'is-on' : connected === false ? 'is-off' : ''}`;
  label.textContent = connected === null ? t('conn.wait') : t(connected ? 'conn.on' : 'conn.off');
}

socket.on('connect', () => { connected = true; paintConnection(); });
socket.on('disconnect', () => { connected = false; paintConnection(); });

socket.on('job_progress', (job) => {

  state.jobs.set(job.job_id, {
    id: job.job_id, file_name: job.file_name, status: job.status,
    phase: job.phase, phase_key: job.phase_key, progress: job.progress,
    error_message: job.error_message,
  });
  renderJobs();
  if (job.status === 'error') toast(`${job.file_name}: ${job.error_message}`, true);
});

socket.on('document_ready', (p) => {
  toast(p.duplicate_of
    ? t('docs.duplicate', p.file_name, p.duplicate_of)
    : t('docs.ready', p.file_name, p.tipo_documento, p.field_count));
  loadStats();
  loadProfileCount();
  if (currentView === 'documents') loadDocuments();
});

document.documentElement.lang = getLang();
applyStatic();
loadSession();
paintLangSwitch();
showView('documents');

loadJobs();
loadStats();
loadDocuments();
loadProfileCount();
setInterval(loadStats, 30000);
