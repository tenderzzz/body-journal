import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PhoneJournalModel, stamp, type JournalBridge } from '../src/mobile/journal';
import { PhoneAnalysis, healthRecord } from '../src/mobile/analysis';
import { PhoneAnalysisQueue } from '../src/mobile/analysis-queue';
import { normalizeTemplateIngredient, pickQuickMeal, materializePicks } from '../src/shared/quick-meals';
import { exchangeVersions } from '../src/shared/device-version';
import { addDays } from '../src/shared/energy';
import { EMPTY_RULES } from '../src/shared/exercises';
import { localInsights } from '../src/mobile/local-insights';
import { detailOf } from '../src/shared/record-detail';
import { heads, type PhoneRecord } from '../src/shared/device-sync';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { MobileModels, PhoneModelNetworkError, TargetChanged } from '../src/mobile/models';
import { exchange } from '../src/shared/device-exchange';
import { migrationPreview, confirmMigration, PersonalSync } from '../electron/core/personal-library';
import { pullLibrary, validateLibrary } from '../src/shared/personal-library';
import { buildInsights } from '../electron/core/phone-insights';
const data = JSON.parse(readFileSync(new URL('../data/foods.json', import.meta.url), 'utf8'));
const rice = {
  name: '白米饭（熟）',
  foodId: 168878,
  grams: { low: 200, high: 200 },
  assumption: '给出的熟重',
};
const now = new Date(),
  at = now.toISOString();
const allowedPersonalKeys=readFileSync(new URL('../ios/App/App/JournalPlugin.swift',import.meta.url),'utf8')
  .split('\n').find(line=>line.includes('contains(name)') && line.includes('"lastSync"'))!;
