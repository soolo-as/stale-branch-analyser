const homeView = document.getElementById('home-view');
const detailView = document.getElementById('detail-view');
const cardsGrid = document.getElementById('cards-grid');
const backBtn = document.getElementById('back-btn');
const progressModal = document.getElementById('progress-modal');
const progressTitle = document.getElementById('progress-title');
const progressMessage = document.getElementById('progress-message');
const progressFill = document.getElementById('progress-fill');
const progressDetail = document.getElementById('progress-detail');
const cancelBtn = document.getElementById('cancel-btn');
const errorModal = document.getElementById('error-modal');
const errorMessage = document.getElementById('error-message');
const errorClose = document.getElementById('error-close');
const settingsBtn = document.getElementById('settings-btn');
const projectSettingsBtn = document.getElementById('project-settings-btn');
const exportPdfBtn = document.getElementById('export-pdf-btn');
const settingsModal = document.getElementById('settings-modal');
const settingsTitle = document.getElementById('settings-title');
const settingsSubtitle = document.getElementById('settings-subtitle');
const setStaleMonths = document.getElementById('set-stale-months');
const setProtectedBranches = document.getElementById('set-protected-branches');
const setMergeTargets = document.getElementById('set-merge-targets');
const setIncludeRemotes = document.getElementById('set-include-remotes');
const setTreatReleaseAsProtected = document.getElementById('set-treat-release-as-protected');
const settingsSave = document.getElementById('settings-save');
const settingsCancel = document.getElementById('settings-cancel');
const settingsReset = document.getElementById('settings-reset');
const settingsClearOverride = document.getElementById('settings-clear-override');

let settingsScope = 'global'; // 'global' | { kind: 'project', path }

let projects = [];
let currentDetailPath = null;

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString();
}

function fmtAge(months) {
  if (months == null) return '—';
  if (months < 1) return `${Math.round(months * 30)}d`;
  if (months < 12) return `${months.toFixed(1)}mo`;
  return `${(months / 12).toFixed(1)}y`;
}

function showError(msg) {
  errorMessage.textContent = msg;
  errorModal.classList.remove('hidden');
}
errorClose.onclick = () => errorModal.classList.add('hidden');

async function refresh() {
  projects = await window.api.listProjects();
  renderHome();
}

function renderHome() {
  cardsGrid.innerHTML = '';
  for (const p of projects) {
    const card = document.createElement('div');
    card.className = 'card';
    const stale = p.lastResult ? p.lastResult.staleCount : null;
    const total = p.lastResult ? p.lastResult.totalAnalyzed : null;
    card.innerHTML = `
      <button class="remove-btn" title="Remove from list">&times;</button>
      <h3>${p.name}</h3>
      <div class="path">${p.path}</div>
      <div class="meta">
        ${p.lastResult
          ? `<span class="stale-count ${stale === 0 ? 'zero' : ''}">${stale} stale</span> of ${total} branches<br><small>Analyzed ${fmtDate(p.lastResult.analyzedAt)}</small>`
          : 'Not analyzed yet'}
      </div>
    `;
    card.querySelector('.remove-btn').onclick = async (e) => {
      e.stopPropagation();
      if (confirm(`Remove ${p.name} from the list? (Repo on disk is not touched.)`)) {
        await window.api.removeProject(p.path);
        await refresh();
      }
    };
    card.onclick = () => onCardClick(p);
    cardsGrid.appendChild(card);
  }

  const addCard = document.createElement('div');
  addCard.className = 'card add-card';
  addCard.textContent = '+ Add repository';
  addCard.onclick = onAddRepo;
  cardsGrid.appendChild(addCard);
}

async function onAddRepo() {
  const folder = await window.api.pickFolder();
  if (!folder) return;
  await window.api.addProject(folder);
  await refresh();
  const p = projects.find((x) => x.path === folder);
  if (p) onCardClick(p);
}

async function onCardClick(p) {
  if (p.lastResult) {
    showDetail(p);
  } else {
    await runAnalysis(p);
  }
}

