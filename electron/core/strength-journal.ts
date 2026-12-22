import {
  baselineKey,
  inferSession,
  normalizeExerciseName,
  normalizeSet,
  workSetCount,
} from '../../src/shared/exercises';
import type { HealthRecord, Memory, SetEntry, Analysis, ExerciseRules } from '../../src/shared/types';
import type { ExerciseAlias } from '../../src/shared/exercises';
import { journalDay } from '../../src/shared/dates';
import { parseTraining } from './parser';
import {
  canonical,
  currentRules,
  scopedBasis,
  shoulderText,
  shortBasis,
  statedRules,
  strengthRules,
  type StrengthRules,
} from './strength-rules';

type Input = Pick<HealthRecord, 'text' | 'occurredAt'> &
  Partial<Pick<HealthRecord, 'id' | 'timezone' | 'followups' | 'analysis'>>;
const comparable = (s: SetEntry) =>
  s.confirmed && !s.classificationNeeded && s.setType !== 'warmup' && s.loadBasis !== 'unknown';
const identity = (s: SetEntry) => [s.exerciseId ?? s.exercise, baselineKey(s), s.side ?? ''].join('|');
const row = (s: SetEntry) => ({
  exercise: s.exercise,
  kg: s.kg,
  sets: s.sets,
  reps: s.reps,
  loadBasis: s.loadBasis,
  equipment: s.equipment,
  equipmentId: s.equipmentId,
  position: s.position,
  side: s.side,
  round: s.round,
  dropStage: s.dropStage,
  setType: s.setType,
});
export function comparisonHistory(
  source: Input,
  records: HealthRecord[],
  sets: SetEntry[],
  rules: StrengthRules,
) {
  const part = inferSession(source.text, sets).part;
  const names = new Set(sets.map((s) => s.exercise));
  for (const line of source.text.split('\n'))
    names.add(canonical(line.split(/[\s\d]/)[0], rules, shoulderText(source.text)));
  const seen = new Set<string>();
  let partFound = false;
  const history = [];
  for (const r of records
    .filter(
      (r) =>
        r.kind === 'training' &&
        !r.deleted &&
        r.id !== source.id &&
        r.status === 'ready' &&
        !r.analysisPending &&
        !r.analysisError &&
        r.analysis?.sets?.length &&
        Date.parse(r.occurredAt) < Date.parse(source.occurredAt),
    )
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))) {
    const prior = r.analysis!;
    const session = prior.training ?? inferSession(r.text, prior.sets);
    if (session.completion !== 'completed') continue;
    const samePart = part !== 'unknown' && part === session.part && !partFound;
    const rows = prior
      .sets!.filter(comparable)
      .map((s) => normalizeSet(s))
      .filter((s) => !rules.loads?.archived.includes(s.exercise));
    const selected = rows.filter((s) => samePart || (names.has(s.exercise) && !seen.has(identity(s))));
    if (!selected.length) continue;
    if (samePart) partFound = true;
    selected.forEach((s) => seen.add(identity(s)));
    history.push({
      id: r.id,
      occurredAt: r.occurredAt,
      part: session.part,
      day: journalDay(r.occurredAt, r.timezone),
      sets: selected.slice(0, 24).map(row),
    });
    if (history.length === 5) break;
  }
  return history;
}