function rig(archive: string, device = randomUUID()) {
  const rows = new Map<string, string>(),
    settings = new Map<string, string>();
  const bridge: JournalBridge = {
    async request<T>(v: Record<string, unknown>) {
      const id = String(v.id),
        key = String(v.name);
      if(v.method==='personalGet'||v.method==='personalSet')
        assert.ok(allowedPersonalKeys.includes(JSON.stringify(key)),'Unsupported iOS storage key: '+key);
      const handle = () => {
        switch (v.method) {
          case 'identity':
            return { archive, device, enabled: true };
          case 'rows':
            return { rows: [...rows.values()] };
          case 'row':
            return { doc: rows.get(id) ?? null };
          case 'save': {
            assert.equal(v.previous, JSON.parse(rows.get(id) ?? '{"revision":0}').revision);
            rows.set(id, String(v.doc));
            return {};
          }
          case 'personalGet':
            return { doc: settings.get(key) ?? null };
          case 'personalSet':
            settings.set(key, String(v.doc));
            return {};
          case 'preview':
            return { url: 'data:image/png;base64,fixture' };
          case 'personalBackup':
            return {};
          default:
            throw Error(String(v.method));
        }
      };
      return handle() as T;
    },
  };
  return { phone: new PhoneJournalModel(bridge), device, archive, settings };
}
function record(text = '一碗熟米饭 200 g', kind: PhoneRecord['kind'] = 'meal'): PhoneRecord {
  const r: PhoneRecord = {
    id: randomUUID(),
    kind,
    text,
    occurredAt: at,
    timezone: 'Asia/Shanghai',
    deleted: false,
    portions: [],
    photos: [],
  };
  return { ...r, detail: detailOf(healthRecord(r)) };
}
const response = (value: unknown) => ({
  provider: 'chatgpt' as const,
  model: 'fixture',
  input: 12,
  output: 10,
  text: JSON.stringify(value),
});
const output = { summary: '熟米饭', ingredients: [rice], questions: [], assumptions: [] };
test('quick dish refinement retries the same saved meal with its note and selected photo, including 0.9.5 records', async () => {
  for (const legacy of [false, true]) {
    const { phone } = rig(randomUUID());
    const dishId = 'dish:' + randomUUID();
    const r = record('食堂午餐\n今天米饭比平时少');
    r.photos = [{ hash: 'a'.repeat(64), bytes: 100, mime: 'image/jpeg' }];
    let offline = true;
    const service = new PhoneAnalysis(phone, { async infer(_: string, prompt: string, images: string[]) {
      const { record: input } = JSON.parse(prompt);
      assert.equal(input.text, r.text);
      assert.deepEqual(images, ['data:image/png;base64,fixture']);
      assert.equal(input.previousIngredients[0].grams.low, 200);
      assert.ok(!input.previousIngredients[0].userCorrected);
      if (offline) throw Error('模拟连接失败');
      return response({ ...output, ingredients: [{ ...rice, grams: { low: 100, high: 100 } }] });
    }});
    const picked = materializePicks([pickQuickMeal(dishId, '食堂午餐', [normalizeTemplateIngredient(rice)])], 1, new FoodCatalog(data.foods));
    const initial = await service.buildLocalMeal(r, picked.ingredients);
    if (legacy) {
      const a = initial.detail!.analysis!;
      a.at = initial.detail!.createdAt;
      a.assumptions = ['录入时直接选用常吃模板或标签并确认分量，独立保存本餐营养。'];
      a.ingredients![0] = { ...a.ingredients![0], userCorrected: true, portionSource: 'reported' };
      initial.portions = [{ name: rice.name, amount: rice.grams, unit: 'g' }];
    }
    const saved = await phone.save(initial, null, [0]);
    const persisted = await phone.row(r.id);
    await assert.rejects(service.analyze(saved, [0]), /模拟连接失败/);
    assert.deepEqual(await phone.row(r.id), persisted);
    offline = false;
    const refined = (await service.analyze(saved, [0])).record;
    assert.equal(refined.detail!.analysis!.ingredients![0].grams.low, 100);
    assert.equal(refined.detail!.analysis!.ingredients![0].quickMealSourceId, dishId);
    assert.deepEqual(refined.portions, []);
    assert.equal(refined.detail!.analysis!.macros!.kcal.low, initial.detail!.analysis!.macros!.kcal.low / 2);
    assert.equal((await phone.rows()).length, 1);
  }
});
const target = () => ({ provider: 'deepseek' as const, model: 'deepseek-flash', account: 'fixture' });
test('phone queue accepts more work while running, deduplicates, isolates failure and respects edits', async () => {
  const { phone } = rig(randomUUID());
  const rows = await Promise.all(['甲', '乙', '丙', '丁'].map((s) => phone.save(record(s), null)));
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const queue = new PhoneAnalysisQueue(phone, { target, async analyze(row, photos) {
    calls.push(row.record.text); assert.deepEqual(photos, []);
    if (row.record.text === '甲') await gate;
    if (row.record.text === '乙') throw Error('模拟服务错误');
    return row;
  } });
  const select = (row: typeof rows[number]) => ({ row, photos: [] });
  queue.setActive(true);
  await queue.enqueue(rows.slice(0, 2).map(select));
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, ['甲']);
  await queue.enqueue([rows[0], rows[1], rows[2], rows[3]].map(select));
  await phone.save({ ...rows[2].record, text: '已修改' }, stamp(rows[2]));
  release();
  await queue.whenIdle();
  assert.deepEqual(calls, ['甲', '乙', '丁']);
  assert.deepEqual(queue.snapshot().jobs.map((j) => j.state), ['done', 'failed', 'failed', 'done']);
  assert.match(queue.snapshot().jobs[2].message!, /修改/);
});
test('a failed model connection holds the next meal and retry retains the selected photo', async () => {
  const { phone } = rig(randomUUID());
  const r = record();
  r.photos = ['1','2'].map(id => ({ hash:id.repeat(64), bytes:100, mime:'image/jpeg' }));
  const first = await phone.save(r, null), second = await phone.save(record(), null);
  let connected = false;
  const queue = new PhoneAnalysisQueue(phone, { target, async analyze(row, photos) {
    if (row.record.id === first.record.id) assert.deepEqual(photos,[1]);
    if (!connected) throw new PhoneModelNetworkError('安全连接失败');
    return row;
  } });
  queue.setActive(true);
  await queue.enqueue([{row:first, photos:[1]}, {row:second, photos:[]}]);
  await queue.whenIdle();
  assert.deepEqual(queue.snapshot().jobs.map(job => job.state), ['failed', 'waiting']);
  assert.deepEqual(queue.snapshot().jobs[0].photos,[r.photos[1].hash]);
  connected = true;
  await queue.enqueue([{row:first, photos:[1]}]);
  await queue.whenIdle();
  assert.deepEqual(queue.snapshot().jobs.map(job => job.state), ['done', 'done']);
});
test('refining a quick meal respects an adjusted serving, a later manual edit and an omitted confirmed item', async () => {
  const { phone } = rig(randomUUID());
  const service = new PhoneAnalysis(phone, { async infer() {
    return response({ ...output, ingredients: [{ ...rice, grams:{low:60,high:60} }] });
  } });
  const pick = pickQuickMeal('dish:fixture', '套餐', [
    normalizeTemplateIngredient(rice), normalizeTemplateIngredient({...rice, name:'另一份配菜'}),
  ]);
  pick.items[1].scale = 0.5;
  const meal = materializePicks([pick], 1, new FoodCatalog(data.foods));
  const first = await phone.save(await service.buildLocalMeal(record(), meal.ingredients), null);
  assert.deepEqual(first.record.portions.map(p => p.name), ['另一份配菜']);
  const edited = await service.correct(first, {food:0, fraction:0.5});
  const refined = (await service.analyze(edited, [])).record;
  assert.deepEqual(refined.detail!.analysis!.ingredients!.map(i => [i.name,i.grams.low,i.consumedFraction?.low]), [
    [rice.name,200,0.5], ['另一份配菜',100,undefined],
  ]);
  assert.equal(refined.portions.length, 2);
});
test('reopening a phone queue resumes waiting work and leaves an interrupted request for explicit retry', async () => {
  const { phone } = rig(randomUUID());
  const a = await phone.save(record('甲'), null), b = await phone.save(record('乙'), null);
  const first = new PhoneAnalysisQueue(phone, { target, async analyze(row) { return row; }});
  await first.enqueue([{row:a,photos:[]},{row:b,photos:[]}]);
  const jobs = first.snapshot().jobs.map((j, i) => i === 0 ? {...j, state:'running' as const} : j);
  await phone.saveAnalysisQueue(jobs);
  const calls: string[] = [];
  const reopened = new PhoneAnalysisQueue(phone, { target, async analyze(row) { calls.push(row.record.text); return row; } });
  reopened.setActive(true);
  await reopened.start();
  await reopened.whenIdle();
  assert.deepEqual(calls, ['乙']);
  assert.equal(reopened.snapshot().jobs[0].state,'failed');
  await reopened.enqueue([{row:a,photos:[]}]); await reopened.whenIdle();
  assert.deepEqual(calls,['乙','甲']);
});
function remote() {
  const files = new Map<string, string>();
  return {
    files,
    folder: {
      list: async () => [...files.keys()],
      read: async (n: string) => {
        if (!files.has(n)) throw Error('not arrived');
        return files.get(n)!;
      },
      write: async (n: string, text: string) => {
        files.set(n, text);
      },
      photo: async () => {},
    },
  };
}
test('offline phone portion updates daily energy and round-trips the saved meal, late response, followup and training', async (t) => {
  const archive = randomUUID(),
    p = rig(archive),
    r = record(),
    first = await p.phone.save(r, null);
  let calls = 0;
  let finish!: (v: ReturnType<typeof response>) => void;
  const service = new PhoneAnalysis(p.phone, {
    infer: async () => {
      calls++;
      return new Promise<ReturnType<typeof response>>((done) => (finish = done));
    },
  } as unknown as MobileModels);
  const analyzed = service.analyze(first, []);
  assert.equal(service.analyze(first, []), analyzed);
  await new Promise((done) => setImmediate(done));
  finish(response(output));
  const full = await analyzed;
  const energy = full.record.detail!.analysis!.macros!.kcal.low;
  assert.ok(energy > 150);
  const half = await service.correct(full, { food: 0, fraction: 0.5 });
  assert.ok(Math.abs(half.record.detail!.analysis!.macros!.kcal.low * 2 - energy) <= 1);
  const view = localInsights([half], null, null, { archive, device: p.device, enabled: true }, now)!;
  assert.equal(
    view.days.find((d) => d.date === view.manifest.today)?.intake?.low,
    half.record.detail!.analysis!.macros!.kcal.low,
  );
  assert.equal(calls, 1);
  const { folder } = remote(),
    tmp = mkdtempSync(path.join(tmpdir(), 'bodyjournal-personal-test-'));
  const mac = new HealthStore(tmp, new FoodCatalog(data.foods), path.join(tmp, 'inbox'), false);
  t.after(() => {
    mac.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  const macId = { archive, device: mac.deviceRecords.device };
  mac.deviceRecords.bind(archive);
  await exchange(p, p.phone, folder);
  assert.deepEqual((await exchange(macId, mac.deviceRecords, folder)).issues, []);
  const saved = mac.record(r.id);
  assert.equal(mac.records().length, 1);
  assert.deepEqual(saved.analysis?.macros, half.record.detail!.analysis!.macros);
  assert.equal(saved.analysisPending, false);
  const restored = new PhoneJournalModel((p.phone as unknown as { bridge: JournalBridge }).bridge);
  assert.equal(
    (await restored.rows())[0].record.detail?.analysis?.ingredients?.[0].consumedFraction?.low,
    0.5,
  );
  const late = service.analyze(half, []);
  await new Promise((done) => setImmediate(done));
  const follow = await service.followup(half, '这餐只有半碗');
  finish(response(output));
  await assert.rejects(late, /历史/);
  assert.equal((await p.phone.attempts()).length, 1);
  assert.equal((await p.phone.rows())[0].record.detail?.followups[0].answer, '这餐只有半碗');
  const training = await p.phone.save(record('杠铃深蹲 40kg 3组 每组8次', 'training'), null);
  const tr = service.analyze(training, []);
  await new Promise((done) => setImmediate(done));
  finish(
    response({
      summary: '训练',
      sets: [{ exercise: '杠铃深蹲', kg: 40, reps: 8, sets: 3, loadBasis: 'total', confirmed: true }],
    }),
  );
  const result = await tr,
    sets = result.record.detail!.analysis!.sets!;
  const fixed = await service.correct(result, {
    sets: sets.map((s) => ({ ...s, reps: 6, loadBasis: 'total', basisSource: 'manual' })),
  });
  assert.equal(fixed.record.detail?.analysis?.sets?.[0].basisSource, 'manual');
  await exchange(p, p.phone, folder);
  await exchange(macId, mac.deviceRecords, folder);
  assert.deepEqual(
    mac.record(training.record.id).analysis?.sets,
    JSON.parse(JSON.stringify(fixed.record.detail?.analysis?.sets)),
  );
  assert.equal(mac.record(r.id).followups?.at(-1)?.answer, follow.record.detail?.followups.at(-1)?.answer);
  const prior = mac.record(r.id);
  mac.applyAnalysis(
    r.id,
    {
      ...prior.analysis,
      ingredients: prior.analysis!.ingredients!.map((i) => ({
        ...i,
        consumedFraction: { low: 1, high: 1 },
      })),
    },
    'local',
    prior.revision,
    true,
  );
  await exchange(macId, mac.deviceRecords, folder);
  await exchange(p, p.phone, folder);
  assert.equal(
    (await p.phone.rows()).find((x) => x.record.id === r.id)?.record.detail?.analysis?.ingredients?.[0]
      .consumedFraction?.low,
    1,
  );
  const copy = await p.phone.save(record('和上次一样，米饭半份'), null),
    job = service.analyze(copy, []);
  await new Promise((done) => setImmediate(done));
  finish(response({ copyFromRecordId: r.id }));
  const copied = await job;
  assert.equal(copied.record.detail?.analysis?.copiedFrom?.recordId, r.id);
  assert.equal(copied.record.detail?.analysis?.ingredients?.[0].consumedFraction?.low, 0.5);
});
test('migration requires two local backups and consent, chunks recover after interruption and a clean phone matches Mac energy', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'bodyjournal-library-test-'));
  const store = new HealthStore(root, new FoodCatalog(data.foods), path.join(root, 'inbox'), false);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const archive = randomUUID(),
    pc = { archive, device: store.deviceRecords.device };
  store.deviceRecords.bind(archive);
  const r = store.importEnvelope({
    version: 1,
    id: randomUUID(),
    kind: 'meal',
    text: '熟米饭 200g',
    timezone: 'Asia/Shanghai',
    occurredAt: at,
  }).record;
  store.applyAnalysis(r.id, output, 'chatgpt', r.revision);
  const { files, folder } = remote(),
    service = new PersonalSync(store),
    fresh = rig(archive);
  await service.exchange(pc, folder, []);
  assert.equal(files.size, 0);
  const preview = migrationPreview(store);
  assert.equal(preview.records, 1);
  assert.equal(preview.analyses, 1);
  assert.throws(() => confirmMigration(store, randomUUID()));
  confirmMigration(store, preview.ticket);
  await assert.rejects(service.exchange(pc, folder, []), /iPhone/);
  assert.equal(files.size, 0);
  files.set(
    'ready-' + fresh.device,
    JSON.stringify({ version: 1, device: fresh.device, archive, role: 'iphone', backup: true }),
  );
  await service.exchange(pc, folder, [...files.keys()]);
  await exchange(pc, store.deviceRecords, folder);
  const last = await pullLibrary(archive, folder, [...files.keys()]);
  assert.ok(last);
  const packet = 'part-' + last.manifest.parts[0],
    part = files.get(packet)!;
  files.delete(packet);
  await assert.rejects(pullLibrary(archive, folder, [...files.keys()]));
  files.set(packet, part);
  const again = (await pullLibrary(archive, folder, [...files.keys()]))!;
  assert.equal(createHash('sha256').update(again.text).digest('hex'), again.manifest.hash);
  const lib = validateLibrary(JSON.parse(again.text));
  assert.ok(lib.revisions.length);
  await exchange(fresh, fresh.phone, folder);
  const rows = await fresh.phone.rows();
  assert.equal(rows.length, 1);
  assert.equal(heads(rows[0].replica!)[0].record.id, r.id);
  const phone = localInsights(rows, lib, null, { ...fresh, enabled: true }, now)!;
  assert.deepEqual(phone.days, [...buildInsights(store, now).months.values()].flat());
  const replacement = new HealthStore(path.join(root, 'replacement'), new FoodCatalog(data.foods), path.join(root, 'other-inbox'));
  t.after(() => replacement.close());
  assert.equal(replacement.getSettings().goals.goal, '');
  assert.deepEqual(replacement.memories(), []);
  replacement.migrateMemoryTopics();
  replacement.deviceRecords.bind(archive);
  replacement.setConfig('personalRestoreReader', true);
  const other = { archive, device: replacement.deviceRecords.device };
  const filesOnDisk = [...files.keys()];
  const receivingStore = replacement.deviceRecords.forExchange(filesOnDisk);
  await exchange(other, receivingStore, folder, filesOnDisk);
  await new PersonalSync(replacement).exchange(other, folder, filesOnDisk);
  const revisionHistory = (s: HealthStore) =>
    s.db.prepare('SELECT entity,id,at,doc FROM revisions ORDER BY seq').all()
      .map((r) => ({ ...r, doc: JSON.parse(String(r.doc)) }));
  assert.deepEqual(revisionHistory(replacement), revisionHistory(store));
  assert.equal(replacement.record(r.id).revision, store.record(r.id).revision);
  assert.equal(replacement.record(r.id).updatedAt, store.record(r.id).updatedAt);
  assert.deepEqual(replacement.memories().map((m) => m.id).sort(), store.memories().map((m) => m.id).sort());
});

