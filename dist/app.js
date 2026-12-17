'use strict';

const API = '/functions/v1/app';
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV'];

const ARCHIVE_TALES = [{
  id: 'archive-cp-001',
  source: 'archive',
  title: 'The Courier of Small Observations',
  synopsis: 'Seven plates following the observatory’s field courier through a year of small observations — gathered, kept, and at last connected.',
  plates: [
    { src: 'assets/plates/tale-001-01.jpg', caption: 'She opens the atlas on the parapet, and the valley answers in threads of light: cairn to cairn, lantern to lantern, every small thing she ever wrote down still burning where she left it.' },
    { src: 'assets/plates/tale-001-02.jpg', caption: 'The bench at the crossroads keeps a spare book and a spare quill. The sign says only: for whoever comes next.' },
    { src: 'assets/plates/tale-001-03.jpg', caption: 'No hurry. Still magic. The day log fills itself in a small, stubborn hand — a kinder sky, a slower day, the same bench, new thoughts.' },
    { src: 'assets/plates/tale-001-04.jpg', caption: 'In the sorting room the feathers and the field notes are filed together, by weight of wonder rather than by date.' },
    { src: 'assets/plates/tale-001-05.jpg', caption: 'Autumn turns the terrace. She copies the bridges and the towers before the light goes, one watercolour to a page.' },
    { src: 'assets/plates/tale-001-06.jpg', caption: 'From the high path the whole year is visible at once — and none of it, she notices, is in any hurry at all.' },
    { src: 'assets/plates/tale-001-07.jpg', caption: 'The Seventh: the Constellation. The observations remained. Eventually, they began speaking to one another.' }
  ]
}];

const state = { tales: [], me: null, offline: false };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

async function api(path, options) {
  const res = await fetch(API + path, Object.assign({ credentials: 'same-origin' }, options));
  if (res.status === 401) { const e = new Error('unauthorized'); e.code = 'unauthorized'; throw e; }
  if (res.status === 403) { const e = new Error('forbidden'); e.code = 'forbidden'; throw e; }
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) { const e = new Error('service_unavailable'); e.code = 'service_unavailable'; throw e; }
  const body = await res.json();
  if (!res.ok) {
    const code = body && typeof body.error === 'string' ? body.error : 'request_failed';
    const e = new Error(code); e.code = code; e.status = res.status; throw e;
  }
  return body;
}

/* ---------- routing ---------- */

function route() {
  const params = new URLSearchParams(location.search);
  if (params.has('studio')) return { view: 'studio' };
  if (params.get('story')) return { view: 'story', id: params.get('story') };
  return { view: 'index' };
}

