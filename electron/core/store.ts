import type { BrandLookup } from '../../src/shared/brand-nutrition';
import {
  parseAnalysisOutput,
  finishRecordAnalysis,
  withActivityOverrides,
  editActivityAnalysis,
} from './record-analysis';
import { refineQuickMealRecord } from '../../src/shared/quick-meals';
import { MacReplicas, confirmedPortions, editedPortions, applyPortions } from './device-records';
import { historyResult, type HistoryResult } from '../../src/shared/personal-library';
import {
  adjustMeal,
  mealLogSchema,
  withPredictions,
  type Adjustment,
  type Recipe,
} from '../../src/shared/meal-log';
import { detailOf } from '../../src/shared/record-detail';
import { heads, type SyncRecord } from '../../src/shared/device-sync';
import { strengthCorrection, type ReviewItem } from '../../src/shared/strength-review';
import { localAnalysisSchema } from '../../src/shared/record-detail';
import { strengthPlan, authoritative } from '../../src/shared/strength-journal';
import { personalRuleTopic, statedRules } from '../../src/shared/strength-rules';
import { isPersonalEvidence } from '../../src/shared/memory-evidence';
import { recordCardio } from '../../src/shared/cardio';
import { migrateJournalDays } from './day-migration';
import { journalDay, calendarDay, dayBounds, DAY_POLICY_VERSION } from '../../src/shared/dates';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  statSync,
  lstatSync,
  realpathSync,
  copyFileSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import type {
  Analysis,
  Attachment,
  Envelope,
  HealthRecord,
  Memory,
  Message,
  Settings,
  CoachProfile,
  MemoryChange,
  ModelRun,
  ExerciseRules,
  FoodPreset,
  FoodCandidate,
  CommonDish,
  DishDefinition,
  SyncItem,
} from '../../src/shared/types';
import {
  analysisSchema,
  storedAnalysisSchema,
  bodySchema,
  envelopeSchema,
  idSchema,
  memoryInputSchema,
  settingsSchema,
  readableError,
  coachProfileSchema,
  memoryChangeSchema,
} from './validation';
import { localRecordStatus, parseBody, parseTraining } from '../../src/shared/parser';
import { FoodCatalog } from './nutrition';
import { sameMealDescription } from './meal-edit';
import {
  commonDishesFromRecords,
  primaryDishName,
  stableDishId,
  dishRecordKey,
  matchDish,
} from '../../src/shared/dishes';
import { dishInputSchema, dishDefinitionsSchema } from './dish-validation';
import { computeStats, validMemory, localDay } from '../../src/shared/stats';
import { z } from 'zod';
import { resolveRecordDate } from './dates';
import { automaticMemories } from './personalization';
import {
  normalizeAnalysis,
  normalizeStoredEquipment,
  DEFAULT_SPLIT,
  inferSession,
  strengthDurationMinutes,
  type ExerciseAlias,
} from '../../src/shared/exercises';
import {
  foodPer100g,
  isEstimatedNutrition,
  foodText,
  foodCandidatePreset,
  isWaterBasedDrink,
  matchFoodPreset,
  matchDrinkOrderPreset,
  normalizeFoodName,
  prepareMealIngredients,
  labelBasisOf,
  foodProductId,
  ingredientIdentity,
  ingredientAmount,
  standaloneDrinkName,
} from '../../src/shared/food';
import { mealLabel, mealSlot } from '../../src/shared/meals';
import { DEFAULT_COACH, weeklyContext } from './coaching';
import { EnergyStore } from './energy-store';
import {
  detectTrainingNotation,
  mergeTrainingNotation,
  type TrainingNotation,
} from '../../src/shared/training-notation';
import { memoryTopic, memoryRevision, memoryDependency, selectMemories, type MemoryPurpose } from './memory';
import {
  createRecordIndex,
  queryPeriod,
  periodBounds,
  queryKind,
  episodeFrom,
  topicOf,
  temporalScope,
  sanitizeSource,
  memoryEvidenceSources,
  habitFamiliarity,
  RECALL_VERSION,
  type Episode,
} from './recall';
import {
  beforeUpgrade,
  recoverSwap,
  writeArchive,
  extractArchive,
  isArchive,
  isEncryptedArchive,
  switchVault,
} from './archive';
import {
  canEmptyTrash,
  coveredByPurge,
  mergePurgedRecords,
  type PurgedRecordMap,
  type TrashPurgePreview,
} from '../../src/shared/storage-cleanup';