test('phone rejects an empty refinement without replacing a saved quick meal or its macros', async () => {
  const { phone } = rig(randomUUID());
  const service = new PhoneAnalysis(phone, { async infer() { return response({ ...output, ingredients: [] }); } });
  const picked = pickQuickMeal('dish:rice', '米饭', [normalizeTemplateIngredient(rice)]);
  picked.scale = 0.5;
  const quick = materializePicks([picked], 1, new FoodCatalog(data.foods));
  const saved = await phone.save(await service.buildLocalMeal(record(), quick.ingredients), null);
  const before = await phone.row(saved.record.id);
  await assert.rejects(service.analyze(saved, []), /食材/);
  assert.deepEqual(await phone.row(saved.record.id), before);
});

test('changing a profile while a library part is uploading schedules the newer snapshot and then settles', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'bj-publish-'));
  const store = new HealthStore(path.join(root, 'vault'), new FoodCatalog([]), path.join(root, 'inbox'), false);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const id = { device: randomUUID(), archive: randomUUID() }, { folder } = remote();
  store.deviceRecords.bind(id.archive);
  store.setConfig('personalLibraryEnabled', true);
  store.setConfig('personalMigrationConfirmed', true);
  const sync = new PersonalSync(store);
  const write = folder.write;
  let changed = false, manifests = 0;
  folder.write = async (name, value) => {
    if (name.startsWith('part-') && !changed) {
      changed = true;
      const current = store.getSettings();
      store.setSettings({ ...current, goals: { ...current.goals, goal: '上传过程中修改的目标' } });
    }
    if (name.startsWith('library-')) manifests++;
    await write(name, value);
  };
  const exchangeOnce = async () => sync.exchange(id, folder, await folder.list());
  assert.ok(await exchangeOnce());
  await exchangeOnce();
  const latest = await pullLibrary(id.archive, folder, await folder.list());
  assert.equal(JSON.parse(latest!.text).goals.goal, '上传过程中修改的目标');
  assert.ok(!(await exchangeOnce()));
  assert.equal(manifests, 2);
});

