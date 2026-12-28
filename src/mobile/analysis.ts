import { adjustMeal, withPredictions, type Adjustment, type Recipe } from '../shared/meal-log';
import { strengthPlan, authoritative } from '../shared/strength-journal';
import { withActivityOverrides, parseAnalysisOutput, finishRecordAnalysis, editActivityAnalysis } from '../../electron/core/record-analysis';
import { FoodCatalog } from '../../electron/core/nutrition';
import { recordPrompt } from '../../electron/ai/record-prompt';
import {lookupBrands} from '../shared/brand-nutrition';
import { parseModelJSON } from '../../electron/ai/transport';
import { analysisInstructions } from '../../electron/ai/prompts/analysis';
import { CURRENT_PROMPT } from '../../electron/ai/prompts/version';
import { coachInstructions, DEFAULT_COACH } from '../../electron/core/coaching';
import { selectMemories } from '../../electron/core/memory';
import { EMPTY_RULES, normalizeStoredEquipment } from '../shared/exercises';
import { validMemory } from '../shared/stats';
import { editedPortions } from '../shared/portions';
import { detailOf } from '../shared/record-detail';
import { newDeviceUUID, type PhoneRecord } from '../shared/device-sync';
import type { HealthRecord, Analysis, Food, Ingredient, Memory, SetEntry } from '../shared/types';
import { foodProductId } from '../shared/food';
import { QUICK_MEAL_ASSUMPTION, refineQuickMealRecord } from '../shared/quick-meals';
import type { PersonalLibrary } from '../shared/personal-library';
import type { AnalysisTarget, MobileModels } from './models';
import { stamp, type Row, type PhoneJournalModel } from './journal';
let catalogPromise: Promise<FoodCatalog> | undefined;
export function loadCatalog(): Promise<FoodCatalog> {
  catalogPromise ??= import('../../data/foods.json').then(
    (m) => new FoodCatalog((m.default?.foods ?? (m as unknown as { foods: Food[] }).foods) as Food[]),
  );
  return catalogPromise;
}
export function healthRecord(r: PhoneRecord): HealthRecord {
  const detail = r.detail;
  const steps =
    r.kind === 'steps'
      ? {
          engine: 'local' as const,
          at: r.occurredAt,
          summary: '手动记录步数',
          questions: [],
          assumptions: [],
          dailyActivity: {
            steps: r.steps,
            coverage: r.stepCoverage ?? ('partial' as const),
            scope: 'all' as const,
            sourceApp: 'iPhone 手动记录',
          },
        }
      : null;
  return {
    id: r.id,
    text: r.text,
    kind: r.kind === 'steps' ? 'note' : r.kind,
    occurredAt: r.occurredAt,
    timezone: r.timezone,
    deleted: r.deleted,
    attachments: r.photos.map((p, i) => ({
      name: '照片 ' + (i + 1),
      file: p.hash + '.' + p.mime.split('/')[1],
      sha256: p.hash,
      mime: p.mime,
    })),
    body: r.body ?? null,
    analysis: normalizeStoredEquipment(detail?.analysis ?? steps),
    revision: detail?.revision ?? 1,
    createdAt: detail?.createdAt ?? r.occurredAt,
    updatedAt: detail?.updatedAt ?? r.occurredAt,
    userPortions: r.portions,
    followups: detail?.followups ?? [],
    analysisPending: detail?.pending,
    status: detail?.status ?? (steps || r.kind === 'body' ? 'ready' : 'pending'),
    mealLog: detail?.mealLog,
    dishId: detail?.dishId,
    source: 'iPhone',
  };
}
function context(
  catalog: FoodCatalog,
  records: HealthRecord[],
  lib: PersonalLibrary | null,
  zone: string,
  extraFoods: Memory[] = [],
) {
  const memoriesAt = (date: Date) => {
    const versions =
      lib?.revisions
        .filter((r) => r.entity === 'memory')
        .map((r) => r.doc as import('../shared/types').Memory) ?? [];
    const base = (lib?.memories ?? []).flatMap((current) => {
      if (current.stale) return [];
      const currentStart = Math.max(
        Date.parse(current.startsAt),
        Date.parse(current.versionStartsAt ?? current.startsAt),
      );
      if (
        currentStart <= +date &&
        (current.active || !current.updatedAt || Date.parse(current.updatedAt) <= +date)
      ) {
        return [current];
      }
      const previous = versions
        .filter(
          (m) =>
            m.id === current.id &&
            Math.max(Date.parse(m.startsAt), Date.parse(m.versionStartsAt ?? m.startsAt)) <= +date,
        )
        .sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
      return previous ? [previous] : [];
    });
    if (!extraFoods.length) return base;
    const merged = [...base];
    for (const local of extraFoods) {
      if (local.kind !== 'food' || !local.food || !validMemory(local, date)) continue;
      const pid = foodProductId(local.food);
      const idx = merged.findIndex(
        (m) => m.id === local.id || (m.kind === 'food' && m.food && foodProductId(m.food) === pid),
      );
      if (idx >= 0) {
        const oldAt = Date.parse(merged[idx].updatedAt ?? merged[idx].startsAt) || 0;
        const newAt = Date.parse(local.updatedAt ?? local.startsAt) || 0;
        if (newAt >= oldAt) merged[idx] = local;
      } else {
        merged.push(local);
      }
    }
    return merged;
  };
  return {
    catalog,
    record: (id: string) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw Error('找不到这条历史记录。');
      return r;
    },
    records: () => records,
    timezone: lib?.timezone ?? zone,
    exerciseAliases: () => lib?.aliases ?? [],
    exerciseRules: () => lib?.rules ?? EMPTY_RULES,
    commonDishes: (at: Date) => (lib?.dishes ?? []).filter((d) => Date.parse(d.latestAt) <= +at),
    foodPresets: (at: Date) =>
      memoriesAt(at)
        .filter((m) => m.kind === 'food' && m.food && validMemory(m, at))
        .map((m) => m.food!),
    strengthPlan: (source:HealthRecord) => strengthPlan(source,records,memoriesAt(new Date(source.occurredAt)),lib?.aliases,lib?.rules),
    memoryContext: (purpose: 'meal' | 'training', query: string, at: Date) =>
      selectMemories(memoriesAt(at), purpose, query, at),
  };
}
export class PhoneAnalysis {
  private pending = new Map<string, Promise<Row>>();
  constructor(
    private phone: PhoneJournalModel,
    private models: Pick<MobileModels, 'infer'> & Partial<Pick<MobileModels, 'target' | 'settings'>>,
  ) {}
  target() {
    if (!this.models.target) throw Error('无法确认分析服务。');
    return this.models.target();
  }
  analyze(row: Row, photos: number[], target = this.models.target?.()) {
    const existing = this.pending.get(row.record.id);
    if (existing) return existing;
    const request = this.run(row, photos, target).finally(() => this.pending.delete(row.record.id));
    this.pending.set(row.record.id, request);
    return request;
  }
  async trainingPlan(record: PhoneRecord) {
    const [library,rows]=await Promise.all([this.phone.library(),this.phone.rows()]);
    const records=rows.filter(x=>x.record.kind==='training'&&!x.record.deleted&&x.record.id!==record.id)
      .map(x=>healthRecord(x.record));
    return context(new FoodCatalog([]),records,library,record.timezone).strengthPlan(healthRecord(record));
  }
  async buildLocalTraining(record:PhoneRecord, editing=false):Promise<PhoneRecord>{
    if(record.kind!=='training'||record.deleted||record.photos.length)return record;
    const source=healthRecord(record);
    const plan=await this.trainingPlan(record);
    if(!plan.local?.sets?.length&&!plan.local?.questions.length)return record;
    if(!authoritative(plan,source)&&!plan.local.questions.some(q=>/轮|档|实际重量|用了多少重量|递减组/.test(q)))return record;
    const analysis=withActivityOverrides(plan.local,source.analysis?.activityOverrides);
    const now=new Date().toISOString();
    return {...record,detail:detailOf({...source,analysis,status:analysis.questions.length?'needs_info':'ready',
      analysisPending:false,revision:source.revision+(editing?1:0),
      createdAt:record.detail?.createdAt??now,updatedAt:now})};
  }
  async buildLocalMeal(
    record: PhoneRecord,
    ingredients: Ingredient[],
    summary = '按常吃模板快速录入',
    recipes?: Recipe[],
  ): Promise<PhoneRecord> {
    const [catalog, library, rawRows, localFoods] = await Promise.all([
      loadCatalog(),
      this.phone.library(),
      this.phone.rows(),
      this.phone.personalFoods(),
    ]);
    const source = healthRecord(record);
    const records = rawRows.map((x) => healthRecord(x.record));
    const data = context(
      catalog,
      [source, ...records.filter((other) => other.id !== record.id)],
      library,
      record.timezone,
      localFoods,
    );
    const { a } = parseAnalysisOutput(
      source,
      {
        summary,
        questions: [],
        assumptions: [QUICK_MEAL_ASSUMPTION],
        ingredients,
      },
      'local',
    );
    const { analysis, status } = finishRecordAnalysis(data, source, a, 'local', true);
    if (status !== 'ready' || !analysis.macros || (analysis.unmatched?.length ?? 0) > 0) {
      throw new Error('所选食材缺少完整营养资料，请核对单位后再保存。');
    }
    const now = new Date().toISOString();
    const portions = editedPortions({ ...source, analysis: null }, analysis.ingredients ?? []);
    const detail = detailOf({
      ...source,
      analysis,
      mealLog: withPredictions(source,analysis,false,recipes),
      userPortions: portions,
      status: 'ready',
      analysisPending: false,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    return {
      ...record,
      portions,
      detail,
    };
  }
  private async run(row: Row, photos: number[], target?: AnalysisTarget) {
    const r = row.record,
      source = refineQuickMealRecord(healthRecord(r));
    if (r.deleted || !['meal', 'training'].includes(r.kind)) throw Error('请选择一条有效餐食或训练记录。');
    const [catalog, library, rawRows, localFoods] = await Promise.all([
      r.kind==='training'?new FoodCatalog([]):loadCatalog(),
      this.phone.library(),
      this.phone.rows(),
      r.kind==='training'?[]:this.phone.personalFoods(),
    ]);
    const records = rawRows.map((x) => healthRecord(x.record));
    const indices = [...new Set(photos)];
    if (indices.some((i) => !Number.isInteger(i) || !r.photos[i]))
      throw Error('所选照片已变化，请重新选择。');
    const input = { ...source, attachments: indices.map((i) => source.attachments[i]) };
    const data = context(catalog, [input, ...records.filter((other) => other.id !== r.id)], library, r.timezone, localFoods);
    const { prompt } = recordPrompt(data, r.id);
    const images = [];
    for (const index of indices) {
      const { url } = await this.phone.call<{ url?: string }>('preview', {
        photo: r.photos[index],
        full: true,
      });
      if (!url) throw Error('所选原照片尚未到达，请稍后重试或取消勾选。');
      images.push(url);
    }
    const reply = await this.models.infer(
      analysisInstructions(
        source.kind,
        source.kind === 'training'
          ? coachInstructions(library?.coach ?? DEFAULT_COACH, '训练记录').text
          : '',
      ),
      prompt,
      images,
      target,
    );
    const { a } = parseAnalysisOutput(input, parseModelJSON(reply.text), reply.provider);
    const brands=this.models.settings?.().brandSearch!==false&&input.kind==='meal'&&a.ingredients?.length&&!a.copyFromRecordId
      ?await lookupBrands(input,a.ingredients,data.records,data.foodPresets(new Date(input.occurredAt)),
        reply.provider==='deepseek'?undefined:(instructions,text,domains)=>this.models.infer(instructions,text,[],target,domains))
      :undefined;
    // Only first-party text is used for strength rules. Rebuild from synced raw records,
    // including offline answers, without trusting model-supplied preferences.
    a.memoryChanges = [];
    const { analysis, status } = finishRecordAnalysis(data, input, a, reply.provider, false, {
      provider: reply.provider,
      model: reply.model,
      promptVersion: CURRENT_PROMPT,
    },brands);
    const current = {
      ...source,
      mealLog: withPredictions(source,analysis,images.length>0),
      analysis,
      status,
      analysisPending: false,
      revision: source.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    try {
      return await this.phone.save({ ...r, portions: source.userPortions ?? r.portions, detail: detailOf(current) }, stamp(row));
    } catch (error) {
      const latest = (await this.phone.rows()).find((v) => v.record.id === r.id);
      if (!latest || stamp(latest) === stamp(row)) throw error;
      await this.phone.keepAttempt({
        id: newDeviceUUID(),
        record: r.id,
        revision: source.revision,
        at: analysis.at,
        analysis: detailOf(current).analysis!,
      });
      throw Error('分析期间记录已修改。返回结果已保存在本条的分析历史。');
    }
  }
  async correctSwim(row: Row, patch: Partial<Record<'minutes'|'elapsedMinutes'|'activeKcal'|'totalKcal'|'swimStroke'|'effort', number|string|null>>) {
    const source = healthRecord(row.record);
    if (source.deleted || source.analysis?.run?.activity !== 'swimming' || source.analysisPending)
      throw Error('请先确认游泳记录已分析且没有待处理的修改。');
    const analysis = editActivityAnalysis(source.analysis, { run: patch });
    return this.phone.save({
      ...row.record,
      detail: detailOf({ ...source, analysis, revision: source.revision + 1, updatedAt: new Date().toISOString() }),
    }, stamp(row));
  }
  async adjustMeal(row:Row, change:Adjustment) {
    const source=healthRecord(row.record);
    const next=adjustMeal(source,change,await loadCatalog());
    return this.phone.save({...row.record,
      portions: change.remove ? row.record.portions : editedPortions(source,next.analysis!.ingredients!),
      detail:detailOf({...next,revision:source.revision+1,updatedAt:new Date().toISOString()})},stamp(row));
  }
  async correct(row: Row, update: { food: number; fraction: number } | { sets: SetEntry[] }) {
    const source = refineQuickMealRecord(healthRecord(row.record)),
      prior = source.analysis;
    if (!prior || source.deleted) throw Error('请先分析记录。');
    let changes: Partial<Analysis>;
    if ('food' in update) {
      if (
        !prior.ingredients?.[update.food] ||
        !Number.isFinite(update.fraction) ||
        update.fraction < 0 ||
        update.fraction > 1
      )
        throw Error('请核对食材和食用比例。');
      changes = {
        ingredients: prior.ingredients.map((i, n) =>
          n === update.food
            ? {
                ...i,
                consumedFraction: { low: update.fraction, high: update.fraction },
                userCorrected: true,
              }
            : i,
        ),
      };
    } else changes = { sets: update.sets,questions:[],summary:'已手动核对训练组次。' };
    const [catalog, lib] = await Promise.all([loadCatalog(), this.phone.library()]),
      data = context(catalog, [source], lib, source.timezone);
    const { a } = parseAnalysisOutput(source, { ...prior, ...changes }, 'local');
    const { analysis, status } = finishRecordAnalysis(data, source, a, 'local', 'food' in update);
    const portions =
      'food' in update ? editedPortions(source, analysis.ingredients ?? []) : row.record.portions;
    return this.phone.save(
      {
        ...row.record,
        portions,
        detail: detailOf({
          ...source,
          mealLog:withPredictions(source,analysis,false),
          analysis,
          status,
          analysisPending: false,
          revision: source.revision + 1,
          updatedAt: new Date().toISOString(),
        }),
      },
      stamp(row),
    );
  }
  async followup(row: Row, answer: string) {
    const r = healthRecord(row.record);
    const trimmed = answer.trim();
    if (!trimmed || answer.length > 10000) throw Error('请填写 1 至 10000 字补充。');
    const nextText = r.text + '\n\n补充：' + trimmed;
    const at = new Date().toISOString(),
      followups = [
        ...(r.followups ?? []),
        {
          answer: trimmed,
          questions: r.analysis?.questions ?? [],
          at,
          previousAnalysis: r.analysis ?? undefined,
        },
      ];
    const next = {
        ...row.record,
        text: nextText,
        detail: detailOf({
          ...r,
          text: nextText,
          revision: r.revision + 1,
          updatedAt: at,
          followups,
          analysisPending: true,
        }),
      };
    const updated=r.kind==='training'&&!r.analysis?.sets?.some(s=>s.basisSource==='manual')?await this.buildLocalTraining(next):next;
    return this.phone.save(updated,stamp(row));
  }
}
