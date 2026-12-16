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
    // Keep the published profile authoritative. Local records may update the
    // history of an existing dish without creating extra quick picks.
    const dishes = library?.dishes ?? commonDishesFromRecords(records, []);
    const options = buildQuickMealOptions({ dishes, memories, records, catalog });
    return { options, catalog };
  }, [model]);
  return useQuickMeal(enabled, load);
}