test('in-place completion of a streaming reply during publication is sent even when row counts are unchanged', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'bj-reply-'));
  const store = new HealthStore(path.join(root, 'vault'), new FoodCatalog([]), path.join(root, 'inbox'), false);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const id = { device: randomUUID(), archive: randomUUID() }, { folder } = remote();
  store.deviceRecords.bind(id.archive);
  store.setConfig('personalLibraryEnabled', true);
  store.setConfig('personalMigrationConfirmed', true);
  const message = { id: randomUUID(), role: 'assistant' as const, text: '', createdAt: at,
    status: 'streaming' as const, sources: [], stale: false, provider: 'gemini' };
  store.putMessage(message);
  const sync = new PersonalSync(store);
  const write = folder.write;
  let edited = false;
  folder.write = async (name, value) => {
    await write(name, value);
    if (!edited && name.startsWith('library-')) {
      edited = true;
      store.putMessage({ ...message, status: 'complete', text: '回复已生成' });
    }
  };
  assert.ok(await sync.exchange(id, folder, await folder.list()));
  assert.ok(!(await sync.exchange(id, folder, await folder.list())));
  const current = await pullLibrary(id.archive, folder, await folder.list());
  assert.equal(JSON.parse(current!.text).messages[0].text, '回复已生成');
});

