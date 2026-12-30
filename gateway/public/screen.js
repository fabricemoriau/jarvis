/* Écran distant — client noVNC servi par le portail. */

import RFB from '/novnc/core/rfb.js';

const screen = document.getElementById('screen');
const empty = document.getElementById('empty');
const dot = document.getElementById('dot');
const stateText = document.getElementById('state');
const connectButton = document.getElementById('connect');
const disconnectButton = document.getElementById('disconnect');
const cadButton = document.getElementById('cad');
const zoomButton = document.getElementById('zoom');
const foot = document.getElementById('foot');
const footDefault = foot.textContent;

let rfb = null;
let actualSize = false;

function setState(up, text) {
  dot.className = `dot ${up ? 'on' : 'off'}`;
  stateText.textContent = text;
  connectButton.disabled = Boolean(rfb);
  disconnectButton.disabled = !rfb;
  cadButton.disabled = !rfb;
  zoomButton.disabled = !rfb;
}

function applyViewport() {
  if (!rfb) return;
  if (actualSize) {
    rfb.scaleViewport = false;
    rfb.clipViewport = true;
    rfb.dragViewport = true;
  } else {
    rfb.dragViewport = false;
    rfb.clipViewport = false;
    rfb.scaleViewport = true;
  }
  zoomButton.textContent = actualSize ? 'Ajuster' : 'Taille réelle';
  foot.textContent = actualSize
    ? 'Taille réelle · glissez pour déplacer la vue · « Ajuster » pour tout voir'
    : footDefault;
}

function clearScreen() {
  for (const child of Array.from(screen.children)) {
    if (child !== empty) child.remove();
  }
  if (empty.parentElement !== screen) screen.append(empty);
  empty.style.display = '';
}

function connect() {
  if (rfb) return;
  if (empty) empty.style.display = 'none';
  setState(false, 'connexion au service…');
  actualSize = false;
  zoomButton.textContent = 'Taille réelle';
  foot.textContent = footDefault;
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  try {
    rfb = new RFB(screen, `${protocol}://${location.host}/ws/vnc`);
  } catch (error) {
    setState(false, `échec : ${error.message}`);
    return;
  }

  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  rfb.qualityLevel = 7;
  rfb.compressionLevel = 2;
  rfb.focusOnClick = true;

  rfb.addEventListener('connect', () => {
    setState(true, 'écran connecté');
  });

  rfb.addEventListener('disconnect', (event) => {
    rfb = null;
    const clean = event.detail && event.detail.clean;
    setState(false, clean ? 'déconnecté' : 'connexion perdue');
    clearScreen();
  });

  rfb.addEventListener('securityfailure', (event) => {
    const reason = event.detail && event.detail.reason ? event.detail.reason : 'authentification VNC refusée';
    setState(false, reason);
  });

  rfb.addEventListener('credentialsrequired', () => {
    setState(false, 'mot de passe VNC inattendu');
    if (rfb) {
      rfb.disconnect();
      rfb = null;
    }
  });
}

function disconnect() {
  if (!rfb) return;
  rfb.disconnect();
  rfb = null;
  actualSize = false;
  zoomButton.textContent = 'Taille réelle';
  foot.textContent = footDefault;
  setState(false, 'déconnecté');
  clearScreen();
}

connectButton.addEventListener('click', connect);
disconnectButton.addEventListener('click', disconnect);

zoomButton.addEventListener('click', () => {
  if (!rfb) return;
  actualSize = !actualSize;
  applyViewport();
});

cadButton.addEventListener('click', () => {
  if (rfb) rfb.sendCtrlAltDel();
});

document.getElementById('full').addEventListener('click', () => {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => undefined);
  } else {
    document.documentElement.requestFullscreen().catch(() => undefined);
  }
});

window.addEventListener('beforeunload', () => {
  if (rfb) rfb.disconnect();
});

setState(false, 'connexion…');
connect();
