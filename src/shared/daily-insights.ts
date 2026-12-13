import type { EnergyReader } from './energy-reader';
import type { ExerciseRules } from './types';
import { addCalendarDays, calendarDay } from './dates';
import { computeStats } from './stats';
import type { InsightDay } from './phone-insights';
export function buildDailyInsights(energy: EnergyReader, rules: ExerciseRules, now = new Date()) {
  const read = energy.read(),
    timezone = read.zone,
    today = energy.today(now);
  const civilToday = calendarDay(now.toISOString(), timezone);
  const dates = new Set([
    ...read.index.dates.values(),
    ...read.inputs.keys(),
    ...read.index.civil.keys(),
    civilToday,
  ]);
  for (let i = 0; i < 90; i++) dates.add(addCalendarDays(today, -i));
  const stats = computeStats(read.records, timezone, { rules: rules });
  const meals = new Map(stats.nutrition.map((r) => [r.date, r]));
  const measurements = new Map<string, { weight?: number; waist?: number; bodyFat?: number }>();
  for (const row of stats.measurements) {
    const values = measurements.get(row.date) ?? {};
    if (row.weightKg !== undefined) values.weight = row.weightKg;
    if (row.waistCm !== undefined) values.waist = row.waistCm;
    if (row.bodyFatPercent !== undefined) values.bodyFat = row.bodyFatPercent;
    measurements.set(row.date, values);
  }
  const training = new Map<
    string,
    { strength: number; workSets: number; cardio: number; cardioKm: number }
  >();
  const activity = (date: string) => {
    let row = training.get(date);
    if (!row) {
      row = { strength: 0, workSets: 0, cardio: 0, cardioKm: 0 };
      training.set(date, row);
    }
    return row;
  };
  for (const row of stats.trainingDetails) {
    const a = activity(row.date);
    a.strength++;
    a.workSets += row.workSets;
  }
  for (const row of stats.runs) {
    const a = activity(row.date);
    a.cardio++;
    a.cardioKm += row.km ?? 0;
  }
  const months = new Map<string, InsightDay[]>();
  for (const date of [...dates].filter((d) => d <= civilToday).sort()) {
    const d = energy.day(date, read),
      m = meals.get(date),
      body = measurements.get(date),
      a = training.get(date);
    const row: InsightDay = {
      date,
      intake: d.intake.kcal,
      protein: d.intake.protein,
      carbs: m?.estimated ? m.carbs : null,
      fat: m?.estimated ? m.fat : null,
      expenditure: d.expenditure,
      balance: d.balance,
      mealComplete: d.intake.complete,
      activityComplete: d.activityComplete,
      meals: d.intake.meals,
      estimatedMeals: d.intake.estimated,
      targetKcal: d.target?.kcal ?? null,
      targetProtein: d.target?.protein ?? null,
      steps: d.walking?.steps ?? null,
      stepCoverage: d.walking?.coverage ?? null,
      stepScope: d.walking?.scope ?? null,
      stepConflict: !d.walking && d.missing.some((s) => /选择步数来源|步数来源已删除/.test(s)),
      weight: body?.weight ?? null,
      waist: body?.waist ?? null,
      bodyFat: body?.bodyFat ?? null,
      strength: a?.strength ?? 0,
      workSets: a?.workSets ?? 0,
      cardio: a?.cardio ?? 0,
      cardioKm: a?.cardioKm ?? 0,
    };
    const key = date.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key)!.push(row);
  }
  const cal = energy.calibrationCheck(now, read);
  const calibration = {
    eligible: cal.eligible,
    windowDays: cal.windowDays,
    validDays: cal.validDays,
    requiredDays: cal.requiredDays,
    impliedMaintenanceKcal: cal.impliedMaintenanceKcal,
    formulaMaintenanceKcal: cal.formulaMaintenanceKcal,
    suggestedOffsetKcal: cal.suggestedOffsetKcal,
    activeOffsetKcal: cal.activeCalibration?.offsetKcal ?? null,
    conclusion: cal.conclusion,
  };
  return { months, timezone, today, civilToday, calibration, sampleDays: cal.sampleDays };
}