test('a restored queue cannot send text or selected images to a different service without consent', async () => {
  const { phone } = rig(randomUUID());
  const r = record('合成午餐');
  r.photos = ['1','2'].map(id => ({hash:id.repeat(64), bytes:100, mime:'image/jpeg'}));
  const row = await phone.save(r, null);
  const requests: Record<string, unknown>[] = [];
  const models = new MobileModels({ async call<T>(method: string, args: Record<string, unknown> = {}) {
    if (method === 'modelRead') return {value:'fixture-secret'} as T;
    assert.equal(method, 'modelFetch');
    requests.push(args);
    const chunk = {candidates:[{content:{parts:[{text:JSON.stringify(output)}]},finishReason:'STOP'}]};
    return {status:200, body:'data: ' + JSON.stringify(chunk) + '\n\n'} as T;
  }});
  const prefs: ReturnType<MobileModels['settings']> = {
    provider:'deepseek', model:'', geminiModel:'gemini-flash-latest', models:[], geminiModels:[], usage:{}, tests:{},
  };
  models.settings = () => prefs;
  models.configure = patch => { Object.assign(prefs,patch); };
  const service = new PhoneAnalysis(phone,models);
  const offline = new PhoneAnalysisQueue(phone, service);
  await offline.enqueue([{row, photos:[1]}]);
  assert.doesNotMatch(JSON.stringify(await phone.analysisQueue()), /fixture-secret|合成午餐/);
  models.configure({provider:'gemini'});
  const reopened = new PhoneAnalysisQueue(phone,service);
  reopened.setActive(true);
  await reopened.start();
  await reopened.whenIdle();
  const job = reopened.snapshot().jobs[0];
  assert.equal(job.state,'confirm');
  await assert.rejects(reopened.enqueue([{row,photos:[1]}]), TargetChanged);
  const stale = models.target();
  models.configure({geminiModel:'gemini-flash-other'});
  await assert.rejects(reopened.confirm(job,stale),TargetChanged);
  assert.equal(requests.length,0);
  await reopened.confirm(job,models.target());
  await reopened.whenIdle();
  assert.equal(requests.length,1);
  assert.equal(requests[0].route,'gemini');
  assert.equal(requests[0].model,'gemini-flash-other');
  assert.match(String(requests[0].body),/合成午餐/);
  assert.equal(String(requests[0].body).match(/fixture/g)?.length,1);
  assert.equal(reopened.snapshot().jobs[0].state,'done');
});

test('pre-upgrade jobs, account changes and retries keep their photo choices and require approval', async () => {
  const {phone} = rig(randomUUID());
  const r = record('文字即可');
  r.photos = [{hash:'1'.repeat(64), bytes:100, mime:'image/jpeg'}];
  const row = await phone.save(r,null);
  let current = target();
  const calls: number[][] = [];
  const service = {target:()=>current, async analyze(saved:typeof row, photos:number[]) {
    calls.push(photos);
    if (calls.length === 1) throw Error('模拟分析失败');
    return saved;
  }};
  const offline = new PhoneAnalysisQueue(phone, service);
  await offline.enqueue([{row,photos:[]}]);
  await phone.saveAnalysisQueue(offline.snapshot().jobs.map(({target:_, ...old})=>old));
  const reopened = new PhoneAnalysisQueue(phone,service);
  reopened.setActive(true);
  await reopened.start();
  await reopened.whenIdle();
  assert.equal(reopened.snapshot().jobs[0].state,'confirm');
  assert.equal(calls.length,0);
  await reopened.confirm(reopened.snapshot().jobs[0],current);
  await reopened.whenIdle();
  assert.equal(reopened.snapshot().jobs[0].state,'failed');
  current = {...current,account:'new-account'};
  await assert.rejects(reopened.enqueue([{row,photos:[]}]),TargetChanged);
  assert.equal(calls.length,1);
  await reopened.confirm(reopened.snapshot().jobs[0],current);
  await reopened.whenIdle();
  assert.deepEqual(calls,[[],[]]);
});

