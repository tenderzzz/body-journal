import { readFileSync } from 'node:fs';
import test from 'node:test';
import {EMPTY_RULES} from '../src/shared/exercises';
import assert from 'node:assert/strict';
import { FoodCatalog } from '../electron/core/nutrition';
import { applyFoodPreset, prepareMealIngredients, ingredientScale } from '../src/shared/food';
import { parseNutritionLabel } from '../src/shared/nutrition-label';
import type { FoodPreset, Ingredient } from '../src/shared/types';
import { lookupBrands, applyBrand } from '../src/shared/brand-nutrition';
import { priceWeight, matchPriceWeight } from '../src/shared/meal-price';
import { inspectMeal } from '../src/shared/meal-quality';
import { readOpenAI, readGemini, buildGeminiBody, searchOptions } from '../electron/ai/transport';
import { parseAnalysisOutput, finishRecordAnalysis } from '../electron/core/record-analysis';
import { savedAnalysis } from '../src/shared/record-detail';
import type { HealthRecord } from '../src/shared/types';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HealthStore } from '../electron/core/store';
import { AssistantService } from '../electron/ai/service';
import type { ChatGPTAuth, SecretStorage } from '../electron/ai/auth';

const db = new FoodCatalog(JSON.parse(readFileSync('data/foods.json', 'utf8')).foods);
const exact = (x: number) => ({ low: x, high: x });
const preset: FoodPreset = {
  name: '示例炸鸡',
  nutritionSource: 'estimate',
  labelBasis: { unit: 'g', quantity: 100 },
  perServing: { kcal: 300, protein: 18, carbs: 12, fat: 20 },
};
const portion = (count = 3, low = 110, high = 150): Ingredient => ({
  name: preset.name,
  grams: { low, high },
  amount: { ...exact(count), unit: 'serving' },
  foodId: null,
  portionSource: 'estimated',
  assumption: '本次为自然件数，可食熟重合计',
});
test('piece, bowl and box counts must not multiply a per-100g reference as standard helpings', () => {
  const [pieces, box] = prepareMealIngredients([portion(), portion(1, 300, 400)], [preset]);
  assert.deepEqual(db.calculate([pieces]).macros?.kcal, { low: 330, high: 450 });
  assert.deepEqual(db.calculate([box]).macros?.kcal, { low: 900, high: 1200 });
  assert.deepEqual(db.calculate([{ ...box, consumedFraction: exact(0.5) }]).macros?.kcal, {
    low: 450,
    high: 600,
  });
  assert.equal(pieces.amount?.low, 3);
  const bowl = applyFoodPreset(
    { ...portion(1, 180, 220), assumption: '一碗饭' },
    { ...preset, nutritionSource: 'label', servingGrams: 120, labelBasis: { unit: 'g', quantity: 120 } },
  );
  assert.deepEqual(ingredientScale(bowl), { low: 1.5, high: 220 / 120 });
});
test('previously estimated values are never presented as packaging evidence', () => {
  const i = applyFoodPreset(portion(), {
    ...preset,
    nutritionSource: undefined,
    note: '历史估算，未核对包装',
  });
  assert.equal(i.nutrition?.source, 'estimate');
  const model = {
    ...i.nutrition!,
    provenance: 'preset' as const,
    source: 'label' as const,
    basis: '沿用原估算值，非包装标签',
  };
  assert.equal(
    prepareMealIngredients([{ ...portion(), nutrition: model }], [])[0].nutrition?.source,
    'estimate',
  );
});
test('OCR cannot substitute 100g data when the 30g column is missing or partial', () => {
  const rows = [
    '项目 每100g 每份（30g）',
    '能量 500kJ 150kJ',
    '蛋白质 8g 2.4g',
    '脂肪 4g 1.2g',
    '碳水化合物 13g 3.9g',
  ];
  assert.equal(parseNutritionLabel({ lines: rows }).kcal, 35.9);
  const dropped = rows.map((l, i) => (i ? l.slice(0, l.lastIndexOf(' ')) : l));
  const broken = parseNutritionLabel({ lines: dropped });
  assert.equal(broken.kcal, null);
  assert.equal(broken.protein, null);
  const partial = parseNutritionLabel({ lines: rows.map((l, n) => (n === 2 ? dropped[n] : l)) });
  assert.equal(partial.protein, null);
  assert.equal(partial.kcal, 35.9);
});
test('Chinese searches prioritize appropriate common foods, variants and preparation', () => {
  for (const [term, id] of Object.entries({
    '荞麦面（熟）': 168907,
    干荞麦面: 168906,
    米饭: 168878,
    无糖豆浆: 175215,
    鸡蛋: 171287,
    水煮鸡蛋: 173424,
    花生酱: 172470,
    酱油: 174277,
    香煎鸡排: 171078,
    生鸡胸肉: 171509,
    '西兰花（生）': 170379,
    熟虾仁: 175180,
    干米粉: 169742,
  })) {
    assert.equal(db.search(term, 1)[0]?.id, id, term);
  }
  const ids = db.promptCatalog('香煎鸡排荞麦面轻食，还有无糖豆浆和水煮鸡蛋').map((f) => f.id);
  for (const id of [168907, 175215, 171078, 173424]) assert.ok(ids.includes(id), String(id));
  assert.ok(!db.search('无糖豆浆', 10).some((f) => /^Sugars,/i.test(f.description)));
});

