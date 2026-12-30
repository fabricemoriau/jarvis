/* Photothèque du portail : liste, aperçu et téléchargement. */

const $ = (selector) => document.querySelector(selector);
const grid = $('#grid');
const albumSelect = $('#album');
const viewer = $('#viewer');
const viewerImg = $('#viewer-img');
const viewerDownload = $('#viewer-download');

function fmt(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} o`;
  const units = ['Ko', 'Mo', 'Go'];
  let i = -1;
  let n = value;
  do { n /= 1024; i += 1; } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n >= 10 ? 0 : 1)} ${units[i]}`;
}

function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR');
}

async function api(url) {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) {
    location.replace('/login?next=' + encodeURIComponent(location.pathname));
    throw new Error('session expirée');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `erreur ${response.status}`);
  return data;
}

function openViewer(photo) {
  viewerImg.src = `/api/photos/content?id=${encodeURIComponent(photo.id)}`;
  viewerDownload.href = `/api/photos/download?id=${encodeURIComponent(photo.id)}`;
  viewerDownload.download = photo.name;
  viewer.classList.add('show');
}

function closeViewer() {
  viewer.classList.remove('show');
  viewerImg.src = '';
}

function render(data) {
  grid.textContent = '';
  if (!data.photos || data.photos.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Aucune photo dans le dossier photos du serveur.';
    grid.append(empty);
    return;
  }
  for (const photo of data.photos) {
    const card = document.createElement('div');
    card.className = 'card';

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = photo.name;
    img.src = `/api/photos/thumb?id=${encodeURIComponent(photo.id)}`;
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
    sub.textContent = `${fmt(photo.bytes)} · ${fmtDate(photo.modifiedAt)} · ${photo.album}`;
    const row = document.createElement('div');
    row.className = 'row';
    const view = document.createElement('button');
    view.type = 'button';
    view.textContent = 'Voir';
    view.addEventListener('click', () => openViewer(photo));
    const dl = document.createElement('a');
    dl.className = 'btn';
    dl.textContent = 'Télécharger';
    dl.href = `/api/photos/download?id=${encodeURIComponent(photo.id)}`;
    dl.download = photo.name;
    row.append(view, dl);
    meta.append(name, sub, row);

    card.append(thumb, meta);
    grid.append(card);
  }
}

async function load() {
  const album = albumSelect.value;
  const url = album ? `/api/photos?album=${encodeURIComponent(album)}` : '/api/photos';
  try {
    const data = await api(url);
    const current = albumSelect.value;
    albumSelect.textContent = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = `Tous les albums (${data.total})`;
    albumSelect.append(all);
    for (const name of data.albums || []) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      albumSelect.append(option);
    }
    albumSelect.value = current;
    render(data);
  } catch (error) {
    grid.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = error.message;
    grid.append(empty);
  }
}

albumSelect.addEventListener('change', load);
$('#refresh').addEventListener('click', load);
$('#viewer-close').addEventListener('click', closeViewer);
viewer.addEventListener('click', (event) => {
  if (event.target === viewer) closeViewer();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeViewer();
});

load();
