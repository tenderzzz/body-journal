import { normalizeTopicKey, topicKeyPattern } from '../../src/shared/memory-topic';
import { z } from 'zod';
export const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/);
export const kindSchema = z.enum(['meal', 'training', 'body', 'note']);
export const timeSchema = z.iso.datetime({
  offset: true,
  message: '请使用真实的日期、时间和时区，例如 2026-10-24T12:00:00+08:00',
});
export const zoneSchema = z
  .string()
  .max(80)
  .refine((s) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: s });
      return true;
    } catch {
      return false;
    }
  }, '无效的时区');
export const bodySchema = z
  .object({
    weightKg: z.number().min(10).max(500).optional(),
    waistCm: z.number().min(20).max(300).optional(),
    bodyFatPercent: z
      .number()
      .refine((n) => n > 0 && n < 100, '体脂率需大于 0 且小于 100')
      .optional(),
  })
  .strict();
export const envelopeSchema = z.object({
  version: z.literal(1),
  id: idSchema,
  kind: kindSchema,
  occurredAt: timeSchema,
  timezone: zoneSchema.default('Asia/Shanghai'),
  dateLocked: z.boolean().optional(),
  text: z.string().max(100000).default(''),
  body: bodySchema.optional(),
  attachments: z
    .array(
      z.object({
        name: z.string().min(1).max(180),
        mime: z.string().max(80).optional(),
        path: z.string().max(500).optional(),
        base64: z.string().max(28000000).optional(),
        sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
    )
    .max(8)
    .optional(),
  imageBase64: z.string().max(28000000).optional(),
  textBase64: z.string().max(400000).optional(),
});
export const rangeSchema = z
  .object({ low: z.number().finite().min(0).max(10000), high: z.number().finite().min(0).max(10000) })
  .refine((x) => x.high >= x.low, '上限应大于或等于下限');
export const trainingPartSchema = z.enum(['chest', 'back', 'shoulders', 'legs', 'mixed', 'unknown']);
export const trainingSchema = z.object({
  part: trainingPartSchema,
  completion: z.enum(['completed', 'planned', 'unknown']),
  durationMinutes: z.number().positive().max(1440).optional(),
  pain: z.string().max(1000).optional(),
  recovery: z.string().max(1000).optional(),
});
const energyKcal = z.number().finite().min(0).max(20000);
export const dailyActivitySchema = z.object({
  reportDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((d) => Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d)
    .optional(),
  steps: z.number().int().min(0).max(100000).optional(),
  walkingKm: z.number().finite().min(0).max(200).optional(),
  scope: z.enum(['all', 'nonTraining']),
  coverage: z.enum(['full', 'partial']),
  asOf: z.string().max(100).optional(),
  sourceApp: z.string().max(100).optional(),
});
export const runSchema = z.object({
  activity: z.enum(['running', 'walking', 'incline', 'swimming']).optional(),
  swimStroke: z.enum(['breaststroke', 'freestyle', 'backstroke', 'butterfly', 'mixed']).optional(),
  inclinePercent: z.number().finite().min(0).max(30).optional(),
  inclineSource: z.enum(['reported', 'assumed']).optional(),
  stepsIncluded: z.boolean().optional(),
  startedAt: timeSchema.optional(),
  elapsedMinutes: z.number().positive().max(1440).optional(),
  activeKcal: energyKcal.optional(),
  totalKcal: energyKcal.optional(),
  reportedKcal: energyKcal.optional(),
  calorieLabel: z.string().max(150).optional(),
  steps: z.number().int().min(0).max(100000).optional(),
  cadence: z.number().min(30).max(300).optional(),
  sourceApp: z.string().max(100).optional(),
  sourceId: z.string().max(200).optional(),
  terrain: z.enum(['level', 'hilly', 'unknown']).optional(),
  km: z.number().positive().max(1000).optional(),
  minutes: z.number().positive().max(10000).optional(),
  paceSecondsPerKm: z.number().positive().max(3600).optional(),
  avgHeartRate: z.number().min(30).max(250).optional(),
  effort: z.string().max(300).optional(),
  completion: z.enum(['completed', 'planned', 'unknown']).optional(),
});
export const setSchema = z.object({
  exercise: z.string().min(1).max(100),
  exerciseId: z.string().max(1000).optional(),
  originalExercise: z.string().max(200).optional(),
  equipment: z.string().max(100).optional(),
  equipmentId: z.string().max(100).optional(),
  position: z.enum(['seated', 'standing', 'unknown']).optional(),
  side: z.enum(['each', 'left', 'right', 'both']).optional(),
  round: z.number().int().min(1).max(100).optional(),
  dropStage: z.number().int().min(1).max(100).optional(),
  setType: z.enum(['work', 'warmup', 'drop', 'superset']).optional(),
  groupId: z.string().max(100).optional(),
  notes: z.string().max(1000).optional(),
  rir: z.number().min(0).max(20).optional(),
  pain: z.string().max(1000).optional(),
  classificationNeeded: z.boolean().optional(),
  exerciseManuallyClassified: z.boolean().optional(),
  kg: z.number().min(0).max(1000).nullable(),
  reps: z.number().int().min(1).max(200),
  sets: z.number().int().min(1).max(100),
  effort: z.string().max(1000).optional(),
  loadBasis: z.enum(['total', 'per_hand', 'machine', 'bodyweight', 'unknown']),
  confirmed: z.boolean(),
});
const densityRange = (max: number) =>
  z
    .object({ low: z.number().finite().min(0).max(max), high: z.number().finite().min(0).max(max) })
    .refine((v) => v.high >= v.low, '营养估算上限不能小于下限');
const foodUnitSchema = z.enum(['g', 'ml', 'serving']);
export const foodBasisSchema = z.object({
  quantity: z.number().finite().positive().max(10000),
  unit: foodUnitSchema,
});
const macroDensitySchema = z.object({
  kcal: densityRange(1000),
  protein: densityRange(100),
  carbs: densityRange(100),
  fat: densityRange(100),
});
const macroServingSchema = z.object({
  kcal: densityRange(20000),
  protein: densityRange(5000),
  carbs: densityRange(5000),
  fat: densityRange(5000),
});
export const foodNutritionSchema = z
  .object({
    reference: z.object({
      url: z.string().regex(/^https:\/\//).max(800), checkedAt: timeSchema,
      product: z.string().min(1).max(140), market: z.literal('CN'),
    }).optional(),
    source: z.enum(['label', 'estimate']),
    basis: z.string().trim().min(1).max(1000),
    per100g: macroDensitySchema.optional(),
    labelBasis: foodBasisSchema.optional(),
    perBasis: macroServingSchema.optional(),
    densityGramsPerMl: z.number().finite().positive().max(25).optional(),
    provenance: z.enum(['current', 'preset', 'manual']).optional(),
    labelEvidence: z.string().trim().max(1000).optional(),
    labelAttachmentSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    productId: z.string().min(1).max(160).optional(),
  })
  .refine((v) => !!v.per100g || (!!v.perBasis && !!v.labelBasis), '营养需要每100g数据或带单位的标签数据')
  .refine((v) => !v.perBasis || !!v.labelBasis, '标签营养必须保留计量基础');
export const ingredientSchema = z.object({
  servingKind: z.enum(['count','standard']).optional(),
  priceScope: z.enum(['included','separate']).optional(),
  name: z.string().min(1).max(150),
  foodId: z.number().int().positive().nullable(),
  grams: rangeSchema,
  assumption: z.string().max(600),
  nutrition: foodNutritionSchema.optional(),
  quickMealSourceId: z.string().max(180).optional(),
  productId: z.string().min(1).max(160).optional(),
  amount: rangeSchema.and(z.object({ unit: foodUnitSchema })).optional(),
  consumedFraction: z
    .object({ low: z.number().min(0).max(1), high: z.number().min(0).max(1) })
    .refine((v) => v.high >= v.low, '食用比例上限应不小于下限')
    .optional(),
  portionSource: z.enum(['estimated', 'reported', 'measured']).optional(),
  portionEvidence: z.string().max(1000).optional(),
  userCorrected: z.boolean().optional(),
  foodState: z.enum(['raw', 'cooked', 'unknown']).optional(),
  catalogQuery: z.string().max(250).optional(),
  compositionGroup: z.string().max(160).optional(),
  role: z.enum(['whole_dish', 'component', 'added_fat']).optional(),
  includesAddedFat: z.boolean().optional(),
  excludedFromTotal: z.string().max(300).optional(),
});
export const foodPresetSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    brand: z.string().trim().max(80).optional(),
    servingGrams: z.number().finite().positive().max(5000).optional(),
    labelBasis: foodBasisSchema.optional(),
    densityGramsPerMl: z.number().finite().positive().max(25).optional(),
    productId: z.string().trim().min(1).max(160).optional(),
    aliases: z.array(z.string().trim().min(1).max(150)).max(20).optional(),
    flavor: z.string().trim().max(80).optional(),
    specification: z.string().trim().max(80).optional(),
    nutritionSource: z.enum(['label', 'estimate']).optional(),
    perServing: z.object({
      kcal: z.number().min(0).max(5000),
      protein: z.number().min(0).max(500),
      carbs: z.number().min(0).max(500),
      fat: z.number().min(0).max(500),
    }),
    note: z.string().trim().max(240).optional(),
  })
  .refine((v) => !!v.servingGrams || !!v.labelBasis, '请填写带单位的标签份量');
export const topicKeySchema = z
  .string()
  .transform(normalizeTopicKey)
  .pipe(z.string().regex(topicKeyPattern, '主题键格式应为 domain.aspect，例如 eating.environment'));
export const memoryChangeSchema = z.object({
  subject: z.string().trim().max(150).optional(),
  operation: z.enum(['upsert', 'deactivate', 'set_goal']),
  key: z.string().max(100).pipe(topicKeySchema),
  text: z.string().trim().min(1).max(2000).optional(),
  kind: z.enum(['fact', 'state', 'hypothesis', 'food']).default('fact'),
  food: foodPresetSchema.optional(),
  expiresAt: timeSchema.nullable().optional(),
  evidenceQuote: z.string().trim().min(1).max(3000),
  targetId: idSchema.optional(),
  split: z
    .array(trainingPartSchema)
    .min(2)
    .max(6)
    .refine((x) => new Set(x).size === x.length && !x.includes('mixed') && !x.includes('unknown'))
    .optional(),
});
export const MAX_MEAL_INGREDIENTS = 40;
export const analysisSchema = z.object({
  mealChecks: z.array(z.string().max(600)).max(12).optional(),
  memoryWarnings: z.array(z.string().max(500)).max(5).optional(),
  excludedIngredientIdentities: z.array(z.string().max(500)).max(100).optional(),
  summary: z.string().max(6000),
  questions: z.array(z.string().max(500)).max(2).default([]),
  assumptions: z.array(z.string().max(600)).max(20).default([]),
  copyFromRecordId: idSchema.optional(),
  copiedFrom: z
    .object({
      recordId: idSchema,
      occurredAt: timeSchema,
      slot: z.enum(['breakfast', 'lunch', 'dinner', 'other']),
      label: z.string().max(200),
    })
    .optional(),
  sets: z.array(setSchema).max(150).optional(),
  run: runSchema.optional(),
  training: trainingSchema.optional(),
  dailyActivity: dailyActivitySchema.optional(),
  activityOverrides: z
    .object({
      cleared: z.array(z.string().max(80)).max(30).optional(),
      run: runSchema.partial().optional(),
      training: z.object({ durationMinutes: z.number().positive().max(1440).optional() }).optional(),
      dailyActivity: dailyActivitySchema.partial().optional(),
    })
    .optional(),
  ingredients: z.array(ingredientSchema).max(MAX_MEAL_INGREDIENTS).optional(),
  memories: z
    .array(
      z.object({
        kind: z.enum(['state', 'hypothesis']),
        text: z.string().max(1000),
        expiresAt: timeSchema.optional(),
      }),
    )
    .max(3)
    .optional(),
  memoryChanges: z.array(memoryChangeSchema).max(3).default([]),
  memoryReceipt: z
    .array(z.object({ id: idSchema, text: z.string().max(2000), kind: z.string().max(20) }))
    .max(10)
    .optional(),
});
// Older builds could append confirmed quick-meal items after validating a full model reply.
// Only persisted data may contain this specific overflow. Do not truncate the original amounts.
export const storedAnalysisSchema = analysisSchema.extend({
  ingredients: z
    .array(ingredientSchema)
    .max(2 * MAX_MEAL_INGREDIENTS)
    .refine(
      (items) => items.slice(MAX_MEAL_INGREDIENTS).every((i) => i.userCorrected && i.quickMealSourceId),
      '超出上限的食材必须是旧版追加的已确认常吃餐食。',
    )
    .optional(),
});

export const memoryInputSchema = z
  .object({
    versionStartsAt: timeSchema.optional(),
    revision: z.number().int().positive().optional(),
    updatedAt: timeSchema.optional(),
    supersedesRevision: z.number().int().positive().optional(),
    subject: z.string().max(150).optional(),
    evidence: z
      .array(
        z.object({
          quote: z.string().max(3000),
          origin: z.enum(['user', 'record', 'unknown']),
          recordId: idSchema.optional(),
          recordRevision: z.number().int().positive().optional(),
          messageId: idSchema.optional(),
          at: timeSchema.optional(),
        }),
      )
      .max(100)
      .optional(),
    kind: z.enum(['fact', 'state', 'hypothesis', 'habit', 'food']),
    text: z.string().trim().min(1).max(2000),
    startsAt: timeSchema,
    expiresAt: timeSchema.nullable(),
    sourceIds: z.array(idSchema).max(100).default([]),
    sourceMessageIds: z.array(idSchema).max(100).optional(),
    active: z.boolean().default(true),
    confirmed: z.boolean().default(true),
    food: foodPresetSchema.optional(),
    topicKey: topicKeySchema.optional(),
  })
  .refine((x) => !x.expiresAt || Date.parse(x.expiresAt) > Date.parse(x.startsAt), '结束时间必须晚于开始时间')
  .refine((x) => x.kind !== 'food' || !!x.food, '常用食物需要名称、每份克数和营养数据');
export const settingsSchema = z.object({
  brandSearch: z.boolean().optional(),
  provider: z.enum(['chatgpt', 'deepseek', 'gemini']),
  chatgptModel: z.string().max(100),
  geminiModel: z
    .string()
    .regex(/^[a-zA-Z0-9._-]{3,100}$/)
    .default('gemini-flash-latest'),
  deepseekModel: z.literal('deepseek-flash'),
  deepseekUnlimited: z.boolean().optional(),
  deepseekBudget: z.number().min(0).max(10000),
  deepseekInputPrice: z.number().min(0).max(10000),
  deepseekOutputPrice: z.number().min(0).max(10000),
  inbox: z.string().max(2000),
  goals: z.object({
    goal: z.string().max(2000),
    kcal: z.number().min(1).max(10000).nullable(),
    protein: z.number().min(1).max(1000).nullable(),
    training: z.string().max(3000),
  }),
  timezone: zoneSchema,
});
export function readableError(e: unknown): string {
  if (e instanceof z.ZodError)
    return e.issues
      .map((x) => `${x.path.join('.')}: ${x.message}`)
      .slice(0, 3)
      .join('；');
  return e instanceof Error ? e.message : '操作没有完成，请重试。';
}

export const coachProfileSchema = z.object({
  profile: z.string().max(6000),
  trainingRules: z.string().max(18000),
  feedbackRules: z.string().max(10000),
  weeklyRules: z.string().max(10000),
  originalText: z.string().max(50000),
  reportedAt: timeSchema,
});
export const chatResponseSchema = z.object({
  answerMarkdown: z.string().min(1).max(30000),
  episodeCandidates: z
    .array(z.object({ quote: z.string().min(1).max(2000) }))
    .max(3)
    .optional(),
  memoryChanges: z.array(memoryChangeSchema).max(5).default([]),
  goalProposal: z
    .object({ kcal: z.number().int().min(1000).max(6000), reason: z.string().min(1).max(2000) })
    .nullable()
    .optional(),
});
