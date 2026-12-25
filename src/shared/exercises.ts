import {
  CARDIO_PLAN_HEADING,
  CARDIO_TEXT,
  SWIMMING_TEXT,
  cardioComponent,
  normalizeCardio,
  swimmingCompletion,
} from './cardio';
import type { Analysis, ExerciseRules, SetEntry, TrainingPart, TrainingSession, HealthRecord } from './types';
import { commonExerciseName, exerciseNameKey, exerciseRuleName } from './exercise-names';
export const PART_NAMES: Record<TrainingPart, string> = {
  chest: '胸',
  back: '背',
  shoulders: '肩',
  legs: '腿',
  mixed: '混合',
  unknown: '待确认',
};
export const DEFAULT_SPLIT: TrainingPart[] = ['chest', 'back', 'shoulders', 'legs'];
export type ExerciseAlias = { raw: string; name: string };
export const EMPTY_RULES: ExerciseRules = { archived: [], overrides: {} };
const aliases: Record<string, string> = {
  卧推: '杠铃平板卧推',
  杠铃卧推: '杠铃平板卧推',
  平板卧推: '杠铃平板卧推',
  上斜哑铃: '上斜哑铃卧推',
  哑铃上斜: '上斜哑铃卧推',
  绳索下压: '绳索三头下压',
  哑铃推肩: '哑铃肩推',
  坐姿哑铃推肩: '哑铃肩推',
  哑铃肩推: '哑铃肩推',
  器械推肩: '器械肩推',
  哑铃俯身反向飞鸟: '俯身哑铃反向飞鸟',
  哑铃反向飞鸟: '俯身哑铃反向飞鸟',
  绳索Y举: '绳索Y平举',
  锤式弯举: '哑铃锤式弯举',
  附身划船: '俯身划船',
  俯卧屈腿: '俯卧腿弯举',
  大腿伸展: '腿屈伸',
  气泵下斜夹胸: '气泵夹胸',
  哑铃侧平举: '哑铃飞鸟',
  窄距推: '窄距卧推',
  保加利亚: '保加利亚分腿蹲',
  分腿蹲: '保加利亚分腿蹲',
};

// 单只哑铃重量：名字里没有“哑铃”但实际是单手哑铃的动作。
const PER_HAND_ACTIONS = new Set(['交替前平举', '臂屈伸']);
// 报告总重：含杠铃/史密斯或按两只合计记录的动作。分腿蹲的两只哑铃按总重记录。
const TOTAL_ACTIONS = new Set(['保加利亚分腿蹲', '分腿蹲', '碎颅者', '窄距卧推', '深蹲']);
const EQUIPMENT_HINTS: Record<string, string> = {
  交替前平举: '哑铃',
  臂屈伸: '哑铃',
  保加利亚分腿蹲: '哑铃',
  碎颅者: '杠铃',
  窄距卧推: '杠铃',
  深蹲: '杠铃',
};
// 名字里没有“器械/绳索”但按器械标重统计的动作。
const MACHINE_ACTIONS = new Set([
  '高位下拉',
  '坐姿划船',
  '俯卧腿弯举',
  '直臂下压',
  '器械卷腹',
  '器械肩推',
  '器械推胸',
  '蝴蝶机夹胸',
  '气泵夹胸',
  '绳索三头下压',
  '绳索Y平举',
  '绳索面拉',
]);
const TOTAL_MARK = /总重|双手合计|两只合计|总负重|合计重量|合计重/;

