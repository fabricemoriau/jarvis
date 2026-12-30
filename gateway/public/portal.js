/* Portail Bureau — logique cliente, sans dépendance externe. */

const $ = (selector) => document.querySelector(selector);

const state = {
  tab: 'vue',
  files: { path: null, parent: null, roots: [] },
  timers: { status: null, vnc: null },
  statusError: 0,
};

const TITLES = {
  vue: 'Vue d’ensemble',
  fichiers: 'Fichiers',
  applications: 'Applications',
  ecran: 'Écran',
  terminal: 'Diagnostic',
};

function toast(message) {
  const node = $('#toast');
  if (!node) return;
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
}

async function api(url, options = {}) {
  const headers = Object.assign({ 'X-Bureau': '1' }, options.headers || {});
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (response.status === 401) {
    location.replace('/login');
    throw new Error('session expirée');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `erreur ${response.status}`);
  }
  return data;
}

function fmtBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} o`;
  const units = ['Ko', 'Mo', 'Go', 'To'];
  let index = -1;
  let current = value;
  do {
    current /= 1024;
    index += 1;
  } while (current >= 1024 && index < units.length - 1);
  return `${current.toFixed(current >= 10 ? 0 : 1)} ${units[index]}`;
}

function fmtUptime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days} j ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

function fmtDate(ms) {
  const date = new Date(Number(ms) || 0);
  if (!Number.isFinite(date.getTime()) || date.getTime() === 0) return '—';
  return date.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

function clock() {
  const node = $('#clock');
  if (node) node.textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function setLink(up, label) {
  const dot = $('#link-dot');
  const text = $('#link-text');
  if (dot) dot.className = `dot ${up ? 'on' : 'off'}`;
  if (text) text.textContent = label;
}

function setTab(name) {
  if (!TITLES[name]) name = 'vue';
  state.tab = name;
  document.querySelectorAll('.nav button[data-tab]').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === name);
  });
  document.querySelectorAll('.tab').forEach(section => {
    section.classList.toggle('active', section.id === `tab-${name}`);
  });
  const title = $('#page-title');
  if (title) title.textContent = TITLES[name];
  history.replaceState(null, '', `#${name}`);

  if (name === 'vue') {
    loadStatus();
    startStatusPolling();
    capture('#shot');
  } else {
    stopStatusPolling();
  }
  if (name === 'fichiers' && !state.files.path) loadFiles();
  if (name === 'applications') loadApps();
  if (name === 'terminal') loadDiag();
  if (name === 'ecran') {
    refreshVnc();
    capture('#shot-2');
  }
}

/* ---------- statut système ---------- */

