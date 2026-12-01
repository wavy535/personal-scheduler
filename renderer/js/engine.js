// =====================================================================
//  engine.js — UIに依存しない計算ロジック（仕様書 SPEC-SCHED-2026-001）
//   - 性格診断とプリセット（2.1 / 2.2）
//   - 逆算スケジュール＆定期休憩（FUNC-01）／週間プラン（FUNC-02）
//   - 通知ルール（FUNC-04 / 5.1）
//   - 再調整の検知と提案（FUNC-07 / 5.2）
//   - 進捗・ストリーク（FUNC-05 / FUNC-06）・自動微調整（4. フロー）
// =====================================================================

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

// ---------- 日付ユーティリティ ----------
export const pad = (n) => String(n).padStart(2, '0');
export function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function addDays(t, n) { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); }
export function ymd(t) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function hm(t) { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
export function hmToMin(s) { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); }
export function atMin(dayStart, minutes) { const d = new Date(dayStart); d.setHours(0, minutes, 0, 0); return d.getTime(); }
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function jpDate(t, withWd = true) { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}${withWd ? `(${WD[d.getDay()]})` : ''}`; }
export function jpRange(s, e) {
  const sameDay = ymd(s) === ymd(e) || (e - startOfDay(s) <= DAY && hm(e) === '00:00');
  return sameDay ? `${jpDate(s)} ${hm(s)}〜${hm(e)}` : `${jpDate(s)} ${hm(s)}〜${jpDate(e)} ${hm(e)}`;
}
export function relDay(t, now) {
  const d = Math.round((startOfDay(t) - startOfDay(now)) / DAY);
  return d === 0 ? '今日' : d === 1 ? '明日' : d === 2 ? '明後日' : d === -1 ? '昨日' : d > 0 ? `${d}日後` : `${-d}日前`;
}
export function weekStart(t) { const s = startOfDay(t); const wd = (new Date(s).getDay() + 6) % 7; return addDays(s, -wd); } // 月曜始まり
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const ceilTo = (t, step) => Math.ceil(t / step) * step;

// ---------- 2.1 オンボーディング診断 ----------
export const QUESTIONS = [
  { id: 'DIAG-01', text: '休憩は事前に時間を決めて定期的に取りたい', axis: '休憩スタイル軸' },
  { id: 'DIAG-02', text: '課題や作業は締め切り直前よりも早めに取りかかる', axis: '着手・通知タイミング軸' },
  { id: 'DIAG-03', text: '1つずつ順番にタスクを終わらせるのが好きだ', axis: '作業フォーカス軸' },
  { id: 'DIAG-04', text: '予定を立てるときは時間を細かく決めたい', axis: '計画粒度軸' },
  { id: 'DIAG-05', text: '急な予定変更に対してストレスや困り感を感じる', axis: 'AI介入度軸' },
];
export const SCALE = ['全くあてはまらない', 'あまりあてはまらない', 'どちらともいえない', 'ややあてはまる', 'とてもあてはまる'];

export const CHRONOTYPES = {
  morning: { label: '朝型', desc: '6時〜18時が中心', start: '06:00', end: '18:00' },
  day: { label: '日中型', desc: '9時〜21時が中心', start: '09:00', end: '21:00' },
  night: { label: '夜型', desc: '13時〜24時が中心', start: '13:00', end: '24:00' },
  late: { label: '深夜型', desc: '18時〜翌3時が中心', start: '18:00', end: '03:00' },
};

export const MODES = {
  A: { name: '余裕逆算＆休憩サイクル', tag: '最優先コア', short: 'モードA',
    target: '定期的な休憩を好み、締め切りから余裕を持って進めたい', rho: 'ρ = +0.354** / +0.345**',
    features: ['締め切り7日前からの段階的早期リマインダー', '作業時間に応じた定期休憩アラーム（50分作業＋10分休憩）', '締め切り日から逆算した自動タスク分割提案'] },
  B: { name: '1タスク集中フォーカス', tag: '特性別切替', short: 'モードB',
    target: 'シングルタスク志向が強く、目の前の1作業に没頭したい', rho: 'ρ = +0.215* / +0.218*',
    features: ['「今取り組む1つのタスク」だけを大きく表示するフォーカス画面', 'ポモドーロタイマーのワンタップ起動', '連続達成日数（ストリーク）による習慣化バッジ'] },
  C: { name: 'タイムライン＆進捗管理', tag: '特性別切替', short: 'モードC',
    target: '時間を細かく決め、計画通りに消化率を可視化したい', rho: 'ρ = +0.274* / +0.282*',
    features: ['1日のタイムライン形式をデフォルト表示', 'ホーム上部に「本日のタスク消化率グラフ」を常時固定', '予定開始10分前の直前リマインダー'] },
};

export function defaultSettings() {
  return {
    theme: 'dark', tone: 'cheer',
    workStart: '09:00', workEnd: '21:00',
    breakStyle: 'cycle', workMin: 50, breakMin: 10,
    focusWork: 25, focusBreak: 5,
    bufferRate: 0.2, dailyWorkMax: 300,
    defaultView: 'week', pinProgress: false, focusHome: false,
    // 通知（5.1）
    dailyCap: 2, morningTime: '08:00', eveningTime: '18:00',
    leadDays: 3, stagedNotices: false, preStartNotice: false, preStartMin: 10,
    quietStart: '23:00', quietEnd: '07:00', notifications: true,
    // AI再調整（5.2）
    approval: true, aiEngine: 'local',
    autoTune: true,
  };
}

/** 診断（5問の1〜5スコア）→ モードと設定 */
export function diagnose(answers, chronotype = 'day') {
  const [q1, q2, q3, q4, q5] = answers.map((v) => Number(v) || 3);
  const scores = { A: (q1 + q2) / 2, B: q3, C: q4 };
  // 同点時は最優先コアA → C → B の順
  const mode = ['A', 'C', 'B'].reduce((best, m) => (scores[m] > scores[best] ? m : best), 'A');
  const ct = CHRONOTYPES[chronotype] || CHRONOTYPES.day;
  const s = {
    workStart: ct.start, workEnd: ct.end,
    breakStyle: q1 >= 4 ? 'cycle' : 'fatigue',
    workMin: q1 >= 4 ? 50 : 90, breakMin: q1 >= 4 ? 10 : 15,
    leadDays: q2 >= 4 ? 7 : q2 === 3 ? 5 : 3,
    stagedNotices: mode === 'A' || q2 >= 4,
    focusHome: mode === 'B',
    focusWork: mode === 'B' ? 25 : (q1 >= 4 ? 50 : 25), focusBreak: mode === 'B' ? 5 : (q1 >= 4 ? 10 : 5),
    defaultView: q4 >= 4 || mode === 'C' ? 'timeline' : 'week',
    pinProgress: mode === 'C' || q4 >= 4,
    preStartNotice: mode === 'C',
    approval: q5 >= 3,
    bufferRate: Math.min(0.4, 0.15 + (q5 >= 4 ? 0.1 : 0) + (mode === 'A' ? 0.05 : 0)),
  };
  const reasons = [
    `${QUESTIONS[0].axis}：${q1 >= 4 ? '「定期休憩サイクル」（50分作業＋10分休憩）を有効化' : '「疲労ベースの控えめな休憩提案」（90分ごと）に設定'}`,
    `${QUESTIONS[1].axis}：締め切り通知を ${s.leadDays}日前 から開始${s.stagedNotices ? '（7日前・3日前・前日の3段階）' : ''}`,
    `${QUESTIONS[2].axis}：${q3 >= 4 ? '1タスク集中モードとポモドーロタイマーを推奨' : '通常のタスク一覧表示'}`,
    `${QUESTIONS[3].axis}：初期ビューを${s.defaultView === 'timeline' ? '「タイムライン形式」' : '「週間カレンダー形式」'}に${s.pinProgress ? '、進捗グラフをホーム上部に固定' : ''}`,
    `${QUESTIONS[4].axis}：${s.approval ? 'AIは予定を勝手に書き換えず「承認制（提案ポップアップ）」' : 'AIが自動で再調整（元に戻すことも可能）'}`,
  ];
  return { mode, scores, settings: s, reasons };
}

/** モードを手動で切り替えたときに適用するプリセット差分 */
export function modePreset(mode) {
  if (mode === 'A') return { stagedNotices: true, leadDays: 7, breakStyle: 'cycle', workMin: 50, breakMin: 10, focusHome: false, pinProgress: false, preStartNotice: false, defaultView: 'week', focusWork: 50, focusBreak: 10 };
  if (mode === 'B') return { focusHome: true, focusWork: 25, focusBreak: 5, pinProgress: false, preStartNotice: false, stagedNotices: false, leadDays: 3 };
  return { defaultView: 'timeline', pinProgress: true, preStartNotice: true, preStartMin: 10, focusHome: false, stagedNotices: false, leadDays: 3 };
}

// ---------- 作業可能時間帯 ----------
/** [from, to) と重なる作業時間ウィンドウ（深夜またぎ対応） */
export function workWindows(settings, from, to) {
  const s = hmToMin(settings.workStart), e0 = hmToMin(settings.workEnd);
  const e = e0 <= s ? e0 + 24 * 60 : e0;
  const out = [];
  for (let d = addDays(startOfDay(from), -1); d < to; d = addDays(d, 1)) {
    const ws = atMin(d, s), we = atMin(d, e);
    const a = Math.max(ws, from), b = Math.min(we, to);
    if (b > a) out.push({ start: a, end: b, day: d });
  }
  return out;
}
export function dailyWindowMin(settings) {
  const s = hmToMin(settings.workStart), e0 = hmToMin(settings.workEnd);
  return (e0 <= s ? e0 + 1440 : e0) - s;
}
function subtract(intervals, busy) {
  let res = intervals.map((i) => ({ ...i }));
  for (const b of busy) {
    const next = [];
    for (const i of res) {
      if (b.end <= i.start || b.start >= i.end) { next.push(i); continue; }
      if (b.start > i.start) next.push({ ...i, end: b.start });
      if (b.end < i.end) next.push({ ...i, start: b.end });
    }
    res = next;
  }
  return res.filter((i) => i.end - i.start >= 5 * MIN).sort((a, b) => a.start - b.start);
}
/** 空き時間スロット */
export function freeSlots(events, settings, from, to, ignoreIds = new Set()) {
  const busy = events.filter((e) => !ignoreIds.has(e.id) && e.end > from && e.start < to);
  return subtract(workWindows(settings, from, to), busy);
}

// ---------- タスクの進捗 ----------
export const blockMin = (e) => Math.round((e.end - e.start) / MIN);
export function doneMinutes(task, events) {
  return (task.spentMin || 0) + events.filter((e) => e.taskId === task.id && e.type === 'task' && e.done).reduce((a, e) => a + blockMin(e), 0);
}
export function plannedFutureMinutes(task, events, now) {
  return events.filter((e) => e.taskId === task.id && e.type === 'task' && !e.done && e.end > now)
    .reduce((a, e) => a + Math.round((e.end - Math.max(e.start, now)) / MIN), 0);
}
export function remainingMinutes(task, events) {
  return Math.max(0, (task.estimateMin || 0) - doneMinutes(task, events));
}
export function taskProgress(task, events) {
  if (task.done) return 1;
  if (!task.estimateMin) return 0;
  return Math.min(1, doneMinutes(task, events) / task.estimateMin);
}

// ---------- FUNC-01 逆算スケジュール＆定期休憩 ----------
/**
 * タスクの作業ブロックと休憩枠を、空き時間に配置する。
 * opts.mode === 'A' のときは締め切り前日までに終える「余裕逆算」を優先。
 * opts.urgent のときはバッファ率（1日の詰め込み上限）を無視して最短配置。
 */
export function planTask(task, events, settings, now, opts = {}) {
  const need0 = opts.needMin ?? Math.max(0, remainingMinutes(task, events) - plannedFutureMinutes(task, events, now));
  if (need0 <= 0 || !task.deadline) return { blocks: [], shortfall: 0, needMin: need0 };
  const from = ceilTo(Math.max(now, opts.from || 0), 5 * MIN);
  const attempt = (until, respectCap) => {
    let need = need0;
    const blocks = [];
    const all = [...events];
    const capPerDay = Math.min(settings.dailyWorkMax || Infinity, Math.round(dailyWindowMin(settings) * (1 - (settings.bufferRate || 0))));
    const usedByDay = {};
    for (const e of events) if (e.type === 'task') { const w = winDayOf(e.start, settings); usedByDay[w] = (usedByDay[w] || 0) + blockMin(e); }
    const minChunk = Math.min(25, need);
    const work = settings.workMin || 50, brk = settings.breakMin || 10;
    for (const slot of freeSlots(all, settings, from, until)) {
      let cur = slot.start;
      while (need > 0) {
        const capLeft = respectCap ? capPerDay - (usedByDay[slot.day] || 0) : Infinity;
        let len = Math.min(work, need, (slot.end - cur) / MIN, capLeft);
        // 15分未満の端数が残るなら、この枠にまとめて細切れを防ぐ
        if (need - len > 0 && need - len < 15 && need <= Math.min((slot.end - cur) / MIN, capLeft)) len = need;
        if (len < Math.min(minChunk, need) || len <= 0) break;
        const b = { id: uid(), title: task.title, taskId: task.id, type: 'task', start: cur, end: cur + Math.round(len) * MIN, done: false, auto: true };
        blocks.push(b); all.push(b);
        need -= Math.round(len); cur = b.end;
        usedByDay[slot.day] = (usedByDay[slot.day] || 0) + Math.round(len);
        // 休憩枠をセットで組み込む（続きの作業がこのスロットに入る場合のみ）
        if (need > 0 && cur + brk * MIN + Math.min(minChunk, need) * MIN <= slot.end) {
          const r = { id: uid(), title: settings.breakStyle === 'cycle' ? '休憩' : '休憩（目安）', taskId: task.id, type: 'break', start: cur, end: cur + brk * MIN, done: false, auto: true };
          blocks.push(r); all.push(r); cur = r.end;
        } else break;
      }
      if (need <= 0) break;
    }
    return { blocks, shortfall: Math.max(0, need), needMin: need0 };
  };
  const tries = [];
  if (opts.mode === 'A' && !opts.urgent && task.deadline - DAY > from + need0 * MIN) tries.push([task.deadline - DAY, true]);
  tries.push([task.deadline, !opts.urgent]);
  if (!opts.urgent) tries.push([task.deadline, false]);
  let r;
  for (const [until, cap] of tries) { r = attempt(until, cap); if (r.shortfall === 0) return r; }
  return r;
}
function winDayOf(t, settings) {
  // 深夜またぎの作業時間帯でも「どの日の作業枠か」を返す
  const ws = workWindows(settings, t, t + 1);
  return ws.length ? ws[0].day : startOfDay(t);
}

/** FUNC-02 週間プラン：未配置の未完了タスクを締め切り・優先度順にまとめて配置 */
export function planAll(tasks, events, settings, now, mode) {
  const pending = tasks.filter((t) => !t.done && t.deadline > now)
    .sort((a, b) => a.deadline - b.deadline || (a.priority || 2) - (b.priority || 2));
  let all = [...events];
  const added = [], shortfalls = [];
  for (const t of pending) {
    const r = planTask(t, all, settings, now, { mode });
    added.push(...r.blocks); all = all.concat(r.blocks);
    if (r.shortfall > 0) shortfalls.push({ task: t, min: r.shortfall });
  }
  return { added, shortfalls };
}

export function summarizeBlocks(title, blocks) {
  const work = blocks.filter((b) => b.type === 'task');
  if (!work.length) return [];
  const total = work.reduce((a, b) => a + blockMin(b), 0);
  const head = `『${title}』を ${work.length}回（計${fmtMin(total)}）に分割して配置`;
  return [head, ...work.slice(0, 4).map((b) => `　${jpRange(b.start, b.end)}`), ...(work.length > 4 ? [`　ほか${work.length - 4}件`] : [])];
}
export function fmtMin(m) { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}時間${r}分` : `${h}時間`) : `${r}分`; }

