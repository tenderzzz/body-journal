import type { Analysis, HealthRecord, SetEntry } from '../../src/shared/types';
import { workSetCount } from '../../src/shared/exercises';
import { journalDay } from '../../src/shared/dates';
import type { StrengthPlan } from './strength-journal';

/** Preserve round and stage, even when legacy analyses stored all rounds on a single row. */
function breakdown(group: SetEntry[]) {
  const weights = new Map<number, number[]>();
  for (const s of group) {
    if (s.kg === null) continue;
    const counts = weights.get(s.kg) ?? [];
    for (let n = 0; n < s.sets; n++) counts.push(s.reps);
    weights.set(s.kg, counts);
  }
  return [...weights].map(([kg, reps]) => ({ kg, reps }));
}
export function groupDescription(group: SetEntry[]) {
  const detail = breakdown(group);
  const equal = detail.length > 1 && detail.every((s) => s.reps.join() === detail[0].reps.join());
  const volume = Math.round(group.reduce((n, s) => n + (s.kg ?? 0) * s.reps * s.sets, 0) * 100) / 100;
  const count = workSetCount(group);
  return (
    (equal
      ? detail.map((s) => s.kg).join(' → ') + ' kg，各档均为 ' + detail[0].reps.join(' / ') + ' 次'
      : detail.map((s) => s.kg + ' kg × ' + s.reps.join('/')).join('，')) +
    ' · ' +
    count +
    ' 组 · ' +
    volume +
    ' kg'
  );
}
export type ReviewItem = {
  id: string;
  revision: number;
  day: string;
  line: string;
  before: string;
  after: string;
  exercise: string;
};
export function strengthCorrection(
  record: HealthRecord,
  plan: StrengthPlan,
): { item: ReviewItem; analysis: Analysis } | undefined {
  const source = record.analysis;
  if (
    !source?.sets?.length ||
    record.kind !== 'training' ||
    record.deleted ||
    record.analysisPending ||
    record.analysisError ||
    record.status !== 'ready' ||
    source.training?.completion !== 'completed' ||
    record.attachments.length ||
    source.questions.length ||
    source.sets.some((s) => s.basisSource === 'manual')
  )
    return;
  const lines = record.text
    .split(/\n\s*补充[：:]/)[0]
    .split(/\n|[;；]/)
    .filter((l) => /递减/.test(l));
  if (!lines.length) return straightCorrection(record, source, plan);
  if (
    lines.length !== 1 ||
    !plan.rules.dropRounds ||
    /每档不同|各档不同|重量分别|每档分别|按档记录|取消|没做|没练|少做|改为|改成|实际只/.test(record.text)
  )
    return;
  const rows = plan.local?.sets?.filter((s) => s.setType === 'drop') ?? [];
  const name = rows[0]?.exercise;
  if (!rows.length || rows.some((s) => s.exercise !== name || s.kg === null || s.loadBasis === 'unknown'))
    return;
  const prior = source.sets.filter((s) => s.exercise === name);
  if (
    !prior.length ||
    prior.some(
      (s) =>
        s.loadBasis !== rows[0].loadBasis ||
        s.kg === null ||
        !s.confirmed ||
        s.classificationNeeded ||
        s.rir !== undefined ||
        s.side ||
        s.pain ||
        s.notes ||
        (s.effort && !/^(前|第)\d+个递减组的第\d+档$/.test(s.effort)) ||
        s.setType === 'warmup' ||
        s.setType === 'superset' ||
        s.equipmentId,
    )
  )
    return;
  const names = source.sets.map((s) => s.exercise);
  const at = names.indexOf(name);
  if (names.lastIndexOf(name) - at + 1 !== prior.length) return;
  const before = breakdown(prior),
    after = breakdown(rows);
  // Correct only proven layout errors. Never add a missing weight, delete an extra set or guess from a previous workout.
  if (
    before.length !== after.length ||
    before.some((w, i) => w.kg !== after[i].kg || w.reps.length !== after[i].reps.length)
  )
    return;
  const sorted = (xs: typeof before) =>
    xs
      .flatMap((w) => w.reps)
      .sort((a, b) => a - b)
      .join(',');
  if (sorted(before) !== sorted(after)) return;
  const item = {
    id: record.id,
    revision: record.revision,
    day: journalDay(record.occurredAt, record.timezone),
    line: lines[0].trim(),
    exercise: name,
    before: groupDescription(prior),
    after: groupDescription(rows),
  };
  if (item.before === item.after) return;
  const sets = [...source.sets.slice(0, at), ...rows, ...source.sets.slice(at + prior.length)];
  if (sets.length > 150) return;
  const { modelRun, ...rest } = source;
  const analysis: Analysis = {
    ...rest,
    sets,
    engine: 'local',
    at: new Date().toISOString(),
    summary: '已核对' + name + '递减组。' + workSetCount(sets) + ' 个非热身组，其他动作与有氧记录保留。',
    assumptions: [
      '按本人确认的递减记法，每轮各档次数相同。',
      ...rest.assumptions.filter((s) => !/递减|飞鸟|各档/.test(s)),
    ].slice(0, 20),
  };
  return { item, analysis };
}

