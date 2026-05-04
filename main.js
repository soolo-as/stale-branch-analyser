const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { analyzeRepo, DEFAULT_SETTINGS } = require('./analyzer');

let mainWindow = null;
let currentAbort = null;

const projectsFile = () => path.join(app.getPath('userData'), 'projects.json');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

const loadProjects = () => readJson(projectsFile(), []);
const saveProjects = (p) => writeJson(projectsFile(), p);
const loadGlobalSettings = async () => ({ ...DEFAULT_SETTINGS, ...(await readJson(settingsFile(), {})) });
const saveGlobalSettings = (s) => writeJson(settingsFile(), s);

async function effectiveSettingsFor(srcPath) {
  const global = await loadGlobalSettings();
  const projects = await loadProjects();
  const proj = projects.find((p) => p.path === srcPath);
  return { ...global, ...(proj && proj.settings ? proj.settings : {}) };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});
app.on('window-all-closed', () => {
  if (currentAbort) currentAbort.abort();
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('pick-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select a git repository folder',
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('list-projects', loadProjects);

ipcMain.handle('add-project', async (_e, srcPath) => {
  const projects = await loadProjects();
  if (!projects.find((p) => p.path === srcPath)) {
    projects.push({
      path: srcPath,
      name: path.basename(srcPath),
      addedAt: new Date().toISOString(),
      lastResult: null,
    });
    await saveProjects(projects);
  }
  return projects;
});

ipcMain.handle('remove-project', async (_e, srcPath) => {
  const projects = (await loadProjects()).filter((p) => p.path !== srcPath);
  await saveProjects(projects);
  return projects;
});

ipcMain.handle('get-settings', loadGlobalSettings);
ipcMain.handle('save-settings', async (_e, s) => { await saveGlobalSettings(s); return s; });
ipcMain.handle('default-settings', async () => DEFAULT_SETTINGS);

ipcMain.handle('get-project-settings', async (_e, srcPath) => {
  const projects = await loadProjects();
  const p = projects.find((x) => x.path === srcPath);
  const effective = await effectiveSettingsFor(srcPath);
  return { override: p && p.settings ? p.settings : null, effective };
});

ipcMain.handle('save-project-settings', async (_e, srcPath, override) => {
  const projects = await loadProjects();
  const idx = projects.findIndex((p) => p.path === srcPath);
  if (idx < 0) return null;
  if (override === null) delete projects[idx].settings;
  else projects[idx].settings = override;
  await saveProjects(projects);
  return projects[idx];
});

ipcMain.handle('analyze', async (event, srcPath) => {
  if (currentAbort) currentAbort.abort();
  currentAbort = new AbortController();
  const signal = currentAbort.signal;
  const settings = await effectiveSettingsFor(srcPath);

  const onProgress = (p) => event.sender.send('analyze-progress', p);

  try {
    const result = await analyzeRepo(srcPath, { onProgress, signal, settings });
    const projects = await loadProjects();
    const idx = projects.findIndex((p) => p.path === srcPath);
    if (idx >= 0) {
      projects[idx].lastResult = result;
      await saveProjects(projects);
    }
    return { ok: true, result };
  } catch (err) {
    return { ok: false, cancelled: !!err.cancelled, error: err.message };
  } finally {
    currentAbort = null;
  }
});

ipcMain.handle('cancel-analysis', async () => {
  if (currentAbort) currentAbort.abort();
  return true;
});

ipcMain.handle('export-pdf', async (_e, result) => {
  const safeName = (result.projectName || 'analysis').replace(/[^a-zA-Z0-9._-]/g, '_');
  const dateStamp = new Date().toISOString().slice(0, 10);
  const defaultPath = path.join(
    app.getPath('downloads'),
    `${safeName}-stale-branches-${dateStamp}.pdf`,
  );
  const savePick = await dialog.showSaveDialog(mainWindow, {
    title: 'Export analysis to PDF',
    defaultPath,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (savePick.canceled || !savePick.filePath) return { ok: false, cancelled: true };

  const html = renderReportHtml(result);
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: true,
      preferCSSPageSize: false,
      margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
    await fs.writeFile(savePick.filePath, pdf);
    return { ok: true, path: savePick.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    win.destroy();
  }
});

function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function fmtAge(months) {
  if (months == null) return '—';
  if (months < 1) return `${Math.round(months * 30)}d`;
  if (months < 12) return `${months.toFixed(1)}mo`;
  return `${(months / 12).toFixed(1)}y`;
}

function renderReportHtml(r) {
  const rows = r.branches
    .map((b) => {
      const cls = b.stale ? 'stale' : '';
      const prCell = b.lastPrMergeDate
        ? `merged ${escapeHtml(fmtAge(b.lastPrAgeMonths))} ago`
        : '<span class="muted">no PR merge</span>';
      const unmerged = b.uniqueCommits == null
        ? '—'
        : b.uniqueCommits === 0
          ? '<span class="muted">0</span>'
          : String(b.uniqueCommits);
      return `<tr class="${cls}">
        <td>${escapeHtml(b.name)}${b.remote ? ' <span class="tag">remote</span>' : ''}</td>
        <td>${escapeHtml(b.finalBranch || '—')}</td>
        <td>${escapeHtml(new Date(b.lastCommitDate).toLocaleDateString())}</td>
        <td>${escapeHtml(fmtAge(b.ageMonths))}</td>
        <td>${b.merged ? '✓' : '✗'}</td>
        <td>${unmerged}</td>
        <td>${prCell}</td>
        <td>${b.stale ? '<span class="badge stale">STALE</span>' : '<span class="badge">active</span>'}</td>
      </tr>`;
    })
    .join('');

  const settings = r.settingsUsed || {};
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(r.projectName)} — Stale Branch Report</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
    color: #222;
    background: #fff;
    margin: 0;
    padding: 16px 20px;
    font-size: 11px;
  }
  h1 { font-size: 18px; margin: 0 0 4px; color: #111; }
  .meta { font-size: 10px; color: #666; margin-bottom: 16px; }
  .meta .row { margin: 2px 0; }
  .summary {
    display: flex;
    gap: 16px;
    border: 1px solid #ddd;
    padding: 8px 12px;
    margin-bottom: 12px;
    border-radius: 4px;
    background: #fafafa;
  }
  .summary .item { font-size: 11px; }
  .summary strong { color: #111; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10px;
  }
  th, td {
    border: 1px solid #ddd;
    padding: 5px 7px;
    text-align: left;
    vertical-align: top;
  }
  th {
    background: #f0f0f0;
    font-weight: 600;
    color: #333;
  }
  tr.stale td { background: #fff5f5; }
  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 8px;
    font-size: 9px;
    font-weight: 600;
    background: #e6f0e6;
    color: #2a662a;
  }
  .badge.stale { background: #f4d4d4; color: #8a2222; }
  .tag {
    display: inline-block;
    padding: 1px 5px;
    border-radius: 6px;
    font-size: 9px;
    background: #eee;
    color: #555;
  }
  .muted { color: #999; }
  .footer { margin-top: 16px; font-size: 9px; color: #888; text-align: right; }
</style></head>
<body>
  <h1>${escapeHtml(r.projectName)} — Stale Branch Report</h1>
  <div class="meta">
    <div class="row">${escapeHtml(r.srcPath || '')}</div>
    <div class="row">Analyzed: ${escapeHtml(new Date(r.analyzedAt).toLocaleString())}</div>
  </div>
  <div class="summary">
    <div class="item"><strong>${r.staleCount}</strong> stale of ${r.totalAnalyzed} analyzed</div>
    <div class="item">Finals considered: <strong>${escapeHtml((r.finalBranches || [r.finalBranch]).join(', '))}</strong></div>
    <div class="item">Stale threshold: <strong>${escapeHtml(String(settings.staleMonths ?? '?'))} months</strong></div>
    <div class="item">Include remotes: <strong>${settings.includeRemotes ? 'yes' : 'no'}</strong></div>
  </div>
  <table>
    <thead><tr>
      <th>Branch</th>
      <th>Final</th>
      <th>Last commit</th>
      <th>Age</th>
      <th>Merged?</th>
      <th>Unmerged commits</th>
      <th>PR merge</th>
      <th>Status</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="footer">Generated by Stale Branch Analyzer</div>
</body></html>`;
}
