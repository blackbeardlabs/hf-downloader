const jobsEl = document.querySelector('#jobs');
const filesEl = document.querySelector('#files');
const toastContainerEl = document.querySelector('#toast-container');
const selectedJobEl = document.querySelector('#selected-job');
const healthEl = document.querySelector('#health');
const systemPanelEl = document.querySelector('#system-panel');
const aria2StatusEl = document.querySelector('#aria2-status');
const aria2CommandEl = document.querySelector('#aria2-command');
const aria2InstallStatusEl = document.querySelector('#aria2-install-status');
const installAria2Btn = document.querySelector('#install-aria2-btn');
const tokenPanelEl = document.querySelector('#token-panel');
const tokenForm = document.querySelector('#token-form');
const tokenStatusEl = document.querySelector('#token-status');
const settingsTokenStatusEl = document.querySelector('#settings-token-status');
const urlForm = document.querySelector('#url-form');
const hostForm = document.querySelector('#host-form');
const hostMessage = document.querySelector('#host-message');
const hfForm = document.querySelector('#hf-form');
const hfFilesEl = document.querySelector('#hf-files');
const hfFileToolsEl = document.querySelector('#hf-file-tools');
const hfFileCountEl = document.querySelector('#hf-file-count');
const hfFileFilterEl = document.querySelector('#hf-file-filter');
const hfPreviewModalEl = document.querySelector('#hf-preview-modal');
const settingsModalEl = document.querySelector('#settings-modal');
const settingsForm = document.querySelector('#settings-form');
const modelsModalEl = document.querySelector('#models-modal');
const modelsEl = document.querySelector('#models');
const modelSearchEl = document.querySelector('#model-search');
const modelDomainEl = document.querySelector('#model-domain');
const modelFormatEl = document.querySelector('#model-format');
const modelScanStatusEl = document.querySelector('#model-scan-status');
const modelProgressFillEl = document.querySelector('#model-progress-fill');
const modelCountEl = document.querySelector('#model-count');
const modelExportModalEl = document.querySelector('#model-export-modal');
const modelExportListEl = document.querySelector('#model-export-list');
const modelExportTextEl = document.querySelector('#model-export-text');
const modelExportCountEl = document.querySelector('#model-export-count');
const modelExportFormatEl = document.querySelector('#model-export-format');
const modelShowIgnoredEl = document.querySelector('#model-show-ignored');
const readmeModalEl = document.querySelector('#model-readme-modal');
const readmeTitleEl = document.querySelector('#model-readme-title');
const readmeBodyEl = document.querySelector('#model-readme-body');
const confirmModalEl = document.querySelector('#confirm-modal');
const confirmTitleEl = document.querySelector('#confirm-title');
const confirmMessageEl = document.querySelector('#confirm-message');
const confirmOkBtn = document.querySelector('#confirm-ok-btn');
const errorModalEl = document.querySelector('#error-modal');
const errorTitleEl = document.querySelector('#error-title');
const errorDetailTextEl = document.querySelector('#error-detail-text');

let selectedJobId = Number(localStorage.getItem('selectedJobId')) || null;
let currentJobs = [];
let currentFiles = [];
let confirmResolver = null;
let hfPreviewFieldKey = '';
const modalPreviousFocus = new WeakMap();
let hfPreviewFiles = [];
let settingsDefaults = null;
let seenJobStatuses = new Map();
let didLoadJobsOnce = false;
let currentModels = [];
let currentModelTotal = 0;
let modelSort = { key: 'name', direction: 'asc' };
let currentExportModels = [];
let primaryModelsRoot = '';
let modelRootsLoaded = false;
const recentToasts = new Map();
let healthConnected = false;
let pollTimer = null;
let pollInFlight = false;
let scanTimer = null;
let scanPollInFlight = false;
const POLL_INTERVAL_MS = 2000;

function persistForm(form, key) {
  form.addEventListener('input', () => {
    const data = Object.fromEntries(new FormData(form).entries());
    localStorage.setItem(key, JSON.stringify(data));
  });
}

function restoreForm(form, key) {
  const raw = localStorage.getItem(key);
  if (!raw) return;
  try {
    const data = JSON.parse(raw);
    for (const [name, value] of Object.entries(data)) {
      const field = form.elements[name];
      if (field) field.value = value;
    }
  } catch {
    localStorage.removeItem(key);
  }
}

function showToast(text, kind = 'info') {
  if (!text || !toastContainerEl) return;
  const toast = document.createElement('div');
  const safeKind = ['ok', 'error', 'info'].includes(kind) ? kind : 'info';
  const toastKey = `${safeKind}:${text}`;
  const now = Date.now();
  if (now - (recentToasts.get(toastKey) || 0) < 10000) return;
  recentToasts.set(toastKey, now);

  toast.className = `toast ${safeKind}`;
  toast.setAttribute('role', safeKind === 'error' ? 'alert' : 'status');
  toast.innerHTML = `
    <div class="toast-icon">
      <i class="fa-solid ${safeKind === 'ok' ? 'fa-check' : safeKind === 'error' ? 'fa-triangle-exclamation' : 'fa-circle-info'}" aria-hidden="true"></i>
    </div>
    <div class="toast-text">${escapeHtml(text)}</div>
    <button class="toast-close" type="button" aria-label="Close notification">
      <i class="fa-solid fa-xmark" aria-hidden="true"></i>
    </button>
  `;

  const close = () => {
    toast.classList.add('toast-out');
    window.setTimeout(() => toast.remove(), 180);
  };

  toast.querySelector('.toast-close').addEventListener('click', close);
  toastContainerEl.appendChild(toast);
  window.setTimeout(close, safeKind === 'error' ? 7000 : 4200);
}

function showMessage(text, kind = '') {
  if (kind === 'ok' || kind === 'error') {
    showToast(text, kind);
  }
}

function renderTokenStatus(status) {
  if (!status || !status.hasToken) {
    tokenPanelEl.classList.remove('hidden');
    tokenStatusEl.textContent = 'No token saved';
    tokenStatusEl.className = 'token-status missing';
    settingsTokenStatusEl.textContent = 'No token saved';
    settingsTokenStatusEl.className = 'token-status missing';
    return;
  }
  tokenPanelEl.classList.add('hidden');
  tokenStatusEl.textContent = status.source === 'env' ? 'Token from env' : 'Token saved';
  tokenStatusEl.className = 'token-status ok';
  settingsTokenStatusEl.textContent = status.source === 'env' ? 'Token from env' : 'Token saved';
  settingsTokenStatusEl.className = 'token-status ok';
}

function renderAria2Status(status) {
  if (status && status.installed) {
    systemPanelEl.classList.add('hidden');
    aria2StatusEl.textContent = status.version || 'aria2c installed';
    aria2CommandEl.textContent = '';
    aria2InstallStatusEl.textContent = '';
    aria2InstallStatusEl.className = 'system-status';
    if (installAria2Btn) {
      installAria2Btn.disabled = false;
      installAria2Btn.textContent = 'Install aria2';
    }
    return;
  }
  systemPanelEl.classList.remove('hidden');
  aria2StatusEl.textContent = 'aria2c was not found.';
  aria2CommandEl.textContent = status?.command || '';
}

async function refreshTokenStatus() {
  const status = await api('/api/settings/hf-token');
  renderTokenStatus(status);
  return status;
}