test('model transport checks the credential generation after reading a key and before a TLS retry', async () => {
  for (const phase of ['replace','read','retry']) {
    let calls = 0;
    const models = new MobileModels({async call<T>(method:string) {
      if (method === 'modelWrite') return {} as T;
      if (method === 'modelRead') {
        if (phase === 'read') await models.key('replacement');
        return {value:'fake'} as T;
      }
      assert.equal(method,'modelFetch');
      calls++;
      models.configure({provider:'gemini'});
      throw Object.assign(Error('unsent'),{code:'MODEL_TLS_UNSENT'});
    }});
    const prefs: ReturnType<MobileModels['settings']> = {
      provider:'deepseek',model:'',geminiModel:'',models:[],geminiModels:[],usage:{},tests:{},
    };
    models.settings=()=>prefs;
    models.configure=patch=>{Object.assign(prefs,patch);};
    const expected = models.target();
    if (phase==='replace') await models.key('replacement');
    await assert.rejects(models.infer('测试','不外发',[],expected),TargetChanged);
    assert.equal(calls,phase==='retry'?1:0);
    assert.doesNotMatch(JSON.stringify(prefs),/replacement/);
  }
});

test('complete history drops obsolete cached days even outside 90 days, with edits, moves and restores', async () => {
  const {phone,archive,device} = rig(randomUUID());
  const id = {archive,device,enabled:true};
  const lib = {timezone:'Asia/Shanghai',rules:EMPTY_RULES,energy:{profiles:[],targets:[],days:[],proposals:[]}};
  const date = '2026-11-30';
  const time = new Date(date+'T14:00:00+08:00');
  const dates = [20,89,90,120].map(n=>addDays(date,-n));
  const rows = await Promise.all(dates.map(d=>phone.save({
    ...record('合成体重','body'), occurredAt:d+'T08:00:00+08:00',body:{weightKg:71},
  },null)));
  const cache = localInsights(rows,lib,null,id,time)!;
  const value = (view:typeof cache, day:string)=>view.days.find(v=>v.date===day)?.weight ?? null;
  for (const d of dates) assert.equal(value(cache,d),71);
  const removed = await Promise.all(rows.map(row=>phone.save({...row.record,deleted:true},stamp(row))));
  const deleted = localInsights(removed,lib,cache,id,time)!;
  const purged = localInsights([],lib,cache,id,time)!;
  for (const d of dates) {
    assert.equal(value(deleted,d),null);
    assert.equal(value(purged,d),null);
  }
  const restored = await phone.save({...removed[3].record,deleted:false},stamp(removed[3]));
  assert.equal(value(localInsights([restored],lib,cache,id,time)!,dates[3]),71);
  const movedDate = addDays(date,-121);
  const moved = await phone.save({...restored.record,occurredAt:movedDate+'T08:00:00+08:00'},stamp(restored));
  for (const archiveData of [lib,null]) {
    const partial = localInsights([moved],archiveData,cache,{...id,incomplete:true},time)!;
    assert.equal(value(partial,dates[3]),null);
    assert.equal(value(partial,movedDate),71);
    assert.equal(value(partial,dates[2]),71);
    const empty = localInsights([],archiveData,cache,{...id,incomplete:true,invalidatedDays:[dates[3]]},time)!;
    assert.equal(value(empty,dates[3]),null);
    assert.equal(value(empty,dates[2]),71);
  }
  const other = await phone.save({...restored.record,id:randomUUID(),body:{weightKg:72}},null);
  assert.equal(value(localInsights([other,moved],lib,cache,id,time)!,dates[3]),72);
});

test('encrypted sync reports the latest peer build, ignores other archives and tolerates missing peer files', async () => {
  const {folder,files}=remote(), archive=randomUUID();
  const mac = {archive,device:randomUUID(),platform:'mac' as const, version:'0.9.9'};
  const mobile = {archive,device:randomUUID(),platform:'iphone' as const,version:'0.9.9',build:'14'};
  const first=await exchangeVersions(mac,folder,[],{},now);
  assert.equal(first.peer,undefined);
  const phone=await exchangeVersions(mobile,folder,await folder.list(),{},now);
  assert.deepEqual(phone.peer,first.sent);
  const second=await exchangeVersions(mac,folder,await folder.list(),first,now);
  assert.equal(second.peer?.build,'14');
  assert.equal(second.sent,first.sent);
  const names=await folder.list();
  files.delete('build-'+mobile.device);
  assert.deepEqual((await exchangeVersions(mac,folder,names,second,now)).peer,second.peer);
  files.set('build-'+mobile.device,JSON.stringify({...phone.sent,archive:randomUUID()}));
  assert.equal((await exchangeVersions(mac,folder,names,first,now)).peer,undefined);
  const next=await exchangeVersions({...mobile,build:'15'},folder,names,phone,new Date(+now+1000));
  assert.equal(next.sent?.build,'15');
  files.set('build-'+mobile.device,JSON.stringify(phone.sent));
  assert.equal((await exchangeVersions(mac,folder,names,{peer:next.sent},now)).peer?.build,'15');
});

