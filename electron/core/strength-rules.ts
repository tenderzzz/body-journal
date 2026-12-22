import type { ExerciseRules, HealthRecord, Memory, SetEntry } from '../../src/shared/types';
import {
  EMPTY_RULES,
  exerciseLoadOverride,
  normalizeExerciseName,
  normalizeSet,
  type ExerciseAlias,
} from '../../src/shared/exercises';
import { validMemory } from '../../src/shared/stats';
import { isPersonalEvidence } from './memory-evidence';
import { detectTrainingNotation, type TrainingNotation } from './training-notation';

export type StrengthRules = TrainingNotation & {
  dumbbell?: 'per_hand' | 'total';
  suggestedDumbbell?: 'per_hand' | 'total';
  dropRounds?: boolean;
  lateral?: boolean;
  press?: boolean;
  aliases?: ExerciseAlias[];
  loads?: ExerciseRules;
};
export const fields = {
  dumbbell: 'recording.dumbbell_load',
  dropRounds: 'recording.drop_rounds',
  lateral: 'recording.shoulder_fly',
  press: 'recording.shoulder_press',
} as const;
type Field = keyof typeof fields;
const names = Object.keys(fields) as Field[];
type Rule = { field: Field; text: string; quote: string };
export const personalRuleTopic = (topic?: string) => names.some((k) => fields[k] === topic);
const perHand = /单只|单手|每手|每只|一只哑铃/;
const total = /双手合计|两只(?:哑铃)?(?:合计|共|总重)|总重|总负重|合计重/;
const sameReps =
  /(?:各档|每档|各个?重量|每个?重量|三个重量|\d+个重量).{0,9}(?:相同|同样|一样|一致|相等)(?:的)?次数|(?:各档|每档|每个?重量)(?:的)?次数(?:都)?(?:相同|一样|一致)|每轮(?:各档)?同次数/;
const perStage = /按档(?:位)?(?:计|记|分)|次数按重量逐档|每档(?:的)?次数(?:不同|不一样)/;
export const shortTerm = /今天|这次|此次|本次|刚才|这组|仅限|这回|暂时|这一次|那次/;
const unsure =
  /[?？]|不确定|不清楚|忘了|可能|还是|是不是|是否|不要|不按|并非|不是|不代表|假如|假设|例如|比如|预定|打算|明天|计划|准备|吗(?:$|[，。])/;
const declaration = /默认|一直|以后|习惯|通常|一般|都是|均为|记录时|记法|按.+记录|都按/;