// ---------- FUNC-07 / 5.2 再調整の検知と提案 ----------
export function detectTriggers(state, now) {
  const { tasks, events } = state;
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  const out = [];
  // (1) 予定遅延：過ぎてしまった未完了の作業ブロック
  const missed = events.filter((e) => e.type === 'task' && !e.done && e.end <= now && byId[e.taskId] && !byId[e.taskId].done && e.end > now - 3 * DAY);
  if (missed.length) out.push({ kind: 'missed', key: 'missed:' + missed.map((e) => e.id).sort().join(','), eventIds: missed.map((e) => e.id), taskIds: [...new Set(missed.map((e) => e.taskId))] });
  // (2) 締め切り24時間前を切った未完了タスクで、作業時間が足りないもの
  for (const t of tasks) {
    if (t.done || !t.deadline || t.deadline <= now || t.deadline - now > DAY) continue;
    const short = remainingMinutes(t, events) - plannedFutureMinutes(t, events, now);
    if (short > 0) out.push({ kind: 'deadline', key: `deadline:${t.id}:${Math.ceil(short / 15)}`, taskIds: [t.id], shortMin: short });
  }
  // (3) 新規予定（固定予定）が既存の作業・休憩枠と重複
  const fixed = events.filter((e) => e.type === 'fixed' && e.end > now);
  const clashes = events.filter((e) => (e.type === 'task' || e.type === 'break') && !e.done && e.end > now && fixed.some((f) => f.start < e.end && f.end > e.start));
  if (clashes.length) out.push({ kind: 'overlap', key: 'overlap:' + clashes.map((e) => e.id).sort().join(','), eventIds: clashes.map((e) => e.id), taskIds: [...new Set(clashes.map((e) => e.taskId).filter(Boolean))] });
  return out;
}

