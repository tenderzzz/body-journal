import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
import { MacDeviceSync, NativeFolder } from '../electron/core/device-folder';
import { PersonalSync } from '../electron/core/personal-library';
import { PhoneJournalModel, stamp } from '../src/mobile/journal';
import { appendLocal, emptyReplica, heads, type PhoneRecord } from '../src/shared/device-sync';
import { cleanOrphanSyncMedia, mergePurgedRecords } from '../src/shared/storage-cleanup';
import type { HistoryResult } from '../src/shared/personal-library';

const archive = randomUUID();
const a = { archive, device: randomUUID() }, b = { archive, device: randomUUID() };
const photo = { hash: 'a'.repeat(64), mime: 'image/png' as const, bytes: 12 };
function record(): PhoneRecord {
  return { id: randomUUID(), kind: 'meal', text: '合成记录', occurredAt: new Date().toISOString(),
    timezone: 'Asia/Shanghai', photos: [], portions: [], deleted: false };
}
function history(id: string): HistoryResult {
  const at = new Date().toISOString();
  return { id: randomUUID(), record: id, revision: 1, at,
    analysis: { engine: 'local', at, summary: '合成历史', memoryChanges: [], questions: [], assumptions: [] } };
}
function mac(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-purge-'));
  const store = new HealthStore(path.join(dir, 'vault'), new FoodCatalog([]), path.join(dir, 'inbox'), false);
  store.deviceRecords.bind(archive);
  store.deviceRecords.device = b.device;
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return store;
}
function shared() {
  const files = new Map<string, string>();
  return {
    files,
    async list() { return [...files.keys()]; },
    async read(name: string) { if (!files.has(name)) throw Error('missing'); return files.get(name)!; },
    async write(name: string, text: string) { files.set(name, text); },
    async photo() {},
    async remove(name: string) { files.delete(name); },
    async inspect() { return [...files].map(([name, text]) => ({ name, bytes: text.length, downloaded: true })); },
  };
}
function phone(identity: typeof a, folder = shared()) {
  const rows = new Map<string, string>(), prefs = new Map<string, string>(), photos = new Set<string>();
  async function request(v: Record<string, any>) {
    switch (v.method) {
      case 'identity': return { ...identity, enabled: true };
      case 'insights': return { doc: prefs.get('insights') ?? null };
      case 'saveInsights': prefs.set('insights', v.doc); return {};
      case 'personalBackup': return {};
      case 'save': rows.set(v.id, v.doc); return {};
      case 'row': return { doc: rows.get(v.id) ?? null };
      case 'rows': return { rows: [...rows.values()] };
      case 'deleteRows': for (const key of v.ids) rows.delete(key); return {};
      case 'storageInfo': return { dbBytes: 0, photos: [...photos].map(hash => ({ name: hash, hash, bytes: 12 })) };
      case 'removePhotos': for (const name of v.names) photos.delete(name); return { freedBytes: 12 * v.names.length };
      case 'personalGet': return { doc: prefs.get(v.name) ?? null };
      case 'personalSet': prefs.set(v.name, v.doc); return {};
      case 'folder': {
        const { command, name, text } = v.args;
        if (command === 'list') return { names: await folder.list() };
        if (command === 'inspect') return { entries: await folder.inspect() };
        if (command === 'read') return { text: await folder.read(name) };
        if (command === 'write') return folder.write(name, text);
        if (command === 'remove') return folder.remove(name);
        if (command === 'photo') return {};
      }
    }
    throw Error('unexpected ' + v.method);
  }
  return { app: new PhoneJournalModel({ request: <T>(v: Record<string, unknown>) => request(v) as Promise<T> }), prefs, photos };
}
function branches() {
  const r = record(), base = appendLocal(emptyReplica(), r, a);
  const deletion = appendLocal(base, { ...r, deleted: true }, a);
  const edit = appendLocal(base, { ...r, text: '离线更正', photos: [photo] }, b);
  return { id: r.id, base, deletion, edit, ops: [base.ops[0], deletion.ops[1], edit.ops[1]],
    purged: { [r.id]: { at: new Date().toISOString(), ops: deletion.ops.map(o => o.id) } } };
}