test('price extraction reads Chinese rates in both orders and deducts explicit extras exactly once', () => {
  for (const [s, g] of Object.entries({
    '称菜 共21元（19.8元/斤）': 530,
    '21元 每公斤42元': 500,
    '共25元，含米饭2元、打包费1元，每斤22元': 500,
    '25元 另付米饭2元，22元/斤': 568,
    '称菜15块钱（5元/100g）': 300,
    '总价30（15元每500g）': 1000,
    '每斤18元，一共12块': 333,
    '2元/两，总价20元': 500,
    '总价12元，24元一斤': 250,
  })) {
    assert.equal(priceWeight(s)?.grams, g, s);
  }
  for (const s of [
    '3块炸鸡 19.8元/斤',
    '20元/斤，优惠后17元',
    '共15元含打包费，20元/斤',
    '10元/斤和20元/斤，一共28元',
    '按斤收，共1份',
    '共2个，10元/斤',
    '0元/斤，8元',
    '20元/斤，共1元含米饭2元',
    '每斤25元，荤菜5元，蔬菜6元',
  ])
    assert.equal(priceWeight(s)?.grams, undefined, s);
});
const part = (name: string, g: number): Ingredient => ({
  name,
  grams: exact(g),
  foodId: 168878,
  assumption: '示例分量',
  portionSource: 'estimated',
  amount: { ...exact(g), unit: 'g' },
});
test('price calibration respects corrections, fees, oil, edible yield, raw/cooked state and eaten fraction', () => {
  const veg = { ...part('青菜', 300), priceScope: 'included' as const, consumedFraction: exact(0.5) };
  const meat = { ...part('肉', 100), priceScope: 'included' as const, userCorrected: true };
  const extras = [{ ...part('油', 15), role: 'added_fat' as const }, part('米饭', 120)];
  const s = '自选菜 共22元含米饭2元，单价20元/斤';
  const { items } = matchPriceWeight(s, [veg, meat, ...extras], true);
  assert.deepEqual(items[0].grams, exact(400));
  assert.deepEqual(items[0].consumedFraction, exact(0.5));
  assert.deepEqual(items.slice(1), [meat, ...extras]);
  for (const text of [s + '，带骨', s + '，折后', s + '，另付打包费'])
    assert.deepEqual(matchPriceWeight(text, [veg], true).items, [veg]);
  const cooked = { ...veg, foodState: 'cooked' as const };
  assert.deepEqual(matchPriceWeight(s, [cooked], true).items, [cooked]);
});
const record = {
  kind: 'meal',
  id: 'r',
  text: '麦当劳巨无霸，其他私人备注不能外传',
  occurredAt: '2026-10-12T03:42:00Z',
  attachments: [],
  analysis: null,
  timezone: 'Asia/Shanghai',
} as unknown as HealthRecord;
const item = { ...portion(1, 190, 220), name: '麦当劳巨无霸' };
const url = 'https://www.mcdonalds.com.cn/synthetic/menu';
const product = {
  product: item.name,
  exact: true,
  market: 'CN',
  unit: 'serving',
  quantity: 1,
  protein: 25,
  carbs: 40,
  fat: 25,
  kcal: 485,
  url,
};
function reply(changes: Partial<typeof product> = {}, cite = true) {
  return {
    text: JSON.stringify({ items: [{ ...product, ...changes }] }),
    input: 1,
    output: 1,
    sources: cite ? [{ url: changes.url ?? url }] : [],
  };
}
test('official cited product lookup is private, cached only for prior matching products and kept separate from labels', async () => {
  let calls = 0;
  const review = await lookupBrands(
    record,
    [item],
    () => [],
    [],
    async (_inst, text, domains) => {
      calls++;
      assert.deepEqual(domains, ['mcdonalds.com.cn']);
      assert.ok(text.includes(item.name));
      assert.doesNotMatch(text, /私人|备注|2026|合计/);
      return reply();
    },
  );
  const enriched = applyBrand(item, review);
  assert.equal(enriched.nutrition?.reference?.url, url);
  assert.equal(enriched.nutrition?.source, 'estimate');
  assert.deepEqual(db.calculate([enriched]).macros?.kcal, exact(485));
  const past = {
    ...record,
    occurredAt: '2026-10-11T03:42:00Z',
    id: 'previous',
    analysis: { ingredients: [enriched] },
  } as HealthRecord;
  const hit = await lookupBrands(
    record,
    [item],
    () => [past],
    [],
    async () => {
      calls++;
      return reply();
    },
  );
  assert.equal(calls, 1);
  assert.deepEqual(hit?.matches.get(item.name), enriched.nutrition);
  const stale = await lookupBrands(record, [item], () => [past], [], undefined, Date.now() + 31 * 86400000);
  assert.equal(stale?.matches.size, 0);
  const edited = { ...item, userCorrected: true };
  assert.equal(applyBrand(edited, review), edited);
  const label = applyFoodPreset(item, { ...preset, nutritionSource: 'label' });
  assert.equal(applyBrand(label, review), label);
});
test('untrusted claims, missing citations, energy conflicts, mismatched variants and search failures cannot replace a meal', async () => {
  for (const value of [
    reply({}, false),
    reply({ url: 'https://mcdonalds.com.cn.fake.invalid/product' }),
    reply({ exact: false }),
    reply({ market: 'US' }),
    reply({ kcal: 2100 }),
    reply({ product: '不同单品' }),
    null,
  ]) {
    const r = await lookupBrands(
      record,
      [item],
      () => [],
      [],
      async () => {
        if (!value) throw Error('offline');
        return value;
      },
    );
    assert.equal(r?.matches.size, 0);
    assert.ok(r?.notes.length);
    assert.equal(applyBrand(item, r), item);
  }
  for (const text of [
    '麦当劳巨无霸加料',
    '麦当劳巨无霸 美国',
    '麦当劳巨无霸 大份',
    '麦当劳巨无霸 不联网',
    '自营小馆',
  ]) {
    assert.equal(
      await lookupBrands(
        { ...record, text },
        [item],
        () => [],
        [],
        async () => reply(),
      ),
      undefined,
    );
  }
});
function streamResponse(...messages: unknown[]) {
  return new Response(messages.map((m) => 'data: ' + JSON.stringify(m) + '\n\n').join(''));
}
test('OpenAI and Gemini retain service citations separately from generated prose and request search only when enabled', async () => {
  const a = await readOpenAI(
    streamResponse(
      { type: 'response.output_text.delta', delta: '{}' },
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'message', content: [{ annotations: [{ type: 'url_citation', url }] }] }],
        },
      },
    ),
    () => {},
  );
  assert.equal(a.sources?.[0].url, url);
  const b = await readGemini(
    streamResponse({
      candidates: [
        {
          content: { parts: [{ text: '{}' }] },
          groundingMetadata: { groundingChunks: [{ web: { uri: url } }] },
          finishReason: 'STOP',
        },
      ],
    }),
    () => {},
  );
  assert.equal(b.sources?.[0].url, url);
  assert.deepEqual(searchOptions(), {});
  assert.ok(searchOptions(['example.com']).tools?.length);
  assert.equal(buildGeminiBody('', '', []).tools, undefined);
  assert.ok(buildGeminiBody('', '', [], ['example.com']).tools);
});
test('shared record finalization saves price reconciliation, runs deterministic checks and drops model-only attribution', async () => {
  const context = {
    catalog: db,
    foodPresets: () => [],
    exerciseAliases: () => [],
    exerciseRules: () => EMPTY_RULES,
    record: () => record,
  };
  const old = { ...record, text: '自选菜，12元，20元/斤' };
  const { a } = parseAnalysisOutput(
    old,
    {
      summary: '示例',
      ingredients: [part('青菜', 200), part('青菜', 50)],
      questions: [],
      assumptions: [],
      mealChecks: ['模型伪造'],
    },
    'chatgpt',
  );
  const { analysis } = finishRecordAnalysis(context, old, a, 'chatgpt');
  assert.deepEqual(
    analysis.ingredients?.map((i) => i.grams.low),
    [240, 60],
  );
  assert.match(analysis.mealChecks!.join(''), /重复|出现多次/);
  assert.match(analysis.mealChecks!.join(''), /300 g/);
  assert.doesNotMatch(analysis.mealChecks!.join(''), /伪造/);
  assert.deepEqual(savedAnalysis.parse(analysis).mealChecks, analysis.mealChecks);
  const review = await lookupBrands(
    record,
    [item],
    () => [],
    [],
    async () => reply(),
  );
  const withRef = applyBrand(item, review);
  const fake = parseAnalysisOutput(
    record,
    { summary: '示例', ingredients: [withRef], questions: [], assumptions: [] },
    'chatgpt',
  ).a;
  assert.equal(fake.ingredients![0].nutrition?.reference, undefined);
  const ref = finishRecordAnalysis(context, record, fake, 'chatgpt', false, undefined, review).analysis;
  assert.equal(savedAnalysis.parse(ref).ingredients![0].nutrition?.reference?.url, url);
});
test('legacy conflicts are surfaced without mutating data and natural piece counts never override confirmed label servings', () => {
  const old = applyFoodPreset(portion(), preset);
  const before = JSON.stringify(old);
  assert.match(inspectMeal([old]).join(''), /旧份数/);
  assert.equal(JSON.stringify(old), before);
  const [i] = prepareMealIngredients(
    [{ ...portion(), servingKind: 'standard' }],
    [{ ...preset, nutritionSource: 'label' }],
    { text: '按标签标准份三份' },
  );
  assert.deepEqual(ingredientScale(i), exact(3));
  const corrected = {
    ...portion(),
    nutrition: { ...old.nutrition!, source: 'label' as const, basis: '沿用同类估算' },
  };
  assert.ok(db.calculate([corrected]).estimatedFoods.includes(corrected.name));
});

