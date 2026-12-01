import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../renderer/js/engine.js';

const at = (s) => new Date(s).getTime();
const base = () => ({ ...E.defaultSettings(), workStart: '09:00', workEnd: '21:00', bufferRate: 0.2, workMin: 50, breakMin: 10 });

test('診断：休憩＋早期着手が高ければモードA（同点はA優先）', () => {
  const r = E.diagnose([5, 5, 3, 3, 4], 'day');
  assert.equal(r.mode, 'A');
  assert.equal(r.settings.leadDays, 7);
  assert.equal(r.settings.stagedNotices, true);
  assert.equal(r.settings.approval, true);
  assert.equal(E.diagnose([4, 4, 4, 4, 2]).mode, 'A');
});
test('診断：シングルタスク志向→B、計画粒度→C', () => {
  assert.equal(E.diagnose([2, 2, 5, 3, 2]).mode, 'B');
  const c = E.diagnose([2, 3, 3, 5, 1]);
  assert.equal(c.mode, 'C');
  assert.equal(c.settings.defaultView, 'timeline');
  assert.equal(c.settings.preStartNotice, true);
  assert.equal(c.settings.approval, false);
  assert.equal(E.diagnose([2, 2, 5, 3, 2]).settings.breakStyle, 'fatigue');
});
test('作業時間帯：深夜またぎ（18:00〜03:00）', () => {
  const s = { ...base(), workStart: '18:00', workEnd: '03:00' };
  const w = E.workWindows(s, at('2026-12-02T00:00'), at('2026-12-03T00:00'));
  assert.deepEqual(w.map((x) => [E.hm(x.start), E.hm(x.end)]), [['00:00', '03:00'], ['18:00', '00:00']]);
});
test('FUNC-01：作業ブロックと休憩枠をセットで配置し、締め切り前に収める', () => {
  const now = at('2026-12-01T09:00');
  const task = { id: 't1', title: 'レポート', deadline: at('2026-12-05T18:00'), estimateMin: 180 };
  const fixed = { id: 'f', type: 'fixed', title: '授業', start: at('2026-12-01T10:00'), end: at('2026-12-01T12:00') };
  const r = E.planTask(task, [fixed], base(), now, { mode: 'A' });
  assert.equal(r.shortfall, 0);
  const work = r.blocks.filter((b) => b.type === 'task');
  assert.equal(work.reduce((a, b) => a + E.blockMin(b), 0), 180);
  assert.ok(work.every((b) => E.blockMin(b) <= 50));
  assert.ok(r.blocks.some((b) => b.type === 'break'));
  for (const b of r.blocks) assert.ok(!(b.start < fixed.end && b.end > fixed.start), '固定予定と重ならない');
  // モードA：締め切り前日までに終える
  assert.ok(Math.max(...work.map((b) => b.end)) <= task.deadline - E.DAY);
});
test('FUNC-01：バッファ率で1日の詰め込みを制限', () => {
  const now = at('2026-12-01T09:00');
  const task = { id: 't', title: '大作業', deadline: at('2026-12-04T21:00'), estimateMin: 600 };
  const r = E.planTask(task, [], { ...base(), bufferRate: 0.5 }, now);
  const day1 = r.blocks.filter((b) => b.type === 'task' && E.ymd(b.start) === '2026-12-01').reduce((a, b) => a + E.blockMin(b), 0);
  assert.ok(day1 <= 360, `1日目 ${day1}分 は 12h×50% 以下`);
  assert.equal(r.shortfall, 0);
});
test('FUNC-07：遅延・重複・24時間前の検知と再調整案', () => {
  const now = at('2026-12-01T15:00');
  const t = { id: 't', title: 'レポート作成', deadline: at('2026-12-02T12:00'), estimateMin: 100 };
  const events = [
    { id: 'b1', type: 'task', taskId: 't', title: 'レポート作成', start: at('2026-12-01T10:00'), end: at('2026-12-01T10:50'), done: false },
    { id: 'b2', type: 'task', taskId: 't', title: 'レポート作成', start: at('2026-12-01T16:00'), end: at('2026-12-01T16:50'), done: false },
    { id: 'f', type: 'fixed', title: '急な会議', start: at('2026-12-01T16:00'), end: at('2026-12-01T17:00') },
  ];
  const state = { tasks: [t], events, settings: base(), profile: { mode: 'A' } };
  const tr = E.detectTriggers(state, now);
  assert.deepEqual(tr.map((x) => x.kind).sort(), ['deadline', 'missed', 'overlap']);
  const p = E.buildProposal(state, tr, now, 'A');
  assert.ok(p.removeIds.includes('b1') && p.removeIds.includes('b2'));
  const after = E.applyProposal(events, p);
  const work = after.filter((e) => e.type === 'task');
  assert.equal(work.reduce((a, b) => a + E.blockMin(b), 0), 100);
  assert.ok(work.every((b) => b.start >= now && b.end <= t.deadline));
  assert.ok(work.every((b) => !(b.start < events[2].end && b.end > events[2].start)));
  assert.match(p.lines[0], /レポート作成/);
  assert.equal(E.detectTriggers({ ...state, events: after }, now).length, 0, '適用後は再検知されない');
});
test('5.1 通知：1日2回の上限・サイレント時間帯・3段階通知', () => {
  const s = { ...base(), morningTime: '08:00', eveningTime: '18:00', dailyCap: 2, leadDays: 3 };
  const tasks = [1, 2, 3].map((i) => ({ id: 't' + i, title: 'T' + i, deadline: at('2026-12-02T12:00'), estimateMin: 60 }));
  const ev = [{ id: 'e', type: 'task', taskId: 't1', title: 'T1', start: at('2026-12-01T19:00'), end: at('2026-12-01T19:30') }];
  const st = { settings: s, tasks, events: ev, notifLog: {} };
  const n = E.dueNotifications(st, at('2026-12-01T08:05'));
  assert.equal(n.length, 2, '上限2件');
  const log = Object.fromEntries(n.map((x) => [x.key, at('2026-12-01T08:05')]));
  assert.equal(E.dueNotifications({ ...st, notifLog: log }, at('2026-12-01T18:30')).length, 0, '上限に達したら夕方は出さない');
  assert.equal(E.dueNotifications({ ...st, notifLog: {} }, at('2026-12-01T23:30'))[0]?.silent ?? true, true);
  const sa = { ...st, settings: { ...s, stagedNotices: true, leadDays: 7, dailyCap: 0 }, tasks: [{ id: 'x', title: 'X', deadline: at('2026-12-07T12:00') }] };
  const k = E.dueNotifications(sa, at('2026-12-01T09:00'));
  assert.equal(k.length, 1); assert.match(k[0].key, /^s:x:7$/);
  assert.equal(E.dueNotifications(sa, at('2026-12-04T13:00'))[0].key, 's:x:3');
});
test('直前リマインダー（モードC）', () => {
  const s = { ...base(), preStartNotice: true, dailyCap: 0 };
  const ev = [{ id: 'e', type: 'fixed', title: 'ゼミ', start: at('2026-12-01T13:00'), end: at('2026-12-01T14:00') }];
  const n = E.dueNotifications({ settings: s, tasks: [], events: ev, notifLog: {} }, at('2026-12-01T12:52'));
  assert.equal(n.length, 1); assert.match(n[0].body, /ゼミ/);
});
test('ストリーク', () => {
  const st = { routines: [{ id: 'r' }], routineLog: { '2026-11-29': ['r'], '2026-11-30': ['r'], '2026-12-01': ['r'] }, focusLog: [] };
  assert.equal(E.streak(st, at('2026-12-01T20:00')), 3);
  assert.equal(E.streak(st, at('2026-12-02T08:00')), 3, '今日まだでも昨日まで継続');
  assert.equal(E.streak(st, at('2026-12-03T08:00')), 0);
});
test('Claudeの割当は検証してから採用（重複・締め切り超過は拒否）', () => {
  const now = at('2026-12-01T15:00');
  const t = { id: 't', title: 'A', deadline: at('2026-12-02T12:00'), estimateMin: 60 };
  const events = [{ id: 'b', type: 'task', taskId: 't', title: 'A', start: at('2026-12-01T10:00'), end: at('2026-12-01T11:00') }, { id: 'f', type: 'fixed', title: 'X', start: at('2026-12-01T17:00'), end: at('2026-12-01T18:00') }];
  const state = { tasks: [t], events, settings: base(), profile: { mode: 'B' } };
  const tr = E.detectTriggers(state, now);
  assert.ok(E.proposalFromAssignments(state, tr, now, [{ taskId: 't', start: '2026-12-01T16:00', end: '2026-12-01T17:00' }], 'ok'));
  assert.equal(E.proposalFromAssignments(state, tr, now, [{ taskId: 't', start: '2026-12-01T17:00', end: '2026-12-01T18:00' }]), null);
  assert.equal(E.proposalFromAssignments(state, tr, now, [{ taskId: 't', start: '2026-12-02T13:00', end: '2026-12-02T14:00' }]), null);
});
test('細切れ（15分未満）のブロックを作らず、1日の作業上限を守る', () => {
  const now = at('2026-12-01T09:00');
  const t = { id: 't', title: 'X', deadline: at('2026-12-06T21:00'), estimateMin: 430 };
  const r = E.planTask(t, [], { ...base(), dailyWorkMax: 180 }, now);
  const work = r.blocks.filter((b) => b.type === 'task');
  assert.ok(work.every((b) => E.blockMin(b) >= 15), work.map(E.blockMin).join(','));
  const per = {};
  for (const b of work) per[E.ymd(b.start)] = (per[E.ymd(b.start)] || 0) + E.blockMin(b);
  assert.ok(Object.values(per).every((m) => m <= 180), JSON.stringify(per));
  assert.equal(r.shortfall, 0);
});
