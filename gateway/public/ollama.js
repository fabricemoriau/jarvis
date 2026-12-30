/* Page Ollama — dialogue local, distinct du Bureau et de JARVIS. */

const $ = (selector) => document.querySelector(selector);
const history = [];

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
  if (!response.ok || data.ok === false) throw new Error(data.error || `erreur ${response.status}`);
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

function toast(message) {
  const node = $('#toast');
  if (!node) return;
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
}

function bubble(role, text, meta) {
  const chat = $('#chat');
  const node = document.createElement('div');
  node.className = `bubble ${role === 'user' ? 'user' : 'bot'}`;
  node.textContent = text;
  if (meta) {
    const footer = document.createElement('span');
    footer.className = 'meta';
    footer.textContent = meta;
    node.append(footer);
  }
  chat.append(node);
  chat.scrollTop = chat.scrollHeight;
  return node;
}

async function loadStatus() {
  const dot = $('#ollama-dot');
  const state = $('#ollama-state');
  const engineDot = $('#engine-dot');
  const engineState = $('#engine-state');
  const hint = $('#engine-hint');
  const gpuLine = $('#gpu-line');
  const select = $('#model');
  try {
    const data = await api('/api/ollama/status');
    if (!data.up) throw new Error('moteur arrêté');
    dot.className = 'dot on';
    state.textContent = 'moteur joignable';
    engineDot.className = 'dot on';
    engineState.textContent = 'API locale active';

    const names = data.models.map(model => model.name);
    const previous = select.value;
    select.textContent = '';
    for (const model of data.models) {
      const option = document.createElement('option');
      option.value = model.name;
      option.textContent = `${model.name} · ${fmtBytes(model.size)}`;
      select.append(option);
    }
    if (names.includes(previous)) select.value = previous;
    else if (names.includes('qwen2.5:1.5b')) select.value = 'qwen2.5:1.5b';
    else if (names.length) select.value = names[0];

    hint.textContent = `${data.models.length} modèle${data.models.length > 1 ? 's' : ''} installé${data.models.length > 1 ? 's' : ''}`;

    if (data.gpu && data.gpu.length) {
      const gpu = data.gpu[0];
      gpuLine.textContent = `${gpu.name} · ${fmtBytes(gpu.used)} / ${fmtBytes(gpu.total)} VRAM · ${gpu.utilization} %`;
    } else {
      gpuLine.textContent = 'GPU non détecté';
    }
  } catch (error) {
    dot.className = 'dot off';
    state.textContent = 'moteur injoignable';
    engineDot.className = 'dot off';
    engineState.textContent = 'API locale muette';
    hint.textContent = 'démarrage requis';
    gpuLine.textContent = '';
  }
}

async function send() {
  const prompt = $('#prompt');
  const button = $('#send');
  const model = $('#model').value;
  const content = prompt.value.trim();
  if (!content) return;
  if (!model) {
    toast('Aucun modèle installé.');
    return;
  }

  prompt.value = '';
  bubble('user', content);
  history.push({ role: 'user', content });
  button.disabled = true;
  const pending = bubble('bot', 'génération en cours…');

  try {
    const data = await api('/api/ollama/chat', {
      method: 'POST',
      body: JSON.stringify({ model, messages: history.slice(-12) }),
    });
    pending.textContent = data.content || '(réponse vide)';
    const stats = data.stats || {};
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${model} · ${stats.tokens || 0} jetons · ${stats.tokensPerSecond || 0} j/s · ${stats.seconds || 0} s`;
    pending.append(meta);
    history.push({ role: 'assistant', content: data.content || '' });
  } catch (error) {
    pending.textContent = `Erreur : ${error.message}`;
    pending.style.borderColor = '#5a3030';
  } finally {
    button.disabled = false;
    prompt.focus();
    const chat = $('#chat');
    chat.scrollTop = chat.scrollHeight;
  }
}

function bind() {
  const jarvis = $('#jarvis-link');
  if (jarvis) jarvis.href = `${location.protocol}//${location.hostname}:3000`;

  const button = $('#send');
  if (button) button.addEventListener('click', send);

  const prompt = $('#prompt');
  if (prompt) {
    prompt.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        send();
      }
    });
  }

  loadStatus();
  setInterval(loadStatus, 15000);
}

document.addEventListener('DOMContentLoaded', bind);
