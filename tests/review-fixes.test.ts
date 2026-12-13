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
import { readDeepSeek, readOpenAI, readGemini, buildGeminiBody, parseGeminiModelsResponse } from '../electron/ai/transport';
import { PhoneJournalModel, type JournalBridge } from '../src/mobile/journal';
import { PhoneAnalysis, healthRecord } from '../src/mobile/analysis';
import { PhoneAnalysisQueue } from '../src/mobile/analysis-queue';
import { detailOf } from '../src/shared/record-detail';
import { appendLocal, emptyReplica, type PhoneRecord } from '../src/shared/device-sync';
import { exchange, type ExchangeFolder } from '../src/shared/device-exchange';
import { publishLibrary, pullLibrary, validateLibrary, type PersonalLibrary } from '../src/shared/personal-library';
import { publishInsights } from '../electron/core/phone-insights';
import { foodCandidatePreset, matchDrinkOrderPreset } from '../src/shared/food';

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
    target: () => ({ provider: 'deepseek', model: 'deepseek-flash', account: 'fixture' }),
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

test('water-based drinks in ml meals aggregate cleanly across model unit shapes without relaxing oil/sauce unit checks', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-drink-units-'));
  const catalog = new FoodCatalog([
    {
      id: 99001,
      description: 'Beverages, carbonated, cola, diet',
      kcal: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      source: 'test-usda',
    },
  ]);
  const store = new HealthStore(dir, catalog, path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const baseItems = [
    {
      name: '无面包蛋魂牛肉汉堡',
      foodId: null,
      grams: { low: 180, high: 220 },
      amount: { low: 1, high: 1, unit: 'serving' as const },
      assumption: '1个无面包汉堡',
      nutrition: {
        source: 'estimate' as const,
        basis: '快餐估算',
        per100g: {
          kcal: { low: 210, high: 240 },
          protein: { low: 18, high: 21 },
          carbs: { low: 3, high: 5 },
          fat: { low: 14, high: 17 },
        },
      },
    },
  ];
  const mealText = '牛约堡，无面包蛋魂牛肉汉堡x1，奥尔良鸡腿x2，酥皮蛋挞x1，无糖可乐330ml';

  // Shape 1: amount in ml + per100g estimate (or label without density)
  const m1 = store.importEnvelope({
    version: 1,
    id: 'meal-cola-ml-per100g',
    kind: 'meal',
    text: mealText,
    occurredAt: '2026-11-30T18:30:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const res1 = store.applyAnalysis(
    m1.id,
    {
      summary: '牛约堡套餐与无糖可乐',
      questions: [],
      assumptions: [],
      ingredients: [
        ...baseItems,
        {
          name: '无糖可乐',
          foodId: null,
          grams: { low: 0, high: 0 },
          amount: { low: 330, high: 330, unit: 'ml' },
          assumption: '330ml罐装',
          nutrition: {
            source: 'estimate',
            basis: '每100g营养估算',
            per100g: {
              kcal: { low: 0, high: 1 },
              protein: { low: 0, high: 0 },
              carbs: { low: 0, high: 0.1 },
              fat: { low: 0, high: 0 },
            },
          },
        },
      ],
    },
    'chatgpt',
    m1.revision,
  );
  assert.equal(res1.status, 'ready');
  assert.deepEqual(res1.analysis!.unmatched, []);

  // Shape 2: amount in serving + grams: 330 + labelBasis: 100ml
  const m2 = store.importEnvelope({
    version: 1,
    id: 'meal-cola-serving-100ml',
    kind: 'meal',
    text: mealText,
    occurredAt: '2026-11-30T19:00:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const res2 = store.applyAnalysis(
    m2.id,
    {
      summary: '牛约堡套餐与无糖可乐',
      questions: [],
      assumptions: [],
      ingredients: [
        ...baseItems,
        {
          name: '无糖可乐',
          foodId: null,
          grams: { low: 330, high: 330 },
          amount: { low: 1, high: 1, unit: 'serving' },
          assumption: '1罐330ml',
          nutrition: {
            source: 'estimate',
            basis: '每100ml无糖可乐',
            labelBasis: { quantity: 100, unit: 'ml' },
            perBasis: {
              kcal: { low: 0, high: 0 },
              protein: { low: 0, high: 0 },
              carbs: { low: 0, high: 0 },
              fat: { low: 0, high: 0 },
            },
          },
        },
      ],
    },
    'chatgpt',
    m2.revision,
  );
  assert.equal(res2.status, 'ready');
  assert.deepEqual(res2.analysis!.unmatched, []);
  assert.deepEqual(res2.analysis!.ingredients![1].amount, { low: 330, high: 330, unit: 'ml' });

  // Shape 3: omitted amount (grams: 330) + labelBasis: 100ml, and Shape 4: USDA catalog foodId with ml amount
  const m3 = store.importEnvelope({
    version: 1,
    id: 'meal-cola-grams-and-catalog',
    kind: 'meal',
    text: mealText,
    occurredAt: '2026-11-30T19:30:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const res3 = store.applyAnalysis(
    m3.id,
    {
      summary: '牛约堡套餐与无糖可乐',
      questions: [],
      assumptions: [],
      ingredients: [
        ...baseItems,
        {
          name: '无糖可乐',
          foodId: 99001,
          grams: { low: 0, high: 0 },
          amount: { low: 330, high: 330, unit: 'ml' },
          assumption: '330ml',
        },
      ],
    },
    'chatgpt',
    m3.revision,
  );
  assert.equal(res3.status, 'ready');
  assert.deepEqual(res3.analysis!.unmatched, []);

  // Shape 4: omitted amount (grams: 330) + labelBasis: 100ml
  const m4 = store.importEnvelope({
    version: 1,
    id: 'meal-cola-omitted-amount',
    kind: 'meal',
    text: mealText,
    occurredAt: '2026-11-30T19:45:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const res4 = store.applyAnalysis(
    m4.id,
    {
      summary: '牛约堡套餐与无糖可乐',
      questions: [],
      assumptions: [],
      ingredients: [
        ...baseItems,
        {
          name: '无糖可乐',
          foodId: null,
          grams: { low: 330, high: 330 },
          assumption: '330ml',
          nutrition: {
            source: 'estimate',
            basis: '每100ml无糖可乐',
            labelBasis: { quantity: 100, unit: 'ml' },
            perBasis: {
              kcal: { low: 0, high: 1 },
              protein: { low: 0, high: 0 },
              carbs: { low: 0, high: 0 },
              fat: { low: 0, high: 0 },
            },
          },
        },
      ],
    },
    'chatgpt',
    m4.revision,
  );
  assert.equal(res4.status, 'ready');
  assert.deepEqual(res4.analysis!.unmatched, []);
  assert.deepEqual(res4.analysis!.ingredients![1].amount, { low: 330, high: 330, unit: 'ml' });

  // Shape 5 (exact real-world preset conflict): saved preset has labelBasis { quantity: 1, unit: 'serving' } (2.5 kcal) while meal specifies 330ml
  store.saveMemory({
    kind: 'food',
    text: '无糖可乐：每份 1份（能量 2.5 kcal，蛋白质 0 g，碳水 0.5 g，脂肪 0 g）',
    food: {
      name: '无糖可乐',
      labelBasis: { quantity: 1, unit: 'serving' },
      nutritionSource: 'estimate',
      perServing: { kcal: 2.5, protein: 0, carbs: 0.5, fat: 0 },
    },
    startsAt: '2026-11-28T12:00:00+08:00',
    expiresAt: null,
    sourceIds: [],
    active: true,
    confirmed: true,
  });
  const m5 = store.importEnvelope({
    version: 1,
    id: 'meal-cola-serving-preset-vs-ml',
    kind: 'meal',
    text: mealText,
    occurredAt: '2026-11-30T19:55:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const res5 = store.applyAnalysis(
    m5.id,
    {
      summary: '牛约堡套餐与无糖可乐',
      questions: [],
      assumptions: [],
      ingredients: [
        ...baseItems,
        {
          name: '无糖可乐',
          foodId: null,
          grams: { low: 0, high: 0 },
          amount: { low: 330, high: 330, unit: 'ml' },
          assumption: '330ml罐装',
          nutrition: {
            source: 'label',
            basis: '个人常用食物：无糖可乐（不含糖浆）',
            labelBasis: { quantity: 1, unit: 'serving' },
            perBasis: {
              kcal: { low: 2.5, high: 2.5 },
              protein: { low: 0, high: 0 },
              carbs: { low: 0.5, high: 0.5 },
              fat: { low: 0, high: 0 },
            },
          },
        },
      ],
    },
    'chatgpt',
    m5.revision,
  );
  assert.equal(res5.status, 'ready');
  assert.deepEqual(res5.analysis!.unmatched, []);
  assert.deepEqual(res5.analysis!.ingredients![1].amount, { low: 330, high: 330, unit: 'ml' });
  assert.deepEqual(res5.analysis!.macros!.kcal, { low: 380.5, high: 530.5 });

  // Non-water seasoning liquid without density MUST still fail unit check
  const mSauce = store.importEnvelope({
    version: 1,
    id: 'meal-sauce-strict',
    kind: 'meal',
    text: '合成调味液20ml',
    occurredAt: '2026-11-30T20:00:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  assert.throws(
    () =>
      store.applyAnalysis(
        mSauce.id,
        {
          summary: '测试调味液',
          questions: [],
          assumptions: [],
          ingredients: [
            {
              name: '合成调味液',
              foodId: null,
              grams: { low: 0, high: 0 },
              amount: { low: 20, high: 20, unit: 'ml' },
              assumption: '20ml',
              nutrition: {
                source: 'estimate',
                basis: '每100g估算',
                per100g: {
                  kcal: { low: 150, high: 200 },
                  protein: { low: 2, high: 3 },
                  carbs: { low: 15, high: 20 },
                  fat: { low: 8, high: 12 },
                },
              },
            },
          ],
        },
        'chatgpt',
        mSauce.revision,
      ),
    /合成调味液（计量单位或密度待补充）/,
  );
});

test('renaming a saved common drink or food keeps linkage and stops re-recommending the original order text', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-costa-rename-'));
  const store = new HealthStore(dir, new FoodCatalog([]), path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const order = 'costa拿铁530ml，无糖，脱脂牛奶';
  for (const day of ['25', '27', '29']) {
    const r = store.importEnvelope({
      version: 1,
      id: `costa-day-${day}`,
      kind: 'meal',
      text: order,
      occurredAt: `2026-11-${day}T09:00:00+08:00`,
      timezone: 'Asia/Shanghai',
    }).record;
    store.applyAnalysis(
      r.id,
      {
        summary: 'Costa脱脂无糖拿铁',
        questions: [],
        assumptions: [],
        ingredients: [
          {
            name: '拿铁咖啡（脱脂牛奶，无糖）',
            foodId: null,
            grams: { low: 0, high: 0 },
            amount: { low: 530, high: 530, unit: 'ml' },
            assumption: '530ml大杯',
            nutrition: {
              source: 'estimate',
              basis: '每100ml脱脂拿铁估算',
              labelBasis: { quantity: 100, unit: 'ml' },
              perBasis: {
                kcal: { low: 34, high: 36 },
                protein: { low: 3.2, high: 3.4 },
                carbs: { low: 4.8, high: 5.0 },
                fat: { low: 0.1, high: 0.2 },
              },
            },
          },
        ],
      },
      'chatgpt',
      r.revision,
    );
  }

  // Verify matchDrinkOrderPreset handles Chinese modifier/brand reorderings while rejecting conflicts
  assert.ok(
    matchDrinkOrderPreset(
      [{ name: '拿铁（Costa）', labelBasis: { quantity: 530, unit: 'ml' }, perServing: { kcal: 185, protein: 17, carbs: 26, fat: 0.8 } }],
      order,
    ),
  );
  assert.ok(
    matchDrinkOrderPreset(
      [{ name: 'Costa无糖脱脂拿铁', labelBasis: { quantity: 530, unit: 'ml' }, perServing: { kcal: 185, protein: 17, carbs: 26, fat: 0.8 } }],
      order,
    ),
  );
  assert.equal(
    matchDrinkOrderPreset(
      [{ name: '冰美式', servingGrams: 360, perServing: { kcal: 7.2, protein: 0.4, carbs: 0.9, fat: 0.2 } }],
      order,
    ),
    undefined,
  );
  assert.equal(
    matchDrinkOrderPreset(
      [{ name: 'Costa香草拿铁', labelBasis: { quantity: 530, unit: 'ml' }, perServing: { kcal: 240, protein: 16, carbs: 38, fat: 2 } }],
      order,
    ),
    undefined,
  );

  // Workflow A: Legacy state where user clicked "加入常用食物" and renamed directly to "Costa咖啡" without aliases or sourceIds
  const cand = store.foodCandidates(false).find((c) => c.name === order);
  assert.ok(cand);
  assert.equal(cand.meals, 3);
  const initialPreset = foodCandidatePreset(cand);
  const savedLegacy = store.saveMemory({
    kind: 'food',
    text: 'Costa咖啡',
    food: { ...initialPreset, name: 'Costa咖啡', aliases: [] },
    startsAt: '2026-11-29T10:00:00+08:00',
    expiresAt: null,
    sourceIds: [],
    active: true,
    confirmed: true,
  });
  // Before migration, "Costa咖啡" lacks "拿铁" and has no revision history or sourceIds; migration links it automatically
  const migratedCount = store.migrateFoodRenameAliases();
  assert.equal(migratedCount, 1);
  assert.equal(store.foodCandidates(false).some((c) => c.name === order), false);

  // Subsequent meal with original order text automatically applies the renamed preset
  const nextMeal = store.importEnvelope({
    version: 1,
    id: 'costa-day-30',
    kind: 'meal',
    text: order,
    occurredAt: '2026-11-30T09:00:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const nextRes = store.applyAnalysis(
    nextMeal.id,
    {
      summary: 'Costa拿铁',
      questions: [],
      assumptions: [],
      ingredients: [
        {
          name: '无糖脱脂拿铁',
          foodId: null,
          grams: { low: 0, high: 0 },
          amount: { low: 530, high: 530, unit: 'ml' },
          assumption: '530ml',
          nutrition: {
            source: 'estimate',
            basis: '临时估算',
            labelBasis: { quantity: 100, unit: 'ml' },
            perBasis: {
              kcal: { low: 50, high: 50 },
              protein: { low: 3, high: 3 },
              carbs: { low: 5, high: 5 },
              fat: { low: 2, high: 2 },
            },
          },
        },
      ],
    },
    'chatgpt',
    nextMeal.revision,
  );
  assert.equal(nextRes.analysis!.ingredients![0].nutrition!.provenance, 'preset');
  assert.equal(nextRes.analysis!.macros!.kcal.low, initialPreset.perServing.kcal);

  // Workflow B: Renaming an existing saved food via saveMemory automatically preserves the old name in aliases
  const renamedAgain = store.saveMemory(
    {
      ...store.memories().find((m) => m.id === savedLegacy.id)!,
      text: '常喝Costa脱脂拿铁',
      food: { ...initialPreset, name: '常喝Costa脱脂拿铁', aliases: [] },
    },
    savedLegacy.id,
  );
  assert.ok(renamedAgain.food!.aliases!.includes('Costa咖啡'));
});

test('Gemini free-tier SSE skips thought parts, surfaces region/key/quota errors, and survives backup restore', async (t) => {
  const body = buildGeminiBody('系统指令', '分析这餐', ['data:image/png;base64,iVBORw0KGgo=']);
  assert.equal(body.systemInstruction?.parts[0].text, '系统指令');
  assert.equal(body.contents[0].parts.length, 2);
  assert.deepEqual(body.contents[0].parts[1], {
    inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
  });

  const ssePayload =
    'data: ' +
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: '先思考一下...' },
              { text: '{"summary":"鸡胸肉餐",' },
            ],
          },
        },
      ],
    }) +
    '\n\ndata: ' +
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text: '"questions":[]}' }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 35, thoughtsTokenCount: 15 },
    }) +
    '\n\n';
  const deltas: string[] = [];
  const parsed = await readGemini(new Response(ssePayload, { status: 200 }), (d) => deltas.push(d));
  assert.equal(parsed.text, '{"summary":"鸡胸肉餐","questions":[]}');
  assert.equal(parsed.input, 120);
  assert.equal(parsed.output, 50);
  assert.equal(deltas.length, 2);

  const hkBlocked = new Response(
    'data: ' + JSON.stringify({ error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }) + '\n\n',
    { status: 400 },
  );
  await assert.rejects(() => readGemini(hkBlocked, () => {}), /地区不受 Gemini API 支持/);

  const zeroQuotaModel = new Response(
    'data: ' + JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: limit: 0' } }) + '\n\n',
    { status: 429 },
  );
  await assert.rejects(() => readGemini(zeroQuotaModel, () => {}), /limit: 0/);

  const modelsResp = new Response(
    JSON.stringify({
      models: [
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-3-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
      ],
    }),
    { status: 200 },
  );
  const discovered = await parseGeminiModelsResponse(modelsResp);
  assert.equal(discovered[0], 'gemini-flash-latest');
  assert.ok(discovered.includes('gemini-3-flash'));
  assert.ok(!discovered.includes('text-embedding-004'));

  const badKey = new Response(
    JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }),
    { status: 400 },
  );
  await assert.rejects(() => readGemini(badKey, () => {}), /密钥无效/);

  const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-gemini-store-'));
  const store = new HealthStore(dir, new FoodCatalog([]), path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.setSettings({ ...store.getSettings(), provider: 'gemini', geminiModel: 'gemini-2.5-flash-lite' });
  const usageId = store.reserveUsage('gemini', 0);
  store.finishUsage(usageId, 120, 50, 0);
  const m = store.importEnvelope({
    version: 1,
    id: 'gemini-meal-1',
    kind: 'meal',
    text: '水煮蛋2个',
    occurredAt: '2026-12-01T08:00:00+08:00',
    timezone: 'Asia/Shanghai',
  }).record;
  const analyzed = store.applyAnalysis(
    m.id,
    {
      summary: '水煮蛋2个',
      questions: [],
      assumptions: [],
      ingredients: [
        {
          name: '水煮蛋',
          foodId: null,
          grams: { low: 100, high: 100 },
          assumption: '2个鸡蛋约100g',
          nutrition: {
            source: 'estimate',
            basis: '常见鸡蛋营养',
            per100g: {
              kcal: { low: 144, high: 144 },
              protein: { low: 13, high: 13 },
              carbs: { low: 1, high: 1 },
              fat: { low: 10, high: 10 },
            },
          },
        },
      ],
    },
    'gemini',
    m.revision,
    false,
    { provider: 'gemini', model: 'gemini-2.5-flash-lite', promptVersion: 'journal-3' },
  );
  assert.equal(analyzed.analysis!.engine, 'gemini');
  assert.equal(detailOf(analyzed).analysis!.modelRun?.provider, 'gemini');
  const backupFile = path.join(dir, 'gemini-test.bodyjournal');
  store.backup(backupFile);
  store.restoreFile(backupFile);
  assert.equal(store.getSettings().provider, 'gemini');
  assert.equal(store.getSettings().geminiModel, 'gemini-2.5-flash-lite');
});