test('desktop two-stage analysis sends only a separate product lookup and honors local opt-out', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'meal-accuracy-'));
  const store = new HealthStore(dir, db, path.join(dir, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const auth = { accessToken: async () => 'token' } as ChatGPTAuth;
  const secrets: SecretStorage = { read: async () => ({}), write: async () => {} };
  const calls: Record<string, any>[] = [];
  const svc = new AssistantService(
    store,
    auth,
    secrets,
    () => {},
    (s) => s,
    async (_, init) => {
      const req = JSON.parse(String(init?.body));
      calls.push(req);
      const text = req.tools
        ? reply().text
        : JSON.stringify({
            summary: '示例',
            questions: [],
            assumptions: [],
            ingredients: [
              {
                ...item,
                nutrition: {
                  source: 'estimate',
                  basis: '同类估计',
                  labelBasis: { quantity: 1, unit: 'serving' },
                  perBasis: { kcal: exact(380), protein: exact(20), carbs: exact(30), fat: exact(20) },
                },
              },
            ],
          });
      return streamResponse(
        { type: 'response.output_text.delta', delta: text },
        {
          type: 'response.completed',
          response: {
            usage: { input_tokens: 10, output_tokens: 10 },
            output: req.tools ? [{ type: 'web_search_call', action: { sources: [{ url }] } }] : [],
          },
        },
      );
    },
  );
  for (const enabled of [false, true]) {
    store.setSettings({
      ...store.getSettings(),
      provider: 'chatgpt',
      chatgptModel: 'example',
      brandSearch: enabled,
    });
    const r = store.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'meal',
      text: record.text,
      occurredAt: record.occurredAt,
      timezone: 'Asia/Shanghai',
    }).record;
    const result = await svc.analyze([r.id]);
    assert.equal(result.failed, 0, JSON.stringify(result.items));
    const a = store.record(r.id).analysis!;
    assert.equal(a.macros!.kcal.low, enabled ? 485 : 380);
    assert.equal(calls.length, enabled ? 3 : 1);
  }
  assert.equal(calls[2].tools[0].type, 'web_search');
  assert.doesNotMatch(JSON.stringify(calls[2]), /其他私人备注|input_image|occurredAt/);
});