/** 検知結果から再調整案を作る（ローカル・オフラインのアルゴリズム） */
export function buildProposal(state, triggers, now, mode) {
  if (!triggers.length) return null;
  const { tasks, settings } = state;
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  const remove = new Set();
  const reasons = [];
  for (const tr of triggers) {
    if (tr.kind === 'missed') { tr.eventIds.forEach((id) => remove.add(id)); reasons.push(`予定していた作業が${tr.eventIds.length}件、未完了のまま過ぎました`); }
    if (tr.kind === 'overlap') { tr.eventIds.forEach((id) => remove.add(id)); reasons.push('新しい予定が作業時間と重なっています'); }
    if (tr.kind === 'deadline') reasons.push(`『${byId[tr.taskIds[0]].title}』の締め切りまで24時間を切りましたが、作業時間が${fmtMin(tr.shortMin)}足りません`);
  }
  // 影響を受けたタスクの「休憩枠」も一緒に外す
  const affected = new Set(triggers.flatMap((t) => t.taskIds));
  for (const e of state.events) if (e.type === 'break' && remove.has(e.id) === false && affected.has(e.taskId)) {
    const sib = state.events.filter((x) => x.taskId === e.taskId && x.type === 'task');
    if (sib.length && sib.every((x) => remove.has(x.id) || x.done || x.end <= now)) remove.add(e.id);
  }
  let base = state.events.filter((e) => !remove.has(e.id));
  const add = [];
  const urgentIds = new Set(triggers.filter((t) => t.kind === 'deadline').flatMap((t) => t.taskIds));
  const order = [...affected].map((id) => byId[id]).filter((t) => t && !t.done && t.deadline > now).sort((a, b) => a.deadline - b.deadline);
  const unresolved = [];
  for (const t of order) {
    const r = planTask(t, base, settings, now, { mode, urgent: urgentIds.has(t.id) || t.deadline - now < 2 * DAY });
    add.push(...r.blocks); base = base.concat(r.blocks);
    if (r.shortfall > 0) unresolved.push(`『${t.title}』は締め切りまでに${fmtMin(r.shortfall)}の時間が確保できません（締め切りの見直し・作業量の調整をおすすめします）`);
  }
  const removedEvents = state.events.filter((e) => remove.has(e.id));
  const lines = [];
  for (const t of order) {
    const was = removedEvents.filter((e) => e.taskId === t.id && e.type === 'task');
    const now_ = add.filter((e) => e.taskId === t.id && e.type === 'task');
    if (!now_.length) continue;
    const range = now_.length === 1 ? jpRange(now_[0].start, now_[0].end) : `${jpRange(now_[0].start, now_[0].end)} ほか${now_.length - 1}枠`;
    lines.push(`『${t.title}』を${was.length ? '' : '追加で'} ${range} ${was.length ? 'へ移動' : 'に配置'}`);
  }
  if (!lines.length && !removedEvents.length && !unresolved.length) return null;
  return {
    id: uid(), createdAt: now, key: triggers.map((t) => t.key).sort().join('|'),
    reasons: [...new Set(reasons)], lines, unresolved,
    removeIds: removedEvents.map((e) => e.id), add,
  };
}

