import { migrationPreview, confirmMigration } from './core/personal-library';
import { MacDeviceSync } from './core/device-folder';
import { todaySummary, setTodayRest } from './core/today';
import { JournalQueries } from './core/queries';
import { InboxSync } from './core/inbox';
import { validateMutation } from './core/ipc';
import { bodySchema, timeSchema } from './core/validation';
import { calendarDay, nextDayBoundary } from '../src/shared/dates';
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  safeStorage,
  Menu,
  nativeImage,
  net,
  powerMonitor,
} from 'electron';
import path from 'node:path';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, statSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HealthStore, atomicWrite, sniffImage } from './core/store';
import { isEncryptedArchive } from './core/archive';
import { FoodCatalog } from './core/nutrition';
import { splitHistorical } from '../src/shared/parser';
import { needsAnalysis } from '../src/shared/stats';
import {
  envelopeSchema,
  idSchema,
  ingredientSchema,
  readableError,
  memoryInputSchema,
} from './core/validation';
import { commonDishesFromRecords } from '../src/shared/dishes';
import { completedWorkout, priorSessions, workoutAnalysis } from '../src/shared/repeat-training';
import { adjustmentSchema, recipesSchema } from '../src/shared/meal-log';
import { buildQuickMealOptions, QUICK_MEAL_ASSUMPTION } from '../src/shared/quick-meals';
import { ChatGPTAuth, type SecretStorage } from './ai/auth';
import type { NetworkFetch } from './ai/network';
import { AssistantService } from './ai/service';
import { personalReport, evaluateDataset, EVALUATION_EXAMPLE } from '../src/shared/evaluation';
import type { Envelope, Food, HealthRecord, Snapshot } from '../src/shared/types';

app.setName('身体手记');
const demo = process.argv.includes('--demo') || process.env.HEALTH_DEMO === '1';
if (process.env.HEALTH_TEST_VAULT)
  app.setPath('userData', path.join(process.env.HEALTH_TEST_VAULT, 'app-profile'));
else if (demo) app.setPath('userData', path.join(app.getPath('temp'), 'bodyjournal-demo-app'));
else app.setPath('userData', path.join(app.getPath('appData'), 'BodyJournal'));
const root =
  process.env.HEALTH_TEST_VAULT ??
  (demo
    ? path.join(app.getPath('temp'), 'bodyjournal-demo-vault')
    : path.join(app.getPath('userData'), 'vault'));
