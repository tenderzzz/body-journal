import { SWIM_STROKE_LABELS } from './cardio';
import type { Range, RunEntry } from './types';

// 2024 Adult Compendium, water activities. Values describe moving time only.
// https://pacompendium.com/water-activities/ (18230–18270, 18310).
const strokes = {
  breaststroke: [5.3, 10.3], // 18265 / 18260
  freestyle: [5.8, 9.8],     // 18240 / 18230
  backstroke: [4.8, 9.5],    // 18255 / 18250
  butterfly: [13.8, 13.8],   // 18270, no separate recreational entry
} as const;

// Two editable scenarios (equal swim/rest time or three minutes swimming
// per minute of rest). These are product assumptions, not observed times.
const movingShare = { low: 0.5, high: 0.75 };
const number = (n: number) => Number(n.toFixed(2));
const span = (r: Range) => r.low === r.high ? String(number(r.low)) : `${number(r.low)}–${number(r.high)}`;

export function swimIntensity(effort = '') {
  if (/强度\s*[:：]?\s*(?:不大|不高|较低|低|小|一般|适中|中等|不算高|不太高)|低强度|中等强度|轻松|休闲|慢游|放松|非比赛|不激烈|非高强度|不算快|不快|\b(?:light|easy|slow|moderate|recreational)\b/i.test(effort)) return 'leisure';
  if (/高强度|大强度|强度\s*[:：]?\s*(?:很|较|偏)?[高大]|比赛|竞速|冲刺|全力|快速游|快游|\b(?:vigorous|fast|hard|competition|race)\b/i.test(effort)) return 'vigorous';
  return 'unknown';
}

/** Calculate a display-only estimate. Never populate the activity's reported minutes or kcal. */
export function swimmingEstimate(run: RunEntry) {
  if (run.activity !== 'swimming') return null;
  const { minutes: actual, elapsedMinutes: total, swimStroke: stroke } = run;
  if ([actual, total].some(n => n !== undefined && (!Number.isFinite(n) || n <= 0 || n > 1440))) return null;
  if (actual && total && actual > total) return null;
  if (!actual && !total) return null;
  const minutes = actual ? { low: actual, high: actual } :
    { low: total! * movingShare.low, high: total! * movingShare.high };
  const intensity = swimIntensity(run.effort);
  const fast = intensity === 'vigorous';
  const row = stroke && stroke !== 'mixed' ? strokes[stroke] : undefined;
  const value = row?.[fast ? 1 : 0];
  // For mixed or unspecified strokes, show a range of comparable entries.
  const met = value ? { low: value, high: value } :
    fast ? { low: 9.5, high: 10.3 } : { low: 4.8, high: 6 };
  const name = stroke ? SWIM_STROKE_LABELS[stroke] : '泳姿未注明';
  const mode = stroke === 'butterfly' ? '通用值' : fast ? '高强度' :
    intensity === 'unknown' ? '默认休闲档' : '休闲';
  const timing = actual ? `实际游动 ${span(minutes)} 分钟` :
    `总计 ${number(total!)} 分钟，暂按 ${movingShare.low * 100}%–${movingShare.high * 100}% 游动（${span(minutes)} 分钟）`;
  const basis = `${name} · ${mode} ${span(met)} MET · ${timing}`;
  return { met, minutes, basis, assumed: actual === undefined };
}