function render() {
  const r = route();
  document.getElementById('view-index').hidden = r.view !== 'index';
  document.getElementById('view-story').hidden = r.view !== 'story';
  document.getElementById('view-studio').hidden = r.view !== 'studio';
  document.querySelectorAll('[data-nav]').forEach(a => {
    if (a.dataset.nav === r.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (r.view === 'index') renderIndex();
  if (r.view === 'story') openStory(r.id);
  if (r.view === 'studio') initStudio();
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!link || link.host !== location.host) return;
  const href = link.getAttribute('href');
  if (href === './' || href === '' || href.startsWith('?')) {
    event.preventDefault();
    history.pushState(null, '', href === '' ? './' : href);
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
});
window.addEventListener('popstate', render);

/* ---------- index ---------- */

function catalogueFor(index) { return 'CP-' + String(index + 1).padStart(3, '0'); }

function allTales() {
  return ARCHIVE_TALES.concat(state.tales.map(t => Object.assign({ source: 'studio' }, t)));
}

function renderIndex() {
  const grid = document.getElementById('index-grid');
  const note = document.getElementById('index-note');
  clear(grid);
  const paint = () => {
    clear(grid);
    const tales = allTales();
    note.textContent = tales.length === 1
      ? 'One tale in the archive so far. Plates are read top to bottom; the captions are the keeper’s own hand.'
      : tales.length + ' tales in the archive. Plates are read top to bottom; the captions are the keeper’s own hand.';
    tales.forEach((tale, i) => {
    const link = el('a', 'tale');
    link.href = '?story=' + encodeURIComponent(tale.id);
    const img = el('img', 'tale__plate');
    img.src = tale.source === 'archive' ? tale.plates[0].src : (tale.cover || '');
    img.alt = '';
    img.loading = 'lazy';
    if (!tale.cover && tale.source === 'studio') img.hidden = true;
    link.appendChild(img);
    const body = el('div', 'tale__body');
    const cat = el('p', 'tale__catalogue', catalogueFor(i));
    if (tale.source === 'studio' && tale.status !== 'published') {
      cat.appendChild(el('span', 'tale__badge', tale.status));
    }
    body.appendChild(cat);
    body.appendChild(el('h3', 'tale__name', tale.title));
    body.appendChild(el('p', 'tale__blurb', tale.synopsis));
    const count = tale.source === 'archive' ? tale.plates.length : (tale.plate_count || 0);
    body.appendChild(el('p', 'tale__count', count + (count === 1 ? ' plate' : ' plates')));
    link.appendChild(body);
    grid.appendChild(link);
    });
  };
  paint();
  api('/api/stories').then(list => { state.tales = list; paint(); }).catch(() => { state.tales = []; });
}

/* ---------- reader ---------- */

async function openStory(id) {
  const platesWrap = document.getElementById('story-plates');
  const archive = ARCHIVE_TALES.find(t => t.id === id);
  let tale = null;
  if (archive) {
    tale = { title: archive.title, synopsis: archive.synopsis, meta: 'Seven plates · bound in the observatory ledger', plates: archive.plates };
  } else {
    try {
      const detail = await api('/api/stories/' + encodeURIComponent(id));
      tale = {
        title: detail.title,
        synopsis: detail.synopsis,
        meta: detail.plates.length + (detail.plates.length === 1 ? ' plate' : ' plates') + ' · carried down from the studio',
        plates: detail.plates.map(p => ({ src: p.url, caption: p.caption }))
      };
    } catch (error) {
      tale = { title: 'This tale is not on the shelf', synopsis: 'The plate you asked for is not in the archive, or it has not been published yet.', meta: '', plates: [] };
    }
  }
  const index = allTales().findIndex(t => t.id === id);
  document.getElementById('story-catalogue').textContent = index >= 0 ? catalogueFor(index) : 'Unbound';
  document.getElementById('story-title').textContent = tale.title;
  document.getElementById('story-synopsis').textContent = tale.synopsis;
  document.getElementById('story-meta').textContent = tale.meta;
  clear(platesWrap);
  tale.plates.forEach((plate, i) => {
    const figure = el('figure', 'plate');
    const frame = el('div', 'plate__frame');
    const img = el('img', 'plate__img');
    img.src = plate.src;
    img.alt = plate.caption;
    img.loading = i > 1 ? 'lazy' : 'eager';
    frame.appendChild(img);
    figure.appendChild(frame);
    const caption = el('figcaption');
    caption.appendChild(el('span', 'plate__no', 'Plate ' + (ROMAN[i] || i + 1) + ' of ' + (ROMAN[tale.plates.length - 1] || tale.plates.length)));
    caption.appendChild(el('p', 'plate__caption', plate.caption));
    figure.appendChild(caption);
    platesWrap.appendChild(figure);
  });
  const nav = document.getElementById('story-nav');
  clear(nav);
  const tales = allTales().filter(t => t.source === 'archive' || t.status === 'published');
  tales.forEach((t, i) => {
    if (t.id === id) return;
    const a = el('a', null, (catalogueFor(i) + ' — ' + t.title));
    a.href = '?story=' + encodeURIComponent(t.id);
    nav.appendChild(a);
  });
}

/* ---------- studio ---------- */

let studioReady = false;

async function initStudio() {
  const gate = document.getElementById('studio-gate');
  const offline = document.getElementById('studio-offline');
  const body = document.getElementById('studio-body');
  if (studioReady) { loadStudioTales(); return; }
  gate.hidden = true; offline.hidden = true; body.hidden = true;
  try {
    state.me = await api('/api/me');
    studioReady = true;
    body.hidden = false;
    loadStudioTales();
  } catch (error) {
    if (error.code === 'unauthorized') gate.hidden = false;
    else offline.hidden = false;
  }
}

document.getElementById('studio-signin').addEventListener('click', () => {
  location.href = '/__qoder_auth/start?return_path=' + encodeURIComponent(location.pathname + location.search);
});

async function loadStudioTales() {
  const list = document.getElementById('studio-list');
  clear(list);
  let tales;
  try {
    tales = await api('/api/studio/stories');
  } catch (error) {
    list.appendChild(el('p', 'form__status', 'Your tales could not be read just now. Try again in a moment.'));
    return;
  }
  if (!tales.length) {
    list.appendChild(el('p', 'form__status', 'No tales bound yet. The first one you bind becomes CP-002 in the archive.'));
    return;
  }
  tales.forEach(tale => list.appendChild(studioTaleCard(tale)));
}

function studioTaleCard(tale) {
  const card = el('div', 'studio-tale');
  const head = el('div', 'studio-tale__head');
  head.appendChild(el('h4', 'studio-tale__name', tale.title));
  const status = el('span', 'studio-tale__status' + (tale.status === 'published' ? ' studio-tale__status--published' : ''), tale.status);
  head.appendChild(status);
  card.appendChild(head);
  card.appendChild(el('p', 'tale__blurb', tale.synopsis));

  (tale.plates || []).forEach(plate => {
    const row = el('div', 'plate-row');
    if (plate.url) {
      const thumb = el('img', 'plate-row__thumb');
      thumb.src = plate.url;
      thumb.alt = plate.caption;
      row.appendChild(thumb);
    } else {
      row.appendChild(el('div', 'plate-row__thumb'));
    }
    row.appendChild(el('p', 'plate-row__caption', plate.caption || '(no caption yet)'));
    const right = el('div');
    right.appendChild(el('span', 'plate-row__state', plate.status));
    if (plate.status === 'ready') {
      const drop = el('button', 'btn btn--small', 'Remove');
      drop.type = 'button';
      drop.addEventListener('click', async () => {
        drop.disabled = true;
        try { await api('/api/studio/plates/' + plate.id, { method: 'DELETE' }); loadStudioTales(); }
        catch (error) { drop.disabled = false; }
      });
      right.appendChild(drop);
    }
    row.appendChild(right);
    card.appendChild(row);
  });

  const add = el('div', 'plate-add');
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  const caption = document.createElement('input');
  caption.type = 'text';
  caption.maxLength = 400;
  caption.placeholder = 'Caption for the next plate';
  const upload = el('button', 'btn btn--small', 'Add plate');
  upload.type = 'button';
  const msg = el('p', 'form__status');
  upload.addEventListener('click', () => addPlate(tale, file, caption, upload, msg));
  add.appendChild(file); add.appendChild(caption); add.appendChild(upload); add.appendChild(msg);
  card.appendChild(add);

  const actions = el('div', 'studio-tale__actions');
  const toggle = el('button', 'btn btn--small', tale.status === 'published' ? 'Unpublish' : 'Publish to the archive');
  toggle.type = 'button';
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    try {
      await api('/api/studio/stories/' + tale.id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: tale.status === 'published' ? 'draft' : 'published', version: tale.version })
      });
      loadStudioTales();
    } catch (error) { toggle.disabled = false; msg.textContent = 'Could not change that tale: ' + error.code; }
  });
  const remove = el('button', 'btn btn--small', 'Delete tale');
  remove.type = 'button';
  remove.addEventListener('click', async () => {
    if (!window.confirm('Delete “' + tale.title + '” and all of its plates?')) return;
    remove.disabled = true;
    try { await api('/api/studio/stories/' + tale.id, { method: 'DELETE' }); loadStudioTales(); }
    catch (error) { remove.disabled = false; }
  });
  actions.appendChild(toggle); actions.appendChild(remove);
  card.appendChild(actions);
  return card;
}