async function runAnalysis(p) {
  progressTitle.textContent = `Analyzing ${p.name}`;
  progressMessage.textContent = 'Starting...';
  progressFill.style.width = '0%';
  progressDetail.textContent = '';
  progressModal.classList.remove('hidden');

  const off = window.api.onProgress((pl) => {
    progressMessage.textContent = pl.message || pl.phase;
    if (pl.total && pl.current != null) {
      progressFill.style.width = `${(pl.current / pl.total) * 100}%`;
      progressDetail.textContent = pl.branch ? `Branch: ${pl.branch}` : '';
    } else if (pl.phase === 'copying' || pl.phase === 'preparing' || pl.phase === 'enumerating' || pl.phase === 'cleanup') {
      progressFill.style.width = '5%';
    }
  });

  const res = await window.api.analyze(p.path);
  off();
  progressModal.classList.add('hidden');

  if (!res.ok) {
    if (res.cancelled) {
      // silent — copy cleanup already happened
    } else {
      showError(res.error || 'Analysis failed');
    }
    return;
  }
  await refresh();
  const updated = projects.find((x) => x.path === p.path);
  if (updated) showDetail(updated);
}

cancelBtn.onclick = () => {
  window.api.cancelAnalysis();
  progressMessage.textContent = 'Cancelling...';
};

let currentDetailResult = null;

function showDetail(p) {
  currentDetailPath = p.path;
  currentDetailResult = p.lastResult;
  homeView.classList.add('hidden');
  detailView.classList.remove('hidden');
  backBtn.classList.remove('hidden');
  exportPdfBtn.classList.remove('hidden');
  projectSettingsBtn.classList.remove('hidden');

  const r = p.lastResult;
  document.getElementById('detail-header').innerHTML = `
    <h2>${p.name}</h2>
    <div class="path">${p.path}</div>
  `;

  document.getElementById('detail-summary').innerHTML = `
    <div class="item"><strong>${r.staleCount}</strong> stale of ${r.totalAnalyzed} analyzed</div>
    <div class="item">Finals considered: <strong>${(r.finalBranches || [r.finalBranch]).join(', ')}</strong></div>
    <div class="item">Analyzed: ${fmtDate(r.analyzedAt)}</div>
    <div class="item"><button id="reanalyze-btn" class="primary">Re-analyze</button></div>
  `;
  document.getElementById('reanalyze-btn').onclick = () => runAnalysis(p);

  const tbody = document.getElementById('branches-tbody');
  tbody.innerHTML = '';

  const staleCount = r.branches.filter((b) => b.stale).length;
  const activeCount = r.branches.length - staleCount;

  const addDivider = (label) => {
    const tr = document.createElement('tr');
    tr.className = 'section-divider';
    tr.innerHTML = `<td colspan="8">— ${label} —</td>`;
    tbody.appendChild(tr);
  };

  if (staleCount > 0) addDivider(`Stale branches (${staleCount})`);

  let prevStale = null;
  for (const b of r.branches) {
    if (prevStale === true && b.stale === false) {
      addDivider(`Active branches (${activeCount})`);
    } else if (prevStale === null && !b.stale && staleCount === 0) {
      addDivider(`Active branches (${activeCount})`);
    }

    const tr = document.createElement('tr');
    if (b.stale) tr.className = 'stale';
    const prCell = b.lastPrMergeDate
      ? `<span title="${b.lastPrSubject || ''}">merged ${fmtAge(b.lastPrAgeMonths)} ago</span>`
      : '<span style="color:#8a92a0">no PR merge found</span>';
    const unmergedCell =
      b.uniqueCommits == null
        ? '—'
        : b.uniqueCommits === 0
          ? '<span class="unmerged-zero">0</span>'
          : String(b.uniqueCommits);
    tr.innerHTML = `
      <td class="branch-name">
        <code>${b.name}</code>${b.remote ? '<span class="remote-tag">remote</span>' : ''}
        <div class="reasons">${b.reasons.join(' · ')}</div>
      </td>
      <td><code>${b.finalBranch || '—'}</code></td>
      <td>${fmtDate(b.lastCommitDate)}</td>
      <td>${fmtAge(b.ageMonths)}</td>
      <td>${b.merged ? '✓' : '✗'}</td>
      <td>${unmergedCell}</td>
      <td>${prCell}</td>
      <td>${b.stale ? '<span class="badge stale">STALE</span>' : '<span class="badge active">active</span>'}</td>
    `;
    tbody.appendChild(tr);
    prevStale = b.stale;
  }
}