// A straight set such as "3x8+7" sometimes lost the trailing single set. Only offer
// a repair when the old analysis is a strict, ordered subset of the literal kg × reps.
function straightCorrection(record: HealthRecord, source: Analysis, plan: StrengthPlan) {
  if (
    !source.sets ||
    !plan.local?.sets?.length ||
    plan.local.questions.length ||
    record.followups?.length ||
    /补充|纠正|实际|热身|计划|没做|超级组|递减|每侧|单侧|左右/.test(record.text)
  )
    return;
  const lines = record.text
    .split('\n')
    .filter((l) => /^\s*[\u4e00-\u9fa5]+\s+\d+(?:\.\d+)?\s*kg\s*\d+\s*[×x*]\s*\d+.*\+/i.test(l));
  if (lines.length !== 1) return;
  const raw = lines[0].trim().split(/\s/)[0];
  const rows = plan.local.sets.filter((s) => s.originalExercise === raw);
  const name = rows[0]?.exercise;
  if (
    !rows.length ||
    !name ||
    rows.length > 30 ||
    record.text.split('\n').filter((l) => l.trim().startsWith(raw)).length !== 1
  )
    return;
  const old = source.sets.filter((s) => s.exercise === name);
  if (
    !old.length ||
    old.length > 30 ||
    [...old, ...rows].some(
      (s) =>
        s.loadBasis !== rows[0].loadBasis ||
        s.kg === null ||
        !s.confirmed ||
        s.classificationNeeded ||
        s.effort ||
        s.rir !== undefined ||
        s.notes ||
        s.pain ||
        s.side ||
        s.equipmentId ||
        s.groupId ||
        s.setType !== 'work',
    )
  )
    return;
  const expanded = (xs: SetEntry[]) => xs.flatMap((s) => Array(s.sets).fill(s.kg + 'x' + s.reps) as string[]);
  const before = expanded(old),
    after = expanded(rows);
  if (after.length <= before.length || after.length - before.length > 5 || after.length > 40) return;
  let i = 0;
  for (const b of after) if (b === before[i]) i++;
  if (i !== before.length || !rows.every((s) => old.some((x) => s.kg === x.kg))) return;
  const at = source.sets.indexOf(old[0]);
  if (source.sets.indexOf(old.at(-1)!) - at + 1 !== old.length) return;
  const sets = [...source.sets.slice(0, at), ...rows, ...source.sets.slice(at + old.length)];
  if (sets.length > 150) return;
  const describe = (xs: SetEntry[]) =>
    xs.map((s) => s.kg + ' kg × ' + s.sets + '组 × ' + s.reps + '次').join('，');
  const item = {
    id: record.id,
    revision: record.revision,
    day: journalDay(record.occurredAt, record.timezone),
    line: lines[0].trim(),
    exercise: name,
    before: describe(old),
    after: describe(rows),
  };
  const { modelRun, ...rest } = source;
  const analysis: Analysis = {
    ...rest,
    sets,
    engine: 'local',
    at: new Date().toISOString(),
    summary: '已按原文补回' + name + '漏记的组次。共 ' + workSetCount(sets) + ' 个非热身组。',
    assumptions: ['只补回原文明确列出的组次。', ...rest.assumptions.filter((s) => !s.includes(raw))].slice(
      0,
      20,
    ),
  };
  return { item, analysis };
}