export type ExercisePart = 'chest' | 'back' | 'shoulders' | 'legs' | 'core' | 'other';
export const EXERCISE_PART_ORDER: ExercisePart[] = ['chest', 'back', 'shoulders', 'legs', 'core', 'other'];
export const EXERCISE_PART_NAMES: Record<ExercisePart, string> = {
  chest: '胸',
  back: '背',
  shoulders: '肩',
  legs: '腿',
  core: '核心',
  other: '其他',
};
// 动作所属部位用于趋势和整理页分组显示，不改变训练记录本身的部位判断。
const EXERCISE_PART_TABLE: Record<string, ExercisePart> = {
  杠铃平板卧推: 'chest',
  上斜哑铃卧推: 'chest',
  哑铃卧推: 'chest',
  下斜哑铃卧推: 'chest',
  器械推胸: 'chest',
  窄距卧推: 'chest',
  碎颅者: 'chest',
  碎颅者接窄距卧推: 'chest',
  气泵夹胸: 'chest',
  蝴蝶机夹胸: 'chest',
  绳索三头下压: 'chest',
  臂屈伸: 'chest',
  高位下拉: 'back',
  坐姿划船: 'back',
  俯身哑铃划船: 'back',
  直臂下压: 'back',
  杠铃弯举: 'back',
  哑铃弯举: 'back',
  哑铃锤式弯举: 'back',
  哑铃肩推: 'shoulders',
  器械肩推: 'shoulders',
  哑铃飞鸟: 'shoulders',
  器械反向飞鸟: 'shoulders',
  俯身哑铃反向飞鸟: 'shoulders',
  杠铃反向飞鸟: 'shoulders',
  绳索Y平举: 'shoulders',
  绳索面拉: 'shoulders',
  交替前平举: 'shoulders',
  深蹲: 'legs',
  史密斯深蹲: 'legs',
  保加利亚分腿蹲: 'legs',
  俯卧腿弯举: 'legs',
  腿屈伸: 'legs',
  内收: 'legs',
  外展: 'legs',
  器械卷腹: 'core',
  下斜卷腹: 'core',
  悬垂举腿: 'core',
};
export function exercisePart(name: string): ExercisePart {
  const known = EXERCISE_PART_TABLE[name];
  if (known) return known;
  if (/卷腹|举腿|平板支撑|核心|腹肌/.test(name)) return 'core';
  if (/深蹲|分腿蹲|腿弯举|屈腿|腿屈伸|内收|外展|硬拉|提踵|倒蹬|哈克蹲/.test(name)) return 'legs';
  if (/反向飞鸟|后束飞鸟/.test(name)) return 'shoulders';
  if (/(?:平板|上斜|下斜|蝴蝶机|龙门架?|绳索|器械|胸).*飞鸟|卧推|推胸|夹胸|臂屈伸|碎颅|三头/.test(name))
    return 'chest';
  if (/划船|下拉|引体|直臂|弯举/.test(name)) return 'back';
  if (/下压/.test(name)) return 'chest';
  if (/飞鸟|平举|面拉|肩推|推肩|侧平举|耸肩/.test(name)) return 'shoulders';
  return 'other';
}

export function exerciseIdentity(name: string) {
  return `ex_${[...name].map((c) => c.codePointAt(0)!.toString(16)).join('_')}`;
}
const equipmentNames = new Map<string, string>([
  ['barbell', '杠铃'],
  ['free barbell', '杠铃'],
  ['自由杠铃', '杠铃'],
  ['dumbbell', '哑铃'],
  ['dumbbells', '哑铃'],
  ['cable', '绳索'],
  ['cable machine', '绳索'],
  ['bench', '训练凳'],
  ['weight bench', '训练凳'],
  ['smith machine', '史密斯机'],
  ['machine', '器械'],
  ['kettlebell', '壶铃'],
]);
export function normalizeEquipment(value?: string) {
  if (!value) return value;
  const key = value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[_\s-]+/g, ' ');
  return equipmentNames.get(key) ?? value;
}
export function normalizeStoredEquipment(analysis: Analysis | null) {
  if (!analysis?.sets?.some((s) => s.equipment !== normalizeEquipment(s.equipment))) return analysis;
  return {
    ...analysis,
    sets: analysis.sets.map((s) => ({ ...s, equipment: normalizeEquipment(s.equipment) })),
  };
}
export function inferEquipment(name: string, given?: string) {
  return (
    normalizeEquipment(given) ??
    EQUIPMENT_HINTS[name] ??
    (/史密斯/.test(name)
      ? '史密斯机'
      : /哑铃/.test(name)
        ? '哑铃'
        : /杠铃/.test(name)
          ? '杠铃'
          : /绳索|龙门/.test(name)
            ? '绳索'
            : /蝴蝶机/.test(name)
              ? '蝴蝶机'
              : /器械|气泵/.test(name)
                ? '器械'
                : MACHINE_ACTIONS.has(name)
                  ? '器械'
                  : undefined)
  );
}