test('offline phone swim estimates and explicit corrections survive reanalysis and two-way sync', async (t) => {
  const archive = randomUUID(), p = rig(archive);
  const date = '2026-10-10', occurredAt = date+'T16:00:00+08:00';
  const source = await p.phone.save({...record('仰泳总时长80分钟，轻松', 'training'), occurredAt}, null);
  const body = await p.phone.save({...record('合成体重','body'),occurredAt:date+'T08:00:00+08:00',body:{weightKg:75}},null);
  const service = new PhoneAnalysis(p.phone, {async infer() {
    return response({summary:'合成游泳',questions:[],assumptions:[],
      run:{activity:'swimming',elapsedMinutes:80,completion:'completed'}});
  }} as unknown as MobileModels);
  const original = await service.analyze(source, []);
  const profile = {id:'test',createdAt:occurredAt,effectiveDate:date,age:28,heightCm:176,sex:'male' as const,
    activity:'seated' as const,strengthMinutes:{low:30,high:60},strengthPerWeek:2,runMinutes:30,runPerWeek:1,
    runPace:360,generalAdult:true,usualSteps:3000};
  const lib = {timezone:'Asia/Shanghai',rules:EMPTY_RULES,energy:{profiles:[profile],targets:[],days:[],proposals:[]}};
  const workout = (row: typeof source) => localInsights([row,body],lib,null,
    {archive,device:p.device,enabled:true},new Date(occurredAt))!.swims![date][0];
  assert.match(workout(original).basis,/仰泳 · 休闲 4.8 MET.*40–60 分钟/);
  await assert.rejects(service.correctSwim(original,{minutes:90}), /实际游动/);
  await assert.rejects(service.correctSwim(original,{activeKcal:300,totalKcal:200}), /活动热量/);
  const fixed = await service.correctSwim(original,{minutes:36,swimStroke:'breaststroke',effort:'高强度'});
  assert.equal(workout(fixed).assumed,false);
  assert.match(workout(fixed).basis,/蛙泳.*10.3 MET.*实际游动 36/);
  assert.equal(fixed.record.text,original.record.text);
  await assert.rejects(service.correctSwim(original,{minutes:25}));
  const analyzed = await service.analyze(fixed, []);
  assert.deepEqual(workout(analyzed),workout(fixed));
  const {folder} = remote(), tmp = mkdtempSync(path.join(tmpdir(),'bodyjournal-swim-sync-'));
  const mac = new HealthStore(tmp,new FoodCatalog([]),path.join(tmp,'inbox'),false);
  t.after(()=>{mac.close();rmSync(tmp,{recursive:true,force:true});});
  mac.deviceRecords.bind(archive);
  const macId = { archive, device: mac.deviceRecords.device };
  await exchange(p,p.phone,folder);
  assert.deepEqual((await exchange(macId,mac.deviceRecords,folder)).issues,[]);
  const saved = mac.record(original.record.id);
  assert.equal(saved.analysis?.run?.minutes,36);
  assert.equal(saved.analysis?.run?.effort,'高强度');
  mac.updateActivity({id:saved.id,revision:saved.revision,run:{minutes:40,activeKcal:355}});
  await exchange(macId,mac.deviceRecords,folder);
  await exchange(p,p.phone,folder);
  const synced = (await p.phone.rows()).find(row=>row.record.id===saved.id)!;
  assert.match(workout(synced).basis,/355 kcal/);
  const cleared = await service.correctSwim(synced,{minutes:null,activeKcal:null});
  assert.equal(workout(cleared).assumed,true);
  assert.ok(cleared.record.detail?.analysis?.activityOverrides?.cleared?.includes('run.minutes'));
});

test('the phone keeps its last successful checkpoint through a failed sync and only uses supported native keys',async()=>{
  const p=rig(randomUUID());
  const bridge=(p.phone as unknown as {bridge:JournalBridge}).bridge;
  let online=true;
  const phone=new PhoneJournalModel({async request<T>(v:Record<string,unknown>){
    if(v.method==='folder'){
      if(!online)throw Error('offline');
      return {names:[]} as T;
    }
    return bridge.request<T>(v);
  }});
  const sync=await phone.sync();
  assert.deepEqual(sync?.issues,[]);
  assert.ok(sync?.at);
  assert.equal((await phone.displayIdentity()).lastSuccess,sync.at);
  online=false;
  const offline=await phone.sync();
  assert.match(offline!.issues[0],/offline/);
  const status=await phone.displayIdentity();
  assert.equal(status.lastSuccess,sync.at);
  assert.equal(status.incomplete,true);
});

