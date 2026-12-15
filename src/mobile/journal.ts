import {
  exchangeHistory,
  pullLibrary,
  validateLibrary,
  withoutPurgedHistory,
  type HistoryResult,
  type PersonalLibrary,
} from '../shared/personal-library';
import { registerPlugin } from '@capacitor/core';
import { receiveInsights, type PhoneInsights } from '../shared/phone-insights';
import { calendarDay, journalDay } from '../shared/dates';
import { exchangeVersions, type DeviceVersions } from '../shared/device-version';
import {
  addOperation,
  appendLocal,
  emptyReplica,
  heads,
  syncRecordSchema,
  type Delivery,
  type Operation,
  type PhoneRecord,
  type PhotoRef,
  type Replica,
  type SyncSettings,
  type SyncReport,
} from '../shared/device-sync';
import { exchange, type ReplicaStore, type ExchangeFolder } from '../shared/device-exchange';
import {
  canEmptyTrash,
  coveredByPurge,
  cleanOrphanSyncMedia,
  executeSyncRedundancyCleanup,
  mergePurgedRecords,
  planSyncRedundancy,
  syncPurgeManifests,
  type PurgedRecordMap,
  type StorageSummary,
  type SyncCleanupResult,
  type SyncFolderEntry,
  type TrashPurgePreview,
  type TrashPurgeResult,
} from '../shared/storage-cleanup';
import { foodProductId, foodText, normalizeFoodName } from '../shared/food';
import { validMemory } from '../shared/stats';
import { foodPresetSchema, memoryInputSchema } from '../../electron/core/validation';
import type { FoodPreset, Memory } from '../shared/types';

import type { AnalysisJob } from './analysis-queue';
export type Row = { revision: number; record: PhoneRecord; replica: Replica | null };
export function stepsForDay(rows: Row[], day: string, excluding?: string) {
  return rows.find(
    ({ record }) =>
      record.kind === 'steps' &&
      !record.deleted &&
      record.id !== excluding &&
      calendarDay(record.occurredAt, record.timezone) === day,
  );
}
type SyncCheckpoint = {incomplete?:boolean; success?:{archive:string;at:string}};
export type PhoneIdentity = Pick<SyncSettings, 'archive' | 'enabled' | 'device' | 'folder' | 'peerVersion' | 'lastSuccess' | 'selfReportAt'> & {
  version?: string; build?: string; incomplete?: boolean; invalidatedDays?: string[];
};
export interface JournalBridge {
  request<T>(args: Record<string, unknown>): Promise<T>;
}
const native = registerPlugin<JournalBridge>('Journal');
const stale = () => Error('这条记录已更新，请重新打开后保存。');
export const stamp = (row: Row) =>
  JSON.stringify([row.record, row.replica ? heads(row.replica).map((o) => o.id) : []]);