test('Mac and phone exclude unresolved deletions and branch-only photos from trash', async t => {
  const store = mac(t), { app, photos } = phone(b);
  const { id, ops, edit } = branches();
  for (const op of ops) {
    await store.deviceRecords.accept(op);
    await app.accept(op);
  }
  const dir = path.join(store.root, 'attachments', id), file = path.join(dir, photo.hash + '.png');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, 'branch photo');
  photos.add(photo.hash);
  assert.equal(store.record(id).deleted, true);
  assert.equal(store.previewTrashPurge().recordCount, 0);
  assert.equal(store.previewTrashPurge().orphanPhotoCount, 0);
  assert.equal((await app.previewTrashPurge()).recordCount, 0);
  assert.equal((await app.previewTrashPurge()).orphanPhotoCount, 0);
  assert.deepEqual(store.purgeDeletedRecords().purgedIds, []);
  assert.deepEqual(store.purgeDeletedRecords([id]).purgedIds, []);
  assert.equal((await app.purgeTrash()).purgedRecords, 0);
  assert.ok(existsSync(file) && photos.has(photo.hash));
  assert.equal(heads(store.deviceRecords.get(id)!).length, 2);
  const row = (await app.row(id))!;
  const parents = heads(row.replica!).map(o => o.id);
  assert.equal(parents.length, 2);
  await app.resolve(id, parents, edit.ops[1].id);
  assert.equal((await app.row(id))?.record.text, '离线更正');
});

test('Mac honors peer purges for a covered active version only, including a previously cached manifest', async t => {
  const store = mac(t);
  const stale = branches(), concurrent = branches(), unknown = branches();
  for (const op of [...stale.base.ops, ...concurrent.edit.ops, ...unknown.base.ops]) await store.deviceRecords.accept(op);
  store.setConfig('purgedRecords', { ...stale.purged, ...concurrent.purged, [unknown.id]: { at: new Date().toISOString() } });
  const before = store.purgedRecords();
  store.purgeDeletedRecords(Object.keys(before));
  assert.equal(store.deviceRecords.get(stale.id), null);
  assert.equal(store.record(concurrent.id).text, '离线更正');
  assert.equal(store.record(unknown.id).text, '合成记录');
  assert.deepEqual(store.purgedRecords(), before);
});

test('phone receives purge before soft delete, including old cached manifests, and removes only unshared photos', async () => {
  const folder = shared(), first = phone(a, folder), second = phone(b, folder);
  const r = { ...record(), photos: [photo] };
  await first.app.save(r, null, [0]);
  await first.app.sync();
  await second.app.sync();
  second.photos.add(photo.hash);
  second.photos.add('b'.repeat(64));
  await first.app.save({ ...r, deleted: true }, stamp((await first.app.row(r.id))!));
  await first.app.purgeTrash();
  const prior = (await second.app.row(r.id))!;
  assert.equal(prior.record.deleted, false);
  second.prefs.set('purgedRecords', JSON.stringify(await first.app.purgedRecords()));
  assert.equal((await second.app.sync())?.changed, 1);
  assert.equal(await second.app.row(r.id), null);
  assert.deepEqual([...second.photos], ['b'.repeat(64)]);
  assert.equal((await second.app.sync())?.changed, 0);
  await assert.rejects(second.app.save(r, stamp(prior)));
});

test('an unsent edit survives a remote purge and is reported on each sync without being republished', async () => {
  const folder = shared(), first = phone(a, folder).app, second = phone(b, folder).app;
  const r = record();
  await first.save(r, null);
  await first.sync();
  await second.sync();
  await second.save({ ...r, text: '离线修改' }, stamp((await second.row(r.id))!));
  await first.save({ ...r, deleted: true }, stamp((await first.row(r.id))!));
  await first.purgeTrash();
  for (let i = 0; i < 2; i++) {
    const report = await second.sync();
    assert.match(report!.issues.join(' '), /清空/);
    assert.equal((await second.row(r.id))?.record.text, '离线修改');
    assert.ok(!(await folder.list()).some(n => n.startsWith('op-')));
  }
  const saved = (await second.row(r.id))!;
  await second.save({ ...saved.record, deleted: true }, stamp(saved));
  assert.equal((await second.purgeTrash()).purgedRecords, 1);
  assert.deepEqual((await second.sync())?.issues, []);
});

