import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exercisePart } from '../src/shared/exercises';
import { dishNameSimilarity } from '../src/shared/dishes';
import { computeStats, validMemory } from '../src/shared/stats';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { readDeepSeek, readOpenAI } from '../electron/ai/transport';
import { PhoneJournalModel, type JournalBridge } from '../src/mobile/journal';
import { PhoneAnalysis, healthRecord } from '../src/mobile/analysis';
import { PhoneAnalysisQueue } from '../src/mobile/analysis-queue';
import { detailOf } from '../src/shared/record-detail';
import { appendLocal, emptyReplica, type PhoneRecord } from '../src/shared/device-sync';
import { exchange, type ExchangeFolder } from '../src/shared/device-exchange';
import { publishLibrary, pullLibrary, validateLibrary, type PersonalLibrary } from '../src/shared/personal-library';
import { publishInsights } from '../electron/core/phone-insights';

test('exercisePart classifies leg curls, straight-arm pulldowns and bench flyes into accurate muscle groups', () => {
  assert.equal(exercisePart('坐姿腿弯举'), 'legs');
  assert.equal(exercisePart('单腿弯举'), 'legs');
  assert.equal(exercisePart('俯卧腿弯举'), 'legs');
  assert.equal(exercisePart('绳索直臂下压'), 'back');
  assert.equal(exercisePart('直臂下压'), 'back');
  assert.equal(exercisePart('绳索三头下压'), 'chest');
  assert.equal(exercisePart('绳索下压'), 'chest');
  assert.equal(exercisePart('平板哑铃飞鸟'), 'chest');
  assert.equal(exercisePart('上斜哑铃飞鸟'), 'chest');
  assert.equal(exercisePart('哑铃飞鸟'), 'shoulders');
  assert.equal(exercisePart('俯身哑铃反向飞鸟'), 'shoulders');
});

test('cardio recorded in a note deducts running steps from daily total instead of double counting energy', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-note-run-'));
  const store = new HealthStore(dir, new FoodCatalog([]), path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = new Date('2026-11-20T21:00:00+08:00');
  store.energy.saveProfile(
    {
      effectiveDate: '2026-11-01',
      age: 23,
      heightCm: 175,
      sex: 'male',
      activity: 'seated',
      referenceSteps: 6000,
      strengthMinutes: { low: 60, high: 70 },
      strengthPerWeek: 3,
      runMinutes: 30,
      runPerWeek: 2,
      runPace: 360,
      generalAdult: true,
    },
    now,
  );
  store.importEnvelope({
    version: 1,
    id: randomUUID(),
    kind: 'body',
    occurredAt: '2026-11-20T08:00:00+08:00',
    timezone: 'Asia/Shanghai',
    text: '晨起体重',
    body: { weightKg: 70 },
  });
  const runNote = store.importEnvelope({
    version: 1,
    id: randomUUID(),
    kind: 'note',
    occurredAt: '2026-11-20T18:00:00+08:00',
    timezone: 'Asia/Shanghai',
    text: '傍晚跑步 5km',
    attachments: [
      {
        name: 'run.png',
        mime: 'image/png',
        base64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      },
    ],
  }).record;
  store.applyAnalysis(
    runNote.id,
    {
      summary: '已完成户外跑步 5 公里',
      questions: [],
      assumptions: [],
      run: {
        activity: 'running',
        completion: 'completed',
        km: 5,
        minutes: 30,
        elapsedMinutes: 30,
        steps: 5000,
        stepsIncluded: true,
      },
    },
    'chatgpt',
    runNote.revision,
  );
  store.energy.saveSteps({ date: '2026-11-20', timezone: 'Asia/Shanghai', steps: 11000, coverage: 'full' }, now);
  const estimate = store.energy.day('2026-11-20');
  assert.equal(estimate.workouts.length, 1);
  assert.equal(estimate.walking?.nonTrainingSteps, 6000);
  assert.equal(computeStats(store.records()).runs.length, 1);
});

test('dish similarity keeps distinct burger sizes and dumpling fillings separate while matching minor typos', () => {
  assert.equal(dishNameSimilarity('麦当劳双层吉士汉堡', '麦当劳单层吉士汉堡'), 0);
  assert.equal(dishNameSimilarity('山姆必品阁白菜猪肉水饺', '山姆必品阁韭菜猪肉水饺'), 0);
  assert.equal(dishNameSimilarity('老乡鸡招牌土豆炖排骨套餐', '老乡鸡招牌茄子炖排骨套餐'), 0);
  assert.equal(dishNameSimilarity('瑞幸生椰拿铁大杯无糖', '瑞幸生椰拿铁小杯无糖'), 0);
  assert.ok(dishNameSimilarity('食堂香煎鸡排荞麦面', '食堂香煎鸡扒荞麦面') > 0);
});

