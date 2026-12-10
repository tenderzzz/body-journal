import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { InboxSync } from '../electron/core/inbox';
import { isArchive, isEncryptedArchive } from '../electron/core/archive';
import { ingredientSchema } from '../electron/core/validation';
import { parseNutritionLabel } from '../src/shared/nutrition-label';
import {
  buildQuickMealOptions,
  materializeQuickMeal,
  materializePicks,
  pickQuickMeal,
  foodPresetToIngredient,
  quickQuantityScale,
} from '../src/shared/quick-meals';
import {
  parseSyncedFoodMemories,
  planSyncRedundancy,
  syncPurgeManifests,
} from '../src/shared/storage-cleanup';
import { addDays, mid } from '../src/shared/energy';
import type { ExchangeFolder } from '../src/shared/device-exchange';
import type { Food } from '../src/shared/types';

const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGqoAAAAASUVORK5CYII=';

test('quick quantities use label units and compose with meal and item scales without clipping', () => {
  const catalog = new FoodCatalog([]);
  for (const [unit, quantity, eaten] of [['ml',100,550], ['g',30,7.5], ['serving',1,3.25]] as const) {
    const base = foodPresetToIngredient({name:'测试食品',labelBasis:{unit,quantity},perServing:{kcal:60,protein:3,carbs:8,fat:2}});
    const pick = pickQuickMeal('food:label',base.name,[base]);
    pick.scale = 1.5;
    pick.items[0].scale = quickQuantityScale(base, eaten, 2 * pick.scale);
    pick.items[0].exact = true;
    const meal = materializePicks([pick],2,catalog);
    assert.deepEqual(meal.ingredients[0].amount,{low:eaten,high:eaten,unit});
    assert.equal(meal.macros?.kcal.low,60 * eaten / quantity);
    assert.ok(meal.generatedText.includes(String(eaten)));
    if (unit !== 'g') assert.equal(meal.ingredients[0].grams.high,0);
    pick.items[0].scale = 20000;
    assert.equal(materializePicks([pick],2,catalog).macros,null);
    assert.match(materializePicks([pick],2,catalog).issue ?? '',/10000/);
  }
  const base = {name:'米饭',foodId:101,grams:{low:100,high:200},assumption:'模板区间'};
  const pick = pickQuickMeal('dish:test','米饭',[base]);
  pick.items[0].scale = quickQuantityScale(base,150,1);
  pick.items[0].exact = true;
  const ing = materializePicks([pick],1,catalog).ingredients[0];
  assert.deepEqual(ing.grams,{low:150,high:150});
  assert.equal(ing.userCorrected,true);
  assert.deepEqual(base.grams,{low:100,high:200});
  pick.scale = NaN;
  assert.ok(materializePicks([pick],1,catalog).issue);
});

const SAMPLE_FOODS: Food[] = [
  { id: 101, description: 'Chicken breast, cooked', zh: '鸡胸肉（熟）', kcal: 165, protein: 31, carbs: 0, fat: 3.6, source: 'USDA' },
  { id: 102, description: 'Sobanoodles, cooked', zh: '荞麦面（熟）', kcal: 115, protein: 5, carbs: 24, fat: 0.5, source: 'USDA' },
];