test('cleanup preserves unlisted peer edits and referenced media without reviving the record', async () => {
  const folder = shared(), { edit, purged } = branches();
  for (const op of edit.ops) await folder.write('op-' + op.id, JSON.stringify(op));
  await folder.write('img-' + photo.hash, 'exclusively for the concurrent edit');
  await cleanOrphanSyncMedia({ id: a, folder, entries: await folder.inspect(), replicas: [], purged, keepPhotoHashes: new Set() });
  assert.ok(!folder.files.has('op-' + edit.ops[0].id));
  assert.ok(folder.files.has('op-' + edit.ops[1].id));
  assert.ok(folder.files.has('img-' + photo.hash));
});

test('purged history cannot return through stale attempts, peers or a late analysis callback', async t => {
  const folder = shared(), { app, prefs } = phone(a, folder), store = mac(t);
  const r = record(), item = history(r.id);
  await app.save(r, null);
  await app.keepAttempt(item);
  await app.sync();
  await app.save({ ...r, deleted: true }, stamp((await app.row(r.id))!));
  await app.purgeTrash();
  assert.ok(!folder.files.has('attempt-' + item.id));
  await app.keepAttempt(item);
  assert.deepEqual(await app.attempts(), []);
  const filename = 'attempt-' + item.id;
  const stale = JSON.stringify({ archive, item });
  prefs.set('attempts', JSON.stringify([item]));
  await folder.write(filename, stale);
  await app.sync();
  assert.deepEqual(await app.attempts(), []);
  assert.ok(!folder.files.has(filename));
  store.setConfig('purgedRecords', await app.purgedRecords());
  store.setConfig('recordAnalysisHistory', [item]);
  await folder.write(filename, stale);
  await new PersonalSync(store).exchange(b, folder, await folder.list());
  assert.deepEqual(store.getConfig('recordAnalysisHistory'), []);
  assert.ok(!folder.files.has(filename));
});

test('bounded purge manifests retain recent versions of long-lived records', () => {
  const ops = Array.from({ length: 270 }, () => randomUUID());
  const { merged } = mergePurgedRecords({}, { record123: { at: new Date().toISOString(), ops } });
  assert.equal(merged.record123.ops!.length, 256);
  assert.ok(merged.record123.ops!.includes(ops.at(-2)!));
});


test('Mac and phone converge when either device purges without first syncing a soft delete', async t => {
  const folder = shared(), mobile = phone(a, folder).app, store = mac(t);
  const prefs = path.join(store.root, 'test-sync.json');
  writeFileSync(prefs, JSON.stringify({ ...b, enabled: true, folder: 'test' }));
  t.mock.method(NativeFolder.prototype, 'openSession', async () => {});
  for (const method of ['list', 'read', 'write', 'remove', 'inspect', 'photo'] as const) {
    t.mock.method(NativeFolder.prototype, method, folder[method]);
  }
  const desktop = new MacDeviceSync(store, prefs, 'unused', {
    read: async () => 'BJ1.' + archive + '.' + Buffer.alloc(32, 42).toString('base64'),
    write: async () => {},
  }, () => {});
  const fromPhone = record(), fromMac = record();
  await mobile.save(fromPhone, null);
  store.importEnvelope({ ...fromMac, version: 1 });
  assert.deepEqual((await mobile.sync())?.issues, []);
  assert.deepEqual((await desktop.sync()).report?.issues, []);
  assert.deepEqual((await mobile.sync())?.issues, []);
  assert.equal(store.records().length, 2);
  assert.equal((await mobile.rows()).length, 2);
  store.setRecordDeleted(fromMac.id, true);
  assert.equal((await desktop.purgeTrash()).purgedRecords, 1);
  assert.equal((await mobile.sync())?.changed, 1);
  assert.equal(await mobile.row(fromMac.id), null);
  const prior = (await mobile.row(fromPhone.id))!;
  await mobile.save({ ...prior.record, deleted: true }, stamp(prior));
  assert.equal((await mobile.purgeTrash()).purgedRecords, 1);
  const report = (await desktop.sync()).report!;
  assert.deepEqual(report.issues, []);
  assert.equal(report.changed, 1);
  assert.equal(store.records(true).length, 0);
  assert.deepEqual(store.purgedRecords(), await mobile.purgedRecords());
  assert.equal((await desktop.sync()).report?.changed, 0);
  assert.equal((await mobile.sync())?.changed, 0);
  await desktop.pause();
});

