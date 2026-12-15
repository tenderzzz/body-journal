import { useCallback } from 'react';
import { commonDishesFromRecords } from '../shared/dishes';
import { buildQuickMealOptions } from '../shared/quick-meals';
import { useQuickMeal } from '../ui/QuickMealPicker';
import { healthRecord, loadCatalog } from './analysis';
import type { PhoneJournalModel } from './journal';

export function usePhoneQuickMeal(enabled: boolean, model: PhoneJournalModel) {
  const load = useCallback(async () => {
    const [catalog, library, rows, memories] = await Promise.all([loadCatalog(), model.library(), model.rows(), model.mergedFoodMemories()]);
    const records = rows.filter(row => row.record.kind === 'meal').map(row => healthRecord(row.record));
    const local = commonDishesFromRecords(records,library?.definitions ?? [],library?.timezone);
    const dishes = [...new Map([...(library?.dishes ?? []),...local].map(d=>[d.id,d])).values()];
    const options = buildQuickMealOptions({ dishes, memories, records, catalog });
    return { options, catalog };
  }, [model]);
  return useQuickMeal(enabled, load);
}
