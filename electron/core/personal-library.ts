import { createHash, randomUUID } from 'node:crypto';
import { statSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { HealthStore } from './store';
import type { PersonalLibrary, LibraryRevision, HistoryResult } from '../../src/shared/personal-library';
import {
  validateLibrary,
  withoutPurgedHistory,
  exchangeHistory,
  publishLibrary,
  pullLibrary,
} from '../../src/shared/personal-library';
import { heads, photoSchema, type Identity } from '../../src/shared/device-sync';
import type { ExchangeFolder } from '../../src/shared/device-exchange';
import { parseSyncedFoodMemories } from '../../src/shared/storage-cleanup';
import type { HealthRecord, Memory } from '../../src/shared/types';
export const hashText = async (text: string) => createHash('sha256').update(text).digest('hex');
function revisions(store: HealthStore): LibraryRevision[] {
  return store.db
    .prepare("SELECT entity,id,at,doc FROM revisions WHERE entity IN ('record','memory') ORDER BY seq")
    .all()
    .map((r) => ({
      entity: r.entity as LibraryRevision['entity'],
      id: String(r.id),
      at: String(r.at),
      doc: JSON.parse(String(r.doc)),
    }));
}
function libraryOf(store: HealthStore): PersonalLibrary {
  const purged = store.purgedRecords();
  const prior = revisions(store).filter(v => v.entity !== 'record' || !Object.hasOwn(purged, v.id)),
    currentRecords = store.records(true).filter(r => !Object.hasOwn(purged, r.id)),
    photos = new Map<string, PersonalLibrary['photos'][number]>();
  const collectPhotos = (r: HealthRecord, required: boolean) => {
    for (const a of r.attachments) {
      const key = r.id + '/' + a.sha256;
      if (photos.has(key)) continue;
      const preferred = a.file ? path.join(store.root, 'attachments', r.id, path.basename(a.file)) : '';
      const fallback = path.join(store.root, 'attachments', r.id, a.sha256 + '.' + a.mime.split('/')[1]);
      const file = preferred && existsSync(preferred) ? preferred : fallback;
      if (!existsSync(file)) {
        if (required) throw Error('有原照片尚未到达本机，补齐后可继续迁移。');
        continue;
      }
      photos.set(key, {
        record: r.id,
        photo: photoSchema.parse({ hash: a.sha256, bytes: statSync(file).size, mime: a.mime }),
      });
    }
  };
  for (const r of currentRecords) collectPhotos(r, true);
  for (const v of prior) if (v.entity === 'record') collectPhotos(v.doc as HealthRecord, false);
  return {
    version: 1,
    timezone: store.getSettings().timezone,
    goals: store.getSettings().goals,
    coach: store.coachProfile(),
    rules: store.exerciseRules(),
    aliases: store.exerciseAliases(),
    dishes: store.commonDishes(),
    definitions: store.dishDefinitions(),
    memories: store.memories(),
    messages: store.messages(),
    revisions: prior,
    energy: store.energy.export(),
    photos: [...photos.values()].sort(
      (a, b) => a.record.localeCompare(b.record) || a.photo.hash.localeCompare(b.photo.hash),
    ),
  };
}
export type MigrationInventory = {
  records: number;
  analyses: number;
  revisions: number;
  photos: number;
  memories: number;
  messages: number;
  dishes: number;
  targets: number;
  backup: string;
  ticket: string;
  enabled: boolean;
};
export function migrationPreview(store: HealthStore): MigrationInventory {
  if (!store.deviceRecords.archive) throw Error('请先连接原共享目录。');
  const file = path.join(store.root, 'backups', 'before-personal-' + randomUUID() + '.bodyjournal');
  store.backup(file);
  const data = libraryOf(store),
    records = store.records(true),
    ticket = randomUUID();
  const inventory = {
    records: records.length,
    analyses: records.filter((r) => r.analysis).length,
    revisions: data.revisions.length,
    photos: new Set(data.photos.map((p) => p.photo.hash)).size,
    memories: data.memories.length,
    messages: data.messages.length,
    dishes: data.dishes.length,
    targets: data.energy.targets.length,
    backup: path.basename(file),
    ticket,
    enabled: !!store.getConfig('personalLibraryEnabled'),
  };
  store.setConfig('personalMigrationPreview', { archive: store.deviceRecords.archive, ticket, file });
  return inventory;
}
export function confirmMigration(store: HealthStore, ticket: string) {
  const preview = store.getConfig<{ archive: string; ticket: string; file: string }>(
    'personalMigrationPreview',
  );
  if (
    !preview ||
    preview.ticket !== ticket ||
    preview.archive !== store.deviceRecords.archive ||
    !existsSync(preview.file)
  )
    throw Error('请先备份并查看当前档案清单。');
  store.setConfig('personalMigrationConfirmed', true);
}
function restoreLibrary(store: HealthStore, data: PersonalLibrary) {
  store.transaction(() => {
    const defaults = store.getConfig<Memory[]>('initialMemoryDefaults') ?? [];
    const removeDefault = store.db.prepare('DELETE FROM memories WHERE id=? AND doc=?');
    for (const initial of defaults) removeDefault.run(initial.id, JSON.stringify(initial));
    if (defaults.length) store.setConfig('initialMemoryDefaults', []);
    for (const table of ['memories', 'messages'] as const) {
      for (const doc of data[table])
        store.db
          .prepare('INSERT OR REPLACE INTO ' + table + '(id,doc) VALUES(?,?)')
          .run(doc.id, JSON.stringify(doc));
    }
    const insert = store.db.prepare(
      'INSERT INTO revisions(entity,id,at,doc) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM revisions WHERE entity=? AND id=? AND at=? AND doc=?)',
    );
    for (const v of data.revisions) {
      const args = [v.entity, v.id, v.at, JSON.stringify(v.doc)];
      insert.run(...args, ...args);
    }
    store.setConfig('dishDefinitions', data.definitions);
    store.setConfig('coachProfile', data.coach);
    store.setConfig('exerciseAliases', data.aliases);
    store.setConfig('exerciseRules', data.rules);
    store.setSettings({ ...store.getSettings(), goals: data.goals, timezone: data.timezone });
    store.energy.restore(data.energy);
  });
}
export class PersonalSync {
  private stamp = '';
  constructor(private store: HealthStore) {}
  private libraryStamp(store: HealthStore): string {
    const revSeq = store.db.prepare('SELECT coalesce(max(seq),0) AS s, count(*) AS c FROM revisions').get()!;
    const recCnt = store.db.prepare('SELECT count(*) AS c FROM records').get()!;
    const memCnt = store.db.prepare('SELECT count(*) AS c FROM memories').get()!;
    const msgCnt = store.db.prepare('SELECT count(*) AS c FROM messages').get()!;
    const cfgHash = createHash('sha256')
      .update(
        JSON.stringify([
          store.getSettings().timezone,
          store.getSettings().goals,
          store.getConfig('dishDefinitions'),
          store.getConfig('coachProfile'),
          store.getConfig('exerciseAliases'),
          store.getConfig('exerciseRules'),
          store.energy.export(),
        ]),
      )
      .digest('hex')
      .slice(0, 16);
    return `${revSeq.s}:${revSeq.c}:${recCnt.c}:${memCnt.c}:${msgCnt.c}:${cfgHash}`;
  }
  async exchange(id: Identity, dir: ExchangeFolder, files: string[]) {
    const store = this.store;
    let importedPeerFoods = false;
    for (const file of files) {
      const m = /^foods-([a-f0-9-]{36})$/.exec(file);
      if (!m || m[1] === id.device) continue;
      try {
        const items = parseSyncedFoodMemories(JSON.parse(await dir.read(file)), id.archive, m[1]);
        for (const item of items) {
          if (store.upsertSyncedFoodMemory(item)) importedPeerFoods = true;
        }
      } catch {
        /* Ignore unreadable or in-flight peer food manifests until next sync. */
      }
    }
    const purged = store.purgedRecords();
    const history = store.getConfig<HistoryResult[]>('recordAnalysisHistory') ?? [];
    const retained = history.filter(item => !Object.hasOwn(purged, item.record) || !!store.deviceRecords.get(item.record));
    if (retained.length !== history.length) store.setConfig('recordAnalysisHistory', retained);
    await exchangeHistory(id, dir, files, retained, async (item) => {
      const rows = store.getConfig<HistoryResult[]>('recordAnalysisHistory') ?? [];
      if (!rows.some((r) => r.id === item.id)) store.setConfig('recordAnalysisHistory', [...rows, item]);
    }, purged);
    if (store.getConfig('personalRestoreReader') && !store.getConfig('personalMigrationConfirmed')) {
      const prior = store.getConfig<string>('personalRestoreHash');
      const next = await pullLibrary(id.archive, dir, files, prior);
      if (next) {
        if ((await hashText(next.text)) !== next.manifest.hash) throw Error('完整档案摘要不一致。');
        const data = withoutPurgedHistory(validateLibrary(JSON.parse(next.text)), new Set(Object.keys(purged)));
        for (const { record, photo } of data.photos) await dir.photo(record, photo, false);
        restoreLibrary(store, data);
        store.setConfig('personalRestoreHash', next.manifest.hash);
      }
      return importedPeerFoods;
    }
    if (!store.getConfig('personalMigrationConfirmed')) return importedPeerFoods;
    if (!store.getConfig('personalLibraryEnabled')) {
      let ready = false;
      for (const file of files.filter((n) => /^ready-[a-f0-9-]{36}$/.test(n))) {
        const r = JSON.parse(await dir.read(file));
        if (
          r.archive === id.archive &&
          file === 'ready-' + r.device &&
          r.role === 'iphone' &&
          r.backup === true
        )
          ready = true;
      }
      if (!ready) throw Error('Mac 已确认。请在 iPhone「同步 → 历史档案」备份、确认后继续。');
      store.setConfig('personalLibraryEnabled', true);
    }
    const change = this.libraryStamp(store);
    if (this.stamp === change && files.includes('library-' + id.device)) return;
    let addedOperations = false;
    for (const r of store.records(true)) {
      if (Object.hasOwn(purged, r.id)) continue;
      const replica = store.deviceRecords.get(r.id);
      if (replica && heads(replica).length > 1) continue;
      if (store.deviceRecords.userChange(r, true)) addedOperations = true;
    }
    const data = withoutPurgedHistory(validateLibrary(libraryOf(store)), new Set(Object.keys(purged)));
    // Original bytes are already content addressed. Track uploaded hashes per archive so adding one photo only uploads the new one.
    const uploadedConfig = store.getConfig<{ archive: string; hashes: string[] }>('personalUploadedPhotos');
    const uploaded = new Set<string>(uploadedConfig?.archive === id.archive ? uploadedConfig.hashes : []);
    let dirtyCount = 0;
    for (const p of data.photos) {
      if (uploaded.has(p.photo.hash)) continue;
      await dir.photo(p.record, p.photo, true);
      uploaded.add(p.photo.hash);
      dirtyCount++;
      if (dirtyCount % 12 === 0) {
        store.setConfig('personalUploadedPhotos', { archive: id.archive, hashes: [...uploaded] });
      }
    }
    if (dirtyCount > 0) {
      store.setConfig('personalUploadedPhotos', { archive: id.archive, hashes: [...uploaded] });
    }
    await publishLibrary(id, data, dir, files, hashText);
    this.stamp = this.libraryStamp(store);
    return addedOperations || importedPeerFoods;
  }
}