test('trash cleanup also preserves files used only by a competing live branch', async t => {
  const store = mac(t);
  const { id, base, edit } = branches();
  const second = appendLocal(base, { ...base.ops[0].record, text: '另一次修改' }, a);
  for (const op of [...second.ops, edit.ops[1]]) await store.deviceRecords.accept(op);
  const dir = path.join(store.root, 'attachments', id), file = path.join(dir, photo.hash + '.png');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, 'branch photo');
  assert.equal(store.previewTrashPurge().orphanPhotoCount, 0);
  store.purgeDeletedRecords();
  assert.ok(existsSync(file));
});

test('a covered purge does not erase a photo still used by another phone record', async () => {
  const { app, prefs, photos } = phone(b);
  const shared = { ...record(), photos: [photo] };
  const ref = await app.save(shared, null, [0]);
  await app.save({ ...record(), photos: [photo] }, null, [0]);
  photos.add(photo.hash);
  prefs.set('purgedRecords', JSON.stringify({ [shared.id]: {
    at: new Date().toISOString(), ops: ref.replica!.ops.map(o => o.id),
  } }));
  assert.deepEqual((await app.sync())?.issues, []);
  assert.equal(await app.row(shared.id), null);
  assert.ok(photos.has(photo.hash));
});

test('receiving an older library after purge cannot restore revisions or dangling references', async t => {
  const source = mac(t), target = mac(t), folder = shared();
  const r = source.importEnvelope({ ...record(), version: 1 }).record;
  source.revise(r.id, { text: '修订后的午餐' }, r.revision);
  source.saveMemory({
    kind: 'fact', text: '平时中午在学校吃饭', topicKey: 'eating.environment', startsAt: r.occurredAt,
    expiresAt: null, sourceIds: [r.id], active: true, confirmed: true,
  });
  source.setConfig('personalLibraryEnabled', true);
  source.setConfig('personalMigrationConfirmed', true);
  await new PersonalSync(source).exchange(a, folder, []);
  const purged = { [r.id]: { at: new Date().toISOString() } };
  target.setConfig('purgedRecords', purged);
  target.setConfig('personalRestoreReader', true);
  await new PersonalSync(target).exchange(b, folder, await folder.list());
  assert.equal(target.db.prepare("SELECT 1 FROM revisions WHERE entity='record' AND id=?").get(r.id), undefined);
  assert.ok(!target.memories().some(m => m.sourceIds.includes(r.id)));
  const file = path.join(path.dirname(target.root), 'filtered.bodyjournal');
  target.backup(file);
  target.restoreFile(file);
  const mobile = phone(b, folder);
  mobile.prefs.set('purgedRecords', JSON.stringify(purged));
  assert.deepEqual((await mobile.app.sync())?.issues, []);
  assert.ok(!(await mobile.app.library())!.revisions.some(v => v.id === r.id));
});

test('purging a moved record retains invalidations for both dates when older remote overviews arrive', async () => {
  const {app} = phone(a);
  const old = await app.save({...record(),occurredAt:'2026-01-02T12:00:00+08:00'},null);
  const moved = await app.save({...old.record,occurredAt:'2026-01-04T12:00:00+08:00'},stamp(old));
  await app.save({...moved.record,deleted:true},stamp(moved));
  assert.equal((await app.purgeTrash()).purgedRecords,1);
  assert.deepEqual((await app.displayIdentity()).invalidatedDays?.sort(),['2026-01-02','2026-01-04']);
});
