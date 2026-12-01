// =====================================================================
//  app.js — 画面（ホーム／カレンダー／フォーカス／タスク／設定／診断）
// =====================================================================
import * as E from './engine.js';

const { MIN, DAY, HOUR } = E;
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localInput = (t) => `${E.ymd(t)}T${E.hm(t)}`;
const fromLocalInput = (s) => (s ? new Date(s).getTime() : 0);

// ---------- ブラウザ単体で開いた場合の代替（Electron外での動作確認用） ----------
const api = window.api || {
  loadState: async () => localStorage.getItem('scheduler-state'),
  saveState: async (j) => localStorage.setItem('scheduler-state', j),
  isEncrypted: async () => false,
  notify: async ({ title, body }) => { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body }); },
  exportData: async (j) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([j], { type: 'application/json' })); a.download = 'schedule-backup.json'; a.click(); return 'ダウンロード'; },
  importData: () => new Promise((res) => { const i = $('#fallback-import'); i.onchange = () => { const f = i.files[0]; if (!f) return res(null); f.text().then(res); i.value = ''; }; i.click(); }),
  ai: { status: async () => ({ hasKey: false, stored: false, encrypted: false, model: '' }), setKey: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }), ping: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }), parseTasks: async () => ({ ok: false }), readjust: async () => ({ ok: false }) },
  gemini: { status: async () => ({ hasKey: false }), setKey: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }), ping: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }), extractKit: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }), extractText: async () => ({ ok: false, error: 'デスクトップアプリでのみ利用できます' }) },
  kit: { login: async () => false, fetch: async () => ({ portal: { ok: false, error: 'デスクトップアプリでのみ利用できます' }, moodle: { ok: true, text: '' } }), defaultChecklist: async () => ({ path: '', exists: false }), pickChecklist: async () => null, findDocs: async () => [], pickDocs: async () => [], readChecklist: async () => ({ ok: false }), watchChecklist: async () => false, onChecklistChanged: () => {} },
  onMenu: () => {},
};

// ---------- 状態 ----------
function initialState() {
  return {
    version: 1,
    profile: { onboarded: false, answers: [3, 3, 3, 3, 3], chronotype: 'day', mode: 'A', reasons: [], scores: null, diagnosedAt: 0 },
    settings: E.defaultSettings(),
    tasks: [], events: [], routines: [], routineLog: {}, focusLog: [],
    notifLog: {}, dismissed: {}, tuneLog: [], lastTune: '', pending: null,
    kit: defaultKit(),
  };
}
// 対象科目・締切のルール・Moodle のコースIDは人によって違うので、初期値は空（設定画面で入力する）
const DEFAULT_COURSES = '';
const DEFAULT_RULES = '';
const RULES_PLACEHOLDER = `例）
・〇〇論（木曜）は「授業当日」が本当の締切。課題状況照会の日時は次の授業日0:00までの遅れ提出期限（50%評価）。
  本当の締切：WS1 10/1、WS2 10/15（いずれも木曜の授業日）
・△△演習の「レポート1」は提出済み。
・授業資料に別の締切が書かれていれば、そちらを本当の締切とする。`;
function defaultKit() {
  return {
    enabled: false, intervalH: 6, onStart: true,
    moodleCourses: '', courses: DEFAULT_COURSES, checklistPath: '', useChecklist: true,
    rules: DEFAULT_RULES, docs: [], docsInit: false, showWindow: false,
    model: '', lastSync: 0, lastHash: '', lastResult: null, log: [], loginAlert: '',
  };
}
let S = initialState();
const ui = { view: 'home', calView: null, calDate: Date.now(), taskFilter: 'open', focusTaskId: null, aiStatus: { hasKey: false }, gemStatus: { hasKey: false }, kitSyncing: false, kitStep: '' };
let timer = { phase: 'idle', running: false, endsAt: 0, remain: 0, total: 0, taskId: null, startedAt: 0 };
let undoSnapshot = null;
let saveT = null;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => api.saveState(JSON.stringify(S)), 250);
}
function commit(rerender = true) { save(); if (rerender) render(); }

// ---------- 起動 ----------
async function boot() {
  try {
    const raw = await api.loadState();
    if (raw) { const d = JSON.parse(raw); S = { ...initialState(), ...d, settings: { ...E.defaultSettings(), ...d.settings }, profile: { ...initialState().profile, ...d.profile }, kit: { ...defaultKit(), ...d.kit } }; }
  } catch (e) { console.error(e); toast('データの読み込みに失敗しました', '新しいデータで開始します'); }
  ui.aiStatus = await api.ai.status();
  ui.gemStatus = await api.gemini.status();
  if (!S.kit.checklistPath) { const d = await api.kit.defaultChecklist(); if (d.exists) S.kit.checklistPath = d.path; }
  if (!S.kit.docsInit && api.kit.findDocs) { S.kit.docs = await api.kit.findDocs(); S.kit.docsInit = true; save(); }
  if (S.kit.enabled && S.kit.useChecklist && S.kit.checklistPath) api.kit.watchChecklist(S.kit.checklistPath);
  api.kit.onChecklistChanged(() => { if (S.kit.enabled && S.kit.useChecklist) kitSync({ reason: 'チェックリストの更新' }); });
  if (S.kit.enabled && S.kit.onStart && S.profile.onboarded) setTimeout(() => kitSync({ reason: '起動時' }), 4000);
  ui.calView = S.settings.defaultView;
  ui.view = S.settings.focusHome ? 'home' : 'home';
  applyTheme();
  render();
  if (!S.profile.onboarded) openOnboarding();
  tick(true);
  setInterval(tickTimer, 250);
  setInterval(() => tick(false), 20 * 1000);
  api.onMenu(onMenu);
}

function onMenu(cmd) {
  if (cmd.startsWith('nav:')) return nav(cmd.slice(4));
  if (cmd === 'newTask') return openTaskForm();
  if (cmd === 'newEvent') return openEventForm();
  if (cmd === 'toggleTheme') return toggleTheme();
  if (cmd === 'export') return exportData();
  if (cmd === 'import') return importData();
}

function applyTheme() {
  document.documentElement.dataset.theme = S.settings.theme === 'light' ? 'light' : 'dark';
}
function toggleTheme() { S.settings.theme = S.settings.theme === 'light' ? 'dark' : 'light'; applyTheme(); commit(); }

// ---------- 定期処理：通知・再調整・自動微調整 ----------
let lastMinute = -1;
async function tick(first) {
  const now = Date.now();
  // 1日1回の自動微調整（4. フローの「利用実績・達成率に応じて微調整」）
  if (S.profile.onboarded && S.settings.autoTune && S.lastTune !== E.ymd(now)) {
    const r = E.autoTune(S, now);
    S.lastTune = E.ymd(now);
    if (r.changes.length) {
      S.settings = r.settings;
      S.tuneLog = [...r.changes.map((c) => ({ at: now, text: c })), ...S.tuneLog].slice(0, 50);
      toast('設定を自動で微調整しました', r.changes[0]);
    }
    save();
  }
  // 通知
  if (S.profile.onboarded) {
    const due = E.dueNotifications(S, now);
    for (const n of due) {
      S.notifLog[n.key] = now;
      api.notify({ title: n.title, body: n.body, silent: n.silent });
      if (!first) toast(n.title, n.body);
    }
    if (due.length) {
      const cut = now - 30 * DAY;
      for (const k of Object.keys(S.notifLog)) if (S.notifLog[k] < cut) delete S.notifLog[k];
      save();
    }
  }
  if (S.kit.enabled && S.profile.onboarded && !ui.kitSyncing && now - (S.kit.lastSync || 0) >= (S.kit.intervalH || 6) * HOUR) kitSync({ reason: '定期' });
  await checkReadjust(now);
  const m = Math.floor(now / MIN);
  if (m !== lastMinute) { lastMinute = m; if (!first && ['home', 'calendar'].includes(ui.view) && !document.querySelector('.modal-bg') && !isTyping()) render(); }
}
const isTyping = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

// ---------- FUNC-07 再調整 ----------
let aiInflight = false;
async function checkReadjust(now) {
  if (!S.profile.onboarded || aiInflight) return;
  if (S.pending && S.pending.kind === 'adjust') {
    // まだ提示中の案が古くなっていないか（対象の予定が変わったら取り下げ）
    if (!S.pending.removeIds.every((id) => S.events.some((e) => e.id === id))) { S.pending = null; commit(); }
    return;
  }
  if (S.pending) return;
  const triggers = E.detectTriggers(S, now).filter((t) => !S.dismissed[t.key]);
  if (!triggers.length) return;
  let p = null;
  if (S.settings.aiEngine === 'claude' && ui.aiStatus.hasKey) {
    aiInflight = true;
    try { p = await claudeProposal(triggers, now); } finally { aiInflight = false; }
  }
  if (!p) p = E.buildProposal(S, triggers, now, S.profile.mode);
  if (!p) { triggers.forEach((t) => (S.dismissed[t.key] = now)); return save(); }
  p.kind = 'adjust';
  p.triggerKeys = triggers.map((t) => t.key);
  if (S.settings.approval) {
    queueProposal(p); // 承認制：プレビューカードを表示し、ユーザーが「適用する」を押すまで変更しない
    api.notify({ title: '予定の再調整案があります', body: p.lines[0] || p.reasons[0] || '', silent: E.inQuiet(S.settings, now) });
    commit();
  } else {
    undoSnapshot = JSON.parse(JSON.stringify(S.events));
    S.events = E.applyProposal(S.events, p);
    triggers.forEach((t) => (S.dismissed[t.key] = now));
    commit();
    toast('予定を自動で再調整しました', [p.aiMessage, ...p.lines].filter(Boolean).slice(0, 2).join(' / '), { label: '元に戻す', fn: undo });
  }
}

async function claudeProposal(triggers, now) {
  const local = E.buildProposal(S, triggers, now, S.profile.mode);
  if (!local) return null;
  const rm = new Set(local.removeIds);
  const baseEvents = S.events.filter((e) => !rm.has(e.id));
  const affected = [...new Set(triggers.flatMap((t) => t.taskIds))].map((id) => S.tasks.find((t) => t.id === id)).filter((t) => t && !t.done && t.deadline > now);
  const needs = affected.map((t) => ({ taskId: t.id, title: t.title, deadline: localInput(t.deadline), priority: t.priority || 2, needMin: Math.max(0, E.remainingMinutes(t, baseEvents) - E.plannedFutureMinutes(t, baseEvents, now)) })).filter((x) => x.needMin > 0);
  if (!needs.length) return null;
  const until = Math.max(...affected.map((t) => t.deadline));
  const slots = E.freeSlots(baseEvents, S.settings, now + 5 * MIN, until).slice(0, 60).map((s) => ({ start: localInput(Math.ceil(s.start / (5 * MIN)) * 5 * MIN), end: localInput(s.end) }));
  const res = await api.ai.readjust({ now: localInput(now), reasons: local.reasons, tasks: needs, freeSlots: slots, workMin: S.settings.workMin, breakMin: S.settings.breakMin, tone: S.settings.tone });
  if (!res.ok) { toast('Claude による再調整に失敗', `${res.error}（ローカル計算で提案します）`); return null; }
  const p = E.proposalFromAssignments(S, triggers, now, res.data.assignments, res.data.message);
  if (!p) toast('Claude の提案が制約を満たしませんでした', 'ローカル計算の案を表示します');
  return p;
}

/** 承認制の提案を出す。別の提案を表示中なら、それが片付いてから出す */
function queueProposal(p) {
  if (!S.pending) S.pending = p;
  else S.queue = [...(S.queue || []), p];
}
function nextPending() {
  S.pending = null;
  const now = Date.now();
  while (S.queue?.length) {
    const q = S.queue.shift();
    // 待っている間に状況が変わった案は捨てる（重なりが出るものは配置し直す）
    const clash = q.add.some((b) => S.events.some((e) => e.start < b.end && e.end > b.start));
    if (!clash && q.add.every((b) => b.end > now)) { S.pending = q; return; }
  }
}
function acceptPending() {
  const p = S.pending; if (!p) return;
  S.events = E.applyProposal(S.events, p);
  (p.triggerKeys || []).forEach((k) => (S.dismissed[k] = Date.now()));
  nextPending();
  commit();
  toast('予定を更新しました', p.lines[0] || '');
}
function rejectPending() {
  const p = S.pending; if (!p) return;
  (p.triggerKeys || []).forEach((k) => (S.dismissed[k] = Date.now()));
  nextPending();
  commit();
  toast('現状維持にしました', '元の予定をそのまま残しています');
}
function undo() { if (!undoSnapshot) return; S.events = undoSnapshot; undoSnapshot = null; commit(); toast('元に戻しました'); }

