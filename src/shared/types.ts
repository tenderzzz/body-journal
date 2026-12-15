export type RecordKind = 'meal' | 'training' | 'body' | 'note';
export type Provider = 'chatgpt' | 'deepseek' | 'gemini';
export const GEMINI_FREE_MODELS = [
  { id: 'gemini-flash-latest', label: 'gemini-flash-latest（推荐，自动跟随最新免费 Flash）' },
  { id: 'gemini-flash-lite-latest', label: 'gemini-flash-lite-latest（轻量高速，免费余量最宽裕）' },
  { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' },
  { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' },
] as const;
export type Range = { low: number; high: number };
export type Macro = { kcal: Range; protein: Range; carbs: Range; fat: Range };
export type FoodUnit='g'|'ml'|'serving';
export type FoodBasis={quantity:number;unit:FoodUnit};
export type FoodPreset = { name:string; brand?:string; servingGrams?:number; labelBasis?:FoodBasis; densityGramsPerMl?:number; productId?:string; aliases?:string[]; flavor?:string; specification?:string; nutritionSource?:'label'|'estimate'; perServing:{ kcal:number; protein:number; carbs:number; fat:number }; note?:string };
export type MealSlot = 'breakfast'|'lunch'|'dinner'|'other';
export type FoodCandidate = {
 name:string; meals:number; days:number; latestAt:string; source:'label'|'estimate'|'catalog';
 latestAmount:Range&{unit:FoodUnit}; labelBasis:FoodBasis; perBasis:Macro; densityGramsPerMl?:number;
 latestGrams?:Range; per100g?:Macro; recordIds?:string[];
};
export type Attachment = { name: string; mime: string; sha256: string; file: string };
export type TrainingPart='chest'|'back'|'shoulders'|'legs'|'mixed'|'unknown';
export type TrainingSession={part:TrainingPart;completion:'completed'|'planned'|'unknown';durationMinutes?:number;pain?:string;recovery?:string};
export type RunEntry={activity?:'running'|'walking'|'incline'|'swimming';swimStroke?:'breaststroke'|'freestyle'|'backstroke'|'butterfly'|'mixed';inclinePercent?:number;inclineSource?:'reported'|'assumed';stepsIncluded?:boolean;startedAt?:string;km?:number;minutes?:number;paceSecondsPerKm?:number;avgHeartRate?:number;effort?:string;completion?:'completed'|'planned'|'unknown';elapsedMinutes?:number;activeKcal?:number;totalKcal?:number;reportedKcal?:number;calorieLabel?:string;steps?:number;cadence?:number;sourceApp?:string;sourceId?:string;terrain?:'level'|'hilly'|'unknown'};
export type DailyActivity={reportDate?:string;steps?:number;walkingKm?:number;scope:'all'|'nonTraining';coverage:'full'|'partial';asOf?:string;sourceApp?:string};
export type ActivityOverrides={cleared?:string[];run?:Partial<RunEntry>;training?:{durationMinutes?:number};dailyActivity?:Partial<DailyActivity>};
export type SetEntry = { exercise: string; exerciseId?:string;originalExercise?:string;equipment?:string;equipmentId?:string;position?:'seated'|'standing'|'unknown';side?:'each'|'left'|'right'|'both';round?:number;dropStage?:number;setType?:'work'|'warmup'|'drop'|'superset';groupId?:string;notes?:string;rir?:number;pain?:string;classificationNeeded?:boolean;exerciseManuallyClassified?:boolean; kg: number|null; reps: number; sets: number; effort?: string; loadBasis: 'total' | 'per_hand' | 'machine' | 'bodyweight' | 'unknown'; basisSource?:'auto'|'reported'|'manual'|'unresolved'; confirmed: boolean };
export type ExerciseRules = { archived: string[]; overrides: Record<string, SetEntry['loadBasis']> };
export type FoodNutrition = { source: 'label' | 'estimate'; per100g?: Macro; basis: string; labelBasis?:FoodBasis; perBasis?:Macro; densityGramsPerMl?:number; provenance?:'current'|'preset'|'manual'; labelEvidence?:string; labelAttachmentSha256?:string; productId?:string };
export type Ingredient = { name: string; foodId: number | null; grams: Range; assumption: string; nutrition?: FoodNutrition; productId?:string; quickMealSourceId?:string; amount?:(Range&{unit:FoodUnit}); consumedFraction?:Range; portionSource?:'estimated'|'reported'|'measured'; portionEvidence?:string; userCorrected?:boolean; foodState?:'raw'|'cooked'|'unknown'; catalogQuery?:string; compositionGroup?:string; role?:'whole_dish'|'component'|'added_fat'; includesAddedFat?:boolean; excludedFromTotal?:string };
export type ModelRun={provider:Provider;model:string;promptVersion:string};
export type Analysis = { modelRun?:ModelRun; memoryWarnings?:string[]; excludedIngredientIdentities?:string[]; summary: string; questions: string[]; assumptions: string[]; memoryReceipt?:{id:string;text:string;kind:string}[]; copyFromRecordId?:string; copiedFrom?:{recordId:string;occurredAt:string;slot:MealSlot;label:string}; sets?: SetEntry[]; run?: RunEntry; training?:TrainingSession; dailyActivity?:DailyActivity; activityOverrides?:ActivityOverrides; ingredients?: Ingredient[]; macros?: Macro | null; unmatched?: string[]; estimatedFoods?:string[]; memories?: { kind: 'state' | 'hypothesis'; text: string; expiresAt?: string }[]; engine: 'local' | Provider; at: string };
export type RecordFollowup={answer:string;questions:string[];at:string;previousAnalysis?:Partial<Analysis>};
export type DishDefinition={id:string;name:string;brand?:string;aliases:string[];recordIds:string[];recordKeys?:Record<string,string>;active:boolean};
export type CommonDish={id:string;name:string;brand?:string;aliases:string[];recordIds:string[];days:number;latestAt:string;latestRecordId:string;template:Ingredient[];macros:Macro;active:boolean;auto:boolean};
export type BodyMeasurement={weightKg?:number;waistCm?:number;bodyFatPercent?:number};
export type HealthRecord = { mealLog?:import('./meal-log').MealLog; userPortions?:import('./device-sync').Portion[]; dishId?:string;analysisPending?:boolean;analysisError?:string;analysisAttemptedRevision?:number;followups?:RecordFollowup[]; id: string; kind: RecordKind; occurredAt: string; timeSource?: 'file_modified'; capturedAt?:string; dateLocked?:boolean; dateResolution?:{originalAt:string;matchedText:string;dateOnly:boolean}; timezone: string; text: string; attachments: Attachment[]; body: BodyMeasurement | null; analysis: Analysis | null; status: 'pending' | 'ready' | 'needs_info'; revision: number; createdAt: string; updatedAt: string; deleted: boolean; source: string };
export type AnalysisBatchItem={id:string;status:'completed'|'failed'|'skipped'|'cancelled';record?:HealthRecord;error?:string};
export type BatchAnalysisResult={total:number;completed:number;failed:number;skipped:number;cancelled:boolean;remaining:string[];items:AnalysisBatchItem[]};
export type AnalysisQueueReceipt={ids:string[];queued:number;activeId?:string};
export type MemoryEvidence={quote:string;origin:'user'|'record'|'unknown';recordId?:string;recordRevision?:number;messageId?:string;at?:string};
export type Memory = { recordedAt?:string; versionStartsAt?:string; revision?:number;updatedAt?:string;supersedesRevision?:number;evidence?:MemoryEvidence[];subject?:string; id: string; kind: 'fact' | 'state' | 'hypothesis' | 'habit' | 'food'; text: string; startsAt: string; expiresAt: string | null; sourceIds: string[]; active: boolean; confirmed: boolean; stale: boolean; autoKey?:string; autoCategory?:'training'|'meal'|'preference'; autoManaged?:boolean; sourceRevisions?:{id:string;revision:number}[]; mealTemplate?:Ingredient[]; topicKey?:string;sourceMessageIds?:string[];policy?:{split?:TrainingPart[]};food?:FoodPreset };
export type ContextReceipt = {dayPolicy?:{version:string;timezone:string;journalStartHour:number;stepStartHour:number};stepPeriod?:{from:string;to:string;fromAt:string;untilAt:string};promptVersion:string;period?:{from:string;to:string;asOf:string;basis?:'journal'|'calendar';fromAt?:string;untilAt?:string};provided:{id:string;revision:number}[];cited:{id:string;revision:number}[];memories:{id:string;revision:number;text:string;kind:Memory['kind'];versionStartsAt?:string;startsAt:string;expiresAt:string|null}[]};
export type Message = { modelRun?:ModelRun; contextReceipt?:ContextReceipt; memoryWarnings?:string[]; memoryDependency?:{id:string;revision:number;text:string;kind:Memory['kind'];versionStartsAt?:string;startsAt:string;expiresAt:string|null}[]; id: string; role: 'user' | 'assistant'; text: string; createdAt: string; status: 'complete' | 'failed' | 'streaming'; sources: { id: string; revision: number }[]; provider: string; stale: boolean; error?: string;memoryReceipt?:{changed:{id:string;before:Memory|null;after:Memory}[];beforeGoals?:Settings['goals'];afterGoals?:Settings['goals'];undone?:boolean};trainingDraft?:string;energyDependency?:{from:string;to:string;hash:string};goalProposalId?:string };
export type Food = { id: number; description: string; zh?: string; kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; source: string };
export type Settings = { provider: Provider; chatgptModel: string; geminiModel: string; deepseekModel: string; deepseekBudget: number; deepseekUnlimited?:boolean; deepseekInputPrice: number; deepseekOutputPrice: number; inbox: string; goals: { goal: string; kcal: number | null; protein: number | null; training: string }; timezone: string };
export type Connection = { connected: boolean; sharing: boolean; email?: string; name?: string; hasDeepSeek: boolean; hasGemini: boolean; models: string[]; geminiModels?: string[]; error?: string };
export type TodaySummary={
  date:string;timezone:string;rest:boolean;completed:{id:string;part:TrainingPart|'cardio'}|null;
  next:TrainingPart|null;uncertainTrainingId:string|null;
  reference:{id:string;date:string;exercise:string;kg:number;sets:number;reps:number;basis:string}|null;
  protein:{target:number|null;logged:Range|null;meals:number;pending:number;pendingId:string|null};
  weight:{latest:{id:string;date:string;kg:number}|null;change:number|null};
};
export type EnergyOverview={
  date:string;today:string;stepDate:string;estimatedSwim?:boolean;
  days:{date:string;intake:Range|null;expenditure:Range|null;mealComplete:boolean}[];
  balance:Range|null;balanceState:DailyEnergyEstimate['balanceState'];activityComplete:boolean;
  steps:{date:string;count:number|null;scope?:WalkingEstimate['scope'];coverage?:WalkingEstimate['coverage'];conflict:boolean}[];
  calibration?:EnergyCalibrationCheck;
};
export type Snapshot = { records: HealthRecord[]; memories: Memory[]; messages: Message[]; settings: Settings; connection: Connection; sync: { imported: number; pending: number; errors: string[]; at?: string; items?:SyncItem[];queued?:number }; usage: { month: string; inputTokens: number; outputTokens: number; cost: number; uncertain: boolean }; vault: string; version: string; summary?:OverviewSummary;migration?:DayMigrationReport;conversationStart?:string;coachProfile?:CoachProfile;exerciseAliases?:{raw:string;name:string}[];exerciseRules?:ExerciseRules; foodCandidates?:FoodCandidate[];commonDishes?:CommonDish[] };
export type Envelope = { version: 1; id: string; kind: RecordKind; occurredAt: string; timezone: string; text: string; body?: BodyMeasurement; attachments?: { name: string; mime?: string; path?: string; base64?: string; sha256?: string }[]; imageBase64?: string; textBase64?:string; dateLocked?:boolean };
export type Bridge = { invoke<T = unknown>(action: string, payload?: unknown): Promise<T>; onEvent(callback: (event: { type: string; [key: string]: unknown }) => void): () => void };
declare global { interface Window { health: Bridge } }

export type CoachProfile={profile:string;trainingRules:string;feedbackRules:string;weeklyRules:string;originalText:string;reportedAt:string};
export type MemoryChange={operation:'upsert'|'deactivate'|'set_goal';key:string;subject?:string;text?:string;kind?:'fact'|'state'|'hypothesis'|'food';expiresAt?:string|null;evidenceQuote:string;targetId?:string;split?:TrainingPart[];food?:FoodPreset};

export type ActivityLevel='seated'|'walking'|'physical';
export type EnergyGoal='maintain'|'lose'|'gain';
export type EnergyBaselineAnchor={modelVersion:string;capturedAt:string;references:Record<ActivityLevel,StepReference>;factors:Record<ActivityLevel,Range>;dayEvidence?:{date:string;hash:string}[]};
export type EnergyCalibration={offsetKcal:number;from:string;to:string;windowDays:number;validDays:number;weightStartKg:number;weightEndKg:number;weightDeltaKg:number;avgIntakeKcal:number;avgFormulaKcal:number;impliedExpenditureKcal:number;appliedAt:string};
export type EnergyCalibrationCheck={sampleDays?:{date:string;excluded?:string;note?:string}[];eligible:boolean;from:string;to:string;windowDays:number;validDays:number;requiredDays:number;weeklyWeightDays:number[];reasons:string[];weightStartKg:number|null;weightEndKg:number|null;weightDeltaKg:number|null;avgIntakeKcal:number|null;avgFormulaKcal:number|null;impliedMaintenanceKcal:number|null;formulaMaintenanceKcal:number|null;suggestedOffsetKcal:number|null;activeCalibration:EnergyCalibration|null;conclusion:string};
export type EnergyProfile={id:string;createdAt:string;effectiveDate:string;age:number;heightCm:number;sex:'male'|'female';activity:ActivityLevel;strengthMinutes:Range;strengthPerWeek:number;runMinutes:number;runPerWeek:number;runPace:number;generalAdult:boolean;usualSteps?:number;strideCm?:number;baselineAnchor?:EnergyBaselineAnchor;calibration?:EnergyCalibration};
export type EnergyTarget={id:string;createdAt:string;effectiveDate:string;mode:EnergyGoal;kcal:number;protein:number|null;origin:'manual'|'initial'|'adjustment';proposalId?:string;undoneAt?:string;cleared?:boolean};
export type DailyEnergyInput={autoCoverage?:boolean;dayPolicy?:string;stepSources?:{id:string;revision:number}[];reviewReasons?:string[];date:string;timezone:string;activity?:ActivityLevel;steps?:number;stepsScope?:'all'|'nonTraining';stepCoverage?:'full'|'partial';walkingKm?:number;stepSourceId?:string;excludedWorkoutIds?:string[];distinctWorkoutPairs?:[string,string][];mealComplete:boolean;activityComplete:boolean;mealSources:{id:string;revision:number}[];activitySources:{id:string;revision:number}[];updatedAt:string};
export type EnergyWorkout={activity?:RunEntry['activity'];gross?:Range;recordId:string;revision:number;kind:'strength'|'run';minutes:Range;met:Range|null;method?:'app-active'|'app-total'|'met'|'acsm-walking';extra:Range;basis:string;assumed:boolean;comparison?:{app:{method:'app-active'|'app-total'|'app-unknown';reportedKcal:number;extra:Range|null};formula:Range|null;selected:'app'|'formula'}};
export type StepReference={method:'manual'|'history'|'assumed';steps:Range;dates:string[];sources:{id:string;revision:number}[]};
export type StepDeduction={range?:Range;distanceKm?:number;strideCm?:Range;recordId:string;revision:number;steps:number;method:'reported'|'cadence'|'distance';cadence?:number;minutes?:number};
export type WalkingEstimate={nonTrainingStepRange?:Range;pending?:'reference'|'overlap'|'partial'|'data';steps?:number;nonTrainingSteps?:number;referenceSteps?:number;reference?:StepReference;deductions?:StepDeduction[];scope?:'all'|'nonTraining';distanceKm?:Range;correction:Range|null;source?:{id:string;revision:number};coverage:'full'|'partial';basis:string};
export type ActivityDuplicate={recordId:string;duplicateOf:string;exact:boolean};
export type DailyEnergyEstimate={coverageGap?:string;date:string;timezone:string;modelVersion:string;profileId?:string;weight?:{id:string;revision:number;kg:number;date:string};resting:number|null;baseline:Range|null;dailyBaseline:Range|null;formulaExpenditure?:Range|null;calibrationOffset?:number;expenditure:Range|null;workouts:EnergyWorkout[];walking:WalkingEstimate|null;duplicates:ActivityDuplicate[];intake:{kcal:Range|null;protein:Range|null;meals:number;estimated:number;complete:boolean};mealConfirmed:boolean;activityConfirmed:boolean;activityComplete:boolean;balance:Range|null;balanceState:'deficit'|'surplus'|'uncertain'|'incomplete';target:EnergyTarget|null;targetDifference:Range|null;proteinDifference:Range|null;sources:{id:string;revision:number}[];assumptions:string[];missing:string[]};
export type GoalProposal={id:string;createdAt:string;messageId:string;kcal:number;reason:string;from:string;to:string;sourceHash:string;targetId:string;status:'pending'|'applied'|'undone';appliedTargetId?:string};
export type EnergyReview={from:string;to:string;eligible:boolean;reasons:string[];completeDays:number;weeklyWeights:{from:string;days:number;median:number|null}[];target:EnergyTarget|null};
export type EnergyTrendWeek={from:string;to:string;weightDays:number;weightMedian:number|null;mealCompleteDays:number;activityCompleteDays:number;intakeMean:Range|null;intakeDays:number;activitySources:string[]};
export type EnergyView={sourceLabels?:Record<string,string>;stepToday?:string;stepReports?:HealthRecord[];today:string;currentTarget:EnergyTarget|null;selected:DailyEnergyEstimate;days:DailyEnergyEstimate[];profiles:EnergyProfile[];targets:EnergyTarget[];dayInput:DailyEnergyInput|null;initialSuggestion:{kcal:number;protein:number|null;maintenance:Range;weightId:string}|null;review:EnergyReview;calibration?:EnergyCalibrationCheck;proposals:(GoalProposal&{stale:boolean})[];sourceHash:string;suggestedUsualSteps?:number;trendWeeks?:EnergyTrendWeek[]};

export type DayMigrationReport={movedTotal?:number;version:string;at:string;moved:{id:string;from:string;to:string}[];reviewDays:{date:string;reasons:string[]}[]};
export type OverviewSummary={needsInfoId?:string;uncertainId?:string;total:number;pending:number;needsInfo:number;uncertain:number;latestWeight?:{id:string;time:string;weightKg?:number};week:{date:string;day:number;weekday:string;count:number}[]};
export type RecordPage={items:HealthRecord[];next?:{time:number;id:string};total:number};
export type MessagePage={items:Message[];before?:number};
export type SyncItem={file:string;state:'waiting'|'imported'|'failed';attempts:number;lastAttempt:string;error?:string;nextAttempt?:string};
