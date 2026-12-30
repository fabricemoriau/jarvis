/* Vidéothèque JARVIS : liste, lecture HTTP Range et téléchargement. */

const $ = (s) => document.querySelector(s);
const gallery = $('#gallery');
const fromInput = $('#from');
const toInput = $('#to');
const searchInput = $('#search');
const countLabel = $('#count');
const viewer = $('#viewer');
const player = $('#player');
const viewerDl = $('#viewer-dl');
const viewerTitle = $('#viewer-title');
const posterProgress = $('#poster-progress');

const pageSize = 60;
let offset = 0;
let total = 0;
let current = [];

function dayKey(iso) { return String(iso || '').slice(0, 10) || 'inconnue'; }

function groupLabel(key) {
  if (key === 'inconnue') return 'Date inconnue';
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (key === today) return "Aujourd'hui";
  if (key === yesterday) return 'Hier';
  const d = new Date(key + 'T12:00:00');
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} Ko`;
  return `${(n / 1048576).toFixed(1)} Mo`;
}

/* Vignettes extraites de la vidéo par le navigateur (canvas + <video>),
  mises en cache dans localStorage. Aucun ffmpeg nécessaire. */
const POSTER_PREFIX = 'jarvis_poster_';
const posterQueue = [];
let posterBusy = false;

function cachedPoster(id) {
  try { return localStorage.getItem(POSTER_PREFIX + id); } catch { return null; }
}

function queuePoster(video, img, play) {
  if (cachedPoster(video.id)) {
    img.src = cachedPoster(video.id);
    return;
  }
  posterQueue.push({ video, img, play });
  pumpPosters();
}

async function pumpPosters() {
  if (posterBusy || posterQueue.length === 0) return;
  posterBusy = true;
  const totalToProcess = posterQueue.length;
  let processed = 0;
  while (posterQueue.length > 0) {
    const { video, img, play } = posterQueue.shift();
    processed += 1;
    if (posterProgress) posterProgress.textContent = `vignettes ${processed}/${totalToProcess}`;
    try {
      const data = await extractPoster(video.id, Number(video.sizeBytes) || 0);
      if (data) {
        try { localStorage.setItem(POSTER_PREFIX + video.id, data); } catch { /* quota */ }
        img.src = data;
        continue;
      }
    } catch { /* on garde l'icône */ }
    img.style.display = 'none';
    // Codec non décodable par le navigateur (ex. HEVC/H.265) : on le dit.
    if (play) {
      play.textContent = '▶';
      play.title = 'Vignette indisponible : codec non pris en charge par le navigateur';
    }
  }
  posterBusy = false;
  if (posterProgress) posterProgress.textContent = 'vignettes terminées';
}

/** Extrait une frame via un élément vidéo temporaire, avec retry sur plusieurs instants. */
function extractPoster(id, sizeBytes = 0) {
  // Les grosses vidéos (100 Mo) mettent plus de temps à fournir leurs métadonnées.
  const budget = sizeBytes > 20_000_000 ? 30_000 : sizeBytes > 5_000_000 ? 18_000 : 10_000;
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.preload = 'auto';
    el.muted = true;
    el.playsInline = true;
    let done = false;
    let attempt = 0;
    const times = [0.1, 0.5, 1];
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* ignore */ }
      resolve(value);
    };
    const tryFrame = () => {
      try {
        if (!el.videoWidth || !el.videoHeight) return false;
        const canvas = document.createElement('canvas');
        const w = 320;
        const h = Math.max(1, Math.round(w * (el.videoHeight / el.videoWidth)));
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(el, 0, 0, w, h);
        finish(canvas.toDataURL('image/jpeg', 0.72));
        return true;
      } catch { return false; }
    };
    el.addEventListener('loadeddata', () => { tryFrame(); });
    el.addEventListener('seeked', () => { tryFrame(); });
    el.addEventListener('error', () => {
      if (!done && attempt < times.length - 1) {
        attempt += 1;
        try { el.currentTime = times[attempt]; } catch { finish(null); }
      } else finish(null);
    });
    el.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(el.duration) || el.duration < 0.1) return finish(null);
      try { el.currentTime = Math.min(times[0], Math.max(0, el.duration - 0.05)); }
      catch { finish(null); }
    });
    const timer = setTimeout(() => finish(null), budget);
    el.src = `/api/videos/stream?id=${encodeURIComponent(id)}`;
  });
}

async function api(url) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (r.status === 401) { location.replace('/login?next=' + encodeURIComponent(location.pathname)); throw new Error('session expirée'); }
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

function openPlayer(video) {
  viewerTitle.textContent = video.name;
  player.src = `/api/videos/stream?id=${encodeURIComponent(video.id)}`;
  viewerDl.href = `/api/videos/download?id=${encodeURIComponent(video.id)}`;
  viewerDl.download = video.name;
  viewer.classList.add('show');
}

function closePlayer() {
  player.pause();
  player.src = '';
  viewer.classList.remove('show');
}

function render(data, append) {
  const list = data.videos || [];
  current = append ? current.concat(list) : list.slice();
  total = data.total || 0;
  countLabel.textContent = `${current.length} / ${total} vidéo(s)`;
  if (!append) gallery.textContent = '';
  if (current.length === 0 && !append) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = 'Aucune vidéo pour ces critères.';
    gallery.append(e);
    return;
  }
  const groups = new Map();
  for (const v of current) {
    const k = dayKey(v.takenAt);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(v);
  }
  gallery.textContent = '';
  for (const [key, items] of groups) {
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = `${groupLabel(key)} — ${items.length}`;
    gallery.append(title);
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const video of items) {
      const card = document.createElement('div');
      card.className = 'card';
      const poster = document.createElement('div');
      poster.className = 'poster';
      const play = document.createElement('span');
      play.className = 'play';
      play.textContent = '▶';
      const thumb = document.createElement('img');
      thumb.alt = '';
      thumb.className = 'poster-img';
      thumb.addEventListener('click', (e) => { e.stopPropagation(); openPlayer(video); });
      poster.append(play, thumb);
      // Vraie vignette extraite de la vidéo, avec repli sur l'icône ▶.
      const cached = cachedPoster(video.id);
      if (cached) thumb.src = cached;
      else queuePoster(video, thumb, play);
      poster.addEventListener('click', () => openPlayer(video));
      const meta = document.createElement('div');
      meta.className = 'meta';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = video.name;
      name.title = video.name;
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = `${fmtSize(video.sizeBytes)} · ${video.album} · ${video.takenAt ? new Date(video.takenAt).toLocaleTimeString('fr-FR', { hour:'2-digit', minute:'2-digit' }) : ''}`;
      const row = document.createElement('div');
      row.className = 'row';
      const view = document.createElement('button');
      view.type = 'button';
      view.textContent = 'Lire';
      view.addEventListener('click', () => openPlayer(video));
      const dl = document.createElement('a');
      dl.className = 'btn';
      dl.textContent = 'Télécharger';
      dl.href = `/api/videos/download?id=${encodeURIComponent(video.id)}`;
      dl.download = video.name;
      row.append(view, dl);
      meta.append(name, sub, row);
      card.append(poster, meta);
      grid.append(card);
    }
    gallery.append(grid);
  }
  if (current.length < total) {
    const more = document.createElement('button');
    more.id = 'more';
    more.type = 'button';
    more.textContent = `Afficher la suite (${total - current.length})`;
    more.addEventListener('click', loadMore);
    gallery.append(more);
  }
}

async function load(reset = true) {
  if (reset) offset = 0;
  gallery.innerHTML = '<div class="loading">Chargement…</div>';
  try { render(await api(`/api/videos?${params().toString()}`), false); }
  catch (error) {
    gallery.textContent = '';
    const e = document.createElement('div'); e.className = 'empty'; e.textContent = error.message; gallery.append(e);
  }
}

async function loadMore() {
  offset += pageSize;
  const more = $('#more');
  if (more) more.textContent = 'Chargement…';
  try { render(await api(`/api/videos?${params().toString()}`), true); }
  catch (error) { if (more) more.textContent = error.message; }
}

$('#go').addEventListener('click', () => load(true));
$('#reset').addEventListener('click', () => { fromInput.value=''; toInput.value=''; searchInput.value=''; load(true); });
$('#all').addEventListener('click', () => { fromInput.value=''; toInput.value=''; searchInput.value=''; load(true); });
searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(true); });
$('#clear-posters').addEventListener('click', () => {
  let removed = 0;
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(POSTER_PREFIX)) { localStorage.removeItem(key); removed += 1; }
    }
  } catch { /* stockage indisponible */ }
  alert(`${removed} vignette(s) supprimée(s). Elles seront régénérées à l'affichage.`);
  load(true);
});
$('#viewer-close').addEventListener('click', closePlayer);
viewer.addEventListener('click', (e) => { if (e.target === viewer) closePlayer(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePlayer(); });

load(true);