/** 新しいタスクの配置（逆算スケジュール）。承認制なら配置案を提示 */
function proposePlacement(task, { silentIfNone = false } = {}) {
  const now = Date.now();
  const r = E.planTask(task, S.events, S.settings, now, { mode: S.profile.mode });
  if (!r.blocks.length) {
    if (!silentIfNone) toast(r.needMin <= 0 ? 'すでに必要な時間が配置済みです' : '配置できる空き時間がありません', r.needMin > 0 ? '締め切り・作業時間帯・所要時間を見直してください' : '');
    return;
  }
  const lines = E.summarizeBlocks(task.title, r.blocks);
  const breaks = r.blocks.filter((b) => b.type === 'break').length;
  const p = { id: E.uid(), kind: 'plan', createdAt: now, reasons: [`締め切り ${E.jpDate(task.deadline)} ${E.hm(task.deadline)} から逆算${S.profile.mode === 'A' ? '（前日までに終える余裕逆算）' : ''}${breaks ? `・休憩枠${breaks}回をセットで組み込み` : ''}`], lines, unresolved: r.shortfall ? [`${E.fmtMin(r.shortfall)}ぶんは締め切りまでに確保できませんでした`] : [], removeIds: [], add: r.blocks };
  if (S.settings.approval) { queueProposal(p); commit(); }
  else { undoSnapshot = JSON.parse(JSON.stringify(S.events)); S.events = S.events.concat(r.blocks); commit(); toast('作業時間を配置しました', lines[0], { label: '元に戻す', fn: undo }); }
}
function planWeek(subset, reason) {
  const now = Date.now();
  const r = E.planAll(subset || S.tasks, S.events, S.settings, now, S.profile.mode);
  if (!r.added.length) { if (!subset) toast('配置が必要なタスクはありません', r.shortfalls.length ? '空き時間が足りないタスクがあります' : ''); return; }
  const ids = [...new Set(r.added.map((b) => b.taskId))];
  const lines = ids.map((id) => { const t = S.tasks.find((x) => x.id === id); const n = r.added.filter((b) => b.taskId === id && b.type === 'task'); return `『${t.title}』${n.length}枠（${E.fmtMin(n.reduce((a, b) => a + E.blockMin(b), 0))}）`; });
  const p = { id: E.uid(), kind: 'plan', createdAt: now, reasons: [...(reason ? [reason] : []), `バッファ率${Math.round(S.settings.bufferRate * 100)}%・作業時間帯 ${S.settings.workStart}〜${S.settings.workEnd}（${E.CHRONOTYPES[S.profile.chronotype]?.label || ''}）で週間プランを作成`], lines, unresolved: r.shortfalls.map((x) => `『${x.task.title}』は${E.fmtMin(x.min)}不足しています`), removeIds: [], add: r.added };
  if (S.settings.approval) { queueProposal(p); commit(); }
  else { undoSnapshot = JSON.parse(JSON.stringify(S.events)); S.events = S.events.concat(r.added); commit(); toast(subset ? '作業時間を配置しました' : '週間プランを作成しました', lines.join('、'), { label: '元に戻す', fn: undo }); }
}

// ---------- KITポータル連携（課題の自動収集：Gemini） ----------
const strHash = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + ':' + str.length; };
async function kitSync({ reason = '手動', force = false } = {}) {
  if (ui.kitSyncing) return;
  const K = S.kit, now = Date.now();
  if (!ui.gemStatus.hasKey) { K.lastSync = now; K.lastResult = { ok: false, at: now, text: 'Gemini APIキーが未登録です' }; save(); if (reason === '手動') toast('Gemini APIキーが必要です', '設定 → KITポータル連携 で登録してください'); return; }
  ui.kitSyncing = true; ui.kitStep = 'ポータルを読み込み中…'; renderKitStatus();
  const notes = [];
  try {
    const f = await api.kit.fetch({ moodleCourses: K.moodleCourses, show: K.showWindow, docs: K.docs });
    let login = [];
    const unreachable = [f.portal, f.moodle].some((x) => x?.unreachable);
    if (f.portal?.loginRequired) login.push(f.portal.where);
    else if (f.portal && !f.portal.ok) notes.push(`ポータル：${f.portal.error}`);
    if (f.moodle?.loginRequired) login.push('Moodle');
    else if (f.moodle && !f.moodle.ok) notes.push(`Moodle：${f.moodle.error}`);
    if (f.portal?.ok && f.portal.conditions && !f.portal.conditionsOk) notes.push(`検索条件：${f.portal.conditions}`);
    const docs = (f.docs || []).filter((d) => d.ok);
    const badDocs = (f.docs || []).filter((d) => !d.ok);
    if (badDocs.length) notes.push(`読めない資料 ${badDocs.length}件`);
    if (unreachable && K.netAlert !== E.ymd(now)) { K.netAlert = E.ymd(now); api.notify({ title: 'KITのサイトに接続できません', body: '学外からの場合は VPN に接続してから「今すぐ取得」を押してください', silent: E.inQuiet(S.settings, now) }); }
    let checklist = '';
    if (K.useChecklist && K.checklistPath) {
      const c = await api.kit.readChecklist(K.checklistPath);
      if (c.ok) checklist = c.text; else notes.push(`チェックリスト：${c.error}`);
    }
    const portalText = f.portal?.ok ? f.portal.text : '';
    const moodleText = f.moodle?.ok ? f.moodle.text : (f.moodle?.text || '');
    if (login.length) {
      notes.unshift(`${login.join('・')}のログインが切れています`);
      if (K.loginAlert !== E.ymd(now)) { K.loginAlert = E.ymd(now); api.notify({ title: 'KITポータルに再ログインしてください', body: `${login.join('・')}のログインが切れているため、課題を取得できませんでした。設定 → KITポータル連携 → ログイン`, silent: E.inQuiet(S.settings, now) }); }
    }
    if (!portalText && !moodleText && !checklist) throw new Error(notes.join(' ／ ') || '読み取れる情報がありませんでした');
    const hash = strHash([portalText, moodleText, checklist, K.courses, K.rules, docs.map((d) => d.path + d.mtime + ':' + d.size).join('|')].join('\u0000'));
    if (!force && hash === K.lastHash) {
      K.lastSync = now; K.lastResult = { ok: true, at: now, text: `変更なし${notes.length ? '（' + notes.join(' ／ ') + '）' : ''}`, warn: notes.length > 0 };
      return;
    }
    ui.kitStep = 'Gemini で課題を読み取り中…'; renderKitStatus();
    const d = new Date(now);
    const r = await api.gemini.extractKit({ portalText, moodleText, checklistText: checklist, courses: K.courses.trim(), rules: (K.rules || '').trim(), docs: docs.map((x) => x.path), now: localInput(now), weekday: '日月火水木金土'[d.getDay()], model: K.model || undefined });
    if (!r.ok) throw new Error(r.error);
    const m = E.mergeKitItems(S, r.data.items, Date.now());
    S.tasks = m.tasks; S.events = m.events;
    K.lastHash = hash; K.lastSync = Date.now();
    const parts = [];
    if (m.added.length) parts.push(`新規 ${m.added.length}件`);
    if (m.completed.length) parts.push(`提出済み ${m.completed.length}件`);
    if (m.updated.length) parts.push(`締切変更 ${m.updated.length}件`);
    if (m.unknown) parts.push(`締切不明 ${m.unknown}件`);
    const summary = parts.join('・') || '変更なし';
    const srcs = [portalText && `課題状況照会${f.portal?.conditionsOk ? '（条件設定済み）' : ''}`, moodleText && 'Moodle', checklist && 'チェックリスト', docs.length && `PDF${docs.length}件`].filter(Boolean).join('＋');
    K.lastResult = { ok: true, at: K.lastSync, text: `${srcs}から${r.data.items.length}件を読み取り：${summary}${notes.length ? '（' + notes.join(' ／ ') + '）' : ''}`, warn: notes.length > 0, conditions: f.portal?.conditions || '' };
    const details = [...m.added.map((t) => `＋ ${t.title}（${E.jpDate(t.deadline)} ${E.hm(t.deadline)}）`), ...m.completed.map((t) => `✓ ${t.title}`), ...m.updated.map((u) => `↻ ${u.task.title}：${u.what}`)];
    K.log = [{ at: K.lastSync, reason, summary, details: [...(f.portal?.conditions ? [`検索条件：${f.portal.conditions}`] : []), ...details] }, ...K.log].slice(0, 30);
    if (m.added.length || m.completed.length || m.updated.length) {
      api.notify({ title: `KIT課題：${summary}`, body: details.slice(0, 3).join('\n'), silent: E.inQuiet(S.settings, now) });
      toast(`KIT課題：${summary}`, details.slice(0, 2).join(' / '));
    }
    const plan = m.toPlan.map((id) => S.tasks.find((t) => t.id === id)).filter(Boolean);
    if (plan.length) planWeek(plan, `KITポータルから取り込んだ課題を締切から逆算して配置（${reason}）`);
  } catch (err) {
    K.lastSync = Date.now();
    K.lastResult = { ok: false, at: K.lastSync, text: String(err.message || err) };
    if (reason === '手動') toast('KIT課題を取得できませんでした', K.lastResult.text);
  } finally {
    ui.kitSyncing = false; ui.kitStep = '';
    commit();
  }
}
function kitStatusText() {
  const K = S.kit;
  if (ui.kitSyncing) return `<span class="sub">⟳ ${esc(ui.kitStep)}</span>`;
  if (!K.lastResult) return '<span class="faint">まだ取得していません</span>';
  const r = K.lastResult;
  return `<span class="${r.ok ? (r.warn ? '' : 'sub') : ''}" style="${!r.ok || r.warn ? 'color:var(--warn)' : ''}">${r.ok ? (r.warn ? '⚠ ' : '✓ ') : '⚠ '}${E.jpDate(r.at)} ${E.hm(r.at)}　${esc(r.text)}</span>`;
}
function renderKitStatus() { document.querySelectorAll('[data-kit-status]').forEach((el) => (el.innerHTML = kitStatusText())); document.querySelectorAll('[data-act=kitSync]').forEach((b) => (b.disabled = ui.kitSyncing)); }

// ---------- タスク・予定の操作 ----------
function toggleBlock(id) {
  const e = S.events.find((x) => x.id === id); if (!e) return;
  e.done = !e.done;
  const t = S.tasks.find((x) => x.id === e.taskId);
  if (t && e.type === 'task' && e.done && !t.done && E.remainingMinutes(t, S.events) <= 0) {
    toast(`『${t.title}』の予定時間をすべて完了しました`, 'タスクを完了にしますか？', { label: '完了にする', fn: () => completeTask(t.id) });
  }
  commit();
}
function completeTask(id) {
  const t = S.tasks.find((x) => x.id === id); if (!t) return;
  t.done = !t.done; t.doneAt = t.done ? Date.now() : 0;
  if (t.done) { const now = Date.now(); S.events = S.events.filter((e) => !(e.taskId === id && !e.done && e.start > now)); if (timer.taskId === id) timer.taskId = null; toast(E.tone(S.settings).greet(1) || 'タスク完了', `『${t.title}』を完了しました`); }
  commit();
}
function deleteTask(id) {
  const t = S.tasks.find((x) => x.id === id); if (!t) return;
  if (!confirm(`『${t.title}』を削除しますか？（配置済みの作業時間も削除されます）`)) return;
  S.tasks = S.tasks.filter((x) => x.id !== id);
  S.events = S.events.filter((e) => e.taskId !== id || e.done);
  if (S.pending?.add.some((b) => b.taskId === id)) S.pending = null;
  commit();
}
function unplanTask(id) { const now = Date.now(); S.events = S.events.filter((e) => !(e.taskId === id && !e.done && e.start > now)); commit(); }

function nav(v) { ui.view = v; render(); $('#view').scrollTop = 0; }

// =====================================================================
//  描画
// =====================================================================
function render() {
  const now = Date.now();
  $('#today-label').textContent = `${new Date(now).getFullYear()}年${E.jpDate(now)}`;
  const m = E.MODES[S.profile.mode];
  const badge = $('#mode-badge');
  badge.textContent = `${m.short}：${m.name}`;
  badge.dataset.act = 'nav'; badge.dataset.v = 'settings';
  document.querySelectorAll('#bottomnav button').forEach((b) => b.classList.toggle('on', b.dataset.nav === ui.view));
  const v = $('#view');
  const views = { home: viewHome, calendar: viewCalendar, focus: viewFocus, tasks: viewTasks, settings: viewSettings };
  const scroll = v.scrollTop;
  const calScroll = $('.cal-body')?.scrollTop;
  v.innerHTML = `<div class="wrap">${(views[ui.view] || viewHome)(now)}</div>`;
  v.scrollTop = scroll;
  const cb = $('.cal-body');
  if (cb) cb.scrollTop = calScroll ?? Math.max(0, (E.hmToMin(S.settings.workStart) / 60 - 0.5) * parseFloat(getComputedStyle(cb).getPropertyValue('--hh') || 46));
  renderProposal();
  if (ui.view === 'focus') tickTimer();
}