test('a phone estimate retains the selected photo, measured reference and frozen recipe on Mac and accepts a correction back',async t=>{
  const archive=randomUUID(), p=rig(archive), {folder}=remote();
  const tmp=mkdtempSync(path.join(tmpdir(),'bj-reference-sync-'));
  const mac=new HealthStore(tmp,new FoodCatalog(data.foods),path.join(tmp,'inbox'),false);
  t.after(()=>{mac.close();rmSync(tmp,{force:true,recursive:true});});
  const macId={archive,device:mac.deviceRecords.device};
  mac.deviceRecords.bind(archive);
  const r=record('白米饭');
  r.photos=[{hash:'a'.repeat(64),bytes:100,mime:'image/jpeg'}];
  const service=new PhoneAnalysis(p.phone,{async infer(){return response(output);}} as unknown as MobileModels);
  const first=await p.phone.save(r,null);
  const predicted=await service.analyze(first,[0]);
  const corrected=await service.adjustMeal(predicted,{index:0,amount:150,reference:'weighed'});
  const original=corrected.record.detail!.mealLog!.checks![0].estimates[0];
  assert.equal(original.range.high,200);
  assert.equal(original.photo,true);
  const source='dish:'+randomUUID();
  const recipe=await service.buildLocalMeal(record('鸡肉饭'),[{...rice,quickMealSourceId:source}],undefined,
    [{at,source,explicit:true,items:[rice]}]);
  await p.phone.save(recipe,null);
  await exchange(p,p.phone,folder);
  assert.deepEqual((await exchange(macId,mac.deviceRecords,folder)).issues,[]);
  const saved=mac.record(r.id);
  assert.equal(saved.userPortions?.[0]?.amount.high,150);
  assert.equal(saved.mealLog?.checks?.[0].actual,150);
  assert.equal(saved.mealLog?.checks?.[0].estimates[0].range.high,200);
  assert.equal(mac.record(recipe.id).mealLog?.recipes?.[0].source,source);
  mac.adjustMeal(saved.id,saved.revision,{index:0,amount:145,reference:'weighed'});
  await exchange(macId,mac.deviceRecords,folder);
  await exchange(p,p.phone,folder);
  const edited=(await p.phone.row(r.id))!.record;
  assert.equal(edited.detail!.mealLog!.checks![0].actual,145);
  assert.equal(edited.detail!.analysis!.ingredients![0].grams.high,145);
  assert.equal(edited.detail!.mealLog!.checks![0].estimates[0].range.high,200);
});

test('phone learns training notation from local records before sync and rejects repeated model questions', async () => {
  const {phone}=rig(randomUUID());
  const previous=record('肩：\n哑铃推肩 14kg 3x8\n补充：哑铃都是单只重量，飞鸟就是哑铃侧平举，递减组每档次数都一样','training');
  previous.occurredAt=new Date(+now-86400000*10).toISOString();
  let calls=0;
  const service=new PhoneAnalysis(phone,{async infer(_:string,prompt:string){
    calls++;
    const req=JSON.parse(prompt);
    assert.equal(req.trainingRules.dropRounds,true);
    assert.ok(req.trainingHistory.some((h:{id:string})=>h.id===previous.id));
    assert.equal(req.foodCatalog,undefined);
    return response({summary:'请补充组数',questions:['递减组做了几轮？','哑铃算总重吗？'],assumptions:[],
      sets:[{exercise:'哑铃飞鸟',kg:9,sets:3,reps:11,confirmed:false,loadBasis:'unknown'}]});
  }});
  await phone.save(await service.buildLocalTraining(previous),null);
  const input=record('肩：\n哑铃推肩 15kg 3x8\n飞鸟 9+6+3kg递减组 11+9+7','training');
  const local=await service.buildLocalTraining(input);
  assert.equal(calls,0);
  assert.equal(local.detail?.pending,false);
  assert.equal(local.detail?.status,'ready');
  const saved=await phone.save(local,null);
  const analyzed=await service.analyze(saved,[]);
  assert.equal(calls,1);
  assert.deepEqual(analyzed.record.detail?.analysis?.questions,[]);
  assert.deepEqual(analyzed.record.detail?.analysis?.sets?.filter(s=>s.round).map(s=>s.reps),[11,11,11,9,9,9,7,7,7]);
  const missing=await service.buildLocalTraining(record('杠铃卧推 3x8','training'));
  const fixed=await service.followup(await phone.save(missing,null),'35kg');
  assert.equal(fixed.record.detail?.analysis?.sets?.[0].kg,35);
  assert.equal(fixed.record.detail?.pending,false);
  assert.equal(calls,1);
});

test('phone brand lookup uses a second text-only request, persists the reference and keeps local corrections',async()=>{
  const {phone}=rig(randomUUID());
  const name='麦当劳巨无霸', r=record(name+'，这段私人备注与查产品无关');
  const url='https://www.mcdonalds.com.cn/synthetic/menu';
  let calls=0;
  const service=new PhoneAnalysis(phone,{async infer(_,text,images,_target,domains){
    calls++;
    if(!domains)return response({...output,ingredients:[{...rice,name,amount:{unit:'serving',low:1,high:1}}]});
    assert.deepEqual(domains,['mcdonalds.com.cn']);
    assert.deepEqual(images,[]); assert.doesNotMatch(text,/私人|record/);
    return {...response({items:[{product:name,market:'CN',exact:true,url,unit:'serving',quantity:1,kcal:485,protein:25,fat:25,carbs:40}]}),
      sources:[{url}]};
  }});
  const saved=await phone.save(r,null,[]);
  const next=await service.analyze(saved,[]);
  assert.equal(calls,2);
  assert.equal(next.record.detail?.analysis?.macros?.kcal.low,485);
  const updated=await service.correct(next,{food:0,fraction:0.5});
  assert.equal(updated.record.detail?.analysis?.macros?.kcal.low,242.5);
  assert.equal(updated.record.detail?.analysis?.ingredients?.[0].nutrition?.reference?.url,url);
  assert.equal(calls,2);
});