function setMeter(id, percent) {
  const bar = $(id);
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function renderStatus(status) {
  const cpu = Number(status.cpuLoad) || 0;
  const cpuValue = $('#cpu-value');
  if (cpuValue) cpuValue.innerHTML = `${cpu} <small>%</small>`;
  setMeter('#cpu-bar', cpu);

  const memTotal = Number(status.memTotal) || 0;
  const memFree = Number(status.memFree) || 0;
  const memUsed = Math.max(0, memTotal - memFree);
  const memPercent = memTotal > 0 ? (memUsed / memTotal) * 100 : 0;
  const memValue = $('#mem-value');
  if (memValue) memValue.innerHTML = `${fmtBytes(memUsed)} <small>/ ${fmtBytes(memTotal)}</small>`;
  setMeter('#mem-bar', memPercent);

  const disk = (status.disks || []).find(item => item.name === 'C:') || (status.disks || [])[0];
  const diskValue = $('#disk-value');
  if (disk) {
    const total = Number(disk.total) || 0;
    const free = Number(disk.free) || 0;
    const percent = total > 0 ? ((total - free) / total) * 100 : 0;
    if (diskValue) diskValue.innerHTML = `${fmtBytes(free)} <small>libres</small>`;
    setMeter('#disk-bar', percent);
  } else if (diskValue) {
    diskValue.textContent = '—';
  }

  const uptimeValue = $('#uptime-value');
  if (uptimeValue) uptimeValue.innerHTML = `${fmtUptime(status.uptime)} <small>en marche</small>`;
  setMeter('#uptime-bar', 100);

  const facts = $('#machine-facts');
  const hint = $('#machine-hint');
  if (hint) hint.textContent = `mis à jour ${new Date(Number(status.capturedAt) || Date.now()).toLocaleTimeString('fr-FR')}`;
  if (facts) {
    const rows = [
      ['Hôte', status.host || '—'],
      ['Utilisateur', status.user || '—'],
      ['Système', status.os || '—'],
      ['Version', status.version || '—'],
      ['Processeur', status.cpuName || '—'],
      ['Mémoire totale', fmtBytes(status.memTotal)],
      ['Disponibilité', fmtUptime(status.uptime)],
      ['Fuseau', Intl.DateTimeFormat().resolvedOptions().timeZone || '—'],
    ];
    facts.textContent = '';
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      row.className = 'fact';
      const left = document.createElement('span');
      left.textContent = label;
      const right = document.createElement('span');
      right.textContent = value;
      row.append(left, right);
      facts.append(row);
    }
  }

  const ipBody = $('#ip-body');
  if (ipBody) {
    ipBody.textContent = '';
    const ips = status.ips || [];
    if (!ips.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 2;
      cell.className = 'muted';
      cell.textContent = 'aucune adresse';
      row.append(cell);
      ipBody.append(row);
    } else {
      for (const item of ips) {
        const row = document.createElement('tr');
        const iface = document.createElement('td');
        iface.textContent = item.iface || '—';
        const address = document.createElement('td');
        address.className = 'mono';
        address.textContent = item.ip || '—';
        row.append(iface, address);
        ipBody.append(row);
      }
    }
  }

  const procBody = $('#proc-body');
  if (procBody) {
    procBody.textContent = '';
    const processes = status.processes || [];
    if (!processes.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 4;
      cell.className = 'muted';
      cell.textContent = 'aucun processus lisible';
      row.append(cell);
      procBody.append(row);
    } else {
      for (const process of processes) {
        const row = document.createElement('tr');
        const name = document.createElement('td');
        name.textContent = process.name;
        const pid = document.createElement('td');
        pid.className = 'num';
        pid.textContent = String(process.id);
        const mem = document.createElement('td');
        mem.className = 'num';
        mem.textContent = fmtBytes(process.mem);
        const cpu = document.createElement('td');
        cpu.className = 'num';
        cpu.textContent = String(process.cpu);
        row.append(name, pid, mem, cpu);
        procBody.append(row);
      }
    }
  }
}

async function loadStatus() {
  try {
    const data = await api('/api/system/status');
    renderStatus(data.status);
    state.statusError = 0;
    setLink(true, `serveur joignable · ${data.status.host || ''}`);
  } catch (error) {
    state.statusError += 1;
    if (state.statusError > 1) setLink(false, 'serveur muet');
  }
}

function startStatusPolling() {
  stopStatusPolling();
  state.timers.status = setInterval(() => {
    if (!document.hidden && state.tab === 'vue') loadStatus();
  }, 5000);
}

function stopStatusPolling() {
  if (state.timers.status) clearInterval(state.timers.status);
  state.timers.status = null;
}

/* ---------- capture ---------- */

function capture(selector) {
  const container = $(selector);
  if (!container) return;
  container.textContent = '';
  const placeholder = document.createElement('div');
  placeholder.className = 'placeholder';
  placeholder.textContent = 'capture en cours…';
  container.append(placeholder);

  const image = new Image();
  image.alt = 'Capture de l’écran du serveur';
  image.onload = () => {
    container.textContent = '';
    container.append(image);
  };
  image.onerror = () => {
    container.textContent = '';
    const failure = document.createElement('div');
    failure.className = 'placeholder';
    failure.textContent = 'Capture indisponible.';
    container.append(failure);
  };
  image.src = `/api/screen/capture?t=${Date.now()}`;
}

/* ---------- fichiers ---------- */

async function loadFiles(target) {
  const body = $('#file-body');
  if (body) {
    body.textContent = '';
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.className = 'muted';
    cell.textContent = 'chargement…';
    row.append(cell);
    body.append(row);
  }
  try {
    const query = target ? `?path=${encodeURIComponent(target)}` : '';
    const data = await api(`/api/files${query}`);
    state.files.path = data.path;
    state.files.parent = data.parent;
    state.files.roots = data.roots || [];
    renderFiles(data);
  } catch (error) {
    if (body) {
      body.textContent = '';
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 4;
      cell.className = 'muted';
      cell.textContent = error.message;
      row.append(cell);
      body.append(row);
    }
  }
}