function renderProposal() {
  const p = S.pending, slot = $('#proposal-slot');
  if (!p) { slot.innerHTML = ''; return; }
  const adj = p.kind === 'adjust';
  slot.innerHTML = `
  <div class="proposal" role="alertdialog" aria-label="${adj ? '再調整案' : '配置案'}">
    <div class="ph">${adj ? '⟳ 再調整案' : '▦ 配置案'}<span class="chip ${adj ? 'blue' : 'teal'}">${adj ? (p.engine === 'claude' ? 'Claude 提案' : '承認制') : '逆算スケジュール'}</span>
      <span class="spacer"></span><span class="faint" style="font-size:12px">カレンダーはまだ変更されていません</span></div>
    ${p.reasons.map((r) => `<div class="reason">・${esc(r)}</div>`).join('')}
    ${p.aiMessage ? `<div class="ai-msg">${esc(p.aiMessage)}</div>` : ''}
    <ul>${p.lines.map((l) => `<li>${esc(l.trim())}</li>`).join('') || (p.removeIds.length ? `<li>重なった予定・過ぎた予定 ${p.removeIds.length}件を整理</li>` : '')}</ul>
    ${p.unresolved.map((u) => `<div class="warn">⚠ ${esc(u)}</div>`).join('')}
    <div class="row" style="justify-content:flex-end;margin-top:8px">
      <button class="btn" data-act="showPending">カレンダーで確認</button>
      <button class="btn" data-act="rejectPending">${adj ? '現状維持' : '配置しない'}</button>
      <button class="btn primary" data-act="acceptPending">適用する</button>
    </div>
  </div>`;
}

// ---------- ホーム ----------
function progressCard(now) {
  const d = E.dayStats(S, now);
  const rate = d.rate ?? 0;
  const R = 54, C = 2 * Math.PI * R;
  const week = E.weekStats(S, now);
  return `<section class="card">
    <div class="card-h"><h2>本日のタスク消化率</h2><span class="sub num" style="font-size:12px">${d.done} / ${d.total} 件</span></div>
    <div class="progress-card">
      <div class="donut"><svg viewBox="0 0 132 132" width="132" height="132"><circle cx="66" cy="66" r="${R}" fill="none" stroke="var(--card2)" stroke-width="14"/>
        <circle cx="66" cy="66" r="${R}" fill="none" stroke="${rate >= 1 ? 'var(--ok)' : 'var(--accent)'}" stroke-width="14" stroke-linecap="round" ${rate > 0 ? '' : 'visibility="hidden"'} stroke-dasharray="${C * rate} ${C}" transform="rotate(-90 66 66)"/></svg>
        <div class="v"><b class="num">${d.rate == null ? '—' : Math.round(rate * 100) + '%'}</b><span>${d.rate == null ? '予定なし' : '完了'}</span></div></div>
      <div>
        <div class="sub" style="font-size:12px;margin-bottom:6px">今週の完了率</div>
        <div class="weekbars">${week.map((w) => `<div class="wb ${E.ymd(w.day) === E.ymd(now) ? 'today' : ''}" title="${E.jpDate(w.day)} ${w.done}/${w.total}"><div class="col"><i style="height:${Math.round((w.rate ?? 0) * 100)}%"></i></div>${'月火水木金土日'[(new Date(w.day).getDay() + 6) % 7]}</div>`).join('')}</div>
      </div>
    </div></section>`;
}