backBtn.onclick = () => {
  detailView.classList.add('hidden');
  homeView.classList.remove('hidden');
  backBtn.classList.add('hidden');
  exportPdfBtn.classList.add('hidden');
  projectSettingsBtn.classList.add('hidden');
  currentDetailPath = null;
  currentDetailResult = null;
};

exportPdfBtn.onclick = async () => {
  if (!currentDetailResult) return;
  exportPdfBtn.disabled = true;
  const orig = exportPdfBtn.textContent;
  exportPdfBtn.textContent = 'Exporting...';
  try {
    const res = await window.api.exportPdf(currentDetailResult);
    if (!res.ok && !res.cancelled) showError(res.error || 'PDF export failed');
  } finally {
    exportPdfBtn.disabled = false;
    exportPdfBtn.textContent = orig;
  }
};

function fillSettingsForm(s) {
  setStaleMonths.value = s.staleMonths;
  setProtectedBranches.value = (s.protectedBranches || []).join(', ');
  setMergeTargets.value = (s.mergeTargets || []).join(', ');
  setIncludeRemotes.checked = !!s.includeRemotes;
  setTreatReleaseAsProtected.checked = !!s.treatReleaseAsProtected;
}

function readSettingsForm() {
  const split = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    staleMonths: Math.max(0, parseFloat(setStaleMonths.value) || 0),
    protectedBranches: split(setProtectedBranches.value),
    mergeTargets: split(setMergeTargets.value),
    includeRemotes: setIncludeRemotes.checked,
    treatReleaseAsProtected: setTreatReleaseAsProtected.checked,
  };
}

async function openGlobalSettings() {
  settingsScope = 'global';
  settingsTitle.textContent = 'Global default settings';
  settingsSubtitle.textContent = 'Defaults used by every project that has no per-project override.';
  settingsClearOverride.classList.add('hidden');
  fillSettingsForm(await window.api.getSettings());
  settingsModal.classList.remove('hidden');
}

async function openProjectSettings(srcPath, name) {
  settingsScope = { kind: 'project', path: srcPath };
  settingsTitle.textContent = `Project settings: ${name}`;
  settingsSubtitle.textContent = 'Overrides global defaults for this project only.';
  settingsClearOverride.classList.remove('hidden');
  const { effective } = await window.api.getProjectSettings(srcPath);
  fillSettingsForm(effective);
  settingsModal.classList.remove('hidden');
}

settingsBtn.onclick = openGlobalSettings;
projectSettingsBtn.onclick = () => {
  if (currentDetailPath) {
    const p = projects.find((x) => x.path === currentDetailPath);
    openProjectSettings(currentDetailPath, p ? p.name : currentDetailPath);
  }
};

settingsCancel.onclick = () => settingsModal.classList.add('hidden');
settingsReset.onclick = async () => fillSettingsForm(await window.api.defaultSettings());
settingsClearOverride.onclick = async () => {
  if (settingsScope && settingsScope.kind === 'project') {
    await window.api.saveProjectSettings(settingsScope.path, null);
    settingsModal.classList.add('hidden');
  }
};
settingsSave.onclick = async () => {
  const next = readSettingsForm();
  if (settingsScope === 'global') {
    await window.api.saveSettings(next);
  } else if (settingsScope && settingsScope.kind === 'project') {
    await window.api.saveProjectSettings(settingsScope.path, next);
  }
  settingsModal.classList.add('hidden');
};

refresh();
