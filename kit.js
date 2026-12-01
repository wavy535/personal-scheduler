// KITポータル／Moodle の読み取り（メインプロセス側）
//  - ログインはユーザー自身がアプリ内のウィンドウで行う（パスワードは保存しない）
//  - 自動取得は「ページを開いて文字を読むだけ」。押すのは「課題状況照会」リンクのみ。
//    提出・削除・取消・受験などのボタンには一切触れない。ダウンロードも全てブロック。
const { BrowserWindow, session } = require('electron');

const PARTITION = 'persist:kit';
// ポータルの入口（ログイン後のトップ）と、「課題状況照会」を探す画面の候補（上から順に探す）
// KIT_ORIGIN 等の環境変数はテスト用（偽ポータルでの動作確認）。通常は KIT の実際のURLを使う
const PORTAL_ORIGIN = process.env.KIT_PORTAL_ORIGIN || 'https://navi.mars.kanazawa-it.ac.jp';
const PORTAL_URL = `${PORTAL_ORIGIN}/portal/student/KITP0010001`;
const PORTAL_PAGES = [PORTAL_URL, `${PORTAL_ORIGIN}/portal/student/KITP00500`];
const MOODLE_BASE = process.env.KIT_MOODLE_BASE || 'https://e-learn01.mars.kanazawa-it.ac.jp/moodle';
const MAX_TEXT = 60000;

function kitSession() {
  const s = session.fromPartition(PARTITION);
  if (!s.__guarded) {
    s.__guarded = true;
    s.on('will-download', (e) => e.preventDefault()); // 自動取得中に何もダウンロードしない
  }
  return s;
}