function todayList(now) {
  const s = E.startOfDay(now), e = E.addDays(s, 1);
  const items = S.events.filter((x) => x.start < e && x.end > s).sort((a, b) => a.start - b.start);
  if (!items.length) return `<div class="empty">今日の予定はありません。<br><button class="btn sm" data-act="newEvent" style="margin-top:8px">＋ 予定を追加</button></div>`;
  return `<div class="list">${items.map((x) => {
    const isNow = x.start <= now && x.end > now;
    const missed = x.type === 'task' && !x.done && x.end <= now;
    return `<div class="li ${x.done ? 'done' : ''} ${isNow ? 'now' : ''} ${missed ? 'missed' : ''}">
      ${x.type === 'task' ? `<button class="check ${x.done ? 'on' : ''}" data-act="toggleBlock" data-id="${x.id}" title="完了">✓</button>` : `<span class="dot ${x.type}" style="margin:0 6px"></span>`}
      <span class="time num">${E.hm(x.start)}–${E.hm(x.end)}</span>
      <span class="ttl" data-act="eventDetail" data-id="${x.id}" style="cursor:pointer">${esc(x.title)}${isNow ? ' <span class="chip blue">いま</span>' : ''}${missed ? ' <span class="chip p1">未完了</span>' : ''}</span>
      ${x.type === 'task' && !x.done && !missed ? `<button class="btn sm ghost" data-act="focusOn" data-id="${x.taskId}" title="このタスクで集中タイマー">集中</button>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function deadlineList(now, limit = 6) {
  const list = S.tasks.filter((t) => !t.done).sort((a, b) => a.deadline - b.deadline).slice(0, limit);
  if (!list.length) return `<div class="empty">未完了のタスクはありません。<br><button class="btn sm primary" data-act="newTask" style="margin-top:8px">＋ タスクを追加</button></div>`;
  return list.map((t) => {
    const left = t.deadline - now;
    const pr = E.taskProgress(t, S.events);
    const planned = E.plannedFutureMinutes(t, S.events, now), rem = E.remainingMinutes(t, S.events);
    const lack = rem - planned;
    return `<div class="dl">
      <div><b>${esc(t.title)}</b> <span class="chip p${t.priority || 2}">${['', '高', '中', '低'][t.priority || 2]}</span></div>
      <div class="${left < DAY ? 'urgent' : left < S.settings.leadDays * DAY ? '' : 'sub'} num" style="font-size:12.5px">${left < 0 ? '期限切れ' : `${E.relDay(t.deadline, now)} ${E.hm(t.deadline)}`}</div>
      <div class="meta">残り ${E.fmtMin(rem)}・配置済み ${E.fmtMin(planned)}${lack > 0 && left > 0 ? ` <span class="chip warn">未配置 ${E.fmtMin(lack)}</span>` : ''}</div>
      <div class="meta num">${Math.round(pr * 100)}%</div>
      <div class="bar ${pr >= 1 ? 'ok' : ''}"><i style="width:${pr * 100}%"></i></div>
    </div>`;
  }).join('');
}

function pickFocusTask(now) {
  if (ui.focusTaskId) { const t = S.tasks.find((x) => x.id === ui.focusTaskId && !x.done); if (t) return t; }
  const cur = S.events.find((e) => e.type === 'task' && !e.done && e.start <= now && e.end > now);
  if (cur) return S.tasks.find((t) => t.id === cur.taskId && !t.done) || null;
  return S.tasks.filter((t) => !t.done).sort((a, b) => (a.priority || 2) - (b.priority || 2) || a.deadline - b.deadline)[0] || null;
}

function viewHome(now) {
  const st = S.settings, mode = S.profile.mode;
  const T = E.tone(st);
  const d = E.dayStats(S, now);
  const unplaced = S.tasks.filter((t) => !t.done && t.deadline > now && E.remainingMinutes(t, S.events) - E.plannedFutureMinutes(t, S.events, now) > 0);
  const nextBreak = S.events.filter((e) => e.type === 'break' && e.start > now).sort((a, b) => a.start - b.start)[0];
  const ft = pickFocusTask(now);
  const sk = E.streak(S, now);
  const hour = new Date(now).getHours();
  const hello = hour < 5 ? 'おつかれさまです' : hour < 11 ? 'おはようございます' : hour < 18 ? 'こんにちは' : 'こんばんは';

  const focusHero = `<section class="card focus-hero">
      <div class="label">今取り組む1つのタスク</div>
      ${ft ? `<div class="big">${esc(ft.title)}</div>
        <div class="sub" style="font-size:13px">締め切り ${E.relDay(ft.deadline, now)} ${E.hm(ft.deadline)}・残り ${E.fmtMin(E.remainingMinutes(ft, S.events))}</div>
        <div class="row" style="justify-content:center;margin-top:16px">
          <button class="btn lg primary" data-act="startFocus" data-id="${ft.id}">◉ ${st.focusWork}分 集中スタート</button>
          <button class="btn" data-act="completeTask" data-id="${ft.id}">✓ 完了</button>
          <button class="btn ghost" data-act="nextFocus">別のタスク</button></div>
        <div class="faint" style="font-size:12px;margin-top:10px">🔥 連続達成 ${sk}日</div>`
      : `<div class="big">取り組むタスクはありません</div><button class="btn primary" data-act="newTask" style="margin-top:10px">＋ タスクを追加</button>`}
    </section>`;

  const breakCard = st.breakStyle === 'cycle' ? `<section class="card"><div class="card-h"><h2>休憩リズム</h2><span class="chip core">コア機能</span></div>
      <div class="row"><div style="font-size:28px;font-weight:800" class="num">${nextBreak ? E.hm(nextBreak.start) : '—'}</div>
      <div class="sub" style="font-size:12.5px">${nextBreak ? `次の休憩（${E.blockMin(nextBreak)}分）${E.ymd(nextBreak.start) !== E.ymd(now) ? `・${E.jpDate(nextBreak.start)}` : ''}` : '配置済みの休憩はありません'}<br>${st.workMin}分作業＋${st.breakMin}分休憩のサイクル</div></div></section>`
    : `<section class="card"><div class="card-h"><h2>休憩の目安</h2></div><div class="sub" style="font-size:13px">疲労ベースの控えめ提案：${st.workMin}分ほど続けたら${st.breakMin}分休みましょう。集中タイマーでも休憩を提案します。</div></section>`;

  return `
  <div class="page-h"><div><h1>${hello}</h1><div class="greet">${esc(T.greet(d.rate ?? 0))}</div></div>
    <div class="row"><button class="btn" data-act="newEvent">＋ 予定</button><button class="btn primary" data-act="newTask">＋ タスク</button></div></div>
  ${unplaced.length ? `<section class="card" style="margin-bottom:16px;border-color:var(--warn)"><div class="row"><b>未配置の作業時間があるタスク：${unplaced.length}件</b><span class="sub" style="font-size:12px">${unplaced.slice(0, 3).map((t) => esc(t.title)).join('、')}</span><span class="spacer"></span><button class="btn primary sm" data-act="planWeek">自動でプランを作成</button></div></section>` : ''}
  <div class="grid2">
    <div class="stack">
      ${st.pinProgress ? progressCard(now) : ''}
      ${st.focusHome ? focusHero : ''}
      <section class="card"><div class="card-h"><h2>今日の予定</h2><button class="btn sm ghost" data-act="nav" data-v="calendar">カレンダー →</button></div>${todayList(now)}</section>
      ${!st.focusHome ? '' : `<section class="card"><div class="card-h"><h2>締め切り</h2></div>${deadlineList(now, 4)}</section>`}
    </div>
    <div class="stack">
      ${!st.focusHome ? `<section class="card"><div class="card-h"><h2>締め切りと進捗</h2><span class="sub" style="font-size:12px">${st.stagedNotices ? '7日前・3日前・前日に通知' : `${st.leadDays}日前から通知`}</span></div>${deadlineList(now)}</section>` : ''}
      ${S.kit.enabled ? kitCard(now) : ''}
      ${mode === 'A' || st.breakStyle === 'cycle' ? breakCard : ''}
      ${!st.pinProgress ? progressCard(now) : ''}
      ${!st.focusHome ? `<section class="card"><div class="card-h"><h2>集中タイマー</h2><span class="sub" style="font-size:12px">🔥 ${sk}日連続</span></div>
        <div class="row"><span class="sub" style="font-size:13px">${ft ? `次：${esc(ft.title)}` : 'タスクを選んで開始'}</span><span class="spacer"></span><button class="btn primary sm" data-act="${ft ? 'startFocus' : 'nav'}" data-id="${ft?.id || ''}" data-v="focus">◉ ${st.focusWork}分 開始</button></div></section>` : breakCard}
      ${S.tasks.length + S.events.length === 0 ? `<section class="card"><h2>はじめての方へ</h2><p class="sub" style="font-size:13px">締め切りと所要時間を入れたタスクを追加すると、空き時間に作業ブロックと休憩が自動で配置されます。</p><button class="btn sm" data-act="sample">サンプルデータで試す</button></section>` : ''}
    </div>
  </div>`;
}

function kitCard(now) {
  const kt = S.tasks.filter((t) => t.source === 'kit' && !t.done);
  const soon = kt.filter((t) => t.deadline - now <= 2 * DAY).length;
  return `<section class="card"><div class="card-h"><h2>KIT課題</h2><span class="chip blue">ポータル自動取得</span></div>
    <div class="row" style="margin-bottom:6px"><b class="num" style="font-size:22px">${kt.length}</b><span class="sub">件が未提出</span>${soon ? `<span class="chip p1">48時間以内 ${soon}件</span>` : ''}<span class="spacer"></span>
      <button class="btn sm" data-act="kitSync" ${ui.kitSyncing ? 'disabled' : ''}>⟳ 今すぐ取得</button></div>
    <div style="font-size:12px" data-kit-status>${kitStatusText()}</div>
    ${S.kit.lastResult && !S.kit.lastResult.ok || /ログイン/.test(S.kit.lastResult?.text || '') ? '<button class="btn sm" data-act="kitLogin" style="margin-top:8px">KITポータルにログイン</button>' : ''}
  </section>`;
}

// ---------- カレンダー（FUNC-03） ----------
function viewCalendar(now) {
  const isTL = ui.calView === 'timeline';
  const start = isTL ? E.startOfDay(ui.calDate) : E.weekStart(ui.calDate);
  const days = isTL ? 1 : 7;
  const label = isTL ? `${new Date(start).getFullYear()}年${E.jpDate(start)}` : `${E.jpDate(start, false)} 〜 ${E.jpDate(E.addDays(start, 6), false)}`;
  const ws = E.hmToMin(S.settings.workStart), we0 = E.hmToMin(S.settings.workEnd), we = we0 <= ws ? we0 + 1440 : we0;
  const cols = Array.from({ length: days }, (_, i) => E.addDays(start, i));
  const hh = isTL ? 64 : 46;
  const pendingAdd = S.pending ? S.pending.add : [];
  const pendingRm = new Set(S.pending ? S.pending.removeIds : []);
  const col = (d) => {
    const dEnd = E.addDays(d, 1);
    const evs = S.events.concat(pendingAdd.map((e) => ({ ...e, preview: true }))).filter((e) => e.start < dEnd && e.end > d).sort((a, b) => a.start - b.start || b.end - a.end);
    // 重なり合うまとまり（クラスタ）ごとにレーンを分ける
    const place = []; let lanes = [], cluster = [], cEnd = -1;
    const flush = () => { cluster.forEach((x) => (x.n = lanes.length)); cluster = []; lanes = []; };
    for (const e of evs) {
      if (e.start >= cEnd) { flush(); cEnd = -1; }
      let li = lanes.findIndex((end) => end <= e.start); if (li < 0) { li = lanes.length; lanes.push(0); }
      lanes[li] = e.end; cEnd = Math.max(cEnd, e.end);
      const item = { e, li, n: 1 }; place.push(item); cluster.push(item);
    }
    flush();
    // 作業時間外の網掛け
    const offs = [];
    const segs = [[ws, Math.min(we, 1440)], ...(we > 1440 ? [[0, we - 1440]] : [])].sort((a, b) => a[0] - b[0]);
    let c = 0; for (const [a, b] of segs) { if (a > c) offs.push([c, a]); c = Math.max(c, b); } if (c < 1440) offs.push([c, 1440]);
    return `<div class="daycol" data-act="calClick" data-day="${d}">
      ${offs.map(([a, b]) => `<div class="off" style="top:${a / 60 * hh}px;height:${(b - a) / 60 * hh}px"></div>`).join('')}
      ${place.map(({ e, li, n: nL }) => {
        const top = Math.max(0, (e.start - d) / MIN) / 60 * hh, bot = Math.min(1440, (e.end - d) / MIN) / 60 * hh;
        const missed = e.type === 'task' && !e.done && e.end <= now;
        const w = 100 / nL;
        const tiny = bot - top < 30;
        return `<div class="ev ${e.type} ${e.done ? 'done' : ''} ${missed ? 'missed' : ''} ${tiny ? 'tiny' : ''}" data-act="eventDetail" data-id="${e.id}" ${e.preview ? 'data-preview="1"' : ''}
          style="top:${top}px;height:${Math.max(e.type === 'break' ? 6 : 14, bot - top - 1)}px;left:calc(${li * w}% + 3px);right:auto;width:calc(${w}% - 6px);${e.preview ? 'outline:2px dashed var(--accent);opacity:.85;' : ''}${pendingRm.has(e.id) ? 'opacity:.35;text-decoration:line-through;' : ''}"
          title="${esc(e.title)} ${E.hm(e.start)}–${E.hm(e.end)}">
          <span class="t">${e.type === 'task' && e.done ? '✓ ' : ''}${esc(e.title)}</span><span class="h num">${E.hm(e.start)}–${E.hm(e.end)}${isTL && e.type === 'task' ? `・${E.blockMin(e)}分` : ''}${e.preview ? '・案' : ''}</span></div>`;
      }).join('')}
      ${now >= d && now < dEnd ? `<div class="nowline" style="top:${(now - d) / MIN / 60 * hh}px"></div>` : ''}
    </div>`;
  };
  return `
  <div class="page-h"><div class="row"><h1>カレンダー</h1>
      <div class="tabs" role="tablist"><button class="${!isTL ? 'on' : ''}" data-act="calView" data-v="week">週間</button><button class="${isTL ? 'on' : ''}" data-act="calView" data-v="timeline">タイムライン</button></div></div>
    <div class="row"><button class="btn sm" data-act="calMove" data-v="-1">◀</button><button class="btn sm" data-act="calToday">今日</button><button class="btn sm" data-act="calMove" data-v="1">▶</button>
      <b class="num" style="min-width:150px;text-align:center">${label}</b>
      <button class="btn sm" data-act="planWeek">⟳ 週間プラン自動作成</button><button class="btn sm primary" data-act="newEvent">＋ 予定</button></div></div>
  <div class="cal ${isTL ? 'timeline' : ''}" style="--days:${days};--hh:${hh}px">
    <div class="cal-head"><div></div>${cols.map((d) => `<div class="${E.ymd(d) === E.ymd(now) ? 'today' : ''}" ${!isTL ? `data-act="calDay" data-day="${d}" style="cursor:pointer"` : ''}>${'日月火水木金土'[new Date(d).getDay()]}<b>${new Date(d).getDate()}</b></div>`).join('')}</div>
    <div class="cal-body"><div class="hours">${Array.from({ length: 24 }, (_, h) => `<div>${h ? h + ':00' : ''}</div>`).join('')}</div>${cols.map(col).join('')}</div>
  </div>
  <div class="row" style="margin-top:10px"><div class="legend"><span><i class="dot task"></i>作業（タスク）</span><span><i class="dot break"></i>休憩</span><span><i class="dot fixed"></i>予定</span><span style="color:var(--danger)">■ 未完了のまま過ぎた作業</span></div>
    <span class="spacer"></span><span class="faint" style="font-size:12px">空いている所をクリックで予定を追加</span></div>`;
}

// ---------- フォーカス（FUNC-06） ----------
function viewFocus(now) {
  const st = S.settings;
  const open = S.tasks.filter((t) => !t.done).sort((a, b) => a.deadline - b.deadline);
  const sel = timer.taskId || ui.focusTaskId || pickFocusTask(now)?.id || '';
  const sk = E.streak(S, now), best = E.bestStreak(S, now);
  const today = E.ymd(now);
  const focusToday = S.focusLog.filter((f) => f.date === today).reduce((a, f) => a + f.minutes, 0);
  const doneR = S.routineLog[today] || [];
  // 5週間分のヒートマップ（月曜始まり）
  const hs = E.addDays(E.weekStart(now), -28);
  const cells = Array.from({ length: 35 }, (_, i) => E.addDays(hs, i));
  return `
  <div class="page-h"><div><h1>フォーカス</h1><div class="greet">選んだ1つのタスクだけに集中します（${st.focusWork}分作業＋${st.focusBreak}分休憩）</div></div></div>
  <div class="grid2">
    <section class="card">
      <div class="field"><span>取り組むタスク</span><select id="focus-task" ${timer.phase !== 'idle' ? 'disabled' : ''}>
        <option value="">（タスクを選ばずに集中する）</option>
        ${open.map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.title)}（${E.relDay(t.deadline, now)}・残り${E.fmtMin(E.remainingMinutes(t, S.events))}）</option>`).join('')}</select></div>
      <div class="timer-wrap">
        <div class="ring"><svg viewBox="0 0 260 260" width="260" height="260"><circle cx="130" cy="130" r="116" fill="none" stroke="var(--card2)" stroke-width="12"/>
          <circle id="ring-fg" cx="130" cy="130" r="116" fill="none" stroke="var(--accent)" stroke-width="12" stroke-linecap="round" stroke-dasharray="0 729" transform="rotate(-90 130 130)"/></svg>
          <div class="v"><div class="clock num" id="clock">${pad2(st.focusWork)}:00</div><div class="ph" id="phase">待機中</div></div></div>
        <div class="row" id="timer-btns"></div>
        <div class="faint" style="font-size:12px">今日の集中時間：<b class="num">${E.fmtMin(focusToday)}</b></div>
      </div>
    </section>
    <div class="stack">
      <section class="card"><div class="card-h"><h2>連続達成（ストリーク）</h2><span class="sub" style="font-size:12px">最長 ${best}日</span></div>
        <div class="row" style="align-items:flex-end;margin-bottom:12px"><span class="streak-num num">${sk}</span><span class="sub">日連続</span></div>
        <div class="badges">${E.BADGES.map((b) => `<div class="badge ${best >= b.days ? 'got' : ''}" title="${b.days}日連続で獲得"><span class="i">${b.icon}</span>${b.name}</div>`).join('')}</div>
      </section>
      <section class="card"><div class="card-h"><h2>毎日のルーティン</h2><button class="btn sm" data-act="addRoutine">＋ 追加</button></div>
        ${S.routines.length ? `<div class="list">${S.routines.map((r) => `<div class="li ${doneR.includes(r.id) ? 'done' : ''}"><button class="check ${doneR.includes(r.id) ? 'on' : ''}" data-act="toggleRoutine" data-id="${r.id}">✓</button><span class="ttl">${esc(r.title)}</span><button class="btn sm ghost danger" data-act="delRoutine" data-id="${r.id}" title="削除">×</button></div>`).join('')}</div>`
          : `<div class="empty">ルーティンがない場合は、集中セッションを1回終えた日を「達成」として数えます。</div>`}
      </section>
      <section class="card"><div class="card-h"><h2>達成カレンダー</h2></div>
        <div class="heat">${'月火水木金土日'.split('').map((w) => `<div class="hd">${w}</div>`).join('')}
          ${cells.map((d) => `<div class="c ${E.dayAchieved(S, E.ymd(d)) ? 'on' : ''} ${E.ymd(d) === today ? 'today' : ''} ${d > now ? 'future' : ''}" title="${E.jpDate(d)}">${new Date(d).getDate()}</div>`).join('')}</div>
      </section>
    </div>
  </div>`;
}
const pad2 = (n) => String(n).padStart(2, '0');

