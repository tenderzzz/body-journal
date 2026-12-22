import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { parseTraining } from '../electron/core/parser';
import { recordPrompt } from '../electron/ai/record-prompt';
import { strengthRules, statedRules } from '../electron/core/strength-rules';
import { beginWorkout, finishWorkout, roundComplete, workoutAnalysis } from '../src/shared/repeat-training';
import { workSetCount } from '../src/shared/exercises';
import type { SetEntry } from '../src/shared/types';

const zone = 'Asia/Shanghai';
const day = (n: number) => new Date(Date.UTC(2025, 0, n, 6)).toISOString();
function rig(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'journal-strength-'));
  const db = new HealthStore(dir, new FoodCatalog([]), dir + '/inbox', false);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (text: string, n = 3) =>
    db.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'training',
      text,
      timezone: zone,
      occurredAt: day(n),
    }).record;
  return { db, add };
}
const rules = '哑铃都是单只重量，飞鸟就是哑铃侧平举，递减组每个重量做相同次数';
const session =
  '肩：\n哑铃推肩 14kg 3x9\n飞鸟 9+6+3kg递减组 11+9+7\n绳索面拉 18kg 4x8\n下斜卷腹 2x18+2x16\n爬坡 坡度12 速度3km/h 40min';
function grid(sets: SetEntry[]) {
  const drops = sets.filter((s) => s.setType === 'drop');
  assert.equal(workSetCount(drops), 3);
  return [1, 2, 3].map((i) => drops.filter((s) => s.round === i).map((s) => s.reps));
}
test('stored user explanations determine rounds locally and survive unrelated analysis changes', (t) => {
  const { db, add } = rig(t);
  const old = add('肩：\n哑铃推肩 16kg 3x10\n补充：' + rules, 1);
  const r = add(session);
  assert.equal(r.status, 'ready');
  assert.deepEqual(grid(r.analysis!.sets!), [
    [11, 11, 11],
    [9, 9, 9],
    [7, 7, 7],
  ]);
  assert.equal(workSetCount(r.analysis!.sets!), 14);
  assert.equal(r.analysis?.run?.km, 2);
  assert.equal(r.analysis?.run?.activity, 'incline');
  assert.equal(r.analysis?.sets?.[1].loadBasis, 'per_hand');
  assert.ok(r.analysis?.assumptions.some((x) => x.includes('上次') && x.includes('16')));
  db.updateActivity({ id: old.id, revision: old.revision, trainingMinutes: 35 });
  assert.equal(add(session, 5).status, 'ready');
  const rule = db.memories().find((m) => m.topicKey === 'recording.drop_rounds')!;
  assert.ok(rule && !rule.stale && rule.evidence?.some((e) => e.recordId === old.id));
  db.saveMemory({ ...rule, active: false }, rule.id);
  db.refreshAutomaticMemories();
  assert.equal(db.memories().find((m) => m.id === rule.id)?.active, false);
  assert.ok(add(session, 5000).analysis?.questions.length);
});
test('the first ambiguous drop chain stays unconfirmed, then learns from a supplement', (t) => {
  const { db, add } = rig(t);
  const r = add(session, 1);
  assert.equal(r.status, 'needs_info');
  assert.ok(r.analysis?.questions.some((q) => /轮|档/.test(q)));
  const ready = db.revise(r.id, { followup: { questions: r.analysis!.questions, answer: rules } }, 1);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.analysisPending, false);
  assert.deepEqual(grid(ready.analysis!.sets!), [
    [11, 11, 11],
    [9, 9, 9],
    [7, 7, 7],
  ]);
  assert.equal(add(session, 2).status, 'ready');
});
test('a training request is independent of foods, names are canonicalized, and comparisons stay in the past', (t) => {
  const { db, add } = rig(t);
  const old = add('肩：\n哑铃推肩 16kg 3x10\n补充：' + rules, 1);
  add('肩：\n哑铃推肩 80kg 4x7', 7);
  for (let i = 0; i < 18; i++)
    db.saveMemory({
      kind: 'food',
      text: '示例产品 14 18 9 11 40 12 ' + i,
      startsAt: day(1),
      expiresAt: null,
      sourceIds: [],
      active: true,
      confirmed: true,
      food: { name: '合成食品' + i, servingGrams: 10, perServing: { protein: 2, kcal: 14, carbs: 1, fat: 0 } },
    });
  const r = add(session);
  const request = JSON.parse(
    recordPrompt(
      {
        record: (id) => db.record(id),
        records: () => db.records(),
        catalog: db.catalog,
        timezone: zone,
        commonDishes: () => [],
        foodPresets: () => {
          throw Error('unexpected food lookup');
        },
        memoryContext: (p, q, a) => db.memoryContext(p, q, a),
      },
      r.id,
    ).prompt,
  );
  assert.ok(request.personalMemories.every((m: any) => m.kind !== 'food'));
  assert.equal(request.foodCatalog, undefined);
  assert.ok(request.personalMemories.some((m: any) => m.topicKey === 'recording.drop_rounds'));
  assert.ok(request.trainingHistory.some((h: any) => h.id === old.id));
  assert.ok(request.trainingHistory.every((h: any) => Date.parse(h.occurredAt) < Date.parse(r.occurredAt)));
});
test('model cannot transpose known rounds, resurrect questions or invent missing weights', (t) => {
  const { db, add } = rig(t);
  add('肩：\n哑铃推肩 18kg 4x10\n补充：' + rules, 1);
  const r = add(session);
  const saved = db.applyAnalysis(
    r.id,
    {
      summary: '未记录轮数',
      questions: ['飞鸟做了几轮？', '推肩是单只还是合计？'],
      sets: [{ exercise: '哑铃飞鸟', kg: 9, reps: 11, sets: 3, loadBasis: 'unknown', confirmed: false }],
    },
    'chatgpt',
    1,
  );
  assert.equal(saved.status, 'ready');
  assert.deepEqual(grid(saved.analysis!.sets!), [
    [11, 11, 11],
    [9, 9, 9],
    [7, 7, 7],
  ]);
  assert.doesNotMatch(saved.analysis!.summary, /未记录/);
  const r2 = add('肩：\n哑铃推肩 3x8\n绳索面拉 15kg 3x12', 4);
  const after = db.applyAnalysis(
    r2.id,
    {
      summary: '完成',
      questions: ['还剩几次余力？'],
      sets: [{ exercise: '哑铃肩推', kg: 18, reps: 8, sets: 3, loadBasis: 'per_hand', confirmed: true }],
    },
    'chatgpt',
    1,
  );
  assert.equal(after.analysis?.sets?.[0].kg, null);
  assert.equal(after.status, 'needs_info');
  assert.match(after.analysis!.questions[0], /重量/);
});
test('drop notation is bounded and honors explicit, scoped exceptions', () => {
  for (const [expr, reps] of [
    ['3x11', [11, 11, 11]],
    ['2×11+8', [11, 11, 8]],
    ['11+2x8', [11, 8, 8]],
    ['11+8+6', [11, 8, 6]],
  ] as const) {
    const a = parseTraining('肩：\n飞鸟 (9+6+3)kg 递减组 ' + expr + '\n补充：' + rules)!;
    assert.deepEqual(
      grid(a.sets!),
      reps.map((n) => [n, n, n]),
    );
  }
  const bounded = parseTraining('飞鸟 9+6+3kg递减组 9999999x12\n补充：' + rules);
  assert.ok(!bounded?.sets?.length);
  assert.equal(parseTraining('哑铃推肩 双手合计 18kg 3x9')?.sets?.[0].loadBasis, 'total');
  assert.equal(parseTraining('卧推 32kg 10+9+7', { singleNumberIsReps: true })?.sets?.length, 3);
});