test('appending a followup or minor edit preserves confirmed food and fact memories whose evidence quote remains intact', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-mem-keep-'));
  const store = new HealthStore(dir, new FoodCatalog([]), path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const meal = store.importEnvelope({
    version: 1,
    id: randomUUID(),
    kind: 'meal',
    occurredAt: '2026-11-20T12:00:00+08:00',
    timezone: 'Asia/Shanghai',
    text: '希腊酸奶每100g 95kcal 蛋白质10g 碳水5g 脂肪4g，另有一碗米饭',
  }).record;
  const analyzed = store.applyAnalysis(
    meal.id,
    {
      summary: '酸奶与米饭',
      questions: ['米饭大约多少克？'],
      assumptions: [],
      ingredients: [
        {
          name: '希腊酸奶',
          foodId: null,
          grams: { low: 100, high: 100 },
          assumption: '1盒',
          nutrition: {
            source: 'label',
            basis: '包装标示',
            per100g: {
              kcal: { low: 95, high: 95 },
              protein: { low: 10, high: 10 },
              carbs: { low: 5, high: 5 },
              fat: { low: 4, high: 4 },
            },
          },
        },
      ],
      memoryChanges: [
        {
          operation: 'upsert',
          kind: 'food',
          key: 'food.greek_yogurt',
          evidenceQuote: '希腊酸奶每100g 95kcal 蛋白质10g 碳水5g 脂肪4g',
          food: {
            name: '希腊酸奶',
            servingGrams: 100,
            perServing: { kcal: 95, protein: 10, carbs: 5, fat: 4 },
          },
        },
      ],
    },
    'chatgpt',
    meal.revision,
  );
  const preset = store.memories().find((m) => m.kind === 'food')!;
  assert.ok(preset && validMemory(preset));
  const supplemented = store.revise(
    analyzed.id,
    { followup: { answer: '米饭约150g', questions: ['米饭大约多少克？'] } },
    analyzed.revision,
  );
  assert.equal(store.memories().find((m) => m.id === preset.id)!.stale ?? false, false);
  store.revise(supplemented.id, { text: '今天只吃了一碗米饭150g' }, supplemented.revision);
  assert.equal(store.memories().find((m) => m.id === preset.id)!.stale, true);
});

test('iPhone followup appends text for local evidence checks and queue halts on quota/auth failures', async () => {
  const archive = randomUUID(),
    device = randomUUID();
  const rows = new Map<string, string>(),
    settings = new Map<string, string>();
  const bridge: JournalBridge = {
    async request<T>(v: Record<string, unknown>) {
      const id = String(v.id),
        key = String(v.name);
      if (v.method === 'identity') return { archive, device, enabled: true } as T;
      if (v.method === 'rows') return { rows: [...rows.values()] } as T;
      if (v.method === 'row') return { doc: rows.get(id) ?? null } as T;
      if (v.method === 'save') {
        rows.set(id, String(v.doc));
        return {} as T;
      }
      if (v.method === 'personalGet') return { doc: settings.get(key) ?? null } as T;
      if (v.method === 'personalSet') {
        settings.set(key, String(v.doc));
        return {} as T;
      }
      throw Error(String(v.method));
    },
  };
  const phone = new PhoneJournalModel(bridge);
  const service = new PhoneAnalysis(phone, {
    infer: async () => {
      throw Error('DeepSeek 账户余额不足');
    },
  } as any);
  const base: PhoneRecord = {
    id: randomUUID(),
    kind: 'meal',
    text: '鸡腿饭',
    occurredAt: '2026-11-20T12:00:00+08:00',
    timezone: 'Asia/Shanghai',
    deleted: false,
    portions: [],
    photos: [],
  };
  const saved1 = await phone.save({ ...base, detail: detailOf(healthRecord(base)) }, null);
  const updated1 = await service.followup(saved1, '电子秤称重米饭 180g');
  assert.match(updated1.record.text, /补充：电子秤称重米饭 180g/);

  const base2: PhoneRecord = { ...base, id: randomUUID(), text: '晚餐面条' };
  const saved2 = await phone.save({ ...base2, detail: detailOf(healthRecord(base2)) }, null);

  let calls = 0;
  const queue = new PhoneAnalysisQueue(phone, {
    analyze: async () => {
      calls++;
      throw Error('模型账户余额或额度不足。输入已保留，请查看余额或充值后重试。');
    },
  });
  queue.setActive(true);
  await queue.enqueue([
    { row: updated1, photos: [] },
    { row: saved2, photos: [] },
  ]);
  await queue.whenIdle();
  assert.equal(calls, 1);
  assert.equal(queue.snapshot().jobs[0].state, 'failed');
  assert.equal(queue.snapshot().jobs[1].state, 'waiting');
});

test('DeepSeek 402/429 and truncated SSE JSON frames produce clear user-facing errors', async () => {
  const err402 = new Response(JSON.stringify({ error: { code: 'insufficient_balance' } }), { status: 402 });
  await assert.rejects(() => readDeepSeek(err402, () => {}), /余额|额度不足/);
  const err429 = new Response('Too Many Requests', { status: 429 });
  await assert.rejects(() => readDeepSeek(err429, () => {}), /暂时受限|额度不足/);

  const truncated = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"半截'));
        controller.close();
      },
    }),
  );
  await assert.rejects(() => readOpenAI(truncated, () => {}), /回答被中断/);
});