function tickTimer() {
  const now = Date.now();
  if (timer.running && now >= timer.endsAt) finishPhase();
  if (ui.view !== 'focus') return;
  const clock = $('#clock'); if (!clock) return;
  const remain = timer.phase === 'idle' ? S.settings.focusWork * MIN : timer.running ? timer.endsAt - now : timer.remain;
  const total = timer.phase === 'idle' ? remain : timer.total;
  const sec = Math.max(0, Math.ceil(remain / 1000));
  clock.textContent = `${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;
  $('#phase').textContent = timer.phase === 'work' ? (timer.running ? '集中' : '一時停止中') : timer.phase === 'break' ? '休憩' : '待機中';
  const fg = $('#ring-fg');
  const frac = timer.phase === 'idle' ? 0 : 1 - remain / total;
  fg.setAttribute('stroke-dasharray', `${729 * frac} 729`);
  fg.style.visibility = frac > 0.002 ? 'visible' : 'hidden';
  fg.setAttribute('stroke', timer.phase === 'break' ? 'var(--teal)' : 'var(--accent)');
  const btns = $('#timer-btns');
  const want = timer.phase === 'idle' ? 'idle' : `${timer.phase}-${timer.running}`;
  if (btns.dataset.state !== want) {
    btns.dataset.state = want;
    btns.innerHTML = timer.phase === 'idle'
      ? `<button class="btn lg primary" data-act="startFocus">◉ スタート</button>`
      : `${timer.running ? '<button class="btn lg" data-act="pauseFocus">❚❚ 一時停止</button>' : '<button class="btn lg primary" data-act="resumeFocus">▶ 再開</button>'}
         <button class="btn" data-act="skipFocus">${timer.phase === 'work' ? '休憩へ' : '休憩を終える'}</button><button class="btn ghost danger" data-act="stopFocus">終了</button>`;
  }
  document.title = timer.phase === 'idle' ? 'パーソナライズ・スケジューラー' : `${clock.textContent} ${timer.phase === 'work' ? '集中' : '休憩'}`;
}

function startFocus(taskId) {
  const sel = $('#focus-task');
  timer = { phase: 'work', running: true, total: S.settings.focusWork * MIN, endsAt: Date.now() + S.settings.focusWork * MIN, remain: 0, taskId: taskId ?? (sel ? sel.value || null : null), startedAt: Date.now() };
  ui.focusTaskId = timer.taskId;
  if (ui.view !== 'focus') nav('focus'); else render();
}
function logFocus(minutes, completed) {
  const date = E.ymd(Date.now());
  let f = S.focusLog.find((x) => x.date === date && x.taskId === timer.taskId);
  if (!f) { f = { date, taskId: timer.taskId, minutes: 0, sessions: 0, aborted: 0 }; S.focusLog.push(f); }
  if (minutes > 0) f.minutes += minutes;
  if (completed) f.sessions++; else f.aborted++;
  const t = S.tasks.find((x) => x.id === timer.taskId);
  if (t && minutes > 0) t.spentMin = (t.spentMin || 0) + minutes;
  S.focusLog = S.focusLog.slice(-1000);
  save();
}
function finishPhase() {
  const T = E.tone(S.settings);
  const silent = E.inQuiet(S.settings, Date.now());
  if (timer.phase === 'work') {
    logFocus(Math.round(timer.total / MIN), true);
    api.notify({ title: '集中セッション完了', body: T.breakStart(), silent });
    toast('集中セッション完了', T.breakStart());
    timer = { ...timer, phase: 'break', running: true, total: S.settings.focusBreak * MIN, endsAt: Date.now() + S.settings.focusBreak * MIN };
  } else {
    const t = S.tasks.find((x) => x.id === timer.taskId);
    api.notify({ title: '休憩終了', body: T.workStart(t ? t.title : '作業'), silent });
    toast('休憩終了', T.workStart(t ? t.title : '作業'));
    timer = { ...timer, phase: 'idle', running: false };
  }
  render();
}
function stopFocus() {
  if (timer.phase === 'work') {
    const elapsed = Math.round((timer.total - (timer.running ? timer.endsAt - Date.now() : timer.remain)) / MIN);
    logFocus(elapsed >= 5 ? elapsed : 0, false);
    if (elapsed >= 5) toast('セッションを終了しました', `${elapsed}分の作業を記録しました`);
  }
  timer = { ...timer, phase: 'idle', running: false };
  document.title = 'パーソナライズ・スケジューラー';
  render();
}

// ---------- タスク ----------
function viewTasks(now) {
  const list = S.tasks.filter((t) => (ui.taskFilter === 'open' ? !t.done : t.done)).sort((a, b) => (ui.taskFilter === 'open' ? a.deadline - b.deadline : (b.doneAt || 0) - (a.doneAt || 0)));
  return `
  <div class="page-h"><div><h1>タスク</h1><div class="greet">締め切りと所要時間を入れると、空き時間に作業ブロックと休憩を逆算して配置します</div></div>
    <div class="row"><button class="btn" data-act="planWeek">⟳ まとめて配置</button><button class="btn primary" data-act="newTask">＋ タスクを追加</button></div></div>
  <section class="card ai-box" style="margin-bottom:16px">
    <div class="card-h"><h2>文章でまとめて入力</h2><span class="chip blue">Gemini</span></div>
    ${ui.gemStatus.hasKey
      ? `<textarea id="ai-text" placeholder="例：金曜の17時までにゼミの発表資料を作る（3時間くらい）。来週月曜までにレポート2000字。明日中に図書館の本を返す"></textarea>
         <div class="row" style="margin-top:8px"><span class="faint" style="font-size:12px">入力した文章は Google の Gemini API に送信されます</span><span class="spacer"></span><button class="btn primary" data-act="aiParse" id="ai-parse-btn">タスクに変換</button></div>
         <div id="ai-result"></div>`
      : `<div class="sub" style="font-size:13px">長い文章から複数のタスク（締め切り・所要時間）をまとめて作れます。設定 → KITポータル連携 で Gemini API キーを登録すると使えます。</div>`}
  </section>
  <section class="card">
    <div class="card-h"><div class="tabs"><button class="${ui.taskFilter === 'open' ? 'on' : ''}" data-act="taskFilter" data-v="open">未完了 ${S.tasks.filter((t) => !t.done).length}</button><button class="${ui.taskFilter === 'done' ? 'on' : ''}" data-act="taskFilter" data-v="done">完了 ${S.tasks.filter((t) => t.done).length}</button></div></div>
    ${list.length ? list.map((t) => taskCard(t, now)).join('') : `<div class="empty">${ui.taskFilter === 'open' ? 'タスクはありません' : '完了したタスクはまだありません'}</div>`}
  </section>`;
}
function taskCard(t, now) {
  const pr = E.taskProgress(t, S.events);
  const rem = E.remainingMinutes(t, S.events), planned = E.plannedFutureMinutes(t, S.events, now);
  const lack = rem - planned;
  const left = t.deadline - now;
  const status = t.done ? `<span class="chip ok">完了 ${t.doneAt ? E.jpDate(t.doneAt) : ''}</span>` : left < 0 ? '<span class="chip p1">期限切れ</span>' : lack > 0 ? `<span class="chip warn">未配置 ${E.fmtMin(lack)}</span>` : '<span class="chip ok">配置済み</span>';
  return `<div class="task-card ${t.done ? 'done' : ''}">
    <button class="check ${t.done ? 'on' : ''}" data-act="completeTask" data-id="${t.id}" title="完了">✓</button>
    <div><div class="t">${t.source === 'kit' ? '<span class="chip teal" title="KITポータルから自動取得">KIT</span> ' : ''}${esc(t.title)} <span class="chip p${t.priority || 2}">${['', '高', '中', '低'][t.priority || 2]}</span> ${status}</div>
      <div class="meta"><span class="${!t.done && left < DAY ? 'urgent' : ''}">締め切り ${E.jpDate(t.deadline)} ${E.hm(t.deadline)}（${E.relDay(t.deadline, now)}）</span><span>見積もり ${E.fmtMin(t.estimateMin || 0)}</span><span>完了 ${E.fmtMin(E.doneMinutes(t, S.events))}</span>${planned ? `<span>予定 ${E.fmtMin(planned)}</span>` : ''}</div>
      ${t.notes ? `<div class="meta">${esc(t.notes)}</div>` : ''}${t.kitNote && !t.done ? `<div class="meta" style="color:var(--warn)">${esc(t.kitNote)}</div>` : ''}</div>
    <div class="acts">${!t.done ? `${lack > 0 && left > 0 ? `<button class="btn sm primary" data-act="placeTask" data-id="${t.id}">配置</button>` : ''}<button class="btn sm" data-act="startFocus" data-id="${t.id}">集中</button>` : ''}
      <button class="btn sm" data-act="editTask" data-id="${t.id}">編集</button><button class="btn sm ghost danger" data-act="deleteTask" data-id="${t.id}">削除</button></div>
    <div class="bar ${pr >= 1 ? 'ok' : ''}"><i style="width:${pr * 100}%"></i></div>
  </div>`;
}

async function aiParse() {
  const text = $('#ai-text')?.value.trim(); if (!text) return;
  const btn = $('#ai-parse-btn'); btn.disabled = true; btn.textContent = '変換中…';
  const now = new Date();
  const res = await api.gemini.extractText({ text, now: localInput(now.getTime()), weekday: '日月火水木金土'[now.getDay()], model: S.kit.model || undefined });
  btn.disabled = false; btn.textContent = 'タスクに変換';
  const out = $('#ai-result');
  if (!res.ok) { out.innerHTML = `<div class="warn" style="color:var(--warn);margin-top:8px">⚠ ${esc(res.error)}</div>`; return; }
  ui.aiDraft = res.data.items.map((t) => ({ ...t, title: t.subject ? `${t.subject}｜${t.title}` : t.title, priority: 2, deadline: fromLocalInput(t.deadline) || E.addDays(E.startOfDay(Date.now()), 7) + 23 * HOUR + 59 * MIN }));
  out.innerHTML = `<div style="margin-top:10px">${ui.aiDraft.map((t, i) => `<div class="li"><input type="checkbox" checked data-ai-i="${i}"><span class="ttl"><b>${esc(t.title)}</b> <span class="sub" style="font-size:12px">${E.jpDate(t.deadline)} ${E.hm(t.deadline)}まで・${E.fmtMin(t.estimateMin)}・優先度${['', '高', '中', '低'][t.priority]}</span></span></div>`).join('')}
    <div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn primary" data-act="aiAdd">チェックしたタスクを追加して配置</button></div></div>`;
}
function aiAdd() {
  const picks = [...document.querySelectorAll('[data-ai-i]')].filter((c) => c.checked).map((c) => ui.aiDraft[+c.dataset.aiI]);
  const added = picks.map((t) => ({ id: E.uid(), title: t.title, deadline: t.deadline, estimateMin: t.estimateMin, priority: t.priority, notes: t.notes || '', done: false, createdAt: Date.now(), spentMin: 0 }));
  S.tasks.push(...added);
  ui.aiDraft = null;
  commit();
  if (added.length) planWeek(added);
}