const resource = (p: string) => path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), p);
const modelNetwork: NetworkFetch = (url, init) => net.fetch(url, init);
let win: BrowserWindow;
let store: HealthStore;
let auth: ChatGPTAuth;
let assistant: AssistantService;
let secrets: SecretStorage;
let timer: NodeJS.Timeout;
let securityError = '';
let refreshDay = () => {};
let deviceSync: MacDeviceSync;
let devicePoll: ReturnType<typeof setInterval>;
let queries: JournalQueries;
let inboxSync: InboxSync;
const attachments = new Map<string, { name: string; mime: string; base64: string; at: number }>();
const pendingRestores = new Map<string, { filePath: string; encrypted: boolean; at: number }>();
function emit(event: Record<string, unknown>, fromSync = false) {
  if (
    !fromSync &&
    event.type === 'changed' &&
    (!Array.isArray(event.scopes) || event.scopes.some((s) => ['energy', 'records', 'trends'].includes(s)))
  )
    deviceSync?.request();
  if (win && !win.isDestroyed()) win.webContents.send('health:event', event);
}
async function snapshot(): Promise<Snapshot & { demo: boolean }> {
  const secretState = await secrets.read().catch(() => ({}) as Record<string, unknown>);
  return {
    records: store.recordsWithDishes(true),
    commonDishes: store.commonDishes(),
    memories: store.memories(),
    messages: store.messages(),
    settings: store.getSettings(),
    connection: {
      ...auth.status(),
      hasDeepSeek: !!secretState.deepseekKey,
      hasGemini: !!secretState.geminiKey,
      geminiModels: assistant?.geminiModels() ?? [],
      error: securityError || auth.status().error,
    },
    sync: store.syncState,
    usage: store.usage(),
    vault: root,
    version: app.getVersion(),
    demo,
    coachProfile: store.coachProfile(),
    exerciseAliases: store.exerciseAliases(),
    exerciseRules: store.exerciseRules(),
    foodCandidates: store.foodCandidates(false),
    conversationStart: store.getConfig<string>('conversationStart'),
  };
}
async function overview(): Promise<Snapshot & { demo: boolean }> {
  const secretState = await secrets.read().catch(() => ({}) as Record<string, unknown>);
  return {
    records: queries.records({ limit: 12 }).items,
    memories: [],
    messages: [],
    summary: queries.summary(),
    migration: (() => {
      const r = store.getConfig<import('../src/shared/types').DayMigrationReport>('dayMigrationReport');
      return r
        ? {
            ...r,
            movedTotal: r.moved.length,
            moved: r.moved.slice(0, 20),
            reviewDays: r.reviewDays.slice(0, 20),
          }
        : undefined;
    })(),
    settings: store.getSettings(),
    connection: {
      ...auth.status(),
      hasDeepSeek: !!secretState.deepseekKey,
      hasGemini: !!secretState.geminiKey,
      geminiModels: assistant?.geminiModels() ?? [],
      error: securityError || auth.status().error,
    },
    sync: store.syncState,
    usage: store.usage(),
    vault: root,
    version: app.getVersion(),
    demo,
    coachProfile: store.coachProfile(),
    exerciseAliases: store.exerciseAliases(),
    exerciseRules: store.exerciseRules(),
    conversationStart: store.getConfig<string>('conversationStart'),
  };
}
function assertAvailable() {
  if (assistant.isBusy()) throw new Error('分析进行中，请完成或取消后再进行此操作。');
}
async function chooseImages() {
  for (const [k, v] of attachments) if (Date.now() - v.at > 7200000) attachments.delete(k);
  const picked = await dialog.showOpenDialog(win, {
    title: '选择餐食照片或训练截图',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  });
  if (picked.canceled) return [];
  const result = [];
  for (const file of picked.filePaths.slice(0, 8)) {
    if (statSync(file).size > 20 * 1024 * 1024) throw new Error('单张图片不能超过 20 MB');
    const data = readFileSync(file);
    const mime = sniffImage(data);
    const base64 = data.toString('base64');
    const token = randomUUID();
    attachments.set(token, { name: path.basename(file), mime, base64, at: Date.now() });
    result.push({ token, name: path.basename(file), preview: `data:${mime};base64,${base64}` });
  }
  return result;
}
async function invoke(action: string, payload: any) {
  payload = validateMutation(action, payload);
  switch (action) {
    case 'device:migrationPreview':
      return migrationPreview(store);
    case 'device:migrationConfirm':
      confirmMigration(store, z.string().uuid().parse(payload.ticket));
      deviceSync.request();
      return deviceSync.status();
    case 'device:status':
      return deviceSync.status();
    case 'device:sync':
      return deviceSync.sync();
    case 'device:pause':
      return deviceSync.pause();
    case 'device:code':
      return deviceSync.recovery();
    case 'device:configure': {
      const p = z
        .object({ mode: z.enum(['create', 'join', 'reconnect']), code: z.string().max(200).optional() })
        .parse(payload);
      const chosen = await dialog.showOpenDialog(win, {
        title: '选择身体手记专用共享文件夹',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (chosen.canceled) return deviceSync.status();
      return deviceSync.configure(chosen.filePaths[0], p.mode, p.code);
    }
    case 'device:info':
      return store.deviceRecords.info(idSchema.parse(payload.id));
    case 'device:enroll': {
      const p = z
        .object({
          id: idSchema,
          revision: z.number().int(),
          photos: z.array(z.number().int().min(0).max(7)).max(8),
        })
        .parse(payload);
      store.deviceRecords.enroll(p.id, p.revision, p.photos);
      deviceSync.request();
      return store.deviceRecords.info(p.id);
    }
    case 'device:resolve': {
      const p = z
        .object({
          id: idSchema,
          parents: z.array(z.uuid()).min(2).max(64),
          choice: z.uuid(),
          text: z.string().max(100000).optional(),
        })
        .parse(payload);
      store.deviceRecords.resolve(p.id, p.parents, p.choice, p.text);
      deviceSync.request();
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends'] });
      return store.deviceRecords.info(p.id);
    }
    case 'today:get':
      return todaySummary(store);
    case 'energy:overview':
      return store.energy.overview(new Date(), payload?.date);
    case 'today:rest':
      setTodayRest(store, payload);
      emit({ type: 'changed', scopes: ['today'] });
      return;
    case 'snapshot':
      return snapshot();
    case 'migration:get':
      return store.getConfig('dayMigrationReport');
    case 'overview':
      return overview();
    case 'records:list':
      return queries.records(payload ?? {});
    case 'record:get':
      return store.record(idSchema.parse(payload.id));
    case 'messages:list':
      return queries.messages(payload ?? {});
    case 'message:get': {
      const id = idSchema.parse(payload.id);
      const row = store.db.prepare('SELECT doc FROM messages WHERE id=?').get(id);
      if (!row) throw new Error('这条对话当前不可用');
      return JSON.parse(String(row.doc));
    }
    case 'calendar:get':
      return queries.calendar(payload);
    case 'trends:get':
      return queries.trends(payload);
    case 'profile:get':
      return {
        memories: store.memories(),
        commonDishes: store.commonDishes(),
        foodCandidates: store.foodCandidates(false),
      };
    case 'training:preview':
      return store.strengthPlan(
        z.object({ text: z.string().max(100000), occurredAt: timeSchema }).parse(payload),
      );
    case 'training:review':
      return store.reviewStrength();
    case 'training:correct': {
      const corrected = store.correctStrength(payload.items);
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return corrected;
    }
    case 'training:previous':
      return priorSessions(store.records(), Date.parse(timeSchema.parse(payload.before)));
    case 'meal:adjust': {
      const result = store.adjustMeal(
        idSchema.parse(payload.id),
        z.number().int().positive().parse(payload.revision),
        adjustmentSchema.parse(payload.change),
      );
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends'] });
      return result;
    }
    case 'meal:catalog':
      return z
        .array(z.number().int().positive())
        .max(80)
        .parse(payload.ids)
        .map((id) => store.catalog.get(id))
        .filter(Boolean);
    case 'meal:quickOptions': {
      const records = store.records().filter((r) => r.kind === 'meal');
      const dishes = commonDishesFromRecords(records, store.dishDefinitions(), store.getSettings().timezone);
      const options = buildQuickMealOptions({
        dishes,
        memories: store.memories(),
        records,
        catalog: store.catalog,
      });
      const foodIds = [
        ...new Set(
          options.flatMap((o) =>
            [...o.ingredients, ...(o.last?.items ?? [])]
              .map((i) => i.foodId)
              .filter((id): id is number => id !== null),
          ),
        ),
      ];
      const catalogFoods = foodIds.map((id) => store.catalog.get(id)).filter((f): f is Food => !!f);
      return { options, catalogFoods };
    }
    case 'dish:forRecord': {
      const id = idSchema.parse(payload.id);
      return store.commonDishes().filter((d) => d.recordIds.includes(id));
    }
    case 'exercise:examples':
      return store.db
        .prepare(
          "SELECT json_extract(j.value,'$.originalExercise') AS raw,j.value FROM records r,json_each(r.doc,'$.analysis.sets') j WHERE coalesce(json_extract(r.doc,'$.deleted'),0)=0 GROUP BY coalesce(json_extract(j.value,'$.originalExercise'),json_extract(j.value,'$.exercise'))",
        )
        .all()
        .map((r, i) => ({ id: String(i), analysis: { sets: [JSON.parse(String(r.value))] } }));
    case 'energy:get':
      return store.energy.view(payload ?? {});
    case 'energy:stepsSave': {
      const result = store.energy.saveSteps(payload);
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:sourceOpen': {
      const source = z.enum(['resting', 'met', 'protein']).parse(payload.source);
      return shell.openExternal(
        {
          resting: 'https://pubmed.ncbi.nlm.nih.gov/2305711/',
          met: 'https://pacompendium.com/adult-compendium/',
          protein: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5477153/',
        }[source],
      );
    }
    case 'energy:profileSave': {
      const result = store.energy.saveProfile(payload);
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:daySave': {
      const result = store.energy.saveDay(payload);
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:targetSave': {
      const result = store.energy.saveTarget(payload);
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:goalApply': {
      const result = store.energy.applyProposal(idSchema.parse(payload.id));
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:goalUndo': {
      store.energy.undoTarget(idSchema.parse(payload.id));
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return;
    }
    case 'energy:calibrationApply': {
      const result = store.energy.applyCalibration();
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'energy:calibrationReset': {
      const result = store.energy.resetCalibration();
      emit({ type: 'changed', scopes: ['energy', 'overview', 'messages'] });
      return result;
    }
    case 'attachment:choose':
      return chooseImages();
    case 'attachment:discard': {
      const tokens = z
        .array(z.string())
        .max(32)
        .parse(payload?.tokens ?? []);
      for (const t of tokens) attachments.delete(t);
      return;
    }
    case 'attachment:get':
      return store.attachmentData(
        idSchema.parse(payload.id),
        z.number().int().min(0).max(7).parse(payload.index),
      );
    case 'record:create': {
      const input = z
        .object({
          kind: z.enum(['meal', 'training', 'body', 'note']),
          text: z.string().max(100000),
          occurredAt: timeSchema,
          dateLocked: z.boolean().optional(),
          body: bodySchema.optional(),
          attachmentTokens: z.array(z.string()).max(8).default([]),
          workout: completedWorkout.optional(),
          recipes: recipesSchema.optional(),
          ingredients: z.array(ingredientSchema).max(40).optional(),
          summary: z.string().max(500).optional(),
        })
        .parse(payload);
      const images = input.attachmentTokens.map((t) => {
        const a = attachments.get(t);
        if (!a) throw new Error('图片选择已过期，请重新选择');
        return a;
      });
      const e = {
        version: 1,
        id: randomUUID(),
        kind: input.kind,
        text: input.text,
        occurredAt: input.occurredAt,
        dateLocked: input.dateLocked,
        timezone: store.getSettings().timezone,
        body: input.body,
        attachments: images,
      };
      const r = store.transaction(() => {
        const record = store.importEnvelope(e).record;
        if (input.kind === 'training' && input.workout)
          return store.applyAnalysis(record.id, workoutAnalysis(input.workout), 'local', record.revision);
        if (input.kind !== 'meal' || !input.ingredients?.length) return record;
        return store.applyAnalysis(
          record.id,
          {
            summary: input.summary || '按常吃模板快速录入',
            questions: [],
            assumptions: [QUICK_MEAL_ASSUMPTION],
            ingredients: input.ingredients,
          },
          'local',
          record.revision,
          true,
          undefined,
          input.recipes,
        );
      });
      for (const t of input.attachmentTokens) attachments.delete(t);
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return r;
    }
    case 'record:update': {
      const id = idSchema.parse(payload.id);
      const r = store.revise(
        id,
        {
          text: payload.text,
          occurredAt: payload.occurredAt,
          body: payload.body,
          deleted: payload.deleted,
          followup: payload.followup,
        },
        z.number().int().parse(payload.revision),
      );
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return r;
    }
    case 'record:activityUpdate': {
      const r = store.updateActivity(payload);
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return r;
    }
    case 'record:undo': {
      const r = store.undoRecord(idSchema.parse(payload.id));
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return r;
    }
    case 'record:history':
      return store.history(idSchema.parse(payload.id));
    case 'record:analyze': {
      const ids = z.array(idSchema).min(1).max(5000).parse(payload.ids);
      if (payload.analysis) {
        if (ids.length !== 1) throw new Error('请逐条修正分析');
        const r = store.applyAnalysis(
          ids[0],
          payload.analysis,
          'local',
          z.number().int().parse(payload.revision),
          z.boolean().optional().parse(payload.manualMeal) ?? false,
        );
        emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
        return r;
      }
      return z.boolean().optional().parse(payload.enqueue)
        ? assistant.enqueueAnalysis(ids)
        : assistant.analyze(ids);
    }
    case 'record:analyzePending':
      return assistant.analyze(
        store
          .records()
          .filter(needsAnalysis)
          .map((r) => r.id),
        { pendingOnly: true },
      );
    case 'record:importHistory': {
      const text = z.string().max(500000).parse(payload.text);
      const parsed = splitHistorical(text);
      if (payload.preview) return parsed;
      const result = store.importMany(
        parsed.map((p) => ({ version: 1, id: randomUUID(), kind: 'training', ...p })),
      );
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return result;
    }
    case 'record:importFiles': {
      const selected = await dialog.showOpenDialog(win, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '手机记录', extensions: ['json'] }],
      });
      if (selected.canceled) return 0;
      let count = 0;
      for (const f of selected.filePaths) {
        if (statSync(f).size > 40 * 1024 * 1024) throw new Error('记录文件过大');
        if (!store.importEnvelope(JSON.parse(readFileSync(f, 'utf8')), path.dirname(f), '文件导入').duplicate)
          count++;
      }
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return count;
    }
    case 'sync': {
      inboxSync.retry();
      await inboxSync.scan();
      return store.syncState;
    }
    case 'memory:get': {
      const id = idSchema.parse(payload.id),
        row = store.db.prepare('SELECT doc FROM memories WHERE id=?').get(id);
      if (!row) throw new Error('这条记忆当前不可用');
      return JSON.parse(String(row.doc));
    }
    case 'memory:history':
      return store.memoryHistory(idSchema.parse(payload.id));
    case 'memory:save': {
      const m = store.saveMemory(payload.memory, payload.id ? idSchema.parse(payload.id) : undefined);
      emit({ type: 'changed', scopes: ['profile', 'overview', 'messages'] });
      return m;
    }
    case 'coach:save': {
      const p = store.saveCoachProfile(payload);
      emit({ type: 'changed' });
      return p;
    }
    case 'exercise:reclassifyMany': {
      const result = store.reclassifyExercises(payload.changes);
      emit({ type: 'changed' });
      return result;
    }
    case 'exercise:reclassify': {
      const a = store.reclassifyExercise(payload.raw, payload.name);
      emit({ type: 'changed' });
      return a;
    }
    case 'memory:tidy': {
      const r = store.tidyMemories();
      emit({ type: 'changed', scopes: ['profile', 'overview', 'messages'] });
      return r;
    }
    case 'food:candidateIgnore': {
      const r = store.ignoreFoodCandidate(payload.name);
      emit({ type: 'changed' });
      return r;
    }
    case 'exercise:rules': {
      const r = store.saveExerciseRules(payload);
      emit({ type: 'changed' });
      return r;
    }
    case 'exercise:deleteAlias': {
      const r = store.deleteExerciseAlias(payload.raw);
      emit({ type: 'changed' });
      return r;
    }
    case 'record:setDeleted': {
      const r = store.setRecordDeleted(payload.id, payload.deleted);
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return r;
    }
    case 'chat:undoMemory': {
      store.undoChatMemory(idSchema.parse(payload.id));
      emit({ type: 'changed', scopes: ['profile', 'overview', 'messages'] });
      return;
    }
    case 'memory:undo': {
      const m = store.undoMemory(idSchema.parse(payload.id));
      emit({ type: 'changed', scopes: ['profile', 'overview', 'messages'] });
      return m;
    }
    case 'settings:save': {
      const old = store.getSettings();
      const value = { ...payload, inbox: old.inbox };
      if (!Array.isArray(auth.status().models) || !value.chatgptModel) {
      } else if (auth.status().models.length && !auth.status().models.includes(value.chatgptModel))
        throw new Error('请选择此账号可用的模型。');
      const s = store.setSettings(value);
      refreshDay();
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return s;
    }
    case 'inbox:choose': {
      const r = await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'createDirectory'],
        title: '选择 iCloud 收件箱',
      });
      if (r.canceled) return;
      store.setSettings({ ...store.getSettings(), inbox: r.filePaths[0] });
      await restartInbox();
      emit({ type: 'changed', scopes: ['overview'] });
      return r.filePaths[0];
    }
    case 'inbox:prepare': {
      const p = store.getSettings().inbox;
      mkdirSync(p, { recursive: true, mode: 0o700 });
      await shell.openPath(p);
      await restartInbox();
      emit({ type: 'changed', scopes: ['overview'] });
      return p;
    }
    case 'vault:open':
      return shell.openPath(root);
    case 'shortcuts:open':
      return shell.openPath(resource('shortcuts'));
    case 'steps:shortcutInstall': {
      const error = await shell.openPath(resource('shortcuts/安装记步数.command'));
      if (error) throw new Error(error);
      return;
    }
    case 'docs:open':
      return shell.openPath(resource('docs/使用说明.html'));
    case 'backup:save': {
      assertAvailable();
      const pwd = z.string().max(500).optional().parse(payload?.password);
      const password = pwd?.trim() ? pwd : undefined;
      const r = await dialog.showSaveDialog(win, {
        title: password ? '保存加密完整备份' : '保存完整备份',
        defaultPath: `身体手记-${new Date().toISOString().slice(0, 10)}.bodyjournal`,
        filters: [{ name: '身体手记备份', extensions: ['bodyjournal'] }],
      });
      if (r.canceled || !r.filePath) return;
      store.backup(r.filePath, password);
      return r.filePath;
    }
    case 'backup:pickRestore': {
      assertAvailable();
      for (const [k, v] of pendingRestores) if (Date.now() - v.at > 1800000) pendingRestores.delete(k);
      const r = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: '身体手记备份', extensions: ['bodyjournal'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      const filePath = r.filePaths[0];
      const encrypted = isEncryptedArchive(filePath);
      const ticket = randomUUID();
      pendingRestores.set(ticket, { filePath, encrypted, at: Date.now() });
      return { ticket, name: path.basename(filePath), encrypted };
    }
    case 'backup:restore': {
      assertAvailable();
      const input = z
        .object({ ticket: z.uuid().optional(), password: z.string().max(500).optional() })
        .optional()
        .parse(payload);
      let targetFile = '';
      if (input?.ticket) {
        const item = pendingRestores.get(input.ticket);
        if (!item || !existsSync(item.filePath)) throw new Error('备份选择已过期，请重新选择备份文件。');
        targetFile = item.filePath;
      } else {
        const r = await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [{ name: '身体手记备份', extensions: ['bodyjournal'] }],
        });
        if (r.canceled || !r.filePaths[0]) return;
        const confirm = await dialog.showMessageBox(win, {
          type: 'question',
          buttons: ['取消', '恢复备份'],
          defaultId: 0,
          cancelId: 0,
          message: '用所选备份恢复档案？',
          detail: '当前档案会先自动备份。账号密钥不会被导入或覆盖。',
        });
        if (confirm.response !== 1) return;
        targetFile = r.filePaths[0];
      }
      await deviceSync.pause();
      await inboxSync.stop();
      let backup;
      try {
        backup = store.restoreFile(targetFile, input?.password);
        if (input?.ticket) pendingRestores.delete(input.ticket);
        runStoreMigrations();
        rmSync(path.join(app.getPath('userData'), 'inbox-state.json'), { force: true });
      } finally {
        await restartInbox();
      }
      emit({ type: 'changed' });
      return backup;
    }
    case 'storage:summary':
      return deviceSync.storageSummary(inboxSync);
    case 'storage:cleanSync': {
      const res = await deviceSync.cleanSyncFolder(inboxSync);
      emit({ type: 'changed', scopes: ['sync', 'overview'] });
      return res;
    }
    case 'storage:purgePreview':
      return store.previewTrashPurge();
    case 'storage:purgeTrash': {
      assertAvailable();
      const res = await deviceSync.purgeTrash();
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'profile', 'trends', 'messages'] });
      return res;
    }
    case 'export': {
      const r = await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'createDirectory'],
        title: '选择导出位置',
      });
      if (r.canceled) return;
      const dir = path.join(r.filePaths[0], `身体手记导出-${Date.now()}`);
      store.exportReadable(dir);
      await shell.openPath(dir);
      return dir;
    }
    case 'chat:send':
      return assistant.chat(z.string().max(10000).parse(payload.text));
    case 'chat:cancel':
      assistant.cancel(
        z
          .object({ taskId: idSchema.optional() })
          .strict()
          .parse(payload ?? {}).taskId,
      );
      return;
    case 'chat:new': {
      assertAvailable();
      store.setConfig('conversationStart', new Date().toISOString());
      emit({ type: 'new-chat' });
      return;
    }
    case 'chat:remember': {
      const m = store.messages().find((m) => m.id === payload.id && m.role === 'user');
      if (!m) throw new Error('未找到你的这句话');
      return {
        kind: 'fact',
        text: m.text,
        startsAt: m.createdAt,
        expiresAt: null,
        sourceIds: [],
        active: true,
        confirmed: true,
      };
    }
    case 'auth:login': {
      assertAvailable();
      const c = await auth.login();
      const models = c.models;
      if (models.length && !models.includes(store.getSettings().chatgptModel))
        store.setSettings({ ...store.getSettings(), chatgptModel: models[0] });
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return c;
    }
    case 'auth:logout':
      assertAvailable();
      await auth.logout();
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return;
    case 'auth:models': {
      assertAvailable();
      const models = await auth.listModels();
      if (models.length && !models.includes(store.getSettings().chatgptModel))
        store.setSettings({ ...store.getSettings(), chatgptModel: models[0] });
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return models;
    }
    case 'auth:usage':
      return shell.openExternal('https://chatgpt.com/settings/usage');
    case 'auth:test': {
      const icon = resource('assets/connection-test.png');
      const data = readFileSync(icon);
      return assistant.testConnection(`data:image/png;base64,${data.toString('base64')}`);
    }
    case 'deepseek:save': {
      assertAvailable();
      const key = z.string().trim().min(10).max(500).parse(payload.key);
      const all = await secrets.read();
      await secrets.write({ ...all, deepseekKey: key });
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return;
    }
    case 'deepseek:remove': {
      assertAvailable();
      const all = await secrets.read();
      delete all.deepseekKey;
      await secrets.write(all);
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return;
    }
    case 'gemini:save': {
      assertAvailable();
      const key = z.string().trim().min(10).max(500).parse(payload.key);
      const all = await secrets.read();
      await secrets.write({ ...all, geminiKey: key });
      const models = await assistant.listGeminiModels().catch(() => [] as string[]);
      const cur = store.getSettings();
      if (models.length && !models.includes(cur.geminiModel)) {
        store.setSettings({ ...cur, geminiModel: models[0] });
      }
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return models;
    }
    case 'gemini:remove': {
      assertAvailable();
      const all = await secrets.read();
      delete all.geminiKey;
      await secrets.write(all);
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return;
    }
    case 'gemini:models': {
      assertAvailable();
      const models = await assistant.listGeminiModels();
      const cur = store.getSettings();
      if (models.length && !models.includes(cur.geminiModel)) {
        store.setSettings({ ...cur, geminiModel: models[0] });
      }
      emit({ type: 'changed', scopes: ['overview', 'energy', 'profile'] });
      return models;
    }
    case 'gemini:aiStudio':
      return shell.openExternal('https://aistudio.google.com/apikey');
    case 'evaluation:personal':
      return personalReport(store.records());
    case 'evaluation:open': {
      const selected = await dialog.showOpenDialog(win, {
        title: '选择精度评测文件',
        properties: ['openFile'],
        filters: [{ name: '评测数据', extensions: ['json'] }],
      });
      if (selected.canceled || !selected.filePaths[0]) return null;
      const file = selected.filePaths[0],
        info = statSync(file);
      if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('请选择不超过10 MB的评测文件');
      return {
        filename: path.basename(file),
        report: evaluateDataset(JSON.parse(readFileSync(file, 'utf8'))),
      };
    }
    case 'evaluation:exampleSave': {
      const selected = await dialog.showSaveDialog(win, {
        title: '保存合成评测示例',
        defaultPath: '身体手记-合成评测示例.json',
        filters: [{ name: '评测数据', extensions: ['json'] }],
      });
      if (selected.canceled || !selected.filePath) return null;
      atomicWrite(selected.filePath, JSON.stringify(EVALUATION_EXAMPLE, null, 2));
      return path.basename(selected.filePath);
    }
    case 'dish:save': {
      const result = store.saveDish(payload);
      emit({ type: 'changed' });
      return result;
    }
    case 'food:search':
      return store.catalog.search(z.string().max(150).parse(payload.query));
    default:
      throw new Error('不支持的操作');
  }
}
function runStoreMigrations() {
  store.migrate016();
  store.repairExerciseAliases();
  store.migrateExerciseRules();
  store.migrateSeatedPress();
  store.migrateMemoryTopics();
  store.migrateTrainingNotationParsing();
  store.migrateMealFollowupContext();
  store.migrateMealFormattingEdits();
  store.migrateEnergyParsing();
  store.migrateCardio();
  store.recoverSwimmingAnalyses();
  store.migrateEquipmentNames();
  store.migrateFoodRenameAliases();
  store.refreshPersonalization();
}
async function restartInbox() {
  await inboxSync?.stop();
  inboxSync = new InboxSync(store, path.join(app.getPath('userData'), 'inbox-state.json'), (imported) =>
    emit({
      type: 'changed',
      scopes: imported ? ['overview', 'records', 'energy', 'profile', 'trends', 'messages'] : ['sync'],
    }),
  );
  inboxSync.start();
}