export function applyProposal(events, p) {
  const rm = new Set(p.removeIds);
  return events.filter((e) => !rm.has(e.id)).concat(p.add.map((e) => ({ ...e })));
}

/** Claude 等から返った割当を検証して提案に変換する（不正なら null） */
export function proposalFromAssignments(state, triggers, now, assignments, message) {
  const base = buildProposal(state, triggers, now, state.profile.mode);
  if (!base) return null;
  const byId = Object.fromEntries(state.tasks.map((t) => [t.id, t]));
  const remaining = state.events.filter((e) => !base.removeIds.includes(e.id));
  const add = [];
  for (const a of assignments || []) {
    const t = byId[a.taskId];
    const s = new Date(a.start).getTime(), e = new Date(a.end).getTime();
    if (!t || !(s >= now - MIN) || !(e > s) || e > t.deadline || (e - s) > 4 * HOUR) return null;
    const blk = { id: uid(), title: t.title, taskId: t.id, type: 'task', start: s, end: e, done: false, auto: true };
    const clash = remaining.concat(add).some((x) => x.start < e && x.end > s);
    if (clash) return null;
    const inWin = workWindows(state.settings, s, e).some((w) => w.start <= s && w.end >= e);
    if (!inWin) return null;
    add.push(blk);
  }
  if (!add.length) return null;
  const lines = [];
  for (const id of [...new Set(add.map((x) => x.taskId))]) {
    const bs = add.filter((x) => x.taskId === id).sort((a, b) => a.start - b.start);
    lines.push(`『${byId[id].title}』を ${jpRange(bs[0].start, bs[0].end)}${bs.length > 1 ? ` ほか${bs.length - 1}枠` : ''} へ`);
  }
  return { ...base, add, lines, aiMessage: message || '', engine: 'claude' };
}