/** Only user-authored statements are evidence. Never learn a number or convention from a model response. */
export function statedRules(text: string, current = false): Rule[] {
  const found: Rule[] = [];
  for (const raw of text.split(/[\n。；;！!]/)) {
    const line = raw.trim().replace(/^(?:补充|更正|纠正)[：:]\s*/, '');
    if (!line || line.length > 600 || unsure.test(line) || !isPersonalEvidence(text, line)) continue;
    if (!current && shortTerm.test(line) && !/以后|默认/.test(line)) continue;
    for (const quote of line
      .split(/[，,]/)
      .map((x) => x.trim())
      .filter(Boolean)) {
      if (!current && shortTerm.test(quote)) continue;
      const push = (field: Field, rule: string) => found.push({ field, text: rule, quote });
      if (
        /哑铃/.test(quote) &&
        (current || declaration.test(quote)) &&
        !/卧推|深蹲|硬拉|弯举|飞鸟|划船|肩推|推肩|平举|分腿蹲/.test(quote) &&
        perHand.test(quote) !== total.test(quote) &&
        !/\d+\.?\d*\s*(?:kg|公斤)/i.test(quote)
      )
        push('dumbbell', perHand.test(quote) ? '哑铃默认按单只重量记录' : '哑铃默认按两只合计重量记录');
      if (
        /^(?:我的?|以后|默认|肩部|练肩时|肩部训练中|这里的|「|“)*飞鸟[」”]?(?:就是|是指|指的是|指|是|按|默认是|默认指)(?:哑铃)?侧平举/.test(
          quote,
        )
      )
        push('lateral', '肩部训练中飞鸟指哑铃侧平举');
      if (
        /^(?:我的?|以后|默认|肩部|练肩时|肩部训练中|「|“)*推肩[」”]?(?:就是|是指|指|是|默认是|默认指)(?:坐姿)?哑铃(?:肩推|推肩)/.test(
          quote,
        )
      )
        push('press', '肩部训练中推肩指哑铃肩推');
      if (/递减/.test(quote) || (/递减/.test(text) && /每[轮组]|大组/.test(quote))) {
        if (perStage.test(quote)) push('dropRounds', '递减组次数按重量逐档记录');
        else if (sameReps.test(quote) || /按轮(?:数)?(?:记|算)/.test(quote))
          push('dropRounds', '递减组按轮记录，每轮各档同次数');
      }
    }
  }
  return found;
}
export type RuleSource = { rule: Rule; record: HealthRecord };
/** One independent evidence chain per facet, rebuilt from synced records on either client. */
export function strengthSources(records: HealthRecord[], before = Infinity) {
  const sources = new Map<Field, RuleSource[]>();
  for (const r of records
    .filter((r) => !r.deleted && r.kind === 'training' && Date.parse(r.occurredAt) < before)
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.id.localeCompare(b.id))) {
    if (!/递减|哑铃|推肩|飞鸟/.test(r.text)) continue;
    for (const rule of statedRules(r.text)) {
      const past = sources.get(rule.field) ?? [];
      const latest = past.at(-1);
      if (latest && latest.rule.text !== rule.text) past.length = 0;
      if (past.at(-1)?.record.id !== r.id) past.push({ rule, record: r });
      sources.set(rule.field, past.slice(-8));
    }
  }
  return sources;
}