// ---------- 設定 ----------
function setRow(label, help, control) {
  return `<div class="set-row"><div class="l"><b>${label}</b>${help ? `<small>${help}</small>` : ''}</div><div class="r">${control}</div></div>`;
}
const num = (k, min, max, step = 1, unit = '') => `<input type="number" data-set="${k}" data-type="num" min="${min}" max="${max}" step="${step}" value="${S.settings[k]}">${unit ? `<span class="sub">${unit}</span>` : ''}`;
const time = (k) => `<input type="time" data-set="${k}" value="${S.settings[k] === '24:00' ? '00:00' : S.settings[k]}">`;
const tog = (k) => `<input type="checkbox" data-set="${k}" data-type="bool" ${S.settings[k] ? 'checked' : ''}>`;
const sel = (k, opts) => `<select data-set="${k}" ${typeof Object.values(opts)[0] === 'number' ? 'data-type="num"' : ''}>${Object.entries(opts).map(([v, l]) => `<option value="${v}" ${String(S.settings[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

function viewSettings() {
  const st = S.settings, p = S.profile, ai = ui.aiStatus;
  const T = E.tone(st);
  return `
  <div class="page-h"><div><h1>設定</h1><div class="greet">診断で自動設定された内容は、いつでも手動で変更できます</div></div></div>
  <section class="card set-sec">
    <div class="card-h"><h2>性格診断とプリセットモード</h2><button class="btn sm" data-act="rediagnose">診断をやり直す</button></div>
    <div class="mode-cards">${['A', 'B', 'C'].map((m) => { const M = E.MODES[m]; return `<button class="mode-card ${p.mode === m ? 'on' : ''}" data-act="setMode" data-v="${m}">
      <span class="chip ${m === 'A' ? 'core' : 'teal'}">${M.tag}</span><h3>${M.short}：${M.name}</h3><div class="sub" style="font-size:12px">${M.target}</div><ul>${M.features.map((f) => `<li>${f}</li>`).join('')}</ul></button>`; }).join('')}</div>
    ${p.reasons?.length ? `<details style="margin-top:12px"><summary class="sub" style="cursor:pointer;font-size:13px">前回の診断結果（${p.diagnosedAt ? E.jpDate(p.diagnosedAt) : ''}）</summary><ul class="reasons">${p.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>` : ''}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>スケジュール・休憩（FUNC-01／02）</h2></div>
    ${setRow('作業時間帯', '自動配置はこの時間帯の中だけで行います（深夜をまたぐ設定も可）', `${time('workStart')}<span class="sub">〜</span>${time('workEnd')}`)}
    ${setRow('生活リズム', '選ぶと作業時間帯をまとめて設定します', `<select data-act-change="chronotype">${Object.entries(E.CHRONOTYPES).map(([k, c]) => `<option value="${k}" ${p.chronotype === k ? 'selected' : ''}>${c.label}（${c.desc}）</option>`).join('')}</select>`)}
    ${setRow('1日の余白（バッファ率）', `作業時間帯のうち、予定を入れずに残す割合：<b class="num">${Math.round(st.bufferRate * 100)}%</b>`, `<input type="range" min="0" max="0.5" step="0.05" data-set="bufferRate" data-type="num" value="${st.bufferRate}">`)}
    ${setRow('1日の作業時間の上限', '自動配置で1日に入れる作業の合計（詰め込みすぎ防止）', num('dailyWorkMax', 30, 960, 30, '分'))}
    ${setRow('休憩スタイル', '', sel('breakStyle', { cycle: '定期休憩サイクル', fatigue: '疲労ベースの控えめ提案' }))}
    ${setRow('作業ブロックの長さ／休憩', '', `${num('workMin', 15, 180, 5)}<span class="sub">分作業＋</span>${num('breakMin', 0, 60, 5)}<span class="sub">分休憩</span>`)}
    ${setRow('カレンダーの初期表示', '', sel('defaultView', { week: '週間カレンダー', timeline: 'タイムライン' }))}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>通知（FUNC-04）</h2><button class="btn sm" data-act="testNotify">テスト通知</button></div>
    ${setRow('通知を使う', '', tog('notifications'))}
    ${setRow('1日の通知上限', '朝のサマリー・夕方のリマインド・締め切り通知の合計（段階通知・直前リマインダー・休憩アラームは別枠）', num('dailyCap', 0, 10, 1, '回'))}
    ${setRow('朝のサマリー／夕方のリマインド', '', `${time('morningTime')}${time('eveningTime')}`)}
    ${setRow('締め切り通知の開始', '', sel('leadDays', { 7: '7日前から', 5: '5日前から', 3: '3日前から', 1: '前日のみ' }))}
    ${setRow('段階的な早期通知', '7日前（計画着手）・3日前（進捗確認）・前日（最終確認）', tog('stagedNotices'))}
    ${setRow('予定開始前の直前リマインダー', '', `${tog('preStartNotice')}${num('preStartMin', 1, 60, 1, '分前')}`)}
    ${setRow('おやすみ時間（サイレント）', 'この時間帯は音を鳴らさずバナー表示のみ', `${time('quietStart')}<span class="sub">〜</span>${time('quietEnd')}`)}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>フォーカス・ホーム表示（FUNC-05／06）</h2></div>
    ${setRow('集中タイマー', '', `${num('focusWork', 5, 120, 5)}<span class="sub">分作業＋</span>${num('focusBreak', 1, 60, 1)}<span class="sub">分休憩</span>`)}
    ${setRow('ホームに「今取り組む1つのタスク」を大きく表示', '', tog('focusHome'))}
    ${setRow('ホーム上部に消化率グラフを固定', '', tog('pinProgress'))}
  </section>

  ${kitSettings()}

  <section class="card set-sec"><div class="card-h"><h2>AI再調整（FUNC-07）</h2></div>
    ${setRow('再調整の反映方法', st.approval ? '予定を勝手に書き換えず、提案カードで「適用する」を押したときだけ反映します' : '自動で反映し、通知で「元に戻す」ことができます', sel('approval', { true: '承認制（提案ポップアップ）', false: '自動で反映' }))}
    ${setRow('再調整エンジン', 'ローカル：オフラインで動く計算。Claude：空き時間とタスクを Claude API に送り、提案を受け取ります（制約を満たさない提案は自動で破棄）', sel('aiEngine', { local: 'ローカル（オフライン）', claude: 'Claude API' }))}
    ${setRow('Claude API キー', ai.hasKey ? `登録済み${ai.stored ? '（暗号化して保存）' : '（環境変数）'}・モデル ${esc(ai.model)}` : 'console.anthropic.com で発行したキーを入力（この端末に暗号化して保存）',
      `<input type="password" id="api-key" placeholder="sk-ant-..." style="width:180px"><button class="btn sm" data-act="saveKey">保存</button>${ai.stored ? '<button class="btn sm ghost danger" data-act="delKey">削除</button>' : ''}<button class="btn sm" data-act="pingAI" ${ai.hasKey ? '' : 'disabled'}>接続テスト</button>`)}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>テーマ・通知トーン（FUNC-08）</h2></div>
    ${setRow('画面テーマ', '夜間の作業に配慮してダークが標準です', sel('theme', { dark: 'ダーク', light: 'ライト' }))}
    ${setRow('通知文言のトーン', `例：「${esc(T.morning(3, ''))}」`, sel('tone', { cheer: '励まし系', logic: '論理的', simple: 'シンプル' }))}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>利用実績による自動微調整</h2></div>
    ${setRow('自動微調整', '直近7日の達成率や集中タイマーの中断状況から、余白（バッファ率）や集中時間を毎日少しずつ調整します', tog('autoTune'))}
    ${S.tuneLog.length ? `<div class="log">${S.tuneLog.map((l) => `<div>${E.jpDate(l.at)} ${esc(l.text)}</div>`).join('')}</div>` : '<div class="faint" style="font-size:12px">まだ調整履歴はありません</div>'}
  </section>

  <section class="card set-sec"><div class="card-h"><h2>データ</h2><span class="sub" style="font-size:12px" id="enc-status"></span></div>
    <div class="row"><button class="btn" data-act="export">書き出し（バックアップ）</button><button class="btn" data-act="import">読み込み</button><span class="spacer"></span><button class="btn danger" data-act="reset">すべてのデータを削除</button></div>
  </section>`;
}

const kset = (k, type = 'text', extra = '') => type === 'bool'
  ? `<input type="checkbox" data-kit="${k}" data-type="bool" ${S.kit[k] ? 'checked' : ''}>`
  : `<input type="${type}" data-kit="${k}" ${type === 'number' ? 'data-type="num"' : ''} value="${esc(S.kit[k])}" ${extra}>`;
function kitSettings() {
  const K = S.kit, g = ui.gemStatus;
  return `<section class="card set-sec"><div class="card-h"><h2>KITポータル連携（課題の自動収集）</h2><span class="chip blue">Gemini</span></div>
    <p class="sub" style="font-size:12.5px;margin:0 0 6px">アプリ内のブラウザで KITポータルの「課題状況照会」と Moodle を<b>読むだけ</b>で開き、Gemini が課題を読み取ってタスクに登録・作業時間を配置します。
      提出・削除・受験などのボタンには一切触れません。パスワードはアプリに保存されません（ログインはご自身で行い、その状態だけを保持します）。</p>
    ${setRow('自動取得を使う', `<span data-kit-status>${kitStatusText()}</span>`, `${kset('enabled', 'bool')}<button class="btn sm" data-act="kitSync" ${ui.kitSyncing ? 'disabled' : ''}>⟳ 今すぐ取得</button>`)}
    ${setRow('ログイン', '最初に一度ログインしてください。ログインが切れたら通知します', `<button class="btn sm" data-act="kitLogin">KITポータル</button><button class="btn sm" data-act="kitLoginMoodle">Moodle</button>`)}
    ${setRow('取得の間隔', 'アプリ起動中、この間隔でポータルを確認します', `${kset('intervalH', 'number', 'min="1" max="24" step="1" style="width:64px"')}<span class="sub">時間ごと</span>${kset('onStart', 'bool')}<span class="sub">起動時にも取得</span>`)}
    ${setRow('対象科目', '空欄ならすべての科目。読点区切りで今学期の履修科目を書くと、それ以外（終わった前期の科目など）を除外します', `<input type="text" data-kit="courses" value="${esc(K.courses)}" placeholder="例：〇〇論、△△演習" style="width:300px">`)}
    ${setRow('Moodle のコースID', 'Moodle のコースのURL「course/view.php?id=〇〇」の数字（カンマ区切り。空欄なら Moodle は読まない）', kset('moodleCourses', 'text', 'style="width:120px" placeholder="例：123, 456"'))}
    ${setRow('課題チェックリストも使う', `別の仕組み（Claude の定期タスクなど）で更新している課題チェックリストの Markdown。「本当の締切」と手動の [x] を優先します。更新されたら自動で取り込みます<br><span class="faint">${esc(K.checklistPath || '未選択')}</span>`, `${kset('useChecklist', 'bool')}<button class="btn sm" data-act="kitPickChecklist">ファイルを選ぶ</button>`)}
    <div class="set-row" style="display:block"><div class="l"><b>本当の締切のルール</b><small>課題状況照会の日時が「遅れ提出の期限」になっている科目などを書いておくと、Gemini がこちらを最優先で使います</small></div>
      <textarea data-kit="rules" rows="6" style="width:100%;margin-top:6px;font-size:12.5px" placeholder="${esc(RULES_PLACEHOLDER)}">${esc(K.rules)}</textarea></div>
    <div class="set-row" style="display:block"><div class="l" style="display:flex;align-items:center;gap:8px"><div style="flex:1"><b>締切が書かれた資料（PDF）</b><small>課題管理表・提出ルール・授業予定などのPDFを Gemini に添付して、本当の締切を読み取ります（内容が変わったときだけ送信）</small></div>
      <button class="btn sm" data-act="kitFindDocs">KIT授業資料から探す</button><button class="btn sm" data-act="kitPickDocs">追加</button></div>
      ${K.docs.length ? `<div class="list" style="margin-top:6px">${K.docs.map((d, i) => `<div class="li" style="padding:4px"><span class="ttl" style="font-size:12.5px" title="${esc(d)}">📄 ${esc(d.split(/[\\/]/).slice(-2).join(' / '))}</span><button class="btn sm ghost danger" data-act="kitDelDoc" data-v="${i}">×</button></div>`).join('')}</div>` : '<div class="faint" style="font-size:12px;margin-top:6px">資料はまだありません</div>'}</div>
    ${setRow('取得中の画面を表示する（確認用）', '最初の数回はオンにして、検索条件が正しく入るか目で確かめるのがおすすめです', kset('showWindow', 'bool'))}
    ${setRow('Gemini API キー', g.hasKey ? `登録済み${g.stored ? '（暗号化して保存）' : '（環境変数）'}` : 'Google AI Studio で発行したキー（この端末に暗号化して保存）',
      `<input type="password" id="gem-key" placeholder="AIza..." style="width:170px"><button class="btn sm" data-act="saveGemKey">保存</button>${g.stored ? '<button class="btn sm ghost danger" data-act="delGemKey">削除</button>' : ''}<button class="btn sm" data-act="pingGem" ${g.hasKey ? '' : 'disabled'}>接続テスト</button>`)}
    ${setRow('Gemini のモデル', `空欄なら ${esc(g.defaultModel || '')}`, `<input type="text" data-kit="model" value="${esc(K.model)}" placeholder="${esc(g.defaultModel || '')}" style="width:170px">`)}
    <div class="faint" style="font-size:12px;margin-top:6px">送信される情報：課題状況照会・Moodle の画面の文字、チェックリスト、締切のルール、上の PDF（Google の Gemini API へ）</div>
    ${K.lastResult?.conditions ? `<div class="faint" style="font-size:12px;margin-top:4px">前回の検索条件：${esc(K.lastResult.conditions)}</div>` : ''}
    ${K.log.length ? `<details style="margin-top:8px"><summary class="sub" style="cursor:pointer;font-size:13px">取得履歴</summary><div class="log">${K.log.map((l) => `<div>${E.jpDate(l.at)} ${E.hm(l.at)}（${esc(l.reason)}）${esc(l.summary)}${l.details.length ? '<br>' + l.details.map(esc).join('<br>') : ''}</div>`).join('')}</div></details>` : ''}
  </section>`;
}

// ---------- モーダル ----------
function modal(html, onMount) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg"><div class="modal" role="dialog">${html}</div></div>`;
  const bg = root.firstElementChild;
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) closeModal(); });
  onMount?.(bg.firstElementChild);
  bg.querySelector('input,select,textarea')?.focus();
}
function closeModal() { $('#modal-root').innerHTML = ''; }

