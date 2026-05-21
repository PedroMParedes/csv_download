const BASE_URL = 'https://ffmspstdlspub01.blob.core.windows.net/data';
const CORS_PROXIES = [
  'https://corsproxy.io/?url=',
  'https://api.allorigins.win/raw?url=',
];
const TOTAL_MODELS = 24;
const HISTORY_KEY = 'csv_download_history';
const MAX_HISTORY = 8;
const MAX_ID_LENGTH = 6;
const MAX_INPUT_LENGTH = 200;
const TRUSTED_URL_PREFIX = `${BASE_URL}/`;

const ID_PATTERN = /^[1-9]\d{0,5}$/;
const FOLDER_PATTERN = /^Modelo_([1-9]|1\d|2[0-4])$/;
const FILENAME_PATTERN = /^[1-9]\d{0,5}\.csv$/;

const $searchInput    = document.getElementById('search-input');
const $searchBtn      = document.getElementById('search-btn');
const $progressWrap   = document.getElementById('progress-wrap');
const $progressFill   = document.getElementById('progress-fill');
const $progressCount  = document.getElementById('progress-count');
const $progressLabel  = document.getElementById('progress-label');
const $resultsList    = document.getElementById('results-list');
const $resultsSection = document.getElementById('results-section');
const $emptyState     = document.getElementById('empty-state');
const $emptyMessage   = document.getElementById('empty-message');
const $historySection   = document.getElementById('history-section');
const $historyList      = document.getElementById('history-list');
const $clearHistoryBtn  = document.getElementById('clear-history-btn');

let searchAbortController = null;
let completedFolders = 0;
let errorCount = 0;
let totalOps = TOTAL_MODELS;

/* ── Validation ── */

function isValidId(id) {
  return typeof id === 'string' && id.length <= MAX_ID_LENGTH && ID_PATTERN.test(id);
}

function isTrustedUrl(url) {
  if (typeof url !== 'string' || url.length > 512) return false;
  if (!url.startsWith(TRUSTED_URL_PREFIX)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && parsed.hostname === 'ffmspstdlspub01.blob.core.windows.net'
      && parsed.pathname.startsWith('/data/');
  } catch {
    return false;
  }
}

function isValidHistoryEntry(entry) {
  return entry
    && typeof entry === 'object'
    && typeof entry.filename === 'string'
    && typeof entry.folder === 'string'
    && FOLDER_PATTERN.test(entry.folder)
    && FILENAME_PATTERN.test(entry.filename)
    && isTrustedUrl(entry.url)
    && entry.url === `${BASE_URL}/${entry.folder}/${entry.filename}`;
}

/* ── History ── */

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidHistoryEntry).slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

function saveToHistory(entry) {
  if (!isValidHistoryEntry(entry)) return;
  try {
    const history = loadHistory().filter(h => h.url !== entry.url);
    history.unshift(entry);
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    renderHistory();
  } catch (err) {
    console.warn('Não foi possível guardar no histórico:', err && err.message);
  }
}

function renderHistory() {
  const history = loadHistory();
  if (history.length === 0) {
    $historySection.classList.remove('visible');
    return;
  }
  $historySection.classList.add('visible');
  $historyList.innerHTML = history.map(h => `
    <div class="history-item">
      <i class="ti ti-clock history-item__icon"></i>
      <div class="history-item__info">
        <div class="history-item__name">${escapeHtml(h.filename)}</div>
        <div class="history-item__meta">${escapeHtml(h.folder)}</div>
      </div>
      <a class="history-item__link" href="${escapeHtml(h.url)}" download="${escapeHtml(h.filename)}" rel="noopener noreferrer">
        <i class="ti ti-download"></i> Download
      </a>
    </div>
  `).join('');
}

/* ── Utilities ── */

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function buildDownloadUrl(folder, filename) {
  return `${BASE_URL}/${folder}/${filename}`;
}

function buildCheckUrl(directUrl, proxyIndex) {
  return `${CORS_PROXIES[proxyIndex]}${encodeURIComponent(directUrl)}`;
}

async function tryDirect(directUrl, signal) {
  const res = await fetch(directUrl, { method: 'GET', signal });
  if (res.body) res.body.cancel().catch(() => {});
  if (res.status === 404) return false;
  if (res.ok) return true;
  throw new Error(`direct: HTTP ${res.status}`);
}

async function tryProxy(directUrl, proxyIndex, signal) {
  const res = await fetch(buildCheckUrl(directUrl, proxyIndex), { method: 'GET', signal });
  if (res.status >= 400) {
    if (res.body) res.body.cancel().catch(() => {});
    throw new Error(`proxy ${proxyIndex}: HTTP ${res.status}`);
  }
  const text = await res.text();
  if (text.length === 0) throw new Error(`proxy ${proxyIndex}: empty body`);
  return !(text.includes('BlobNotFound') || text.includes('ResourceNotFound'));
}