// 反向飞鸟分三类：哑铃→俯身哑铃反向飞鸟；杠铃→杠铃反向飞鸟；其余（蝴蝶机/器械/未注明）→器械反向飞鸟。
// 哑铃侧平举与哑铃飞鸟视为同一动作，统一用“哑铃飞鸟”。
export function normalizeExerciseName(input: string) {
  const key = exerciseNameKey(input);
  let name = commonExerciseName(key) ?? aliases[key] ?? key;
  if (/反向飞鸟|后束飞鸟/.test(name))
    name =
      /哑铃/.test(name) || /^俯身飞鸟/.test(name)
        ? '俯身哑铃反向飞鸟'
        : /杠铃/.test(name)
          ? '杠铃反向飞鸟'
          : '器械反向飞鸟';
  if (/侧平举/.test(name) && /哑铃/.test(name)) name = '哑铃飞鸟';
  return name;
}

type BasisContext = {
  loadBasis?: SetEntry['loadBasis'];
  kg?: number | null;
  equipment?: string;
  text?: string;
  original?: string;
  explicitTotal?: boolean;
  basisSource?: SetEntry['basisSource'];
};
export function exerciseLoadOverride(name: string, rules: ExerciseRules, original = name) {
  const direct = rules.overrides?.[original] ?? rules.overrides?.[name];
  if (direct) return direct;
  const matches = new Set(
    Object.entries(rules.overrides ?? {})
      .filter(([key]) => exerciseRuleName(key) === exerciseRuleName(name))
      .map(([, basis]) => basis),
  );
  return matches.size === 1 ? [...matches][0] : undefined;
}
// 只有和动作写在同一行（或同一句）的“总重/合计”才视为用户明确声明，避免把器械说明误挂到哑铃动作上。
export function hasExplicitTotal(text: string | undefined, hints: string[], dumbbell = false) {
  if (!text) return false;
  return text
    .split(/\n|[；;]/)
    .some(
      (line) =>
        TOTAL_MARK.test(line) &&
        (hints.some((h) => !!h && line.includes(h)) ||
          (dumbbell && /哑铃/.test(line) && !/单只|单手|每手|单侧/.test(line))),
    );
}
// 动作类型决定计重口径，不再由模型逐条猜。rebase=false 时信任已保存的规则结果。
export function resolveLoadBasis(
  name: string,
  ctx: BasisContext,
  rules: ExerciseRules = EMPTY_RULES,
  rebase = false,
): { loadBasis: SetEntry['loadBasis']; basisSource: NonNullable<SetEntry['basisSource']> } {
  if (
    ctx.basisSource === 'reported' &&
    /哑铃/.test(name) &&
    (ctx.loadBasis === 'per_hand' || ctx.loadBasis === 'total')
  )
    return { loadBasis: ctx.loadBasis, basisSource: 'reported' };
  const override = exerciseLoadOverride(name, rules, ctx.original);
  if (override && ctx.basisSource !== 'manual') return { loadBasis: override, basisSource: 'auto' };
  if (ctx.basisSource === 'manual' && ctx.loadBasis)
    return { loadBasis: ctx.loadBasis, basisSource: 'manual' };
  if (!rebase && ctx.loadBasis) return { loadBasis: ctx.loadBasis, basisSource: ctx.basisSource ?? 'auto' };
  if (ctx.basisSource === 'reported' && ctx.loadBasis === 'total')
    return { loadBasis: 'total', basisSource: 'reported' };
  const dumbbellHint = /哑铃/.test(name) || PER_HAND_ACTIONS.has(name) || ctx.equipment === '哑铃';
  const explicit =
    ctx.explicitTotal ?? hasExplicitTotal(ctx.text, [ctx.original ?? name, name], dumbbellHint);
  const dumbbell = /哑铃/.test(name) || PER_HAND_ACTIONS.has(name) || ctx.equipment === '哑铃';
  const total =
    /杠铃|史密斯/.test(name) ||
    TOTAL_ACTIONS.has(name) ||
    ctx.equipment === '杠铃' ||
    ctx.equipment === '史密斯机';
  const machine =
    /绳索|器械|蝴蝶机|龙门/.test(name) ||
    MACHINE_ACTIONS.has(name) ||
    ctx.equipment === '绳索' ||
    ctx.equipment === '器械' ||
    ctx.equipment === '蝴蝶机';
  if (total) return { loadBasis: 'total', basisSource: 'auto' };
  if (dumbbell && explicit) return { loadBasis: 'total', basisSource: 'reported' };
  if (ctx.basisSource === 'unresolved' && ctx.loadBasis === 'unknown')
    return { loadBasis: 'unknown', basisSource: 'unresolved' };
  if (dumbbell) return { loadBasis: 'per_hand', basisSource: 'auto' };
  if (machine) return { loadBasis: 'machine', basisSource: 'auto' };
  if (ctx.kg !== null && ctx.kg !== undefined) return { loadBasis: 'total', basisSource: 'auto' };
  return { loadBasis: ctx.loadBasis ?? 'unknown', basisSource: ctx.basisSource ?? 'auto' };
}