function answerRules(source: Input, rules: StrengthRules) {
  const next = currentRules(source.text, rules);
  for (const f of source.followups ?? []) {
    if (!source.text.includes(f.answer)) continue;
    if (f.questions.length !== 1) continue;
    const reply = f.answer.trim().replace(/[。！]$/, '');
    const basis = shortBasis(reply);
    if (
      basis &&
      /单只|每只|单手|两只合计/.test(f.questions[0]) &&
      (source.text.split('\n').filter((l) => /哑铃/.test(l) && /kg|公斤|千克/i.test(l)).length === 1 ||
        /都是|全部/.test(reply))
    )
      next.dumbbell = basis;
    if (/按轮.*按档/.test(f.questions[0])) {
      if (/^按轮(?:记录)?$/.test(reply)) next.dropRounds = true;
      if (/^按档(?:记录)?$/.test(reply)) next.dropRounds = false;
    }
  }
  return next;
}
export function strengthPlan(
  source: Input,
  records: HealthRecord[],
  memories: Memory[],
  aliases?: ExerciseAlias[],
  loads?: ExerciseRules,
) {
  const rules = answerRules(
    source,
    strengthRules(records, memories, new Date(source.occurredAt), aliases, loads),
  );
  const [body, ...notes] = source.text.split(/\n\s*补充[：:]/);
  let actions = body;
  const answers = notes.filter((n) => {
    const f = source.followups?.find((f) => f.answer === n.trim() && f.questions.length === 1);
    const weight = n.trim().match(/^(\d+(?:\.\d+)?)\s*(kg|千克|公斤|磅|lb)[。！]?$/i);
    if (weight && f && /实际重量|用了多少重量/.test(f.questions[0])) {
      const missing = parseTraining(actions, rules)?.sets?.filter(
        (s) => s.kg === null && s.loadBasis !== 'bodyweight' && f.questions[0].startsWith(s.exercise),
      );
      const names = [...new Set(missing?.map((s) => s.originalExercise ?? s.exercise))];
      const lines = actions.split('\n');
      const targets = lines.filter((l) => l.trim().startsWith(names[0] + ' '));
      if (names.length === 1 && targets.length === 1 && Number(weight[1]) > 0 && Number(weight[1]) <= 1000) {
        actions = lines
          .map((l) => (l === targets[0] ? l.replace(names[0], names[0] + ' ' + weight[1] + weight[2]) : l))
          .join('\n');
        return false;
      }
    }
    if (/^(?:这次|今天|本次)(?:哑铃)?(?:都)?按(单只|总重|两只合计)(?:记录)?[。！]?$/.test(n.trim()))
      return false;
    if (/更正|改为|改成|实际|少做|多做|\d\s*(?:kg|公斤|千克|lb|磅)|疼痛|不适/i.test(n)) return true;
    return (
      !statedRules(n, true).length &&
      !(/递减/.test(body) && /每[轮组].{0,16}(?:一样|同样|相同)/.test(n)) &&
      !/^(单只|单手|总重|按轮|按档)(重量|记录)?[。！]?$/.test(n.trim())
    );
  });
  const text = [actions, ...answers.map((n) => '补充：' + n)].join('\n');
  const local = parseTraining(text, rules);
  if (
    local?.sets?.length &&
    answers.some((n) => /改成|改为|少做|多做|没做|漏记|实际(?:只|做)|更正/.test(n)) &&
    !local.questions.length
  )
    local.questions.push('有组次更正待核对，请以本次实际完成的组数和次数为准。');
  const sets = local?.sets ?? [];
  const history = comparisonHistory(source, records, sets, rules);
  if (local && sets.length) {
    const comparisons: string[] = [];
    const seen = new Set<string>();
    for (const s of sets.filter(comparable)) {
      if (seen.has(identity(s))) continue;
      seen.add(identity(s));
      const match = history.find((h) =>
        h.sets.some((old) => identity(normalizeSet({ ...old, confirmed: true })) === identity(s)),
      );
      if (!match) continue;
      const rows = match.sets.filter(
        (old) => identity(normalizeSet({ ...old, confirmed: true })) === identity(s),
      );
      const sample = rows
        .slice(0, 4)
        .map((x) => (x.kg === null ? '自重' : x.kg + ' kg') + ' × ' + x.sets + '组 × ' + x.reps + '次')
        .join('、');
      comparisons.push(
        '上次' + s.exercise + '（' + match.day + '）' + sample + (rows.length > 4 ? ' 等' : '') + '。',
      );
    }
    const prior = history.find((h) => h.part === local.training?.part && h.part !== 'unknown');
    if (prior) comparisons.unshift('上次同部位训练在 ' + prior.day + '。');
    local.assumptions = [...new Set([...local.assumptions, ...comparisons])].slice(0, 20);
  }
  return { local, history, rules };
}
export type StrengthPlan = ReturnType<typeof strengthPlan>;

const optional =
  /余力|力竭|RIR|RPE|还能(?:再|规范)?做|同一台|同一款|同一部|休息多久|组间休息|休息时间|有什么感受|感觉如何/i;
const facet = (q: string) =>
  /单只|单手|每手|每只|合计|总重|计重|双手/.test(q)
    ? 'basis'
    : /几轮|轮数|多少轮|大组|各档|按轮|几大组/.test(q)
      ? 'rounds'
      : /几组|组数|次数|多少次|几次/.test(q)
        ? 'sets'
        : '';
function userQuestions(source: Input, questions: string[], sets: SetEntry[], plan: StrengthPlan) {
  const answered = (source.followups ?? [])
    .filter((f) => f.answer.trim() && source.text.includes(f.answer))
    .flatMap((f) => f.questions);
  const complete = !!plan.local?.sets?.length && !plan.local.questions.length;
  const pending = questions.filter((q) => {
    const type = facet(q);
    if (optional.test(q) && (!type || !/组数|几组|几轮|按档|单只|合计/.test(q))) return false;
    if (complete && type === 'sets') return false;
    if (
      type === 'basis' &&
      sets.length &&
      sets.every(
        (s) =>
          s.loadBasis !== 'unknown' &&
          !s.classificationNeeded &&
          (!/哑铃/.test(s.exercise) ||
            s.basisSource === 'reported' ||
            s.basisSource === 'manual' ||
            plan.rules.dumbbell),
      )
    )
      return false;
    if (type === 'rounds' && sets.some((s) => s.round && s.dropStage) && !plan.local?.questions.length)
      return false;
    if (
      answered.some(
        (prev) =>
          prev === q ||
          (type &&
            type === facet(prev) &&
            ((type === 'basis' && !!plan.rules.dumbbell) ||
              (type === 'rounds' && plan.rules.dropRounds !== undefined))),
      )
    )
      return false;
    return true;
  });
  return [...new Set(pending)].slice(0, 1);
}