export function sha256(data: Buffer | string) {
  return createHash('sha256').update(data).digest('hex');
}
export function atomicWrite(file: string, data: string | Buffer) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, file);
}
export function safePath(root: string, relative: string) {
  if (path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').includes('..'))
    throw new Error('附件路径无效');
  const p = path.resolve(root, relative);
  if (!p.startsWith(path.resolve(root) + path.sep)) throw new Error('附件必须位于记录文件夹内');
  return p;
}
export function sniffImage(data: Buffer): string {
  if (data.length > 20 * 1024 * 1024) throw new Error('单张图片不能超过 20 MB');
  if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
    if (data.length < 10 || data[data.length - 2] !== 255 || data[data.length - 1] !== 217)
      throw new Error('附件尚未同步完整');
    return 'image/jpeg';
  }
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (data.length < 45 || data.toString('ascii', data.length - 8, data.length - 4) !== 'IEND')
      throw new Error('附件尚未同步完整');
    return 'image/png';
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    if (data.length < 16 || data.readUInt32LE(4) + 8 !== data.length) throw new Error('附件尚未同步完整');
    return 'image/webp';
  }
  if (['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) {
    if (data.length < 14 || data[data.length - 1] !== 59) throw new Error('附件尚未同步完整');
    return 'image/gif';
  }
  throw new Error('图片格式无法识别，请使用 JPEG、PNG、WebP 或 GIF');
}
function parseJSON<T>(s: unknown): T {
  return JSON.parse(String(s)) as T;
}
function iso() {
  return new Date().toISOString();
}
const recordProgressSchema = z.object({
  mealLog: mealLogSchema.optional(),
  analysis: storedAnalysisSchema.nullish(),
  analysisPending: z.boolean().optional(),
  analysisError: z.string().max(2000).optional(),
  analysisAttemptedRevision: z.number().int().positive().optional(),
  followups: z
    .array(
      z.object({
        answer: z.string().min(1).max(10000),
        questions: z.array(z.string().max(500)).max(2),
        at: z.iso.datetime({ offset: true }),
        previousAnalysis: storedAnalysisSchema.partial().optional(),
      }),
    )
    .max(30)
    .optional(),
});
function checkBackupRecord(doc: string) {
  const r = JSON.parse(doc);
  if (!recordProgressSchema.safeParse(r).success) {
    throw Error(
      `记录 ${String(r.id).slice(-8)} 的分析或追问无法完整恢复，已取消备份并保留原文件。请核对这条记录的历史版本。`,
    );
  }
}
class MemoryCandidateError extends Error {}
export class HealthStore {
  db: DatabaseSync;
  energy!: EnergyStore;
  deviceRecords = new MacReplicas(this);
  private applyingDevice = false;
  syncState: { imported: number; pending: number; errors: string[]; at?: string; items?: SyncItem[] } = {
    imported: 0,
    pending: 0,
    errors: [],
  };
  constructor(
    public root: string,
    public catalog: FoodCatalog,
    defaultInbox: string,
    _legacySeed?: boolean,
  ) {
    recoverSwap(root);
    beforeUpgrade(root);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(root, 'health.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version > 6) throw new Error('档案由更高版本创建，请升级应用后再打开。');
    if (version > 0 && version < 1)
      this.db.prepare('VACUUM INTO ?').run(path.join(root, `before-migration-${Date.now()}.sqlite`));
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, doc TEXT NOT NULL, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS device_records(id TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions(seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS revisions_entity_id_seq ON revisions(entity, id, seq DESC);
      CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage(id TEXT PRIMARY KEY,month TEXT NOT NULL,provider TEXT NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL,cost REAL NOT NULL,state TEXT NOT NULL,at TEXT NOT NULL);
      `);
    if (!this.db.prepare('SELECT value FROM config WHERE key=?').get('settings')) {
      this.setSettings({
        provider: 'chatgpt',
        chatgptModel: '',
        geminiModel: 'gemini-flash-latest',
        deepseekModel: 'deepseek-flash',
        deepseekBudget: 0,
        deepseekInputPrice: 0.3,
        deepseekOutputPrice: 1.2,
        inbox: defaultInbox,
        timezone: 'Asia/Shanghai',
        goals: { goal: '', kcal: null, protein: null, training: '' },
      });
    }
    // A crashed request is never presented as a completed answer or forgotten spend.
    this.db.prepare("UPDATE usage SET state='uncertain' WHERE state='reserved'").run();
    for (const m of this.messages())
      if (m.status === 'streaming')
        this.putMessage({ ...m, status: 'failed', error: '上次请求被中断，请重新提问。' });
    if (!this.getConfig('deviceDetailSince')) this.setConfig('deviceDetailSince', iso());
    if (version === 1) this.backup(path.join(root, 'backups', `before-energy-v2-${Date.now()}.bodyjournal`));
    this.energy = new EnergyStore(this);
    if (version === 2)
      this.backup(path.join(root, 'backups', `before-activity-v3-${Date.now()}.bodyjournal`));
    if (version === 3)
      this.backup(path.join(root, 'backups', `before-reliability-v4-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      if (version < 2 && this.getSettings().goals.kcal !== null)
        this.energy.importManualTarget(this.getSettings().goals.kcal!, this.getSettings().goals.protein);
      this.migrateMemoryReliability();
      this.energy.migrateFixedBaselines();
      this.db.exec('CREATE TABLE IF NOT EXISTS memory_episodes(id TEXT PRIMARY KEY,doc TEXT NOT NULL)');
      migrateJournalDays(this, version > 0 && version < 6);
      this.db.exec('PRAGMA user_version=6');
    });
    createRecordIndex(this.db);
    this.backfillEpisodes();
    this.energy.syncTarget();
    this.energy.invalidate();
  }
  close() {
    if (this.db.isOpen) this.db.close();
  }
  private trainingNotation(text: string, at: string): TrainingNotation {
    const remembered = this.memoriesAt(new Date(at))
      .filter(
        (m) =>
          m.kind === 'fact' &&
          m.confirmed &&
          validMemory(m, new Date(at)) &&
          /^recording\./.test(m.topicKey ?? ''),
      )
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .reduce((result, m) => ({ ...result, ...detectTrainingNotation(m.text) }), {} as TrainingNotation);
    return { ...remembered, ...detectTrainingNotation(text) };
  }
  strengthPlan(record: Pick<HealthRecord, 'text' | 'occurredAt'> & Partial<HealthRecord>) {
    return strengthPlan(
      record,
      this.records(),
      this.memoriesAt(new Date(record.occurredAt)),
      this.exerciseAliases(),
      this.exerciseRules(),
    );
  }
  reviewStrength() {
    const records = this.records().filter((r) => r.kind === 'training' && !r.deleted);
    const changes: ReviewItem[] = [];
    const aliases = this.exerciseAliases(),
      loads = this.exerciseRules();
    for (const r of records.filter((r) => /递减|\+/.test(r.text))) {
      const replica = this.deviceRecords.get(r.id);
      if (replica && heads(replica).length !== 1) continue;
      const c = strengthCorrection(
        r,
        strengthPlan(r, records, this.memoriesAt(new Date(r.occurredAt)), aliases, loads),
      );
      if (c) changes.push(c.item);
    }
    return changes.sort((a, b) => b.day.localeCompare(a.day));
  }
  correctStrength(value: unknown) {
    const items = z
      .array(
        z.object({
          id: idSchema,
          revision: z.number().int().positive(),
          before: z.string(),
          after: z.string(),
        }),
      )
      .min(1)
      .max(100)
      .parse(value);
    if (new Set(items.map((i) => i.id)).size !== items.length) throw Error('核对列表有重复项。');
    const corrections = items.map((item) => {
      const old = this.record(item.id),
        replica = this.deviceRecords.get(item.id);
      const candidate = strengthCorrection(old, this.strengthPlan(old));
      if (
        !candidate ||
        old.revision !== item.revision ||
        candidate.item.before !== item.before ||
        candidate.item.after !== item.after ||
        (replica && heads(replica).length !== 1)
      )
        throw Error('记录、记法或同步状态已变化，请重新核对。');
      localAnalysisSchema.parse(candidate.analysis);
      return { old, analysis: candidate.analysis };
    });
    this.backup(path.join(this.root, 'backups', 'before-strength-review-' + Date.now() + '.bodyjournal'));
    return this.transaction(() =>
      corrections.map(({ old, analysis }) => {
        const saved = this.commitRevision(
          old,
          { ...old, analysis },
          { userEdit: true, preserveStrength: true },
        );
        return { id: saved.id, revision: saved.revision };
      }),
    );
  }
  private localStatus(
    record: Pick<HealthRecord, 'kind' | 'text' | 'body'> & Partial<HealthRecord>,
    at: string,
  ) {
    if (record.kind !== 'training') return localRecordStatus(record);
    const { local: analysis } = this.strengthPlan({ ...record, occurredAt: at });
    const status: HealthRecord['status'] = !analysis
      ? 'pending'
      : analysis.questions.length
        ? 'needs_info'
        : 'ready';
    return { analysis, status };
  }
  markAnalysisQueued(id: string) {
    const r = this.record(id);
    if (r.deleted) return;
    this.db
      .prepare('UPDATE records SET doc=? WHERE id=?')
      .run(JSON.stringify({ ...r, analysisPending: true, analysisError: undefined }), id);
  }
  markAnalysisStarted(id: string, sourceRevision: number) {
    const r = this.record(id);
    if (r.deleted || r.revision !== sourceRevision) return;
    this.db
      .prepare('UPDATE records SET doc=? WHERE id=?')
      .run(
        JSON.stringify({
          ...r,
          analysisPending: true,
          analysisError: undefined,
          analysisAttemptedRevision: sourceRevision,
        }),
        id,
      );
  }
  markAnalysisFailure(id: string, sourceRevision: number, error: string) {
    const r = this.record(id);
    if (r.deleted || r.revision !== sourceRevision) return;
    this.db
      .prepare('UPDATE records SET doc=? WHERE id=?')
      .run(
        JSON.stringify({
          ...r,
          analysisPending: true,
          analysisError: error.slice(0, 2000),
          analysisAttemptedRevision: sourceRevision,
        }),
        id,
      );
  }
  migrateTrainingNotationParsing() {
    if (this.getConfig<boolean>('trainingNotationParsingV1')) return 0;
    this.refreshAutomaticMemories();
    const changes = this.records()
      .filter((r) => r.kind === 'training' && r.status === 'needs_info' && r.analysis?.engine === 'local')
      .flatMap((r) => {
        const notation = this.trainingNotation(r.text, r.occurredAt);
        if (!Object.keys(notation).length) return [];
        const parsed = this.localStatus(r, r.occurredAt);
        return parsed.analysis &&
          (parsed.analysis.questions.length < (r.analysis?.questions.length ?? 0) ||
            (parsed.analysis.sets?.length ?? 0) > (r.analysis?.sets?.length ?? 0))
          ? [{ r, parsed }]
          : [];
      });
    if (changes.length)
      this.backup(path.join(this.root, 'backups', `before-training-notation-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      for (const { r, parsed } of changes)
        this.commitRevision(r, {
          ...r,
          analysis: parsed.analysis,
          status: parsed.status,
          analysisPending: parsed.status !== 'ready',
          analysisError: undefined,
        });
      this.setConfig('trainingNotationParsingV1', true);
    });
    return changes.length;
  }
  migrateMealFollowupContext() {
    if (this.getConfig<boolean>('mealFollowupContextV1')) return 0;
    const changes = this.records()
      .filter(
        (r) =>
          r.kind === 'meal' &&
          r.followups?.length &&
          !r.followups.at(-1)?.previousAnalysis?.ingredients?.length,
      )
      .flatMap((r) => {
        const prior = this.history(r.id)
          .map((h) => h.record as HealthRecord)
          .find((p) => p.analysis?.ingredients?.length && r.text.startsWith(p.text));
        if (!prior?.analysis) return [];
        const followups = structuredClone(r.followups!);
        followups.at(-1)!.previousAnalysis = structuredClone(prior.analysis);
        return [{ r, followups }];
      });
    if (changes.length)
      this.backup(path.join(this.root, 'backups', `before-meal-followup-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      for (const { r, followups } of changes) this.commitRevision(r, { ...r, followups });
      this.setConfig('mealFollowupContextV1', true);
    });
    return changes.length;
  }
  migrateMealFormattingEdits() {
    if (this.getConfig<boolean>('mealFormattingEditsV1')) return 0;
    const changes = this.records()
      .filter((r) => r.kind === 'meal' && !r.analysis && !r.followups?.length)
      .flatMap((r) => {
        const prior = this.history(r.id)
          .map((h) => h.record as HealthRecord)
          .find(
            (p) =>
              p.status === 'ready' &&
              p.analysis?.ingredients?.length &&
              p.analysis.macros &&
              !p.analysis.unmatched?.length &&
              Date.parse(p.occurredAt) === Date.parse(r.occurredAt) &&
              JSON.stringify(p.body) === JSON.stringify(r.body) &&
              p.attachments.map((a) => a.sha256).join() === r.attachments.map((a) => a.sha256).join() &&
              sameMealDescription(p.text, r.text),
          );
        return prior?.analysis ? [{ r, analysis: prior.analysis }] : [];
      });
    if (changes.length)
      this.backup(path.join(this.root, 'backups', `before-meal-formatting-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      for (const { r, analysis } of changes)
        this.commitRevision(r, {
          ...r,
          analysis,
          status: 'ready',
          analysisPending: false,
          analysisError: undefined,
          analysisAttemptedRevision: undefined,
        });
      this.setConfig('mealFormattingEditsV1', true);
    });
    return changes.length;
  }
  migrateEnergyParsing() {
    if (this.getConfig<boolean>('energyParsingV1')) return 0;
    const corrections = this.records().flatMap((r) => {
      if (r.kind !== 'training' || r.analysis?.engine !== 'local' || !r.analysis.run) return [];
      const parsed = parseTraining(r.text),
        duration = inferSession(r.text, r.analysis.sets).durationMinutes;
      if (!parsed?.run) return [];
      const badDuration =
        !!duration &&
        r.analysis.run.minutes === duration &&
        parsed.run.minutes !== undefined &&
        parsed.run.minutes !== duration;
      const completion =
        r.analysis.training?.completion === 'unknown' && parsed.training?.completion === 'completed';
      if (!badDuration && !completion) return [];
      const analysis = {
        ...r.analysis,
        run: { ...r.analysis.run, ...(badDuration ? { minutes: parsed.run.minutes } : {}) },
        training: {
          ...(r.analysis.training ?? parsed.training!),
          ...(completion ? { completion: 'completed' as const } : {}),
        },
      };
      return [{ r, analysis }];
    });
    if (corrections.length)
      this.backup(path.join(this.root, 'backups', `before-energy-parsing-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      for (const { r, analysis } of corrections) this.commitRevision(r, { ...r, analysis });
      this.setConfig('energyParsingV1', true);
    });
    return corrections.length;
  }
  getSettings(): Settings {
    const raw = parseJSON<Omit<Settings, 'geminiModel'> & { geminiModel?: string }>(
      this.db.prepare('SELECT value FROM config WHERE key=?').get('settings')!.value,
    );
    return { ...raw, geminiModel: raw.geminiModel || 'gemini-flash-latest' };
  }
  setSettings(value: unknown) {
    const s = settingsSchema.parse(value),
      old = this.getConfig<Settings>('settings');
    this.db
      .prepare('INSERT INTO config VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('settings', JSON.stringify(s));
    if (
      this.energy &&
      !this.energy.mirroring &&
      (!old || old.goals.kcal !== s.goals.kcal || old.goals.protein !== s.goals.protein)
    )
      this.energy.rememberManualTarget(s.goals.kcal, s.goals.protein);
    if (this.energy && old?.timezone !== s.timezone) this.energy.invalidate();
    return s;
  }
  getConfig<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM config WHERE key=?').get(key);
    return row ? parseJSON<T>(row.value) : undefined;
  }
  setConfig(key: string, value: unknown) {
    this.db
      .prepare('INSERT INTO config VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }
  records(includeDeleted = false): HealthRecord[] {
    return this.db
      .prepare('SELECT doc FROM records')
      .all()
      .map((r) => parseJSON<HealthRecord>(r.doc))
      .filter((r) => includeDeleted || !r.deleted)
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  }
  record(id: string): HealthRecord {
    idSchema.parse(id);
    const r = this.db.prepare('SELECT doc FROM records WHERE id=?').get(id);
    if (!r) throw new Error('没有找到这条记录');
    return parseJSON(r.doc);
  }
  private putRecord(r: HealthRecord, fingerprint?: string) {
    if (fingerprint)
      this.db.prepare('INSERT INTO records VALUES(?,?,?)').run(r.id, JSON.stringify(r), fingerprint);
    else this.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify(r), r.id);
    this.energy?.invalidate();
  }
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  importEnvelope(
    input: unknown,
    sourceDir?: string,
    source = '桌面记录',
  ): { record: HealthRecord; duplicate: boolean } {
    return this.importRecord(input, sourceDir, source);
  }
  private importRecord(
    input: unknown,
    sourceDir: string | undefined,
    source: string,
    recoveredTime?: string,
  ): { record: HealthRecord; duplicate: boolean } {
    const e = envelopeSchema.parse(
      recoveredTime ? { ...(input as object), occurredAt: recoveredTime } : input,
    );
    if (e.textBase64 !== undefined) {
      const encoded = e.textBase64.replace(/\s/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0)
        throw new Error('记录文字编码不完整');
      e.text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(encoded, 'base64'));
      if (e.text.length > 100000) throw new Error('单条记录文字过长');
    }
    // A later iCloud download can change mtime; identity remains the original capture.
    const fp = sha256(JSON.stringify(recoveredTime ? { ...e, occurredAt: '' } : e));
    if (Object.hasOwn(this.purgedRecords(), e.id)) {
      return {
        record: {
          id: e.id,
          kind: e.kind,
          occurredAt: e.occurredAt,
          timezone: e.timezone,
          text: e.text,
          attachments: [],
          body: e.body ?? null,
          analysis: null,
          status: 'ready',
          revision: 1,
          createdAt: iso(),
          updatedAt: iso(),
          deleted: true,
          source,
        },
        duplicate: true,
      };
    }
    const existing = this.db.prepare('SELECT doc,fingerprint FROM records WHERE id=?').get(e.id);
    if (existing) {
      if (existing.fingerprint !== fp)
        throw new Error('同一个记录编号包含不同内容，请用新编号补录或在应用中修改。');
      return { record: parseJSON(existing.doc), duplicate: true };
    }
    if (!e.text.trim() && !e.body && !e.attachments?.length && !e.imageBase64)
      throw new Error('记录内容为空');
    const images = [...(e.attachments ?? [])];
    if (e.imageBase64?.trim()) images.push({ name: 'photo.jpg', base64: e.imageBase64 });
    const prepared: { attachment: Attachment; data: Buffer }[] = [];
    for (const img of images) {
      let data: Buffer;
      if (img.base64) {
        const base64 = img.base64.replace(/\s/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0)
          throw new Error('图片尚未同步完整');
        data = Buffer.from(base64, 'base64');
      } else {
        if (!img.path || !sourceDir) throw new Error('图片附件缺少路径');
        const full = safePath(sourceDir, img.path);
        if (!existsSync(full)) throw new Error('附件尚未同步');
        if (
          lstatSync(full).isSymbolicLink() ||
          !realpathSync(full).startsWith(realpathSync(sourceDir) + path.sep)
        )
          throw new Error('不接受记录目录之外的附件');
        if (statSync(full).size > 20 * 1024 * 1024) throw new Error('单张图片不能超过 20 MB');
        data = readFileSync(full);
      }
      const mime = sniffImage(data);
      const hash = sha256(data);
      if (img.sha256 && hash !== img.sha256) throw new Error('附件尚未同步完整，校验值不匹配');
      const file = `attachments/${e.id}/${hash}.${mime.split('/')[1]}`;
      prepared.push({ attachment: { name: path.basename(img.name), mime, sha256: hash, file }, data });
    }
    let body = e.body ?? (e.kind === 'body' ? parseBody(e.text) : null);
    if (body) body = bodySchema.parse(body);
    const resolved = e.dateLocked ? null : resolveRecordDate(e.text, e.occurredAt, e.timezone);
    const parsed = this.localStatus(
      { kind: e.kind, text: e.text, body },
      resolved?.occurredAt ?? e.occurredAt,
    );
    if (parsed.analysis)
      parsed.analysis = normalizeAnalysis(
        parsed.analysis,
        e.text,
        this.exerciseAliases(),
        this.exerciseRules(),
      );
    if (parsed.analysis) analysisSchema.parse(parsed.analysis);
    const r: HealthRecord = {
      id: e.id,
      kind: e.kind,
      occurredAt: resolved?.occurredAt ?? e.occurredAt,
      capturedAt: e.occurredAt,
      dateLocked: e.dateLocked,
      ...(resolved
        ? {
            dateResolution: {
              originalAt: e.occurredAt,
              matchedText: resolved.matchedText,
              dateOnly: resolved.dateOnly,
            },
          }
        : {}),
      ...(recoveredTime && !resolved ? { timeSource: 'file_modified' as const } : {}),
      timezone: e.timezone,
      text: e.text,
      attachments: prepared.map((p) => p.attachment),
      body,
      analysis: parsed.analysis,
      status: parsed.status,
      analysisPending: e.kind !== 'body' && (parsed.status !== 'ready' || prepared.length > 0),
      revision: 1,
      createdAt: iso(),
      updatedAt: iso(),
      deleted: false,
      source,
    };
    for (const p of prepared) atomicWrite(safePath(this.root, p.attachment.file), p.data);
    atomicWrite(
      path.join(this.root, 'raw', `${e.id}.json`),
      JSON.stringify(
        {
          ...e,
          ...(recoveredTime
            ? { occurredAt: '', timeRecovery: { source: 'file_modified', usedAt: recoveredTime } }
            : {}),
          attachments: r.attachments,
          imageBase64: undefined,
        },
        null,
        2,
      ),
    );
    this.transaction(() => {
      this.putRecord(r, fp);
      this.deviceRecords.userChange(r);
    });
    this.saveEpisode(r.text, r.occurredAt, { recordId: r.id, recordRevision: r.revision });
    this.refreshAutomaticMemories();
    return { record: r, duplicate: false };
  }
  importMany(envelopes: unknown[], source = '历史笔记'): HealthRecord[] {
    envelopes.forEach((e) => envelopeSchema.parse(e));
    return this.transaction(() => envelopes.map((e) => this.importEnvelope(e, undefined, source).record));
  }
  importInboxFile(file: string) {
    const inbox = this.getSettings().inbox;
    if (lstatSync(file).isSymbolicLink() || !realpathSync(file).startsWith(realpathSync(inbox) + path.sep))
      throw new Error('记录文件路径无效');
    const info = statSync(file);
    if (info.size > 40 * 1024 * 1024) throw new Error('单条记录过大');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    // v0.1's generated Shortcuts could omit their date. Only recover that exact
    // envelope shape; other malformed dates must still fail strict validation.
    const legacy =
      data?.version === 1 &&
      data.occurredAt === '' &&
      /^-[1-9]\d{6}$/.test(data.id) &&
      path.basename(file) === `${data.id}.health.json` &&
      typeof data.textBase64 === 'string' &&
      typeof data.imageBase64 === 'string' &&
      data.timezone === 'Asia/Shanghai';
    return this.importRecord(
      data,
      path.dirname(file),
      'iPhone / iCloud',
      legacy ? info.mtime.toISOString() : undefined,
    );
  }
  scanInbox(): typeof this.syncState {
    const result = { imported: 0, pending: 0, errors: [] as string[], at: iso() };
    const inbox = this.getSettings().inbox;
    if (!inbox || !existsSync(inbox)) {
      result.errors.push('尚未找到手机收件箱，请在设置中建立或选择文件夹。');
      this.syncState = result;
      return result;
    }
    const files: string[] = [];
    for (const entry of readdirSync(inbox, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) files.push(path.join(inbox, entry.name));
      if (entry.isDirectory()) {
        const f = path.join(inbox, entry.name, 'record.json');
        if (existsSync(f)) files.push(f);
      }
    }
    for (const file of files) {
      try {
        if (!this.importInboxFile(file).duplicate) result.imported++;
      } catch (e) {
        const msg = readableError(e);
        if (e instanceof SyntaxError || /尚未同步/.test(msg)) result.pending++;
        else result.errors.push(`${path.basename(file)}：${msg}`);
      }
    }
    this.syncState = { ...result, errors: result.errors.slice(0, 20) };
    return this.syncState;
  }
  revise(
    id: string,
    changes: Partial<Pick<HealthRecord, 'text' | 'occurredAt' | 'body' | 'deleted'>> & {
      followup?: { answer: string; questions: string[] };
    },
    expectedRevision: number,
  ) {
    if (changes.deleted !== undefined) z.boolean().parse(changes.deleted);
    const old = this.record(id);
    if (old.revision !== expectedRevision) {
      // An analysis may finish between opening the detail and saving an answer.
      // Rebase append-only answers only if the user's underlying input is unchanged.
      const row =
        changes.followup &&
        Object.keys(changes).every(
          (key) => key === 'followup' || changes[key as keyof typeof changes] === undefined,
        )
          ? this.db
              .prepare(
                "SELECT doc FROM revisions WHERE entity='record' AND id=? AND json_extract(doc,'$.revision')=? ORDER BY seq DESC LIMIT 1",
              )
              .get(id, expectedRevision)
          : undefined;
      const prior = row ? parseJSON<HealthRecord>(row.doc) : undefined;
      const input = (r: HealthRecord) =>
        JSON.stringify([r.text, r.occurredAt, r.body, r.attachments, r.deleted, r.followups]);
      if (!prior || input(prior) !== input(old)) throw new Error('记录已变化，请刷新后再修改。');
    }
    const followup = changes.followup
      ? z
          .object({
            answer: z.string().trim().min(1).max(10000),
            questions: z.array(z.string().max(500)).max(2),
          })
          .parse(changes.followup)
      : undefined;
    const newText = followup ? old.text + '\n\n补充：' + followup.answer : (changes.text ?? old.text);
    const checked = envelopeSchema.parse({
      version: 1,
      id: old.id,
      kind: old.kind,
      occurredAt: changes.occurredAt ?? old.occurredAt,
      timezone: old.timezone,
      text: newText,
      body: changes.body === null ? undefined : (changes.body ?? old.body ?? undefined),
    });
    const body = checked.body ?? (old.kind === 'body' ? parseBody(checked.text) : null);
    const manualDate = changes.occurredAt !== undefined;
    let resolved = null;
    if (
      !manualDate &&
      !old.dateLocked &&
      (changes.text !== undefined || !!followup) &&
      checked.text !== old.text
    ) {
      const fragment = checked.text.startsWith(old.text) ? checked.text.slice(old.text.length) : checked.text;
      resolved = resolveRecordDate(fragment, iso(), old.timezone);
      const original = resolveRecordDate(old.text, old.capturedAt ?? old.occurredAt, old.timezone);
      if (resolved && original?.matchedText === resolved.matchedText) resolved = null;
    }
    const contentChanged = checked.text !== old.text || JSON.stringify(body) !== JSON.stringify(old.body);
    const formattingOnly =
      contentChanged &&
      old.kind === 'meal' &&
      !followup &&
      old.status === 'ready' &&
      !!old.analysis?.ingredients?.length &&
      !!old.analysis.macros &&
      !old.analysis.unmatched?.length &&
      JSON.stringify(body) === JSON.stringify(old.body) &&
      !resolved &&
      Date.parse(checked.occurredAt) === Date.parse(old.occurredAt) &&
      sameMealDescription(old.text, checked.text);
    const updated = {
      ...old,
      text: checked.text,
      occurredAt: resolved?.occurredAt ?? checked.occurredAt,
      timeSource: manualDate || resolved ? undefined : old.timeSource,
      dateLocked: manualDate ? true : old.dateLocked,
      dateResolution: manualDate
        ? undefined
        : resolved
          ? { originalAt: old.occurredAt, matchedText: resolved.matchedText, dateOnly: resolved.dateOnly }
          : old.dateResolution,
      body,
      deleted: changes.deleted ?? old.deleted,
    };
    if (followup)
      updated.followups = [
        ...(old.followups ?? []),
        {
          answer: followup.answer,
          questions: old.analysis?.questions?.length ? old.analysis.questions : followup.questions,
          at: iso(),
          previousAnalysis: structuredClone(old.analysis ?? old.followups?.at(-1)?.previousAnalysis),
        },
      ].slice(-30);
    if (contentChanged) {
      updated.analysisError = undefined;
      updated.analysisAttemptedRevision = undefined;
      const manual =
        !!followup && old.kind === 'training' && old.analysis?.sets?.some((s) => s.basisSource === 'manual');
      const plan = old.kind === 'training' && !manual ? this.strengthPlan(updated) : undefined;
      if (plan) {
        updated.analysis = plan.local;
        updated.status = !plan.local ? 'pending' : plan.local.questions.length ? 'needs_info' : 'ready';
      } else if (!manual) Object.assign(updated, this.localStatus(updated, updated.occurredAt));
      const resolvedHere = !!plan && !old.attachments.length && authoritative(plan, updated);
      updated.analysisPending =
        !resolvedHere &&
        old.kind !== 'body' &&
        (!!followup ||
          updated.status !== 'ready' ||
          old.attachments.length > 0 ||
          (!!old.analysis && old.analysis.engine !== 'local'));
    }
    if (contentChanged && old.analysis?.activityOverrides) {
      const overrides = structuredClone(old.analysis.activityOverrides),
        duration = followup && old.kind === 'training' ? strengthDurationMinutes(followup.answer) : undefined;
      if (duration !== undefined) {
        overrides.training = { ...overrides.training, durationMinutes: duration };
        overrides.cleared = overrides.cleared?.filter((field) => field !== 'training.durationMinutes');
      }
      updated.analysis = withActivityOverrides(
        updated.analysis ?? {
          ...old.analysis,
          run: undefined,
          training: undefined,
          dailyActivity: undefined,
          sets: undefined,
        },
        overrides,
      );
    }
    if (contentChanged && old.kind === 'meal' && old.analysis?.ingredients?.some((i) => i.userCorrected))
      updated.analysis = {
        ...old.analysis,
        macros: null,
        summary: '原文已修改，保留手动食材更正，等待重新分析。',
        questions: [],
      };
    if (formattingOnly) {
      updated.analysis = old.analysis;
      updated.status = 'ready';
      updated.analysisPending = false;
      updated.analysisError = undefined;
      updated.analysisAttemptedRevision = undefined;
    }
    return this.commitRevision(old, updated, { userEdit: true });
  }
  private commitRevision(
    old: HealthRecord,
    updated: HealthRecord,
    options?: { skipInvalidate?: string[]; preserveStrength?: boolean; userEdit?: boolean },
  ): HealthRecord {
    const normalized = this.applyingDevice
      ? updated.analysis
      : updated.analysis
        ? withActivityOverrides(
            normalizeAnalysis(updated.analysis, updated.text, this.exerciseAliases(), this.exerciseRules()),
            updated.analysis.activityOverrides,
          )
        : updated.analysis;
    const analysis =
      normalized && options?.preserveStrength
        ? { ...normalized, sets: updated.analysis!.sets, training: updated.analysis!.training }
        : normalized;
    const next = { ...updated, analysis, revision: old.revision + 1, updatedAt: iso() };
    const result = this.transaction(() => {
      this.db
        .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
        .run('record', old.id, JSON.stringify(old), iso());
      this.putRecord(next);
      const existingReplica = this.deviceRecords.get(old.id);
      const conflicted = !!existingReplica && heads(existingReplica).length > 1;
      if (
        !this.applyingDevice &&
        (!conflicted || options?.userEdit) &&
        (options?.userEdit ||
          existingReplica?.ops.some((o) => o.record.detail) ||
          this.getConfig('personalLibraryEnabled'))
      )
        this.deviceRecords.userChange(next);
      this.invalidate(old.id, new Set(options?.skipInvalidate ?? []), next);
      return next;
    });
    this.db.prepare("DELETE FROM memory_episodes WHERE json_extract(doc,'$.recordId')=?").run(old.id);
    if (!updated.deleted)
      this.saveEpisode(updated.text, updated.occurredAt, { recordId: old.id, recordRevision: next.revision });
    this.refreshAutomaticMemories();
    return result;
  }
  applyDeviceRecord(
    wire: SyncRecord,
    previous?: SyncRecord,
    mode: 'change' | 'hydrate' | 'archive' = 'change',
  ) {
    const hydrating = mode === 'hydrate';
    const restoring = mode === 'archive';
    const found = this.db.prepare('SELECT doc FROM records WHERE id=?').get(wire.id);
    const incoming = wire.photos.flatMap((p, index) => {
      const file = 'attachments/' + wire.id + '/' + p.hash + '.' + p.mime.split('/')[1];
      return existsSync(safePath(this.root, file))
        ? [{ name: '照片 ' + (index + 1), file, sha256: p.hash, mime: p.mime }]
        : [];
    });
    const portionAnalysis = (r: HealthRecord) => {
      const ingredients = this.catalog.resolveIngredients(
        applyPortions(r.analysis?.ingredients ?? [], previous?.portions ?? [], wire.portions),
      );
      const base = r.analysis ?? {
        engine: 'local' as const,
        at: iso(),
        summary: '已接收人工核对的餐食分量',
        assumptions: [],
        questions: [],
      };
      return { ...base, ingredients, ...this.catalog.calculate(ingredients) };
    };
    const kind = wire.kind === 'steps' ? 'note' : wire.kind;
    const body = kind === 'body' ? (wire.body ?? null) : null;
    const activity =
      wire.kind === 'steps'
        ? {
            steps: wire.steps!,
            scope: 'all' as const,
            coverage: wire.stepCoverage ?? ('partial' as const),
            sourceApp: 'iPhone 手动记录',
          }
        : null;
    const stepAnalysis = activity
      ? {
          engine: 'local' as const,
          at: iso(),
          summary: `手动记录 ${activity.steps} 步`,
          questions: [],
          assumptions: [],
          dailyActivity: activity,
          activityOverrides: { dailyActivity: activity },
        }
      : null;
    const detail =
      hydrating && found
        ? undefined
        : wire.detail && { ...wire.detail, analysis: normalizeStoredEquipment(wire.detail.analysis) };
    const received = detail
      ? {
          mealLog: detail.mealLog,
          analysis: detail.analysis,
          status: detail.status,
          followups: detail.followups,
          analysisPending: detail.pending,
          dishId: detail.dishId,
          analysisError: undefined,
        }
      : {};
    this.applyingDevice = true;
    try {
      if (!found || restoring) {
        const parsed = detail
          ? { analysis: detail.analysis, status: detail.status }
          : stepAnalysis
            ? { analysis: stepAnalysis, status: 'ready' as const }
            : this.localStatus({ kind, text: wire.text, body }, wire.occurredAt);
        const r: HealthRecord = {
          id: wire.id,
          kind,
          text: wire.text,
          occurredAt: wire.occurredAt,
          timezone: wire.timezone,
          dateLocked: true,
          body,
          attachments: incoming,
          ...parsed,
          userPortions: wire.portions,
          deleted: wire.deleted,
          revision: 1,
          createdAt: iso(),
          updatedAt: iso(),
          source: 'iPhone 双向同步',
          analysisPending: kind !== 'body' && !activity,
        };
        if (detail)
          Object.assign(r, received, {
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
            revision: detail.revision,
          });
        else if (wire.portions.length) r.analysis = portionAnalysis(r);
        atomicWrite(
          path.join(this.root, 'raw', wire.id + '.json'),
          JSON.stringify({
            version: 1,
            id: r.id,
            kind: r.kind,
            text: r.text,
            occurredAt: r.occurredAt,
            timezone: r.timezone,
            body: wire.body,
            attachments: r.attachments,
          }),
        );
        this.putRecord(r, found ? undefined : sha256('device-sync/' + r.id));
        if (restoring && found)
          this.db.prepare("DELETE FROM memory_episodes WHERE json_extract(doc,'$.recordId')=?").run(r.id);
        if (!r.deleted)
          this.saveEpisode(r.text, r.occurredAt, { recordId: r.id, recordRevision: r.revision });
        if (!restoring) this.refreshAutomaticMemories();
        return;
      }
      let r = parseJSON<HealthRecord>(found.doc);
      if (
        !hydrating &&
        (r.text !== wire.text ||
          r.occurredAt !== wire.occurredAt ||
          r.deleted !== wire.deleted ||
          (kind === 'body' && JSON.stringify(r.body) !== JSON.stringify(body)))
      ) {
        r = this.revise(
          r.id,
          {
            text: wire.text,
            occurredAt: wire.occurredAt,
            deleted: wire.deleted,
            ...(kind === 'body' ? { body } : {}),
          },
          r.revision,
        );
      }
      if (
        !hydrating &&
        stepAnalysis &&
        (r.analysis?.dailyActivity?.steps !== activity!.steps ||
          r.analysis.dailyActivity.coverage !== activity!.coverage ||
          r.status !== 'ready')
      ) {
        r = this.commitRevision(r, { ...r, analysis: stepAnalysis, status: 'ready', analysisPending: false });
      }
      // An enrolled Mac record can also contain photos the user kept private.
      const fromPhone = r.source === 'iPhone 双向同步';
      const attachments = fromPhone
        ? incoming.map((a) => r.attachments.find((old) => old.sha256 === a.sha256) ?? a)
        : [...r.attachments];
      if (!fromPhone) {
        const remaining = [...r.attachments];
        for (const a of incoming) {
          const index = remaining.findIndex((old) => old.sha256 === a.sha256);
          if (index < 0) attachments.push(a);
          else remaining.splice(index, 1);
        }
      }
      const changedPhotos = JSON.stringify(attachments) !== JSON.stringify(r.attachments);
      const changedPortions =
        !hydrating && JSON.stringify(confirmedPortions(r)) !== JSON.stringify(wire.portions);
      const localDetail = detail ? detailOf(r) : undefined;
      const detailChanged =
        detail &&
        localDetail &&
        JSON.stringify({
          ...localDetail,
          revision: detail.revision,
          createdAt: detail.createdAt,
          updatedAt: detail.updatedAt,
        }) !== JSON.stringify(detail);
      if (changedPhotos || changedPortions || detailChanged || wire.timezone !== r.timezone) {
        this.commitRevision(r, {
          ...r,
          timezone: wire.timezone,
          attachments,
          userPortions: wire.portions,
          ...(changedPortions ? { analysis: portionAnalysis(r) } : {}),
          analysisPending: (changedPhotos && !wire.detail) || r.analysisPending,
          ...received,
        });
      }
    } finally {
      this.applyingDevice = false;
    }
  }
  undoRecord(id: string) {
    const old = this.record(id);
    const row = this.db
      .prepare("SELECT doc FROM revisions WHERE entity='record' AND id=? ORDER BY seq DESC LIMIT 1")
      .get(id);
    if (!row) throw new Error('这条记录还没有可撤销的修改');
    const prior = parseJSON<HealthRecord>(row.doc);
    return this.commitRevision(
      old,
      { ...prior, dateLocked: old.occurredAt !== prior.occurredAt ? true : prior.dateLocked },
      { userEdit: true },
    );
  }
  keepAnalysisHistory(
    original: HealthRecord,
    value: unknown,
    engine: Analysis['engine'],
    modelRun: ModelRun,
  ) {
    if (Object.hasOwn(this.purgedRecords(), original.id)) return;
    const { a } = parseAnalysisOutput(original, value, engine);
    a.memoryChanges = [];
    const { analysis } = finishRecordAnalysis(this, original, a, engine, false, modelRun);
    const item = historyResult.parse({
      id: randomUUID(),
      record: original.id,
      revision: original.revision,
      at: analysis.at,
      analysis,
    });
    this.setConfig('recordAnalysisHistory', [
      ...(this.getConfig<HistoryResult[]>('recordAnalysisHistory') ?? []),
      item,
    ]);
  }
  applyAnalysis(
    id: string,
    value: unknown,
    engine: Analysis['engine'],
    expectedRevision: number,
    manualMeal = false,
    modelRun?: ModelRun,
    recipes?: Recipe[],
    brands?: BrandLookup,
  ): HealthRecord {
    return this.transaction(() =>
      this.applyAnalysisAtomic(id, value, engine, expectedRevision, manualMeal, modelRun, recipes, brands),
    );
  }
  private applyAnalysisAtomic(
    id: string,
    value: unknown,
    engine: Analysis['engine'],
    expectedRevision: number,
    manualMeal = false,
    modelRun?: ModelRun,
    recipes?: Recipe[],
    brands?: BrandLookup,
  ): HealthRecord {
    const saved = this.record(id),
      old = refineQuickMealRecord(saved);
    if (old.revision !== expectedRevision)
      throw new Error('分析期间记录已修改，本次结果未覆盖新内容，请重新分析。');
    if (old.deleted) throw new Error('记录已删除');
    let { a, normalized } = parseAnalysisOutput(old, value, engine);
    // 分析结果里附带的长期记忆（补剂标签、记法、偏好等）：先校验原文依据与数字，再自动保存。
    const pendingChanges = a.memoryChanges ?? [];
    if (pendingChanges.length) {
      const saved: { id: string; text: string; kind: string }[] = [];
      for (const c of pendingChanges) {
        try {
          if (c.operation !== 'upsert')
            throw new MemoryCandidateError(
              '记录分析只支持保存明确的记忆；停用或目标修改请通过对话或档案完成。',
            );
          if (c.kind !== 'fact' && c.kind !== 'food')
            throw new MemoryCandidateError('分析中的记忆只能提交长期事实或常用食物，本次未保存。');
          if (!old.text.includes(c.evidenceQuote)) throw new MemoryCandidateError('引用没有出现在本次原文中');
          if (c.kind !== 'food' && !isPersonalEvidence(old.text, c.evidenceQuote))
            throw new MemoryCandidateError('引用来自转述或截图，缺少本人确认');
          const quoteNums = (c.evidenceQuote.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
          if (c.kind === 'food') {
            if (!c.food) throw new MemoryCandidateError('常用食物缺少名称或营养数据，本次未保存。');
            const values = [
              labelBasisOf(c.food).quantity,
              c.food.perServing.kcal,
              c.food.perServing.protein,
              c.food.perServing.carbs,
              c.food.perServing.fat,
            ];
            if (values.some((v) => !quoteNums.includes(v)))
              throw new MemoryCandidateError('常用食物的数字必须来自记录原文，本次未保存。');
            if (!normalizeFoodName(c.evidenceQuote).includes(normalizeFoodName(c.food.name)))
              throw new MemoryCandidateError('常用食物的名称必须来自记录原文，本次未保存。');
            const existing = this.memories().find(
              (m) => m.kind === 'food' && m.food && foodProductId(m.food) === foodProductId(c.food!),
            );
            const memory = this.saveMemory(
              {
                kind: 'food',
                text: foodText(c.food),
                topicKey: c.key,
                subject: c.subject,
                food: c.food,
                startsAt: old.occurredAt,
                expiresAt: null,
                sourceIds: [id],
                evidence: [
                  {
                    quote: c.evidenceQuote,
                    origin: 'record',
                    recordId: id,
                    recordRevision: old.revision + 1,
                    at: old.occurredAt,
                  },
                ],
                active: true,
                confirmed: true,
              },
              existing?.id,
            );
            saved.push({ id: memory.id, text: memory.text, kind: memory.kind });
          } else {
            if (!c.text) throw new MemoryCandidateError('分析中的长期事实缺少内容，本次未保存。');
            if ((c.text.match(/\d+(?:\.\d+)?/g) ?? []).some((n) => !quoteNums.includes(Number(n))))
              throw new MemoryCandidateError('分析中的记忆出现了原文未提供的数字，本次未保存。');
            const evidence: NonNullable<Memory['evidence']> = [
              {
                quote: c.evidenceQuote,
                origin: 'record',
                recordId: id,
                recordRevision: old.revision + 1,
                at: old.occurredAt,
              },
            ];
            const topic = memoryTopic(c.text, c.key),
              prior = this.memoriesAt(new Date(old.occurredAt)).find(
                (m) => m.topicKey === topic && m.subject === c.subject && m.kind === 'fact',
              );
            // These rules are rebuilt from the user's own statements, even when the model is offline.
            if (personalRuleTopic(topic) || statedRules(c.text).length) continue;
            if (
              topic === 'recording.training_notation' &&
              !Object.keys(detectTrainingNotation(c.evidenceQuote)).length
            )
              throw new MemoryCandidateError('记法更新缺少明确的原话依据，未保存。');
            const content =
              topic === 'recording.training_notation'
                ? mergeTrainingNotation(prior, { text: c.evidenceQuote, evidence })
                : { text: c.text, evidence };
            const memory = this.saveMemory({
              kind: 'fact',
              ...content,
              topicKey: topic,
              subject: c.subject,
              startsAt: old.occurredAt,
              expiresAt: null,
              sourceIds: [
                ...new Set([id, ...content.evidence.flatMap((e) => (e.recordId ? [e.recordId] : []))]),
              ],
              active: true,
              confirmed: true,
            });
            saved.push({ id: memory.id, text: memory.text, kind: memory.kind });
          }
        } catch (error) {
          if (engine === 'local' || !(error instanceof MemoryCandidateError)) throw error;
          normalized.memoryWarnings.push('已跳过附带记忆：' + error.message);
        }
      }
      a = { ...a, memoryChanges: [], memoryReceipt: saved };
    }
    const proposed = (a.memories ?? []).map((m) =>
      memoryInputSchema.parse({
        kind: m.kind,
        text: m.text,
        startsAt: old.occurredAt,
        expiresAt:
          m.kind === 'state'
            ? (m.expiresAt ?? new Date(Date.parse(old.occurredAt) + 7 * 86400000).toISOString())
            : null,
        sourceIds: [id],
        evidence: [
          old.text.includes(m.text)
            ? {
                quote: m.text,
                origin: 'record',
                recordId: id,
                recordRevision: old.revision + 1,
                at: old.occurredAt,
              }
            : { quote: '', origin: 'unknown' },
        ],
        active: true,
        confirmed: false,
      }),
    );
    const evidence = engine === 'local' ? old : { ...old, attachments: old.attachments.slice(0, 4) };
    const { analysis, status } = finishRecordAnalysis(this, evidence, a, engine, manualMeal, modelRun, brands);
    const r = this.commitRevision(
      saved,
      {
        ...old,
        mealLog: withPredictions(old, analysis, !!old.attachments.length, recipes),
        ...(manualMeal ? { userPortions: editedPortions(old, analysis.ingredients ?? []) } : {}),
        analysis,
        analysisPending: false,
        analysisError: undefined,
        analysisAttemptedRevision: old.revision + 1,
        status,
      },
      { skipInvalidate: analysis.memoryReceipt?.map((m) => m.id) ?? [], userEdit: manualMeal },
    );
    for (const m of proposed) this.saveMemory(m);
    return r;
  }
  adjustMeal(id: string, revision: number, change: Adjustment) {
    const old = this.record(id);
    if (old.revision !== revision) throw Error('记录已更新，请重新打开后调整。');
    const next = adjustMeal(old, change, this.catalog);
    if (!change.remove) next.userPortions = editedPortions(old, next.analysis!.ingredients!);
    return this.commitRevision(old, next, { userEdit: true });
  }
  recoverSwimmingAnalyses() {
    // The old enum rejected swimming before saving the result. Recover only
    // failed text records with enough original evidence for a local analysis.
    const failed = this.db
      .prepare(
        "SELECT doc FROM records WHERE json_extract(doc,'$.kind')='training' AND coalesce(json_extract(doc,'$.deleted'),0)=0 AND json_extract(doc,'$.status')='pending' AND json_extract(doc,'$.analysisError') LIKE 'run.activity: Invalid option:%'",
      )
      .all();
    return this.transaction(() => {
      let recovered = 0;
      for (const row of failed) {
        const record = parseJSON<HealthRecord>(row.doc);
        if (record.attachments.length || record.analysis) continue;
        const { analysis, status } = this.localStatus(record, record.occurredAt);
        if (
          status !== 'ready' ||
          analysis?.run?.activity !== 'swimming' ||
          analysis.run.completion !== 'completed' ||
          !analysisSchema.safeParse(analysis).success
        )
          continue;
        this.applyAnalysis(record.id, analysis, 'local', record.revision);
        recovered++;
      }
      return recovered;
    });
  }
  migrateCardio() {
    if (this.getConfig('cardioV1')) return 0;
    const changes = this.records().flatMap((record) => {
      const run = recordCardio(record);
      return run && JSON.stringify(run) !== JSON.stringify(record.analysis?.run) ? [{ record, run }] : [];
    });
    if (changes.length)
      this.backup(path.join(this.root, 'backups', `before-cardio-${Date.now()}.bodyjournal`));
    this.transaction(() => {
      for (const { record, run } of changes)
        this.commitRevision(
          record,
          { ...record, analysis: { ...record.analysis!, run } },
          { preserveStrength: true },
        );
      this.setConfig('cardioV1', true);
    });
    return changes.length;
  }
  updateActivity(value: unknown): HealthRecord {
    const p = z
      .object({
        id: idSchema,
        revision: z.number().int().positive(),
        run: z.record(z.string(), z.unknown()).optional(),
        trainingMinutes: z.number().positive().max(1440).nullable().optional(),
        dailyActivity: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .parse(value);
    const old = this.record(p.id);
    if (old.deleted) throw new Error('记录已删除');
    if (old.revision !== p.revision) throw new Error('记录已变化，请刷新后再修改。');
    if (!['training', 'note'].includes(old.kind)) throw new Error('这类记录没有活动数据');
    const initial = old.analysis ?? {
      summary: '手动补充活动数据',
      questions: [],
      assumptions: [],
      engine: 'local' as const,
      at: iso(),
    };
    const analysis = editActivityAnalysis(
      {
        ...initial,
        ...(p.trainingMinutes !== undefined && !initial.training
          ? { training: inferSession(old.text, initial.sets) }
          : {}),
      },
      p,
    );
    return this.commitRevision(
      old,
      { ...old, analysis, status: analysis.questions.length ? 'needs_info' : 'ready' },
      { preserveStrength: true },
    );
  }
  private invalidate(id: string, skip: Set<string> = new Set(), updatedRecord?: HealthRecord) {
    for (const m of this.messages())
      if (m.sources.some((s) => s.id === id)) this.putMessage({ ...m, stale: true });
    for (const m of this.memories()) {
      if (skip.has(m.id) || !m.sourceIds.includes(id)) continue;
      if (
        updatedRecord &&
        !updatedRecord.deleted &&
        m.kind === 'fact' &&
        m.confirmed &&
        m.topicKey?.startsWith('recording.')
      ) {
        const evidence = m.evidence?.filter((e) => e.recordId === id && e.quote);
        if (evidence?.length && evidence.every((e) => updatedRecord.text.includes(e.quote))) continue;
      }
      if (
        updatedRecord &&
        !updatedRecord.deleted &&
        m.confirmed &&
        (m.kind === 'food' || m.kind === 'fact') &&
        m.autoManaged === undefined
      ) {
        const linked = (m.evidence ?? []).filter((e) => e.recordId === id && !!e.quote);
        if (linked.length > 0 && linked.every((e) => updatedRecord.text.includes(e.quote))) continue;
      }
      this.db
        .prepare('UPDATE memories SET doc=? WHERE id=?')
        .run(JSON.stringify({ ...m, stale: true }), m.id);
    }
    this.invalidateMemoryAnswers();
  }
  memories(): Memory[] {
    return this.db
      .prepare('SELECT doc FROM memories')
      .all()
      .map((r) => parseJSON<Memory>(r.doc));
  }
  private migrateMemoryReliability() {
    const groups = new Map<string, Memory[]>();
    for (const old of this.memories()) {
      const m: Memory = {
        ...old,
        revision: old.revision ?? 1,
        topicKey: memoryTopic(old.text, old.topicKey),
        evidence: old.evidence ?? [{ quote: '', origin: 'unknown' }],
      };
      this.db.prepare('UPDATE memories SET doc=? WHERE id=?').run(JSON.stringify(m), m.id);
      if (m.topicKey && m.active && !m.stale && m.kind !== 'food') {
        const key = `${m.kind}:${m.topicKey}:${m.subject ?? ''}`;
        groups.set(key, [...(groups.get(key) ?? []), m]);
      }
    }
    for (const group of groups.values())
      if (group.length > 1) {
        group.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
        for (const m of group.slice(1)) {
          this.db
            .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
            .run('memory', m.id, JSON.stringify(m), iso());
          this.db
            .prepare('UPDATE memories SET doc=? WHERE id=?')
            .run(
              JSON.stringify({
                ...m,
                active: false,
                autoManaged: false,
                revision: memoryRevision(m) + 1,
                updatedAt: iso(),
              }),
              m.id,
            );
        }
      }
  }
  memoryHistory(id: string) {
    idSchema.parse(id);
    return this.db
      .prepare("SELECT doc,at FROM revisions WHERE entity='memory' AND id=? ORDER BY seq DESC LIMIT 100")
      .all(id)
      .map((r) => ({ at: String(r.at), memory: parseJSON<Memory>(r.doc) }));
  }
  memoriesAt(at = new Date()): Memory[] {
    return this.memories().flatMap((current) => {
      if (current.stale) return [];
      if (
        Math.max(Date.parse(current.startsAt), Date.parse(current.versionStartsAt ?? current.startsAt)) <=
          +at &&
        (current.active || !current.updatedAt || Date.parse(current.updatedAt) <= +at)
      )
        return [current];
      const previous = this.db
        .prepare("SELECT doc FROM revisions WHERE entity='memory' AND id=?")
        .all(current.id)
        .map((r) => parseJSON<Memory>(r.doc))
        .filter((m) => Math.max(Date.parse(m.startsAt), Date.parse(m.versionStartsAt ?? m.startsAt)) <= +at)
        .sort((a, b) => memoryRevision(b) - memoryRevision(a))[0];
      return previous ? [previous] : [];
    });
  }
  invalidateMemoryAnswers(changedId?: string) {
    const memories = this.memories(),
      now = new Date();
    for (const m of this.messages()) {
      if (m.stale || m.role !== 'assistant') continue;
      const at = m.contextReceipt?.period ? new Date(m.contextReceipt.period.asOf) : now;
      const available = m.contextReceipt?.period ? this.memoriesAt(at) : memories;
      const invalid = m.memoryDependency?.some((d) => {
        const current = available.find((x) => x.id === d.id);
        return (
          !current ||
          !validMemory(current, at) ||
          memoryRevision(current) !== d.revision ||
          current.text !== d.text
        );
      });
      const legacy = changedId && !m.memoryDependency && m.text.includes(`[记忆:${changedId}]`);
      if (invalid || legacy) this.putMessage({ ...m, stale: true });
    }
  }
  retiredMemoryMessageIds() {
    const retired = new Set<string>();
    const memories = this.memories(),
      ids = new Set(memories.map((m) => m.id));
    for (const m of memories) {
      const current = new Set(
        validMemory(m)
          ? (m.evidence?.flatMap((e) => (e.messageId ? [e.messageId] : [])) ??
              m.sourceMessageIds?.slice(-1) ??
              [])
          : [],
      );
      for (const id of [
        ...(m.sourceMessageIds ?? []),
        ...this.memoryHistory(m.id).flatMap((h) => h.memory.sourceMessageIds ?? []),
      ])
        if (!current.has(id)) retired.add(id);
    }
    // Tidy can remove an expired row, but its original conversation must remain retired.
    for (const row of this.db.prepare("SELECT id,doc FROM revisions WHERE entity='memory'").all())
      if (!ids.has(String(row.id))) {
        const m = parseJSON<Memory>(row.doc);
        for (const id of m.sourceMessageIds ?? []) retired.add(id);
      }
    return retired;
  }
  saveMemory(input: unknown, id?: string): Memory {
    const p = memoryInputSchema.parse(input);
    if (p.kind === 'fact' && !p.confirmed) throw new Error('长期事实需要来自你的确认');
    p.topicKey = memoryTopic(p.text, p.topicKey);
    if (p.kind === 'fact' && /这周|本周|这几天|暂时/.test(p.text)) {
      p.kind = 'state';
      p.expiresAt ??= new Date(Date.parse(p.startsAt) + 7 * 86400000).toISOString();
    }
    if (p.kind === 'fact' && !p.confirmed) throw new Error('长期事实需要来自你的确认');
    p.sourceIds.forEach((i) => this.record(i));
    const all = this.memories();
    const old = id
      ? all.find((m) => m.id === id)
      : p.kind !== 'food' && p.topicKey
        ? all.find(
            (m) =>
              memoryTopic(m.text, m.topicKey) === p.topicKey && m.subject === p.subject && m.kind === p.kind,
          )
        : undefined;
    if (id && !old) throw new Error('未找到这条记忆');
    if (p.kind === 'food') {
      if (!p.topicKey && old?.topicKey) p.topicKey = memoryTopic(p.text, old.topicKey);
      if (!p.food) throw new Error('常用食物需要名称、每份克数和营养数据');
      if (
        all.some(
          (m) =>
            m.id !== old?.id &&
            m.kind === 'food' &&
            m.food &&
            foodProductId(m.food) === foodProductId(p.food!),
        )
      )
        throw new Error('已有同名常用食物，请直接编辑那一条。');
      if (
        old?.kind === 'food' &&
        old.food &&
        old.food.name.length <= 150 &&
        normalizeFoodName(old.food.name) !== normalizeFoodName(p.food.name)
      ) {
        const others = all
          .filter((m) => m.id !== old.id && m.kind === 'food' && m.food && validMemory(m))
          .map((m) => m.food!);
        if (!matchFoodPreset(others, old.food.name)) {
          const existingAliases = p.food.aliases ?? [];
          if (!existingAliases.some((a) => normalizeFoodName(a) === normalizeFoodName(old.food!.name))) {
            p.food = { ...p.food, aliases: [...existingAliases, old.food.name].slice(0, 20) };
          }
        }
      }
    } else if (!old) {
      const text = normalizeFoodName(p.text);
      if (
        all.some(
          (m) =>
            m.active &&
            !m.stale &&
            m.kind !== 'food' &&
            m.autoManaged !== true &&
            normalizeFoodName(m.text) === text,
        )
      )
        throw new Error('已有相同内容的记忆，无需重复添加。');
    }
    if (old)
      this.db
        .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
        .run('memory', old.id, JSON.stringify(old), iso());
    const m: Memory = {
      ...old,
      ...p,
      id: old?.id ?? randomUUID(),
      versionStartsAt: old && p.startsAt === old.startsAt ? iso() : p.startsAt,
      revision: old ? memoryRevision(old) + 1 : 1,
      updatedAt: iso(),
      supersedesRevision: old ? memoryRevision(old) : undefined,
      evidence: p.evidence ??
        (old?.text === p.text ? old?.evidence : undefined) ?? [{ quote: p.text, origin: 'user', at: iso() }],
      stale: false,
      ...(old?.autoKey ? { autoManaged: false } : {}),
    };
    this.db
      .prepare('INSERT INTO memories VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc')
      .run(m.id, JSON.stringify(m));
    this.invalidateMemoryAnswers(m.id);
    return m;
  }
  foodPresets(at = new Date()): FoodPreset[] {
    return this.memoriesAt(at)
      .filter((m) => m.kind === 'food' && m.food && validMemory(m, at))
      .map((m) => m.food!);
  }
  upsertSyncedFoodMemory(incoming: Memory): boolean {
    if (incoming.kind !== 'food' || !incoming.food) return false;
    const all = this.memories();
    const pid = foodProductId(incoming.food);
    const old =
      all.find((m) => m.id === incoming.id) ??
      all.find((m) => m.kind === 'food' && m.food && foodProductId(m.food) === pid);
    const inTime = Date.parse(incoming.updatedAt ?? incoming.startsAt) || 0;
    const oldTime = old ? Date.parse(old.updatedAt ?? old.startsAt) || 0 : 0;
    if (
      old &&
      oldTime >= inTime &&
      JSON.stringify(old.food) === JSON.stringify(incoming.food) &&
      old.active === incoming.active
    )
      return false;
    if (old && oldTime > inTime) return false;
    const safeSourceIds = (incoming.sourceIds ?? []).filter(
      (id) => !!this.db.prepare('SELECT 1 FROM records WHERE id=?').get(id),
    );
    const safeEvidence = (
      incoming.evidence ?? [
        { quote: incoming.text, origin: 'user' as const, at: incoming.updatedAt ?? incoming.startsAt },
      ]
    ).map((ev) =>
      ev.recordId && !this.db.prepare('SELECT 1 FROM records WHERE id=?').get(ev.recordId)
        ? { ...ev, recordId: undefined, recordRevision: undefined }
        : ev,
    );
    const merged: Memory = {
      ...old,
      ...incoming,
      id: old?.id ?? incoming.id,
      sourceIds: safeSourceIds,
      sourceMessageIds: (incoming.sourceMessageIds ?? []).filter(
        (id) => !!this.db.prepare('SELECT 1 FROM messages WHERE id=?').get(id),
      ),
      evidence: safeEvidence,
      revision: old ? Math.max(memoryRevision(old) + 1, incoming.revision ?? 1) : (incoming.revision ?? 1),
      updatedAt: incoming.updatedAt ?? iso(),
      stale: false,
    };
    memoryInputSchema.parse(merged);
    this.transaction(() => {
      if (old)
        this.db
          .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
          .run('memory', old.id, JSON.stringify(old), iso());
      this.db
        .prepare('INSERT INTO memories VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc')
        .run(merged.id, JSON.stringify(merged));
    });
    this.invalidateMemoryAnswers(merged.id);
    return true;
  }
  dishDefinitions(): DishDefinition[] {
    return this.getConfig<DishDefinition[]>('dishDefinitions') ?? [];
  }
  commonDishes(at?: Date): CommonDish[] {
    const records = this.records().filter(
      (r) => r.kind === 'meal' && (!at || Date.parse(r.occurredAt) <= +at),
    );
    return commonDishesFromRecords(records, this.dishDefinitions(), this.getSettings().timezone);
  }
  recordsWithDishes(includeDeleted = false): HealthRecord[] {
    const dishes = this.commonDishes(),
      ids = new Map(dishes.flatMap((d) => d.recordIds.map((id) => [id, d.id] as const)));
    return this.records(includeDeleted).map((r) => ({
      ...r,
      ...(ids.has(r.id) ? { dishId: ids.get(r.id) } : {}),
    }));
  }
  saveDishes(values: unknown[]) {
    return this.transaction(() => values.map((value) => this.saveDish(value)));
  }
  saveDish(value: unknown) {
    const p = dishInputSchema.parse(value),
      definitions = this.dishDefinitions(),
      derived = this.commonDishes();
    const wantedId = p.id ?? (p.name ? stableDishId(p.name, p.brand) : undefined),
      base = wantedId
        ? (definitions.find((d) => d.id === wantedId) ?? derived.find((d) => d.id === wantedId))
        : undefined;
    if (p.id && !base) throw new Error('未找到这组餐食，请刷新后重试。');
    const name = p.name ?? base?.name;
    if (!name) throw new Error('请填写这款餐食的名称。');
    const brand = p.brand === undefined ? base?.brand : p.brand || undefined;
    const id = p.id ?? stableDishId(name, brand),
      recordIds = [...new Set(p.recordIds ?? base?.recordIds ?? [])];
    if (!recordIds.length) throw new Error('至少需要一条已有餐食记录作为依据。');
    const records = recordIds.map((id) => this.record(id));
    if (records.some((r) => r.kind !== 'meal')) throw new Error('只有饮食记录可归为同款餐食。');
    const aliases = [
      ...new Set([
        ...(p.aliases ?? [
          ...(base?.aliases ?? []),
          ...records.map((r) => primaryDishName(r.text)).filter((v): v is string => !!v),
        ]),
        ...(base?.name && base.name !== name ? [base.name] : []),
      ]),
    ];
    const next: DishDefinition = {
      id,
      name,
      ...(brand ? { brand } : {}),
      aliases,
      recordIds,
      recordKeys: Object.fromEntries(records.map((r) => [r.id, dishRecordKey(r)])),
      active: p.active ?? base?.active ?? true,
    };
    const checked = dishDefinitionsSchema.parse([...definitions.filter((d) => d.id !== id), next]);
    return this.transaction(() => {
      this.setConfig('dishDefinitions', checked);
      this.refreshAutomaticMemories();
      return this.commonDishes().find((d) => d.id === id) ?? next;
    });
  }
  ignoredFoodCandidates(): string[] {
    return (this.getConfig<string[]>('ignoredFoodCandidates') ?? []).filter((x) => typeof x === 'string');
  }
  ignoreFoodCandidate(value: unknown) {
    const name = z.string().trim().min(1).max(80).parse(value),
      ignored = this.ignoredFoodCandidates();
    if (!ignored.includes(name)) this.setConfig('ignoredFoodCandidates', [...ignored, name]);
    return { ignored: this.ignoredFoodCandidates() };
  }
  migrateFoodRenameAliases() {
    const activeFoods = this.memories().filter((m) => m.kind === 'food' && m.food && validMemory(m));
    if (!activeFoods.length) return 0;
    const allPresets = activeFoods.map((m) => m.food!);
    let updatedCount = 0;
    this.transaction(() => {
      for (const m of activeFoods) {
        const historyRows = this.db
          .prepare("SELECT doc FROM revisions WHERE entity='memory' AND id=? ORDER BY seq ASC")
          .all(m.id);
        if (!historyRows.length) continue;
        const aliases = [...(m.food!.aliases ?? [])];
        let changed = false;
        for (const row of historyRows) {
          const prior = parseJSON<Memory>(row.doc);
          const priorNames = [prior.food?.name, ...(prior.food?.aliases ?? [])].filter(
            (x): x is string => !!x && x.trim().length > 0 && x.trim().length <= 150,
          );
          for (const oldName of priorNames) {
            if (normalizeFoodName(oldName) === normalizeFoodName(m.food!.name)) continue;
            if (aliases.some((a) => normalizeFoodName(a) === normalizeFoodName(oldName))) continue;
            if (matchFoodPreset(allPresets, oldName)) continue;
            if (aliases.length < 20) {
              aliases.push(oldName.trim());
              changed = true;
            }
          }
        }
        if (changed) {
          const nextFood = { ...m.food!, aliases };
          this.db
            .prepare('UPDATE memories SET doc=? WHERE id=?')
            .run(JSON.stringify({ ...m, food: nextFood }), m.id);
          updatedCount++;
        }
      }
      const unlinked = this.foodCandidates(false).filter(
        (c) => c.name.trim().length > 0 && c.name.trim().length <= 150,
      );
      if (unlinked.length) {
        const refreshedFoods = this.memories().filter((m) => m.kind === 'food' && m.food && validMemory(m));
        const refreshedPresets = refreshedFoods.map((m) => m.food!);
        for (const c of unlinked) {
          if (matchFoodPreset(refreshedPresets, c.name)) continue;
          const cp = foodCandidatePreset(c),
            cb = labelBasisOf(cp),
            cn = normalizeFoodName(c.name);
          const matches = refreshedFoods.filter((m) => {
            if (m.sourceIds.length > 0) return false;
            const f = m.food!,
              fb = labelBasisOf(f);
            if (fb.unit !== cb.unit || fb.quantity !== cb.quantity) return false;
            if (
              f.perServing.kcal !== cp.perServing.kcal ||
              f.perServing.protein !== cp.perServing.protein ||
              f.perServing.carbs !== cp.perServing.carbs ||
              f.perServing.fat !== cp.perServing.fat
            )
              return false;
            const fn = normalizeFoodName(`${f.brand ?? ''}${f.name}`);
            if (isWaterBasedDrink(c.name) && isWaterBasedDrink(`${f.brand ?? ''} ${f.name}`)) return true;
            for (let i = 0; i <= fn.length - 2; i++) if (cn.includes(fn.slice(i, i + 2))) return true;
            return false;
          });
          if (matches.length === 1) {
            const target = matches[0],
              aliases = [...(target.food!.aliases ?? [])];
            if (aliases.length < 20 && !aliases.some((a) => normalizeFoodName(a) === cn)) {
              aliases.push(c.name.trim());
              const sourceIds = [...new Set([...target.sourceIds, ...(c.recordIds ?? [])])].slice(0, 100);
              this.db
                .prepare('UPDATE memories SET doc=? WHERE id=?')
                .run(JSON.stringify({ ...target, sourceIds, food: { ...target.food!, aliases } }), target.id);
              updatedCount++;
            }
          }
        }
      }
    });
    return updatedCount;
  }
  // 档案中的推荐只统计独立食物；餐食配菜和烹调油不因出现在其他记录中就成为独立食品。
  foodCandidates(includeDishComponents = true): FoodCandidate[] {
    const activeFoodMemories = this.memories().filter((m) => m.kind === 'food' && m.food && validMemory(m));
    const coveredRecords = new Set(activeFoodMemories.flatMap((m) => m.sourceIds));
    const historicalNames = new Set<string>();
    for (const m of activeFoodMemories) {
      for (const row of this.db
        .prepare("SELECT doc FROM revisions WHERE entity='memory' AND id=?")
        .all(m.id)) {
        const prior = parseJSON<Memory>(row.doc);
        if (prior.food?.name) historicalNames.add(normalizeFoodName(prior.food.name));
        for (const a of prior.food?.aliases ?? []) historicalNames.add(normalizeFoodName(a));
      }
    }
    const presets = this.foodPresets(),
      ignored = new Set(this.ignoredFoodCandidates().map(normalizeFoodName));
    const records = this.records().filter((r) => !r.deleted && r.kind === 'meal');
    const wholeRecords = new Set(
      includeDishComponents ? [] : this.commonDishes().flatMap((d) => d.recordIds),
    );
    // Older analyses may omit roles. All ingredients of known meals help identify their components.
    const dishIngredients = new Set(
      records
        .filter((r) => wholeRecords.has(r.id))
        .flatMap((r) => (r.analysis?.ingredients ?? []).map((i) => normalizeFoodName(i.name))),
    );
    const groups = new Map<string, { latest: FoodCandidate; meals: Set<string>; days: Set<string> }>();
    const zone = this.getSettings().timezone;
    for (const r of records) {
      if (wholeRecords.has(r.id) || coveredRecords.has(r.id)) continue;
      const items = r.analysis?.ingredients ?? [],
        order = standaloneDrinkName(r.text, items);
      for (const ing of items) {
        const ingredientKey = normalizeFoodName(ing.name);
        if (
          !includeDishComponents &&
          (ing.excludedFromTotal ||
            ing.role === 'component' ||
            ing.role === 'added_fat' ||
            (ing.role !== 'whole_dish' && (ing.compositionGroup || dishIngredients.has(ingredientKey))))
        )
          continue;
        const name = order ?? ing.name,
          key = normalizeFoodName(name);
        if (
          !key ||
          ignored.has(key) ||
          ignored.has(ingredientKey) ||
          historicalNames.has(key) ||
          matchFoodPreset(presets, name) ||
          (order ? !!matchDrinkOrderPreset(presets, order) : false) ||
          matchFoodPreset(presets, ing.name, ing.productId)
        )
          continue;
        const n = ing.nutrition,
          amount = ingredientAmount(ing);
        let basis = n?.labelBasis,
          values = n?.perBasis,
          per100g = n?.per100g,
          source: FoodCandidate['source'] = isEstimatedNutrition(n) ? 'estimate' : n?.source ?? 'estimate';
        if (!basis || !values) {
          if (!per100g && ing.foodId !== null) {
            const f = this.catalog.get(ing.foodId);
            if (f && f.kcal !== null && f.protein !== null && f.carbs !== null && f.fat !== null) {
              per100g = {
                kcal: { low: f.kcal, high: f.kcal },
                protein: { low: f.protein, high: f.protein },
                carbs: { low: f.carbs, high: f.carbs },
                fat: { low: f.fat, high: f.fat },
              };
              source = 'catalog';
            }
          }
          if (!per100g) continue;
          basis = { quantity: 100, unit: 'g' };
          values = per100g;
        }
        const sample: FoodCandidate = {
          name,
          meals: 0,
          days: 0,
          latestAt: r.occurredAt,
          source,
          latestAmount: amount,
          labelBasis: basis,
          perBasis: values,
          ...(ing.grams.high > 0 ? { latestGrams: ing.grams } : {}),
          ...(per100g ? { per100g } : {}),
          ...(n?.densityGramsPerMl ? { densityGramsPerMl: n.densityGramsPerMl } : {}),
        };
        const group = groups.get(key) ?? {
          latest: sample,
          meals: new Set<string>(),
          days: new Set<string>(),
        };
        group.meals.add(r.id);
        group.days.add(journalDay(r.occurredAt, zone));
        if (Date.parse(r.occurredAt) >= Date.parse(group.latest.latestAt)) group.latest = sample;
        groups.set(key, group);
      }
    }
    return [...groups.values()]
      .filter((g) => g.meals.size >= 2)
      .map((g) => ({ ...g.latest, meals: g.meals.size, days: g.days.size, recordIds: [...g.meals] }))
      .sort((a, b) => b.meals - a.meals || Date.parse(b.latestAt) - Date.parse(a.latestAt))
      .slice(0, 12);
  }
  exerciseAliases(): ExerciseAlias[] {
    return this.getConfig<ExerciseAlias[]>('exerciseAliases') ?? [];
  }
  exerciseRules(): ExerciseRules {
    const v = this.getConfig<ExerciseRules>('exerciseRules');
    const overrides =
      v && typeof v === 'object' && v.overrides && typeof v.overrides === 'object'
        ? Object.fromEntries(
            Object.entries(v.overrides).filter(([, b]) =>
              ['total', 'per_hand', 'machine', 'bodyweight', 'unknown'].includes(String(b)),
            ),
          )
        : {};
    return {
      archived: Array.isArray(v?.archived)
        ? v.archived.filter((x): x is string => typeof x === 'string')
        : [],
      overrides,
    };
  }
  private normalizedRecords(aliases: ExerciseAlias[], rules: ExerciseRules) {
    return this.records()
      .filter((r) => r.analysis?.sets?.length)
      .map((r) => ({ before: r, analysis: normalizeAnalysis(r.analysis!, r.text, aliases, rules) }))
      .filter((x) => JSON.stringify(x.before.analysis) !== JSON.stringify(x.analysis));
  }
  private applyNormalized(updates: { before: HealthRecord; analysis: Analysis }[]) {
    return this.transaction(() => {
      for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
      return updates.length;
    });
  }
  saveExerciseRules(value: unknown) {
    const rules = z
      .object({
        archived: z.array(z.string().trim().min(1).max(100)).max(500).default([]),
        overrides: z
          .record(
            z.string().trim().min(1).max(100),
            z.enum(['per_hand', 'total', 'machine', 'bodyweight', 'unknown']),
          )
          .default({}),
      })
      .parse(value);
    const previous = this.exerciseRules(),
      basisChanged = JSON.stringify(previous.overrides) !== JSON.stringify(rules.overrides);
    const updates = basisChanged ? this.normalizedRecords(this.exerciseAliases(), rules) : [];
    return this.transaction(() => {
      this.setConfig('exerciseRules', rules);
      for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
      return { rules, updatedRecords: updates.length };
    });
  }
  deleteExerciseAlias(raw: string) {
    const name = z.string().trim().min(1).max(200).parse(raw);
    const aliases = this.exerciseAliases();
    if (!aliases.some((a) => a.raw === name)) throw new Error('这条手动归类不存在，可能已经被删除。');
    const next = aliases.filter((a) => a.raw !== name),
      rules = this.exerciseRules();
    const affected = this.records().filter((r) =>
      r.analysis?.sets?.some((s) => (s.originalExercise ?? s.exercise) === name),
    );
    const updates = affected.map((r) => ({
      before: r,
      analysis: normalizeAnalysis(
        {
          ...r.analysis!,
          sets: r.analysis!.sets!.map((s) =>
            (s.originalExercise ?? s.exercise) === name
              ? { ...s, exercise: s.originalExercise ?? s.exercise, exerciseManuallyClassified: false }
              : s,
          ),
        },
        r.text,
        next,
        rules,
      ),
    }));
    return this.transaction(() => {
      this.setConfig('exerciseAliases', next);
      for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
      return { updatedRecords: updates.length };
    });
  }
  setRecordDeleted(id: string, deleted: unknown) {
    const record = this.record(idSchema.parse(id));
    return this.revise(record.id, { deleted: z.boolean().parse(deleted) }, record.revision);
  }
  coachProfile(): CoachProfile {
    return this.getConfig<CoachProfile>('coachProfile') ?? DEFAULT_COACH;
  }
  saveCoachProfile(value: unknown) {
    const profile = coachProfileSchema.parse(value);
    this.setConfig('coachProfile', profile);
    return profile;
  }
  trainingSplit() {
    return (
      this.memories()
        .filter((m) => validMemory(m) && m.policy?.split)
        .at(-1)?.policy?.split ?? DEFAULT_SPLIT
    );
  }
  migrate016() {
    if ((this.getConfig<number>('exerciseVersion') ?? 0) >= 1) return;
    this.backup(path.join(this.root, 'backups', `before-v016-${Date.now()}.bodyjournal`));
    for (const r of this.records())
      if (r.analysis?.sets?.length)
        this.commitRevision(r, {
          ...r,
          analysis: normalizeAnalysis(r.analysis, r.text, this.exerciseAliases(), this.exerciseRules()),
        });
    if (!this.getConfig('coachProfile')) this.saveCoachProfile(DEFAULT_COACH);
    this.setConfig('exerciseVersion', 1);
    this.refreshAutomaticMemories();
  }
  migrateExerciseRules() {
    if ((this.getConfig<number>('exerciseVersion') ?? 0) >= 2) return 0;
    this.backup(path.join(this.root, 'backups', `before-v019-${Date.now()}.bodyjournal`));
    // 历史版本可能给每个动作存了“原名→同名”的归类；它没有改名意图，却会挡住新的自动合并。
    // 迁移时清掉同名归类并清除对应记录的手动标记，再按新规则重新归一化。
    const aliases = this.exerciseAliases(),
      identity = new Set(aliases.filter((a) => a.raw === a.name).map((a) => a.raw)),
      cleaned = aliases.filter((a) => a.raw !== a.name);
    const rules = this.exerciseRules();
    const updates = this.records()
      .filter((r) => r.analysis?.sets?.length)
      .map((r) => ({
        before: r,
        analysis: normalizeAnalysis(
          {
            ...r.analysis!,
            sets: r.analysis!.sets!.map((s) =>
              identity.has(s.originalExercise ?? s.exercise)
                ? { ...s, exerciseManuallyClassified: false }
                : s,
            ),
          },
          r.text,
          cleaned,
          rules,
        ),
      }))
      .filter((x) => JSON.stringify(x.before.analysis) !== JSON.stringify(x.analysis));
    this.transaction(() => {
      this.setConfig('exerciseAliases', cleaned);
      for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
    });
    this.setConfig('exerciseVersion', 2);
    this.refreshAutomaticMemories();
    return updates.length;
  }
  migrateSeatedPress() {
    if ((this.getConfig<number>('exerciseVersion') ?? 0) >= 3) return 0;
    this.backup(path.join(this.root, 'backups', `before-v0110-${Date.now()}.bodyjournal`));
    const updates = this.normalizedRecords(this.exerciseAliases(), this.exerciseRules());
    for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
    this.setConfig('exerciseVersion', 3);
    this.refreshAutomaticMemories();
    return updates.length;
  }
  migrateEquipmentNames() {
    if (this.getConfig('equipmentNamesV1')) return 0;
    return this.transaction(() => {
      let changed = 0;
      for (const record of this.records()) {
        const analysis = normalizeStoredEquipment(record.analysis);
        if (analysis === record.analysis) continue;
        this.commitRevision(record, { ...record, analysis }, { preserveStrength: true });
        changed++;
      }
      this.setConfig('equipmentNamesV1', true);
      return changed;
    });
  }
  // 一次性整理：删除失效的自动记忆与过期推断、停用与常用食物重复的标签状态、合并完全重复的条目。修改前自动完整备份。
  tidyMemories() {
    const safety = path.join(this.root, 'backups', `before-memory-tidy-${Date.now()}.bodyjournal`);
    this.backup(safety);
    this.refreshAutomaticMemories();
    const all = this.memories(),
      presets = this.foodPresets();
    const remove = new Set<string>(),
      deactivate = new Set<string>();
    for (const m of all) {
      const text = m.text ?? '';
      if (m.autoKey && m.stale) {
        remove.add(m.id);
        continue;
      }
      if ((m.kind === 'state' || m.kind === 'hypothesis') && m.stale) {
        remove.add(m.id);
        continue;
      }
      if (m.kind === 'state' && m.expiresAt && Date.parse(m.expiresAt) < Date.now()) {
        remove.add(m.id);
        continue;
      }
      if (m.autoKey && m.autoCategory === 'preference' && /^(补充|更正|纠正)[：:]/.test(text.trim())) {
        remove.add(m.id);
        continue;
      }
      if (
        (m.kind === 'state' || m.kind === 'hypothesis') &&
        m.active &&
        !m.stale &&
        !/^\s*$/.test(text) &&
        /营养|每100g|每份/.test(text) &&
        presets.some((p) => {
          const normalized = normalizeFoodName(text),
            name = normalizeFoodName(p.name),
            brand = p.brand ? normalizeFoodName(p.brand) : '';
          return (
            (name.length >= 4 && normalized.includes(name)) ||
            (brand.length >= 4 && normalized.includes(brand))
          );
        })
      ) {
        deactivate.add(m.id);
      }
    }
    const remaining = all.filter((m) => !remove.has(m.id) && !deactivate.has(m.id) && m.active && !m.stale);
    const byText = new Map<string, Memory[]>();
    for (const m of remaining) {
      const key = `${m.kind}:${normalizeFoodName(m.text)}`;
      const list = byText.get(key) ?? [];
      list.push(m);
      byText.set(key, list);
    }
    const merged = new Map<string, string[]>();
    for (const group of byText.values())
      if (group.length > 1) {
        group.sort(
          (a, b) =>
            Number(a.autoManaged === true) - Number(b.autoManaged === true) ||
            b.sourceIds.length - a.sourceIds.length ||
            Date.parse(b.startsAt) - Date.parse(a.startsAt),
        );
        const keep = group[0];
        const sources = [...new Set(group.flatMap((m) => m.sourceIds))];
        merged.set(keep.id, sources);
        for (const other of group.slice(1)) remove.add(other.id);
      }
    const revision = this.db.prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)'),
      del = this.db.prepare('DELETE FROM memories WHERE id=?'),
      update = this.db.prepare('UPDATE memories SET doc=? WHERE id=?');
    this.transaction(() => {
      for (const m of all)
        if (remove.has(m.id)) {
          revision.run('memory', m.id, JSON.stringify(m), iso());
          del.run(m.id);
        }
      for (const id of deactivate) {
        const m = all.find((x) => x.id === id)!;
        revision.run('memory', m.id, JSON.stringify(m), iso());
        update.run(JSON.stringify({ ...m, active: false, autoManaged: false }), m.id);
      }
      for (const [id, sources] of merged) {
        const m = all.find((x) => x.id === id)!;
        revision.run('memory', m.id, JSON.stringify(m), iso());
        update.run(JSON.stringify({ ...m, sourceIds: sources }), m.id);
      }
    });
    this.refreshAutomaticMemories();
    return { safety, removed: remove.size, deactivated: deactivate.size, merged: merged.size };
  }
  // P0 记忆结构：给既有长期事实补稳定主题键，供分组、同主题覆盖与检索分层使用。
  migrateMemoryTopics() {
    if ((this.getConfig<number>('memoryVersion') ?? 0) >= 1) return 0;
    this.backup(path.join(this.root, 'backups', `before-memory-v2-${Date.now()}.bodyjournal`));
    const map: [RegExp, string][] = [
      [/^主要吃食堂/, 'eating.environment'],
      [/^喜欢更换菜式/, 'eating.estimation'],
      [/^希望记录负担/, 'recording.burden'],
      [/^默认使用简体中文/, 'communication.language'],
      [/^训练日志优先用表格/, 'communication.training_format'],
      [/^记录记法（已确认）/, 'recording.conventions'],
    ];
    const revision = this.db.prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)'),
      update = this.db.prepare('UPDATE memories SET doc=? WHERE id=?');
    let updated = 0;
    this.transaction(() => {
      for (const m of this.memories()) {
        if (m.topicKey) continue;
        const hit = map.find(([re]) => re.test(m.text));
        if (!hit) continue;
        revision.run('memory', m.id, JSON.stringify(m), iso());
        update.run(JSON.stringify({ ...m, topicKey: hit[1] }), m.id);
        updated++;
      }
      this.setConfig('memoryVersion', 1);
    });
    return updated;
  }
  reclassifyExercise(raw: string, name: string) {
    return this.reclassifyExercises([{ raw, name }]).aliases;
  }
  reclassifyExercises(value: unknown) {
    const changes = z
      .array(z.object({ raw: z.string().trim().min(1).max(200), name: z.string().trim().min(1).max(100) }))
      .min(1)
      .max(500)
      .parse(value);
    if (new Set(changes.map((c) => c.raw)).size !== changes.length)
      throw new Error('同一动作收到多个名称，请保留一个归类。');
    for (const { raw, name } of changes)
      if (/[（）()]/.test(name))
        throw new Error(`“${raw}”的新名称不能包含括号，单手、器械或轮次请保留在组信息中。本次修改未保存。`);
    const changeMap = new Map(changes.map((c) => [c.raw, c.name]));
    const aliases = this.exerciseAliases().filter((a) => !changeMap.has(a.raw));
    aliases.push(...changes);
    const rules = this.exerciseRules();
    const updates = this.records()
      .filter((r) => r.analysis?.sets?.some((s) => changeMap.has(s.originalExercise ?? s.exercise)))
      .map((r) => ({ before: r, analysis: normalizeAnalysis(r.analysis!, r.text, aliases, rules) }))
      .filter((x) => JSON.stringify(x.before.analysis) !== JSON.stringify(x.analysis));
    return this.transaction(() => {
      this.setConfig('exerciseAliases', aliases);
      for (const { before, analysis } of updates) this.commitRevision(before, { ...before, analysis });
      return { aliases, updatedRecords: updates.length, changedAliases: changes.length };
    });
  }
  repairExerciseAliases() {
    const aliases = this.exerciseAliases();
    if (aliases.length) this.reclassifyExercises(aliases);
  }
  completeChat(
    reply: Message,
    changes: MemoryChange[],
    user: Message,
    expected: Memory[],
    expectedGoals: Settings['goals'],
    energyProposal?: { value: { kcal: number; reason: string }; hash: string },
  ) {
    const updates = changes.map((c) => {
      const p = memoryChangeSchema.parse(c);
      return {
        ...p,
        subject:
          p.subject ??
          (/赶课|考试|期中|期末/.test(p.evidenceQuote) && /^training\./.test(p.key)
            ? 'study_busy'
            : undefined),
        ...(p.kind === 'fact' && p.operation === 'upsert' && /这周|本周|这几天|暂时/.test(p.evidenceQuote)
          ? { kind: 'state' as const }
          : {}),
        key: memoryTopic(p.text ?? p.evidenceQuote, p.key)!,
      };
    });
    const current = this.memories();
    const changed: { id: string; before: Memory | null; after: Memory }[] = [];
    let goals = { ...expectedGoals };
    const warnings = [...(reply.memoryWarnings ?? [])];
    for (const c of updates) {
      try {
        if (!user.text.includes(c.evidenceQuote)) throw new MemoryCandidateError('引用没有出现在本次原文中');
        if (c.kind !== 'food' && !isPersonalEvidence(user.text, c.evidenceQuote))
          throw new MemoryCandidateError('引用来自转述或截图，缺少本人确认');
        const explicit =
          /记住|记下|记一下|记录一下|保存|添加|加一个|更新|更正|改成|改为|改一下|纠正|以后|默认|常用食物|补剂|我(?:不)?(?:喜欢|习惯|偏好|希望|目标|现在|最近|这周|目前|通常|一般|经常)|不再|忘掉|停用|不用再|最多|每次/.test(
            c.evidenceQuote,
          ) ||
          /^\s*(?:请|帮我)?(?:记住|记下|记一下|记录一下|保存)/.test(user.text) ||
          /(?:添加|加一个|更新|录入|设置).{0,12}(?:记忆|常用食物|食物|补剂|偏好|档案)/.test(user.text);
        // 自动记忆：常用食物带标签数字即可直接保存；长期主题的事实用户明确陈述时保存；临时状态/待验证判断写入短期记忆。
        const durableDomains =
          /^(communication|eating|training|nutrition|food|supplement|meal|diet|recording|health|profile)\./;
        const looksQuestion = /[？?]|吗|多少|怎么|如何|是否/.test(c.evidenceQuote);
        const labelLike =
          /(每\s*100\s*g|每100克|每份|每勺|每袋|每片)/i.test(c.evidenceQuote) && /\d/.test(c.evidenceQuote);
        const durableAuto =
          c.kind === 'food' ||
          labelLike ||
          (durableDomains.test(c.key) &&
            !/^\s*$/.test(c.evidenceQuote) &&
            /我|我的|常用|固定|每天|每份|以后|默认/.test(c.evidenceQuote) &&
            !looksQuestion);
        const ephemeral = c.kind === 'state' || c.kind === 'hypothesis';
        if (!explicit && !durableAuto && !ephemeral)
          throw new MemoryCandidateError(
            '没有识别到可长期保存的信息或原话依据，未改动档案；可以说“记住：……”或补充更明确的说法。',
          );
        if (c.kind === 'food') {
          if (!c.food) throw new MemoryCandidateError('常用食物需要名称、每份克数和四项营养，未保存。');
          const foodNums = [
            labelBasisOf(c.food).quantity,
            c.food.perServing.kcal,
            c.food.perServing.protein,
            c.food.perServing.carbs,
            c.food.perServing.fat,
          ];
          const quoteNums = (c.evidenceQuote.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
          if (foodNums.some((v) => !quoteNums.includes(v)))
            throw new MemoryCandidateError('常用食物的数字必须来自你的原话，未保存。');
          if (!normalizeFoodName(c.evidenceQuote).includes(normalizeFoodName(c.food.name)))
            throw new MemoryCandidateError('常用食物的名称必须来自你的原话，未保存。');
        }
        const before = c.targetId
          ? current.find((m) => m.id === c.targetId)
          : c.kind === 'food' && c.food
            ? current.find(
                (m) => m.kind === 'food' && m.food && foodProductId(m.food) === foodProductId(c.food!),
              )
            : current.find(
                (m) =>
                  memoryTopic(m.text, m.topicKey) === c.key &&
                  m.kind === (c.kind ?? 'fact') &&
                  m.subject === c.subject,
              );
        if (c.targetId && !before) throw new Error('要更新的记忆已不存在。');
        if (before) {
          const snapshot = expected.find((m) => m.id === before.id);
          if (!snapshot || JSON.stringify(snapshot) !== JSON.stringify(before))
            throw new Error('记忆在回答期间已变化，本次未覆盖，请重新提出修改。');
        }
        const duplicate = changed.some(
          (x) =>
            x.id === before?.id ||
            (c.kind === 'food' && c.food
              ? x.after.kind === 'food' &&
                x.after.food &&
                foodProductId(x.after.food) === foodProductId(c.food!)
              : x.after.kind === c.kind && x.after.topicKey === c.key && x.after.subject === c.subject),
        );
        if (duplicate) throw new MemoryCandidateError('同一条记忆收到重复更新，未保存。');
        if (c.operation === 'deactivate') {
          if (!before) throw new MemoryCandidateError('尚未找到要停用的记忆，请明确是哪一条。');
          changed.push({
            id: before.id,
            before,
            after: {
              ...before,
              revision: memoryRevision(before) + 1,
              updatedAt: iso(),
              active: false,
              autoManaged: false,
              sourceMessageIds: [...(before.sourceMessageIds ?? []), user.id],
            },
          });
          continue;
        }
        if (
          c.split &&
          (c.key !== 'training.split' || c.kind !== 'fact' || !/分化|顺序|轮转|循环/.test(c.evidenceQuote))
        )
          throw new MemoryCandidateError('训练顺序需要明确的顺序设置，未改动轮转。');
        if (!c.text && c.kind !== 'food') throw new MemoryCandidateError('记忆内容为空，未保存。');
        const text = c.kind === 'food' ? foodText(c.food!) : c.text!;
        const quoteNumbers: string[] = c.evidenceQuote.match(/\d+(?:\.\d+)?/g) ?? [];
        if ((text.match(/\d+(?:\.\d+)?/g) ?? []).some((n) => !quoteNumbers.includes(n)))
          throw new MemoryCandidateError('记忆中出现了原话未提供的数字，未保存。');
        if (c.operation === 'set_goal') {
          if (!/目标|训练安排/.test(c.evidenceQuote) || !/改|更新|设|希望|目标是/.test(c.evidenceQuote))
            throw new MemoryCandidateError('修改目标需要你的明确表达。');
          if (c.key !== 'goals.goal' && c.key !== 'goals.training')
            throw new MemoryCandidateError('这类目标请在我的档案中设置。');
        }
        const temporal = temporalScope(c.evidenceQuote, user.createdAt, this.getSettings().timezone);
        const startsAt = c.kind === 'state' ? temporal.occurredAt : user.createdAt,
          expiresAt = c.kind === 'state' ? (temporal.expiresAt ?? c.expiresAt) : null;
        const evidence: NonNullable<Memory['evidence']> = [
          { quote: c.evidenceQuote, origin: 'user', messageId: user.id, at: user.createdAt },
        ];
        if (
          c.key === 'recording.training_notation' &&
          !Object.keys(detectTrainingNotation(c.evidenceQuote)).length
        )
          throw new MemoryCandidateError('记法更新缺少明确的原话依据，未保存。');
        const content =
          c.key === 'recording.training_notation'
            ? mergeTrainingNotation(before, { text: c.evidenceQuote, evidence })
            : { text, evidence };
        const checked = memoryInputSchema.parse({
          kind: c.kind ?? 'fact',
          text: content.text,
          startsAt,
          expiresAt,
          sourceIds: [...new Set(content.evidence.flatMap((e) => (e.recordId ? [e.recordId] : [])))],
          active: true,
          confirmed: c.kind !== 'hypothesis',
          ...(c.food ? { food: c.food } : {}),
        });
        const id = before?.id ?? randomUUID();
        const after: Memory = {
          ...before,
          ...checked,
          id,
          subject: c.subject ?? before?.subject,
          versionStartsAt: c.kind === 'state' ? startsAt : user.createdAt,
          recordedAt: user.createdAt,
          revision: before ? memoryRevision(before) + 1 : 1,
          updatedAt: iso(),
          supersedesRevision: before ? memoryRevision(before) : undefined,
          evidence: content.evidence,
          topicKey: c.key,
          sourceMessageIds: [...(before?.sourceMessageIds ?? []), user.id].slice(-20),
          autoManaged: false,
          stale: false,
          ...(c.split ? { policy: { split: c.split } } : {}),
        };
        if (c.operation === 'set_goal') {
          if (c.key === 'goals.goal') goals.goal = text;
          else goals.training = text;
        }
        changed.push({ id, before: before ?? null, after });
      } catch (error) {
        if (!(error instanceof MemoryCandidateError)) throw error;
        warnings.push('已跳过附带记忆：' + error.message);
      }
    }
    if (
      updates.some((c) => c.operation === 'set_goal') &&
      JSON.stringify(this.getSettings().goals) !== JSON.stringify(expectedGoals)
    )
      throw new Error('目标已在回答期间修改，本次未覆盖。');
    const receipt = changed.length
      ? {
          changed,
          ...(JSON.stringify(goals) !== JSON.stringify(expectedGoals)
            ? { beforeGoals: expectedGoals, afterGoals: goals }
            : {}),
        }
      : undefined;
    return this.transaction(() => {
      for (const c of changed) {
        if (c.before)
          this.db
            .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
            .run('memory', c.id, JSON.stringify(c.before), iso());
        this.db
          .prepare('INSERT INTO memories VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc')
          .run(c.id, JSON.stringify(c.after));
      }
      this.invalidateMemoryAnswers();
      if (receipt?.afterGoals) this.setSettings({ ...this.getSettings(), goals });
      const proposal = energyProposal
        ? this.energy.createProposal(energyProposal.value, reply.id, energyProposal.hash)
        : undefined;
      const complete = {
        ...reply,
        memoryWarnings: warnings,
        memoryDependency: reply.memoryDependency?.map((d) => {
          const updated = changed.find((c) => c.id === d.id);
          return updated ? memoryDependency(updated.after) : d;
        }),
        memoryReceipt: receipt,
        ...(proposal ? { goalProposalId: proposal.id } : {}),
      };
      this.putMessage(complete);
      return complete;
    });
  }
  undoChatMemory(messageId: string) {
    const message = this.messages().find((m) => m.id === messageId),
      receipt = message?.memoryReceipt;
    if (!message || !receipt || receipt.undone) throw new Error('这次记忆更新已撤销或不存在。');
    for (const c of receipt.changed) {
      const current = this.memories().find((m) => m.id === c.id);
      const effective = (value: Memory | undefined) => {
        if (!value) return '';
        const { revision, updatedAt, supersedesRevision, versionStartsAt, ...rest } = value;
        return JSON.stringify({ ...rest, topicKey: memoryTopic(rest.text, rest.topicKey) });
      };
      if (effective(current) !== effective(c.after))
        throw new Error('记忆已被后续更新，请在我的档案中修改，避免覆盖新内容。');
    }
    if (receipt.afterGoals && JSON.stringify(this.getSettings().goals) !== JSON.stringify(receipt.afterGoals))
      throw new Error('目标已有后续变化，请在我的档案中调整。');
    return this.transaction(() => {
      for (const c of receipt.changed) {
        const restored = {
          ...(c.before ?? { ...c.after, active: false }),
          revision: memoryRevision(c.after) + 1,
          updatedAt: iso(),
        };
        this.db
          .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
          .run('memory', c.id, JSON.stringify(c.after), iso());
        this.db.prepare('UPDATE memories SET doc=? WHERE id=?').run(JSON.stringify(restored), c.id);
      }
      if (receipt.beforeGoals) this.setSettings({ ...this.getSettings(), goals: receipt.beforeGoals });
      this.invalidateMemoryAnswers();
      this.putMessage({ ...message, memoryReceipt: { ...receipt, undone: true } });
    });
  }
  refreshAutomaticMemories() {
    const existing = this.memories(),
      drafts = automaticMemories(
        this.records(),
        existing,
        this.dishDefinitions(),
        this.getSettings().timezone,
      ),
      keys = new Set(drafts.map((m) => m.autoKey));
    const currentList = [...existing];
    this.transaction(() => {
      for (const draft of drafts) {
        const oldIdx = currentList.findIndex((m) => m.autoKey === draft.autoKey);
        const topicIdx =
          oldIdx < 0 && draft.topicKey
            ? currentList.findIndex(
                (m) =>
                  memoryTopic(m.text, m.topicKey) === draft.topicKey &&
                  m.kind === draft.kind &&
                  m.subject === draft.subject,
              )
            : -1;
        const idx = oldIdx >= 0 ? oldIdx : topicIdx;
        const old = idx >= 0 ? currentList[idx] : undefined;
        if (old && personalRuleTopic(draft.topicKey) && old.autoManaged !== true) continue;
        if (
          old &&
          old.autoManaged === false &&
          !(
            old.active &&
            draft.autoCategory === 'preference' &&
            Date.parse(draft.startsAt) > Date.parse(old.versionStartsAt ?? old.startsAt)
          )
        )
          continue;
        const content = { ...old, ...draft, id: old?.id ?? randomUUID(), stale: false };
        const comparable = (m: Memory) => {
          const { revision, updatedAt, supersedesRevision, ...rest } = m;
          return rest;
        };
        if (old && JSON.stringify(comparable(old)) === JSON.stringify(comparable(content))) continue;
        if (old)
          this.db
            .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
            .run('memory', old.id, JSON.stringify(old), iso());
        const next: Memory = {
          ...content,
          revision: old ? memoryRevision(old) + 1 : 1,
          updatedAt: iso(),
          supersedesRevision: old ? memoryRevision(old) : undefined,
        };
        this.db
          .prepare('INSERT INTO memories VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc')
          .run(next.id, JSON.stringify(next));
        if (idx >= 0) currentList[idx] = next;
        else currentList.push(next);
      }
      for (const old of existing)
        if (old.autoKey && old.autoManaged !== false && !keys.has(old.autoKey) && !old.stale) {
          this.db
            .prepare('INSERT INTO revisions(entity,id,doc,at) VALUES(?,?,?,?)')
            .run('memory', old.id, JSON.stringify(old), iso());
          this.db
            .prepare('UPDATE memories SET doc=? WHERE id=?')
            .run(
              JSON.stringify({ ...old, stale: true, revision: memoryRevision(old) + 1, updatedAt: iso() }),
              old.id,
            );
        }
      this.invalidateMemoryAnswers();
    });
  }
  refreshPersonalization() {
    const corrections = this.records()
      .filter((r) => !r.dateLocked && !r.dateResolution)
      .map((r) => ({ r, date: resolveRecordDate(r.text, r.capturedAt ?? r.occurredAt, r.timezone) }))
      .filter(
        (x) =>
          x.date &&
          (x.date.dateOnly
            ? journalDay(x.date.occurredAt, x.r.timezone) !== journalDay(x.r.occurredAt, x.r.timezone)
            : x.date.occurredAt !== x.r.occurredAt),
      );
    if (corrections.length)
      this.backup(path.join(this.root, 'backups', `before-date-correction-${Date.now()}.bodyjournal`));
    for (const { r, date } of corrections)
      this.commitRevision(r, {
        ...r,
        occurredAt: date!.occurredAt,
        capturedAt: r.capturedAt ?? r.occurredAt,
        timeSource: undefined,
        dateResolution: {
          originalAt: r.occurredAt,
          matchedText: date!.matchedText,
          dateOnly: date!.dateOnly,
        },
      });
    this.refreshAutomaticMemories();
    return corrections.length;
  }
  undoMemory(id: string) {
    const row = this.db
      .prepare("SELECT doc FROM revisions WHERE entity='memory' AND id=? ORDER BY seq DESC LIMIT 1")
      .get(id);
    if (!row) throw new Error('没有可撤销的记忆修改');
    const m = parseJSON<Memory>(row.doc);
    return this.saveMemory(m, id);
  }
  messages(): Message[] {
    return this.db
      .prepare('SELECT doc FROM messages ORDER BY rowid')
      .all()
      .map((r) => parseJSON<Message>(r.doc));
  }
  putMessage(m: Message) {
    this.db
      .prepare('INSERT INTO messages VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc')
      .run(m.id, JSON.stringify(m));
    if (
      m.role === 'user' &&
      m.status === 'complete' &&
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='memory_episodes'").get()
    )
      this.saveEpisode(m.text, m.createdAt, { messageId: m.id });
  }
  history(id: string) {
    const revisions = this.db
      .prepare("SELECT doc,at FROM revisions WHERE entity='record' AND id=? ORDER BY seq DESC LIMIT 30")
      .all(id)
      .map((r) => ({ at: String(r.at), record: parseJSON<HealthRecord>(r.doc) }));
    const attempts = (this.getConfig<HistoryResult[]>('recordAnalysisHistory') ?? []).filter(
      (v) => v.record === id,
    );
    const late = attempts.map((v) => ({
      at: v.at,
      record: {
        ...(revisions.find((r) => r.record.revision === v.revision)?.record ?? this.record(id)),
        revision: v.revision,
        analysis: v.analysis,
      },
      late: true,
    }));
    return [...revisions, ...late].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
  }
  usage(month = iso().slice(0, 7)) {
    const rows = this.db.prepare("SELECT * FROM usage WHERE month=? AND provider='deepseek'").all(month);
    return {
      month,
      inputTokens: rows.reduce((s, r) => s + Number(r.input), 0),
      outputTokens: rows.reduce((s, r) => s + Number(r.output), 0),
      cost: rows.reduce((s, r) => s + Number(r.cost), 0),
      uncertain: rows.some((r) => ['uncertain', 'reserved'].includes(String(r.state))),
    };
  }
  reserveUsage(provider: string, estimate: number): string {
    const s = this.getSettings();
    if (
      provider === 'deepseek' &&
      !s.deepseekUnlimited &&
      (s.deepseekBudget <= 0 || this.usage().cost + estimate > s.deepseekBudget)
    )
      throw new Error('本月预算不足，未发送请求。可在设置中查看或调整预算。');
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?)')
      .run(id, iso().slice(0, 7), provider, 0, 0, estimate, 'reserved', iso());
    return id;
  }
  finishUsage(id: string, input: number, output: number, cost: number, state = 'complete') {
    this.db
      .prepare('UPDATE usage SET input=?,output=?,cost=?,state=? WHERE id=?')
      .run(input, output, cost, state, id);
  }
  failUsage(id: string) {
    this.db.prepare("UPDATE usage SET state='uncertain' WHERE id=?").run(id);
  }
  // 检索分层：只把与用途/问题相关的记忆带进模型上下文；长期事实永远保留。
  memoryContext(purpose: MemoryPurpose, query: string, at = new Date()) {
    return selectMemories(this.memoriesAt(at), purpose, query, at);
  }
  private allMemoryVersions(): Memory[] {
    return [
      ...this.memories(),
      ...this.db
        .prepare("SELECT doc FROM revisions WHERE entity='memory' ORDER BY seq")
        .all()
        .map((r) => parseJSON<Memory>(r.doc)),
    ];
  }
  private saveEpisode(
    text: string,
    at: string,
    source: { messageId?: string; recordId?: string; recordRevision?: number },
    quote?: string,
  ) {
    if (source.messageId && /已(?:经)?解决|问题解决了|已经安排好|就这么定|不用继续/.test(text)) {
      const candidates = this.db
        .prepare('SELECT doc FROM memory_episodes')
        .all()
        .map((r) => parseJSON<Episode>(r.doc))
        .filter(
          (e) =>
            e.status === 'open' &&
            Date.parse(e.recordedAt) <= Date.parse(at) &&
            Date.parse(at) - Date.parse(e.recordedAt) <= 3 * 86400000 &&
            (!topicOf(text) || e.topic === topicOf(text)),
        );
      const topics = new Set(candidates.map((e) => e.topic + '|' + (e.subject ?? '')));
      if (topics.size === 1)
        for (const e of candidates)
          this.db
            .prepare('UPDATE memory_episodes SET doc=? WHERE id=?')
            .run(JSON.stringify({ ...e, status: 'resolved' }), e.id);
      return;
    }
    const episode = episodeFrom(text, at, this.getSettings().timezone, source, quote);
    if (episode && (!quote || !this.db.prepare('SELECT 1 FROM memory_episodes WHERE id=?').get(episode.id)))
      this.db
        .prepare('INSERT OR REPLACE INTO memory_episodes VALUES(?,?)')
        .run(episode.id, JSON.stringify(episode));
  }
  saveEpisodeCandidates(
    value: unknown,
    source: { messageId?: string; recordId?: string; recordRevision?: number },
    text: string,
    at: string,
  ) {
    if (!Array.isArray(value)) return;
    for (const candidate of value.slice(0, 3))
      if (
        candidate &&
        typeof candidate.quote === 'string' &&
        candidate.quote.length <= 2000 &&
        text.includes(candidate.quote)
      )
        this.saveEpisode(text, at, source, candidate.quote);
  }
  private backfillEpisodes() {
    if (this.getConfig('episodesBackfillV1')) return;
    for (const row of this.db.prepare('SELECT doc FROM messages').iterate()) {
      const m = parseJSON<Message>(row.doc);
      if (m.role === 'user' && m.status === 'complete')
        this.saveEpisode(m.text, m.createdAt, { messageId: m.id });
    }
    for (const r of this.records())
      if (r.kind === 'note' || r.kind === 'training')
        this.saveEpisode(r.text, r.occurredAt, { recordId: r.id, recordRevision: r.revision });
    this.setConfig('episodesBackfillV1', true);
  }
  context(question: string, purpose: 'chat' | 'weekly' | 'memory' = 'chat', now = new Date()) {
    const zone = this.getSettings().timezone,
      query = queryPeriod(question, zone, now);
    if (query.historical && !query.period && /上次|那周|赶课|考试/.test(question)) {
      const last = this.db
        .prepare('SELECT doc FROM memory_episodes')
        .all()
        .map((r) => parseJSON<Episode>(r.doc))
        .filter(
          (e) =>
            Date.parse(e.occurredAt) <= +now &&
            (e.topic === topicOf(question) || (e.condition && /赶课|考试/.test(question))),
        )
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))[0];
      if (last) {
        const from = journalDay(last.occurredAt, zone),
          end = last.expiresAt ? new Date(Date.parse(last.expiresAt) - 1) : new Date(last.occurredAt);
        query.period = {
          from,
          to: journalDay(end.toISOString(), zone),
          asOf: new Date(Math.min(+now, +end)).toISOString(),
        };
      }
    }
    const at = query.period ? new Date(query.period.asOf) : now;
    const all = this.records(),
      versions = this.allMemoryVersions(),
      messages = this.messages();
    const effective = this.memoriesAt(at).filter((m) => validMemory(m, at));
    const explicitHistory = query.historical;
    const storedEpisodes = this.db
      .prepare('SELECT doc FROM memory_episodes')
      .all()
      .map((r) => parseJSON<Episode>(r.doc));
    let episodes = storedEpisodes.filter((e) => {
      if (Date.parse(e.occurredAt) > +at) return false;
      if (e.recordId) {
        const r = all.find((r) => r.id === e.recordId);
        if (!r || r.deleted || r.revision !== e.recordRevision) return false;
      }
      if (
        e.messageId &&
        !messages.some((m) => m.id === e.messageId && m.role === 'user' && m.status === 'complete')
      )
        return false;
      const sourceMatches = (v: NonNullable<Memory['evidence']>[number]) =>
        !!((e.messageId && v.messageId === e.messageId) || (e.recordId && v.recordId === e.recordId));
      const effectiveQuotes = new Set(
        effective.flatMap((m) => (m.evidence ?? []).filter(sourceMatches).map((v) => v.quote)),
      );
      const blocked = versions
        .flatMap((m) =>
          (m.evidence ?? [])
            .filter((v) => sourceMatches(v) && !effectiveQuotes.has(v.quote))
            .map((v) => v.quote),
        )
        .filter(Boolean);
      if (!sanitizeSource(e.quote, blocked)) return false;
      e.quote = sanitizeSource(e.quote, blocked);
      return true;
    });
    const patternEpisodes = storedEpisodes.filter(
      (e) =>
        !e.openQuestion &&
        Date.parse(e.occurredAt) <= +at &&
        +at - Date.parse(e.occurredAt) <= 90 * 86400000 &&
        (!e.recordId || all.some((r) => r.id === e.recordId && r.revision === e.recordRevision)) &&
        !this.memories().some(
          (m) =>
            !m.active &&
            m.evidence?.some(
              (v) =>
                (v.messageId === e.messageId && e.messageId) || (v.recordId === e.recordId && e.recordId),
            ),
        ),
    );
    episodes = episodes.filter(
      (e) =>
        explicitHistory ||
        (e.status !== 'resolved' &&
          +at - Date.parse(e.occurredAt) <= 14 * 86400000 &&
          (!e.expiresAt || Date.parse(e.expiresAt) > +at)),
    );
    let topic = topicOf(question),
      clarification = query.clarification;
    if (!topic && /^(那|所以|接着|继续)|还是上次|照旧/.test(question)) {
      const topics = [...new Set(episodes.map((e) => e.topic))];
      if (topics.length === 1) topic = topics[0];
      else if (topics.length > 1) clarification = '你想接着聊训练、饮食，还是最近的状态？';
      const subjects = new Set(episodes.filter((e) => e.topic === topic && e.subject).map((e) => e.subject));
      if (subjects.size > 1) clarification = '前面聊到了不同部位，你想接着聊哪一项训练？';
    }
    const requestedSubject = topic === 'training' ? question.match(/胸|背|肩|腿|膝|腕/)?.[0] : undefined;
    const relevantEpisodes = episodes
      .filter((e) => e.topic === topic && (!requestedSubject || !e.subject || e.subject === requestedSubject))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 4);
    const memoryQuery = question + ' ' + relevantEpisodes.map((e) => e.quote).join(' ');
    const selection = this.memoryContext(purpose, memoryQuery, at);
    let memories = selection.items;
    const selectedVersions = new Set(memories.map((m) => m.id + '@' + memoryRevision(m)));
    const blockedFor = (messageId?: string, recordId?: string) =>
      [
        ...versions.flatMap((m) =>
          (m.evidence ?? [])
            .filter(
              (e) =>
                ((messageId && e.messageId === messageId) || (recordId && e.recordId === recordId)) &&
                !selectedVersions.has(m.id + '@' + memoryRevision(m)),
            )
            .map((e) => e.quote),
        ),
        ...storedEpisodes
          .filter(
            (e) =>
              !explicitHistory &&
              ((messageId && e.messageId === messageId) || (recordId && e.recordId === recordId)) &&
              (e.status === 'resolved' ||
                Date.parse(e.expiresAt ?? '9999-01-01') <= +at ||
                +at - Date.parse(e.occurredAt) > 14 * 86400000),
          )
          .map((e) => e.quote),
      ].filter(Boolean);
    memories = memories.map((m) => ({
      ...m,
      evidence: m.evidence
        ?.map((e) => ({ ...e, quote: sanitizeSource(e.quote, blockedFor(e.messageId, e.recordId)) }))
        .filter((e) => e.quote || e.origin === 'unknown'),
    }));
    const retired = this.retiredMemoryMessageIds();
    const since = this.getConfig<string>('conversationStart') ?? '';
    const recentIds = new Set(
      messages
        .filter((m) => m.status === 'complete' && !m.stale)
        .slice(-20)
        .map((m) => m.id),
    );
    const conversation = messages
      .filter(
        (m) =>
          m.status === 'complete' &&
          !m.stale &&
          (!retired.has(m.id) || explicitHistory) &&
          Date.parse(m.createdAt) <= +at,
      )
      .flatMap((m) => {
        const age = (+at - Date.parse(m.createdAt)) / 86400000;
        const direct =
          recentIds.has(m.id) &&
          (!since || Date.parse(m.createdAt) >= Date.parse(since)) &&
          age <= 3 &&
          !explicitHistory;
        const matches =
          topicOf(m.text) === topic ||
          question.split(/[，。！？\s]+/).some((k) => k.length > 1 && m.text.includes(k));
        if (!direct && (!matches || (!explicitHistory && age > 14))) return [];
        if (
          m.role === 'assistant' &&
          m.memoryDependency?.some(
            (d) => !memories.some((v) => v.id === d.id && memoryRevision(v) === d.revision),
          )
        )
          return [];
        const text = sanitizeSource(m.text, blockedFor(m.id));
        return text ? [{ id: m.id, role: m.role, createdAt: m.createdAt, text: text.slice(0, 4000) }] : [];
      })
      .slice(-28);
    const memorySources = memoryEvidenceSources(memories, messages)
      .map((m) => ({ ...m, text: sanitizeSource(m.text, blockedFor(m.id)) }))
      .filter((m) => m.text);
    let relevant: HealthRecord[];
    if (query.period) {
      const bounds = periodBounds(query.period, zone),
        kind = queryKind(question);
      const sql =
        'SELECT r.doc FROM records_lookup l JOIN records r ON r.id=l.id WHERE l.deleted=0 AND l.occurred_ms>=? AND l.occurred_ms<?' +
        (kind ? ' AND l.kind=?' : '') +
        ' ORDER BY l.occurred_ms DESC';
      relevant = this.db
        .prepare(sql)
        .all(...(kind ? [bounds.from, bounds.until, kind] : [bounds.from, bounds.until]))
        .map((r) => parseJSON<HealthRecord>(r.doc));
    } else {
      const long = /全部|所有|历史|长期|半年|一年/.test(question),
        days = /月/.test(question) ? 90 : 35;
      const ids = new Set([
        ...memories.flatMap((m) => m.sourceIds),
        ...[...question.matchAll(/\[记录:([a-zA-Z0-9_-]+)\]/g)].map((m) => m[1]),
      ]);
      relevant = all.filter(
        (r) =>
          Date.parse(r.occurredAt) <= +at &&
          (ids.has(r.id) || long || Date.parse(r.occurredAt) >= +at - days * 86400000),
      );
    }
    let energyRead: ReturnType<EnergyStore['read']> | undefined;
    const readEnergy = () => (energyRead ??= this.energy.read(all));
    const energy =
      !query.historical &&
      purpose !== 'memory' &&
      (/能量|热量|消耗|摄入|饮食|吃|蛋白|目标|下一次.*练|下次.*练/.test(question) || purpose === 'weekly')
        ? this.energy.chatContext(question, now, readEnergy())
        : undefined;
    const energyHistory =
      query.historical && query.period && /能量|热量|消耗|摄入|蛋白|目标/.test(question)
        ? Array.from(
            {
              length: Math.min(
                31,
                Math.round((Date.parse(query.period.to) - Date.parse(query.period.from)) / 86400000) + 1,
              ),
            },
            (_, i) =>
              this.energy.day(
                new Date(Date.parse(query.period!.from + 'T12:00:00Z') + i * 86400000)
                  .toISOString()
                  .slice(0, 10),
                readEnergy(),
              ),
          )
        : undefined;
    const energyIds = new Set(
      [
        ...(energy ? [...energy.selected.sources, ...energy.days.flatMap((d) => d.sources)] : []),
        ...(energyHistory?.flatMap((d) => d.sources) ?? []),
      ].map((s) => s.id),
    );
    const stepQuery = /步数|走了|走多少|步行距离/.test(question)
      ? queryPeriod(question, zone, now, 'calendar')
      : undefined;
    const stepDate = stepQuery?.period?.to ?? calendarDay(now.toISOString(), zone);
    const stepEnergy = stepQuery ? this.energy.day(stepDate, readEnergy()) : undefined;
    const records = relevant.map((r) => ({
      ...r,
      text: sanitizeSource(r.text, blockedFor(undefined, r.id)),
    }));
    const evidenceRecords = [
      ...new Map(
        [
          ...records,
          ...all
            .filter((r) => energyIds.has(r.id) || stepEnergy?.sources.some((s) => s.id === r.id))
            .map((r) => ({ ...r, text: sanitizeSource(r.text, blockedFor(undefined, r.id)) })),
        ].map((r) => [r.id, r]),
      ).values(),
    ];
    const historicalRecords = all.filter((r) => Date.parse(r.occurredAt) <= +at);
    const goals = query.historical
      ? {
          goal: '历史目标描述以当时记录为准',
          training: '',
          kcal: query.period ? (this.energy.targetAt(query.period.to)?.kcal ?? null) : null,
          protein: query.period ? (this.energy.targetAt(query.period.to)?.protein ?? null) : null,
        }
      : this.getSettings().goals;
    const patterns: Record<string, { days: Set<string>; weeks: Set<string>; sources: string[] }> = {};
    for (const e of patternEpisodes.filter(
      (e) => e.condition && e.topic === topic && /缩短|减少|最多|只留|控制.{0,8}分钟/.test(e.quote),
    )) {
      const day = journalDay(e.occurredAt, zone),
        weekday = new Date(day + 'T12:00:00Z').getUTCDay();
      const p = (patterns[e.condition!] ??= { days: new Set(), weeks: new Set(), sources: [] });
      p.days.add(day);
      p.weeks.add(
        new Date(Date.parse(day + 'T12:00:00Z') - ((weekday + 6) % 7) * 86400000).toISOString().slice(0, 10),
      );
      p.sources.push(e.messageId ?? e.recordId!);
    }
    return {
      goals,
      query,
      dayPolicy: { version: DAY_POLICY_VERSION, timezone: zone, journalStartHour: 4, stepStartHour: 0 },
      stepPeriod: stepQuery?.period
        ? {
            ...stepQuery.period,
            fromAt: new Date(periodBounds(stepQuery.period, zone).from).toISOString(),
            untilAt: new Date(periodBounds(stepQuery.period, zone).until).toISOString(),
          }
        : undefined,
      stepEnergy: stepEnergy
        ? { date: stepDate, walking: stepEnergy.walking, sources: stepEnergy.sources }
        : undefined,
      clarification,
      conversation,
      memorySources,
      memories,
      energy,
      energyHistory,
      episodes: relevantEpisodes.map((e) => ({
        ...e,
        quote: +at - Date.parse(e.occurredAt) <= 3 * 86400000 ? e.quote : e.quote.slice(0, 160),
        detail: +at - Date.parse(e.occurredAt) <= 3 * 86400000 ? 'original' : 'dated_summary',
      })),
      observedPatterns: Object.entries(patterns)
        .filter(
          ([, p]) =>
            p.days.size >= 3 &&
            p.weeks.size >= 2 &&
            Date.parse([...p.days].sort().at(-1)! + 'T12:00:00Z') >= +at - 30 * 86400000,
        )
        .map(([condition, p]) => ({
          condition,
          summary: '过去不同赶课时段曾缩短训练，本次安排仍需结合当前时间。',
          sources: p.sources,
          independentDays: p.days.size,
          periods: p.weeks.size,
        })),
      familiarity: memories
        .filter((m) => m.kind === 'habit')
        .map((m) => ({ id: m.id, ...habitFamiliarity(m, all, at) })),
      weekly: weeklyContext(historicalRecords, zone, at, this.trainingSplit()),
      stats: computeStats(records, zone, { rules: this.exerciseRules() }),
      records: evidenceRecords.slice(0, 240).map((r) => {
        const blocked = blockedFor(undefined, r.id);
        const analysis = r.analysis
          ? {
              ...r.analysis,
              memoryReceipt: undefined,
              memories: undefined,
              memoryChanges: undefined,
              ...(blocked.length
                ? {
                    summary: '原记录含已更正或过期的线索，此处保留结构化实际数据。',
                    assumptions: [],
                    questions: [],
                  }
                : {}),
            }
          : null;
        return {
          id: r.id,
          revision: r.revision,
          kind: r.kind,
          occurredAt: r.occurredAt,
          timeSource: r.timeSource,
          dateResolution: r.dateResolution,
          text: r.text.slice(0, 4000),
          body: r.body,
          status: r.status,
          analysis,
        };
      }),
      coverage: {
        allRecords: all.length,
        included: Math.min(240, evidenceRecords.length),
        matched: records.length,
        earliest: records.at(-1)?.occurredAt,
        latest: records[0]?.occurredAt,
        scope: query.period
          ? `${query.period.from} 至 ${query.period.to}，按发生时间查询`
          : '近期及相关记录（最多160条详情）',
      },
      memoryCoverage: {
        included: memories.length,
        omitted: selection.omitted,
        chars: selection.chars,
        budget: selection.budget,
      },
      promptVersion: RECALL_VERSION,
    };
  }
  attachmentData(id: string, index: number) {
    const r = this.record(id);
    const a = r.attachments[index];
    if (!a) throw new Error('附件不存在');
    const data = readFileSync(safePath(this.root, a.file));
    if (sha256(data) !== a.sha256) throw new Error('图片校验失败');
    return `data:${a.mime};base64,${data.toString('base64')}`;
  }
  exportBundle() {
    const tables: Record<string, unknown[]> = {};
    for (const name of ['records', 'revisions', 'memories', 'messages', 'usage'])
      tables[name] = this.db.prepare(`SELECT * FROM ${name}`).all();
    const files: { path: string; sha256: string; base64: string }[] = [];
    for (const r of this.records(true)) {
      for (const a of r.attachments) {
        const data = readFileSync(safePath(this.root, a.file));
        files.push({ path: a.file, sha256: sha256(data), base64: data.toString('base64') });
      }
      const raw = `raw/${r.id}.json`;
      if (existsSync(safePath(this.root, raw))) {
        const data = readFileSync(safePath(this.root, raw));
        files.push({ path: raw, sha256: sha256(data), base64: data.toString('base64') });
      }
    }
    return {
      format: 'bodyjournal-backup',
      version: this.energy
        ? Number(this.db.prepare('PRAGMA user_version').get()?.user_version) === 2
          ? 2
          : Number(this.db.prepare('PRAGMA user_version').get()?.user_version) >= 4
            ? 4
            : 3
        : 1,
      createdAt: iso(),
      coachProfile: this.coachProfile(),
      exerciseAliases: this.exerciseAliases(),
      exerciseRules: this.exerciseRules(),
      ignoredFoodCandidates: this.ignoredFoodCandidates(),
      settings: this.getSettings(),
      dishDefinitions: this.dishDefinitions(),
      tables,
      files,
      energy: this.energy?.export(),
    };
  }
  backup(file: string, password?: string) {
    const version = this.db.prepare('PRAGMA user_version').get()!.user_version;
    writeArchive(this.db, this.root, file, password, version === 6 ? checkBackupRecord : undefined);
  }
  restoreFile(file: string, password?: string) {
    if (isEncryptedArchive(file)) {
      return this.restoreStaged((stage) => extractArchive(file, stage, password));
    }
    if (!isArchive(file)) {
      if (statSync(file).size > 512 * 1024 * 1024)
        throw new Error('旧 JSON 备份超过支持的 512 MB，请使用 v5 完整备份。');
      return this.restore(JSON.parse(readFileSync(file, 'utf8')));
    }
    return this.restoreStaged((stage) => extractArchive(file, stage));
  }
  purgedRecords(): PurgedRecordMap {
    return this.getConfig<PurgedRecordMap>('purgedRecords') ?? {};
  }
  hasSavedOrPurgedRecord(id: string): boolean {
    if (Object.hasOwn(this.purgedRecords(), id)) return true;
    const row = this.db.prepare('SELECT doc FROM records WHERE id=?').get(id);
    if (!row) return false;
    const r = parseJSON<HealthRecord>(row.doc);
    return r.attachments.every((a) => existsSync(safePath(this.root, a.file)));
  }
  private collectVaultPhotoStats() {
    const allRecords = this.records(true);
    const deletedIds = new Set<string>(),
      protectedIds = new Set<string>();
    for (const r of allRecords) {
      if (!r.deleted) continue;
      if (canEmptyTrash(r.deleted, this.deviceRecords.get(r.id))) deletedIds.add(r.id);
      else protectedIds.add(r.id);
    }
    const trashConflictCount = protectedIds.size;
    const activeIds = new Set(allRecords.filter((r) => !deletedIds.has(r.id)).map((r) => r.id));
    const keptFiles = new Set<string>();
    for (const r of allRecords) {
      if (activeIds.has(r.id)) for (const a of r.attachments) keptFiles.add(a.file);
    }
    for (const row of this.db.prepare("SELECT id,doc FROM revisions WHERE entity='record'").iterate()) {
      const recId = String(row.id);
      if (!activeIds.has(recId)) continue;
      const rev = parseJSON<HealthRecord>(row.doc);
      for (const a of rev.attachments ?? []) keptFiles.add(a.file);
    }
    let dbBytes = 0;
    for (const suffix of ['health.sqlite', 'health.sqlite-wal', 'health.sqlite-shm']) {
      const f = path.join(this.root, suffix);
      if (existsSync(f))
        try {
          dbBytes += statSync(f).size;
        } catch {}
    }
    let photoBytes = 0,
      photoCount = 0,
      orphanPhotoCount = 0,
      reclaimableBytes = 0;
    const orphanTargets: string[] = [];
    const attRoot = path.join(this.root, 'attachments');
    if (existsSync(attRoot)) {
      for (const sub of readdirSync(attRoot, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const subDir = path.join(attRoot, sub.name);
        if (lstatSync(subDir).isSymbolicLink()) continue;
        let protect = protectedIds.has(sub.name),
          checked = protect || deletedIds.has(sub.name);
        for (const entry of readdirSync(subDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const full = path.join(subDir, entry.name);
          if (lstatSync(full).isSymbolicLink()) continue;
          const rel = `attachments/${sub.name}/${entry.name}`;
          const sz = statSync(full).size;
          photoCount++;
          photoBytes += sz;
          if (keptFiles.has(rel)) continue;
          // A photo from a non-displayed branch may not have a record revision yet.
          if (!checked) {
            const replica = this.deviceRecords.get(sub.name);
            protect = !!replica && heads(replica).length > 1;
            checked = true;
          }
          if (!protect) {
            orphanPhotoCount++;
            reclaimableBytes += sz;
            orphanTargets.push(full);
          }
        }
      }
    }
    const rawRoot = path.join(this.root, 'raw');
    if (existsSync(rawRoot)) {
      for (const id of deletedIds) {
        const rf = path.join(rawRoot, `${id}.json`);
        if (existsSync(rf) && !lstatSync(rf).isSymbolicLink()) {
          try {
            reclaimableBytes += statSync(rf).size;
          } catch {}
        }
      }
    }
    return {
      dbBytes,
      photoBytes,
      photoCount,
      trashRecordCount: deletedIds.size,
      trashConflictCount,
      orphanPhotoCount,
      reclaimableBytes,
      deletedIds,
      orphanTargets,
    };
  }
  localStorageStats() {
    const s = this.collectVaultPhotoStats();
    return {
      dbBytes: s.dbBytes,
      photoBytes: s.photoBytes,
      photoCount: s.photoCount,
      trashRecordCount: s.trashRecordCount,
      trashConflictCount: s.trashConflictCount,
      trashOrphanPhotoCount: s.orphanPhotoCount,
      trashReclaimableBytes: s.reclaimableBytes,
    };
  }
  previewTrashPurge(): TrashPurgePreview {
    const s = this.collectVaultPhotoStats();
    return {
      recordCount: s.trashRecordCount,
      orphanPhotoCount: s.orphanPhotoCount,
      reclaimableBytes: s.reclaimableBytes,
    };
  }
  purgeDeletedRecords(onlyIds?: string[]): {
    purgedIds: string[];
    removedPhotos: number;
    freedBytes: number;
  } {
    const existing = this.purgedRecords();
    const requested = onlyIds ? new Set(onlyIds) : null;
    const purgedSet = new Set<string>();
    const nowAt = iso();
    const incomingPurged: PurgedRecordMap = {};
    for (const r of this.records(true)) {
      if (requested ? !requested.has(r.id) : !r.deleted) continue;
      const rep = this.deviceRecords.get(r.id);
      if (requested) {
        if (!coveredByPurge(rep, existing[r.id])) continue;
      } else {
        if (!canEmptyTrash(r.deleted, rep)) continue;
        const ops = rep?.ops.slice(-256).map((o) => o.id) ?? [];
        incomingPurged[r.id] = { at: nowAt, ...(ops.length ? { ops } : {}) };
      }
      purgedSet.add(r.id);
    }

    let freedBytes = 0,
      removedPhotos = 0;
    if (purgedSet.size > 0) {
      this.transaction(() => {
        if (!requested) this.setConfig('purgedRecords', mergePurgedRecords(existing, incomingPurged).merged);
        const delRecord = this.db.prepare('DELETE FROM records WHERE id=?');
        const delReplica = this.db.prepare('DELETE FROM device_records WHERE id=?');
        const delRevisions = this.db.prepare("DELETE FROM revisions WHERE entity='record' AND id=?");
        const delEpisodes = this.db.prepare(
          "DELETE FROM memory_episodes WHERE json_extract(doc,'$.recordId')=?",
        );
        for (const id of purgedSet) {
          delRecord.run(id);
          delReplica.run(id);
          delRevisions.run(id);
          delEpisodes.run(id);
        }
        // Clean references in memories so validateRestored() always passes
        for (const m of this.memories()) {
          const hadSource = m.sourceIds.some((id) => purgedSet.has(id));
          const hadEvidence = m.evidence?.some((ev) => ev.recordId && purgedSet.has(ev.recordId)) ?? false;
          if (!hadSource && !hadEvidence) continue;
          const nextSources = m.sourceIds.filter((id) => !purgedSet.has(id));
          if (m.autoManaged && m.kind === 'habit' && nextSources.length === 0) {
            this.db.prepare('DELETE FROM memories WHERE id=?').run(m.id);
            this.db.prepare("DELETE FROM revisions WHERE entity='memory' AND id=?").run(m.id);
            continue;
          }
          const nextEvidence = (m.evidence ?? []).map((ev) =>
            ev.recordId && purgedSet.has(ev.recordId)
              ? { ...ev, recordId: undefined, recordRevision: undefined }
              : ev,
          );
          const updatedMem: Memory = {
            ...m,
            sourceIds: nextSources,
            evidence: nextEvidence.length ? nextEvidence : [{ quote: m.text, origin: 'user', at: nowAt }],
          };
          this.db.prepare('UPDATE memories SET doc=? WHERE id=?').run(JSON.stringify(updatedMem), m.id);
        }
        // Clean references in messages
        for (const msg of this.messages()) {
          if (!msg.sources.some((s) => purgedSet.has(s.id))) continue;
          const updatedMsg: Message = { ...msg, sources: msg.sources.filter((s) => !purgedSet.has(s.id)) };
          this.putMessage(updatedMsg);
        }
        // Clean dishDefinitions
        const defs = this.dishDefinitions();
        if (defs.some((d) => d.recordIds.some((id) => purgedSet.has(id)))) {
          const nextDefs = defs.flatMap((d) => {
            const recordIds = d.recordIds.filter((id) => !purgedSet.has(id));
            if (!recordIds.length) return [];
            const recordKeys = d.recordKeys
              ? Object.fromEntries(Object.entries(d.recordKeys).filter(([k]) => !purgedSet.has(k)))
              : undefined;
            return [{ ...d, recordIds, ...(recordKeys ? { recordKeys } : {}) }];
          });
          this.setConfig('dishDefinitions', nextDefs);
        }
        // Clean recordAnalysisHistory
        const hist = this.getConfig<HistoryResult[]>('recordAnalysisHistory');
        if (hist?.some((h) => purgedSet.has(h.record))) {
          this.setConfig(
            'recordAnalysisHistory',
            hist.filter((h) => !purgedSet.has(h.record)),
          );
        }
        // Clean dayMigrationReport
        const mig = this.getConfig<{
          version: string;
          at: string;
          moved: { id: string; from: string; to: string }[];
          reviewDays: { date: string; reasons: string[] }[];
        }>('dayMigrationReport');
        if (mig?.moved?.some((x) => purgedSet.has(x.id))) {
          this.setConfig('dayMigrationReport', {
            ...mig,
            moved: mig.moved.filter((x) => !purgedSet.has(x.id)),
          });
        }
        // Clean energy_days source references
        for (const row of this.db.prepare('SELECT id,doc FROM energy_days').all()) {
          const d = parseJSON<any>(row.doc);
          const filterRefs = (arr?: { id: string; revision: number }[]) =>
            arr?.filter((x) => !purgedSet.has(x.id));
          const changed =
            (d.stepSourceId && purgedSet.has(d.stepSourceId)) ||
            d.excludedWorkoutIds?.some((id: string) => purgedSet.has(id)) ||
            d.distinctWorkoutPairs?.some(
              (p: [string, string]) => purgedSet.has(p[0]) || purgedSet.has(p[1]),
            ) ||
            d.mealSources?.some((x: { id: string }) => purgedSet.has(x.id)) ||
            d.activitySources?.some((x: { id: string }) => purgedSet.has(x.id)) ||
            d.stepSources?.some((x: { id: string }) => purgedSet.has(x.id));
          if (!changed) continue;
          const nextDay = {
            ...d,
            stepSourceId: d.stepSourceId && purgedSet.has(d.stepSourceId) ? undefined : d.stepSourceId,
            excludedWorkoutIds: d.excludedWorkoutIds?.filter((id: string) => !purgedSet.has(id)),
            distinctWorkoutPairs: d.distinctWorkoutPairs?.filter(
              (p: [string, string]) => !purgedSet.has(p[0]) && !purgedSet.has(p[1]),
            ),
            mealSources: filterRefs(d.mealSources) ?? [],
            activitySources: filterRefs(d.activitySources) ?? [],
            stepSources: filterRefs(d.stepSources),
          };
          this.db
            .prepare('UPDATE energy_days SET doc=? WHERE id=?')
            .run(JSON.stringify(nextDay), String(row.id));
        }
      });
    }

    // Remove deleted record files & any unreferenced orphan photos on disk
    for (const id of purgedSet) {
      const rawFile = path.join(this.root, 'raw', `${id}.json`);
      if (existsSync(rawFile) && !lstatSync(rawFile).isSymbolicLink()) {
        try {
          freedBytes += statSync(rawFile).size;
          rmSync(rawFile, { force: true });
        } catch {}
      }
      const attDir = path.join(this.root, 'attachments', id);
      if (existsSync(attDir) && !lstatSync(attDir).isSymbolicLink()) {
        try {
          for (const entry of readdirSync(attDir, { withFileTypes: true })) {
            if (entry.isFile()) {
              const full = path.join(attDir, entry.name);
              freedBytes += statSync(full).size;
              removedPhotos++;
            }
          }
          rmSync(attDir, { recursive: true, force: true });
        } catch {}
      }
    }
    if (!onlyIds) {
      const post = this.collectVaultPhotoStats();
      for (const orphan of post.orphanTargets) {
        try {
          freedBytes += statSync(orphan).size;
          removedPhotos++;
          rmSync(orphan, { force: true });
          const parent = path.dirname(orphan);
          if (existsSync(parent) && readdirSync(parent).length === 0)
            rmSync(parent, { recursive: true, force: true });
        } catch {}
      }
    }

    // Prune personalUploadedPhotos cache so deleted hashes are not cached as uploaded
    const activeHashes = this.activePhotoHashes();
    const uploadedCfg = this.getConfig<{ archive: string; hashes: string[] }>('personalUploadedPhotos');
    if (uploadedCfg?.hashes?.some((h) => !activeHashes.has(h))) {
      this.setConfig('personalUploadedPhotos', {
        archive: uploadedCfg.archive,
        hashes: uploadedCfg.hashes.filter((h) => activeHashes.has(h)),
      });
    }

    if (purgedSet.size > 0) {
      this.energy?.invalidate();
      this.refreshAutomaticMemories();
    }
    return { purgedIds: [...purgedSet], removedPhotos, freedBytes };
  }
  activePhotoHashes(): Set<string> {
    const hashes = new Set<string>();
    for (const r of this.records(true)) {
      for (const a of r.attachments) hashes.add(a.sha256);
    }
    for (const row of this.db.prepare("SELECT id,doc FROM revisions WHERE entity='record'").iterate()) {
      const rev = parseJSON<HealthRecord>(row.doc);
      for (const a of rev.attachments ?? []) hashes.add(a.sha256);
    }
    return hashes;
  }
  restore(bundle: unknown) {
    return this.restoreStaged((stage) => {
      const target = new HealthStore(stage, this.catalog, this.getSettings().inbox, false);
      try {
        target.restoreLegacy(bundle);
      } finally {
        target.close();
      }
    });
  }
  private restoreStaged(populate: (stage: string) => void) {
    const stage = this.root + '.staged-' + randomUUID();
    const safety = this.root + '.before-restore-' + Date.now() + '.bodyjournal';
    const inbox = this.getSettings().inbox;
    const usage = this.db.prepare('SELECT * FROM usage').all();
    let target: HealthStore | undefined;
    try {
      populate(stage);
      target = new HealthStore(stage, this.catalog, inbox, false);
      target.setSettings({ ...target.getSettings(), inbox });
      for (const r of usage)
        target.db
          .prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?,?)')
          .run(r.id, r.month, r.provider, r.input, r.output, r.cost, r.state, r.at);
      target.validateRestored();
      target.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      target.close();
      target = undefined;
      // An invalid current record must not block recovery from a good backup.
      writeArchive(this.db, this.root, safety);
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      this.db.close();
      try {
        switchVault(this.root, stage);
      } finally {
        this.db = new DatabaseSync(path.join(this.root, 'health.sqlite'));
        this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
      }
      this.energy = new EnergyStore(this);
      this.syncState = { imported: 0, pending: 0, errors: [] };
      return safety;
    } finally {
      target?.close();
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
    }
  }
  private validateRestored() {
    if (this.db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok')
      throw new Error('恢复数据库完整性校验失败');
    settingsSchema.parse(this.getSettings());
    coachProfileSchema.parse(this.coachProfile());
    this.energy.validateBackup(this.energy.export());
    dishDefinitionsSchema.parse(this.dishDefinitions());
    z.object({
      archived: z.array(z.string().min(1).max(100)).max(500),
      overrides: z.record(z.string(), z.enum(['per_hand', 'total', 'machine', 'bodyweight', 'unknown'])),
    }).parse(this.getConfig('exerciseRules') ?? { archived: [], overrides: {} });
    z.array(z.string().min(1).max(80)).parse(this.getConfig('ignoredFoodCandidates') ?? []);
    z.array(z.object({ raw: z.string().max(200), name: z.string().min(1).max(100) }))
      .max(1000)
      .parse(this.exerciseAliases());
    for (const row of this.db.prepare('SELECT * FROM usage').iterate())
      z.object({
        id: idSchema,
        month: z.string().regex(/^\d{4}-\d{2}$/),
        provider: z.enum(['chatgpt', 'deepseek', 'gemini']),
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
        cost: z.number().finite().nonnegative(),
        state: z.enum(['reserved', 'uncertain', 'complete']),
      }).parse(row);
    for (const row of this.db.prepare('SELECT * FROM memory_episodes').iterate()) {
      const e = parseJSON<Episode>(row.doc);
      if (
        row.id !== e.id ||
        typeof e.quote !== 'string' ||
        e.quote.length > 2000 ||
        !topicOf(e.quote) ||
        !Number.isFinite(Date.parse(e.occurredAt)) ||
        !Number.isFinite(Date.parse(e.recordedAt))
      )
        throw new Error('备份话题线索无效');
      if (e.recordId) this.record(e.recordId);
      if (e.messageId && !this.db.prepare('SELECT 1 FROM messages WHERE id=?').get(e.messageId))
        throw new Error('备份话题线索缺少来源');
    }
    for (const row of this.db.prepare('SELECT id,doc FROM records').iterate()) {
      const r = parseJSON<HealthRecord>(row.doc);
      if (row.id !== r.id || !Number.isInteger(r.revision) || r.revision < 1)
        throw new Error('备份记录编号或版本无效');
      envelopeSchema.parse({ version: 1, ...r, body: r.body ?? undefined, attachments: [] });
      recordProgressSchema.parse(r);
      for (const a of r.attachments) {
        const bytes = readFileSync(safePath(this.root, a.file));
        sniffImage(bytes);
        if (sha256(bytes) !== a.sha256) throw new Error('备份图片校验失败');
      }
    }
    for (const row of this.db.prepare('SELECT * FROM revisions').iterate()) {
      const r = parseJSON<any>(row.doc);
      if (r.id !== row.id) throw new Error('备份修订编号不一致');
      if (row.entity === 'memory') memoryInputSchema.parse(r);
      else if (row.entity === 'record') {
        envelopeSchema.parse({ version: 1, ...r, body: r.body ?? undefined, attachments: [] });
        recordProgressSchema.parse(r);
      } else throw new Error('备份修订类型无效');
    }
    for (const m of this.memories()) {
      idSchema.parse(m.id);
      memoryInputSchema.parse(m);
      for (const id of m.sourceIds) this.record(id);
    }
    for (const m of this.messages()) {
      idSchema.parse(m.id);
      if (!['user', 'assistant'].includes(m.role) || typeof m.text !== 'string' || !Array.isArray(m.sources))
        throw new Error('备份对话损坏');
      for (const s of m.sources) this.record(s.id);
    }
    for (const d of this.dishDefinitions())
      for (const id of d.recordIds) if (this.record(id).kind !== 'meal') throw new Error('餐食分组引用无效');
  }
  private restoreLegacy(bundle: unknown) {
    const b = bundle as ReturnType<HealthStore['exportBundle']>;
    if (
      !b ||
      b.format !== 'bodyjournal-backup' ||
      ![1, 2, 3, 4].includes(b.version) ||
      !Array.isArray(b.files) ||
      !b.tables
    )
      throw new Error('备份格式不支持');
    const dishDefinitions = dishDefinitionsSchema.parse(b.dishDefinitions ?? []);
    const energyData = this.energy.validateBackup(
      b.version >= 2 ? b.energy : { profiles: [], targets: [], days: [], proposals: [] },
    );
    const profile = b.coachProfile ? coachProfileSchema.parse(b.coachProfile) : undefined;
    const aliases = b.exerciseAliases
      ? z
          .array(z.object({ raw: z.string().max(200), name: z.string().min(1).max(100) }))
          .max(1000)
          .parse(b.exerciseAliases)
      : undefined;
    const settings = settingsSchema.parse(b.settings);
    settings.inbox = this.getSettings().inbox;
    const revisionRows = z
      .array(
        z.object({
          seq: z.number().int().positive(),
          entity: z.enum(['record', 'memory']),
          id: idSchema,
          doc: z.string(),
          at: z.iso.datetime({ offset: true }),
        }),
      )
      .max(1000000)
      .parse(b.tables.revisions);
    for (const row of revisionRows) {
      const value = JSON.parse(row.doc);
      if (value.id !== row.id) throw new Error('备份修订的编号不一致');
      if (row.entity === 'memory') memoryInputSchema.parse(value);
      else {
        envelopeSchema.parse({ version: 1, ...value, body: value.body ?? undefined, attachments: [] });
        recordProgressSchema.parse(value);
        if (!Number.isInteger(value.revision) || value.revision < 1) throw new Error('备份修订版本无效');
      }
    }
    const usageRows = z
      .array(
        z.object({
          id: idSchema,
          month: z.string().regex(/^\d{4}-\d{2}$/),
          provider: z.enum(['chatgpt', 'deepseek', 'gemini']),
          input: z.number().int().nonnegative(),
          output: z.number().int().nonnegative(),
          cost: z.number().finite().nonnegative(),
          state: z.enum(['reserved', 'uncertain', 'complete']),
          at: z.iso.datetime({ offset: true }),
        }),
      )
      .parse(b.tables.usage);
    for (const table of ['records', 'revisions', 'memories', 'messages', 'usage']) {
      const rows = b.tables[table];
      if (!Array.isArray(rows)) throw new Error('备份缺少必要的数据表');
      const keys = rows.map((r) =>
        table === 'revisions' ? (r as { seq: number }).seq : (r as { id: string }).id,
      );
      if (new Set(keys).size !== keys.length) throw new Error('备份包含重复编号');
    }
    const staged = b.files.map((f) => {
      if (
        !/^(attachments\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.(jpeg|png|webp|gif)|raw\/[a-zA-Z0-9_-]+\.json)$/.test(
          f.path,
        )
      )
        throw new Error('备份包含无效文件路径');
      const data = Buffer.from(f.base64, 'base64');
      if (sha256(data) !== f.sha256) throw new Error('备份文件校验失败');
      return { file: safePath(this.root, f.path), data, relative: f.path };
    });
    const files = new Map(staged.map((s) => [s.relative, s]));
    const rows = b.tables.records as { id: string; doc: string; fingerprint: string }[];
    if (!Array.isArray(rows) || rows.length > 100000) throw new Error('备份记录无效');
    for (const row of rows) {
      const r = parseJSON<HealthRecord>(row.doc);
      if (r.id !== row.id || !Number.isInteger(r.revision) || r.revision < 1)
        throw new Error('备份记录不一致');
      envelopeSchema.parse({ version: 1, ...r, body: r.body ?? undefined, attachments: [] });
      recordProgressSchema.parse(r);
      for (const a of r.attachments) {
        const f = files.get(a.file);
        if (!f || sha256(f.data) !== a.sha256) throw new Error('备份缺少附件');
        sniffImage(f.data);
      }
    }
    const mealIds = new Set(
      rows.filter((row) => parseJSON<HealthRecord>(row.doc).kind === 'meal').map((row) => row.id),
    );
    if (dishDefinitions.some((d) => d.recordIds.some((id) => !mealIds.has(id))))
      throw new Error('餐食分组引用了不存在的饮食记录');
    for (const row of b.tables.memories as { id: string; doc: string }[]) {
      const m = parseJSON<Memory>(row.doc);
      idSchema.parse(m.id);
      if (m.id !== row.id) throw new Error('备份记忆编号不一致');
      memoryInputSchema.parse(m);
    }
    for (const row of b.tables.messages as { id: string; doc: string }[]) {
      const m = parseJSON<Message>(row.doc);
      idSchema.parse(m.id);
      if (!['user', 'assistant'].includes(m.role) || !Array.isArray(m.sources) || typeof m.text !== 'string')
        throw new Error('备份对话损坏');
    }
    for (const s of staged) atomicWrite(s.file, s.data);
    this.transaction(() => {
      for (const name of ['records', 'revisions', 'memories', 'messages'])
        this.db.exec(`DELETE FROM ${name}`);
      for (const row of rows)
        this.db.prepare('INSERT INTO records VALUES(?,?,?)').run(row.id, row.doc, row.fingerprint);
      for (const row of revisionRows)
        this.db
          .prepare('INSERT INTO revisions VALUES(?,?,?,?,?)')
          .run(row.seq, row.entity, row.id, row.doc, row.at);
      for (const name of ['memories', 'messages'])
        for (const row of b.tables[name] as { id: string; doc: string }[])
          this.db.prepare(`INSERT INTO ${name} VALUES(?,?)`).run(row.id, row.doc);
      for (const r of usageRows)
        this.db
          .prepare('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?)')
          .run(r.id, r.month, r.provider, r.input, r.output, r.cost, r.state, r.at);
      this.energy.restore(energyData);
      this.energy.mirroring = true;
      try {
        this.setSettings(settings);
      } finally {
        this.energy.mirroring = false;
      }
      this.db.prepare('DELETE FROM config WHERE key=?').run('dayPolicyVersion');
      migrateJournalDays(this, true);
      if (b.version === 1 && settings.goals.kcal !== null)
        this.energy.importManualTarget(settings.goals.kcal, settings.goals.protein);
      this.energy.syncTarget();
      this.energy.invalidate();
      if (profile) this.saveCoachProfile(profile);
      if (aliases) this.setConfig('exerciseAliases', aliases);
      this.setConfig('dishDefinitions', dishDefinitions);
      this.setConfig('exerciseRules', b.exerciseRules ?? { archived: [], overrides: {} });
      this.setConfig('ignoredFoodCandidates', b.ignoredFoodCandidates ?? []);
      this.migrateMemoryReliability();
      if (b.version < 4) this.energy.migrateFixedBaselines();
      this.invalidateMemoryAnswers();
      this.setConfig('energyParsingV1', false);
      this.setConfig('trainingNotationParsingV1', false);
      this.setConfig('mealFollowupContextV1', false);
      this.setConfig('mealFormattingEditsV1', false);
      this.setConfig('conversationStart', '');
    });
    this.migrateTrainingNotationParsing();
    this.migrateMealFollowupContext();
    this.migrateMealFormattingEdits();
    this.migrateEnergyParsing();
  }
  exportReadable(dir: string) {
    atomicWrite(
      path.join(dir, '常吃餐食.json'),
      JSON.stringify({ definitions: this.dishDefinitions(), dishes: this.commonDishes() }, null, 2),
    );
    atomicWrite(path.join(dir, '能量资料与目标.json'), JSON.stringify(this.energy.export(), null, 2));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const records = this.records(true);
    atomicWrite(path.join(dir, '个人执行规则.json'), JSON.stringify(this.coachProfile(), null, 2));
    atomicWrite(path.join(dir, '个人执行规则.md'), this.coachProfile().originalText);
    atomicWrite(path.join(dir, '动作别名.json'), JSON.stringify(this.exerciseAliases(), null, 2));
    atomicWrite(path.join(dir, 'records.json'), JSON.stringify(records, null, 2));
    atomicWrite(path.join(dir, 'memories.json'), JSON.stringify(this.memories(), null, 2));
    atomicWrite(path.join(dir, 'conversations.json'), JSON.stringify(this.messages(), null, 2));
    atomicWrite(path.join(dir, 'goals.json'), JSON.stringify(this.getSettings().goals, null, 2));
    atomicWrite(
      path.join(dir, '我的档案.md'),
      `# 身体手记\n\n导出时间：${iso()}\n\n## 当前目标\n\n${this.getSettings().goals.goal}\n\n## 记忆\n\n${this.memories()
        .map(
          (m) =>
            `- [${m.kind}] ${m.text}${m.expiresAt ? `（至 ${m.expiresAt}）` : ''}${m.stale ? '（依据已修改）' : ''}`,
        )
        .join(
          '\n',
        )}\n\n## 记录\n\n${records.map((r) => `### ${r.occurredAt} / ${r.kind}${r.deleted ? '（已删除）' : ''}\n\n编号：${r.id}；修订：${r.revision}${r.timeSource ? '；时间待确认（暂用文件保存时间）' : ''}\n\n${r.text}\n\n${r.analysis?.summary ?? ''}\n\n${r.attachments.map((a) => `![${a.name}](${a.file})`).join('\n')}`).join('\n\n')}`,
    );
    for (const r of records) {
      for (const a of r.attachments) {
        const dest = safePath(dir, a.file);
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(safePath(this.root, a.file), dest);
      }
      const raw = `raw/${r.id}.json`;
      if (existsSync(safePath(this.root, raw))) {
        const dest = safePath(dir, raw);
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(safePath(this.root, raw), dest);
      }
    }
  }
}
