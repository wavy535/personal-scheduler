const { app, BrowserWindow, ipcMain, Notification, safeStorage, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const ai = require('./ai');
const gemini = require('./gemini');
const kit = require('./kit');

let win = null;
// データ保存先：%APPDATA%/personal-scheduler（Windows）など、アプリ専用フォルダに固定
app.setPath('userData', path.join(app.getPath('appData'), 'personal-scheduler'));
const userDir = () => app.getPath('userData');
const DATA = () => path.join(userDir(), 'schedule-data.bin');
const DATA_PLAIN = () => path.join(userDir(), 'schedule-data.json');
const KEY = () => path.join(userDir(), 'claude-key.bin');
const GKEY = () => path.join(userDir(), 'gemini-key.bin');

// ---------- 暗号化ストレージ（非機能要件：データ同期・プライバシー） ----------
function canEncrypt() {
  try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
}
function readState() {
  try {
    if (fs.existsSync(DATA()) && canEncrypt()) return safeStorage.decryptString(fs.readFileSync(DATA()));
    if (fs.existsSync(DATA_PLAIN())) return fs.readFileSync(DATA_PLAIN(), 'utf8');
  } catch (e) {
    console.error('load failed', e);
  }
  return null;
}
function writeState(json) {
  const tmp = (p) => p + '.tmp';
  if (canEncrypt()) {
    fs.writeFileSync(tmp(DATA()), safeStorage.encryptString(json));
    fs.renameSync(tmp(DATA()), DATA());
    if (fs.existsSync(DATA_PLAIN())) fs.rmSync(DATA_PLAIN());
  } else {
    fs.writeFileSync(tmp(DATA_PLAIN()), json, 'utf8');
    fs.renameSync(tmp(DATA_PLAIN()), DATA_PLAIN());
  }
}
function readSecret(file) {
  try {
    if (fs.existsSync(file) && canEncrypt()) return safeStorage.decryptString(fs.readFileSync(file));
  } catch {}
  return '';
}
const readKey = () => readSecret(KEY());
const readGeminiKey = () => readSecret(GKEY()) || process.env.GEMINI_API_KEY || '';

// ---------- ウィンドウ ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 420,
    minHeight: 600,
    title: 'パーソナライズ・スケジューラー',
    backgroundColor: '#14161c',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => (win = null));
}

function buildMenu() {
  const send = (cmd) => win && win.webContents.send('menu', cmd);
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'ファイル', submenu: [
      { label: 'タスクを追加', accelerator: 'CmdOrCtrl+N', click: () => send('newTask') },
      { label: '予定を追加', accelerator: 'CmdOrCtrl+Shift+N', click: () => send('newEvent') },
      { type: 'separator' },
      { label: 'データを書き出し…', click: () => send('export') },
      { label: 'データを読み込み…', click: () => send('import') },
      { type: 'separator' },
      isMac ? { role: 'close', label: '閉じる' } : { role: 'quit', label: '終了' },
    ] },
    { label: '編集', submenu: [
      { role: 'undo', label: '元に戻す' }, { role: 'redo', label: 'やり直し' }, { type: 'separator' },
      { role: 'cut', label: '切り取り' }, { role: 'copy', label: 'コピー' }, { role: 'paste', label: '貼り付け' }, { role: 'selectAll', label: 'すべて選択' },
    ] },
    { label: '表示', submenu: [
      { label: 'ホーム', accelerator: 'CmdOrCtrl+1', click: () => send('nav:home') },
      { label: 'カレンダー', accelerator: 'CmdOrCtrl+2', click: () => send('nav:calendar') },
      { label: 'フォーカス', accelerator: 'CmdOrCtrl+3', click: () => send('nav:focus') },
      { label: 'タスク', accelerator: 'CmdOrCtrl+4', click: () => send('nav:tasks') },
      { label: '設定', accelerator: 'CmdOrCtrl+,', click: () => send('nav:settings') },
      { type: 'separator' },
      { label: 'ダーク／ライト切替', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('toggleTheme') },
      { role: 'resetZoom', label: '実際のサイズ' }, { role: 'zoomIn', label: '拡大' }, { role: 'zoomOut', label: '縮小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '全画面' }, { role: 'toggleDevTools', label: '開発者ツール' },
    ] },
  ]));
}

// ---------- IPC ----------
ipcMain.handle('state:load', () => readState());
ipcMain.handle('state:save', (_e, json) => { writeState(json); return true; });
ipcMain.handle('state:encrypted', () => canEncrypt());

ipcMain.handle('notify', (_e, { title, body, silent }) => {
  if (!Notification.isSupported()) return false;
  const n = new Notification({ title, body, silent: !!silent });
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  n.show();
  return true;
});

