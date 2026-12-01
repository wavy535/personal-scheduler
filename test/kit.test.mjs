import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../renderer/js/engine.js';

const at = (s) => new Date(s).getTime();
const now = at('2026-12-01T20:00');
const base = () => ({ tasks: [], events: [], settings: E.defaultSettings(), profile: { mode: 'A' } });

test('新しい未提出課題を追加し、提出済み・締切不明・期限切れは追加しない', () => {
  const r = E.mergeKitItems(base(), [
    { subject: '科目A', title: '課題4', deadline: '2026-12-03T23:59', lateDeadline: '2026-12-10T00:00', status: '未提出', estimateMin: 170, notes: '' },
    { subject: '科目B', title: '小テスト5', deadline: '2026-12-02T12:00', lateDeadline: '', status: '未提出', estimateMin: 30, notes: '' },
    { subject: '科目C', title: 'レポート1', deadline: '2026-12-05T23:59', lateDeadline: '', status: '提出済み', estimateMin: 120, notes: '' },
    { subject: '科目D', title: '感想', deadline: '', lateDeadline: '', status: '未提出', estimateMin: 30, notes: '' },
    { subject: 'X', title: '終わったもの', deadline: '2026-11-20T23:59', lateDeadline: '', status: '未提出', estimateMin: 30, notes: '' },
  ], now);
  assert.equal(r.added.length, 2);
  assert.equal(r.unknown, 1);
  const shinbun = r.added.find((t) => /課題4/.test(t.title));
  assert.equal(shinbun.title, '科目A｜課題4');
  assert.equal(shinbun.estimateMin, 165);
  assert.match(shinbun.kitNote, /遅れ提出/);
  assert.equal(r.added.find((t) => /小テスト5/.test(t.title)).priority, 1, '48時間以内は優先度・高');
});

test('同じ課題は二重登録せず、提出済みになったら完了にして先の作業枠を外す', () => {
  const st = base();
  const r1 = E.mergeKitItems(st, [{ subject: '科目B', title: '課題2', deadline: '2026-12-05T23:59', lateDeadline: '', status: '未提出', estimateMin: 60, notes: '' }], now);
  const t = r1.added[0];
  const blk = { id: 'b', type: 'task', taskId: t.id, title: t.title, start: at('2026-12-02T10:00'), end: at('2026-12-02T11:00') };
  const st2 = { ...st, tasks: r1.tasks, events: [blk] };
  const r2 = E.mergeKitItems(st2, [{ subject: '科目 B', title: '「課題2」', deadline: '2026-12-05T23:59', lateDeadline: '', status: '未提出', estimateMin: 60, notes: '' }], now);
  assert.equal(r2.added.length, 0, '表記ゆれでも同じ課題');
  const r3 = E.mergeKitItems(st2, [{ subject: '科目B', title: '課題2', deadline: '2026-12-05T23:59', lateDeadline: '', status: '提出済み', estimateMin: 60, notes: '' }], now);
  assert.equal(r3.completed.length, 1);
  assert.equal(r3.tasks[0].done, true);
  assert.equal(r3.events.length, 0);
});

test('締切が変わったら更新し、新しい締切より後の作業枠を外して再配置対象にする', () => {
  const st = base();
  const r1 = E.mergeKitItems(st, [{ subject: 'A', title: 'B', deadline: '2026-12-08T23:59', lateDeadline: '', status: '未提出', estimateMin: 60, notes: '' }], now);
  const t = r1.added[0];
  const late = { id: 'late', type: 'task', taskId: t.id, title: t.title, start: at('2026-12-07T10:00'), end: at('2026-12-07T11:00') };
  const r2 = E.mergeKitItems({ ...st, tasks: r1.tasks, events: [late] }, [{ subject: 'A', title: 'B', deadline: '2026-12-04T23:59', lateDeadline: '', status: '未提出', estimateMin: 60, notes: '' }], now);
  assert.equal(r2.updated.length, 1);
  assert.equal(r2.events.length, 0);
  assert.deepEqual(r2.toPlan, [t.id]);
});

test('本当の締切を過ぎても遅れ提出期間中なら遅れ提出期限で登録', () => {
  const r = E.mergeKitItems(base(), [{ subject: '科目A', title: 'ワークシート4', deadline: '2026-11-26T23:59', lateDeadline: '2026-12-03T00:00', status: '未提出', estimateMin: 60, notes: '' }], now);
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].deadline, at('2026-12-03T00:00'));
});