function projection(record: PhoneRecord, photos: PhotoRef[]) {
  const { id, kind, text, occurredAt, timezone, deleted, portions } = record;
  return syncRecordSchema.parse({
    id,
    kind,
    text,
    occurredAt,
    timezone,
    deleted,
    portions,
    photos,
    detail: record.detail,
    ...(kind === 'body' && record.body ? { body: record.body } : {}),
    ...(kind === 'steps' ? { steps: record.steps, stepCoverage: record.stepCoverage ?? 'partial' } : {}),
  });
}
function selectPhotos(record: PhoneRecord, indices: number[]) {
  if (indices.some((i) => !Number.isInteger(i) || !record.photos[i]))
    throw Error('请重新选择需要同步的照片。');
  return record.kind === 'meal' || record.detail ? record.photos.filter((_, i) => indices.includes(i)) : [];
}
export function validatePhoneRecord(r: PhoneRecord, existingEmpty = false) {
  if (
    !existingEmpty &&
    !r.text.trim() &&
    !r.photos.length &&
    !Object.values(r.body ?? {}).length &&
    r.steps === undefined
  )
    throw Error('请填写记录内容。');
  if (r.text.length > 100000 || r.photos.length > 8 || !Number.isFinite(Date.parse(r.occurredAt)))
    throw Error('请核对记录长度、时间和照片张数。');
  if (r.kind === 'steps' && (!Number.isInteger(r.steps) || r.steps! < 0 || r.steps! > 100000))
    throw Error('请填写 0 到 100000 之间的整数步数。');
  const { weightKg, waistCm, bodyFatPercent } = r.body ?? {};
  if (
    (weightKg !== undefined && !(weightKg >= 10 && weightKg <= 500)) ||
    (waistCm !== undefined && !(waistCm >= 20 && waistCm <= 300)) ||
    (bodyFatPercent !== undefined && !(bodyFatPercent > 0 && bodyFatPercent < 100))
  )
    throw Error('请核对体重、腰围和体脂率的数值。');
}
export class PhoneJournalModel implements ReplicaStore {
  private serial: Promise<unknown> = Promise.resolve();
  private running?: Promise<SyncReport | undefined>;
  private rerun = false;
  report?: SyncReport;
  constructor(private bridge: JournalBridge = native) {}
  call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.bridge.request<T>({ method, ...args });
  }
  identity() {
    return this.call<PhoneIdentity>('identity');
  }
  async displayIdentity(): Promise<PhoneIdentity> {
    const [id, versions, sync, invalidated] = await Promise.all([
      this.identity(), this.getPersonal<DeviceVersions>('deviceVersions'),
      this.getPersonal<SyncCheckpoint>('lastSync'),
      this.getPersonal<string[]>('invalidatedDays'),
    ]);
    return {
      ...id,
      peerVersion: versions?.peer?.archive === id.archive ? versions?.peer : undefined,
      lastSuccess:sync?.success && sync.success.archive===id.archive?sync.success.at:undefined,
      selfReportAt:versions?.sent && versions.sent.archive===id.archive?versions.sent.at:undefined,
      incomplete: sync?.incomplete,
      invalidatedDays: invalidated ?? [],
    };
  }
  async rows(): Promise<Row[]> {
    return (await this.call<{ rows: string[] }>('rows')).rows.map((s) => JSON.parse(s));
  }
  async insights(): Promise<PhoneInsights | null> {
    const { doc } = await this.call<{ doc: string | null }>('insights');
    return doc ? JSON.parse(doc) : null;
  }
  private cachedLibrary?: PersonalLibrary | null;
  private getPersonal<T>(name: string): Promise<T | null> {
    return this.call<{ doc: string | null }>('personalGet', { name }).then(({ doc }) =>
      doc ? JSON.parse(doc) : null,
    );
  }
  private setPersonal(name: string, value: unknown) {
    return this.call('personalSet', { name, doc: JSON.stringify(value) });
  }
  async library(): Promise<PersonalLibrary | null> {
    if (this.cachedLibrary === undefined)
      this.cachedLibrary = await this.getPersonal<PersonalLibrary>('library');
    return this.cachedLibrary;
  }
  attempts() {
    return this.getPersonal<HistoryResult[]>('attempts').then((v) => v ?? []);
  }
  analysisQueue() {
    return this.getPersonal<AnalysisJob[]>('analysisQueue').then((jobs) => jobs ?? []);
  }
  saveAnalysisQueue(jobs: AnalysisJob[]) {
    return this.setPersonal('analysisQueue', jobs);
  }
  purgedRecords(): Promise<PurgedRecordMap> {
    return this.getPersonal<PurgedRecordMap>('purgedRecords').then((v) => v ?? {});
  }
  personalFoods(): Promise<Memory[]> {
    return this.getPersonal<Memory[]>('personalFoods').then((v) => v ?? []);
  }
  async mergedFoodMemories(): Promise<Memory[]> {
    const [lib, localFoods] = await Promise.all([this.library(), this.personalFoods()]);
    const byKey = new Map<string, Memory>();
    for (const m of lib?.memories ?? []) {
      if (m.kind !== 'food' || !m.food) continue;
      byKey.set(foodProductId(m.food), m);
    }
    for (const m of localFoods) {
      if (m.kind !== 'food' || !m.food) continue;
      const key = foodProductId(m.food);
      const existing = byKey.get(key) ?? [...byKey.values()].find((x) => x.id === m.id);
      if (!existing) {
        byKey.set(key, m);
        continue;
      }
      const existingAt = Date.parse(existing.updatedAt ?? existing.startsAt) || 0;
      const localAt = Date.parse(m.updatedAt ?? m.startsAt) || 0;
      if (localAt >= existingAt) {
        if (existing.food && foodProductId(existing.food) !== key) byKey.delete(foodProductId(existing.food));
        byKey.set(key, m);
      }
    }
    return [...byKey.values()];
  }
  savePersonalFood(presetInput: FoodPreset, existingId?: string, active = true): Promise<Memory> {
    return this.locked(async () => {
      const checkedPreset = foodPresetSchema.parse({
        ...presetInput,
        productId: foodProductId(presetInput),
      });
      const current = await this.personalFoods();
      const allMerged = await this.mergedFoodMemories();
      const old = existingId
        ? current.find((m) => m.id === existingId) ?? allMerged.find((m) => m.id === existingId)
        : allMerged.find((m) => m.food && foodProductId(m.food) === checkedPreset.productId);
      let finalPreset: FoodPreset = { ...checkedPreset, productId: foodProductId(checkedPreset) };
      if (
        old?.food &&
        old.food.name.length <= 150 &&
        normalizeFoodName(old.food.name) !== normalizeFoodName(finalPreset.name)
      ) {
        const aliases = [...(finalPreset.aliases ?? [])];
        if (!aliases.some((a) => normalizeFoodName(a) === normalizeFoodName(old.food!.name))) {
          aliases.push(old.food.name);
        }
        finalPreset = { ...finalPreset, aliases: aliases.slice(0, 20) };
      }
      const now = new Date().toISOString();
      const text = foodText(finalPreset);
      const nextMem: Memory = {
        id: old?.id ?? crypto.randomUUID(),
        kind: 'food',
        text,
        startsAt: old?.startsAt ?? now,
        versionStartsAt: old ? now : undefined,
        expiresAt: null,
        sourceIds: old?.sourceIds ?? [],
        active,
        confirmed: true,
        stale: false,
        revision: (old?.revision ?? 0) + 1,
        updatedAt: now,
        evidence: [{ quote: text, origin: 'user', at: now }],
        food: finalPreset,
      };
      memoryInputSchema.parse(nextMem);
      const updatedList = [
        ...current.filter(
          (m) => m.id !== nextMem.id && (!m.food || foodProductId(m.food) !== finalPreset.productId),
        ),
        nextMem,
      ];
      await this.setPersonal('personalFoods', updatedList);
      return nextMem;
    });
  }
  keepAttempt(value: HistoryResult) {
    return this.locked(async () => {
      if (Object.hasOwn(await this.purgedRecords(), value.record)) return;
      const rows = await this.attempts();
      if (!rows.some((r) => r.id === value.id)) await this.setPersonal('attempts', [...rows, value]);
    });
  }
  migrationOn() {
    return this.getPersonal<boolean>('migration');
  }
  async migrationPreview() {
    await this.call('personalBackup');
    const id = await this.identity();
    const rows = await this.rows(),
      refs = new Set(rows.flatMap((r) => r.record.photos.map((p) => p.hash)));
    return {
      records: rows.length,
      photos: refs.size,
      pending: rows.filter(
        (r) =>
          !r.replica ||
          r.replica.ops.some((o) => !r.replica!.written.includes(o.id) && o.device === id.device),
      ).length,
      confirmed: !!(await this.getPersonal('migration')),
    };
  }
  async progress() {
    const phase = await this.getPersonal<{ phase: string; at: string; files?: number; issues?: string[] }>(
      'lastSync',
    );
    const cursor = await this.getPersonal<{ next: number }>('migrationCursor');
    const library = await this.library();
    return {
      phase,
      photos: cursor?.next ?? 0,
      total: library?.photos.length ?? 0,
      revisions: library?.revisions.length ?? 0,
    };
  }
  async confirmMigration() {
    const id = await this.identity();
    if (!id.archive || !id.enabled) throw Error('请先连接原共享目录。');
    await this.call('personalBackup');
    await this.setPersonal('migration', true);
    return this.sync();
  }
  private async personalSync(
    id: { archive: string; device: string },
    folder: ExchangeFolder,
    files: string[],
    checkpoint:SyncCheckpoint,
  ) {
    const oldHash = await this.getPersonal<string>('libraryHash');
    await this.setPersonal('lastSync', {
      ...checkpoint,phase: '核对历史档案',
      files: files.length,
      at: new Date().toISOString(),
    });
    const downloaded = await pullLibrary(id.archive, folder, files, oldHash ?? undefined);
    const purged = await this.purgedRecords();
    let library = await this.library();
    if (downloaded) {
      let hex = '';
      if (globalThis.crypto?.subtle) {
        const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(downloaded.text));
        hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
      } else {
        hex = (await this.call<{ hex: string }>('modelDigest', { text: downloaded.text })).hex;
      }
      if (hex !== downloaded.manifest.hash) throw Error('完整档案校验失败，已保留上次副本。');
      library = withoutPurgedHistory(validateLibrary(JSON.parse(downloaded.text)), new Set(Object.keys(purged)));
      await this.call('personalBackup');
      await this.setPersonal('library', library);
      await this.setPersonal('libraryHash', downloaded.manifest.hash);
      this.cachedLibrary = library;
    }
    await exchangeHistory(id, folder, files, await this.attempts(), (v) => this.keepAttempt(v), purged);
    const localFoods = await this.personalFoods();
    if (localFoods.length > 0) {
      await folder.write(
        'foods-' + id.device,
        JSON.stringify({
          version: 1,
          archive: id.archive,
          device: id.device,
          updated: new Date().toISOString(),
          foods: localFoods.filter((m) => m.kind === 'food' && m.food && validMemory(m) || !m.active),
        }),
      );
    }
    const consent = await this.getPersonal<boolean>('migration');
    if (consent && !files.includes('ready-' + id.device))
      await folder.write(
        'ready-' + id.device,
        JSON.stringify({ version: 1, ...id, role: 'iphone', backup: true }),
      );
    if (!library) return;
    if (consent) {
      for (const row of await this.rows()) {
        if (Object.hasOwn(purged, row.record.id)) continue;
        const selected = row.replica ? heads(row.replica) : [];
        if (selected.length !== 1 || !row.record.detail) continue;
        const shared = selected[0].record.photos;
        if (row.record.photos.some((p) => !shared.some((s) => s.hash === p.hash))) {
          await this.save(
            row.record,
            stamp(row),
            row.record.photos.map((_, i) => i),
          );
          this.rerun = true;
        }
      }
    }
    const key = downloaded?.manifest.hash ?? oldHash;
    const progress = await this.getPersonal<{ hash: string; next: number }>('migrationCursor');
    let index = progress?.hash === key ? (progress?.next ?? 0) : 0;
    while (index < library.photos.length) {
      const { record, photo } = library.photos[index];
      if (!Object.hasOwn(purged, record)) {
        await folder.photo(record, photo, false);
      }
      index++;
      if (index % 12 === 0 || index === library.photos.length)
        await this.setPersonal('migrationCursor', { hash: key, next: index });
    }
  }
  private backfill(archive: string, device: string) {
    return this.locked(async () => {
      for (const row of await this.rows()) {
        if (row.replica || row.record.deleted) continue;
        const next = appendLocal(emptyReplica(), projection(row.record, []), { archive, device });
        await this.write(row.record, next, row);
      }
    });
  }
  async replicas() {
    return (await this.rows()).flatMap((row) => (row.replica ? [row.replica] : []));
  }
  async row(id: string): Promise<Row | null> {
    const { doc } = await this.call<{ doc: string | null }>('row', { id });
    return doc ? JSON.parse(doc) : null;
  }
  private locked<T>(action: () => Promise<T>) {
    const next = this.serial.then(action);
    this.serial = next.catch(() => {});
    return next;
  }
  private async write(record: PhoneRecord, replica: Replica | null, prior: Row | null) {
    const next = { record, replica, revision: (prior?.revision ?? 0) + 1 };
    await this.call('save', { id: record.id, previous: prior?.revision ?? 0, doc: JSON.stringify(next) });
    return next;
  }
  save(record: PhoneRecord, expected: string | null, enroll?: number[]) {
    return this.locked(async () => {
      const prior = await this.row(record.id);
      if (
        prior?.record.detail &&
        record.detail &&
        prior.record.detail.revision === record.detail.revision &&
        (prior.record.text !== record.text ||
          prior.record.occurredAt !== record.occurredAt ||
          prior.record.deleted !== record.deleted ||
          JSON.stringify(prior.record.body) !== JSON.stringify(record.body))
      ) {
        const content = prior.record.text !== record.text;
        record = {
          ...record,
          detail: {
            ...record.detail,
            revision: record.detail.revision + 1,
            updatedAt: new Date().toISOString(),
            ...(content
              ? {
                  pending: true,
                  status: 'pending',
                  analysis: record.detail.analysis ? { ...record.detail.analysis, macros: null } : null,
                }
              : {}),
          },
        };
      }
      validatePhoneRecord(record, !!prior && !prior.record.text.trim() && !prior.record.photos.length);
      if ((prior ? stamp(prior) : null) !== expected) throw stale();
      if (record.kind === 'steps' && !record.deleted) {
        const day = calendarDay(record.occurredAt, record.timezone);
        if (stepsForDay(await this.rows(), day, record.id)) throw Error('当天已有步数，请打开原记录修改。');
      }
      let replica = prior?.replica ?? null;
      const { archive, device } = await this.identity();
      if (archive && (replica || !record.deleted)) {
        const previous = replica ? heads(replica)[0].record.photos : [];
        const additions = selectPhotos(record, enroll ?? []);
        const photos = [
          ...previous,
          ...additions.filter((p) => !previous.some((old) => old.hash === p.hash)),
        ];
        replica = appendLocal(replica ?? emptyReplica(), projection(record, photos), { archive, device });
      } else if (enroll?.length) throw Error('请先完成档案配对。');
      return this.write(record, replica, prior);
    });
  }
  private fromReplica(prior: Row | null, replica: Replica): PhoneRecord {
    const incoming = heads(replica)[0].record;
    if (
      prior?.replica &&
      JSON.stringify(heads(prior.replica)[0].record.photos) === JSON.stringify(incoming.photos)
    )
      return { ...incoming, photos: prior.record.photos };
    const selected = new Set(
      [...(prior?.replica ? heads(prior.replica)[0].record.photos : []), ...incoming.photos].map(
        (p) => p.hash,
      ),
    );
    const originals = prior?.record.photos ?? [];
    const photos = originals.some((p) => !selected.has(p.hash))
      ? [...originals, ...incoming.photos.filter((p) => !originals.some((o) => o.hash === p.hash))]
      : incoming.photos;
    return { ...incoming, photos };
  }
  accept(op: Operation) {
    return this.locked(async () => {
      const prior = await this.row(op.record.id),
        state = prior?.replica ?? emptyReplica();
      const next = addOperation(state, op, (await this.identity()).archive ?? '');
      if (next === 'waiting') return 'waiting' as const;
      if (next === state) return 'duplicate' as const;
      if (prior && !prior.replica) throw Error('本机已有同编号记录，请核对并选入后处理冲突。');
      await this.write(this.fromReplica(prior, next), next, prior);
      return 'added' as const;
    });
  }
  resolve(id: string, parents: string[], choice: string, text?: string) {
    return this.locked(async () => {
      const prior = await this.row(id),
        state = prior?.replica;
      const selected = state && heads(state).find((o) => o.id === choice);
      const { archive, device } = await this.identity();
      if (!prior || !state || !selected || !archive) throw stale();
      const nextText = text ?? selected.record.text;
      const textChanged = nextText !== selected.record.text;
      const mergedRecord: PhoneRecord = {
        ...selected.record,
        text: nextText,
        ...(textChanged && selected.record.detail
          ? {
              detail: {
                ...selected.record.detail,
                revision: selected.record.detail.revision + 1,
                updatedAt: new Date().toISOString(),
                pending: true,
                status: 'pending',
                analysis: selected.record.detail.analysis
                  ? { ...selected.record.detail.analysis, macros: null }
                  : null,
              },
            }
          : {}),
      };
      const next = appendLocal(state, mergedRecord, { archive, device }, parents);
      return this.write(this.fromReplica(prior, next), next, prior);
    });
  }
  async mark(id: string, op: string, status: Delivery) {
    await this.locked(async () => {
      const prior = await this.row(id),
        state = prior?.replica;
      if (prior && state && !state[status].includes(op))
        await this.write(prior.record, { ...state, [status]: [...state[status], op] }, prior);
    });
  }
  async hydrate() {
    /* Verified bytes already occupy the photo's content-addressed local path. */
  }
  async sync() {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.rerun = false;
        const id = await this.identity();

        if (!id.enabled || !id.archive) return this.report;
        // Being offline does not make an already migrated local history incomplete.
        // Keep success on the native bridge's existing lastSync entry. Each
        // transient phase preserves the preceding successful checkpoint.
        const previous=await this.getPersonal<SyncCheckpoint>('lastSync');
        const checkpoint:SyncCheckpoint={incomplete:previous?.incomplete,
          success:previous?.success?.archive===id.archive?previous.success:undefined};
        const command = <T>(name: string, args: Record<string, unknown> = {}) =>
          this.call<T>('folder', { args: { command: name, ...args } });
        const folder: ExchangeFolder = {
          list: async () => (await command<{ names: string[] }>('list')).names,
          read: async (name) => (await command<{ text: string }>('read', { name })).text,
          write: async (name, text) => {
            await command('write', { name, text });
          },
          remove: async (name) => {
            await command('remove', { name });
          },
          photo: async (record, photo, upload) => {
            await command('photo', { record, photo, upload });
          },
        };
        try {
          await this.backfill(id.archive, id.device);
          await this.setPersonal('lastSync', { ...checkpoint,phase: '读取共享目录', at: new Date().toISOString() });
          let files = await folder.list();
          const purgeSync = await syncPurgeManifests(
            { archive: id.archive, device: id.device },
            folder,
            files,
            await this.purgedRecords(),
          );
          const removed = await this.applyLocalPurge(purgeSync.merged);
          if (purgeSync.changed) files = await folder.list();
          await this.setPersonal('lastSync', {
            ...checkpoint,phase: '接收记录及统计',
            files: files.length,
            at: new Date().toISOString(),
          });
          let viewError = '';
          try {
            if (files.some((f) => f.startsWith('overview-'))) {
              const prior = await this.insights();
              const view = await receiveInsights(id.archive, files, folder, prior);
              if (view && view !== prior)
                await this.call('saveInsights', { archive: id.archive, doc: JSON.stringify(view) });
            }
          } catch (e) {
            viewError = '能量和趋势等待更新：' + (e instanceof Error ? e.message : String(e));
          }
          this.report = await exchange(
            { archive: id.archive, device: id.device },
            this,
            folder,
            files,
            await this.purgedRecords(),
          );
          this.report.changed += removed;
          if (id.version) {
            try {
              const prior = await this.getPersonal<DeviceVersions>('deviceVersions') ?? {};
              const {writeFailed,readFailed,...versions} = await exchangeVersions(
                {archive:id.archive, device:id.device, platform:'iphone', version:id.version, build:id.build},
                folder, files, prior,
              );
              if(writeFailed)this.report.issues.push('本机版本写入失败，请检查共享目录权限和空间，再点立即同步。');
              if(readFailed)this.report.issues.push('未能读取对方版本，请等 iCloud 文件下载后重试。');
              if (prior.sent !== versions.sent || prior.peer !== versions.peer)
                await this.setPersonal('deviceVersions', versions);
            } catch { this.report.issues.push('设备版本信息等待同步。'); }
          }
          if (viewError) this.report.issues.push(viewError);
          try {
            await this.personalSync({ archive: id.archive, device: id.device }, folder, files,checkpoint);
          } catch (e) {
            this.report.issues.push('历史档案等待同步：' + (e as Error).message);
          }
        } catch (e) {
          this.report = {
            at: new Date().toISOString(),
            changed: 0,
            waiting: 0,
            issues: [
              (e instanceof Error ? e.message : String(e)) + ' 请检查共享文件夹授权和剩余空间后重试。',
            ],
          };
        }
        const incomplete=!!this.report?.waiting || !!this.report?.issues.length;
        const success=!incomplete && this.report ? {archive:id.archive,at:this.report.at} : checkpoint.success;
        await this.setPersonal('lastSync', {
          incomplete,success,
          phase: incomplete ? '等待同步重试' : '本次同步已完成',
          at: new Date().toISOString(),
          issues: this.report?.issues ?? [],
        });
      } while (this.rerun);
      return this.report;
    })().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private makeExchangeFolder(): ExchangeFolder & { inspect: () => Promise<SyncFolderEntry[]> } {
    const command = <T>(name: string, args: Record<string, unknown> = {}) =>
      this.call<T>('folder', { args: { command: name, ...args } });
    return {
      list: async () => (await command<{ names: string[] }>('list')).names,
      inspect: async () => (await command<{ entries: SyncFolderEntry[] }>('inspect')).entries ?? [],
      read: async (name) => (await command<{ text: string }>('read', { name })).text,
      write: async (name, text) => {
        await command('write', { name, text });
      },
      remove: async (name) => {
        await command('remove', { name });
      },
      photo: async (record, photo, upload) => {
        await command('photo', { record, photo, upload });
      },
    };
  }
  private async removePurgedRows(removed: Row[], discarded: Set<string>) {
    const library = await this.library();
    if (removed.length) {
      // Save only affected day keys before dropping the last local copy of an operation.
      // A delayed pre-purge overview must not repopulate those days during migration.
      const days = new Set(await this.getPersonal<string[]>('invalidatedDays') ?? []);
      for (const row of removed) {
        const zone = library?.timezone ?? row.record.timezone;
        for (const r of [row.record, ...(row.replica?.ops.map(op => op.record) ?? [])]) {
          days.add(journalDay(r.occurredAt, zone));
          days.add(calendarDay(r.occurredAt, zone));
        }
      }
      await this.setPersonal('invalidatedDays', [...days]);
      await this.call('deleteRows', { ids: removed.map(row => row.record.id) });
    }
    if (library) {
      const retained = withoutPurgedHistory(library, discarded);
      if (library !== retained) {
        // Filtering photos shifts the indices used to resume downloads.
        if (library.photos.length !== retained.photos.length) await this.setPersonal('migrationCursor', null);
        await this.setPersonal('library', retained);
        this.cachedLibrary = retained;
      }
    }
    const queue = await this.analysisQueue();
    if (queue.some((j) => discarded.has(j.id))) {
      await this.saveAnalysisQueue(queue.filter((j) => !discarded.has(j.id)));
    }
    const attempts = await this.attempts();
    if (attempts.some((a) => discarded.has(a.record))) {
      await this.setPersonal('attempts', attempts.filter((a) => !discarded.has(a.record)));
    }
  }
  private photoHashes(row: Row) {
    // The displayed version can be a deletion while a different branch owns photos.
    return [...row.record.photos, ...(row.replica?.ops.flatMap(op => op.record.photos) ?? [])].map(p => p.hash);
  }
  private async applyLocalPurge(incoming: PurgedRecordMap) {
    if (!Object.keys(incoming).length) return 0;
    return this.locked(async () => {
      const { merged, changed } = mergePurgedRecords(await this.purgedRecords(), incoming);
      if (changed) await this.setPersonal('purgedRecords', merged);
      const rows = await this.rows();
      const targets = rows.filter(r => coveredByPurge(r.replica, merged[r.record.id]));
      const ids = targets.map(r => r.record.id);
      const deleted = new Set(ids);
      const discarded = new Set(Object.keys(merged));
      const retained = rows.filter(r => !deleted.has(r.record.id));
      for (const r of retained) discarded.delete(r.record.id);
      // Reconcile cached manifests on every sync, including an interrupted delete.
      await this.removePurgedRows(targets, discarded);
      if (ids.length) {
        const unused = new Set(targets.flatMap(r => this.photoHashes(r)));
        for (const r of retained) for (const hash of this.photoHashes(r)) unused.delete(hash);
        for (const p of (await this.library())?.photos ?? []) {
          if (!discarded.has(p.record)) unused.delete(p.photo.hash);
        }
        if (unused.size) {
          const info = await this.call<{ photos: { name: string; hash: string }[] }>('storageInfo');
          const names = info.photos.filter(f => unused.has(f.hash)).map(f => f.name);
          if (names.length) await this.call('removePhotos', { names });
        }
      }
      return ids.length;
    });
  }
  private async computePhonePhotoUsage() {
    const [info, rows, lib, purged] = await Promise.all([
      this.call<{ dbBytes: number; photos: { name: string; hash: string; bytes: number }[] }>('storageInfo'),
      this.rows(),
      this.library(),
      this.purgedRecords(),
    ]);
    const trashRows = rows.filter(r => canEmptyTrash(r.record.deleted, r.replica));
    const deletedIds = new Set(trashRows.map(r => r.record.id));
    const retained = rows.filter(r => !deletedIds.has(r.record.id));
    const retainedIds = new Set(retained.map(r => r.record.id));
    const keepIfTrashPurged = new Set(retained.flatMap(r => this.photoHashes(r)));
    for (const p of lib?.photos ?? []) {
      if (retainedIds.has(p.record) || (!Object.hasOwn(purged, p.record) && !deletedIds.has(p.record))) {
        keepIfTrashPurged.add(p.photo.hash);
      }
    }
    const orphanFiles = info.photos.filter((f) => !keepIfTrashPurged.has(f.hash));
    return {
      dbBytes: info.dbBytes,
      photoCount: info.photos.length,
      photoBytes: info.photos.reduce((s, f) => s + f.bytes, 0),
      trashRows,
      trashConflictCount: retained.filter(r => r.record.deleted).length,
      orphanFiles,
      reclaimableBytes: orphanFiles.reduce((s, f) => s + f.bytes, 0),
    };
  }
  async storageSummary(): Promise<StorageSummary> {
    if (this.running) await this.running.catch(() => {});
    const [usage, id, purged] = await Promise.all([
      this.computePhonePhotoUsage(),
      this.identity(),
      this.purgedRecords(),
    ]);
    const syncConfigured = !!(id.enabled && id.archive);
    let syncBytes = 0,
      syncRedundantCount = 0,
      syncRedundantBytes = 0;
    if (syncConfigured) {
      try {
        const folder = this.makeExchangeFolder();
        const entries = await folder.inspect();
        syncBytes = entries.reduce((s, e) => s + e.bytes, 0);
        const { removable } = await planSyncRedundancy({
          id: { archive: id.archive!, device: id.device },
          folder,
          entries,
          replicas: await this.replicas(),
          purged,
        });
        syncRedundantCount = removable.length;
        syncRedundantBytes = removable.reduce((s, e) => s + e.bytes, 0);
      } catch {
        /* Folder temporarily offline; return local stats cleanly. */
      }
    }
    return {
      dbBytes: usage.dbBytes,
      photoBytes: usage.photoBytes,
      photoCount: usage.photoCount,
      syncConfigured,
      syncBytes,
      syncRedundantCount,
      syncRedundantBytes,
      trashRecordCount: usage.trashRows.length,
      trashConflictCount: usage.trashConflictCount,
      trashOrphanPhotoCount: usage.orphanFiles.length,
      trashReclaimableBytes: usage.reclaimableBytes,
    };
  }
  async cleanSyncFolder(): Promise<SyncCleanupResult> {
    if (this.running) await this.running.catch(() => {});
    const id = await this.identity();
    if (!id.enabled || !id.archive) return { removedSyncFiles: 0, removedInboxFiles: 0, freedBytes: 0 };
    const folder = this.makeExchangeFolder();
    const entries = await folder.inspect();
    const res = await executeSyncRedundancyCleanup({
      id: { archive: id.archive, device: id.device },
      folder,
      entries,
      replicas: await this.replicas(),
      purged: await this.purgedRecords(),
    });
    return { removedSyncFiles: res.removedFiles, removedInboxFiles: 0, freedBytes: res.freedBytes };
  }
  async previewTrashPurge(): Promise<TrashPurgePreview> {
    const usage = await this.computePhonePhotoUsage();
    return {
      recordCount: usage.trashRows.length,
      orphanPhotoCount: usage.orphanFiles.length,
      reclaimableBytes: usage.reclaimableBytes,
    };
  }
  async purgeTrash(): Promise<TrashPurgeResult> {
    if (this.running) await this.running.catch(() => {});
    const localRes = await this.locked(async () => {
      const usage = await this.computePhonePhotoUsage();
      const nowAt = new Date().toISOString();
      const incoming: PurgedRecordMap = {};
      const ids: string[] = [];
      for (const r of usage.trashRows) {
        ids.push(r.record.id);
        const ops = r.replica?.ops.slice(-256).map((o) => o.id) ?? [];
        incoming[r.record.id] = { at: nowAt, ...(ops.length ? { ops } : {}) };
      }
      if (ids.length > 0) {
        const { merged } = mergePurgedRecords(await this.purgedRecords(), incoming);
        await this.setPersonal('purgedRecords', merged);
        await this.removePurgedRows(usage.trashRows, new Set(ids));
      }
      let freedPhotoBytes = 0;
      if (usage.orphanFiles.length > 0) {
        const out = await this.call<{ freedBytes: number }>('removePhotos', {
          names: usage.orphanFiles.map((f) => f.name),
        });
        freedPhotoBytes = out.freedBytes ?? 0;
      }
      return {
        purgedCount: ids.length,
        removedPhotos: usage.orphanFiles.length,
        freedBytes: freedPhotoBytes,
      };
    });

    let removedSyncFiles = 0,
      syncFreedBytes = 0;
    const id = await this.identity();
    if (id.enabled && id.archive) {
      try {
        const folder = this.makeExchangeFolder();
        const files = await folder.list();
        const purged = await this.purgedRecords();
        await syncPurgeManifests({ archive: id.archive, device: id.device }, folder, files, purged);
        const [rows, lib, libHash, entries] = await Promise.all([
          this.rows(),
          this.library(),
          this.getPersonal<string>('libraryHash'),
          folder.inspect(),
        ]);
        const keepPhotoHashes = new Set<string>();
        for (const r of rows) {
          for (const p of r.record.photos) keepPhotoHashes.add(p.hash);
        }
        for (const p of lib?.photos ?? []) {
          if (!Object.hasOwn(purged, p.record)) keepPhotoHashes.add(p.photo.hash);
        }
        const mediaRes = await cleanOrphanSyncMedia({
          id: { archive: id.archive, device: id.device },
          folder,
          entries,
          replicas: await this.replicas(),
          purged,
          keepPhotoHashes,
          knownLibraryHash: libHash,
        });
        removedSyncFiles = mediaRes.removedFiles;
        syncFreedBytes = mediaRes.freedBytes;
      } catch {
        /* Sync folder cleanup will automatically converge on next sync. */
      }
    }
    return {
      purgedRecords: localRes.purgedCount,
      removedPhotos: localRes.removedPhotos,
      removedSyncFiles,
      freedBytes: localRes.freedBytes + syncFreedBytes,
    };
  }
}