// ---------- FUNC-04 / 5.1 通知 ----------
export function inQuiet(settings, t) {
  const m = new Date(t).getHours() * 60 + new Date(t).getMinutes();
  const s = hmToMin(settings.quietStart), e = hmToMin(settings.quietEnd);
  return s <= e ? m >= s && m < e : m >= s || m < e;
}

const TONES = {
  cheer: {
    morning: (n, d) => n ? `おはようございます！今日は${n}件の予定があります。${d ? d + ' ' : ''}一歩ずついきましょう！` : 'おはようございます！今日は予定に余裕があります。いいペースですね！',
    evening: (n) => `おつかれさまです。まだ${n}件の作業が残っています。少しだけ進めてみませんか？`,
    stage: (t, label) => `『${t}』の締め切りまで${label}です。今から始めれば余裕をもって終わります！`,
    pre: (t, m) => `${m}分後に『${t}』が始まります。準備しておきましょう！`,
    breakStart: () => 'よくがんばりました！少し休憩しましょう☕',
    workStart: (t) => `休憩おわり！『${t}』を再開しましょう`,
    greet: (rate) => rate >= 0.8 ? '絶好調です！この調子でいきましょう' : rate >= 0.4 ? 'いい流れです。無理せずいきましょう' : 'まずは1つ、小さく始めてみましょう',
  },
  logic: {
    morning: (n, d) => `本日の予定：${n}件。${d ? d + ' ' : ''}優先度の高い順に着手してください。`,
    evening: (n) => `未完了の作業が${n}件あります。残り時間で消化可能か確認してください。`,
    stage: (t, label) => `『${t}』締め切りまで${label}。残作業量と配置済み時間を確認してください。`,
    pre: (t, m) => `${m}分後：『${t}』開始。`,
    breakStart: () => '作業セッション終了。休憩により次セッションの集中度が維持されます。',
    workStart: (t) => `休憩終了。『${t}』を再開してください。`,
    greet: (rate) => `本日の消化率は ${Math.round(rate * 100)}% です。`,
  },
  simple: {
    morning: (n, d) => `今日の予定 ${n}件${d ? '／' + d : ''}`,
    evening: (n) => `残り ${n}件`,
    stage: (t, label) => `『${t}』締め切りまで${label}`,
    pre: (t, m) => `${m}分後：${t}`,
    breakStart: () => '休憩',
    workStart: (t) => `再開：${t}`,
    greet: () => '',
  },
};
export const tone = (settings) => TONES[settings.tone] || TONES.cheer;