/** Only claim the whole strength block when every line was consumed and every dumbbell has evidence. */
export function authoritative(plan: StrengthPlan, source: Input) {
  const { local, rules } = plan;
  if (!local?.sets?.length || local.questions.length || local.training?.completion !== 'completed')
    return false;
  if (source.text.includes('超级组') || /未完成|没练|取消|计划|预计|下次|明天|准备|组间递减/.test(source.text))
    return false;
  return local.sets.every(
    (s) =>
      s.confirmed &&
      !s.classificationNeeded &&
      s.loadBasis !== 'unknown' &&
      (!/哑铃/.test(s.exercise) || !!rules.dumbbell || s.basisSource === 'reported'),
  );
}

export function reconcileStrength(source: HealthRecord, analysis: Analysis, plan: StrengthPlan): Analysis {
  const { local, rules } = plan;
  const manual = source.analysis?.sets?.some((s) => s.basisSource === 'manual');
  const locked = !source.attachments.length && authoritative(plan, source);
  const trusted = manual ? source.analysis!.sets : locked ? local!.sets : undefined;
  let sets =
    trusted ??
    analysis.sets?.map((s) => {
      const name = canonical(s.originalExercise ?? s.exercise, rules, shoulderText(source.text));
      const resolved =
        /^(飞鸟|推肩)$/.test(s.originalExercise ?? s.exercise) && /哑铃/.test(name)
          ? name
          : normalizeExerciseName(s.exercise);
      const matching = local?.sets?.filter((x) => x.exercise === resolved);
      const explicit = matching?.find((x) => x.basisSource === 'reported')?.loadBasis;
      const basis = explicit ?? scopedBasis(resolved, s.originalExercise ?? s.exercise, '', rules);
      const missing =
        !source.attachments.length &&
        matching?.length &&
        matching.every((x) => x.kg === null && x.loadBasis !== 'bodyweight');
      return {
        ...s,
        exercise: resolved,
        ...(basis ? { loadBasis: basis, basisSource: 'reported' as const } : {}),
        ...(missing ? { kg: null, confirmed: false } : {}),
      };
    });
  const required: string[] = [];
  if (!trusted && !source.attachments.length && local) {
    const drops = local.sets?.filter((s) => s.setType === 'drop') ?? [];
    if (drops.length && !/改成|改为|少做|多做|没做|漏记|实际(?:只|做)|更正/.test(source.text)) {
      const names = new Set(drops.map((x) => x.exercise));
      const rest = sets?.filter((s) => !names.has(s.exercise)) ?? [];
      if (rest.length + drops.length <= 150) sets = [...rest, ...drops];
    }
    for (const s of local.sets ?? []) {
      if (s.kg !== null || s.loadBasis === 'bodyweight') continue;
      if (!sets?.some((x) => x.exercise === s.exercise)) sets = [...(sets ?? []), s];
      required.push(s.exercise + '这次用了多少重量？');
    }
    const ambiguous = local.questions.find((q) => /按轮记录|请补充每档次数|核对递减组/.test(q));
    if (ambiguous) {
      required.push(ambiguous);
      sets = sets?.filter(
        (s) => s.setType !== 'drop' && !(s.originalExercise && ambiguous.startsWith(s.originalExercise)),
      );
    }
  }
  const questions =
    trusted && !source.attachments.length
      ? []
      : userQuestions(source, [...required, ...analysis.questions], sets ?? [], plan);
  const changed =
    !!trusted ||
    !!required.length ||
    !!local?.sets?.some((s) => s.setType === 'drop') ||
    questions.length !== analysis.questions.length;
  const summary =
    locked && !manual
      ? local!.summary
      : changed && sets?.length
        ? (manual ? '保留已手动修正的训练。' : workSetCount(sets) + ' 个非热身组。') +
          (questions.length ? '还有信息待补充。' : '')
        : analysis.summary;
  return {
    ...analysis,
    sets,
    questions,
    summary,
    ...(trusted
      ? {
          training: manual
            ? source.analysis?.training
            : {
                ...analysis.training,
                ...local!.training!,
                ...(local!.training?.part === 'unknown' && analysis.training
                  ? { part: analysis.training.part }
                  : {}),
              },
        }
      : {}),
    ...(locked && local?.run ? { run: { ...analysis.run, ...local.run } } : {}),
    assumptions: [
      ...new Set([
        ...((manual ? source.analysis?.assumptions : local?.assumptions) ?? []),
        ...analysis.assumptions.filter((a) => !changed || !facet(a)),
      ]),
    ].slice(0, 20),
  };
}
