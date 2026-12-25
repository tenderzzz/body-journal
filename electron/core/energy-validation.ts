import { z } from 'zod';
import { idSchema, timeSchema, zoneSchema } from './validation';
export const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((day) => {
    const d = new Date(day + 'T12:00:00Z');
    return Number.isFinite(+d) && d.toISOString().slice(0, 10) === day;
  }, '日期不存在');
export const activitySchema = z.enum(['seated', 'walking', 'physical']);
export const energyStepsInput = z
  .object({
    date: daySchema,
    timezone: zoneSchema,
    steps: z.number().int().min(0).max(100000),
    coverage: z.enum(['full', 'partial']).optional(),
  })
  .strict();
export const energyGoalSchema = z.enum(['maintain', 'lose', 'gain']);
const minutesRange = z
  .object({ low: z.number().min(1).max(360), high: z.number().min(1).max(360) })
  .refine((r) => r.high >= r.low, '常规时长上限不能小于下限');
export const energyProfileInput = z
  .object({
    effectiveDate: daySchema,
    age: z.number().int().min(18).max(100),
    heightCm: z.number().min(100).max(250),
    sex: z.enum(['male', 'female']),
    activity: activitySchema,
    strengthMinutes: minutesRange,
    strengthPerWeek: z.number().min(0).max(14),
    runMinutes: z.number().min(1).max(360),
    runPerWeek: z.number().min(0).max(14),
    runPace: z.number().min(160).max(860),
    generalAdult: z.boolean(),
    usualSteps: z.number().int().min(0).max(100000).optional(),
    strideCm: z.number().finite().min(20).max(150).optional(),
  })
  .refine(
    (p) => p.strengthMinutes.high * p.strengthPerWeek + p.runMinutes * p.runPerWeek <= 7 * 1440,
    '常规一周训练时长不合理',
  );
const anchorRange = z
  .object({ low: z.number().finite().min(0), high: z.number().finite().min(0) })
  .refine((r) => r.high >= r.low, '参考范围无效');
const anchorReference = z.object({
  method: z.enum(['manual', 'history', 'assumed']),
  steps: anchorRange.refine((r) => r.high <= 100000, '参考步数超出范围'),
  dates: z.array(daySchema).max(28),
  sources: z.array(z.object({ id: idSchema, revision: z.number().int().positive() })).max(10000),
});
const activityReferences = z.object({
  seated: anchorReference,
  walking: anchorReference,
  physical: anchorReference,
});
const activityFactors = z.object({ seated: anchorRange, walking: anchorRange, physical: anchorRange });
export const baselineAnchorSchema = z
  .object({
    modelVersion: z.literal('mifflin-compendium2024-fixed-steps-v5'),
    capturedAt: timeSchema,
    references: activityReferences,
    factors: activityFactors,
    dayEvidence: z
      .array(z.object({ date: daySchema, hash: z.string().regex(/^[a-f0-9]{64}$/) }))
      .max(84)
      .optional(),
  })
  .refine((a) => Object.values(a.factors).every((f) => f.low >= 1 && f.high <= 3), '活动系数超出范围');
export const energyCalibrationSchema = z.object({
  offsetKcal: z.number().int().min(-800).max(800),
  from: daySchema,
  to: daySchema,
  windowDays: z.number().int().min(14).max(60),
  validDays: z.number().int().min(10).max(60),
  weightStartKg: z.number().min(10).max(500),
  weightEndKg: z.number().min(10).max(500),
  weightDeltaKg: z.number().min(-50).max(50),
  avgIntakeKcal: z.number().min(500).max(10000),
  avgFormulaKcal: z.number().min(500).max(10000),
  impliedExpenditureKcal: z.number().min(500).max(10000),
  appliedAt: timeSchema,
});
export const energyProfileSchema = energyProfileInput
  .and(
    z.object({
      id: idSchema,
      createdAt: timeSchema,
      baselineAnchor: baselineAnchorSchema.optional(),
      calibration: energyCalibrationSchema.optional(),
    }),
  )
  .refine(
    (p) =>
      !p.baselineAnchor ||
      (Object.values(p.baselineAnchor.references).every((r) => r.dates.every((d) => d < p.effectiveDate)) &&
        (!p.baselineAnchor.dayEvidence ||
          p.baselineAnchor.dayEvidence.every((e) => e.date < p.effectiveDate))),
    '固定参考不能使用生效日或未来的记录',
  );
export const energyTargetInput = z.object({
  effectiveDate: daySchema,
  mode: energyGoalSchema,
  kcal: z.number().int().min(1000).max(6000),
  protein: z.number().min(1).max(400).nullable(),
  origin: z.enum(['manual', 'initial']).default('manual'),
});
export const energyTargetSchema = z.object({
  id: idSchema,
  createdAt: timeSchema,
  effectiveDate: daySchema,
  mode: energyGoalSchema,
  kcal: z.number().finite().min(1).max(10000),
  protein: z.number().finite().min(1).max(1000).nullable(),
  origin: z.enum(['manual', 'initial', 'adjustment']),
  proposalId: idSchema.optional(),
  undoneAt: timeSchema.optional(),
  cleared: z.boolean().optional(),
});
export const energyDayInput = z.object({
  autoCoverage: z.boolean().optional(),
  date: daySchema,
  activity: activitySchema.optional(),
  steps: z.number().int().min(0).max(100000).optional(),
  stepsScope: z.enum(['all', 'nonTraining']).optional(),
  stepCoverage: z.enum(['full', 'partial']).optional(),
  walkingKm: z.number().finite().min(0).max(100).optional(),
  stepSourceId: idSchema.optional(),
  excludedWorkoutIds: z.array(idSchema).max(1000).optional(),
  distinctWorkoutPairs: z
    .array(z.tuple([idSchema, idSchema]).refine(([a, b]) => a !== b, '请选择两条不同的训练'))
    .max(1000)
    .optional(),
  mealComplete: z.boolean(),
  activityComplete: z.boolean(),
});
const sourceRefs = z.array(z.object({ id: idSchema, revision: z.number().int().positive() })).max(10000);
export const energyDaySchema = energyDayInput.extend({
  timezone: zoneSchema,
  dayPolicy: z.string().optional(),
  stepSources: sourceRefs.optional(),
  reviewReasons: z.array(z.string()).optional(),
  mealSources: sourceRefs,
  activitySources: sourceRefs,
  updatedAt: timeSchema,
});
export const goalProposalSchema = z.object({
  id: idSchema,
  createdAt: timeSchema,
  messageId: idSchema,
  kcal: z.number().int().min(1000).max(6000),
  reason: z.string().trim().min(1).max(2000),
  from: daySchema,
  to: daySchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  targetId: idSchema,
  status: z.enum(['pending', 'applied', 'undone']),
  appliedTargetId: idSchema.optional(),
});
export const energyBackupSchema = z.object({
  profiles: z.array(energyProfileSchema).max(10000),
  targets: z.array(energyTargetSchema).max(10000),
  days: z.array(energyDaySchema).max(100000),
  proposals: z.array(goalProposalSchema).max(100000),
});
