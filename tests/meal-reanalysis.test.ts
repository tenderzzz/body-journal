import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FoodCatalog } from '../electron/core/nutrition';
import { HealthStore } from '../electron/core/store';
import { prepareMealIngredients } from '../src/shared/food';
import { foodPresetToIngredient } from '../src/shared/quick-meals';
import type { FoodPreset, Ingredient } from '../src/shared/types';

const catalog = new FoodCatalog([
  { id: 101, description: 'Rice, cooked', zh: '米饭', kcal: 130, protein: 2, carbs: 28, fat: 0.3, source: 'USDA' },
  { id: 102, description: 'Chicken', zh: '鸡胸肉', kcal: 120, protein: 22, carbs: 0, fat: 2, source: 'USDA' },
]);
function rice(g: number, extra: Partial<Ingredient> = {}): Ingredient {
  return { name: '米饭', foodId: 101, grams: { low: g, high: g }, assumption: '熟饭', ...extra };
}
function locked(g: number, dish = '甲') {
  return rice(g, { quickMealSourceId: 'dish:' + dish, userCorrected: true, portionSource: 'reported' });
}
test('refinement retains one confirmed serving when the model adds a state or uses a catalog alias', () => {
  for (const name of ['米饭', '白米饭（熟）']) {
    const items = prepareMealIngredients([rice(180, { name, foodState: 'cooked' })], [], { previous: [locked(100)] });
    assert.equal(items.length, 1);
    assert.equal(items[0].grams.low, 100);
    assert.equal(catalog.calculate(items).macros?.kcal.low, 130);
  }
});
test('repeated ingredients from two dishes consume each correction once, even when reordered or combined', () => {
  const previous = [locked(100), locked(300, '乙')];
  for (const input of [[rice(100), rice(300)], [rice(305), rice(90)], [rice(400)]]) {
    const result = prepareMealIngredients(input, [], { previous });
    assert.equal(result.length, 2);
    assert.deepEqual(result.map(i => i.grams.low).sort((a,b) => a-b), [100,300]);
    assert.equal(catalog.calculate(result).macros?.kcal.low, 520);
    if (input.length === 2) assert.equal(result[0].grams.low, input[0].grams.low > 200 ? 300 : 100);
  }
  const result = prepareMealIngredients([rice(200), rice(100)], [], { previous: [locked(100)] });
  assert.deepEqual(result.map(i => i.grams.low), [200, 100]);
  assert.equal(result.filter(i => i.userCorrected).length, 1);
});
test('known food presets are identified before merging an alias and preserve custom label amounts', () => {
  const preset: FoodPreset = { name: '牛奶', brand: '模拟', aliases: ['低脂奶'],
    labelBasis: { unit: 'ml', quantity: 100 }, perServing: { kcal: 60, protein: 3, carbs: 6, fat: 3 } };
  const previous = [{ ...foodPresetToIngredient(preset), quickMealSourceId: 'food:milk',
    amount: { unit: 'ml' as const, low: 250, high: 250 } }];
  for (const name of ['牛奶', '低脂奶']) {
    const items = prepareMealIngredients([rice(0, { name, foodId: null, amount: { unit:'ml', low:100, high:100 } })],
      [preset], { previous, text: '模拟 牛奶' });
    assert.equal(items.length, 1);
    assert.equal(items[0].amount?.low, 250);
    assert.equal(catalog.calculate(items).macros?.kcal.low, 150);
  }
});
test('corrections never leak across incompatible products, known preparation states or recipe groups', () => {
  for (const [before, after] of [
    [{ productId: 'one' }, { productId: 'two' }],
    [{ foodState: 'raw' }, { foodState: 'cooked' }],
    [{ compositionGroup: 'one' }, { compositionGroup: 'two' }],
  ] as [Partial<Ingredient>, Partial<Ingredient>][]) {
    const items = prepareMealIngredients([rice(50, after)], [], { previous: [{ ...locked(100), ...before }] });
    assert.deepEqual(items.map(i => i.grams.low), [50, 100]);
  }
});
test('empty and missing ingredient responses leave the complete mixed meal, revision and totals untouched', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-refine-'));
  const store = new HealthStore(path.join(dir, 'vault'), catalog, path.join(dir, 'inbox'), false);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const r = store.importEnvelope({ version: 1, id: randomUUID(), kind: 'meal', text: '午餐',
    occurredAt: new Date().toISOString(), timezone: 'Asia/Shanghai' }).record;
  store.applyAnalysis(r.id, { summary: '午餐', ingredients: [
    locked(100), rice(100, { name: '鸡胸肉', foodId: 102, quickMealSourceId: 'dish:chicken', userCorrected: false }),
  ] }, 'local', r.revision, true);
  const saved = store.record(r.id);
  assert.equal(saved.analysis!.macros?.kcal.low, 250);
  for (const ingredients of [[], undefined]) {
    assert.throws(() => store.applyAnalysis(r.id, { summary: '异常', ingredients }, 'chatgpt', saved.revision), /食材/);
    assert.deepEqual(store.record(r.id), saved);
  }
});