async function addPlate(tale, fileInput, captionInput, button, msg) {
  const file = fileInput.files && fileInput.files[0];
  msg.textContent = '';
  if (!file) { msg.textContent = 'Choose an image first.'; return; }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { msg.textContent = 'Plates must be PNG, JPEG or WebP images.'; return; }
  if (file.size > 8 * 1024 * 1024) { msg.textContent = 'That plate is heavier than 8 MB. The press cannot carry it.'; return; }
  button.disabled = true;
  try {
    msg.textContent = 'Signing the plate…';
    const intent = await api('/api/studio/stories/' + tale.id + '/plates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        caption: captionInput.value.trim(),
        position: (tale.plates || []).length + 1,
        size: file.size,
        contentType: file.type
      })
    });
    msg.textContent = 'Carrying the plate up the mountain…';
    const put = await fetch(intent.signedUrl, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type },
      body: file
    });
    if (!put.ok) throw new Error('upload_failed');
    msg.textContent = 'Filing the plate…';
    await api('/api/studio/plates/' + intent.id + '/complete', { method: 'POST' });
    captionInput.value = '';
    fileInput.value = '';
    loadStudioTales();
  } catch (error) {
    msg.textContent = error.code === 'upload_failed'
      ? 'The transfer did not land. Try the plate again.'
      : 'The plate could not be added: ' + error.code;
  } finally {
    button.disabled = false;
  }
}

document.getElementById('tale-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const status = document.getElementById('tale-form-status');
  const button = document.getElementById('tale-create');
  const title = form.elements.title.value.trim();
  const synopsis = form.elements.synopsis.value.trim();
  if (!title || !synopsis) { status.textContent = 'A tale needs both a title and a synopsis.'; return; }
  button.disabled = true;
  status.textContent = 'Binding…';
  try {
    await api('/api/studio/stories', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ title: title, synopsis: synopsis })
    });
    form.reset();
    status.textContent = 'Bound. Add its plates below.';
    loadStudioTales();
  } catch (error) {
    status.textContent = error.code === 'idempotency_conflict'
      ? 'That tale was already bound under this request.'
      : 'The tale could not be bound: ' + error.code;
  } finally {
    button.disabled = false;
  }
});

render();