function renderFiles(data) {
  const pathLine = $('#current-path');
  if (pathLine) pathLine.textContent = data.path;

  const chips = $('#roots');
  if (chips) {
    chips.textContent = '';
    for (const root of state.files.roots) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip-btn';
      button.textContent = root.label;
      button.title = root.path;
      button.addEventListener('click', () => loadFiles(root.path));
      chips.append(button);
    }
  }

  const up = $('#files-up');
  if (up) up.disabled = !data.parent;

  const body = $('#file-body');
  if (!body) return;
  body.textContent = '';
  if (!data.entries.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.className = 'muted';
    cell.textContent = 'dossier vide';
    row.append(cell);
    body.append(row);
    return;
  }
  for (const entry of data.entries) {
    const row = document.createElement('tr');
    if (entry.dir) {
      row.className = 'row-dir';
      row.addEventListener('click', () => loadFiles(joinPath(data.path, entry.name)));
    }

    const name = document.createElement('td');
    name.className = 'name';
    name.textContent = entry.dir ? `[ ${entry.name} ]` : entry.name;

    const size = document.createElement('td');
    size.className = 'num';
    size.textContent = entry.dir ? '—' : fmtBytes(entry.size);

    const modified = document.createElement('td');
    modified.textContent = fmtDate(entry.mtime);

    const action = document.createElement('td');
    if (!entry.dir) {
      const link = document.createElement('a');
      link.href = `/api/files/download?path=${encodeURIComponent(joinPath(data.path, entry.name))}`;
      link.textContent = 'Télécharger';
      action.append(link);
    } else {
      action.textContent = 'Ouvrir';
    }

    row.append(name, size, modified, action);
    body.append(row);
  }
}

function joinPath(base, name) {
  const separator = base.includes('\\') ? '\\' : '/';
  return `${base.replace(/[\\/]+$/, '')}${separator}${name}`;
}

async function uploadFile(file) {
  const progress = $('#upload-progress');
  const directory = state.files.path;
  if (!directory) return;
  const send = (overwrite) => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `/api/files/upload?dir=${encodeURIComponent(directory)}&name=${encodeURIComponent(file.name)}${overwrite ? '&overwrite=1' : ''}`);
    request.setRequestHeader('X-Bureau', '1');
    request.upload.onprogress = (event) => {
      if (progress && event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        progress.textContent = `${file.name} : ${percent} %`;
      }
    };
    request.onload = () => resolve({ status: request.status, data: safeJson(request.responseText) });
    request.onerror = () => reject(new Error('envoi interrompu'));
    request.send(file);
  });

  try {
    if (progress) progress.textContent = `${file.name} : préparation…`;
    let result = await send(false);
    if (result.status === 409 && confirm(`« ${file.name} » existe déjà. Remplacer ?`)) {
      result = await send(true);
    }
    if (result.status === 401) {
      location.replace('/login');
      return;
    }
    if (result.status >= 200 && result.status < 300 && result.data.ok !== false) {
      if (progress) progress.textContent = `${file.name} : envoyé (${fmtBytes(result.data.size)})`;
    } else {
      if (progress) progress.textContent = `${file.name} : ${result.data.error || `erreur ${result.status}`}`;
    }
  } catch (error) {
    if (progress) progress.textContent = `${file.name} : ${error.message}`;
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/* ---------- applications ---------- */

let appsLoaded = false;

async function loadApps() {
  if (appsLoaded) return;
  const container = $('#apps');
  try {
    const data = await api('/api/apps');
    appsLoaded = true;
    if (!container) return;
    container.textContent = '';
    for (const application of data.apps) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'app-card';
      button.disabled = !application.available;
      button.title = application.available ? `Lancer ${application.label}` : 'Non installée';

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = application.label;

      const description = document.createElement('div');
      description.className = 'desc';
      description.textContent = application.description;

      const go = document.createElement('div');
      go.className = 'go';
      go.textContent = application.available ? 'Lancer' : 'Indisponible';

      button.append(title, description, go);
      button.addEventListener('click', async () => {
        try {
          await api('/api/apps/launch', {
            method: 'POST',
            body: JSON.stringify({ id: application.id }),
          });
          toast(`Lancement demandé : ${application.label}`);
        } catch (error) {
          toast(error.message);
        }
      });
      container.append(button);
    }
  } catch (error) {
    if (container) container.innerHTML = `<div class="empty">${error.message}</div>`;
  }
}

/* ---------- diagnostic ---------- */

let diagLoaded = false;