async function refreshModelRoots() {
  const data = await api('/api/settings/model-roots');
  fillModelRoots(data.roots);
  return data;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed: ${response.status}`);
  }
  return data;
}

function bytes(value) {
  const n = Number(value || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

function speed(value) {
  const n = Number(value || 0);
  if (n <= 0) return '-';
  return `${bytes(n)}/s`;
}

function eta(value) {
  if (value === 0) return 'done';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 60) return `${n}s`;
  const minutes = Math.floor(n / 60);
  const seconds = n % 60;
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours < 24) return mins ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const hrs = hours % 24;
  return hrs ? `${days}d ${hrs}h` : `${days}d`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function progressBar(percent, label = '') {
  const value = Number(percent);
  const hasValue = Number.isFinite(value);
  const safeValue = hasValue ? Math.max(0, Math.min(100, value)) : 0;
  const text = hasValue ? `${safeValue.toFixed(safeValue >= 10 || safeValue === 0 ? 0 : 1)}%` : '-';
  return `
    <div class="progress-cell">
      <div class="progress-bar" aria-label="${escapeHtml(label || 'progress')}">
        <div class="progress-fill" style="width: ${safeValue}%"></div>
      </div>
      <div class="progress-meta">
        <span>${text}</span>
        ${label ? `<small>${escapeHtml(label)}</small>` : ''}
      </div>
    </div>
  `;
}

function downloadedLabel(item) {
  const downloaded = bytes(item.downloaded ?? item.downloaded_bytes);
  const total = Number(item.size || item.total_bytes || 0);
  if (!total) return downloaded;
  const suffix = item.unknown_size_files > 0 ? ` + ${item.unknown_size_files} unknown` : '';
  return `${downloaded} / ${bytes(total)}${suffix}`;
}

function modelMeta(value) {
  return value ? escapeHtml(value) : '<span class="muted">-</span>';
}

function truncateText(value, title = value) {
  const text = value || '';
  return `<span class="truncate" title="${escapeHtml(title || text)}">${escapeHtml(text)}</span>`;
}

function sortedModels(models) {
  return window.ModelSort.sortedModels(models, modelSort);
}

function cleanExportCell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\t/g, ' ')
    .trim();
}

function modelExportTable(models) {
  return [
    ['Name', 'Domain', 'Format', 'Arch', 'Creator', 'Quant', 'Precision', 'Size', 'Path'],
    ...models.map((model) => [
      model.name,
      model.domain,
      model.format,
      model.architecture,
      model.creator,
      model.quant,
      model.precision,
      bytes(model.size_bytes),
      model.path
    ].map(cleanExportCell))
  ];
}

function escapeCsvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function modelExportRows(models, format = 'aligned') {
  const table = modelExportTable(models);
  if (format === 'csv') {
    return table.map((row) => row.map(escapeCsvCell).join(',')).join('\n');
  }
  if (format === 'tsv') {
    return table.map((row) => row.join('\t')).join('\n');
  }

  const widths = table[0].map((_, columnIndex) => (
    columnIndex === table[0].length - 1
      ? 0
      : Math.max(...table.map((row) => String(row[columnIndex] || '').length))
  ));

  return table.map((row) => row.map((cell, columnIndex) => {
    if (columnIndex === row.length - 1) return cell;
    return String(cell || '').padEnd(widths[columnIndex] + 2, ' ');
  }).join('')).join('\n');
}

function exportFileName(format = 'aligned') {
  const stamp = new Date().toISOString().slice(0, 10);
  const extension = format === 'csv' ? 'csv' : 'txt';
  return `hf-downloader-models-${stamp}.${extension}`;
}

function pathSeparatorFor(root) {
  return String(root || '').includes('\\') ? '\\' : '/';
}

function joinDisplayPath(root, relativePath) {
  const cleanRoot = String(root || '').trim().replace(/[\\/]+$/, '');
  const cleanRel = String(relativePath || '').trim().replace(/^[\\/]+/, '').replace(/[\\/]+/g, pathSeparatorFor(cleanRoot));
  if (!cleanRoot) return '';
  if (!cleanRel) return cleanRoot;
  return `${cleanRoot}${pathSeparatorFor(cleanRoot)}${cleanRel}`;
}

function repoTargetRelativePath(repoId) {
  const clean = String(repoId || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean) return '';
  const parts = clean.split('/').filter(Boolean).slice(0, 2);
  if (parts.some((part) => part === '.' || part === '..')) return '';
  return parts.join('/');
}

function updateDestination(form, clear = false) {
  const remote = form.elements.host_id.selectedOptions[0]?.dataset.kind === 'ssh';
  const target = form.elements.targetDir;
  form.querySelector('.remote-hint').classList.toggle('hidden', !remote);
  if (clear) target.value = '';
  if (form === hfForm) {
    target.readOnly = !remote;
    target.required = remote;
    if (remote) target.placeholder = '/srv/models/owner/repo';
    else updateHfTargetDir();
  }
  const browse = form.querySelector('[data-action="pick-directory"]');
  if (browse) browse.disabled = remote;
}

function renderHost(host) {
  const row = document.createElement('div');
  row.className = 'button-row';
  const label = document.createElement('span');
  const user = host.ssh_user ? `${host.ssh_user}@` : '';
  label.textContent = `${host.name} (${user}${host.ssh_host}:${host.ssh_port})`;
  row.append(label);

  function action(title, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = title;
    button.addEventListener('click', async () => {
      button.disabled = true;
      hostMessage.textContent = '';
      try {
        await handler();
      } catch (error) {
        hostMessage.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    row.append(button);
  }

  action('Test', async () => {
    hostMessage.textContent = 'Testing SSH connection...';
    const result = await api(`/api/hosts/${host.id}/test`, { method: 'POST' });
    hostMessage.textContent = result.ok ? result.output : result.error;
  });
  action('Edit', () => {
    hostForm.dataset.id = host.id;
    for (const field of hostForm.elements) {
      if (field.name) field.value = host[field.name] ?? '';
    }
    hostMessage.textContent = `Editing ${host.name}`;
    hostForm.elements.namedItem('name').focus();
  });
  action('Delete', async () => {
    if (!confirm(`Delete host ${host.name}?`)) return;
    await api(`/api/hosts/${host.id}`, { method: 'DELETE' });
    if (Number(hostForm.dataset.id) === host.id) hostForm.reset();
    await loadHosts();
  });
  return row;
}

async function loadHosts(initial = false) {
  try {
    const { hosts } = await api('/api/hosts');
    document.querySelector('#host-list').replaceChildren(...hosts.filter((h) => h.kind === 'ssh').map(renderHost));
    for (const form of [hfForm, urlForm]) {
      const select = form.elements.host_id;
      const previous = select.value;
      select.replaceChildren(...hosts.map((host) => {
        const option = document.createElement('option');
        option.textContent = host.name;
        option.value = host.id;
        option.dataset.kind = host.kind;
        option.selected = String(host.id) === previous;
        return option;
      }));
      if (initial) restoreForm(form, form === hfForm ? 'hfFormDraft' : 'urlFormDraft');
      const missing = select.selectedIndex < 0 || (previous && select.value !== previous);
      if (missing) select.selectedIndex = 0;
      updateDestination(form, missing);
    }
  } catch (error) {
    hostMessage.textContent = error.message;
  }
}

hostForm.addEventListener('reset', () => {
  delete hostForm.dataset.id;
  hostMessage.textContent = '';
});

hostForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = hostForm.dataset.id;
  const fields = Object.fromEntries(new FormData(hostForm));
  fields.ssh_port = Number(fields.ssh_port);
  try {
    await api(id ? `/api/hosts/${id}` : '/api/hosts', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(fields)
    });
    hostForm.reset();
    hostMessage.textContent = 'Host saved';
    await loadHosts();
  } catch (error) {
    hostMessage.textContent = error.message;
  }
});

function updateHfTargetDir() {
  if (!hfForm.elements.targetDir.readOnly) return;
  const target = hfForm.elements.targetDir;
  if (!target) return;
  target.placeholder = modelRootsLoaded && !primaryModelsRoot ? 'Set Models root in Settings' : '';
  target.value = joinDisplayPath(primaryModelsRoot, repoTargetRelativePath(hfForm.elements.repoId?.value));
}

function isActionEnabled(job, action) {
  if (action === 'start') return job.status === 'queued' || job.status === 'failed';
  if (action === 'pause') return job.status === 'running';
  if (action === 'resume') return job.status === 'paused';
  if (action === 'cancel') return !['completed', 'cancelled'].includes(job.status);
  if (action === 'delete') return true;
  return true;
}

const actionIcons = {
  start: 'fa-play',
  pause: 'fa-pause',
  resume: 'fa-rotate-right',
  cancel: 'fa-ban',
  delete: 'fa-trash',
  'open-folder': 'fa-folder-open'
};

function button(label, action, job) {
  const disabled = isActionEnabled(job, action) ? '' : ' disabled';
  const classes = ['icon-button'];
  if (action === 'delete') classes.push('danger');
  if (action === 'cancel') classes.push('secondary');
  const icon = actionIcons[action] || 'fa-circle';
  return `
    <button class="${classes.join(' ')}" data-action="${action}" data-id="${job.id}" type="button" title="${label}" aria-label="${label}"${disabled}>
      <i class="fa-solid ${icon}" aria-hidden="true"></i>
    </button>
  `;
}

function lifecycleButton(job) {
  if (job.status === 'running') return button('Pause', 'pause', job);
  if (job.status === 'paused') return button('Resume', 'resume', job);
  if (job.status === 'queued' || job.status === 'failed') return button('Start', 'start', job);
  return '<span class="muted">No action</span>';
}

function actionButtons(job) {
  const openFolder = job.host_kind === 'ssh' ? '' : button('Open folder', 'open-folder', job);
  return `
    ${lifecycleButton(job)}
    ${openFolder}
    ${button('Cancel', 'cancel', job)}
    ${button('Delete', 'delete', job)}
  `;
}

function jobHostLabel(job) {
  return job.host_kind === 'ssh' ? ` · ${job.host_name}` : '';
}

function setCellHtml(cell, html) {
  if (cell.innerHTML !== html) cell.innerHTML = html;
}

function setCellText(cell, text) {
  if (cell.textContent !== text) cell.textContent = text;
}

function syncRows(tbody, items, keyAttr, createRow, updateRow) {
  const existing = new Map();
  for (const row of [...tbody.children]) {
    const key = row.getAttribute(keyAttr);
    if (key === null) row.remove();
    else existing.set(key, row);
  }

  const ordered = [];
  for (const item of items) {
    const key = String(item.id);
    let row = existing.get(key);
    if (row) {
      existing.delete(key);
    } else {
      row = createRow();
    }
    row.setAttribute(keyAttr, key);
    updateRow(row, item);
    ordered.push(row);
  }

  for (const row of existing.values()) row.remove();
  ordered.forEach((row, index) => {
    const current = tbody.children[index];
    if (current !== row) tbody.insertBefore(row, current || null);
  });
}

function createJobRow() {
  const row = document.createElement('tr');
  row.innerHTML = `
    <td class="cell-name">
      <button class="link truncate" data-action="select" type="button"></button>
      <div class="job-meta"></div>
    </td>
    <td class="cell-status"></td>
    <td class="cell-progress"></td>
    <td class="cell-files cell-number"></td>
    <td class="cell-bytes"></td>
    <td class="cell-speed cell-number"></td>
    <td class="cell-eta cell-number"></td>
    <td class="actions"></td>
  `;
  return row;
}

function updateJobRow(row, job) {
  const rowClass = job.id === selectedJobId ? 'selected' : '';
  if (row.className !== rowClass) row.className = rowClass;

  const nameButton = row.querySelector('button[data-action="select"]');
  if (nameButton.dataset.id !== String(job.id)) nameButton.dataset.id = String(job.id);
  if (nameButton.title !== job.name) nameButton.title = job.name;
  if (nameButton.textContent !== job.name) nameButton.textContent = job.name;

  const meta = row.querySelector('.job-meta');
  const metaText = job.type + jobHostLabel(job);
  if (meta.textContent !== metaText) meta.textContent = metaText;

  setCellHtml(
    row.querySelector('.cell-status'),
    `<span class="status ${escapeHtml(job.status)}">${escapeHtml(job.status)}</span>`
  );
  setCellHtml(
    row.querySelector('.cell-progress'),
    progressBar(job.progress_percent, job.progress_basis === 'files' ? 'file count' : 'bytes')
  );
  setCellText(row.querySelector('.cell-files'), `${job.completed_files}/${job.total_files}`);
  setCellText(row.querySelector('.cell-bytes'), downloadedLabel(job));
  setCellText(row.querySelector('.cell-speed'), speed(job.speed_bps));
  setCellText(row.querySelector('.cell-eta'), eta(job.eta_seconds));
  setCellHtml(row.querySelector('.actions'), actionButtons(job));
}

function renderJobs(jobs) {
  syncRows(jobsEl, jobs, 'data-job-id', createJobRow, updateJobRow);
}

function createFileRow() {
  const row = document.createElement('tr');
  row.innerHTML = `
    <td class="cell-name"></td>
    <td class="cell-status"></td>
    <td class="cell-progress"></td>
    <td class="cell-bytes"></td>
    <td class="cell-speed cell-number"></td>
    <td class="cell-eta cell-number"></td>
    <td class="cell-attempts cell-number"></td>
    <td class="cell-error error"></td>
  `;
  return row;
}

function fileStatusLabel(file) {
  return file.status === 'downloading' && file.phase ? file.phase : file.status;
}

function updateFileRow(row, file) {
  setCellHtml(row.querySelector('.cell-name'), truncateText(file.relative_path));
  setCellHtml(
    row.querySelector('.cell-status'),
    `<span class="status ${escapeHtml(file.status)}">${escapeHtml(fileStatusLabel(file))}</span>`
  );
  setCellHtml(row.querySelector('.cell-progress'), progressBar(file.progress_percent));
  setCellText(row.querySelector('.cell-bytes'), downloadedLabel(file));
  setCellText(row.querySelector('.cell-speed'), speed(file.speed_bps));
  setCellText(row.querySelector('.cell-eta'), eta(file.eta_seconds));
  setCellText(row.querySelector('.cell-attempts'), String(file.attempts));
  const error = file.last_error || '';
  const errorHtml = error
    ? `<button class="link truncate error-link" data-action="show-error" data-id="${file.id}" type="button" title="${escapeHtml(error)}">${escapeHtml(error)}</button>`
    : '';
  setCellHtml(row.querySelector('.cell-error'), errorHtml);
}

function renderFiles(files) {
  syncRows(filesEl, files, 'data-file-id', createFileRow, updateFileRow);
}

function storageKeyForTable(table) {
  if (table.classList.contains('jobs-table')) return 'columnPercents:jobs';
  if (table.classList.contains('models-table')) return 'columnPercents:models';
  return 'columnPercents:files';
}

function tableHeaders(table) {
  return [...table.querySelectorAll('thead th')];
}

function columnPercents(table) {
  const tableWidth = table.getBoundingClientRect().width || 1;
  return tableHeaders(table).map((th) => (th.getBoundingClientRect().width / tableWidth) * 100);
}

function applyColumnPercents(table, percents) {
  const headers = tableHeaders(table);
  headers.forEach((th, index) => {
    const value = Number(percents[index]);
    if (Number.isFinite(value) && value > 0) th.style.width = `${value}%`;
  });
}

function saveColumnPercents(table) {
  localStorage.setItem(storageKeyForTable(table), JSON.stringify(columnPercents(table)));
}

function applySavedColumnPercents(table) {
  const raw = localStorage.getItem(storageKeyForTable(table));
  if (!raw) return false;
  try {
    const percents = JSON.parse(raw);
    if (!Array.isArray(percents)) return false;
    if (percents.length !== tableHeaders(table).length) {
      localStorage.removeItem(storageKeyForTable(table));
      return false;
    }
    applyColumnPercents(table, percents);
    return true;
  } catch {
    localStorage.removeItem(storageKeyForTable(table));
    return false;
  }
}

function clearOldColumnSettings() {
  localStorage.removeItem('columnWidths:jobs');
  localStorage.removeItem('columnWidths:files');
  localStorage.removeItem('columnWidths:models');
}

function initResizableTable(table) {
  if (!table || table.dataset.resizableReady) return;
  table.dataset.resizableReady = 'true';
  table.classList.add('resizable-table');
  clearOldColumnSettings();

  requestAnimationFrame(() => {
    applySavedColumnPercents(table);
  });

  tableHeaders(table).forEach((th) => {
    const handle = document.createElement('span');
    handle.className = 'column-resizer';
    handle.title = 'Resize column';
    th.appendChild(handle);

    handle.addEventListener('dblclick', () => {
      localStorage.removeItem(storageKeyForTable(table));
      tableHeaders(table).forEach((header) => {
        header.style.width = '';
      });
    });

    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);

      const startX = event.clientX;
      const headers = tableHeaders(table);
      const index = headers.indexOf(th);
      const neighborIndex = index < headers.length - 1 ? index + 1 : index - 1;
      if (neighborIndex < 0) return;

      const tableWidth = table.getBoundingClientRect().width || 1;
      const startPercents = columnPercents(table);
      const minPercent = Math.min(18, Math.max(5, (56 / tableWidth) * 100));

      const onMove = (moveEvent) => {
        const direction = index < neighborIndex ? 1 : -1;
        const deltaPercent = ((moveEvent.clientX - startX) / tableWidth) * 100 * direction;
        const pairTotal = startPercents[index] + startPercents[neighborIndex];
        const current = Math.max(minPercent, Math.min(pairTotal - minPercent, startPercents[index] + deltaPercent));
        const next = pairTotal - current;
        const nextPercents = [...startPercents];
        nextPercents[index] = current;
        nextPercents[neighborIndex] = next;
        applyColumnPercents(table, nextPercents);
      };

      const onUp = (upEvent) => {
        handle.releasePointerCapture(upEvent.pointerId);
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        saveColumnPercents(table);
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  });
}

function modalStorageKey(panel) {
  const modal = panel.closest('.modal');
  return `modalSize:${modal?.id || 'default'}`;
}

function applySavedModalSize(panel) {
  const raw = sessionStorage.getItem(modalStorageKey(panel));
  if (!raw) return;
  try {
    const size = JSON.parse(raw);
    const width = Number(size.width);
    const height = Number(size.height);
    const maxWidth = Math.max(360, window.innerWidth - 40);
    const maxHeight = Math.max(280, window.innerHeight - 40);
    if (Number.isFinite(width) && width >= 360) panel.style.width = `${Math.min(width, maxWidth)}px`;
    if (Number.isFinite(height) && height >= 280) panel.style.height = `${Math.min(height, maxHeight)}px`;
  } catch {
    sessionStorage.removeItem(modalStorageKey(panel));
  }
}

function saveModalSize(panel) {
  sessionStorage.setItem(modalStorageKey(panel), JSON.stringify({
    width: Math.round(panel.getBoundingClientRect().width),
    height: Math.round(panel.getBoundingClientRect().height)
  }));
}

function initResizableModals() {
  document.querySelectorAll('.modal-panel').forEach((panel) => {
    if (panel.dataset.modalResizableReady) return;
    panel.dataset.modalResizableReady = 'true';
    panel.classList.add('resizable-modal-panel');
    applySavedModalSize(panel);

    const handle = document.createElement('span');
    handle.className = 'modal-resizer';
    handle.title = 'Resize modal';
    panel.appendChild(handle);

    handle.addEventListener('dblclick', () => {
      sessionStorage.removeItem(modalStorageKey(panel));
      panel.style.width = '';
      panel.style.height = '';
    });

    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);

      const startX = event.clientX;
      const startY = event.clientY;
      const rect = panel.getBoundingClientRect();
      const maxWidth = Math.max(360, window.innerWidth - 40);
      const maxHeight = Math.max(280, window.innerHeight - 40);

      const onMove = (moveEvent) => {
        const nextWidth = Math.max(360, Math.min(maxWidth, rect.width + moveEvent.clientX - startX));
        const nextHeight = Math.max(280, Math.min(maxHeight, rect.height + moveEvent.clientY - startY));
        panel.style.width = `${Math.round(nextWidth)}px`;
        panel.style.height = `${Math.round(nextHeight)}px`;
      };

      const onUp = (upEvent) => {
        handle.releasePointerCapture(upEvent.pointerId);
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        saveModalSize(panel);
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  });
}

function focusableElements(container) {
  return [...container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.disabled && !element.hidden && element.getClientRects().length > 0);
}

function visibleModals() {
  return [...document.querySelectorAll('.modal')].filter((modal) => !modal.classList.contains('hidden'));
}

function topModal() {
  return visibleModals().at(-1) || null;
}

function openModal(modal, initialFocus = null) {
  if (!modal) return;
  const focusTarget = initialFocus || modal.querySelector('[autofocus], button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])');
  if (!modal.classList.contains('hidden')) {
    focusTarget?.focus?.();
    return;
  }
  modalPreviousFocus.set(modal, document.activeElement);
  modal.classList.remove('hidden');
  (focusTarget || modal).focus?.();
}

function closeModal(modal) {
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  const previous = modalPreviousFocus.get(modal);
  modalPreviousFocus.delete(modal);
  if (previous?.isConnected && typeof previous.focus === 'function') previous.focus();
}

function hfPayloadFromForm() {
  const form = new FormData(hfForm);
  const payload = Object.fromEntries(form.entries());
  payload.host_id = Number(payload.host_id);
  payload.include = payload.include ? payload.include.split(',').map((v) => v.trim()).filter(Boolean) : [];
  payload.exclude = payload.exclude ? payload.exclude.split(',').map((v) => v.trim()).filter(Boolean) : [];
  return payload;
}

function selectedHfFiles() {
  return [...hfFilesEl.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
}

function renderHfPreview(files) {
  hfPreviewFiles = files;
  hfPreviewFieldKey = hfPreviewFieldsKey();
  hfFileFilterEl.value = '';
  hfFileCountEl.textContent = `${files.length} files loaded, ${files.length} selected`;
  hfFilesEl.innerHTML = files.map((file) => `
    <label class="file-choice" data-path="${escapeHtml(file.relativePath.toLowerCase())}">
      <input type="checkbox" value="${escapeHtml(file.relativePath)}" checked>
      <span>${escapeHtml(file.relativePath)}</span>
      <small>${file.size ? bytes(file.size) : ''}</small>
    </label>
  `).join('');
  openModal(hfPreviewModalEl);
}

function updateHfSelectionCount() {
  if (!hfPreviewFiles.length) return;
  const visible = hfFilesEl.querySelectorAll('.file-choice:not(.hidden)').length;
  hfFileCountEl.textContent = `${hfPreviewFiles.length} files loaded, ${visible} visible, ${selectedHfFiles().length} selected`;
}

function filterHfPreview() {
  const needle = hfFileFilterEl.value.trim().toLowerCase();
  hfFilesEl.querySelectorAll('.file-choice').forEach((row) => {
    const path = row.dataset.path || '';
    row.classList.toggle('hidden', Boolean(needle) && !path.includes(needle));
  });
  updateHfSelectionCount();
}

function fillSettingsForm(policy) {
  settingsForm.maxDownloadSpeed.value = policy.maxDownloadSpeed;
  settingsForm.connectionsPerFile.value = policy.connectionsPerFile ?? 4;
  settingsForm.filesPerHost.value = policy.filesPerHost ?? 1;
  settingsForm.autoRestartEnabled.checked = policy.autoRestartEnabled;
  settingsForm.applyRules.value = policy.behavior.applyRules;
  settingsForm.lowSpeedEnabled.checked = policy.rules.lowSpeed.enabled;
  settingsForm.lowSpeedLimit.value = policy.rules.lowSpeed.speedLimit;
  settingsForm.lowSpeedDuration.value = policy.rules.lowSpeed.durationSeconds;
  settingsForm.averageDropEnabled.checked = policy.rules.averageDrop.enabled;
  settingsForm.averageWindow.value = policy.rules.averageDrop.windowSeconds;
  settingsForm.averageDuration.value = policy.rules.averageDrop.durationSeconds;
  settingsForm.dropPercent.value = policy.rules.averageDrop.dropPercent;
  settingsForm.minBaselineSpeed.value = policy.rules.averageDrop.minBaselineSpeed;
  settingsForm.maxRestartsPerFile.value = policy.restartLimits.maxRestartsPerFile;
  settingsForm.maxRestartsPerJob.value = policy.restartLimits.maxRestartsPerJob;
  settingsForm.cooldownSeconds.value = policy.restartLimits.cooldownSeconds;
}

function fillModelRoots(roots) {
  const cleanRoots = roots || [];
  settingsForm.modelRoots.value = cleanRoots.join('\n');
  primaryModelsRoot = String(cleanRoots[0] || '');
  modelRootsLoaded = true;
  updateHfTargetDir();
}

function modelRootsFromSettingsForm() {
  return String(settingsForm.modelRoots.value || '')
    .split(/\r?\n/)
    .map((root) => root.trim())
    .filter(Boolean);
}

function policyFromSettingsForm() {
  return {
    maxDownloadSpeed: settingsForm.maxDownloadSpeed.value,
    connectionsPerFile: Number(settingsForm.connectionsPerFile.value),
    filesPerHost: Number(settingsForm.filesPerHost.value),
    autoRestartEnabled: settingsForm.autoRestartEnabled.checked,
    behavior: {
      applyRules: settingsForm.applyRules.value
    },
    rules: {
      lowSpeed: {
        enabled: settingsForm.lowSpeedEnabled.checked,
        speedLimit: settingsForm.lowSpeedLimit.value,
        durationSeconds: Number(settingsForm.lowSpeedDuration.value)
      },
      averageDrop: {
        enabled: settingsForm.averageDropEnabled.checked,
        windowSeconds: Number(settingsForm.averageWindow.value),
        durationSeconds: Number(settingsForm.averageDuration.value),
        dropPercent: Number(settingsForm.dropPercent.value),
        minBaselineSpeed: settingsForm.minBaselineSpeed.value
      }
    },
    restartLimits: {
      maxRestartsPerFile: Number(settingsForm.maxRestartsPerFile.value),
      maxRestartsPerJob: Number(settingsForm.maxRestartsPerJob.value),
      cooldownSeconds: Number(settingsForm.cooldownSeconds.value)
    }
  };
}

async function openSettings() {
  const [policyData, rootsData] = await Promise.all([
    api('/api/settings/download-policy'),
    api('/api/settings/model-roots')
  ]);
  settingsDefaults = policyData.defaults;
  fillSettingsForm(policyData.policy);
  fillModelRoots(rootsData.roots);
  openModal(settingsModalEl);
  await loadHosts();
}

function closeSettings() {
  closeModal(settingsModalEl);
}

function closeHfPreview() {
  closeModal(hfPreviewModalEl);
}

function closeModels() {
  closeModal(modelsModalEl);
}

function closeModelExport() {
  closeModal(modelExportModalEl);
}

function closeReadme() {
  closeModal(readmeModalEl);
}

function closeErrorDetail() {
  closeModal(errorModalEl);
}

function showErrorDetail(file) {
  if (!errorModalEl || !file?.last_error) return;
  errorTitleEl.textContent = file.relative_path ? `Error details: ${file.relative_path}` : 'Error details';
  errorDetailTextEl.textContent = file.last_error;
  openModal(errorModalEl, errorModalEl.querySelector('[data-action="copy-error"]'));
}

async function copyErrorDetail() {
  const text = errorDetailTextEl.textContent || '';
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard is not available');
    await navigator.clipboard.writeText(text);
    showMessage('Error copied', 'ok');
  } catch (error) {
    showMessage(error.message, 'error');
  }
}

async function pickDirectory({ title, defaultPath } = {}) {
  const result = await api('/api/system/pick-directory', {
    method: 'POST',
    body: JSON.stringify({ title, defaultPath })
  });
  return result.path || '';
}

function resolveConfirmation(confirmed) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  closeModal(confirmModalEl);
  resolve(confirmed);
}

function askConfirmation({ title, message, confirmLabel = 'Confirm' }) {
  if (!confirmModalEl) return Promise.resolve(false);
  if (confirmResolver) resolveConfirmation(false);
  confirmTitleEl.textContent = title;
  confirmMessageEl.textContent = message;
  confirmOkBtn.textContent = confirmLabel;
  openModal(confirmModalEl, confirmOkBtn);
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function isAllowedExternalUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function openReadme(modelId) {
  try {
    const { model } = await api(`/api/models/${modelId}`);
    readmeTitleEl.textContent = model.name;
    readmeBodyEl.innerHTML = '<div class="loading">Loading…</div>';
    openModal(readmeModalEl);
    const { content } = await api(`/api/models/${modelId}/readme`);
    readmeBodyEl.innerHTML = DOMPurify.sanitize(marked.parse(content));
    readmeBodyEl.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const url = link.href;
        if (!isAllowedExternalUrl(url)) {
          showToast('Only http:// and https:// links can be opened', 'error');
          return;
        }
        if (confirm(`Open this link in your browser?\n\n${url}`)) {
          window.open(url, '_blank');
        }
      });
    });
  } catch (error) {
    if (error.message.includes('No README.md')) {
      showToast('No README.md found for this model', 'info');
      closeReadme();
    } else {
      showMessage(error.message, 'error');
      closeReadme();
    }
  }
}

async function openModels() {
  openModal(modelsModalEl);
  await Promise.all([refreshModels(), refreshModelScanStatus()]);
}

function selectedExportModels() {
  const selected = new Set([...modelExportListEl.querySelectorAll('input[type="checkbox"]:checked')].map((input) => Number(input.value)));
  return currentExportModels.filter((model) => selected.has(model.id));
}

function updateModelExportText() {
  const selected = selectedExportModels();
  modelExportCountEl.textContent = `${selected.length} selected`;
  modelExportTextEl.value = modelExportRows(selected, modelExportFormatEl.value);
}

function setModelExportSelection(checked) {
  modelExportListEl.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    input.checked = checked;
  });
  updateModelExportText();
}

function openModelExport() {
  currentExportModels = sortedModels(currentModels);
  modelExportListEl.innerHTML = currentExportModels.map((model) => `
    <label class="export-choice">
      <input type="checkbox" value="${model.id}" checked>
      ${truncateText(model.name, model.path || model.name)}
      <small>${escapeHtml([model.format, model.quant, bytes(model.size_bytes)].filter(Boolean).join(' / '))}</small>
    </label>
  `).join('');
  updateModelExportText();
  openModal(modelExportModalEl);
}

async function saveModelExport() {
  const text = modelExportTextEl.value.trimEnd();
  if (!text) {
    showMessage('Export text is empty', 'error');
    return;
  }

  const format = modelExportFormatEl.value;
  const name = exportFileName(format);
  try {
    const result = await api('/api/models/export-file', {
      method: 'POST',
      body: JSON.stringify({ suggestedName: name, text })
    });
    if (result.canceled) return;
    showMessage('Model list exported', 'ok');
    closeModelExport();
    return;
  } catch (error) {
    if (!/Native save dialog is not available/i.test(error.message)) throw error;
  }

  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: [{
        description: format === 'csv' ? 'CSV file' : 'Text file',
        accept: format === 'csv' ? { 'text/csv': ['.csv'] } : { 'text/plain': ['.txt'] }
      }]
    });
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
  } else {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  showMessage('Model list exported', 'ok');
  closeModelExport();
}

function hfPreviewFieldsKey() {
  return JSON.stringify([
    hfForm.elements.repoId.value,
    hfForm.elements.repoType.value,
    hfForm.elements.revision.value,
    hfForm.elements.include.value,
    hfForm.elements.exclude.value
  ]);
}

function clearHfPreview() {
  hfPreviewFiles = [];
  hfFilesEl.innerHTML = '';
  hfFileFilterEl.value = '';
  hfFileCountEl.textContent = 'No files loaded';
  hfPreviewFieldKey = hfPreviewFieldsKey();
}

function renderModels(models) {
  document.querySelectorAll('.models-table th[data-sort]').forEach((th) => {
    const active = th.dataset.sort === modelSort.key;
    th.classList.toggle('sorted', active);
    th.dataset.direction = active ? modelSort.direction : '';
    th.setAttribute('aria-sort', active ? (modelSort.direction === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  const sorted = sortedModels(models);
  const total = Number(currentModelTotal || sorted.length);
  const isIgnoredView = modelShowIgnoredEl.checked;
  modelCountEl.textContent = isIgnoredView
    ? ''
    : (total === sorted.length
      ? `${total} model${total === 1 ? '' : 's'}`
      : `${sorted.length} of ${total} models`);
  modelsEl.innerHTML = sorted.map((model) => {
    const ignored = model.ignored || false;
    const nameHtml = ignored
      ? `<span class="truncate" title="${escapeHtml(model.path || model.name)}">${escapeHtml(model.name)}</span>`
      : `<button class="link truncate model-name-link" data-action="open-readme" data-id="${model.id}" type="button" title="${escapeHtml(model.path || model.name)}">${escapeHtml(model.name)}</button>`;
    const folderButton = `<button class="model-folder-btn" data-action="open-model-folder" data-id="${model.id}" type="button" title="Open folder" aria-label="Open folder"><i class="fa-solid fa-folder-open" aria-hidden="true"></i></button>`;
    const toggleIcon = ignored
      ? '<i class="fa-solid fa-xmark" title="Ignored"></i>'
      : '<i class="fa-solid fa-check" title="Included"></i>';
    const toggleAction = ignored ? 'unignore-model' : 'ignore-model';
    const toggleLabel = ignored ? 'Unignore model' : 'Ignore model';
    return `
    <tr class="${ignored ? 'ignored-model' : ''}">
      <td class="cell-name"><span class="model-name-wrap">${nameHtml}${folderButton}<button class="model-ignore-btn" data-action="${toggleAction}" data-id="${model.id}" type="button" title="${toggleLabel}" aria-label="${toggleLabel}">${toggleIcon}</button></span></td>
      <td><span class="status ${ignored ? 'cancelled' : 'queued'}">${escapeHtml(model.domain)}</span></td>
      <td>${truncateText(model.format)}</td>
      <td>${model.architecture ? truncateText(model.architecture) : modelMeta(model.architecture)}</td>
      <td>${model.creator ? truncateText(model.creator) : modelMeta(model.creator)}</td>
      <td>${model.quant ? truncateText(model.quant) : modelMeta(model.quant)}</td>
      <td>${model.precision ? truncateText(model.precision) : modelMeta(model.precision)}</td>
      <td class="cell-bytes">${bytes(model.size_bytes)}</td>
    </tr>
  `}).join('');
}

async function refreshModels() {
  const params = new URLSearchParams();
  if (modelSearchEl.value.trim()) params.set('search', modelSearchEl.value.trim());
  if (modelDomainEl.value) params.set('domain', modelDomainEl.value);
  if (modelFormatEl.value) params.set('format', modelFormatEl.value);
  if (modelShowIgnoredEl.checked) params.set('onlyIgnored', 'true');
  const suffix = params.toString() ? `?${params}` : '';
  const { models, total } = await api(`/api/models${suffix}`);
  currentModels = models;
  currentModelTotal = Number(total || models.length);
  renderModels(currentModels);
}

function renderModelScanStatus(status) {
  if (!status) {
    modelScanStatusEl.textContent = 'No scan running';
    modelProgressFillEl.style.width = '0%';
    return;
  }
  const rootCount = status.roots?.length || 0;
  const total = Number(status.total || 0);
  const current = Number(status.current || 0);
  const percent = total > 0 ? Math.max(0, Math.min(100, (current / total) * 100)) : (status.running ? 12 : 0);
  const phase = status.phase || (status.running ? 'scanning' : 'idle');
  const pathText = status.currentPath ? ` - ${status.currentPath}` : '';
  const base = status.running
    ? `${phase}: ${current}${total ? `/${total}` : ''}, indexed ${status.indexed}, scanned ${status.scanned}${pathText}`
    : status.finishedAt
      ? `Last scan finished: ${status.indexed} indexed from ${status.scanned} candidates`
      : `No scan running${rootCount ? ` (${rootCount} roots configured)` : ''}`;
  const errors = status.errors?.length ? `, ${status.errors.length} recent errors` : '';
  modelScanStatusEl.textContent = `${base}${errors}`;
  modelScanStatusEl.className = status.error ? 'model-scan-status error' : 'model-scan-status';
  modelProgressFillEl.style.width = status.finishedAt && !status.running ? '100%' : `${percent}%`;
}

async function refreshModelScanStatus() {
  const status = await api('/api/models/scan/status');
  renderModelScanStatus(status);
  if (!status.running) await refreshModels();
  return status;
}

async function importSelectedHfFiles() {
  const payload = hfPayloadFromForm();
  if (hfPreviewFiles.length) {
    payload.selectedFiles = selectedHfFiles();
    if (!payload.selectedFiles.length) {
      showMessage('Select at least one Hugging Face file', 'error');
      return;
    }
  }
  const data = await api('/api/hf/import', { method: 'POST', body: JSON.stringify(payload) });
  selectedJobId = data.job.id;
  localStorage.setItem('selectedJobId', String(selectedJobId));
  showMessage(`Imported ${data.files_added} files`, 'ok');
  closeHfPreview();
  await refresh();
}

function notifyJobStatusChanges(jobs) {
  const nextStatuses = new Map();
  for (const job of jobs) {
    const previous = seenJobStatuses.get(job.id);
    nextStatuses.set(job.id, job.status);

    if (!didLoadJobsOnce) continue;

    if (job.status === 'completed' && previous !== 'completed') {
      showToast(`Job completed: ${job.name}`, 'ok');
    }
    if (job.status === 'failed' && previous !== 'failed') {
      showToast(`Job failed: ${job.name}${job.error ? ` - ${job.error}` : ''}`, 'error');
    }
  }
  seenJobStatuses = nextStatuses;
  didLoadJobsOnce = true;
}

async function refreshHealth() {
  const health = await api('/api/health');
  healthConnected = true;
  healthEl.textContent = health.ok ? 'ready' : 'error';
  healthEl.className = health.ok ? 'pill ok' : 'pill bad';
  renderTokenStatus(health.hfToken);
  renderAria2Status(health.aria2c);
  return health;
}

async function refreshData() {
  const { jobs } = await api('/api/jobs');
  currentJobs = jobs;
  notifyJobStatusChanges(jobs);
  renderJobs(jobs);
  healthConnected = true;
  healthEl.textContent = 'ready';
  healthEl.className = 'pill ok';
  if (selectedJobId) {
    const selected = jobs.find((job) => job.id === selectedJobId);
    if (!selected) {
      selectedJobId = null;
      localStorage.removeItem('selectedJobId');
      selectedJobEl.textContent = 'Select a job';
      filesEl.innerHTML = '';
      currentFiles = [];
      return;
    }
    selectedJobEl.textContent = selected ? `${selected.name}${jobHostLabel(selected)} (${selected.status})` : 'Select a job';
    const { files } = await api(`/api/jobs/${selectedJobId}/files`);
    currentFiles = files;
    renderFiles(files);
  } else {
    currentFiles = [];
  }
}

async function refresh() {
  try {
    if (!healthConnected) await refreshHealth();
    await refreshData();
  } catch (error) {
    healthConnected = false;
    healthEl.textContent = 'error';
    healthEl.className = 'pill bad';
    showMessage(error.message, 'error');
  }
}

async function poll() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    await refresh();
  } finally {
    pollInFlight = false;
  }
}

function scheduleRefresh() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (document.hidden) return;
  pollTimer = window.setTimeout(async () => {
    pollTimer = null;
    await poll();
    scheduleRefresh();
  }, POLL_INTERVAL_MS);
}

function scheduleModelScanRefresh() {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = null;
  if (document.hidden) return;
  scanTimer = window.setTimeout(async () => {
    scanTimer = null;
    if (!modelsModalEl.classList.contains('hidden') && !scanPollInFlight) {
      scanPollInFlight = true;
      try {
        await refreshModelScanStatus();
      } catch (error) {
        showMessage(error.message, 'error');
      } finally {
        scanPollInFlight = false;
      }
    }
    scheduleModelScanRefresh();
  }, POLL_INTERVAL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (pollTimer) clearTimeout(pollTimer);
    if (scanTimer) clearTimeout(scanTimer);
    pollTimer = null;
    scanTimer = null;
    return;
  }
  poll();
  scheduleRefresh();
  scheduleModelScanRefresh();
});

document.querySelector('#hf-preview').addEventListener('click', async () => {
  try {
    showMessage('Loading repo files...', '');
    const data = await api('/api/hf/files', { method: 'POST', body: JSON.stringify(hfPayloadFromForm()) });
    renderHfPreview(data.files);
    showMessage(`Loaded ${data.files.length} files`, 'ok');
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

tokenForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = new FormData(tokenForm).get('token');
  try {
    const status = await api('/api/settings/hf-token', {
      method: 'PUT',
      body: JSON.stringify({ token })
    });
    tokenForm.reset();
    renderTokenStatus(status);
    showMessage('Token saved locally', 'ok');
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

hfFilesEl.addEventListener('change', updateHfSelectionCount);
hfFileFilterEl.addEventListener('input', filterHfPreview);

loadHosts(true);
for (const form of [hfForm, urlForm]) {
  form.elements.host_id.addEventListener('input', () => updateDestination(form, true));
}
persistForm(hfForm, 'hfFormDraft');
persistForm(document.querySelector('#url-form'), 'urlFormDraft');
document.querySelectorAll('table.jobs-table, table.files-table, table.models-table').forEach(initResizableTable);
initResizableModals();
updateHfTargetDir();
const HF_PREVIEW_FIELDS = new Set(['repoId', 'repoType', 'revision', 'include', 'exclude']);
hfForm.addEventListener('input', (event) => {
  updateHfTargetDir();
  if (!HF_PREVIEW_FIELDS.has(event.target?.name)) return;
  if (hfPreviewFieldsKey() === hfPreviewFieldKey) return;
  clearHfPreview();
});

hfForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await importSelectedHfFiles();
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const [data, rootsData] = await Promise.all([
      api('/api/settings/download-policy', {
        method: 'PUT',
        body: JSON.stringify(policyFromSettingsForm())
      }),
      api('/api/settings/model-roots', {
        method: 'PUT',
        body: JSON.stringify({ roots: modelRootsFromSettingsForm() })
      })
    ]);
    fillSettingsForm(data.policy);
    fillModelRoots(rootsData.roots);
    showMessage('Settings saved', 'ok');
    closeSettings();
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

modelSearchEl.addEventListener('input', () => {
  refreshModels().catch((error) => showMessage(error.message, 'error'));
});

for (const select of [modelDomainEl, modelFormatEl]) {
  select.addEventListener('change', () => {
    refreshModels().catch((error) => showMessage(error.message, 'error'));
  });
}

modelShowIgnoredEl.addEventListener('change', () => {
  refreshModels().catch((error) => showMessage(error.message, 'error'));
});

document.querySelector('.models-table thead').addEventListener('click', (event) => {
  const header = event.target.closest('th[data-sort]');
  if (!header) return;
  const key = header.dataset.sort;
  modelSort = {
    key,
    direction: modelSort.key === key && modelSort.direction === 'asc' ? 'desc' : 'asc'
  };
  renderModels(currentModels);
});

document.querySelector('.models-table thead').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const header = event.target.closest('th[data-sort]');
  if (!header) return;
  event.preventDefault();
  header.click();
});

modelExportListEl.addEventListener('change', (event) => {
  if (event.target.matches('input[type="checkbox"]')) {
    updateModelExportText();
  }
});

modelExportFormatEl.addEventListener('change', updateModelExportText);

document.querySelector('#url-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = {
    type: 'url_list',
    host_id: Number(form.get('host_id')),
    name: form.get('name'),
    targetDir: form.get('targetDir'),
    urls: String(form.get('urls') || '').split(/\r?\n/).map((v) => v.trim()).filter(Boolean)
  };
  try {
    const data = await api('/api/jobs', { method: 'POST', body: JSON.stringify(payload) });
    selectedJobId = data.job.id;
    localStorage.setItem('selectedJobId', String(selectedJobId));
    showMessage('Job created', 'ok');
    await refresh();
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

document.addEventListener('click', async (event) => {
  const target = event.target.closest('button[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const id = Number(target.dataset.id);

  if (action === 'confirm-ok' || action === 'close-confirm') {
    resolveConfirmation(action === 'confirm-ok');
    return;
  }

  if (action === 'show-error') {
    const file = currentFiles.find((item) => item.id === id);
    if (file) showErrorDetail(file);
    return;
  }

  if (action === 'close-error') {
    closeErrorDetail();
    return;
  }

  if (action === 'copy-error') {
    await copyErrorDetail();
    return;
  }

  if (action === 'pick-directory') {
    const form = target.closest('form');
    const input = form?.elements?.targetDir;
    if (!form || !input) return;
    if (form.elements.host_id?.selectedOptions[0]?.dataset.kind === 'ssh') return;
    try {
      const folder = await pickDirectory({
        title: 'Select target folder',
        defaultPath: input.value.trim() || undefined
      });
      if (folder) {
        input.value = folder;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'pick-model-root') {
    try {
      const roots = modelRootsFromSettingsForm();
      const folder = await pickDirectory({
        title: 'Select models folder',
        defaultPath: roots[0] || undefined
      });
      if (folder && !roots.includes(folder)) {
        roots.push(folder);
        settingsForm.modelRoots.value = roots.join('\n');
        settingsForm.modelRoots.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-models') {
    try {
      await openModels();
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'close-models') {
    closeModels();
    return;
  }

  if (action === 'scan-models') {
    try {
      await api('/api/models/scan', { method: 'POST' });
      showMessage('Model scan started', 'ok');
      await refreshModelScanStatus();
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-model-export') {
    openModelExport();
    return;
  }

  if (action === 'close-model-export') {
    closeModelExport();
    return;
  }

  if (action === 'export-select-all') {
    setModelExportSelection(true);
    return;
  }

  if (action === 'export-select-none') {
    setModelExportSelection(false);
    return;
  }

  if (action === 'export-regenerate') {
    updateModelExportText();
    return;
  }

  if (action === 'save-model-export') {
    try {
      await saveModelExport();
    } catch (error) {
      if (error.name !== 'AbortError') showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-readme') {
    try {
      await openReadme(id);
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-model-folder') {
    try {
      await api(`/api/models/${id}/open-folder`, { method: 'POST' });
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-folder') {
    try {
      await api(`/api/jobs/${id}/open-folder`, { method: 'POST' });
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'close-readme') {
    closeReadme();
    return;
  }

  if (action === 'ignore-model' || action === 'unignore-model') {
    const actionLabel = action === 'ignore-model' ? 'ignore' : 'unignore';
    if (!confirm(`Are you sure you want to ${actionLabel} this model?`)) return;
    try {
      await api(`/api/models/${id}/toggle-ignored`, { method: 'PUT' });
      showMessage(`Model ${actionLabel}d`, 'ok');
      await refreshModels();
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'open-settings') {
    try {
      await openSettings();
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'close-settings') {
    closeSettings();
    return;
  }

  if (action === 'reset-settings') {
    if (settingsDefaults) fillSettingsForm(settingsDefaults);
    return;
  }

  if (action === 'clear-token') {
    try {
      const status = await api('/api/settings/hf-token', { method: 'DELETE' });
      tokenForm.reset();
      renderTokenStatus(status);
      showMessage('Token cleared', 'ok');
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'install-aria2') {
    const btn = target;
    const setBusy = (busy) => {
      if (!installAria2Btn) return;
      installAria2Btn.disabled = busy;
      installAria2Btn.textContent = busy ? 'Installing…' : 'Install aria2';
    };
    try {
      setBusy(true);
      aria2InstallStatusEl.textContent = 'Installing aria2… this can take a minute.';
      aria2InstallStatusEl.className = 'system-status';
      showMessage('Installing aria2...', '');
      const result = await api('/api/system/aria2/install', { method: 'POST' });
      renderAria2Status(result.aria2c);
      if (result.aria2c.installed) {
        aria2InstallStatusEl.textContent = '';
        showMessage('aria2 installed', 'ok');
      } else {
        const msg = result.output || result.aria2c.command || 'Install command finished';
        aria2InstallStatusEl.textContent = msg;
        aria2InstallStatusEl.className = 'system-status error';
        showMessage(msg, 'error');
      }
    } catch (error) {
      aria2InstallStatusEl.textContent = error.message;
      aria2InstallStatusEl.className = 'system-status error';
      showMessage(error.message, 'error');
    } finally {
      setBusy(false);
    }
    return;
  }

  if (action === 'close-hf-preview') {
    closeHfPreview();
    return;
  }

  if (action === 'hf-import-selected') {
    try {
      await importSelectedHfFiles();
    } catch (error) {
      showMessage(error.message, 'error');
    }
    return;
  }

  if (action === 'hf-select-all' || action === 'hf-select-none' || action === 'hf-select-visible') {
    hfFilesEl.querySelectorAll('input[type="checkbox"]').forEach((input) => {
      if (action === 'hf-select-visible') {
        input.checked = !input.closest('.file-choice').classList.contains('hidden');
      } else {
        input.checked = action === 'hf-select-all';
      }
    });
    updateHfSelectionCount();
    return;
  }

  if (action === 'select') {
    selectedJobId = id;
    localStorage.setItem('selectedJobId', String(selectedJobId));
    await refresh();
    return;
  }

  if (action === 'start' || action === 'resume') {
    try {
      const space = await api(`/api/jobs/${id}/disk-space`);
      if (space.supported && !space.sufficient) {
        const proceed = await askConfirmation({
          title: 'Low disk space',
          message: `This job needs about ${bytes(space.required_bytes)} but only ${bytes(space.available_bytes)} is available in the target folder. Start anyway?`,
          confirmLabel: 'Start anyway'
        });
        if (!proceed) return;
      }
    } catch {}
  }

  if (action === 'delete' || action === 'cancel') {
    const job = currentJobs.find((item) => item.id === id);
    const name = job?.name || `job #${id}`;
    if (action === 'delete') {
      const confirmed = await askConfirmation({
        title: 'Delete job',
        message: `Delete "${name}" and its file history? Downloaded files on disk will not be deleted.`,
        confirmLabel: 'Delete'
      });
      if (!confirmed) return;
    } else if (!job || !['completed', 'cancelled'].includes(job.status)) {
      const confirmed = await askConfirmation({
        title: 'Cancel job',
        message: `Cancel "${name}"? Any active download will stop and each unfinished file will be paused.`,
        confirmLabel: 'Cancel job'
      });
      if (!confirmed) return;
    }
  }

  try {
    const actionSuccess = {
      start: 'Job started',
      pause: 'Job paused',
      resume: 'Job resumed',
      cancel: 'Job cancelled',
      delete: 'Job deleted'
    };

    if (action === 'delete') {
      await api(`/api/jobs/${id}`, { method: 'DELETE' });
      if (selectedJobId === id) {
        selectedJobId = null;
        localStorage.removeItem('selectedJobId');
      }
    } else if (action === 'cancel') {
      await api(`/api/jobs/${id}/cancel`, { method: 'PUT' });
    } else {
      await api(`/api/jobs/${id}/${action}`, { method: 'PUT' });
    }
    if (action !== 'delete') {
      selectedJobId = id;
      localStorage.setItem('selectedJobId', String(selectedJobId));
    }
    if (actionSuccess[action]) {
      showMessage(actionSuccess[action], 'ok');
    }
    await refresh();
  } catch (error) {
    showMessage(error.message, 'error');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!confirmModalEl.classList.contains('hidden')) {
    resolveConfirmation(false);
    return;
  }
  if (!errorModalEl.classList.contains('hidden')) {
    closeErrorDetail();
    return;
  }
  if (!readmeModalEl.classList.contains('hidden')) {
    closeReadme();
    return;
  }
  if (!modelExportModalEl.classList.contains('hidden')) {
    closeModelExport();
    return;
  }
  if (!hfPreviewModalEl.classList.contains('hidden')) {
    closeHfPreview();
    return;
  }
  if (!modelsModalEl.classList.contains('hidden')) {
    closeModels();
    return;
  }
  if (!settingsModalEl.classList.contains('hidden')) {
    closeSettings();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  const modal = topModal();
  if (!modal) return;
  const items = focusableElements(modal);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey) {
    if (document.activeElement === first || !modal.contains(document.activeElement)) {
      event.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !modal.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
});

const modalDismissHandlers = new Map([
  [hfPreviewModalEl, closeHfPreview],
  [settingsModalEl, closeSettings],
  [modelsModalEl, closeModels],
  [readmeModalEl, closeReadme],
  [modelExportModalEl, closeModelExport],
  [confirmModalEl, () => resolveConfirmation(false)],
  [errorModalEl, closeErrorDetail]
]);
for (const [modal, dismiss] of modalDismissHandlers) {
  modal.addEventListener('click', (event) => {
    if (event.target === modal) dismiss();
  });
}

refreshTokenStatus()
  .then((status) => {
    if (!status.hasToken) tokenForm.token.focus();
  })
  .catch(() => {});
refreshModelRoots().catch(() => {});
poll();
scheduleRefresh();
scheduleModelScanRefresh();