export function normalizeSet(
  input: SetEntry,
  custom: ExerciseAlias[] = [],
  options: { rules?: ExerciseRules; text?: string; explicitTotal?: boolean; rebase?: boolean } = {},
): SetEntry {
  const rules = options.rules ?? EMPTY_RULES;
  const original = input.originalExercise ?? input.exercise;
  let name = exerciseNameKey(input.exercise),
    notes: string[] = [],
    ambiguous = false;
  name = name
    .replace(/[（(]([^）)]*)[）)]/g, (_, inside: string) => {
      notes.push(inside);
      if (/未知|不明/.test(inside)) ambiguous = true;
      return '';
    })
    .trim();
  const joined = notes.join('；'),
    round = joined.match(/第\s*(\d+)\s*轮/),
    stage = joined.match(/第\s*(\d+)\s*档/);
  // A bare squat already uses the barbell convention in this app. Explicit
  // equipment or variant evidence still takes precedence over that shorthand.
  if (commonExerciseName(name) === '深蹲') {
    const descriptors = [
      normalizeEquipment(input.equipment),
      ...notes,
      input.loadBasis === 'bodyweight' ? '自重' : '',
    ]
      .filter((x): x is string => !!x)
      .map(exerciseNameKey);
    const qualifier = descriptors.find((value) =>
      /^(?:史密斯(?:机)?|哈克(?:机)?|哑铃|壶铃|自重|徒手|器械)$/.test(value),
    );
    const variant = qualifier?.replace(/机$/, '').replace('徒手', '自重');
    const front = descriptors.some((value) => /^(?:前蹲|前置|前架|杠铃前蹲)$/.test(value));
    if (variant) name = variant + (front ? '前蹲' : '深蹲');
    else if (front) name = '杠铃前蹲';
  }
  const common = commonExerciseName(name),
    preferences =
      common && !ambiguous
        ? custom.filter(
            (a) =>
              a.name !== a.raw &&
              commonExerciseName(a.raw) === common &&
              commonExerciseName(a.name) === common,
          )
        : [];
  const user =
    custom.find((a) => a.name !== a.raw && (a.raw === original || a.raw === input.exercise)) ??
    (new Set(preferences.map((a) => a.name)).size === 1 ? preferences[0] : undefined);
  if (user) {
    name = user.name;
    ambiguous = false;
  } else if (!input.exerciseManuallyClassified) name = normalizeExerciseName(name);
  const generic = /^(推肩|肩推|飞鸟|反向飞鸟|俯身划船|深蹲|举腿|臂屈伸|内收|外展)$/.test(name);
  const known = !!commonExerciseName(name);
  const classificationNeeded =
    user || input.exerciseManuallyClassified
      ? false
      : ambiguous || (!known && (input.classificationNeeded ?? generic));
  const equipment = inferEquipment(name, input.equipment);
  const bodyweight =
    /自重|徒手/.test(name + ' ' + joined) ||
    input.loadBasis === 'bodyweight' ||
    (input.kg === 0 && /下斜卷腹|悬垂举腿|俯卧撑|引体向上/.test(name));
  const { loadBasis, basisSource } = bodyweight
    ? { loadBasis: 'bodyweight' as const, basisSource: 'auto' as const }
    : resolveLoadBasis(
        name,
        {
          loadBasis: input.loadBasis,
          kg: input.kg,
          equipment,
          text: options.text,
          original,
          explicitTotal: options.explicitTotal,
          basisSource: input.basisSource,
        },
        rules,
        options.rebase ?? false,
      );
  const resolved = loadBasis !== 'unknown' && loadBasis !== 'bodyweight';
  const confirmed = !classificationNeeded && resolved && input.kg !== null ? true : input.confirmed;
  const metadata: Partial<SetEntry> = {
    originalExercise: original,
    exercise: name,
    exerciseId: exerciseIdentity(name),
    exerciseManuallyClassified: user ? true : input.exerciseManuallyClassified,
    classificationNeeded,
    loadBasis,
    basisSource,
    equipment,
    confirmed,
    notes:
      [input.notes, ...notes]
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i)
        .join('；') || undefined,
  };
  if (round && !input.round) metadata.round = +round[1];
  if (stage && !input.dropStage) metadata.dropStage = +stage[1];
  if (/递减/.test(joined) && !input.setType) metadata.setType = 'drop';
  if ((metadata.setType ?? input.setType) === 'drop' && !input.groupId)
    metadata.groupId = 'drop:' + exerciseIdentity(name);
  if (/接|轮/.test(joined) && !input.groupId) metadata.groupId = 'legacy-superset';
  if (/每侧|单侧/.test(joined) && !input.side) metadata.side = 'each';
  // 哑铃肩推固定为坐姿（用户实际训练均为坐姿）；原文明确写站姿时保留站姿。
  const seatedPress = /哑铃/.test(name) && /(?:肩推|推肩)/.test(name);
  if (!input.position) {
    if (/站姿|站立/.test(original + ' ' + joined)) metadata.position = 'standing';
    else if (/坐姿/.test(original) || seatedPress) metadata.position = 'seated';
  }
  if (bodyweight) metadata.kg = null;
  return { ...input, ...metadata, setType: metadata.setType ?? input.setType ?? 'work' };
}
function baselineEquipment(s: SetEntry) {
  if (s.equipmentId !== undefined) return s.equipmentId;
  const equipment = normalizeEquipment(s.equipment)?.trim();
  // This action's generic machine label refers to the reverse butterfly machine.
  // Keep raw equipment evidence and explicitly identified machines unchanged.
  if (
    normalizeExerciseName(s.exercise) === '器械反向飞鸟' &&
    (!equipment || equipment === '器械' || equipment === '蝴蝶机')
  )
    return '蝴蝶机';
  return equipment;
}
export function baselineKey(s: SetEntry) {
  return [baselineEquipment(s) ?? '器械未注明', s.loadBasis, s.position ?? '姿势按原记录'].join('|');
}
export function baselineLabel(s: SetEntry) {
  return [
    baselineEquipment(s),
    s.loadBasis === 'per_hand'
      ? '单只重量'
      : s.loadBasis === 'total'
        ? '报告总重'
        : s.loadBasis === 'bodyweight'
          ? '自重'
          : s.loadBasis === 'unknown'
            ? '重量口径待确认'
            : '器械标重',
    s.position === 'seated' ? '坐姿' : s.position === 'standing' ? '站姿' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}
/** A later explicit correction supersedes an earlier strength duration, without borrowing running time. */
export function strengthDurationMinutes(text: string, hasStrengthSets = false): number | undefined {
  let first: number | undefined, correction: number | undefined;
  for (const line of text.split(/\n|[；;。]/)) {
    const explicit = /(?:补充|更正|纠正|修正|实际|改为|改成|应为)/.test(line);
    const future = /(?:明天|下次|计划|打算|预计|准备)/.test(line) && !/(?:本次|这次|实际|已经)/.test(line);
    if (future) continue;
    const values = [
      ...line.matchAll(
        /(?:力量训练|训练用时|训练时长|力量时长|力量用时)\s*[:：]?\s*(?:实际(?:为|是)?\s*)?(\d+(?:\.\d+)?)\s*(?:分钟|min)/gi,
      ),
    ];
    if (values.length) {
      if (first === undefined) first = +values[0][1];
      if (explicit && !future) correction = +values.at(-1)![1];
    } else if (
      explicit &&
      !future &&
      !SWIMMING_TEXT.test(line) &&
      !/跑步|跑步机|慢跑|配速|运动时长|总时长/.test(line) &&
      (first !== undefined || hasStrengthSets)
    ) {
      const short = line.match(
        /(?:补充|更正|纠正|修正)\s*[:：]?\s*(?:实际(?:是|为)?|(?:力量)?时长(?:改为|改成|是|为)?|改为|改成)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:分钟|min)/i,
      );
      if (short) correction = +short[1];
    }
  }
  return correction ?? first;
}
export function inferSession(text: string, sets: SetEntry[] = []): TrainingSession {
  const parts: TrainingPart[] = [];
  for (const [p, word] of [
    ['chest', '胸'],
    ['back', '背'],
    ['shoulders', '肩'],
    ['legs', '腿'],
  ] as const)
    if (new RegExp(`(?:^|\\n)\\s*${word}(?:部|日|训练)?\\s*[：:]?\\s*(?:$|\\n)`, 'm').test(text))
      parts.push(p);
  if (/(?:^|\n)\s*[胸背肩腿]{2,4}(?:部|训练)?\s*[：:]?\s*(?:\n|$)/.test(text)) parts.push('mixed');
  const sessionText =
    sets.length || /力量训练\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:分钟|min)/i.test(text)
      ? text
          .split(/\n|[；;]/)
          .map((line) => {
            const before = line.replace(
              /(?:跑步机|跑步|慢跑|跑了|爬坡|步行|有氧|游泳|蛙泳|自由泳|仰泳|蝶泳).*$/,
              '',
            );
            return before === line ||
              /力量|正式组|热身|\d+(?:\.\d+)?\s*(?:kg|公斤|千克|lb|磅|组|[x×*])/i.test(before)
              ? before
              : '';
          })
          .join('\n')
      : text;
  const planned =
    (/(?:计划|打算|准备|明天|下次).{0,12}(?:练|训练|跑步|慢跑|爬坡|步行|有氧)|训练计划/.test(sessionText) ||
      /^\s*(?:力量)?(?:训练)?计划\s*[:：]?\s*$/m.test(sessionText) ||
      /(?:计划|打算|准备)[^\n]{0,60}\d+(?:\.\d+)?\s*(?:kg|公斤|千克|lb|磅|组|[x×*])/i.test(sessionText)) &&
    !/已完成|练完|训练结束|(?:实际|已经|今天|本次).{0,8}(?:完成|练完)/.test(sessionText);
  const cancelled =
    /(?:未|没(?:有)?)(?:完成|练完|跑步|慢跑|爬坡|步行|有氧)|取消.{0,8}(?:训练|跑步|爬坡|步行|有氧)|未训练/.test(
      sessionText,
    );
  const hasData =
    sets.length > 0 ||
    /\d+\s*(?:kg|公斤|千克).*\d+\s*[*x×]/i.test(sessionText) ||
    /(?:跑步(?:机)?|慢跑|跑了)?\s*\d+(?:\.\d+)?\s*(?:km|公里)/i.test(sessionText) ||
    /力量训练\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:分钟|min)/i.test(sessionText);
  const completion = cancelled
    ? 'unknown'
    : planned
      ? 'planned'
      : hasData || /已完成|练完|训练结束/.test(sessionText)
        ? 'completed'
        : 'unknown';
  const duration = strengthDurationMinutes(text, sets.length > 0);
  return {
    part: parts.length > 1 ? 'mixed' : (parts[0] ?? 'unknown'),
    completion,
    ...(duration !== undefined ? { durationMinutes: duration } : {}),
  };
}
export function extractRunText(text: string) {
  return text
    .split(/\n|[；;]/)
    .map(cardioComponent)
    .filter(
      (line) =>
        CARDIO_TEXT.test(line) ||
        /^\s*(?:训练)?计划\s*[:：]?\s*$/.test(line) ||
        (/^\s*\d+(?:\.\d+)?\s*(?:km|公里)/i.test(line) && !/步行|走路|骑车|骑行|游泳/.test(line)),
    )
    .join('\n')
    .replace(/(?:力量训练|训练用时|训练时长)\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:分钟|min)/gi, '');
}
/** Resolve reported cardio independently of strength; image evidence need not be repeated in the caption. */
export function runCompletion(
  record: Pick<HealthRecord, 'kind' | 'text' | 'analysis' | 'status' | 'attachments'>,
): TrainingSession['completion'] {
  const a = record.analysis,
    run = a?.run;
  if (record.kind !== 'training' || !a || !run || record.status === 'pending') return 'unknown';
  if (run.activity === 'swimming') {
    const swimText = record.text
      .split(/[\n；;。]/)
      .filter(
        (line, i, lines) =>
          SWIMMING_TEXT.test(line) ||
          (CARDIO_PLAN_HEADING.test(line) && SWIMMING_TEXT.test(lines[i + 1] ?? '')),
      )
      .join('\n');
    return swimmingCompletion(swimText, run.completion);
  }
  const mixed = !!a.sets?.length,
    component = extractRunText(record.text),
    evidence = mixed ? component : component.trim() ? component : record.text;
  const raw = inferSession(evidence).completion;
  const unfinished =
    /(?:未|没(?:有)?)(?:完成|练完|跑步|慢跑|爬坡|步行|有氧)|取消.{0,8}(?:训练|跑步|爬坡|步行|有氧)|未训练/;
  if (unfinished.test(mixed ? component : record.text)) return 'unknown';
  if (raw === 'planned' || run.completion === 'planned' || (!mixed && a.training?.completion === 'planned'))
    return 'planned';
  if (!mixed && unfinished.test(a.summary)) return 'unknown';
  if (
    !mixed &&
    /计划|预设|尚未开始|未开始|待完成/.test(a.summary) &&
    !/已完成|实际完成|按计划完成|训练结束|跑步结束/.test(a.summary)
  )
    return 'planned';
  if (run.completion === 'unknown') return 'unknown';
  if (run.completion === 'completed') return 'completed';
  if (!mixed && a.training?.completion === 'unknown') return 'unknown';
  if (raw === 'completed' || (!mixed && a.training?.completion === 'completed')) return 'completed';
  // Older model analyses did not include run.completion. Only use their photo evidence
  // when analysis is complete, no question remains, and enough measurements exist.
  const summary = a.summary;
  if (unfinished.test(summary)) return 'unknown';
  if (
    /计划|预设|尚未开始|未开始|待完成/.test(summary) &&
    !/已完成|实际完成|按计划完成|训练结束|跑步结束/.test(summary)
  )
    return 'planned';
  const measurements = [run.km, run.minutes, run.paceSecondsPerKm].filter(
    (v) => typeof v === 'number' && Number.isFinite(v) && v > 0,
  );
  return record.status === 'ready' &&
    a.engine !== 'local' &&
    record.attachments.length > 0 &&
    !a.questions?.length &&
    measurements.length >= 2
    ? 'completed'
    : 'unknown';
}
export function normalizeAnalysis(
  a: Analysis,
  text: string,
  custom: ExerciseAlias[] = [],
  rules: ExerciseRules = EMPTY_RULES,
): Analysis {
  const sets = a.sets?.map((s) => normalizeSet(s, custom, { rules, text, rebase: true }));
  const inferred = inferSession(text, sets);
  return {
    ...a,
    ...(a.run ? { run: normalizeCardio(a.run, text) } : {}),
    ...(sets ? { sets } : {}),
    ...(sets?.length || a.training
      ? {
          training: {
            ...inferred,
            ...a.training,
            ...(inferred.completion === 'planned' ? { completion: 'planned' as const } : {}),
          },
        }
      : {}),
  };
}
export function trainingProgress(records: HealthRecord[], split = DEFAULT_SPLIT) {
  const candidates = records
    .filter((r) => !r.deleted && r.kind === 'training' && (r.analysis?.sets?.length ?? 0) > 0)
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  for (const r of candidates) {
    const session = r.analysis?.training ?? inferSession(r.text, r.analysis?.sets);
    if (session.completion === 'planned') continue;
    if (session.completion !== 'completed' || !split.includes(session.part))
      return {
        next: null,
        lastId: r.id,
        lastPart: session.part,
        reason: '最近力量训练的完成状态或部位待确认',
      };
    return {
      next: split[(split.indexOf(session.part) + 1) % split.length],
      lastId: r.id,
      lastPart: session.part,
      reason: null,
    };
  }
  return { next: null, lastId: null, lastPart: null, reason: '尚无可确定部位的已完成力量训练' };
}
export function groupedSets(sets: SetEntry[]) {
  const groups = new Map<string, SetEntry[]>();
  for (const raw of sets) {
    const s = normalizeSet(raw),
      list = groups.get(s.exerciseId!) ?? [];
    list.push(s);
    groups.set(s.exerciseId!, list);
  }
  return [...groups.values()];
}

export function workSetCount(sets: SetEntry[]) {
  let count = 0;
  const drops = new Map<string, SetEntry[]>();
  for (const raw of sets) {
    const s = normalizeSet(raw);
    if (s.setType === 'warmup') continue;
    if (s.setType === 'drop' && s.groupId) {
      const key = `${s.exerciseId}:${s.groupId}`,
        group = drops.get(key) ?? [];
      group.push(s);
      drops.set(key, group);
    } else count += s.sets;
  }
  for (const group of drops.values()) {
    const rounds = new Set(group.filter((s) => s.round).map((s) => s.round));
    count += rounds.size || Math.max(...group.map((s) => s.sets));
  }
  return count;
}
