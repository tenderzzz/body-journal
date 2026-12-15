import { EnergyReader } from '../shared/energy-reader';
import { buildDailyInsights } from '../shared/daily-insights';
import { EMPTY_RULES } from '../shared/exercises';
import { journalDay, calendarDay } from '../shared/dates';
import type { PhoneInsights } from '../shared/phone-insights';
import type { PersonalLibrary } from '../shared/personal-library';
import { healthRecord } from './analysis';
import type { PhoneIdentity, Row } from './journal';

export function localInsights(
  rows: Row[],
  lib: Pick<PersonalLibrary, 'timezone' | 'energy' | 'rules'> | null,
  cache: PhoneInsights | null,
  id: PhoneIdentity,
  now = new Date(),
): PhoneInsights | null {
  const { incomplete = false, invalidatedDays: invalidated = [] } = id;
  if (cache && cache.manifest.archive !== (id.archive ?? id.device)) cache = null;
  if (!lib && !invalidated.length && !rows.some((r) => r.record.detail || r.record.deleted || (r.replica?.ops.length ?? 0) > 1)) return cache;
  const partial = !lib || incomplete;
  const zone =
    lib?.timezone ?? cache?.manifest.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const records = rows.map((r) => healthRecord(r.record)).filter((r) => !r.deleted);
  class PhoneEnergy extends EnergyReader {
    profiles() {
      return lib?.energy.profiles ?? [];
    }
    targets() {
      return lib?.energy.targets ?? [];
    }
    days() {
      return lib?.energy.days ?? [];
    }
  }
  const energy = new PhoneEnergy(
    () => records,
    () => zone,
  );
  const read = energy.read();
  const built = buildDailyInsights(energy, lib?.rules ?? EMPTY_RULES, now, read);
  const local = [...built.months.values()].flat();
  // A complete local history is authoritative, including dates that no longer exist.
  const days = new Map(partial ? cache?.days.map((d) => [d.date, d]) : []);
  if (partial && days.size) {
    const invalidate = (at: string) => {
      days.delete(journalDay(at, zone));
      days.delete(calendarDay(at, zone));
    };
    for (const date of invalidated) days.delete(date);
    for (const {record, replica} of rows) {
      if (!record.detail && !record.deleted && (replica?.ops.length ?? 0) <= 1) continue;
      invalidate(record.occurredAt);
      for (const op of replica?.ops ?? []) invalidate(op.record.occurredAt);
    }
  }
  const swims: NonNullable<PhoneInsights['swims']> = {};
  for (const day of local) {
    if (days.has(day.date)) continue;
    days.set(day.date, day);
    const items = read.estimates.get(day.date)?.workouts.filter(w => w.activity === 'swimming');
    if (items?.length) swims[day.date] = items.map(({recordId, basis, extra, assumed}) => ({recordId, basis, extra, assumed}));
  }
  return {
    local: true,
    swims,
    sampleDays: partial ? undefined : built.sampleDays,
    partial: partial && !!cache,
    manifest: {
      version: 1,
      archive: id.archive ?? id.device,
      device: id.device,
      timezone: zone,
      today: built.today,
      civilToday: built.civilToday,
      updated: now.toISOString(),
      months: {},
      calibration: partial ? undefined : built.calibration,
    },
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
