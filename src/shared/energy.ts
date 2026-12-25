import { CARDIO_ACTIVITY_LABELS, cardioUsesSteps, recordCardio, walkingMET } from './cardio';
import { swimmingEstimate } from './swimming';
import type {
  ActivityLevel,
  DailyEnergyEstimate,
  DailyEnergyInput,
  EnergyCalibration,
  EnergyCalibrationCheck,
  EnergyGoal,
  EnergyProfile,
  EnergyTarget,
  EnergyWorkout,
  HealthRecord,
  Range,
  RunEntry,
  DailyActivity,
  WalkingEstimate,
  ActivityDuplicate,
  StepReference,
} from './types';
import { journalDay as localDay, calendarDay, dayBounds, atTime } from './dates';
import { inferSession, runCompletion } from './exercises';

export const ENERGY_RECORD_POLICY_VERSION = 'reviewed-records-v2';

// Older step-only saves used false for records that had not arrived yet.
export function coverageOf(input?: DailyEnergyInput | null) {
  if (!input || input.autoCoverage) return 'auto';
  const legacySteps =
    input.autoCoverage === undefined && (input.steps !== undefined || input.walkingKm !== undefined);
  const mealsMissing = !input.mealComplete && !(legacySteps && !input.mealSources?.length);
  const activityMissing = !input.activityComplete && !(legacySteps && !input.activitySources?.length);
  if (mealsMissing) return activityMissing ? 'both' : 'meals';
  if (activityMissing) return 'activity';
  return input.autoCoverage === false ? 'full' : 'auto';
}
export const ENERGY_MODEL_VERSION = 'mifflin-compendium2024-fixed-steps-v5';
export const LEGACY_ENERGY_MODEL_VERSION = 'mifflin-compendium2024-steps-v4';
export const ACTIVITY_LEVELS: Record<ActivityLevel, { label: string; factor: Range }> = {
  seated: { label: '主要久坐', factor: { low: 1.2, high: 1.35 } },
  walking: { label: '日常走动较多', factor: { low: 1.35, high: 1.55 } },
  physical: { label: '体力活动较多', factor: { low: 1.55, high: 1.8 } },
};
// Product assumptions, not measured personal steps or a published PAL-to-step conversion.
// A range keeps missing personal reference data visible in the resulting estimate.
export const ASSUMED_REFERENCE_STEPS: Record<ActivityLevel, Range> = {
  seated: { low: 2000, high: 4000 },
  walking: { low: 5000, high: 8000 },
  physical: { low: 8000, high: 12000 },
};
type CompletedRun = {
  run: RunEntry;
  minutes: number;
  recordId: string;
  revision: number;
  validTiming: boolean;
};
export const ENERGY_GOALS: Record<EnergyGoal, string> = { maintain: '维持', lose: '减脂', gain: '增肌' };
export const mid = (r: Range) => (r.low + r.high) / 2;
export const round50 = (n: number) => Math.round(n / 50) * 50;
export function addDays(day: string, n: number) {
  return new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
export function dateDistance(a: string, b: string) {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
}
export function restingEnergy(weight: number, height: number, age: number, sex: EnergyProfile['sex']) {
  return 10 * weight + 6.25 * height - 5 * age + (sex === 'male' ? 5 : -161);
}
export function refs(records: HealthRecord[]) {
  return records.map((r) => ({ id: r.id, revision: r.revision })).sort((a, b) => a.id.localeCompare(b.id));
}
export function sameRefs(a: { id: string; revision: number }[], b: { id: string; revision: number }[]) {
  return (
    JSON.stringify([...a].sort((x, y) => x.id.localeCompare(y.id))) ===
    JSON.stringify([...b].sort((x, y) => x.id.localeCompare(y.id)))
  );
}

// Linear interpolation between level-ground speed rows from the 2024 Adult Compendium.
const RUN_ROWS = [
  [3.15, 3.3],
  [4.1, 6.5],
  [4.55, 7.8],
  [5.1, 8.5],
  [5.65, 9],
  [6.15, 9.3],
  [6.7, 10.5],
  [7, 11],
  [7.5, 11.8],
  [8, 12],
  [8.6, 12.5],
  [9, 13],
  [9.45, 14.8],
  [10, 14.8],
  [11, 16.8],
  [12, 18.5],
  [13, 19.8],
  [14, 23],
];
export function runningMET(paceSeconds: number): Range | null {
  const mph = 3600 / paceSeconds / 1.609344;
  if (!Number.isFinite(mph) || mph < 2.6 || mph > 14.5) return null;
  let value = RUN_ROWS[0][1];
  if (mph >= RUN_ROWS.at(-1)![0]) value = RUN_ROWS.at(-1)![1];
  else
    for (let i = 1; i < RUN_ROWS.length; i++)
      if (mph <= RUN_ROWS[i][0]) {
        const [x0, y0] = RUN_ROWS[i - 1],
          [x1, y1] = RUN_ROWS[i];
        value = mph <= x0 ? y0 : y0 + ((y1 - y0) * (mph - x0)) / (x1 - x0);
        break;
      }
  return { low: value, high: value };
}
export function workoutExtra(weight: number, minutes: Range, met: Range, baseline: Range): Range {
  // Replace the baseline during exercise, rather than adding gross exercise energy twice.
  return {
    low: Math.max(0, (met.low * 3.5 * weight) / 200 - baseline.high / 1440) * minutes.low,
    high: Math.max(0, (met.high * 3.5 * weight) / 200 - baseline.low / 1440) * minutes.high,
  };
}
export function initialEnergySuggestion(
  profile: EnergyProfile,
  weight: { id: string; kg: number },
  mode: EnergyGoal,
) {
  if (!profile.generalAdult) return null;
  const resting = restingEnergy(weight.kg, profile.heightCm, profile.age, profile.sex),
    factor = profile.baselineAnchor?.factors[profile.activity] ?? ACTIVITY_LEVELS[profile.activity].factor;
  const baseline = { low: resting * factor.low, high: resting * factor.high };
  const strength = workoutExtra(weight.kg, profile.strengthMinutes, { low: 3.5, high: 6 }, baseline);
  const runMet = runningMET(profile.runPace);
  if (profile.runPerWeek > 0 && !runMet) return null;
  const run = workoutExtra(
    weight.kg,
    { low: profile.runMinutes, high: profile.runMinutes },
    runMet ?? { low: 0, high: 0 },
    baseline,
  );
  const calOffset = profile.calibration?.offsetKcal ?? 0;
  const maintenance = {
    low: Math.max(
      800,
      baseline.low + calOffset + (strength.low * profile.strengthPerWeek + run.low * profile.runPerWeek) / 7,
    ),
    high: Math.max(
      800,
      baseline.high +
        calOffset +
        (strength.high * profile.strengthPerWeek + run.high * profile.runPerWeek) / 7,
    ),
  };
  const kcal = round50(mid(maintenance) * { maintain: 1, lose: 0.9, gain: 1.05 }[mode]);
  if (kcal < 1000 || kcal > 6000) return null;
  return {
    maintenance,
    kcal,
    protein: profile.strengthPerWeek + profile.runPerWeek > 0 ? Math.round(weight.kg * 1.6) : null,
    weightId: weight.id,
  };
}

const positive = (n: number | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const nonnegative = (n: number | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;
export const isJournalActivityRecord = (r: HealthRecord) =>
  r.kind === 'training' ||
  !!r.analysis?.run ||
  !!r.analysis?.sets?.length ||
  !!r.analysis?.training?.durationMinutes;
export const isEnergyActivityRecord = (r: HealthRecord) =>
  r.kind === 'training' ||
  !!r.analysis?.run ||
  !!r.analysis?.sets?.length ||
  !!r.analysis?.training?.durationMinutes ||
  !!r.analysis?.dailyActivity;
const energyRunCompletion = (r: HealthRecord) =>
  runCompletion(r.kind === 'note' ? { ...r, kind: 'training' } : r);
const reportedMinutes = (run: RunEntry) =>
  positive(run.minutes)
    ? run.minutes
    : positive(run.km) && positive(run.paceSecondsPerKm)
      ? (run.km * run.paceSecondsPerKm) / 60
      : positive(run.elapsedMinutes)
        ? run.elapsedMinutes
        : undefined;
function sameRun(a: RunEntry, b: RunEntry) {
  const am = reportedMinutes(a),
    bm = reportedMinutes(b);
  return (
    (a.activity ?? 'running') === (b.activity ?? 'running') &&
    a.inclinePercent === b.inclinePercent &&
    positive(a.km) &&
    positive(b.km) &&
    positive(am) &&
    positive(bm) &&
    Math.abs(a.km - b.km) <= 0.01 &&
    Math.abs(am - bm) <= 0.05
  );
}
function activityDuplicates(
  training: HealthRecord[],
  excluded: Set<string>,
  distinct: [string, string][] = [],
) {
  const duplicates: ActivityDuplicate[] = [],
    skip = new Set<string>(),
    previous: HealthRecord[] = [];
  const confirmedDifferent = (a: string, b: string) =>
    distinct.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  for (const r of training) {
    if (excluded.has(r.id)) continue;
    const run = r.analysis?.run;
    if (!run || energyRunCompletion(r) !== 'completed') continue;
    const match = previous.find((p) => {
      const other = p.analysis!.run!;
      const distinctIds =
        !!run.sourceId &&
        !!other.sourceId &&
        run.sourceApp === other.sourceApp &&
        run.sourceId !== other.sourceId;
      const sameSource =
        run.sourceId && run.sourceApp && run.sourceId === other.sourceId && run.sourceApp === other.sourceApp;
      const sameAttachment = r.attachments.some(
        (a) => a.sha256 && p.attachments.some((b) => a.sha256 === b.sha256),
      );
      return (
        sameSource ||
        (!distinctIds && sameRun(run, other) && (sameAttachment || !confirmedDifferent(r.id, p.id)))
      );
    });
    if (match) {
      const other = match.analysis!.run!;
      const sameSource =
        !!run.sourceId &&
        !!run.sourceApp &&
        run.sourceId === other.sourceId &&
        run.sourceApp === other.sourceApp;
      const sameAttachment = r.attachments.some(
        (a) => a.sha256 && match.attachments.some((b) => a.sha256 === b.sha256),
      );
      const exact = sameSource || (sameAttachment && sameRun(run, other));
      duplicates.push({ recordId: r.id, duplicateOf: match.id, exact });
      skip.add(r.id);
    } else previous.push(r);
  }
  const strengths: HealthRecord[] = [];
  for (const r of training) {
    if (
      excluded.has(r.id) ||
      r.analysis?.run ||
      (!r.analysis?.sets?.length && !positive(r.analysis?.training?.durationMinutes)) ||
      r.analysis?.training?.completion === 'planned'
    )
      continue;
    const signature = (record: HealthRecord) =>
      JSON.stringify({
        sets: record.analysis?.sets,
        minutes:
          record.analysis?.training?.durationMinutes ??
          inferSession(record.text, record.analysis?.sets).durationMinutes,
      });
    const match = strengths.find(
      (p) =>
        signature(r) === signature(p) &&
        (r.attachments.some((a) => a.sha256 && p.attachments.some((b) => a.sha256 === b.sha256)) ||
          (r.attachments.length > 0 &&
            p.attachments.length > 0 &&
            positive(r.analysis?.training?.durationMinutes) &&
            !confirmedDifferent(r.id, p.id))),
    );
    if (match) {
      const exact = r.attachments.some(
        (a) => a.sha256 && match.attachments.some((b) => a.sha256 === b.sha256),
      );
      duplicates.push({ recordId: r.id, duplicateOf: match.id, exact });
      skip.add(r.id);
    } else strengths.push(r);
  }
  return { duplicates, skip };
}
export function stepDay(record: HealthRecord, zone: string) {
  const report = record.analysis?.dailyActivity;
  if (report?.reportDate) return report.reportDate;
  if (report?.asOf && /^\d{4}-\d{2}-\d{2}T/.test(report.asOf) && Number.isFinite(Date.parse(report.asOf)))
    return calendarDay(report.asOf, zone);
  return calendarDay(record.occurredAt, zone);
}

function reportTimestamp(record: HealthRecord) {
  const asOf = record.analysis?.dailyActivity?.asOf;
  if (asOf) {
    const iso = Date.parse(asOf);
    if (Number.isFinite(iso)) return iso;
    const clock = asOf.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (clock)
      return Date.parse(
        atTime(stepDay(record, record.timezone), +clock[1], +clock[2], record.timezone) ?? record.occurredAt,
      );
  }
  return Date.parse(record.occurredAt);
}
function walkingEstimate(
  day: HealthRecord[],
  runs: CompletedRun[],
  input: DailyEnergyInput | undefined,
  profile: EnergyProfile | undefined,
  weight: number | undefined,
  missing: string[],
  assumptions: string[],
  unresolvedRun: boolean,
  historyReference?: StepReference,
): { walking: WalkingEstimate | null; unresolved: boolean } {
  let data: DailyActivity | undefined,
    source: HealthRecord | undefined,
    unresolved = false;
  const reports = day.filter((r) => r.analysis?.dailyActivity && !r.timeSource && r.status === 'ready');
  if (input?.steps !== undefined || input?.walkingKm !== undefined) {
    data = {
      steps: input.steps,
      walkingKm: input.walkingKm,
      scope: input.stepsScope ?? 'all',
      coverage: input.stepCoverage ?? 'full',
    };
  } else if (input?.stepSourceId) {
    source = reports.find((r) => r.id === input.stepSourceId);
    data = source?.analysis?.dailyActivity;
    if (!source) {
      missing.push('选用的步数来源已删除或不再有效，请重新选择');
      unresolved = true;
    }
  } else {
    const full = reports.filter((r) => r.analysis!.dailyActivity!.coverage === 'full');
    const candidates = full.length ? full : reports;
    const sources = new Map<string, HealthRecord>();
    for (const r of candidates.sort(
      (a, b) =>
        reportTimestamp(a) - reportTimestamp(b) ||
        Date.parse(a.capturedAt ?? a.createdAt) - Date.parse(b.capturedAt ?? b.createdAt),
    )) {
      const d = r.analysis!.dailyActivity!;
      sources.set(d.sourceApp?.trim().toLowerCase() || `未注明来源:${r.id}`, r);
    }
    const latest = [...sources.values()];
    if (
      latest.length > 1 &&
      latest.some((r) => {
        const a = r.analysis!.dailyActivity!,
          b = latest[0].analysis!.dailyActivity!;
        return a.steps !== b.steps || a.walkingKm !== b.walkingKm || a.scope !== b.scope;
      })
    ) {
      missing.push('活动汇总来源或数值有冲突，请选择步数来源或手动填写');
      unresolved = true;
    } else {
      source = latest.at(-1);
      data = source?.analysis?.dailyActivity;
    }
  }
  if (!data) return { walking: null, unresolved };
  const walking: WalkingEstimate = {
    steps: data.steps,
    referenceSteps: profile?.usualSteps,
    correction: null,
    source: source ? { id: source.id, revision: source.revision } : undefined,
    coverage: data.coverage,
    scope: data.scope,
    deductions: [],
    basis: '',
  };
  if (data.coverage !== 'full') {
    walking.pending = 'partial';
    walking.basis = `截至${data.asOf ?? '记录时'}的累计活动，未作为全天步数修正`;
    missing.push('活动截图仅覆盖部分日期，请补充全天数据');
    return { walking, unresolved: true };
  }
  const stride = profile
    ? profile.strideCm !== undefined
      ? { low: profile.strideCm / 100, high: profile.strideCm / 100 }
      : { low: (profile.heightCm * 0.35) / 100, high: (profile.heightCm * 0.45) / 100 }
    : undefined;
  let distanceDeductionKm = 0;
  let steps = data.steps,
    distance = data.scope === 'nonTraining' || input?.walkingKm !== undefined ? data.walkingKm : undefined;
  // The manual distance field explicitly means non-training walking, independently of total-step scope.
  if (data.scope === 'all' && distance !== undefined) steps = undefined;
  if (data.scope === 'all' && nonnegative(steps)) {
    let runSteps = 0,
      unknown = unresolvedRun;
    for (const entry of runs) {
      const source = { recordId: entry.recordId, revision: entry.revision };
      if (nonnegative(entry.run.steps)) {
        runSteps += entry.run.steps;
        walking.deductions!.push({ ...source, steps: entry.run.steps, method: 'reported' });
      } else if (
        entry.validTiming &&
        positive(entry.run.cadence) &&
        (positive(entry.run.minutes) || (positive(entry.run.km) && positive(entry.run.paceSecondsPerKm)))
      ) {
        const minutes = entry.run.minutes ?? (entry.run.km! * entry.run.paceSecondsPerKm!) / 60,
          steps = entry.run.cadence * minutes;
        runSteps += steps;
        walking.deductions!.push({
          ...source,
          steps,
          method: 'cadence',
          cadence: entry.run.cadence,
          minutes,
        });
        assumptions.push('有氧步数由明确报告的平均步频×运动时长推导，不使用含暂停的总时长。');
      } else if (
        entry.validTiming &&
        stride &&
        positive(entry.run.km) &&
        (entry.run.activity === 'incline' || entry.run.activity === 'walking')
      ) {
        const range = { low: (entry.run.km * 1000) / stride.high, high: (entry.run.km * 1000) / stride.low };
        distanceDeductionKm += entry.run.km;
        walking.deductions!.push({
          ...source,
          steps: mid(range),
          range,
          distanceKm: entry.run.km,
          strideCm: { low: stride.low * 100, high: stride.high * 100 },
          method: 'distance',
        });
        assumptions.push(
          '爬坡／步行有氧步数由距离和步长范围估算，区间参与非训练步数与步行消耗计算，可用实际运动步数或步频覆盖。',
        );
      } else unknown = true;
    }
    if (unknown) {
      walking.pending = 'overlap';
      walking.basis =
        '全天步数已保存；有氧重叠步数尚不明确，暂沿用日常基线。可补充有氧步数／步频，或直接填写非训练步数。';
      assumptions.push(walking.basis);
      return { walking, unresolved };
    }
    if (runSteps + (stride ? (distanceDeductionKm * 1000) / stride.high : 0) > steps) {
      walking.pending = 'data';
      walking.basis = '有氧步数大于当天累计步数，暂沿用日常基线';
      missing.push('有氧步数超过全天步数，请核对统计来源和覆盖范围');
      return { walking, unresolved: true };
    }
    steps -= runSteps;
  }
  if (distanceDeductionKm && stride && steps !== undefined) {
    walking.nonTrainingStepRange = {
      low: Math.max(0, steps - (distanceDeductionKm * 1000) / stride.low),
      high: Math.max(0, steps - (distanceDeductionKm * 1000) / stride.high),
    };
    walking.nonTrainingSteps = mid(walking.nonTrainingStepRange);
  } else walking.nonTrainingSteps = steps;
  if (!profile || !stride || !positive(weight)) return { walking, unresolved };
  if (distance === undefined && !nonnegative(steps)) {
    walking.pending = 'data';
    walking.basis = '尚缺可用的非训练步数或步行距离';
    missing.push(walking.basis);
    return { walking, unresolved: true };
  }
  const activity = input?.activity ?? profile.activity;
  const reference: StepReference =
    profile.baselineAnchor?.references[activity] ??
    (profile.usualSteps !== undefined
      ? {
          method: 'manual',
          steps: { low: profile.usualSteps, high: profile.usualSteps },
          dates: [],
          sources: [],
        }
      : (historyReference ?? {
          method: 'assumed',
          steps: ASSUMED_REFERENCE_STEPS[activity],
          dates: [],
          sources: [],
        }));
  if (profile.baselineAnchor) {
    assumptions.push(
      `步数参考与日常基线配对固定于 ${profile.effectiveDate} 生效的资料；滚动历史仅用于更新建议，不会自动移动计算基准。`,
    );
  }
  walking.reference = reference;
  walking.referenceSteps = mid(reference.steps);
  let delta: Range;
  if (distance !== undefined) {
    walking.distanceKm = { low: distance, high: distance };
    delta = {
      low: distance - (reference.steps.high * stride.high) / 1000,
      high: distance - (reference.steps.low * stride.low) / 1000,
    };
  } else {
    walking.distanceKm = {
      low: Math.max(0, (steps! * stride.low) / 1000 - distanceDeductionKm),
      high: Math.max(0, (steps! * stride.high) / 1000 - distanceDeductionKm),
    };
    const changes = [steps! - reference.steps.low, steps! - reference.steps.high];
    const distances = changes.flatMap((change) => [
      (change * stride.low) / 1000 - distanceDeductionKm,
      (change * stride.high) / 1000 - distanceDeductionKm,
    ]);
    delta = { low: Math.min(...distances), high: Math.max(...distances) };
  }
  walking.correction = { low: 0.5 * weight * delta.low, high: 0.5 * weight * delta.high };
  const referenceLabel =
    reference.method === 'manual'
      ? `已填写的平常非训练步数 ${walking.referenceSteps} 步`
      : reference.method === 'history'
        ? `此前28天中 ${reference.dates.length} 个完整记录日的非训练步数中位数 ${walking.referenceSteps} 步`
        : `活动档位暂定参考 ${reference.steps.low}–${reference.steps.high} 步（产品假设，尚非个人历史值）`;
  walking.basis = `${referenceLabel}；平地步行净消耗近似0.5×体重×相对参考的距离变化；${profile.strideCm !== undefined ? `已核对步长${profile.strideCm}厘米` : '默认步长为身高的0.40倍，范围0.35–0.45倍'}`;
  if (reference.method === 'assumed')
    assumptions.push(
      '历史完整记录不足7天，暂用活动档位对应的参考步数范围；它不是测量值或标准换算，可在计算资料中更正。',
    );
  assumptions.push(
    '步数修正只计入相对平常非训练步行的增减，不再叠加整段步行消耗；步长与平地公式属于估算假设。',
  );
  return { walking, unresolved };
}

function appendRecord(map: Map<string, HealthRecord[]>, date: string, record: HealthRecord) {
  const group = map.get(date);
  if (group) group.push(record);
  else map.set(date, [record]);
}

/** Prepared once per read. Keep original documents for receipts and dependency hashes. */
export function indexEnergyRecords(records: HealthRecord[], timezone: string) {
  const journal = new Map<string, HealthRecord[]>(),
    civil = new Map<string, HealthRecord[]>();
  const byId = new Map<string, HealthRecord>(),
    dates = new Map<string, string>();
  const weights: HealthRecord[] = [];
  const runIntervals: { record: HealthRecord; start: number; end: number }[] = [];
  for (const original of records) {
    if (original.deleted) continue;
    const r = original.analysis?.run
      ? { ...original, analysis: { ...original.analysis, run: recordCardio(original) } }
      : original;
    const date = localDay(r.occurredAt, timezone);
    byId.set(r.id, original);
    dates.set(r.id, date);
    appendRecord(journal, date, r);
    appendRecord(civil, stepDay(r, timezone), r);
    if (r.kind === 'body' && r.body?.weightKg && !r.timeSource) weights.push(r);
    const run = r.analysis?.run;
    if (run && cardioUsesSteps(run) && !r.timeSource && energyRunCompletion(r) === 'completed') {
      const start = Date.parse(run.startedAt ?? r.occurredAt);
      runIntervals.push({
        record: r,
        start,
        end: start + (run.elapsedMinutes ?? reportedMinutes(run) ?? 0) * 60000,
      });
    }
  }
  weights.sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  return { journal, civil, byId, dates, weights, runIntervals };
}
export type EnergyRecordIndex = ReturnType<typeof indexEnergyRecords>;

export function estimateDay(
  date: string,
  timezone: string,
  records: HealthRecord[] | EnergyRecordIndex,
  profile: EnergyProfile | undefined,
  input: DailyEnergyInput | undefined,
  target: EnergyTarget | null,
  historyReference?: StepReference,
): DailyEnergyEstimate {
  const index = Array.isArray(records) ? indexEnergyRecords(records, timezone) : records;
  const day = index.journal.get(date) ?? [];
  const meals = day.filter((r) => r.kind === 'meal'),
    training = day
      .filter(
        (r) =>
          r.kind === 'training' ||
          !!r.analysis?.run ||
          !!r.analysis?.sets?.length ||
          !!r.analysis?.training?.durationMinutes,
      )
      .sort(
        (a, b) =>
          Number(!!b.analysis?.activityOverrides) - Number(!!a.analysis?.activityOverrides) ||
          Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
          a.id.localeCompare(b.id),
      );
  const measured = index.weights.find((r) => index.dates.get(r.id)! <= date);
  const weight = measured
    ? {
        id: measured.id,
        revision: measured.revision,
        kg: measured.body!.weightKg!,
        date: index.dates.get(measured.id)!,
      }
    : undefined;
  const missing: string[] = [],
    assumptions = [
      '活动档位为经验参数，含日常活动与进食相关消耗。',
      '参考区间不是统计置信区间，也不是实测消耗。',
    ];
  if (!profile) missing.push('尚未配置本日期生效的计算资料');
  if (!weight) missing.push('缺少本日期或之前已确认日期的体重');
  if (weight && dateDistance(weight.date, date) > 30)
    assumptions.push(`体重取自 ${weight.date}，已超过30天，请更新测量。`);
  const age = profile
    ? profile.age + Math.floor(Math.max(0, dateDistance(profile.effectiveDate, date)) / 365.2425)
    : 0;
  const resting = profile && weight ? restingEnergy(weight.kg, profile.heightCm, age, profile.sex) : null;
  const activity = input?.activity ?? profile?.activity ?? 'seated';
  const factor = profile?.baselineAnchor?.factors[activity] ?? ACTIVITY_LEVELS[activity].factor;
  const baseline = resting === null ? null : { low: resting * factor.low, high: resting * factor.high };
  const workouts: EnergyWorkout[] = [],
    completedRuns: CompletedRun[] = [];
  const excluded = new Set(input?.excludedWorkoutIds ?? []),
    { duplicates, skip } = activityDuplicates(training, excluded, input?.distinctWorkoutPairs);
  let unsupported = duplicates.some((d) => !d.exact),
    unresolvedRun = duplicates.some((d) => !d.exact);
  for (const r of day.filter((r) => r.analysis?.dailyActivity && r.timeSource)) {
    missing.push(`活动汇总发生日期待确认：${r.id}`);
    unsupported = true;
  }
  for (const r of day.filter((r) => r.analysis?.dailyActivity && r.status !== 'ready')) {
    missing.push(`活动汇总尚待分析或核对：${r.id}`);
    unsupported = true;
  }
  if (duplicates.some((d) => !d.exact))
    missing.push('疑似重复的训练尚待核对，暂只计入第一份；请排除重复项，或确认是两次不同训练');
  for (const duplicate of duplicates.filter((d) => d.exact))
    assumptions.push(`重复训练仅计一次：${duplicate.recordId}，与${duplicate.duplicateOf}同源`);
  for (const r of training) {
    if (excluded.has(r.id)) {
      assumptions.push(`已排除当天训练记录：${r.id}`);
      continue;
    }
    if (r.analysisPending) {
      missing.push(`训练正在等待分析：${r.id}`);
      unsupported = true;
    }
    const a = r.analysis,
      session = a?.training ?? inferSession(r.text, a?.sets);
    if (skip.has(r.id) && !a?.run) continue;
    const rawSession = inferSession(r.text, a?.sets);
    if (r.timeSource) {
      missing.push(`训练发生日期待确认：${r.id}`);
      unsupported = true;
      unresolvedRun = !!a?.run || unresolvedRun;
      continue;
    }
    if (!a?.sets?.length && !a?.run && !positive(a?.training?.durationMinutes)) {
      if (a?.dailyActivity) continue;
      missing.push(`训练项目待分析：${r.id}`);
      unsupported = true;
      unresolvedRun = true;
      continue;
    }
    if (!baseline || !profile || !weight) continue;
    // Identical photo copies of a mixed workout must not add its strength component twice either.
    const duplicate = duplicates.find((d) => d.recordId === r.id);
    const sameMixed =
      duplicate?.exact &&
      JSON.stringify(a?.sets) ===
        JSON.stringify(training.find((t) => t.id === duplicate.duplicateOf)?.analysis?.sets);
    if ((a.sets?.length || positive(a.training?.durationMinutes)) && !sameMixed) {
      if (rawSession.completion === 'planned' || session.completion === 'planned')
        assumptions.push(`计划力量训练未计入：${r.id}`);
      else if (
        session.completion !== 'completed' ||
        (rawSession.completion !== 'completed' &&
          (/(?:未|没(?:有)?)(?:完成|练完)|取消.{0,8}(?:力量|训练)|未训练/.test(r.text) ||
            !positive(a.training?.durationMinutes)))
      ) {
        missing.push(`力量训练是否完成待确认：${r.id}`);
        unsupported = true;
      } else {
        const explicit = a.activityOverrides?.cleared?.includes('training.durationMinutes')
          ? undefined
          : (a.activityOverrides?.training?.durationMinutes ??
            rawSession.durationMinutes ??
            session.durationMinutes);
        const minutes = explicit ? { low: explicit, high: explicit } : profile.strengthMinutes;
        workouts.push({
          recordId: r.id,
          revision: r.revision,
          kind: 'strength',
          minutes,
          met: { low: 3.5, high: 6 },
          method: 'met',
          extra: workoutExtra(weight.kg, minutes, { low: 3.5, high: 6 }, baseline),
          assumed: !explicit,
          basis: explicit ? '已报告的力量时长；3.5–6.0 MET' : '按已确认的常规力量时长估算；3.5–6.0 MET',
        });
      }
    }
    if (a.run && !skip.has(r.id)) {
      const run = a.run,
        label = CARDIO_ACTIVITY_LABELS[run.activity ?? 'running'],
        completion = energyRunCompletion(r);
      if (completion === 'planned') {
        assumptions.push(`计划${label}未计入：${r.id}`);
        continue;
      }
      if (completion !== 'completed') {
        missing.push(`${label}是否完成待确认：${r.id}`);
        unsupported = true;
        unresolvedRun = true;
        continue;
      }
      const minutes = reportedMinutes(run);
      if (!positive(minutes) || minutes > 1440) {
        missing.push(`${label}时长不足或超过一天：${r.id}`);
        unsupported = true;
        unresolvedRun = true;
        continue;
      }
      const validTiming =
        !(positive(run.elapsedMinutes) && (run.elapsedMinutes < minutes || run.elapsedMinutes > 1440)) &&
        !(
          positive(run.km) &&
          positive(run.minutes) &&
          positive(run.paceSecondsPerKm) &&
          Math.abs((run.minutes * 60) / run.km - run.paceSecondsPerKm) / run.paceSecondsPerKm > 0.05
        );
      completedRuns.push({ run, minutes, recordId: r.id, revision: r.revision, validTiming });
      const pace = positive(run.km) ? (minutes * 60) / run.km : run.paceSecondsPerKm;
      if (positive(run.elapsedMinutes) && run.elapsedMinutes < minutes) {
        missing.push(`${label}总时长短于运动时长：${r.id}`);
        unsupported = true;
        continue;
      }
      if (
        positive(run.km) &&
        positive(run.minutes) &&
        positive(run.paceSecondsPerKm) &&
        Math.abs((run.minutes * 60) / run.km - run.paceSecondsPerKm) / run.paceSecondsPerKm > 0.05
      ) {
        missing.push(`跑步距离、时长与配速相差超过5%，请核对：${r.id}`);
        unsupported = true;
        continue;
      }
      if (nonnegative(run.activeKcal) && nonnegative(run.totalKcal) && run.activeKcal > run.totalKcal) {
        missing.push(`${label}活动热量超过总热量：${r.id}`);
        unsupported = true;
        continue;
      }
      const isSwimming = run.activity === 'swimming',
        isWalking = run.activity === 'incline' || run.activity === 'walking';
      const swim = isSwimming ? swimmingEstimate(run) : null;
      if (isSwimming && !swim) {
        missing.push(`请核对游动时长和总时长：${r.id}`);
        unsupported = true;
        continue;
      }
      const met = isSwimming
          ? swim!.met
          : isWalking
            ? walkingMET(run, minutes)
            : pace
              ? runningMET(pace)
              : null,
        appMinutes = { low: minutes, high: run.elapsedMinutes ?? minutes };
      if (appMinutes.high > 1440) {
        missing.push(`${label}总时长超过一天：${r.id}`);
        unsupported = true;
        continue;
      }
      const moving = swim?.minutes ?? { low: minutes, high: minutes };
      const formula =
        met && (isSwimming || isWalking || run.terrain !== 'hilly')
          ? workoutExtra(weight.kg, moving, met, baseline)
          : null;
      let extra: Range, method: EnergyWorkout['method'], basis: string;
      if (nonnegative(run.activeKcal)) {
        extra = {
          low: Math.max(0, run.activeKcal - ((baseline.high - resting!) * appMinutes.high) / 1440),
          high: Math.max(0, run.activeKcal - ((baseline.low - resting!) * appMinutes.low) / 1440),
        };
        method = 'app-active';
        basis = `${run.sourceApp ?? 'App'}报告活动热量${run.activeKcal} kcal；扣除同期已含的非静息日常基线`;
      } else if (nonnegative(run.totalKcal)) {
        extra = {
          low: Math.max(0, run.totalKcal - (baseline.high * appMinutes.high) / 1440),
          high: Math.max(0, run.totalKcal - (baseline.low * appMinutes.low) / 1440),
        };
        method = 'app-total';
        basis = `${run.sourceApp ?? 'App'}报告总热量${run.totalKcal} kcal；扣除同期日常基线`;
      } else {
        if (run.reportedKcal !== undefined)
          assumptions.push(
            `${label}保留原报告“${run.calorieLabel ?? '消耗'} ${run.reportedKcal} kcal”，口径待核对，暂用公式估算。`,
          );
        if (!met) {
          missing.push(
            isWalking
              ? `有氧距离、运动时长或坡度不足／超出步行公式范围：${r.id}`
              : `跑步配速不足／超出平地估算范围：${r.id}`,
          );
          unsupported = true;
          continue;
        }
        if (!swim && run.terrain === 'hilly' && !isWalking) {
          missing.push(`跑步为坡地，平地公式仅作参考，请补充口径明确的App热量：${r.id}`);
          unsupported = true;
        }
        extra = formula ?? workoutExtra(weight.kg, moving, met, baseline);
        method = isWalking ? 'acsm-walking' : 'met';
        basis =
          swim?.basis ??
          (isWalking
            ? `ACSM步行公式，速度${((run.km! * 60) / minutes).toFixed(2)} km/h，坡度${run.activity === 'incline' ? run.inclinePercent : 0}%；按距离和运动时长计算`
            : `按${Math.round(pace!)}秒/公里在2024平地跑步MET表插值；坡度与地形未单独建模`);
        if (swim?.assumed)
          assumptions.push('游动占比是估算假设，休息时间不额外计热量。填写实际游动时长后会重新计算。');
        if (run.inclineSource === 'assumed')
          assumptions.push(
            '跑步机未注明单位的坡度按百分比设置估算，可在活动核对中更正；步行公式假设持续行走、未额外扶持减重。',
          );
      }
      const formulaMethod = method === 'met' || method === 'acsm-walking';
      const energyMinutes = formulaMethod ? moving : appMinutes;
      if (!formulaMethod && appMinutes.high > appMinutes.low)
        basis += `；App热量覆盖时长未明，按运动至总时长${appMinutes.low}–${appMinutes.high}分钟范围扣重`;
      const elapsedOnly = !positive(run.minutes) && !(positive(run.km) && positive(run.paceSecondsPerKm));
      if (elapsedOnly && !swim) basis += '；仅报告总时长，暂作估算时长，运动时长待核对';
      const comparison: EnergyWorkout['comparison'] =
        method === 'app-active' || method === 'app-total'
          ? {
              app: {
                method,
                reportedKcal: method === 'app-active' ? run.activeKcal! : run.totalKcal!,
                extra,
              },
              formula: swim?.assumed ? null : formula,
              selected: 'app',
            }
          : nonnegative(run.reportedKcal)
            ? {
                app: { method: 'app-unknown', reportedKcal: run.reportedKcal, extra: null },
                formula,
                selected: 'formula',
              }
            : undefined;
      const gross =
        met && (!swim || formulaMethod)
          ? {
              low: ((met.low * 3.5 * weight.kg) / 200) * moving.low,
              high: ((met.high * 3.5 * weight.kg) / 200) * moving.high,
            }
          : undefined;
      const assumed = swim ? formulaMethod && swim.assumed : elapsedOnly || run.inclineSource === 'assumed';
      workouts.push({
        recordId: r.id,
        revision: r.revision,
        kind: 'run',
        activity: run.activity ?? 'running',
        gross,
        minutes: energyMinutes,
        met,
        method,
        extra,
        assumed,
        basis,
        comparison,
      });
    }
  }
  const civilBounds = dayBounds(date, date, timezone, 'calendar');
  const civilRecords = index.civil.get(date) ?? [];
  const runCandidates = index.runIntervals
    .filter((r) => r.start < civilBounds.until && r.end > civilBounds.from)
    .map((r) => r.record);
  const civilRuns: CompletedRun[] = [];
  const runSources: HealthRecord[] = [];
  let civilOverlap = false;
  const { skip: civilDuplicates, duplicates: civilDuplicateDetails } = activityDuplicates(
    runCandidates,
    new Set(input?.excludedWorkoutIds ?? []),
    input?.distinctWorkoutPairs,
  );
  for (const r of runCandidates) {
    if (civilDuplicates.has(r.id) || (input?.excludedWorkoutIds ?? []).includes(r.id)) continue;
    const run = r.analysis!.run!,
      minutes = reportedMinutes(run);
    const start = Date.parse(run.startedAt ?? r.occurredAt),
      end = start + (run.elapsedMinutes ?? minutes ?? 0) * 60000;
    if (start >= civilBounds.until || end < civilBounds.from) continue;
    runSources.push(r);
    if (!minutes || start < civilBounds.from || end > civilBounds.until) {
      civilOverlap = true;
      continue;
    }
    const validTiming =
      !(positive(run.elapsedMinutes) && (run.elapsedMinutes < minutes || run.elapsedMinutes > 1440)) &&
      !(
        positive(run.km) &&
        positive(run.minutes) &&
        positive(run.paceSecondsPerKm) &&
        Math.abs((run.minutes * 60) / run.km - run.paceSecondsPerKm) / run.paceSecondsPerKm > 0.05
      );
    civilRuns.push({ run, minutes, recordId: r.id, revision: r.revision, validTiming });
  }
  const unresolvedCivilRun =
    civilOverlap ||
    civilDuplicateDetails.some((d) => !d.exact) ||
    civilRecords.some(
      (r) =>
        (r.analysis?.run ? cardioUsesSteps(r.analysis.run) : !r.analysis && r.kind === 'training') &&
        (r.timeSource || r.status === 'pending' || r.status === 'needs_info'),
    );
  const { walking, unresolved } = walkingEstimate(
    civilRecords,
    civilRuns,
    input,
    profile,
    weight?.kg,
    missing,
    assumptions,
    unresolvedCivilRun,
    historyReference,
  );
  assumptions.push('饮食和训练按04:00换日，步数修正采用同日期00:00–24:00的自然日数据。');
  if (
    profile?.baselineAnchor &&
    walking?.reference?.sources.some((s) => index.byId.get(s.id)?.revision !== s.revision)
  )
    assumptions.push(
      '固定步数参考的来源已有修订或移除；当前保留已确认的参考快照，请核对后保存新版计算资料。',
    );
  unsupported = unsupported || (unresolved && walking?.pending !== 'partial');
  const tooLong = workouts.reduce((sum, w) => sum + w.minutes.high, 0) > 1440;
  if (tooLong) {
    missing.push('当天训练时长合计超过24小时，请核对重复记录或时长');
    unsupported = true;
  }
  const formulaDailyBaseline = baseline
    ? {
        low: Math.max(resting!, baseline.low + (walking?.correction?.low ?? 0)),
        high: Math.max(resting!, baseline.high + (walking?.correction?.high ?? 0)),
      }
    : null;
  const workoutLow = workouts.reduce((s, w) => s + w.extra.low, 0),
    workoutHigh = workouts.reduce((s, w) => s + w.extra.high, 0);
  const formulaExpenditure =
    formulaDailyBaseline && !tooLong
      ? { low: formulaDailyBaseline.low + workoutLow, high: formulaDailyBaseline.high + workoutHigh }
      : null;
  const calibrationOffset = profile?.calibration?.offsetKcal ?? 0;
  const safeFloor = resting !== null ? Math.max(800, Math.round(resting * 0.7)) : 800;
  const dailyBaseline = formulaDailyBaseline
    ? calibrationOffset !== 0
      ? {
          low: Math.max(safeFloor, formulaDailyBaseline.low + calibrationOffset),
          high: Math.max(safeFloor, formulaDailyBaseline.high + calibrationOffset),
        }
      : formulaDailyBaseline
    : null;
  const expenditure =
    dailyBaseline && !tooLong
      ? { low: dailyBaseline.low + workoutLow, high: dailyBaseline.high + workoutHigh }
      : null;
  if (baseline && resting !== null && baseline.low + (walking?.correction?.low ?? 0) < resting)
    assumptions.push(
      '步数调整后的日常消耗下限低于静息参考，已按静息参考截取；请核对平常步数与活动档位是否匹配。',
    );
  if (calibrationOffset !== 0 && profile)
    assumptions.push(
      `已应用 ${profile.effectiveDate} 采纳的个人消耗校准（较公式估算 ${calibrationOffset > 0 ? '+' : ''}${calibrationOffset} kcal/天）。`,
    );
  const estimated = meals.filter((r) => r.analysis?.macros);
  const sumMacro = (key: 'kcal' | 'protein'): Range | null =>
    estimated.length
      ? {
          low: estimated.reduce((s, r) => s + r.analysis!.macros![key].low, 0),
          high: estimated.reduce((s, r) => s + r.analysis!.macros![key].high, 0),
        }
      : null;
  const foodReady =
    meals.length > 0 &&
    estimated.length === meals.length &&
    meals.every(
      (r) => r.status === 'ready' && !r.analysisPending && !r.analysis?.unmatched?.length && !r.timeSource,
    );
  const coverage = coverageOf(input);
  const mealGap = coverage === 'meals' || coverage === 'both';
  const activityGap = coverage === 'activity' || coverage === 'both';
  const mealConfirmed = foodReady && !mealGap,
    activityConfirmed = !unsupported && !activityGap;
  const mealComplete = mealConfirmed,
    activityComplete = activityConfirmed;
  if (mealGap) missing.push('当天餐食已标为漏记，暂不计入完整日均值和校准');
  else if (!mealComplete) missing.push(meals.length ? '餐食存在待分析或待补充的记录' : '当天还没有餐食记录');
  if (activityGap) missing.push('当天活动已标为漏记，暂不计入校准');
  else if (!activityComplete) missing.push('活动记录存在待分析或待补充的信息');
  if (profile && !profile.generalAdult)
    assumptions.push('当前不属于一般成年健身场景，仅展示记录与估算，不自动提供饮食目标。');
  const protein = sumMacro('protein'),
    kcal = sumMacro('kcal'),
    balance =
      mealComplete && activityComplete && kcal && expenditure
        ? { low: kcal.low - expenditure.high, high: kcal.high - expenditure.low }
        : null;
  const coverageGap =
    mealGap && activityGap ? '餐食和活动漏记' : mealGap ? '餐食漏记' : activityGap ? '活动漏记' : undefined;
  return {
    date,
    timezone,
    coverageGap,
    modelVersion: profile?.baselineAnchor?.modelVersion ?? LEGACY_ENERGY_MODEL_VERSION,
    profileId: profile?.id,
    weight,
    resting,
    baseline,
    dailyBaseline,
    formulaExpenditure,
    calibrationOffset,
    expenditure,
    workouts,
    walking,
    duplicates,
    intake: { kcal, protein, meals: meals.length, estimated: estimated.length, complete: mealComplete },
    mealConfirmed,
    activityConfirmed,
    activityComplete,
    balance,
    balanceState: balance
      ? balance.high < 0
        ? 'deficit'
        : balance.low > 0
          ? 'surplus'
          : 'uncertain'
      : 'incomplete',
    target,
    targetDifference: target && kcal ? { low: target.kcal - kcal.high, high: target.kcal - kcal.low } : null,
    proteinDifference:
      target?.protein && protein
        ? { low: target.protein - protein.high, high: target.protein - protein.low }
        : null,
    sources: [
      ...new Map(
        [
          ...refs([
            ...day,
            ...civilRecords,
            ...runSources,
            ...(measured && !day.some((r) => r.id === measured.id) ? [measured] : []),
          ]),
          ...(walking?.reference?.sources ?? []),
        ].map((r) => [r.id, r]),
      ).values(),
    ],
    missing,
    assumptions,
  };
}

const numMedian = (vals: number[]): number | null => {
  const s = [...vals].sort((a, b) => a - b),
    n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null;
};

export function evaluateExpenditureCalibration(params: {
  today: string;
  activeProfile?: EnergyProfile;
  weights: Map<string, number[]>;
  getDay: (date: string) => DailyEnergyEstimate;
}): EnergyCalibrationCheck {
  const { today, activeProfile, weights, getDay } = params;
  const to = addDays(today, -1);
  const activeCalibration: EnergyCalibration | null = activeProfile?.calibration ?? null;

  const evalWindow = (windowDays: 28 | 21, requiredDays: number) => {
    const from = addDays(to, -(windowDays - 1));
    const weeks = windowDays / 7;
    const weeklyWeightDays = Array.from({ length: weeks }, (_, w) => {
      let cnt = 0;
      for (let i = 0; i < 7; i++) if ((weights.get(addDays(from, w * 7 + i))?.length ?? 0) > 0) cnt++;
      return cnt;
    });
    const days = Array.from({ length: windowDays }, (_, i) => getDay(addDays(from, i)));
    const sampleDays = days.map((d) => {
      let excluded: string | undefined;
      if (d.coverageGap) excluded = d.coverageGap;
      else if (!d.intake.complete || !d.intake.kcal) excluded = '餐食待补充';
      else if (!d.activityComplete) excluded = '活动待补充';
      else if (!(d.formulaExpenditure ?? d.expenditure)) excluded = '缺少消耗估算';
      else if (mid(d.intake.kcal) < Math.max(800, (d.resting ?? 1200) * 0.5))
        excluded = '已记摄入过低，请核对是否漏记';
      const estimatedSwim = !excluded && d.workouts?.some((w) => w.activity === 'swimming' && w.assumed);
      return { date: d.date, excluded, ...(estimatedSwim ? { note: '游泳按总时长暂估' } : {}) };
    });
    const validEstimates = days.filter((_, i) => !sampleDays[i].excluded);

    const reasons: string[] = [];
    if (!activeProfile) reasons.push('尚未填写身高、年龄等基础计算资料');
    else if (!activeProfile.generalAdult) reasons.push('当前非一般成年健身场景，暂不生成自动校准建议');
    if (validEstimates.length < requiredDays) {
      reasons.push(
        `近 ${windowDays} 天完整记录饮食与活动 ${validEstimates.length}/${requiredDays} 天，暂不生成校准建议`,
      );
    }
    if (weeklyWeightDays.some((c) => c < 3)) {
      reasons.push(`近 ${weeks} 周每周需至少记录 3 次体重（当前各周：${weeklyWeightDays.join(' / ')} 天）`);
    }

    // Build daily median weight points for robust Theil-Sen trend smoothing
    const weightPoints: { t: number; kg: number }[] = [];
    for (let i = 0; i < windowDays; i++) {
      const med = numMedian(weights.get(addDays(from, i)) ?? []);
      if (med !== null) weightPoints.push({ t: i, kg: med });
    }

    let weightStartKg: number | null = null,
      weightEndKg: number | null = null,
      weightDeltaKg: number | null = null;
    let slopeKgPerDay = 0;
    if (weightPoints.length >= 6) {
      const slopes: number[] = [];
      for (let i = 0; i < weightPoints.length; i++) {
        for (let j = i + 1; j < weightPoints.length; j++) {
          const dt = weightPoints[j].t - weightPoints[i].t;
          if (dt >= 5) slopes.push((weightPoints[j].kg - weightPoints[i].kg) / dt);
        }
      }
      if (slopes.length > 0) {
        slopeKgPerDay = numMedian(slopes)!;
        const intercepts = weightPoints.map((p) => p.kg - slopeKgPerDay * p.t);
        const intercept = numMedian(intercepts)!;
        const startSmooth = intercept;
        const endSmooth = intercept + slopeKgPerDay * (windowDays - 1);
        weightStartKg = Math.round(startSmooth * 100) / 100;
        weightEndKg = Math.round(endSmooth * 100) / 100;
        weightDeltaKg = Math.round((endSmooth - startSmooth) * 100) / 100;
      }
    }

    let avgIntakeKcal: number | null = null,
      avgFormulaKcal: number | null = null;
    let impliedMaintenanceKcal: number | null = null,
      suggestedOffsetKcal: number | null = null;

    if (validEstimates.length > 0 && weightDeltaKg !== null) {
      const intakeVals = validEstimates.map((d) => mid(d.intake.kcal!));
      const formVals = validEstimates.map((d) => mid((d.formulaExpenditure ?? d.expenditure)!));
      const meanIntake = intakeVals.reduce((s, v) => s + v, 0) / intakeVals.length;
      const meanForm = formVals.reduce((s, v) => s + v, 0) / formVals.length;
      // 1 kg tissue change ≈ 7700 kcal energy balance
      const dailyEnergyDelta = slopeKgPerDay * 7700;
      const rawOffset = meanIntake - meanForm - dailyEnergyDelta;
      avgIntakeKcal = Math.round(meanIntake);
      avgFormulaKcal = Math.round(meanForm);
      impliedMaintenanceKcal = Math.round(meanForm + rawOffset);
      if (Math.abs(rawOffset) > 650) {
        reasons.push('近期推算偏差超过 650 kcal/天，可能存在外食漏记或阶段性水分波动，暂不建议自动校准');
      } else {
        suggestedOffsetKcal = Math.max(-500, Math.min(500, Math.round(rawOffset / 10) * 10));
      }
    }

    const eligible = reasons.length === 0 && suggestedOffsetKcal !== null && impliedMaintenanceKcal !== null;
    let conclusion = '';
    if (eligible) {
      const diff = suggestedOffsetKcal!;
      const weekLabel = windowDays === 28 ? '4 周' : '3 周';
      if (Math.abs(diff) < 30) {
        conclusion = `过去 ${weekLabel} 根据体重趋势推算，日均消耗约为 ${impliedMaintenanceKcal} kcal/天，与当前公式估算（约 ${avgFormulaKcal} kcal/天）接近（差距不足 30 kcal/天）。`;
      } else {
        conclusion = `过去 ${weekLabel} 根据体重趋势推算，维持消耗约为 ${impliedMaintenanceKcal} kcal/天，比当前公式估算（约 ${avgFormulaKcal} kcal/天）${diff > 0 ? `高出约 ${diff}` : `偏低约 ${Math.abs(diff)}`} kcal/天。`;
      }
    } else {
      conclusion = reasons[0] ?? '近期完整记录天数不足，暂不生成校准建议。';
    }

    return {
      eligible,
      from,
      to,
      windowDays,
      validDays: validEstimates.length,
      sampleDays,
      requiredDays,
      weeklyWeightDays,
      reasons,
      weightStartKg,
      weightEndKg,
      weightDeltaKg,
      avgIntakeKcal,
      avgFormulaKcal,
      impliedMaintenanceKcal,
      formulaMaintenanceKcal: avgFormulaKcal,
      suggestedOffsetKcal,
      activeCalibration,
      conclusion,
    };
  };

  const w28 = evalWindow(28, 18);
  if (w28.eligible) return w28;
  const w21 = evalWindow(21, 15);
  if (w21.eligible) return w21;
  return w28;
}