/**
 * 今送るべき通知を返す。notifLog = { [key]: timestamp } で送信済みを管理。
 * counted=true の通知は1日の上限（dailyCap）にカウントされる。
 * 段階通知・直前リマインダーは利用者が明示的に有効化した設定のため上限の対象外。
 */
export function dueNotifications(state, now) {
  const { settings: s, tasks, events, notifLog = {} } = state;
  if (s.notifications === false) return [];
  const T = tone(s);
  const today = ymd(now), day0 = startOfDay(now);
  const out = [];
  const sentToday = Object.entries(notifLog).filter(([k, v]) => v >= day0 && k.startsWith('c:')).length;
  let capLeft = Math.max(0, (s.dailyCap ?? 2) - sentToday);
  const pushCounted = (n) => { if (capLeft > 0 && !notifLog[n.key]) { out.push(n); capLeft--; } };
  const todayBlocks = events.filter((e) => e.type !== 'break' && e.start >= day0 && e.start < addDays(day0, 1));
  const undone = todayBlocks.filter((e) => !e.done && e.type === 'task');
  // 朝のサマリー
  const mt = atMin(day0, hmToMin(s.morningTime));
  if (now >= mt && now < mt + 6 * HOUR) {
    const soon = tasks.filter((t) => !t.done && t.deadline > now && t.deadline - now <= s.leadDays * DAY).sort((a, b) => a.deadline - b.deadline);
    const d = soon.length ? `締め切り間近：『${soon[0].title}』（${relDay(soon[0].deadline, now)}）` : '';
    pushCounted({ key: `c:morning:${today}`, kind: 'morning', title: '今日の予定', body: T.morning(todayBlocks.length, d) });
  }
  // 夕方のリマインド
  const et = atMin(day0, hmToMin(s.eveningTime));
  if (now >= et && now < et + 4 * HOUR && undone.length) pushCounted({ key: `c:evening:${today}`, kind: 'evening', title: 'リマインド', body: T.evening(undone.length) });
  // 標準（控えめ）の締め切り通知：leadDays以内に入ったタスクを1日1回まとめて（上限内）
  if (!s.stagedNotices) {
    for (const t of tasks) {
      if (t.done || !t.deadline || t.deadline <= now) continue;
      if (t.deadline - now <= s.leadDays * DAY && now >= mt) pushCounted({ key: `c:dl:${t.id}:${today}`, kind: 'deadline', title: '締め切りリマインダー', body: T.stage(t.title, relLabel(t.deadline - now)) });
    }
  } else {
    // 早期通知オプション（モードA）：7日前・3日前・前日の3段階
    const stages = [[7, '計画着手'], [3, '進捗確認'], [1, '最終確認']];
    for (const t of tasks) {
      if (t.done || !t.deadline || t.deadline <= now) continue;
      const left = t.deadline - now;
      const st = stages.filter(([d]) => left <= d * DAY && d <= Math.max(s.leadDays, 1)).pop();
      if (!st) continue;
      const key = `s:${t.id}:${st[0]}`;
      if (!notifLog[key]) out.push({ key, kind: 'stage', title: `締め切りまであと${st[0]}日`, body: `${T.stage(t.title, `${st[0]}日`)}（${st[1]}）` });
    }
  }
  // 直前リマインダー（モードC）
  if (s.preStartNotice) {
    for (const e of events) {
      if (e.type === 'break' || e.done) continue;
      const lead = (s.preStartMin || 10) * MIN;
      if (now >= e.start - lead && now < e.start) {
        const key = `p:${e.id}:${e.start}`;
        if (!notifLog[key]) out.push({ key, kind: 'pre', title: 'まもなく開始', body: T.pre(e.title, Math.max(1, Math.round((e.start - now) / MIN))) });
      }
    }
  }
  // 定期休憩アラーム（休憩サイクル設定時。配置済みの休憩枠の開始時に通知）
  if (s.breakStyle === 'cycle') {
    for (const e of events) {
      if (e.type !== 'break' || now < e.start || now >= e.start + 3 * MIN) continue;
      const key = `b:${e.id}`;
      if (!notifLog[key]) out.push({ key, kind: 'break', title: `休憩 ${blockMin(e)}分`, body: T.breakStart() });
    }
  }
  const silent = inQuiet(s, now);
  return out.map((n) => ({ ...n, silent }));
}
function relLabel(ms) { return ms < DAY ? `${Math.max(1, Math.round(ms / HOUR))}時間` : `${Math.ceil(ms / DAY)}日`; }