function apply(out: StrengthRules, field: Field, text: string) {
  switch (field) {
    case 'dumbbell':
      if (perHand.test(text) !== total.test(text)) out.dumbbell = perHand.test(text) ? 'per_hand' : 'total';
      break;
    case 'dropRounds':
      if (perStage.test(text)) out.dropRounds = false;
      else if (sameReps.test(text) || /按轮记录/.test(text)) out.dropRounds = true;
      break;
    case 'lateral':
      out.lateral = /侧平举|哑铃飞鸟/.test(text);
      break;
    case 'press':
      out.press = /哑铃(?:推肩|肩推)/.test(text);
      break;
  }
}
export function currentRules(text: string, prior: StrengthRules = {}): StrengthRules {
  const result = { ...prior, ...detectTrainingNotation(text) };
  for (const r of statedRules(text, true)) apply(result, r.field, r.text);
  if (/哑铃/.test(text)) {
    const once = text
      .split(/\n/)
      .map(
        (s) =>
          s
            .trim()
            .match(
              /^(?:补充[：:]\s*)?(?:这次|今天|本次)(?:哑铃)?(?:都)?按(单只|总重|两只合计)(?:记录)?[。！]?$/,
            )?.[1],
      )
      .filter(Boolean)
      .at(-1);
    if (once) result.dumbbell = shortBasis(once);
  }
  return result;
}
export function shortBasis(answer: string) {
  const reply = answer.trim().replace(/[。！]$/, '');
  if (/^(?:都是|按)?(?:单只|单手|每只)(?:重量)?$/.test(reply)) return 'per_hand';
  if (/^(?:都是|按)?(?:总重|两只合计|双手合计)$/.test(reply)) return 'total';
}
// Short replies are scoped to one workout. Offer a default only after two independent matches.
function candidate(records: HealthRecord[], before: number) {
  let latest: StrengthRules['dumbbell'];
  for (const r of records
    .filter(
      (r) => r.kind === 'training' && !r.deleted && r.followups?.length && Date.parse(r.occurredAt) < before,
    )
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))) {
    const answer = r.followups!.findLast(
      (f) =>
        f.questions.length === 1 &&
        /哑铃/.test(f.questions[0]) &&
        /单只|每只|单手|双手合计|两只合计/.test(f.questions[0]) &&
        r.text.includes(f.answer) &&
        !!shortBasis(f.answer),
    );
    if (!answer) continue;
    const value = shortBasis(answer.answer);
    if (latest) return latest === value ? latest : undefined;
    latest = value;
  }
}
export function strengthRules(
  records: HealthRecord[],
  memories: Memory[],
  at: Date,
  aliases: ExerciseAlias[] = [],
  loads: ExerciseRules = EMPTY_RULES,
) {
  const result: StrengthRules = { aliases, loads };
  const facts = memories
    .filter((m) => m.kind === 'fact' && m.confirmed && Date.parse(m.versionStartsAt ?? m.startsAt) <= +at)
    .sort((a, b) => Date.parse(a.versionStartsAt ?? a.startsAt) - Date.parse(b.versionStartsAt ?? b.startsAt));
  const history = strengthSources(records, +at);
  for (const m of facts.filter((m) => validMemory(m, at) && m.topicKey?.startsWith('recording.'))) {
    Object.assign(result, detectTrainingNotation(m.text));
    if (!personalRuleTopic(m.topicKey)) for (const r of statedRules(m.text)) apply(result, r.field, r.text);
  }
  for (const field of names) {
    const fact = facts.filter((m) => m.topicKey === fields[field]).at(-1);
    if (fact && !fact.autoManaged) {
      if (validMemory(fact, at)) apply(result, field, fact.text);
      else if (field === 'lateral' || field === 'press') result[field] = false;
      else delete result[field];
      continue;
    }
    const source = history.get(field)?.at(-1);
    if (source) apply(result, field, source.rule.text);
    else if (fact && validMemory(fact, at) && !fact.sourceIds.length) apply(result, field, fact.text);
  }
  if (!result.dumbbell && !facts.some((m) => m.topicKey === fields.dumbbell))
    result.suggestedDumbbell = candidate(records, +at);
  // A phone can receive the underlying records before a Mac publishes a new memory snapshot.
  if (!facts.some((m) => m.topicKey === 'recording.training_notation' && !m.autoManaged)) {
    const since = facts.filter((m) => m.topicKey === 'recording.training_notation').at(-1)?.startsAt;
    for (const r of records
      .filter(
        (r) =>
          r.kind === 'training' &&
          !r.deleted &&
          Date.parse(r.occurredAt) < +at &&
          (!since || Date.parse(r.occurredAt) > Date.parse(since)) &&
          /数字|组数|次数/.test(r.text),
      )
      .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))) {
      for (const line of r.text.split('\n'))
        if (!shortTerm.test(line) && isPersonalEvidence(r.text, line))
          Object.assign(result, detectTrainingNotation(line));
    }
  }
  return result;
}
export function canonical(raw: string, rules: StrengthRules, shoulder: boolean) {
  const alias = rules.aliases?.find((a) => a.raw === raw)?.name;
  if (raw === '飞鸟' || raw === '推肩') {
    const preference = raw === '飞鸟' ? rules.lateral : rules.press;
    if (!shoulder || preference === false) return raw;
    if (alias) return alias;
    if (preference) return raw === '飞鸟' ? '哑铃飞鸟' : '哑铃肩推';
  }
  return alias ?? normalizeExerciseName(raw);
}
export function scopedBasis(name: string, raw: string, line: string, rule: StrengthRules) {
  const override = exerciseLoadOverride(name, rule.loads ?? EMPTY_RULES, raw);
  if (!/哑铃/.test(name)) return override;
  if (total.test(line) !== perHand.test(line)) return total.test(line) ? 'total' : 'per_hand';
  return override ?? rule.dumbbell;
}
export const shoulderText = (s: string) =>
  !/(?:^|\n)\s*胸|练胸|夹胸|卧推/.test(s) &&
  (/(?:^|\n)\s*(?:背肩|肩(?:部|日|训练)?)\s*[:：]?\s*(?:\n|$)|哑铃推肩|哑铃肩推|肩部训练|练肩/.test(s) ||
    /^(?:飞鸟|推肩)\s/.test(s.trim()));