test('stable library chunking reuses historical revision parts and garbage-collects superseded parts, views and acks', async (t) => {
  const files = new Map<string, string>();
  const removed: string[] = [];
  const folder: ExchangeFolder = {
    list: async () => [...files.keys()].sort(),
    read: async (name) => {
      const v = files.get(name);
      if (v === undefined) throw Error('missing ' + name);
      return v;
    },
    write: async (name, text) => {
      files.set(name, text);
    },
    remove: async (name) => {
      removed.push(name);
      files.delete(name);
    },
    photo: async () => {},
  };
  const hash = async (s: string) => createHash('sha256').update(s).digest('hex');
  const archive = randomUUID(),
    mac = { archive, device: randomUUID() },
    phone = { archive, device: randomUUID() };

  const makeLib = (goalText: string, revCount: number): PersonalLibrary => ({
    version: 1,
    timezone: 'Asia/Shanghai',
    goals: { goal: goalText, kcal: 2000, protein: 130, training: '' },
    coach: {
      profile: 'p',
      trainingRules: 't',
      feedbackRules: 'f',
      weeklyRules: 'w',
      originalText: '',
      reportedAt: '2026-11-20T00:00:00.000Z',
    },
    rules: { archived: [], overrides: {} },
    aliases: [],
    dishes: [],
    definitions: [],
    memories: [],
    messages: [],
    revisions: Array.from({ length: revCount }, (_, i) => ({
      entity: 'memory' as const,
      id: `memory-item-${i}`,
      at: '2026-11-20T00:00:00.000Z',
      doc: {
        id: `memory-item-${i}`,
        kind: 'fact' as const,
        text: '长期训练记录规则说明 ' + 'x'.repeat(300),
        startsAt: '2026-11-20T00:00:00.000Z',
        expiresAt: null,
        sourceIds: [],
        active: true,
        confirmed: true,
        stale: false,
      },
    })),
    energy: { profiles: [], targets: [], days: [], proposals: [] },
    photos: [],
  });

  const m1 = await publishLibrary(mac, makeLib('减脂阶段一', 85), folder, await folder.list(), hash);
  const m2 = await publishLibrary(mac, makeLib('增肌阶段二（头部长度变化）', 86), folder, await folder.list(), hash);
  // First two full groups of 40 revisions remain byte-identical despite header length change!
  const sharedParts = m2.parts.filter((p) => m1.parts.includes(p));
  assert.ok(sharedParts.length >= 2);
  // Third publish collects m1's superseded head/tail parts while preserving m2 as buffer generation.
  const m3 = await publishLibrary(mac, makeLib('维持阶段三', 87), folder, await folder.list(), hash);
  const pulled = await pullLibrary(archive, folder, await folder.list());
  assert.ok(pulled);
  assert.equal(pulled.manifest.hash, m3.hash);
  assert.equal(validateLibrary(JSON.parse(pulled.text)).goals.goal, '维持阶段三');
  assert.ok(removed.some((f) => f.startsWith('part-')));

  // Verify ack-* cleanup after sender acknowledges receipt
  const wire = {
    id: randomUUID(),
    kind: 'note' as const,
    text: '测试同步清理',
    occurredAt: '2026-11-20T12:00:00+08:00',
    timezone: 'Asia/Shanghai',
    photos: [],
    portions: [],
    deleted: false,
  };
  let macReplica = appendLocal(emptyReplica(), wire, mac);
  const macStore = {
    replicas: async () => [macReplica],
    accept: async () => 'duplicate' as const,
    mark: async (_rec: string, op: string, status: 'written' | 'receipts' | 'acknowledged') => {
      macReplica = { ...macReplica, [status]: [...macReplica[status], op] };
    },
    hydrate: async () => {},
  };
  await exchange(mac, macStore, folder);
  const opId = macReplica.ops[0].id;
  files.set(
    `ack-${opId}-${phone.device}`,
    JSON.stringify({ version: 1, archive, op: opId, device: phone.device }),
  );
  await exchange(mac, macStore, folder);
  assert.ok(macReplica.acknowledged.includes(opId));
  assert.equal(files.has(`ack-${opId}-${phone.device}`), false);

  // Verify stale view-* cleanup across 3 insight publishes
  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-view-gc-'));
  const store = new HealthStore(dir, new FoodCatalog([]), path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await publishInsights(store, mac, folder, await folder.list(), new Date('2026-11-20T10:00:00+08:00'));
  store.energy.saveSteps(
    { date: '2026-11-20', timezone: 'Asia/Shanghai', steps: 5000, coverage: 'partial' },
    new Date('2026-11-20T12:00:00+08:00'),
  );
  await publishInsights(store, mac, folder, await folder.list(), new Date('2026-11-20T12:00:00+08:00'));
  store.energy.saveSteps(
    { date: '2026-11-20', timezone: 'Asia/Shanghai', steps: 8000, coverage: 'full' },
    new Date('2026-11-20T22:00:00+08:00'),
  );
  await publishInsights(store, mac, folder, await folder.list(), new Date('2026-11-20T22:00:00+08:00'));
  assert.ok(removed.some((f) => f.startsWith('view-')));
});