// ---------- FUNC-05 進捗 ----------
export function dayStats(state, day) {
  const s = startOfDay(day), e = addDays(s, 1);
  const blocks = state.events.filter((x) => x.type === 'task' && x.start >= s && x.start < e);
  const dueTasks = state.tasks.filter((t) => t.deadline >= s && t.deadline < e);
  const doneB = blocks.filter((b) => b.done || state.tasks.find((t) => t.id === b.taskId)?.done).length;
  const doneT = dueTasks.filter((t) => t.done).length;
  const total = blocks.length + dueTasks.length;
  return { total, done: doneB + doneT, rate: total ? (doneB + doneT) / total : null, blocks: blocks.length, doneBlocks: doneB };
}
export function weekStats(state, now) {
  const ws = weekStart(now);
  return Array.from({ length: 7 }, (_, i) => ({ day: addDays(ws, i), ...dayStats(state, addDays(ws, i)) }));
}

// ---------- FUNC-06 ストリーク ----------
export function dayAchieved(state, dayKey) {
  const r = state.routines || [];
  const doneR = (state.routineLog || {})[dayKey] || [];
  const focus = (state.focusLog || []).some((f) => f.date === dayKey && f.minutes > 0);
  if (r.length) return r.every((x) => doneR.includes(x.id)) || (focus && doneR.length > 0);
  return focus;
}
export function streak(state, now) {
  let n = 0, d = startOfDay(now);
  if (!dayAchieved(state, ymd(d))) d = addDays(d, -1); // 今日まだなら昨日から数える
  while (dayAchieved(state, ymd(d)) && n < 3650) { n++; d = addDays(d, -1); }
  return n;
}
export const BADGES = [
  { days: 3, name: '三日坊主卒業', icon: '🌱' },
  { days: 7, name: '1週間継続', icon: '🔥' },
  { days: 14, name: '2週間継続', icon: '⭐' },
  { days: 30, name: '1か月継続', icon: '🏆' },
  { days: 100, name: '100日継続', icon: '👑' },
];
export function bestStreak(state, now) {
  const days = new Set([...Object.keys(state.routineLog || {}), ...(state.focusLog || []).map((f) => f.date)]);
  if (!days.size) return 0;
  const first = Math.min(...[...days].map((k) => new Date(k + 'T00:00').getTime()));
  let best = 0, cur = 0;
  for (let d = first; d <= startOfDay(now); d = addDays(d, 1)) { cur = dayAchieved(state, ymd(d)) ? cur + 1 : 0; best = Math.max(best, cur); }
  return best;
}