async function start() {
  const data = JSON.parse(readFileSync(resource('data/foods.json'), 'utf8')) as { foods: Food[] };
  const inbox =
    process.env.HEALTH_TEST_VAULT || demo
      ? path.join(root, 'inbox')
      : path.join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs/Shortcuts/BodyJournal/inbox');
  store = new HealthStore(root, new FoodCatalog(data.foods), inbox);
  if (process.env.HEALTH_TEST_VAULT || demo) mkdirSync(inbox, { recursive: true });
  const keyFile = path.join(app.getPath('userData'), 'device-pairing.enc');
  deviceSync = new MacDeviceSync(
    store,
    path.join(app.getPath('userData'), 'device-folder.json'),
    app.isPackaged ? resource('journal-folder') : path.join(app.getAppPath(), 'dist-electron/journal-folder'),
    {
      read: async () =>
        existsSync(keyFile) ? (await safeStorage.decryptStringAsync(readFileSync(keyFile))).result : '',
      write: async (code) => {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw Error('系统钥匙串不可用，请解锁后重试。');
        atomicWrite(keyFile, await safeStorage.encryptStringAsync(code));
      },
    },
    () => {
      emit({ type: 'device-sync' });
      emit({ type: 'changed', scopes: ['records', 'overview', 'energy', 'trends'] }, true);
    },
    app.getVersion(),
  );
  const secretFile = path.join(app.getPath('userData'), 'credentials.enc');
  secrets = {
    async read() {
      if (!existsSync(secretFile)) return {};
      if (!(await safeStorage.isAsyncEncryptionAvailable()))
        throw new Error('系统钥匙串暂时不可用，无法读取模型连接。');
      const decrypted = await safeStorage.decryptStringAsync(readFileSync(secretFile));
      if (decrypted.shouldReEncrypt)
        atomicWrite(secretFile, await safeStorage.encryptStringAsync(decrypted.result));
      return JSON.parse(decrypted.result);
    },
    async write(v) {
      if (!(await safeStorage.isAsyncEncryptionAvailable()))
        throw new Error('系统钥匙串暂时不可用，未保存密钥。');
      atomicWrite(secretFile, await safeStorage.encryptStringAsync(JSON.stringify(v)));
    },
  };
  auth = new ChatGPTAuth(
    app.getPath('userData'),
    secrets,
    (url) => shell.openExternal(url),
    () => emit({ type: 'changed' }),
    modelNetwork,
  );
  await auth.init().catch((e) => {
    securityError = readableError(e);
  });
  assistant = new AssistantService(
    store,
    auth,
    secrets,
    emit,
    (url) => {
      let image = nativeImage.createFromDataURL(url);
      if (image.isEmpty()) throw new Error('这张图片暂时无法读取，请转为 JPEG 或 PNG。');
      const size = image.getSize();
      if (Math.max(size.width, size.height) > 1600)
        image = image.resize(size.width >= size.height ? { width: 1600 } : { height: 1600 });
      return 'data:image/jpeg;base64,' + image.toJPEG(82).toString('base64');
    },
    modelNetwork,
  );
  if (process.argv.includes('--check-connection')) {
    try {
      if (securityError) throw new Error(securityError);
      console.log(
        JSON.stringify({
          connectionCheck: 'started',
          provider: store.getSettings().provider,
          geminiModel: store.getSettings().geminiModel,
        }),
      );
      await assistant.testConnection(
        'data:image/png;base64,' + readFileSync(resource('assets/connection-test.png')).toString('base64'),
      );
      console.log(
        JSON.stringify({
          connectionCheck: 'passed',
          provider: store.getSettings().provider,
          geminiModel: store.getSettings().geminiModel,
        }),
      );
      app.quit();
      return;
    } catch (e) {
      console.error(JSON.stringify({ connectionCheck: 'failed', error: readableError(e) }));
      app.exit(1);
      return;
    }
  }
  if (demo && store.records().length === 0) {
    const { seedDemo } = await import('./demo');
    seedDemo(store);
  }
  runStoreMigrations();
  queries = new JournalQueries(store);
  if (process.argv.includes('--import-dishes')) {
    try {
      const file = process.argv[process.argv.indexOf('--import-dishes') + 1];
      if (!file || statSync(file).size > 1024 * 1024) throw new Error('请选择不超过1 MB的餐食分组文件');
      const groups = z
        .array(z.unknown())
        .min(1)
        .max(100)
        .parse(JSON.parse(readFileSync(file, 'utf8')));
      store.backup(path.join(root, 'backups', `before-dish-import-${Date.now()}.bodyjournal`));
      store.saveDishes(groups);
      console.log(JSON.stringify({ dishImport: 'completed', groups: groups.length }));
      app.quit();
      return;
    } catch (e) {
      console.error(JSON.stringify({ dishImport: 'failed', error: readableError(e) }));
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes('--analyze-record')) {
    try {
      const id = idSchema.parse(process.argv[process.argv.indexOf('--analyze-record') + 1]);
      const result = await assistant.analyze([id]);
      const record = result.items[0]?.record;
      console.log(
        JSON.stringify({
          recordAnalysis: 'completed',
          status: record?.status,
          ingredientCount: record?.analysis?.ingredients?.length ?? 0,
          questionCount: record?.analysis?.questions.length ?? 0,
        }),
      );
      app.quit();
      return;
    } catch (e) {
      console.error(JSON.stringify({ recordAnalysis: 'failed', error: readableError(e) }));
      app.exit(1);
      return;
    }
  }
  const profileImport = path.join(app.getPath('userData'), 'coach-profile-import.json');
  if (existsSync(profileImport)) {
    store.saveCoachProfile(JSON.parse(readFileSync(profileImport, 'utf8')));
    renameSync(profileImport, path.join(app.getPath('userData'), 'coach-profile-imported.json'));
  }
  win = new BrowserWindow({
    width: 1300,
    height: 900,
    minWidth: 860,
    minHeight: 650,
    title: '身体手记',
    backgroundColor: '#f7faf9',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 20, y: 20 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  ipcMain.handle('health:invoke', async (event, action, payload) => {
    try {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw new Error('不允许的调用来源');
      const value = await invoke(String(action), payload);
      if (
        /^(record:(create|update|undo|setDeleted|analyze)|energy:(stepsSave|profileSave|daySave|targetSave|goalApply|goalUndo|calibrationApply|calibrationReset))$/.test(
          action,
        )
      )
        deviceSync.request();
      return { ok: true, value };
    } catch (e) {
      return { ok: false, error: readableError(e) };
    }
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '身体手记',
        submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'quit' }],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] },
    ]),
  );
  if (process.env.HEALTH_DEV === '1') await win.loadURL('http://127.0.0.1:5179');
  else await win.loadFile(path.join(app.getAppPath(), 'dist/index.html'));
  win.show();
  void secrets
    .read()
    .then((s) => {
      if (s.geminiKey)
        return assistant.listGeminiModels().then((models) => {
          const cur = store.getSettings();
          if (models.length && !models.includes(cur.geminiModel))
            store.setSettings({ ...cur, geminiModel: models[0] });
          emit({ type: 'changed', scopes: ['overview', 'profile'] });
        });
    })
    .catch(() => {});
  await restartInbox();
  let dateKey = '';
  refreshDay = () => {
    const zone = store.getSettings().timezone,
      key = store.energy.today() + '|' + calendarDay(new Date().toISOString(), zone);
    if (key !== dateKey) {
      dateKey = key;
      store.energy.syncTarget();
      store.energy.invalidate();
      store.invalidateMemoryAnswers();
      emit({ type: 'changed', scopes: ['overview', 'energy', 'records', 'trends', 'messages'] });
    }
    clearTimeout(timer);
    timer = setTimeout(
      refreshDay,
      Math.min(2147483647, Math.max(100, nextDayBoundary(new Date(), zone) - Date.now() + 50)),
    );
  };
  refreshDay();
  powerMonitor.on('resume', () => {
    refreshDay();
    inboxSync.request(0);
    deviceSync.request();
  });
  deviceSync.request();
  devicePoll = setInterval(() => deviceSync.request(), 60000);
  win.on('focus', () => {
    refreshDay();
    deviceSync.request();
  });
  app.on('activate', () => {
    if (!win.isDestroyed()) win.show();
    refreshDay();
    inboxSync.request(0);
  });
}
if (!app.requestSingleInstanceLock() && !process.env.HEALTH_TEST_VAULT) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      dialog.showErrorBox('身体手记未能启动', readableError(e));
      app.exit(1);
    });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    clearTimeout(timer);
    clearInterval(devicePoll);
    assistant?.cancel();
    void inboxSync?.stop();
    store?.close();
  });
}