test('Feature 5: password-encrypted backup roundtrip & wrong-password safety', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-feat5-enc-'));
  try {
    const vaultA = path.join(dir, 'vaultA');
    const vaultB = path.join(dir, 'vaultB');
    const catalog = new FoodCatalog(SAMPLE_FOODS);
    const storeA = new HealthStore(vaultA, catalog, path.join(dir, 'inboxA'), false);

    const rec = storeA.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'meal',
      occurredAt: '2026-11-20T12:00:00+08:00',
      timezone: 'Asia/Shanghai',
      text: '鸡排荞麦面',
      attachments: [{ name: 'meal.png', mime: 'image/png', base64: TINY_PNG }],
    }).record;

    const encPath = path.join(dir, 'encrypted.bodyjournal');
    const plainPath = path.join(dir, 'plain.bodyjournal');

    storeA.backup(encPath, 'SJTU-819-pass!');
    storeA.backup(plainPath);
    assert.equal(isEncryptedArchive(encPath), true);
    assert.equal(isArchive(encPath), false);
    assert.equal(isEncryptedArchive(plainPath), false);
    assert.equal(isArchive(plainPath), true);

    const storeB = new HealthStore(vaultB, catalog, path.join(dir, 'inboxB'), false);
    const sentinel = storeB.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'body',
      occurredAt: '2026-11-21T08:00:00+08:00',
      timezone: 'Asia/Shanghai',
      text: '晨起体重',
      body: { weightKg: 70.2 },
    }).record;

    // Missing or wrong password must fail cleanly in staging without corrupting storeB
    assert.throws(() => storeB.restoreFile(encPath), /请输入备份密码/);
    assert.throws(() => storeB.restoreFile(encPath, 'wrong-pass'), /备份密码不正确/);
    assert.equal(storeB.record(sentinel.id).body?.weightKg, 70.2);

    // Correct password restores full archive including attachments
    storeB.restoreFile(encPath, 'SJTU-819-pass!');
    const restored = storeB.record(rec.id);
    assert.equal(restored.text, '鸡排荞麦面');
    assert.equal(restored.attachments.length, 1);
    assert.match(storeB.attachmentData(rec.id, 0), /^data:image\/png;base64,/);

    storeA.close();
    storeB.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature 5: trash purge cleans foreign references, prevents inbox resurrection, and cleans >30d inbox & sync files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-feat5-clean-'));
  try {
    const inboxDir = path.join(dir, 'inbox');
    mkdirSync(inboxDir, { recursive: true });
    const catalog = new FoodCatalog(SAMPLE_FOODS);
    const store = new HealthStore(path.join(dir, 'vault'), catalog, inboxDir);

    const keepRec = store.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'meal',
      occurredAt: '2026-10-01T12:00:00+08:00',
      timezone: 'Asia/Shanghai',
      text: '保留午餐',
    }).record;

    const trashId = randomUUID();
    const trashInboxFile = path.join(inboxDir, `${trashId}.json`);
    writeFileSync(
      trashInboxFile,
      JSON.stringify({
        version: 1,
        id: trashId,
        kind: 'meal',
        occurredAt: '2026-10-02T12:00:00+08:00',
        timezone: 'Asia/Shanghai',
        text: '准备彻底删除的外卖',
        attachments: [{ name: 'trash.png', mime: 'image/png', base64: TINY_PNG }],
      }),
    );
    const importedTrash = store.importInboxFile(trashInboxFile).record;

    // Reference trashId in a memory and dishDefinition to verify foreign-key cleanup
    store.saveMemory({
      kind: 'fact',
      text: '平时中午在学校吃饭',
      topicKey: 'eating.environment',
      startsAt: '2026-10-02T12:00:00+08:00',
      expiresAt: null,
      sourceIds: [keepRec.id, importedTrash.id],
      active: true,
      confirmed: true,
    });
    store.saveDish({
      name: '测试双记录套餐',
      recordIds: [keepRec.id, importedTrash.id],
    });

    store.setRecordDeleted(importedTrash.id, true);
    const preview = store.previewTrashPurge();
    assert.equal(preview.recordCount, 1);
    assert.equal(preview.orphanPhotoCount, 1);
    assert.ok(preview.reclaimableBytes > 0);

    const purged = store.purgeDeletedRecords();
    assert.deepEqual(purged.purgedIds, [importedTrash.id]);
    assert.equal(purged.removedPhotos, 1);
    assert.equal(store.records(true).length, 1);

    // Backup & restore after purge must pass strict validateRestored() foreign-key checks
    const verifyBackupPath = path.join(dir, 'after-purge.bodyjournal');
    store.backup(verifyBackupPath);
    const verifyStore = new HealthStore(path.join(dir, 'verifyVault'), catalog, inboxDir, false);
    verifyStore.restoreFile(verifyBackupPath);
    assert.equal(verifyStore.records(true).length, 1);
    verifyStore.close();

    // Re-importing the still-present inbox file for a purged record must NOT resurrect it
    const reimport = store.importInboxFile(trashInboxFile);
    assert.equal(reimport.duplicate, true);
    assert.equal(store.records(true).length, 1);

    // Age trashInboxFile past 35 days and verify InboxSync cleans >30d imported files
    const oldTime = new Date(Date.now() - 35 * 86400000);
    utimesSync(trashInboxFile, oldTime, oldTime);
    const inboxSync = new InboxSync(store, path.join(dir, 'inbox-state.json'), () => {});
    await inboxSync.scan();
    const inspected = inboxSync.inspectStorage();
    assert.equal(inspected.cleanableCount, 1);
    const cleaned = inboxSync.cleanProcessed();
    assert.equal(cleaned.removedFiles, 1);
    assert.equal(existsSync(trashInboxFile), false);
    await inboxSync.stop();

    // Test sync folder redundancy planning & .icloud overview safety guard
    const memFiles = new Map<string, string>();
    const archive = randomUUID();
    const macDevice = randomUUID();
    const phoneDevice = randomUUID();
    const activeHash = 'a'.repeat(64);
    const staleHash = 'b'.repeat(64);
    memFiles.set(
      `overview-${macDevice}`,
      JSON.stringify({ version: 1, archive, device: macDevice, months: { '2026-11': activeHash } }),
    );
    const mockFolder: ExchangeFolder = {
      list: async () => [...memFiles.keys()],
      read: async (name) => {
        if (!memFiles.has(name)) throw new Error('missing');
        return memFiles.get(name)!;
      },
      write: async (name, text) => {
        memFiles.set(name, text);
      },
      remove: async (name) => {
        memFiles.delete(name);
      },
      photo: async () => {},
    };

    const entriesReady = [
      { name: `overview-${macDevice}`, bytes: 120, downloaded: true },
      { name: `view-${activeHash}`, bytes: 2048, downloaded: true },
      { name: `view-${staleHash}`, bytes: 4096, downloaded: true },
      { name: `ack-${randomUUID()}-${phoneDevice}`, bytes: 96, downloaded: true },
    ];
    const plan1 = await planSyncRedundancy({
      id: { archive, device: macDevice },
      folder: mockFolder,
      entries: entriesReady,
      replicas: [],
      purged: store.purgedRecords(),
    });
    assert.deepEqual(
      plan1.removable.map((e) => e.name).sort(),
      [entriesReady[3].name, `view-${staleHash}`].sort(),
    );

    // If peer overview is still undownloaded (.icloud), view-* must NOT be removed
    const entriesPendingPeer = [
      ...entriesReady,
      { name: `overview-${phoneDevice}`, bytes: 120, downloaded: false },
    ];
    const plan2 = await planSyncRedundancy({
      id: { archive, device: macDevice },
      folder: mockFolder,
      entries: entriesPendingPeer,
      replicas: [],
      purged: {},
    });
    assert.equal(plan2.removable.some((e) => e.name.startsWith('view-')), false);

    // Sync purge manifests merges peer purged IDs
    const syncRes = await syncPurgeManifests(
      { archive, device: macDevice },
      mockFolder,
      [...memFiles.keys()],
      store.purgedRecords(),
    );
    assert.ok(memFiles.has(`purged-${macDevice}`));
    assert.ok(Object.hasOwn(syncRes.merged, importedTrash.id));

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature 1: quick-pick meal templates & portion multipliers >1x stay valid and independent', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-feat1-'));
  try {
    const catalog = new FoodCatalog(SAMPLE_FOODS);
    const store = new HealthStore(path.join(dir, 'vault'), catalog, path.join(dir, 'inbox'), false);

    for (const day of ['2026-11-18', '2026-11-19']) {
      const r = store.importEnvelope({
        version: 1,
        id: randomUUID(),
        kind: 'meal',
        occurredAt: `${day}T12:15:00+08:00`,
        timezone: 'Asia/Shanghai',
        text: '香煎鸡排荞麦面',
      }).record;
      store.applyAnalysis(
        r.id,
        {
          summary: '鸡排荞麦面',
          questions: [],
          assumptions: [],
          ingredients: [
            { name: '鸡胸肉（熟）', foodId: 101, grams: { low: 150, high: 150 }, assumption: '一份鸡排' },
            { name: '荞麦面（熟）', foodId: 102, grams: { low: 200, high: 200 }, consumedFraction: { low: 0.8, high: 0.8 }, assumption: '面条吃了八成' },
          ],
        },
        'local',
        r.revision,
        true,
      );
    }

    const options = buildQuickMealOptions({
      dishes: store.commonDishes(),
      records: store.records(),
      catalog,
    });
    assert.ok(options.length >= 1);
    const dishOpt = options.find((o) => o.name.includes('鸡排荞麦面'))!;
    assert.ok(dishOpt);
    // Original 0.8 consumedFraction on 200g noodles folded cleanly into 160g base
    assert.equal(dishOpt.ingredients[1].grams.low, 160);
    assert.equal(dishOpt.ingredients[1].consumedFraction, undefined);

    // Scale whole meal 1.25x, and override noodles to 0.5x
    const mat = materializeQuickMeal({
      selectedNames: [dishOpt.name],
      mealScale: 1.25,
      items: [
        { key: '0', base: dishOpt.ingredients[0], scale: 1, included: true },
        { key: '1', base: dishOpt.ingredients[1], scale: 0.5, included: true },
      ],
      customText: '',
      catalog,
    });

    assert.equal(mat.ingredients.length, 2);
    for (const ing of mat.ingredients) {
      // Must pass strict Zod validation (consumedFraction never > 1)
      assert.doesNotThrow(() => ingredientSchema.parse(ing));
    }
    // Chicken: 150g * 1.25 = 187.5g; Noodles: 160g * 1.25 * 0.5 = 100g
    assert.equal(mat.ingredients[0].grams.low, 187.5);
    assert.equal(mat.ingredients[1].grams.low, 100);
    assert.ok(mat.macros && mat.macros.kcal.low > 400);
    assert.match(mat.generatedText, /1\.25x/);
    assert.match(mat.generatedText, /0\.5x/);

    // Save as a new quick-picked meal and verify independence from past records
    const quickRec = store.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'meal',
      occurredAt: '2026-11-25T12:30:00+08:00',
      timezone: 'Asia/Shanghai',
      text: mat.generatedText,
    }).record;
    const savedQuick = store.applyAnalysis(
      quickRec.id,
      { summary: mat.summary, questions: [], assumptions: [], ingredients: mat.ingredients },
      'local',
      quickRec.revision,
      true,
    );
    assert.equal(savedQuick.status, 'ready');
    assert.equal(savedQuick.analysisPending, false);
    const kcalBefore = savedQuick.analysis!.macros!.kcal.low;

    // Revise an older record and ensure savedQuick's macros remain completely unchanged
    const olderId = dishOpt.id.replace(/^dish:/, '');
    const oldMealId = store.commonDishes().find((d) => d.id === olderId)!.latestRecordId;
    const oldMeal = store.record(oldMealId);
    store.revise(oldMeal.id, { text: '完全改成别的一餐' }, oldMeal.revision);
    assert.equal(store.record(savedQuick.id).analysis!.macros!.kcal.low, kcalBefore);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature 2: offline nutrition label parser kJ->kcal, NRV% stripping, decimal fix, and iPhone->Mac food sync', () => {
  // 1. Out-of-order 3-column Vision OCR observations in kJ
  const parsedMilk = parseNutritionLabel({
    observations: [
      { text: '项目', minX: 0.08, topY: 0.12, height: 0.03 },
      { text: '每100毫升(ml)', minX: 0.45, topY: 0.125, height: 0.03 },
      { text: 'NRV%', minX: 0.82, topY: 0.12, height: 0.03 },
      { text: '10%', minX: 0.83, topY: 0.20, height: 0.03 },
      { text: '能量', minX: 0.08, topY: 0.205, height: 0.03 },
      { text: '850千焦(kJ)', minX: 0.46, topY: 0.20, height: 0.03 },
      { text: '蛋白质', minX: 0.08, topY: 0.28, height: 0.03 },
      { text: '3.8g', minX: 0.48, topY: 0.282, height: 0.03 },
      { text: '6%', minX: 0.83, topY: 0.28, height: 0.03 },
      { text: '脂肪', minX: 0.08, topY: 0.36, height: 0.03 },
      { text: '4.2克', minX: 0.48, topY: 0.358, height: 0.03 },
      { text: '7%', minX: 0.83, topY: 0.36, height: 0.03 },
      { text: '反式脂肪', minX: 0.12, topY: 0.42, height: 0.03 },
      { text: '0g', minX: 0.48, topY: 0.42, height: 0.03 },
      { text: '碳水化合物', minX: 0.08, topY: 0.50, height: 0.03 },
      { text: '5.0g', minX: 0.48, topY: 0.502, height: 0.03 },
      { text: '2%', minX: 0.83, topY: 0.50, height: 0.03 },
    ],
  });
  assert.deepEqual(parsedMilk.basis, { quantity: 100, unit: 'ml' });
  assert.equal(parsedMilk.energyKj, 850);
  assert.equal(parsedMilk.kcal, 203.2);
  assert.match(parsedMilk.energyOriginalText ?? '', /850 kJ.*203\.2 kcal/);
  assert.equal(parsedMilk.protein, 3.8);
  assert.equal(parsedMilk.fat, 4.2);
  assert.equal(parsedMilk.carbs, 5);
  // 850 kJ = 203.2 kcal vs Atwater (3.8*4 + 5*4 + 4.2*9 = 73 kcal) -> triggers mismatch warning!
  assert.ok(parsedMilk.crossCheckWarning);

  // 2. Per-serving protein powder with unitless kJ & missed decimal point on per-100g label
  const parsedGlitch = parseNutritionLabel({
    lines: [
      '营养成分表 每100克 NRV%',
      '能量 1670 20%',
      '蛋白质 245g 41%',
      '脂肪 14.0g 23%',
      '碳水化合物 42.5g 14%',
    ],
  });
  assert.equal(parsedGlitch.energyKj, 1670);
  assert.equal(parsedGlitch.kcal, 399.1);
  assert.equal(parsedGlitch.protein, 24.5); // Repaired from 245g -> 24.5g
  assert.ok(parsedGlitch.decimalRepairedWarning);
  assert.equal(parsedGlitch.crossCheckWarning, undefined); // 24.5*4 + 42.5*4 + 14*9 = 394 ≈ 399.1 kcal!

  // 3. Syncing iPhone food manifest into Mac HealthStore
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-feat2-sync-'));
  try {
    const archive = randomUUID();
    const phoneDev = randomUUID();
    const store = new HealthStore(path.join(dir, 'vault'), new FoodCatalog([]), path.join(dir, 'inbox'), false);
    const now = new Date().toISOString();
    const syncedFoods = parseSyncedFoodMemories(
      {
        version: 1,
        archive,
        device: phoneDev,
        updated: now,
        foods: [
          {
            id: randomUUID(),
            kind: 'food',
            text: '明治醇壹牛乳：每份 100ml（能量 72 kcal，蛋白质 3.6 g，碳水 4.9 g，脂肪 4.2 g）',
            startsAt: now,
            updatedAt: now,
            expiresAt: null,
            sourceIds: [randomUUID()], // Unsynced phone record ID must be stripped safely
            active: true,
            confirmed: true,
            food: {
              name: '醇壹牛乳',
              brand: '明治',
              labelBasis: { quantity: 100, unit: 'ml' },
              nutritionSource: 'label',
              perServing: { kcal: 72, protein: 3.6, carbs: 4.9, fat: 4.2 },
            },
          },
        ],
      },
      archive,
      phoneDev,
    );
    assert.equal(syncedFoods.length, 1);
    assert.equal(store.upsertSyncedFoodMemory(syncedFoods[0]), true);
    assert.equal(store.foodPresets().some((f) => f.name === '醇壹牛乳'), true);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature 4: adaptive expenditure calibration smooths water spikes, preserves history, and resets cleanly', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-feat4-cal-'));
  try {
    const catalog = new FoodCatalog(SAMPLE_FOODS);
    const store = new HealthStore(path.join(dir, 'vault'), catalog, path.join(dir, 'inbox'), false);
    const now = new Date('2026-11-29T10:00:00+08:00');
    const today = store.energy.today(now); // 2026-11-29
    const start = addDays(today, -30);

    // Seated male 22yo, 178cm, 70kg -> resting = 10*70 + 6.25*178 - 5*22 + 5 = 1707.5 kcal
    // Seated baseline = 1707.5 * [1.20, 1.35] = [2049, 2305.125], mid ≈ 2177 kcal/day
    store.energy.saveProfile(
      {
        effectiveDate: start,
        age: 22,
        heightCm: 178,
        sex: 'male',
        activity: 'seated',
        strengthMinutes: { low: 60, high: 60 },
        strengthPerWeek: 0,
        runMinutes: 20,
        runPerWeek: 0,
        runPace: 360,
        generalAdult: true,
        usualSteps: 5000,
      },
      now,
    );

    // Initially insufficient data -> eligible === false
    assert.equal(store.energy.calibrationCheck(now).eligible, false);

    // Seed 28 days of complete intake at 2330 kcal/day with stable 70.0kg weight (+1.2kg hotpot water spike on day 25)
    const winStart = addDays(today, -28);
    for (let i = 0; i < 28; i++) {
      const d = addDays(winStart, i);
      if (i % 2 === 0 || i === 25) {
        const kg = i === 25 ? 71.2 : 70.0; // Single-day hotpot water retention spike!
        store.importEnvelope({
          version: 1,
          id: randomUUID(),
          kind: 'body',
          occurredAt: `${d}T08:00:00+08:00`,
          timezone: 'Asia/Shanghai',
          text: '晨起空腹称重',
          body: { weightKg: kg },
        });
      }
      const meal = store.importEnvelope({
        version: 1,
        id: randomUUID(),
        kind: 'meal',
        occurredAt: `${d}T18:30:00+08:00`,
        timezone: 'Asia/Shanghai',
        text: '全天完整三餐',
      }).record;
      store.applyAnalysis(
        meal.id,
        {
          summary: '全天三餐',
          questions: [],
          assumptions: [],
          ingredients: [
            {
              name: '全天标准饮食',
              foodId: null,
              grams: { low: 1000, high: 1000 },
              assumption: '实测',
              nutrition: {
                source: 'label',
                basis: '测试标签',
                per100g: {
                  kcal: { low: 233, high: 233 },
                  protein: { low: 14, high: 14 },
                  carbs: { low: 26, high: 26 },
                  fat: { low: 8, high: 8 },
                },
              },
            },
          ],
        },
        'local',
        meal.revision,
        true,
      );
    }
    // Also log weight on today so today has expenditure
    store.importEnvelope({
      version: 1,
      id: randomUUID(),
      kind: 'body',
      occurredAt: `${today}T08:00:00+08:00`,
      timezone: 'Asia/Shanghai',
      text: '今日体重',
      body: { weightKg: 70.0 },
    });

    const pastDay = addDays(today, -5);
    const pastBefore = mid(store.energy.day(pastDay).expenditure!);
    const todayBefore = mid(store.energy.day(today).expenditure!);

    const check = store.energy.calibrationCheck(now);
    assert.equal(check.eligible, true);
    // Water spike was filtered out by Theil-Sen median slope -> weightDeltaKg === 0
    assert.equal(check.weightDeltaKg, 0);
    // Implied maintenance ≈ 2330 kcal/day, ~150 kcal higher than formula (~2177 kcal/day)
    assert.ok(check.impliedMaintenanceKcal! >= 2320 && check.impliedMaintenanceKcal! <= 2340);
    assert.equal(check.suggestedOffsetKcal, 150);

    // Adopt calibration -> applies from today, historical pastDay stays untouched!
    const adopted = store.energy.applyCalibration(now);
    assert.equal(store.energy.applyCalibration(now).id, adopted.id);
    const pastAfter = mid(store.energy.day(pastDay).expenditure!);
    const todayAfter = mid(store.energy.day(today).expenditure!);
    assert.equal(pastAfter, pastBefore);
    assert.equal(Math.round(todayAfter - todayBefore), 150);

    // Re-checking calibration after adoption must compare against formulaExpenditure (no double-counting!)
    const recheck = store.energy.calibrationCheck(new Date(+now + 5000));
    assert.equal(recheck.suggestedOffsetKcal, 150);
    assert.equal(recheck.activeCalibration?.offsetKcal, 150);

    // Resetting calibration on the same day restores pure formula expenditure on today
    store.energy.resetCalibration(new Date(+now + 10000));
    assert.equal(Math.round(mid(store.energy.day(today).expenditure!)), Math.round(todayBefore));
    assert.equal(store.energy.calibrationCheck(new Date(+now + 15000)).activeCalibration, null);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quick selection matches active profile dishes, including unavailable recipes, and counts each saved meal once', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-meal-list-'));
  const catalog = new FoodCatalog(SAMPLE_FOODS);
  const store = new HealthStore(path.join(dir, 'vault'), catalog, path.join(dir, 'inbox'));
  t.after(() => { store.close(); rmSync(dir, {recursive:true,force:true}); });
  const chicken = {name:'鸡肉',foodId:101,grams:{low:100,high:100},assumption:'合成样本'};
  for (const [i, name] of ['青椒鸡饭','青椒鸡饭','青椒鸡饭','番茄面','番茄面','停用的盒饭','一次点的便当','蛋白粉30g'].entries()) {
    const r = store.importEnvelope({version:1,id:'profile-meal-'+i,kind:'meal',occurredAt:new Date(Date.UTC(2026,8,i+1,5)).toISOString(),
      timezone:'Asia/Shanghai',text:name}).record;
    store.applyAnalysis(r.id,{summary:name,ingredients:[chicken]},'local',r.revision,true);
  }
  store.saveDish({name:'停用的盒饭',recordIds:['profile-meal-5'],active:false});
  const dishes=store.commonDishes(), records=store.records();
  const options=buildQuickMealOptions({records,dishes,catalog});
  assert.deepEqual(options.map(o=>o.name),['青椒鸡饭','番茄面']);
  assert.deepEqual(options.map(o=>o.count),[3,2]);
  assert.deepEqual(buildQuickMealOptions({records,dishes:[],catalog}),[]);
  const missing=buildQuickMealOptions({records:[],dishes,catalog:new FoodCatalog([])});
  assert.deepEqual(missing.map(o=>o.name),options.map(o=>o.name));
  assert.ok(missing.every(o=>!o.macros));
  const serving = { quantity:1, unit:'serving' };
  for (const [name,active] of [['复合维生素',true],['鸡肉',true],['停用补剂',false]] as const) {
    store.saveMemory({kind:'food',text:name,active,confirmed:true,startsAt:'2020-01-01T00:00:00Z',expiresAt:null,
      sourceIds:[],food:{name,labelBasis:serving,perServing:{kcal:0,protein:0,carbs:0,fat:0}}});
  }
  const withFoods=buildQuickMealOptions({records,dishes,catalog,memories:store.memories()});
  assert.deepEqual(withFoods.map(o=>o.name),['青椒鸡饭','番茄面','复合维生素']);
  assert.deepEqual(withFoods[2].macros?.kcal,{low:0,high:0});
  assert.equal(withFoods[2].serving,'1份');
  const [first,second]=options.map(o=>pickQuickMeal(o.id,o.name,o.ingredients));
  first.scale=0.75; second.scale=1.5;
  const saved=materializePicks([first,second],1,catalog);
  assert.deepEqual(saved.ingredients.map(i=>i.grams.low),[75,150]);
  assert.match(saved.generatedText,/青椒鸡饭.*番茄面/);
  assert.equal(options[0].ingredients[0].grams.low,100);
  const combined=store.importEnvelope({version:1,id:randomUUID(),kind:'meal',text:saved.generatedText,
    occurredAt:'2026-10-01T12:00:00+08:00',timezone:'Asia/Shanghai'}).record;
  store.applyAnalysis(combined.id,{summary:saved.summary,ingredients:[...saved.ingredients,saved.ingredients[0]]},'local',combined.revision,true);
  const updated=buildQuickMealOptions({records:store.records(),dishes:store.commonDishes(),catalog});
  assert.deepEqual(updated.map(o=>o.count),[4,3]);
});