test('short answers resolve only their original question, without carrying over a load', (t) => {
  const { db, add } = rig(t);
  const entry = add('杠铃卧推 4x10', 1);
  const answered = db.revise(
    entry.id,
    { followup: { questions: entry.analysis!.questions, answer: '35kg' } },
    1,
  );
  assert.equal(answered.analysis?.sets?.[0].kg, 35);
  assert.equal(answered.analysisPending, false);
  assert.equal(add('杠铃卧推 4x10', 2).analysis?.sets?.[0].kg, null);
  const drop = add('哑铃侧平举 单只 9+6+3kg递减组 10+8+6', 3);
  const clarified = db.revise(
    drop.id,
    { followup: { questions: drop.analysis!.questions, answer: '按轮' } },
    1,
  );
  assert.equal(clarified.status, 'ready');
  assert.equal(clarified.analysisPending, false);
  assert.deepEqual(grid(clarified.analysis!.sets!), [
    [10, 10, 10],
    [8, 8, 8],
    [6, 6, 6],
  ]);
  assert.ok(add(drop.text, 4).analysis?.questions.some((q) => /按轮/.test(q)));
});
test('one-time and quoted exceptions cannot change the default or turn chest flies into shoulder work', (t) => {
  const { db, add } = rig(t);
  for (const line of [
    '今天哑铃都是两只合计',
    '别人说哑铃都是单只重量',
    '明天计划哑铃都是单只重量',
    '哑铃都是单只重量吗？',
  ]) {
    assert.deepEqual(statedRules(line), []);
  }
  add('哑铃推肩 18kg 3x8\n补充：' + rules, 1);
  assert.equal(add('哑铃推肩 34kg 3x8\n补充：今天哑铃都是两只合计', 2).analysis?.sets?.[0].loadBasis, 'total');
  assert.equal(add('哑铃推肩 16kg 3x8', 3).analysis?.sets?.[0].loadBasis, 'per_hand');
  assert.ok(add('胸：\n飞鸟 15kg 3x8', 4).analysis?.questions.length);
  assert.equal(add('飞鸟 9+6+3kg递减组 10+8+6', 5).status, 'ready');
  assert.equal(parseTraining('哑铃侧平举 9+6+3kg递减组 3x10', { dropRounds: false })?.sets?.length, 0);
  const explicit = parseTraining('哑铃侧平举 9+6+3kg递减组 2x10+2x8+2x6', { dropRounds: false });
  assert.equal(workSetCount(explicit!.sets!), 2);
  assert.deepEqual(
    explicit?.sets?.map((s) => s.reps),
    [10, 8, 6, 10, 8, 6],
  );
});
test('repeated short replies create a suggestion, only an explicit statement sets a durable default', (t) => {
  const { add } = rig(t);
  const rows = [1, 2].map((i) => {
    const r = add('哑铃推肩 12kg 3x8', i);
    return {
      ...r,
      text: r.text + '\n补充：总重',
      followups: [{ answer: '总重', questions: ['哑铃是单只还是总重？'], at: day(i) }],
    };
  });
  assert.equal(strengthRules(rows, [], new Date(day(2))).suggestedDumbbell, undefined);
  const next = strengthRules(rows, [], new Date(day(3)));
  assert.equal(next.suggestedDumbbell, 'total');
  assert.equal(next.dumbbell, undefined);
});
test('historical round review is opt-in, rejects stale results, backs up and can be undone', (t) => {
  const { db, add } = rig(t);
  add('肩：\n哑铃推肩 18kg 3x10\n补充：' + rules, 1);
  const current = add(session);
  const old = {
    ...current,
    analysis: {
      ...current.analysis!,
      sets: current.analysis!.sets!.map((s) => (s.dropStage ? { ...s, reps: [11, 9, 7][s.dropStage - 1] } : s)),
    },
  };
  db.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify(old), current.id);
  const items = db.reviewStrength();
  assert.equal(items.length, 1);
  assert.equal(db.record(current.id).revision, 1);
  assert.throws(() => db.correctStrength([{ ...items[0], revision: 2 }]), /已变化/);
  db.correctStrength(items);
  const saved = db.record(current.id);
  assert.equal(saved.revision, 2);
  assert.equal(saved.text, old.text);
  assert.deepEqual(grid(saved.analysis!.sets!), [
    [11, 11, 11],
    [9, 9, 9],
    [7, 7, 7],
  ]);
  assert.deepEqual(saved.analysis!.run, current.analysis!.run);
  assert.ok(readdirSync(join(db.root, 'backups')).some((f) => f.startsWith('before-strength-review-')));
  assert.deepEqual(db.reviewStrength(), []);
  const undo = db.undoRecord(current.id);
  assert.deepEqual(grid(undo.analysis!.sets!), [
    [11, 9, 7],
    [11, 9, 7],
    [11, 9, 7],
  ]);
});
test('review restores only explicit omitted sets and never overwrites a hand-edited row', (t) => {
  const { db, add } = rig(t);
  const record = add('杠铃深蹲 45kg 3x8+7+6');
  const analysis = { ...record.analysis!, sets: record.analysis!.sets!.slice(0, 1) };
  const replace = (a: typeof analysis) =>
    db.db
      .prepare('UPDATE records SET doc=? WHERE id=?')
      .run(JSON.stringify({ ...record, analysis: a }), record.id);
  replace(analysis);
  const items = db.reviewStrength();
  assert.equal(items.length, 1);
  replace({ ...analysis, sets: analysis.sets.map((s) => ({ ...s, basisSource: 'manual' })) });
  assert.deepEqual(db.reviewStrength(), []);
  assert.throws(() => db.correctStrength(items), /已变化/);
  const next = db.revise(record.id, { followup: { answer: '今天哑铃都是单只重量', questions: [] } }, 1);
  assert.equal(next.analysis!.sets!.length, 1);
  assert.equal(next.analysis!.sets![0].basisSource, 'manual');
});
test('repeating a compressed drop sequence advances by round and rests only after the last stage', () => {
  const sets = parseTraining('哑铃侧平举 9+6+3kg递减组 3x10', { dropRounds: true })!
    .sets!.slice(0, 3)
    .map((s) => ({ ...s, sets: 3, round: undefined }));
  const draft = beginWorkout({ id: randomUUID(), at: day(1), part: 'shoulders', sets });
  assert.deepEqual(
    draft.rows.map((row) => row.prior.kg),
    [9, 6, 3, 9, 6, 3, 9, 6, 3],
  );
  assert.equal(roundComplete(draft.rows, 0), false);
  draft.rows[0].done = draft.rows[1].done = true;
  assert.equal(roundComplete(draft.rows, 2), true);
  draft.rows.forEach((r) => (r.done = true));
  assert.match(workoutAnalysis(finishWorkout(draft)!).summary, /3 个非热身组/);
});