function openTaskForm(task) {
  const now = Date.now();
  const t = task || { title: '', deadline: E.addDays(E.startOfDay(now), 3) + 18 * HOUR, estimateMin: 120, priority: 2, notes: '' };
  modal(`<h2>${task ? 'タスクを編集' : 'タスクを追加'}</h2>
    <form id="task-form">
      <label class="field"><span>タスク名</span><input type="text" name="title" required value="${esc(t.title)}" placeholder="例：レポート作成"></label>
      <div class="frow"><label class="field"><span>締め切り</span><input type="datetime-local" name="deadline" required value="${localInput(t.deadline)}"></label>
        <label class="field"><span>所要時間（見積もり）</span><div class="row"><input type="number" name="h" min="0" max="200" value="${Math.floor(t.estimateMin / 60)}" style="width:70px"><span class="sub">時間</span><input type="number" name="m" min="0" max="59" step="5" value="${t.estimateMin % 60}" style="width:70px"><span class="sub">分</span></div></label></div>
      <label class="field"><span>優先度</span><select name="priority">${[1, 2, 3].map((p) => `<option value="${p}" ${t.priority === p ? 'selected' : ''}>${['', '高', '中', '低'][p]}</option>`).join('')}</select></label>
      <label class="field"><span>メモ</span><textarea name="notes" rows="2">${esc(t.notes)}</textarea></label>
      ${!task ? `<label class="row" style="margin-bottom:8px;font-size:13px"><input type="checkbox" name="place" checked>締め切りから逆算して作業時間を自動配置する${S.settings.approval ? '（配置案を確認してから反映）' : ''}</label>` : ''}
      <div class="foot"><button type="button" class="btn" data-act="closeModal">キャンセル</button><button class="btn primary">${task ? '保存' : '追加'}</button></div>
    </form>`, (m) => {
    m.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const data = { title: f.get('title').trim(), deadline: fromLocalInput(f.get('deadline')), estimateMin: (+f.get('h') || 0) * 60 + (+f.get('m') || 0), priority: +f.get('priority'), notes: f.get('notes').trim() };
      if (!data.title) return;
      closeModal();
      if (task) { Object.assign(task, data); commit(); toast('保存しました'); }
      else {
        const nt = { id: E.uid(), ...data, done: false, createdAt: Date.now(), spentMin: 0 };
        S.tasks.push(nt); commit();
        if (f.get('place')) proposePlacement(nt); else toast('タスクを追加しました');
      }
    });
  });
}

function openEventForm(ev, presetStart) {
  const now = Date.now();
  const st = presetStart || Math.ceil(now / (30 * MIN)) * 30 * MIN;
  const e = ev || { title: '', start: st, end: st + HOUR, type: 'fixed' };
  modal(`<h2>${ev ? '予定を編集' : '予定を追加'}</h2>
    <form id="ev-form">
      <label class="field"><span>予定名</span><input type="text" name="title" required value="${esc(e.title)}" placeholder="例：ゼミ、アルバイト"></label>
      <div class="frow"><label class="field"><span>開始</span><input type="datetime-local" name="start" required value="${localInput(e.start)}"></label>
      <label class="field"><span>終了</span><input type="datetime-local" name="end" required value="${localInput(e.end)}"></label></div>
      <p class="faint" style="font-size:12px;margin:0 0 8px">作業時間と重なる場合は、再調整エンジンが作業の移動先を${S.settings.approval ? '提案します' : '自動で調整します'}。</p>
      <div class="foot">${ev ? '<button type="button" class="btn danger" data-act="delEvent" data-id="' + ev.id + '" style="margin-right:auto">削除</button>' : ''}<button type="button" class="btn" data-act="closeModal">キャンセル</button><button class="btn primary">${ev ? '保存' : '追加'}</button></div>
    </form>`, (m) => {
    m.querySelector('form').addEventListener('submit', (x) => {
      x.preventDefault();
      const f = new FormData(x.target);
      const s = fromLocalInput(f.get('start')); let en = fromLocalInput(f.get('end'));
      if (en <= s) en = s + 30 * MIN;
      if (ev) Object.assign(ev, { title: f.get('title').trim(), start: s, end: en });
      else S.events.push({ id: E.uid(), title: f.get('title').trim(), start: s, end: en, type: 'fixed', done: false });
      closeModal(); commit();
      setTimeout(() => checkReadjust(Date.now()), 50); // 重複があればすぐに再調整案
    });
  });
}

function openEventDetail(id) {
  const e = S.events.find((x) => x.id === id) || S.pending?.add.find((x) => x.id === id);
  if (!e) return;
  if (e.type === 'fixed' && S.events.includes(e)) return openEventForm(e);
  const t = S.tasks.find((x) => x.id === e.taskId);
  const isPreview = !S.events.includes(e);
  modal(`<h2>${esc(e.title)}</h2>
    <p class="sub">${E.jpRange(e.start, e.end)}（${E.blockMin(e)}分）・${e.type === 'task' ? '作業ブロック' : '休憩'}${isPreview ? '・<b>提案中（未反映）</b>' : ''}</p>
    ${t ? `<p style="font-size:13px">タスク：<b>${esc(t.title)}</b><br><span class="sub">締め切り ${E.jpDate(t.deadline)} ${E.hm(t.deadline)}・進捗 ${Math.round(E.taskProgress(t, S.events) * 100)}%</span></p>` : ''}
    <div class="foot">${!isPreview ? `<button class="btn danger" data-act="delEvent" data-id="${e.id}" style="margin-right:auto">この枠を削除</button>
      ${e.type === 'task' ? `<button class="btn" data-act="startFocusModal" data-id="${e.taskId}">◉ 集中</button><button class="btn primary" data-act="toggleBlockModal" data-id="${e.id}">${e.done ? '未完了に戻す' : '✓ 完了'}</button>` : ''}` : ''}
      <button class="btn" data-act="closeModal">閉じる</button></div>`);
}

function addRoutine() {
  modal(`<h2>ルーティンを追加</h2><form><label class="field"><span>毎日の習慣</span><input type="text" name="t" required placeholder="例：英単語を20個、30分ストレッチ"></label>
    <div class="foot"><button type="button" class="btn" data-act="closeModal">キャンセル</button><button class="btn primary">追加</button></div></form>`, (m) => {
    m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = new FormData(e.target).get('t').trim(); if (v) S.routines.push({ id: E.uid(), title: v }); closeModal(); commit(); });
  });
}

// ---------- 初回診断（オンボーディング） ----------
const ob = { step: 0, answers: [0, 0, 0, 0, 0], chronotype: 'day', tone: 'cheer', theme: 'dark', redo: false };
function openOnboarding(redo = false) {
  Object.assign(ob, { step: 0, answers: redo ? [...S.profile.answers] : [0, 0, 0, 0, 0], chronotype: S.profile.chronotype || 'day', tone: S.settings.tone, theme: S.settings.theme, redo });
  renderOnboarding();
}
function renderOnboarding() {
  const root = $('#onboarding-root');
  const total = 8; // 0:ようこそ 1-5:質問 6:生活リズム 7:トーン 8:結果
  const prog = `<div class="ob-prog">${Array.from({ length: total }, (_, i) => `<i class="${i < ob.step ? 'on' : ''}"></i>`).join('')}</div>`;
  let body = '';
  if (ob.step === 0) {
    body = `<div class="ob-step">はじめに</div><div class="ob-q">あなたに合ったスケジュールの立て方を、<br>5つの質問で診断します</div>
      <p class="sub">回答から「休憩のとり方」「通知のタイミング」「画面の見せ方」「AIによる予定変更の扱い」を自動で設定します。設定は後からいつでも変更できます。所要時間は約1分です。</p>
      <div class="ob-nav">${ob.redo ? '<button class="btn" data-act="obClose">キャンセル</button>' : '<span></span>'}<button class="btn lg primary" data-act="obNext">診断をはじめる</button></div>`;
  } else if (ob.step <= 5) {
    const q = E.QUESTIONS[ob.step - 1];
    body = `${prog}<div class="ob-step">質問 ${ob.step} / 5</div><div class="ob-q">${q.text}</div>
      <div class="ob-scale">${E.SCALE.map((l, i) => `<button class="${ob.answers[ob.step - 1] === i + 1 ? 'on' : ''}" data-act="obAnswer" data-v="${i + 1}"><b>${i + 1}</b>${l}</button>`).join('')}</div>
      <div class="ob-nav"><button class="btn" data-act="obBack">戻る</button><span class="faint" style="font-size:12px">数字キー 1〜5 でも回答できます</span></div>`;
  } else if (ob.step === 6) {
    body = `${prog}<div class="ob-step">生活リズム</div><div class="ob-q">作業しやすい時間帯は？</div>
      <div class="ob-opts">${Object.entries(E.CHRONOTYPES).map(([k, c]) => `<button class="${ob.chronotype === k ? 'on' : ''}" data-act="obChrono" data-v="${k}"><b>${c.label}</b><small>${c.desc}</small></button>`).join('')}</div>
      <p class="faint" style="font-size:12px">自動配置はこの時間帯の中で行います（深夜〜早朝はおやすみ時間として通知音を抑えます）。</p>
      <div class="ob-nav"><button class="btn" data-act="obBack">戻る</button><button class="btn primary" data-act="obNext">次へ</button></div>`;
  } else if (ob.step === 7) {
    body = `${prog}<div class="ob-step">通知と画面</div><div class="ob-q">通知の言葉づかいと画面の色</div>
      <div class="ob-opts" style="margin-bottom:12px">${[['cheer', '励まし系', '「一歩ずついきましょう！」'], ['logic', '論理的', '「優先度の高い順に着手してください」'], ['simple', 'シンプル', '「今日の予定 3件」']].map(([k, l, ex]) => `<button class="${ob.tone === k ? 'on' : ''}" data-act="obTone" data-v="${k}"><b>${l}</b><small>${ex}</small></button>`).join('')}</div>
      <div class="ob-opts">${[['dark', 'ダーク（標準）', '夜間・深夜の作業でも目に優しい'], ['light', 'ライト', '明るい場所で見やすい']].map(([k, l, ex]) => `<button class="${ob.theme === k ? 'on' : ''}" data-act="obTheme" data-v="${k}"><b>${l}</b><small>${ex}</small></button>`).join('')}</div>
      <div class="ob-nav"><button class="btn" data-act="obBack">戻る</button><button class="btn primary" data-act="obNext">診断結果を見る</button></div>`;
  } else {
    const r = E.diagnose(ob.answers, ob.chronotype);
    const M = E.MODES[r.mode];
    body = `${prog}<div class="ob-step">診断結果</div>
      <div class="result-mode"><span class="chip ${r.mode === 'A' ? 'core' : 'teal'}">${M.tag}</span><h2>${M.short}：${M.name}</h2><div class="sub" style="font-size:13px">${M.target}タイプ（${M.rho}）</div>
        <ul class="reasons" style="color:var(--text)">${M.features.map((f) => `<li>${f}</li>`).join('')}</ul></div>
      <div class="scores">${['A', 'B', 'C'].map((m) => `<div><div class="sub">${E.MODES[m].short}</div><div class="bar"><i style="width:${r.scores[m] / 5 * 100}%"></i></div></div>`).join('')}</div>
      <h3 style="font-size:14px;margin-top:18px">自動で適用される設定</h3>
      <ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <div class="ob-nav"><button class="btn" data-act="obBack">戻る</button><button class="btn lg primary" data-act="obFinish">この設定ではじめる</button></div>`;
  }
  root.innerHTML = `<div class="ob"><div class="ob-card">${body}</div></div>`;
}
function obFinish() {
  const r = E.diagnose(ob.answers, ob.chronotype);
  S.settings = { ...S.settings, ...r.settings, tone: ob.tone, theme: ob.theme };
  S.profile = { ...S.profile, onboarded: true, answers: [...ob.answers], chronotype: ob.chronotype, mode: r.mode, reasons: r.reasons, scores: r.scores, diagnosedAt: Date.now() };
  ui.calView = S.settings.defaultView;
  $('#onboarding-root').innerHTML = '';
  applyTheme();
  commit();
  toast(`${E.MODES[r.mode].short}「${E.MODES[r.mode].name}」を適用しました`, '設定画面からいつでも変更できます');
  if ('Notification' in window && !window.api && Notification.permission === 'default') Notification.requestPermission();
}

// ---------- サンプルデータ ----------
function loadSample() {
  const now = Date.now(), d0 = E.startOfDay(now);
  const at = (dd, h, m = 0) => E.addDays(d0, dd) + h * HOUR + m * MIN;
  const ws = E.hmToMin(S.settings.workStart) / 60;
  const fx = (dd, h, len, title) => ({ id: E.uid(), title, start: at(dd, h), end: at(dd, h) + len * MIN, type: 'fixed', done: false });
  S.events.push(fx(0, Math.min(23, Math.max(ws + 1, new Date(now).getHours() + 2)), 90, 'ゼミ'), fx(1, ws + 3, 120, 'アルバイト'), fx(2, ws + 1, 60, '打ち合わせ'), fx(4, ws + 2, 180, 'サークル'));
  const tasks = [
    { title: 'レポート作成（2000字）', deadline: at(3, 18), estimateMin: 240, priority: 1, notes: '参考文献3冊以上' },
    { title: '発表スライド作成', deadline: at(6, 12), estimateMin: 180, priority: 2, notes: '' },
    { title: '英語の課題', deadline: at(1, 23, 59), estimateMin: 60, priority: 2, notes: '' },
  ].map((t) => ({ id: E.uid(), ...t, done: false, createdAt: now, spentMin: 0 }));
  S.tasks.push(...tasks);
  if (!S.routines.length) S.routines.push({ id: E.uid(), title: '英単語20個' }, { id: E.uid(), title: '30分の読書' });
  const r = E.planAll(S.tasks, S.events, S.settings, now, S.profile.mode);
  S.events = S.events.concat(r.added);
  commit();
  toast('サンプルデータを追加しました', '締め切りから逆算して作業時間と休憩を配置しています');
}

