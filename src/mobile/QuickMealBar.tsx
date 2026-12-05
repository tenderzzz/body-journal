import { useCallback } from 'react';
import { commonDishesFromRecords } from '../shared/dishes';
import { buildQuickMealOptions } from '../shared/quick-meals';
import { useQuickMeal } from '../ui/QuickMealPicker';
import { healthRecord, loadCatalog } from './analysis';
import type { PhoneJournalModel } from './journal';

export function usePhoneQuickMeal(enabled: boolean, model: PhoneJournalModel) {
  const load = useCallback(async () => {
    const [catalog, library, memories, rows] = await Promise.all([
      loadCatalog(), model.library(), model.mergedFoodMemories(), model.rows(),
    ]);
    const records = rows.filter(r => r.record.kind === 'meal').map(r => healthRecord(r.record));
    const derived = commonDishesFromRecords(records, library?.definitions ?? [], library?.timezone);
    const dishes = new Map((library?.dishes ?? []).map(dish => [dish.id, dish]));
    for (const dish of derived) {
      const saved = dishes.get(dish.id);
      if (!saved) dishes.set(dish.id, dish);
      else {
        const latest = Date.parse(dish.latestAt) >= Date.parse(saved.latestAt) ? dish : saved;
        dishes.set(dish.id, { ...latest, active: saved.active, recordIds: [...new Set([...saved.recordIds, ...dish.recordIds])] });
      }
    }
    const options = buildQuickMealOptions({ dishes: [...dishes.values()], memories, records, catalog });
    return { options, catalog };
  }, [model]);
  return useQuickMeal(enabled, load);
}