export function dropLine(
  raw: string,
  rule: StrengthRules,
  shoulder: boolean,
  index: number,
): { sets: SetEntry[]; question?: string } {
  const bad = (question: string) => ({ sets: [], question });
  const invalid = () => bad('请核对递减组的重量、单位和每轮次数。');
  if (raw.length > 600) return invalid();
  const line = raw.normalize('NFKC').replace(/[×*X]/g, 'x');
  const m = line.match(
    /^(.{1,80}?)\s*[(]?(\d+(?:\.\d+)?(?:\s*(?:\+|→)\s*\d+(?:\.\d+)?)+)\)?\s*(?:kg|公斤|千克)\s*(?:递减组?)?\s*((?:\d+\s*x\s*)?\d+(?:\s*\+\s*(?:\d+\s*x\s*)?\d+)*)\s*次?$/i,
  );
  if (!m) return invalid();
  const rawName = m[1].replace(/单手|每手|单只|双手合计|两只合计|总重/g, '').trim();
  const name = canonical(rawName, rule, shoulder);
  if (!name || /\d|[+→()]/.test(name)) return invalid();
  const kg = m[2].split(/[+→]/).map(Number);
  if (!kg.every((v, i) => v > 0 && v <= 1000 && (!i || v < kg[i - 1]))) return invalid();
  if (rule.dropRounds === undefined)
    return bad(rawName + '递减组的次数是按轮记录（每轮各档相同），还是按档记录？');
  if (name === '飞鸟' || name === '推肩') return bad('这里的' + name + '具体指哪种动作？');
  const counts: number[] = [];
  const stageSets: number[] = [];
  for (const term of m[3].split('+')) {
    const [a, b] = term.split('x').map(Number);
    const n = b === undefined ? 1 : rule.setsFirst === false ? b : a;
    const reps = b === undefined ? a : rule.setsFirst === false ? a : b;
    if (!n || n > 100 || !reps || reps > 200 || counts.length + n > 100) return invalid();
    if (rule.dropRounds) for (let i = 0; i < n; i++) counts.push(reps);
    else {
      stageSets.push(n);
      counts.push(reps);
    }
  }
  if (!rule.dropRounds && (counts.length !== kg.length || stageSets.some((n) => n !== stageSets[0])))
    return bad('请补充每档次数，或写明按轮记录。');
  const rounds = rule.dropRounds ? counts.length : stageSets[0];
  if (rounds * kg.length > 150 || kg.length > 100) return invalid();
  const load = scopedBasis(name, rawName, line, rule);
  const sets: SetEntry[] = [];
  for (let r = 0; r < rounds; r++)
    for (let j = 0; j < kg.length; j++) {
      const set = normalizeSet(
        {
          exercise: name,
          originalExercise: rawName,
          kg: kg[j],
          sets: 1,
          reps: counts[rule.dropRounds ? r : j],
          round: r + 1,
          dropStage: j + 1,
          groupId: 'drop:' + index,
          setType: 'drop',
          loadBasis: load ?? 'unknown',
          basisSource: load ? 'reported' : 'auto',
          confirmed: true,
        },
        [],
        { rules: rule.loads, rebase: true, text: line },
      );
      if (set.loadBasis === 'unknown' || set.classificationNeeded)
        return bad('请确认' + rawName + '的器械与计重方式。');
      sets.push(set);
    }
  return { sets };
}