ipcMain.handle('file:export', async (_e, json) => {
  const r = await dialog.showSaveDialog(win, { title: 'データを書き出し', defaultPath: 'schedule-backup.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, json, 'utf8');
  return r.filePath;
});
ipcMain.handle('file:import', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'データを読み込み', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.readFileSync(r.filePaths[0], 'utf8');
});

// Claude API
ipcMain.handle('ai:status', () => ({ hasKey: !!readKey() || !!process.env.ANTHROPIC_API_KEY, stored: !!readKey(), encrypted: canEncrypt(), model: ai.MODEL }));
ipcMain.handle('ai:setKey', (_e, key) => {
  if (!key) { if (fs.existsSync(KEY())) fs.rmSync(KEY()); return { ok: true }; }
  if (!canEncrypt()) return { ok: false, error: 'この環境ではキーを暗号化保存できません。環境変数 ANTHROPIC_API_KEY を使ってください' };
  fs.writeFileSync(KEY(), safeStorage.encryptString(key.trim()));
  return { ok: true };
});
const wrap = (fn) => async (_e, arg) => {
  try { return { ok: true, data: await fn(readKey(), arg) }; }
  catch (err) { return { ok: false, error: ai.friendlyError(err) }; }
};
ipcMain.handle('ai:ping', wrap((k) => ai.ping(k)));
ipcMain.handle('ai:readjust', wrap((k, a) => ai.readjust(k, a)));

// Gemini API（課題の収集）
ipcMain.handle('gemini:status', () => ({ hasKey: !!readGeminiKey(), stored: !!readSecret(GKEY()), encrypted: canEncrypt(), defaultModel: gemini.DEFAULT_MODEL }));
ipcMain.handle('gemini:setKey', (_e, key) => {
  if (!key) { if (fs.existsSync(GKEY())) fs.rmSync(GKEY()); return { ok: true }; }
  if (!canEncrypt()) return { ok: false, error: 'この環境ではキーを暗号化保存できません。環境変数 GEMINI_API_KEY を使ってください' };
  fs.writeFileSync(GKEY(), safeStorage.encryptString(key.trim()));
  return { ok: true };
});
const gwrap = (fn) => async (_e, arg) => {
  const k = readGeminiKey();
  if (!k) return { ok: false, error: 'Gemini APIキーが未登録です（設定 → KITポータル連携）' };
  try { return { ok: true, data: await fn(k, arg) }; }
  catch (err) { return { ok: false, error: gemini.friendlyError(err) }; }
};
ipcMain.handle('gemini:ping', gwrap((k, a) => gemini.ping(k, a && a.model)));
ipcMain.handle('gemini:extractKit', gwrap((k, a) => gemini.extractKit(k, { ...a, pdfs: readDocs(a.docs) })));
ipcMain.handle('gemini:extractText', gwrap((k, a) => gemini.extractText(k, a)));

// KITポータル連携
ipcMain.handle('kit:login', async (_e, where) => {
  await kit.openLoginWindow(win, where === 'moodle' ? kit.MOODLE_BASE + '/my/' : kit.PORTAL_URL);
  return true;
});
ipcMain.handle('kit:fetch', async (_e, { moodleCourses, show, docs }) => {
  const out = { portal: null, moodle: null, docs: statDocs(docs) };
  try { out.portal = await kit.readPortal({ show: !!show }); } catch (err) { out.portal = { ok: false, error: String(err.message || err) }; }
  try { out.moodle = await kit.readMoodle(moodleCourses, { show: !!show }); } catch (err) { out.moodle = { ok: false, error: String(err.message || err) }; }
  return out;
});
// 本当の締切の資料（課題管理表などのPDF）
const MAX_PDF = 15 * 1024 * 1024;
function statDocs(paths) {
  return (paths || []).map((p) => {
    try { const st = fs.statSync(p); return { path: p, ok: /\.pdf$/i.test(p) && st.size <= MAX_PDF, mtime: st.mtimeMs, size: st.size }; }
    catch { return { path: p, ok: false }; }
  });
}
function readDocs(paths) {
  return statDocs(paths).filter((d) => d.ok).map((d) => ({ name: path.basename(d.path), base64: fs.readFileSync(d.path).toString('base64') }));
}
ipcMain.handle('kit:findDocs', () => {
  const found = [];
  const walk = (dir, depth) => {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of list) {
      if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (ent.isFile() && /\.pdf$/i.test(ent.name) && /課題管理表|提出ルール|課題一覧|締切|Class Schedule|スケジュール|授業計画/i.test(ent.name)) found.push(p);
    }
  };
  walk(kitDir(), 0);
  return found;
});
ipcMain.handle('kit:pickDocs', async () => {
  const r = await dialog.showOpenDialog(win, { title: '締切が書かれた資料（PDF）を選択', defaultPath: kitDir(), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});
// 「ダウンロード/KIT授業資料」の場所（OSの設定によって違うので候補を順に探す）
function kitDir() {
  const cands = [app.getPath('downloads'), path.join(app.getPath('home'), 'Downloads'), path.join(app.getPath('home'), 'ダウンロード')].map((d) => path.join(d, 'KIT授業資料'));
  return cands.find((d) => fs.existsSync(d)) || cands[0];
}
const defaultChecklist = () => path.join(kitDir(), '課題チェックリスト.md');
ipcMain.handle('kit:defaultChecklist', () => { const p = defaultChecklist(); return { path: p, exists: fs.existsSync(p) }; });
ipcMain.handle('kit:pickChecklist', async () => {
  const r = await dialog.showOpenDialog(win, { title: '課題チェックリストを選択', defaultPath: defaultChecklist(), filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }], properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('kit:readChecklist', (_e, p) => {
  try { return fs.existsSync(p) ? { ok: true, text: fs.readFileSync(p, 'utf8'), mtime: fs.statSync(p).mtimeMs } : { ok: false, error: 'ファイルが見つかりません' }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});
let watched = null;
ipcMain.handle('kit:watchChecklist', (_e, p) => {
  if (watched) fs.unwatchFile(watched);
  watched = p && fs.existsSync(p) ? p : null;
  if (watched) fs.watchFile(watched, { interval: 30000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs && win) win.webContents.send('kit:checklistChanged'); });
  return !!watched;
});

// ---------- 起動 ----------
if (process.platform === 'win32') app.setAppUserModelId('local.personal.scheduler');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
