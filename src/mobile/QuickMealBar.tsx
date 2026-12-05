import { useCallback } from 'react';
import { commonDishesFromRecords } from '../shared/dishes';
import { buildQuickMealOptions } from '../shared/quick-meals';
import { useQuickMeal } from '../ui/QuickMealPicker';
import { healthRecord, loadCatalog } from './analysis';
import type { PhoneJournalModel } from './journal';

export function usePhoneQuickMeal(enabled: boolean, model: PhoneJournalModel) {
  const load = useCallback(async () => {
    const [catalog, library, rows] = await Promise.all([loadCatalog(), model.library(), model.rows()]);
    const records = rows.filter(row => row.record.kind === 'meal').map(row => healthRecord(row.record));
    const dishes = library?.dishes ?? commonDishesFromRecords(records, []);
    const options = buildQuickMealOptions({ dishes, records, catalog });
    return { options, catalog };
  }, [model]);
  return useQuickMeal(enabled, load);
}