// ---------- データ ----------
async function exportData() { const p = await api.exportData(JSON.stringify(S, null, 1)); if (p) toast('書き出しました', p); }
async function importData() {
  const raw = await api.importData(); if (!raw) return;
  try { const d = JSON.parse(raw); if (!d.settings || !Array.isArray(d.tasks)) throw new Error('形式が違います'); if (!confirm('現在のデータを読み込んだデータで置き換えます。よろしいですか？')) return; S = { ...initialState(), ...d, settings: { ...E.defaultSettings(), ...d.settings } }; applyTheme(); commit(); toast('読み込みました'); }
  catch (e) { toast('読み込めませんでした', String(e.message || e)); }
}

// ---------- トースト ----------
function toast(title, body = '', action) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div><b>${esc(title)}</b>${body ? `<span class="sub" style="font-size:12px">${esc(body)}</span>` : ''}</div>${action ? `<button class="btn sm">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { action.fn(); el.remove(); };
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), action ? 9000 : 4500);
}

// =====================================================================
//  イベント処理
// =====================================================================
document.addEventListener('click', async (ev) => {
  const navBtn = ev.target.closest('[data-nav]');
  if (navBtn) return nav(navBtn.dataset.nav);
  const el = ev.target.closest('[data-act]'); if (!el) return;
  const { act, id, v } = el.dataset;
  switch (act) {
    case 'nav': return nav(v);
    case 'toggleTheme': return toggleTheme();
    case 'newTask': return openTaskForm();
    case 'newEvent': return openEventForm();
    case 'editTask': return openTaskForm(S.tasks.find((t) => t.id === id));
    case 'deleteTask': return deleteTask(id);
    case 'completeTask': return completeTask(id);
    case 'placeTask': return proposePlacement(S.tasks.find((t) => t.id === id));
    case 'planWeek': return planWeek();
    case 'toggleBlock': return toggleBlock(id);
    case 'toggleBlockModal': closeModal(); return toggleBlock(id);
    case 'eventDetail': ev.stopPropagation(); return openEventDetail(id);
    case 'delEvent': S.events = S.events.filter((e) => e.id !== id); closeModal(); return commit();
    case 'closeModal': return closeModal();
    case 'acceptPending': return acceptPending();
    case 'rejectPending': return rejectPending();
    case 'showPending': { const f = S.pending?.add[0]; if (f) ui.calDate = f.start; ui.calView = ui.calView || 'week'; return nav('calendar'); }
    case 'calView': ui.calView = v; return render();
    case 'calMove': ui.calDate = E.addDays(ui.calDate, (+v) * (ui.calView === 'timeline' ? 1 : 7)); return render();
    case 'calToday': ui.calDate = Date.now(); return render();
    case 'calDay': ui.calDate = +el.dataset.day; ui.calView = 'timeline'; return render();
    case 'calClick': {
      if (ev.target !== el && !ev.target.classList.contains('off')) return;
      const hh = el.offsetHeight / 24;
      const y = ev.clientY - el.getBoundingClientRect().top;
      const startMin = Math.floor((y / hh) * 2) * 30;
      return openEventForm(null, +el.dataset.day + startMin * MIN);
    }
    case 'startFocus': return startFocus(id || undefined);
    case 'startFocusModal': closeModal(); return startFocus(id);
    case 'focusOn': ui.focusTaskId = id; return nav('focus');
    case 'nextFocus': { const open = S.tasks.filter((t) => !t.done).sort((a, b) => (a.priority || 2) - (b.priority || 2) || a.deadline - b.deadline); const cur = pickFocusTask(Date.now()); const i = open.findIndex((t) => t.id === cur?.id); ui.focusTaskId = open[(i + 1) % open.length]?.id; return render(); }
    case 'pauseFocus': timer.remain = timer.endsAt - Date.now(); timer.running = false; return tickTimer();
    case 'resumeFocus': timer.endsAt = Date.now() + timer.remain; timer.running = true; return tickTimer();
    case 'skipFocus': timer.endsAt = Date.now(); timer.running = true; if (timer.phase === 'work') { timer.total = Math.max(MIN, Date.now() - timer.startedAt); } return finishPhase();
    case 'stopFocus': return stopFocus();
    case 'addRoutine': return addRoutine();
    case 'delRoutine': S.routines = S.routines.filter((r) => r.id !== id); return commit();
    case 'toggleRoutine': { const k = E.ymd(Date.now()); const arr = S.routineLog[k] || []; S.routineLog[k] = arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]; return commit(); }
    case 'taskFilter': ui.taskFilter = v; return render();
    case 'aiParse': return aiParse();
    case 'aiAdd': return aiAdd();
    case 'setMode': {
      if (S.profile.mode === v) return;
      S.profile.mode = v; S.settings = { ...S.settings, ...E.modePreset(v) }; ui.calView = S.settings.defaultView;
      commit(); return toast(`${E.MODES[v].short}に切り替えました`, E.MODES[v].features[0]);
    }
    case 'rediagnose': return openOnboarding(true);
    case 'testNotify': { const n = { title: 'テスト通知', body: E.tone(S.settings).morning(2, ''), silent: E.inQuiet(S.settings, Date.now()) }; await api.notify(n); return toast(n.title, n.body + (n.silent ? '（おやすみ時間のため音なし）' : '')); }
    case 'saveKey': { const k = $('#api-key').value.trim(); if (!k) return; const r = await api.ai.setKey(k); if (!r.ok) return toast('保存できませんでした', r.error); ui.aiStatus = await api.ai.status(); render(); return toast('APIキーを保存しました', '接続テストで確認できます'); }
    case 'delKey': await api.ai.setKey(''); ui.aiStatus = await api.ai.status(); if (!ui.aiStatus.hasKey && S.settings.aiEngine === 'claude') { S.settings.aiEngine = 'local'; save(); } render(); return toast('APIキーを削除しました');
    case 'pingAI': { el.disabled = true; el.textContent = '確認中…'; const r = await api.ai.ping(); el.disabled = false; el.textContent = '接続テスト'; return toast(r.ok ? 'Claude API に接続できました' : '接続できませんでした', r.ok ? r.data : r.error); }
    case 'kitSync': return kitSync({ reason: '手動', force: true });
    case 'kitLogin': case 'kitLoginMoodle': {
      toast('ログイン用のウィンドウを開きました', 'ログインできたらウィンドウを閉じてください');
      await api.kit.login(act === 'kitLoginMoodle' ? 'moodle' : 'portal');
      if (S.kit.enabled) kitSync({ reason: 'ログイン後', force: true });
      return;
    }
    case 'kitFindDocs': { const found = await api.kit.findDocs(); const add = found.filter((x) => !S.kit.docs.includes(x)); S.kit.docs = [...S.kit.docs, ...add]; S.kit.lastHash = ''; commit(); return toast(add.length ? `資料を${add.length}件追加しました` : '新しい資料は見つかりませんでした', 'ダウンロード/KIT授業資料 の中を探しました'); }
    case 'kitPickDocs': { const ps = await api.kit.pickDocs(); const add = ps.filter((x) => !S.kit.docs.includes(x)); if (add.length) { S.kit.docs = [...S.kit.docs, ...add]; S.kit.lastHash = ''; commit(); } return; }
    case 'kitDelDoc': S.kit.docs = S.kit.docs.filter((_, i) => i !== +v); S.kit.lastHash = ''; return commit();
    case 'kitPickChecklist': { const pth = await api.kit.pickChecklist(); if (pth) { S.kit.checklistPath = pth; S.kit.useChecklist = true; api.kit.watchChecklist(pth); commit(); } return; }
    case 'saveGemKey': { const k = $('#gem-key').value.trim(); if (!k) return; const r = await api.gemini.setKey(k); if (!r.ok) return toast('保存できませんでした', r.error); ui.gemStatus = await api.gemini.status(); render(); return toast('Gemini APIキーを保存しました', '接続テストで確認できます'); }
    case 'delGemKey': await api.gemini.setKey(''); ui.gemStatus = await api.gemini.status(); render(); return toast('Gemini APIキーを削除しました');
    case 'pingGem': { el.disabled = true; el.textContent = '確認中…'; const r = await api.gemini.ping({ model: S.kit.model || undefined }); el.disabled = false; el.textContent = '接続テスト'; return toast(r.ok ? 'Gemini API に接続できました' : '接続できませんでした', r.ok ? r.data : r.error); }
    case 'export': return exportData();
    case 'import': return importData();
    case 'reset': if (confirm('すべてのタスク・予定・設定を削除して、初回診断からやり直します。よろしいですか？')) { S = initialState(); commit(); openOnboarding(); } return;
    case 'sample': return loadSample();
    // onboarding
    case 'obNext': ob.step++; return renderOnboarding();
    case 'obBack': ob.step = Math.max(0, ob.step - 1); return renderOnboarding();
    case 'obClose': $('#onboarding-root').innerHTML = ''; return;
    case 'obAnswer': ob.answers[ob.step - 1] = +v; ob.step++; return renderOnboarding();
    case 'obChrono': ob.chronotype = v; return renderOnboarding();
    case 'obTone': ob.tone = v; return renderOnboarding();
    case 'obTheme': ob.theme = v; document.documentElement.dataset.theme = v; return renderOnboarding();
    case 'obFinish': return obFinish();
  }
});

document.addEventListener('change', (ev) => {
  const el = ev.target;
  if (el.id === 'focus-task') { ui.focusTaskId = el.value || null; return; }
  if (el.dataset.actChange === 'chronotype') {
    const c = E.CHRONOTYPES[el.value]; S.profile.chronotype = el.value; S.settings.workStart = c.start; S.settings.workEnd = c.end; return commit();
  }
  if (el.dataset.kit) {
    const kk = el.dataset.kit;
    let kv = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.type === 'num') kv = Math.max(1, Math.min(24, Number(kv) || 6));
    S.kit[kk] = typeof kv === 'string' ? kv.trim() : kv;
    if (kk === 'enabled' && kv) {
      if (!ui.gemStatus.hasKey) toast('Gemini APIキーを登録してください', '課題の読み取りに使います');
      else kitSync({ reason: '連携開始', force: true });
    }
    if (['courses', 'moodleCourses', 'rules'].includes(kk)) S.kit.lastHash = '';
    if (kk === 'enabled' || kk === 'useChecklist') api.kit.watchChecklist(S.kit.enabled && S.kit.useChecklist ? S.kit.checklistPath : '');
    return commit();
  }
  const k = el.dataset.set; if (!k) return;
  let val = el.type === 'checkbox' ? el.checked : el.value;
  if (el.dataset.type === 'num') val = Number(val);
  if (k === 'approval') val = val === 'true' || val === true;
  if (k === 'leadDays') val = Number(val);
  if (k === 'aiEngine' && val === 'claude' && !ui.aiStatus.hasKey) { el.value = 'local'; return toast('Claude API キーが必要です', '先にキーを保存してください'); }
  S.settings[k] = val;
  if (k === 'theme') applyTheme();
  if (k === 'defaultView') ui.calView = val;
  commit();
});
document.addEventListener('input', (ev) => {
  if (ev.target.dataset.set === 'bufferRate') { const b = ev.target.closest('.set-row')?.querySelector('b.num'); if (b) b.textContent = Math.round(ev.target.value * 100) + '%'; }
});

document.addEventListener('keydown', (ev) => {
  if ($('#onboarding-root').innerHTML && ob.step >= 1 && ob.step <= 5 && /^[1-5]$/.test(ev.key)) { ob.answers[ob.step - 1] = +ev.key; ob.step++; return renderOnboarding(); }
  if (ev.key === 'Escape' && $('#modal-root').innerHTML) return closeModal();
  if (isTyping() || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === ' ' && ui.view === 'focus') { ev.preventDefault(); $('#timer-btns button')?.click(); }
});

boot();

// テスト・デバッグ用
window.__app = { get state() { return S; }, render, checkReadjust, tick };
