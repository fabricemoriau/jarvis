/* Galerie JARVIS : toutes les photos, regroupées par date, recherche par date. */

const $ = (s) => document.querySelector(s);
const gallery = $('#gallery');
const fromInput = $('#from');
const toInput = $('#to');
const searchInput = $('#search');
const countLabel = $('#count');
const viewer = $('#viewer');
const viewerImg = $('#viewer-img');
const viewerDl = $('#viewer-dl');

const pageSize = 60;
let offset = 0;
let total = 0;
let currentPhotos = [];

function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'date inconnue' : d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
}

function dayKey(iso) {
  return String(iso || '').slice(0, 10) || 'inconnue';
}

function groupLabel(key) {
  if (key === 'inconnue') return 'Date inconnue';
  const d = new Date(key + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return key;
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  if (key === today.toISOString().slice(0, 10)) return "Aujourd'hui";
  if (key === yesterday.toISOString().slice(0, 10)) return 'Hier';
  return fmtDate(d.toISOString());
}

async function api(url) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (r.status === 401) {
    location.replace('/login?next=' + encodeURIComponent(location.pathname));
    throw new Error('session expirée');
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `erreur ${r.status}`);
  return d;
}

function params() {
  const p = new URLSearchParams();
  if (fromInput.value) p.set('from', fromInput.value);
  if (toInput.value) p.set('to', toInput.value);
  if (searchInput.value.trim()) p.set('q', searchInput.value.trim());
  p.set('limit', String(pageSize));
  p.set('offset', String(offset));
  return p;
}

function openViewer(photo) {
  viewerImg.src = `/api/gallery/content?id=${encodeURIComponent(photo.id)}`;
  viewerDl.href = `/api/gallery/content?id=${encodeURIComponent(photo.id)}&download=1`;
  viewerDl.download = photo.name;
  viewer.classList.add('show');
}

function closeViewer() {
  viewer.classList.remove('show');
  viewerImg.src = '';
}

function render(data, append) {
  const photos = data.photos || [];
  currentPhotos = append ? currentPhotos.concat(photos) : photos.slice();
  total = data.total || 0;
  countLabel.textContent = `${currentPhotos.length} / ${total} photo(s)`;
  if (!append) gallery.textContent = '';

  if (currentPhotos.length === 0 && !append) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Aucune photo pour ces critères.';
    gallery.append(empty);
    return;
  }

  // Regroupement par date de prise de vue, du plus récent au plus ancien.
  const groups = new Map();
  for (const photo of currentPhotos) {
    const key = dayKey(photo.takenAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(photo);
  }
  gallery.textContent = '';
  for (const [key, items] of groups) {
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = `${groupLabel(key)} — ${items.length}`;
    gallery.append(title);
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const photo of items) {
      const card = document.createElement('div');
      card.className = 'card';
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = photo.name;
      img.src = `/api/gallery/content?id=${encodeURIComponent(photo.id)}`;
      img.addEventListener('click', () => openViewer(photo));
      thumb.append(img);
      const meta = document.createElement('div');
      meta.className = 'meta';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = photo.name;
      name.title = photo.name;
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = photo.takenAt ? new Date(photo.takenAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
      const row = document.createElement('div');
      row.className = 'row';
      const view = document.createElement('button');
      view.type = 'button';
      view.textContent = 'Voir';
      view.addEventListener('click', () => openViewer(photo));
      const dl = document.createElement('a');
      dl.className = 'btn';
      dl.textContent = 'Sauver';
      dl.href = `/api/gallery/content?id=${encodeURIComponent(photo.id)}&download=1`;
      dl.download = photo.name;
      row.append(view, dl);
      meta.append(name, sub, row);
      card.append(thumb, meta);
      grid.append(card);
    }
    gallery.append(grid);
  }

  if (currentPhotos.length < total && !append) {
    const more = document.createElement('button');
    more.id = 'more';
    more.type = 'button';
    more.textContent = `Afficher la suite (${total - currentPhotos.length})`;
    more.addEventListener('click', loadMore);
    gallery.append(more);
  }
}

async function load(reset = true) {
  if (reset) offset = 0;
  gallery.innerHTML = '<div class="loading">Chargement…</div>';
  try {
    const data = await api(`/api/gallery?${params().toString()}`);
    render(data, false);
  } catch (error) {
    gallery.textContent = '';
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = error.message;
    gallery.append(e);
  }
}

async function loadMore() {
  offset += pageSize;
  const more = $('#more');
  if (more) more.textContent = 'Chargement…';
  try {
    const data = await api(`/api/gallery?${params().toString()}`);
    render(data, true);
  } catch (error) {
    if (more) more.textContent = error.message;
  }
}

$('#go').addEventListener('click', () => load(true));
$('#reset').addEventListener('click', () => {
  fromInput.value = '';
  toInput.value = '';
  searchInput.value = '';
  load(true);
});
$('#all').addEventListener('click', () => {
  fromInput.value = '';
  toInput.value = '';
  searchInput.value = '';
  load(true);
});
searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(true); });
$('#viewer-close').addEventListener('click', closeViewer);
viewer.addEventListener('click', (e) => { if (e.target === viewer) closeViewer(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeViewer(); });

load(true);