async function blobExists(directUrl, signal) {
  const folderMatch = directUrl.match(/Modelo_\d+/);
  const folderName = folderMatch ? folderMatch[0] : directUrl;

  try {
    const exists = await tryDirect(directUrl, signal);
    console.log(`[${folderName}] direct, exists=${exists}`);
    return exists;
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
  }

  let lastError;
  for (let i = 0; i < CORS_PROXIES.length; i++) {
    try {
      const exists = await tryProxy(directUrl, i, signal);
      console.log(`[${folderName}] proxy=${i}, exists=${exists}`);
      return exists;
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('all strategies failed');
}

/* ── Progress ── */

function resetProgress(total) {
  totalOps = total;
  completedFolders = 0;
  errorCount = 0;
  $progressFill.style.width = '0%';
  $progressCount.textContent = `0 / ${totalOps}`;
  $progressLabel.textContent = 'A verificar pastas…';
}

function updateProgress(hasError) {
  completedFolders++;
  if (hasError) errorCount++;
  const pct = Math.round((completedFolders / totalOps) * 100);
  $progressFill.style.width = `${pct}%`;
  $progressCount.textContent = `${completedFolders} / ${totalOps}`;
  if (errorCount > 0) {
    $progressLabel.textContent = `A verificar pastas… (${errorCount} erro${errorCount > 1 ? 's' : ''})`;
  }
}

/* ── Result rendering ── */

function addResult(folder, filename, downloadUrl) {
  if (!isTrustedUrl(downloadUrl) || !FOLDER_PATTERN.test(folder) || !FILENAME_PATTERN.test(filename)) return;

  $resultsSection.classList.add('visible');
  $emptyState.classList.remove('visible');

  const item = document.createElement('div');
  item.className = 'result-item';
  item.innerHTML = `
    <div class="result-icon"><i class="ti ti-file-spreadsheet"></i></div>
    <div class="result-info">
      <div class="result-filename">${escapeHtml(filename)}</div>
      <div class="result-folder"><i class="ti ti-folder"></i> ${escapeHtml(folder)}</div>
    </div>
    <a class="btn--download" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(filename)}" rel="noopener noreferrer">
      <i class="ti ti-download"></i> Download
    </a>
  `;

  item.querySelector('.btn--download').addEventListener('click', () => {
    saveToHistory({ filename, folder, url: downloadUrl });
  });

  $resultsList.appendChild(item);
}

/* ── Core search ── */

async function searchFolder(modelIndex, searchId) {
  const folder = `Modelo_${modelIndex}`;
  const filename = `${searchId}.csv`;
  const downloadUrl = buildDownloadUrl(folder, filename);

  const exists = await blobExists(downloadUrl, searchAbortController.signal);
  if (!exists) return;

  addResult(folder, filename, downloadUrl);
}

async function runSearch(rawInput) {
  const safeInput = String(rawInput || '').slice(0, MAX_INPUT_LENGTH);
  const allIds = safeInput.split(',').map(s => s.trim()).filter(Boolean);
  const searchIds = [...new Set(allIds.filter(isValidId))];
  const invalidCount = allIds.length - searchIds.length;

  if (searchIds.length === 0) {
    if (allIds.length > 0) {
      $resultsSection.classList.remove('visible');
      $resultsList.innerHTML = '';
      $progressWrap.classList.remove('visible');
      $emptyState.classList.add('visible');
      $emptyState.classList.remove('empty-state--error');
      $emptyMessage.textContent = 'Indica um ID válido (número inteiro entre 1 e 999999).';
    }
    return;
  }

  if (searchAbortController) searchAbortController.abort();
  searchAbortController = new AbortController();

  $searchBtn.disabled = true;
  $progressWrap.classList.add('visible');
  $resultsSection.classList.remove('visible');
  $emptyState.classList.remove('visible');
  $resultsList.innerHTML = '';
  resetProgress(TOTAL_MODELS * searchIds.length);

  const promises = searchIds.flatMap(searchId =>
    Array.from({ length: TOTAL_MODELS }, (_, i) =>
      searchFolder(i + 1, searchId)
        .then(() => updateProgress(false))
        .catch(err => {
          const isAbort = err && err.name === 'AbortError';
          if (!isAbort) console.warn(`Modelo_${i + 1} (${searchId}): ${err && err.message}`);
          updateProgress(!isAbort);
        })
    )
  );

  await Promise.allSettled(promises);

  if ($resultsList.children.length === 0) {
    $emptyState.classList.add('visible');
    if (errorCount === totalOps) {
      $emptyState.classList.add('empty-state--error');
      $emptyMessage.textContent = 'Todos os proxies falharam. Tenta abrir o ficheiro através de um servidor HTTP local (ex: Live Server) em vez de file://.';
    } else if (errorCount > 0) {
      $emptyState.classList.remove('empty-state--error');
      $emptyMessage.textContent = `Ficheiro não encontrado. (${errorCount} pasta${errorCount > 1 ? 's' : ''} com erro)`;
    } else {
      $emptyState.classList.remove('empty-state--error');
      const suffix = invalidCount > 0 ? ` (${invalidCount} ID${invalidCount > 1 ? 's' : ''} inválido${invalidCount > 1 ? 's' : ''} ignorado${invalidCount > 1 ? 's' : ''})` : '';
      $emptyMessage.textContent = `Nenhum ficheiro encontrado para ${searchIds.length > 1 ? 'esses IDs' : 'esse ID'}.${suffix}`;
    }
  }

  $searchBtn.disabled = false;
}

/* ── Event wiring ── */

$searchBtn.addEventListener('click', () => {
  runSearch($searchInput.value);
});

$searchInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') runSearch($searchInput.value);
});

$clearHistoryBtn.addEventListener('click', () => {
  if (!window.confirm('Tens a certeza que queres apagar o histórico de downloads?')) return;
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch (err) {
    console.warn('Não foi possível limpar o histórico:', err && err.message);
  }
  renderHistory();
});

/* ── Init ── */
renderHistory();