/** ユーザーがログインするための表示ウィンドウ */
function openLoginWindow(parent, url = PORTAL_URL) {
  kitSession();
  const w = new BrowserWindow({
    width: 1100, height: 820, parent, title: 'KITポータルにログイン（ログインできたら閉じてください）',
    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  w.webContents.setWindowOpenHandler(({ url: u }) => { w.loadURL(u); return { action: 'deny' }; });
  w.loadURL(url);
  return new Promise((resolve) => w.on('closed', resolve));
}

function hiddenWindow(show = false) {
  kitSession();
  const w = new BrowserWindow({
    show, title: 'KIT課題の取得中（確認用表示）', width: 1280, height: 900,
    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  w.webContents.setAudioMuted(true);
  return w;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitLoad(w, timeout = 30000) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (ok) => { if (!done) { done = true; clearTimeout(t); resolve(ok); } };
    const t = setTimeout(() => fin(false), timeout);
    w.webContents.once('did-finish-load', () => fin(true));
    w.webContents.once('did-fail-load', (_e, code) => { if (code !== -3) fin(false); });
  });
}

async function load(w, url, settleMs = 2500) {
  const p = waitLoad(w);
  w.loadURL(url).catch(() => {});
  const ok = await p;
  await sleep(settleMs);
  return ok;
}

async function readPage(w) {
  return w.webContents.executeJavaScript(`(() => {
    const pw = !!document.querySelector('input[type=password]');
    const t = (document.body && document.body.innerText) || '';
    return { url: location.href, title: document.title, hasPassword: pw, text: t.slice(0, ${MAX_TEXT}) };
  })()`).catch(() => ({ url: w.webContents.getURL(), title: '', hasPassword: false, text: '' }));
}

// ---- 課題状況照会の検索条件（自己点検以外・今日〜年度末・全件） ----
// 触るのは「課題の種類」のチェックボックス・提出期間・表示件数・「検索」ボタンだけ。
const SET_CONDITIONS_JS = (fromYmd, toYmd) => `(() => {
  const rep = { types: 0, selfOff: false, period: '', count: '', searched: false };
  const txt = (el) => (el && (el.innerText || el.textContent || el.value) || '').replace(/\\s+/g, ' ').trim();
  const labelOf = (c) => {
    if (c.labels && c.labels.length) return txt(c.labels[0]);
    const l = c.closest('label'); if (l) return txt(l);
    let t = '', n = c.nextSibling;
    for (let i = 0; i < 3 && n; i++, n = n.nextSibling) t += n.textContent || '';
    return t.trim();
  };
  const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  // 1) 課題の種類：「自己点検」と同じ並びのチェックボックスだけ。自己点検だけオフ、他はオン
  const cbs = [...document.querySelectorAll('input[type=checkbox]')];
  const self = cbs.find((c) => /自己点検/.test(labelOf(c)));
  if (self) {
    const box = self.closest('tr') || self.parentElement.parentElement;
    const group = cbs.filter((c) => (self.name && c.name === self.name) || box.contains(c));
    for (const c of group) {
      const want = !/自己点検/.test(labelOf(c));
      if (c.checked !== want) c.click();
      if (c.checked !== want) { c.checked = want; fire(c); }
      if (want) rep.types++;
    }
    rep.selfOff = !self.checked;
  }
  // 2) 提出期間：「提出期間」の行にある日付欄
  const [fy, fm, fd] = '${fromYmd}'.split('-'), [ty, tm, td] = '${toYmd}'.split('-');
  const head = [...document.querySelectorAll('th, td, label, span, div')].filter((e) => /提出期間|提出期限|期間/.test(e.textContent || '') && (e.textContent || '').length < 40)
    .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0];
  const row = head ? (head.closest('tr') || head.parentElement) : null;
  if (row) {
    const ins = [...row.querySelectorAll('input')].filter((i) => visible(i) && /^(text|date|)$/.test(i.type) && !/check|radio/.test(i.type));
    const sels = [...row.querySelectorAll('select')];
    const ysel = sels.filter((s) => [...s.options].some((o) => /^2027$/.test((o.value || o.text).trim())));
    const setSel = (s, n) => { const o = [...s.options].find((o) => parseInt(o.value, 10) === +n || parseInt(o.text, 10) === +n); if (o) { s.value = o.value; fire(s); return true; } return false; };
    if (ins.length >= 2) {
      const fmt = (i, y, m, d) => i.type === 'date' || /-/.test(i.value) ? y + '-' + m + '-' + d : y + '/' + m + '/' + d;
      ins[0].value = fmt(ins[0], fy, fm, fd); fire(ins[0]);
      ins[1].value = fmt(ins[1], ty, tm, td); fire(ins[1]);
      rep.period = ins[0].value + '〜' + ins[1].value;
    } else if (ysel.length >= 2) {
      const after = (s, k) => sels[sels.indexOf(s) + k];
      const ok = setSel(ysel[0], fy) & setSel(after(ysel[0], 1), fm) & setSel(after(ysel[0], 2), fd) & setSel(ysel[1], ty) & setSel(after(ysel[1], 1), tm) & setSel(after(ysel[1], 2), td);
      if (ok) rep.period = fy + '/' + fm + '/' + fd + '〜' + ty + '/' + tm + '/' + td;
    }
  }
  // 3) 表示件数：「全」を選ぶ（検索前に選べる場合）
  for (const s of document.querySelectorAll('select')) {
    const o = [...s.options].find((o) => /^(全|全件|すべて|全て|ALL)$/i.test((o.text || '').trim()));
    if (o) { if (s.value !== o.value) { s.value = o.value; fire(s); } rep.count = '全'; break; }
  }
  // 4) 「検索」ボタン（文字がちょうど「検索」のものだけ）
  const btn = [...document.querySelectorAll('button, input[type=button], input[type=submit], a')].find((b) => /^(検索|検索する)$/.test(txt(b)));
  if (btn) { btn.click(); rep.searched = true; }
  return rep;
})()`;
const SET_COUNT_JS = `(() => {
  for (const s of document.querySelectorAll('select')) {
    const o = [...s.options].find((o) => /^(全|全件|すべて|全て|ALL)$/i.test((o.text || '').trim()));
    if (o) { if (s.value === o.value) return 'already'; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return 'set'; }
  }
  return 'none';
})()`;

const looksLoggedOut = (p) => p.hasPassword || /\/login|sso|saml|shibboleth|idp\./i.test(p.url) || /^\s*(403|Forbidden)/.test(p.text);

/** ポータルの「課題状況照会」を読む */
const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function readPortal({ show = false, until = '2027-03-31' } = {}) {
  const w = hiddenWindow(show);
  let opened = null;
  w.webContents.setWindowOpenHandler(({ url }) => { opened = url; return { action: 'deny' }; });
  try {
    let clicked = false, before = '';
    for (const url of PORTAL_PAGES) {
      const loaded = await load(w, url);
      const top = await readPage(w);
      if (!loaded && !top.text.trim()) return { ok: false, unreachable: true, error: 'KITポータルに接続できません（学外ならVPNが必要な可能性があります）' };
      if (looksLoggedOut(top)) return { ok: false, loginRequired: true, where: 'KITポータル' };
      // 「課題状況照会」リンクだけを押す（それ以外の要素には触れない）
      before = w.webContents.getURL();
      clicked = await w.webContents.executeJavaScript(`(() => {
        const cand = [...document.querySelectorAll('a, button, input[type=button], [onclick]')]
          .find((e) => /^\\s*課題状況照会\\s*$/.test(e.textContent || e.value || ''));
        if (!cand) return false;
        cand.click();
        return true;
      })()`).catch(() => false);
      if (clicked) break;
    }
    if (!clicked) return { ok: false, error: 'ポータルに「課題状況照会」が見つかりませんでした（ポータルの画面が変わった可能性があります）' };
    for (let i = 0; i < 20 && !opened && w.webContents.getURL() === before; i++) await sleep(500);
    if (opened) await load(w, opened, 4000);
    else { await waitLoad(w, 15000); await sleep(4000); }
    let page = await readPage(w);
    if (looksLoggedOut(page)) return { ok: false, loginRequired: true, where: '学修支援システム' };
    if (!page.text.trim()) return { ok: false, unreachable: true, error: '学修支援システムのページが開けませんでした' };
    // 検索条件を設定して検索し直す
    const cond = { types: 0, selfOff: false, period: '', count: '', searched: false };
    try {
      const nav = waitLoad(w, 12000);
      Object.assign(cond, await w.webContents.executeJavaScript(SET_CONDITIONS_JS(ymdLocal(new Date()), until)));
      if (cond.searched) await nav;
      await sleep(3000);
      const c2 = await w.webContents.executeJavaScript(SET_COUNT_JS).catch(() => 'none');
      if (c2 === 'set') { await waitLoad(w, 12000); await sleep(3000); }
      if (c2 !== 'none') cond.count = '全';
      page = await readPage(w);
    } catch (err) {
      cond.error = String(err.message || err);
    }
    const condText = [
      cond.types ? `種類${cond.types}件オン${cond.selfOff ? '・自己点検オフ' : ''}` : '種類：設定できず',
      cond.period ? `期間 ${cond.period}` : '期間：設定できず',
      cond.count ? '表示件数 全' : '表示件数：設定できず',
      cond.searched ? '検索済み' : '検索ボタンが見つからず（初期表示のまま）',
    ].join('・');
    return { ok: true, text: page.text, url: page.url, conditions: condText, conditionsOk: !!(cond.types && cond.period && cond.searched) };
  } finally {
    w.destroy();
  }
}

/** Moodle（小テスト・課題・近日の予定）を読む */
async function readMoodle(courseIds, { show = false } = {}) {
  const ids = String(courseIds || '').split(/[,\s、]+/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  if (!ids.length) return { ok: true, text: '' };
  const w = hiddenWindow(show);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const parts = [];
  try {
    for (const id of ids) {
      for (const [label, path] of [['小テスト一覧', `/mod/quiz/index.php?id=${id}`], ['課題一覧', `/mod/assign/index.php?id=${id}`], ['近日の予定', `/calendar/view.php?view=upcoming&course=${id}`]]) {
        const loaded = await load(w, MOODLE_BASE + path, 1500);
        const p = await readPage(w);
        if (!loaded && !p.text.trim()) return { ok: false, unreachable: true, error: 'Moodle に接続できません（学外ならVPNが必要な可能性があります）', text: parts.join('\n') };
        if (looksLoggedOut(p)) return { ok: false, loginRequired: true, where: 'Moodle', text: parts.join('\n') };
        parts.push(`### Moodle コース${id} ${label}\n${p.text}`);
      }
    }
    return { ok: true, text: parts.join('\n\n') };
  } finally {
    w.destroy();
  }
}

module.exports = { openLoginWindow, readPortal, readMoodle, PORTAL_URL, MOODLE_BASE };