// ---------- 4. 利用実績に応じた自動微調整 ----------
export function autoTune(state, now) {
  const s = { ...state.settings };
  const from = addDays(startOfDay(now), -7), to = startOfDay(now);
  const past = state.events.filter((e) => e.type === 'task' && e.start >= from && e.end <= to);
  const changes = [];
  if (past.length >= 5) {
    const rate = past.filter((e) => e.done).length / past.length;
    if (rate < 0.5 && s.bufferRate < 0.4) { s.bufferRate = Math.round(Math.min(0.4, s.bufferRate + 0.05) * 100) / 100; changes.push(`直近7日の達成率が${Math.round(rate * 100)}%のため、1日の予定の余白を${Math.round(s.bufferRate * 100)}%に広げました`); }
    if (rate > 0.85 && s.bufferRate > 0.1) { s.bufferRate = Math.round(Math.max(0.1, s.bufferRate - 0.05) * 100) / 100; changes.push(`直近7日の達成率が${Math.round(rate * 100)}%と高いため、余白を${Math.round(s.bufferRate * 100)}%にしました`); }
  }
  const sessions = (state.focusLog || []).filter((f) => new Date(f.date + 'T00:00').getTime() >= from);
  const aborted = sessions.reduce((a, f) => a + (f.aborted || 0), 0), completed = sessions.reduce((a, f) => a + (f.sessions || 0), 0);
  if (aborted + completed >= 5) {
    if (aborted / (aborted + completed) > 0.4 && s.focusWork > 15) { s.focusWork -= 5; changes.push(`集中タイマーの中断が多いため、作業時間を${s.focusWork}分に短縮しました`); }
    else if (aborted === 0 && completed >= 10 && s.focusWork < 60) { s.focusWork += 5; changes.push(`集中セッションが安定しているため、作業時間を${s.focusWork}分に延長しました`); }
  }
  return { settings: s, changes };
}

// ---------- KITポータル連携：抽出結果をタスクに反映 ----------
export function kitKey(subject, title) {
  const n = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s　「」『』()（）\[\]【】、。・,.:：|｜_-]/g, '');
  return `${n(subject)}|${n(title)}`;
}
function parseLocal(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return 0;
  const t = new Date(s.slice(0, 16)).getTime();
  return Number.isFinite(t) ? t : 0;
}
/**
 * items: Gemini が返した [{subject,title,deadline,lateDeadline,status,estimateMin,notes}]
 * 戻り値の tasks / events を state に入れ、toPlan のタスクを配置する。
 * 手動で入力したタスクや、ユーザーが編集した見積もり時間には手を付けない。
 */
export function mergeKitItems(state, items, now) {
  const tasks = state.tasks.map((t) => ({ ...t }));
  let events = [...state.events];
  const added = [], updated = [], completed = [], toPlan = [];
  let unknown = 0;
  const seen = new Set();
  for (const it of items || []) {
    if (!it || !it.title) continue;
    const key = kitKey(it.subject, it.title);
    if (seen.has(key)) continue;
    seen.add(key);
    const dl = parseLocal(it.deadline), late = parseLocal(it.lateDeadline);
    const submitted = it.status === '提出済み';
    // 本当の締切を過ぎても、遅れ提出期間中なら遅れ提出期限を締切として扱う
    const inLate = !submitted && dl && dl <= now && late > now;
    const effDl = inLate ? late : dl;
    const note = [it.notes, late && late !== dl ? `遅れ提出は ${jpDate(late)} ${hm(late)} まで（減点あり）` : ''].filter(Boolean).join(' ／ ');
    const ex = tasks.find((t) => t.extKey === key);
    if (ex) {
      if (submitted && !ex.done) {
        ex.done = true; ex.doneAt = now; ex.doneBy = 'kit';
        events = events.filter((e) => !(e.taskId === ex.id && !e.done && e.start > now));
        completed.push(ex);
      } else if (!submitted && !ex.done && effDl && Math.abs(ex.deadline - effDl) > MIN) {
        const was = ex.deadline;
        ex.deadline = effDl;
        events = events.filter((e) => !(e.taskId === ex.id && !e.done && e.end > effDl));
        updated.push({ task: ex, what: `締切 ${jpDate(was)} ${hm(was)} → ${jpDate(effDl)} ${hm(effDl)}${inLate ? '（遅れ提出）' : ''}` });
        if (effDl > now) toPlan.push(ex.id);
      }
      if (!ex.done) ex.kitNote = note;
      continue;
    }
    if (submitted) continue;
    if (!effDl) { unknown++; continue; }
    if (effDl <= now) continue;
    const t = {
      id: uid(), source: 'kit', extKey: key, subject: it.subject || '',
      title: it.subject ? `${it.subject}｜${it.title}` : it.title,
      deadline: effDl, estimateMin: Math.max(15, Math.round((it.estimateMin || 60) / 15) * 15),
      priority: effDl - now < 2 * DAY ? 1 : 2, notes: '', kitNote: note,
      done: false, createdAt: now, spentMin: 0,
    };
    tasks.push(t); added.push(t); toPlan.push(t.id);
  }
  return { tasks, events, added, updated, completed, unknown, toPlan };
}
