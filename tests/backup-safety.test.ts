import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { analysisSchema } from '../electron/core/validation';
import { isEncryptedArchive, verifyArchive } from '../electron/core/archive';
import { detailOf } from '../src/shared/record-detail';

const rice = { name: '米饭', foodId: 101, grams: { low: 100, high: 100 }, assumption: '熟饭' };
const output = Array.from({ length: 40 }, (_, i) => ({ ...rice, name: '合成食材' + i }));
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-backup-'));
  const catalog = new FoodCatalog([
    { id: 101, description: 'Rice, cooked', zh: '米饭', kcal: 130, protein: 2, carbs: 28, fat: 0.3, source: 'USDA' },
  ]);
  const store = new HealthStore(path.join(dir, 'vault'), catalog, path.join(dir, 'inbox'), false);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const r = store.importEnvelope({ version: 1, id: randomUUID(), kind: 'meal', text: '合成午餐',
    occurredAt: new Date().toISOString(), timezone: 'Asia/Shanghai' }).record;
  const saved = store.applyAnalysis(r.id, {
    summary: '手工确认', ingredients: [{ ...rice, quickMealSourceId: 'dish:rice', userCorrected: true }],
  }, 'local', r.revision, true);
  return { dir, store, saved };
}

test('meal limit applies after preserving confirmed quantities and rolls back the failed analysis', t => {
  const { dir, store, saved } = fixture(t);
  const reply = { summary: '合成模型结果', ingredients: output };
  assert.ok(analysisSchema.safeParse(reply).success);
  assert.throws(() => store.applyAnalysis(saved.id, reply, 'chatgpt', saved.revision), /40/);
  assert.deepEqual(store.record(saved.id), JSON.parse(JSON.stringify(saved)));
  const valid = store.applyAnalysis(saved.id, { ...reply, ingredients: output.slice(1) }, 'chatgpt', saved.revision);
  assert.equal(valid.analysis?.ingredients?.length, 40);
  const file = path.join(dir, 'valid.bodyjournal');
  store.backup(file);
  store.restoreFile(file);
  assert.equal(store.record(saved.id).analysis?.ingredients?.length, 40);
});

test('legacy overflow in saved meals, revisions and followups restores without truncation or relaxing new input', t => {
  const { dir, store, saved } = fixture(t);
  const ingredients = [...output, ...saved.analysis!.ingredients!];
  const analysis = { ...saved.analysis!, ingredients };
  assert.ok(!analysisSchema.safeParse(analysis).success);
  const legacy = { ...saved, analysis, followups: [
    { questions: [], answer: '更正', at: saved.updatedAt, previousAnalysis: analysis },
  ] };
  store.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify(legacy), saved.id);
  store.db.prepare("UPDATE revisions SET doc=? WHERE entity='record' AND id=?")
    .run(JSON.stringify({ ...legacy, revision: 1 }), saved.id);
  const file = path.join(dir, 'legacy.bodyjournal');
  store.backup(file);
  store.restoreFile(file);
  const restored = store.record(saved.id);
  assert.deepEqual(restored.analysis!.ingredients, JSON.parse(JSON.stringify(ingredients)));
  assert.equal(detailOf(restored).followups[0].previousAnalysis?.ingredients?.length, 41);
  assert.equal(store.undoRecord(saved.id).analysis?.ingredients?.length, 41);
  const invalid = { ...legacy, analysis: { ...analysis, ingredients: [...output, rice] } };
  store.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify(invalid), saved.id);
  // Even if an older build already saved an invalid row, export must not overwrite a good backup.
  assert.throws(() => store.backup(file, 'synthetic-password'), /备份/);
  assert.equal(verifyArchive(file), 6);
  store.restoreFile(file);
  assert.equal(store.record(saved.id).analysis?.ingredients?.length, 41);
});

test('encrypted creation and verification never stage plaintext SQLite in the export folder', t => {
  const { dir, store } = fixture(t);
  const destination = path.join(dir, 'shared');
  mkdirSync(destination);
  const file = path.join(destination, 'test.bodyjournal');
  const visited = new Set<string>();
  let failVerification = false;
  const exec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    if (sql.includes('CREATE TABLE meta') || sql.includes('trusted_schema=OFF')) {
      const location = this.location()!;
      visited.add(location);
      assert.ok(!location.startsWith(realpathSync(destination) + path.sep));
      assert.equal(statSync(path.dirname(location)).mode & 0o077, 0);
      assert.equal(statSync(location).mode & 0o077, 0);
      if (failVerification && sql.includes('trusted_schema=OFF')) throw Error('synthetic verification failure');
    }
    return exec.call(this, sql);
  });
  store.backup(file, 'synthetic-password');
  assert.ok(isEncryptedArchive(file));
  assert.equal(verifyArchive(file, 'synthetic-password'), 6);
  assert.throws(() => verifyArchive(file, 'incorrect'), /密码/);
  assert.equal(visited.size, 2);
  failVerification = true;
  assert.throws(() => store.backup(file, 'another-password'), /synthetic verification failure/);
  failVerification = false;
  assert.equal(verifyArchive(file, 'synthetic-password'), 6);
  for (const location of visited) assert.ok(!existsSync(path.dirname(location)));
  assert.deepEqual(readdirSync(destination), ['test.bodyjournal']);
});