async function loadDiag() {
  if (diagLoaded) return;
  try {
    const data = await api('/api/diag/commands');
    diagLoaded = true;
    const select = $('#diag-select');
    if (!select) return;
    select.textContent = '';
    for (const command of data.commands) {
      const option = document.createElement('option');
      option.value = command.id;
      option.textContent = command.label;
      select.append(option);
    }
  } catch (error) {
    toast(error.message);
  }
}

async function runDiag() {
  const select = $('#diag-select');
  const output = $('#diag-output');
  const button = $('#diag-run');
  if (!select || !output) return;
  if (button) button.disabled = true;
  output.textContent = 'exécution…';
  try {
    const data = await api('/api/diag/run', {
      method: 'POST',
      body: JSON.stringify({ id: select.value }),
    });
    output.textContent = `${select.options[select.selectedIndex]?.textContent || select.value}\n\n${data.output}${data.code ? `\n\n(code ${data.code})` : ''}`;
  } catch (error) {
    output.textContent = `Erreur : ${error.message}`;
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- écran / VNC ---------- */

async function refreshVnc() {
  try {
    const data = await api('/api/vnc/status');
    const dot = $('#vnc-dot');
    const text = $('#vnc-state');
    if (dot) dot.className = `dot ${data.running ? 'on' : 'off'}`;
    if (text) {
      text.textContent = data.running
        ? 'service actif · 127.0.0.1:5900'
        : data.available
          ? 'service arrêté · binaire présent'
          : 'binaire VNC absent';
    }
    const start = $('#vnc-start');
    const stop = $('#vnc-stop');
    if (start) start.disabled = data.running || !data.available;
    if (stop) stop.disabled = !data.running;
  } catch {
    const text = $('#vnc-state');
    if (text) text.textContent = 'état indisponible';
  }
}

async function setVnc(action) {
  try {
    const data = await api(`/api/vnc/${action}`, { method: 'POST', body: '{}' });
    toast(action === 'start' ? (data.running ? 'Service d’écran démarré' : 'Démarrage impossible') : 'Service arrêté');
  } catch (error) {
    toast(error.message);
  }
  refreshVnc();
}

/* ---------- initialisation ---------- */

function bind() {
  document.querySelectorAll('.nav button[data-tab]').forEach(button => {
    button.addEventListener('click', () => setTab(button.dataset.tab));
  });

  const jarvis = $('#jarvis-link');
  if (jarvis) jarvis.href = `${location.protocol}//${location.hostname}:3000`;

  const logout = $('#logout');
  if (logout) {
    logout.addEventListener('click', async () => {
      try {
        await api('/api/logout', { method: 'POST', body: '{}' });
      } catch {
        /* déconnexion locale malgré tout */
      }
      location.replace('/login');
    });
  }

  const refresh = $('#shot-refresh');
  if (refresh) refresh.addEventListener('click', () => capture('#shot'));
  const refresh2 = $('#shot-refresh-2');
  if (refresh2) refresh2.addEventListener('click', () => capture('#shot-2'));

  const up = $('#files-up');
  if (up) {
    up.addEventListener('click', () => {
      if (state.files.parent) loadFiles(state.files.parent);
    });
  }
  const filesRefresh = $('#files-refresh');
  if (filesRefresh) filesRefresh.addEventListener('click', () => loadFiles(state.files.path));

  const upload = $('#upload-input');
  if (upload) {
    upload.addEventListener('change', async () => {
      const files = Array.from(upload.files || []);
      upload.value = '';
      for (const file of files) {
        await uploadFile(file);
      }
      loadFiles(state.files.path);
    });
  }

  const diagRun = $('#diag-run');
  if (diagRun) diagRun.addEventListener('click', runDiag);
  const diagClear = $('#diag-clear');
  if (diagClear) diagClear.addEventListener('click', () => {
    const output = $('#diag-output');
    if (output) output.textContent = 'Aucune commande exécutée.';
  });

  const vncStart = $('#vnc-start');
  if (vncStart) vncStart.addEventListener('click', () => setVnc('start'));
  const vncStop = $('#vnc-stop');
  if (vncStop) vncStop.addEventListener('click', () => setVnc('stop'));

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.tab === 'vue') loadStatus();
  });

  clock();
  setInterval(clock, 1000);

  const initial = (location.hash || '').replace('#', '');
  setTab(TITLES[initial] ? initial : 'vue');
  refreshVnc();
  setInterval(() => {
    if (state.tab === 'ecran' && !document.hidden) refreshVnc();
  }, 8000);
}

document.addEventListener('DOMContentLoaded', bind);
