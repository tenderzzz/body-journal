import type { FoodBasis, FoodUnit } from './types';

export const KJ_PER_KCAL = 4.184;

export function kjToKcal(kj: number): number {
  return Math.round((kj / KJ_PER_KCAL) * 10) / 10;
}

export function kcalToKj(kcal: number): number {
  return Math.round(kcal * KJ_PER_KCAL);
}

export type OcrObservation = {
  text: string;
  minX: number;
  topY: number;
  height: number;
};

export type ParsedNutritionLabel = {
  basis: FoodBasis;
  basisDetected: boolean;
  kcal: number | null;
  energyKj: number | null;
  energyOriginalText?: string;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  atwaterKcal: number | null;
  crossCheckWarning?: string;
  decimalRepairedWarning?: string;
  columnWarning?: string;
  lines: string[];
};

export function clusterOcrObservations(observations: OcrObservation[]): string[] {
  const clean = observations
    .map((o) => ({ ...o, text: o.text.replace(/\s+/g, ' ').trim() }))
    .filter((o) => o.text.length > 0)
    .sort((a, b) => a.topY - b.topY || a.minX - b.minX);

  const rows: { centerY: number; avgH: number; items: OcrObservation[] }[] = [];
  for (const obs of clean) {
    const h = obs.height > 0 ? obs.height : 0.025;
    let bestRow: (typeof rows)[number] | undefined;
    let bestDist = Infinity;
    for (const row of rows) {
      const threshold = Math.max(h, row.avgH) * 0.58;
      const dist = Math.abs(obs.topY - row.centerY);
      if (dist <= threshold && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }
    if (bestRow) {
      bestRow.items.push(obs);
      const n = bestRow.items.length;
      bestRow.centerY = bestRow.items.reduce((s, x) => s + x.topY, 0) / n;
      bestRow.avgH = bestRow.items.reduce((s, x) => s + (x.height > 0 ? x.height : 0.025), 0) / n;
    } else {
      rows.push({ centerY: obs.topY, avgH: h, items: [obs] });
    }
  }

  return rows
    .sort((a, b) => a.centerY - b.centerY)
    .map((r) =>
      r.items
        .sort((a, b) => a.minX - b.minX)
        .map((x) => x.text)
        .join(' '),
    );
}

function normalizeOcrLine(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[|｜丨]/g, ' ')
    .replace(/(\d)\s*[oO](\b|\s|g|克|ml|毫升|kJ|kj|千焦|%)/g, '$10$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectBasisAndColumn(lines: string[]): { basis: FoodBasis; preferredCol: number; unknown?: boolean } {
  for (const raw of lines) {
    const line = normalizeOcrLine(raw);
    const servingWithMass = line.match(
      /每\s*(?:1\s*)?(?:份|勺|袋|包|支|瓶|杯|片|块)\s*[（(]?\s*(?:约\s*)?(\d+(?:\.\d+)?)\s*(g|G|克|ml|mL|ML|毫升)\s*[)）]?/u,
    );
    const per100 = line.match(/每\s*100\s*(g|G|克|ml|mL|ML|毫升)/u);

    if (servingWithMass && per100) {
      const qty = Number(servingWithMass[1]);
      const unit: FoodUnit = /ml|毫升/iu.test(servingWithMass[2]) ? 'ml' : 'g';
      const servIdx = servingWithMass.index ?? 0;
      const p100Idx = per100.index ?? 0;
      if (qty > 0 && qty <= 5000) {
        return {
          basis: { quantity: qty, unit },
          preferredCol: servIdx <= p100Idx ? 0 : 1,
        };
      }
    }
    if (servingWithMass) {
      const qty = Number(servingWithMass[1]);
      const unit: FoodUnit = /ml|毫升/iu.test(servingWithMass[2]) ? 'ml' : 'g';
      if (qty > 0 && qty <= 5000) {
        return { basis: { quantity: qty, unit }, preferredCol: 0 };
      }
    }
    if (per100) {
      const unit: FoodUnit = /ml|毫升/iu.test(per100[1]) ? 'ml' : 'g';
      return { basis: { quantity: 100, unit }, preferredCol: 0 };
    }
    if (/每\s*(?:1\s*)?(?:份|勺|袋|包|支|瓶|片|粒)(?!\s*\d)/u.test(line) && /营养|项目|NRV/iu.test(line)) {
      return { basis: { quantity: 1, unit: 'serving' }, preferredCol: 0 };
    }
  }
  return { basis: { quantity: 100, unit: 'g' }, preferredCol: 0, unknown: true };
}

type RowNumbers = {
  values: { num: number; unit: string }[];
  nrvPercent: number | null;
};

function extractRowNumbers(afterLabel: string): RowNumbers {
  let text = afterLabel;
  let nrvPercent: number | null = null;

  // Strip NRV% percentages on the right so 12% is never misread as 12g
  const pctMatches = [...text.matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)];
  if (pctMatches.length > 0) {
    nrvPercent = Number(pctMatches[pctMatches.length - 1][1]);
    text = text.replace(/\d+(?:\.\d+)?\s*[%％]/g, ' ');
  }

  if (/未检出/u.test(text) && !/\d/.test(text)) {
    return { values: [{ num: 0, unit: '' }], nrvPercent: nrvPercent ?? 0 };
  }

  // Handle "< 0.5 g" or "≤ 0.5 g" -> 0
  text = text.replace(/[<＜≤]\s*0(?:\.\d+)?\s*(?:g|克|mg|毫克)?/giu, ' 0g ');

  const values: { num: number; unit: string }[] = [];
  const tokenRe = /(\d+(?:\.\d+)?)\s*(kJ|kj|KJ|千焦|焦耳|kcal|KCAL|千卡|大卡|Cal|cal|mg|毫克|g|G|克|ml|mL|毫升)?/gu;
  for (const m of text.matchAll(tokenRe)) {
    const num = Number(m[1]);
    const unit = (m[2] ?? '').trim();
    if (!Number.isFinite(num)) continue;
    values.push({ num, unit });
  }
  return { values, nrvPercent };
}

function maybeRepairDecimal(
  val: number,
  nrvPercent: number | null,
  nrvRefGrams: number,
  isPer100: boolean,
): { value: number; repaired: boolean } {
  if (val <= 0) return { value: 0, repaired: false };
  if (isPer100 && val > 100 && val <= 999) {
    const tenth = Math.round((val / 10) * 10) / 10;
    if (tenth <= 100) return { value: tenth, repaired: true };
  }
  if (nrvPercent !== null && nrvPercent > 0 && val >= 10) {
    const impliedPct = (val / nrvRefGrams) * 100;
    const tenthPct = ((val / 10) / nrvRefGrams) * 100;
    if (Math.abs(impliedPct - nrvPercent) > 30 && Math.abs(tenthPct - nrvPercent) <= 3.5) {
      return { value: Math.round((val / 10) * 10) / 10, repaired: true };
    }
  }
  return { value: Math.round(val * 10) / 10, repaired: false };
}

export function parseNutritionLabel(input: {
  observations?: OcrObservation[];
  lines?: string[];
  rawText?: string;
}): ParsedNutritionLabel {
  const rawLines = input.observations?.length
    ? clusterOcrObservations(input.observations)
    : input.lines?.length
      ? input.lines
      : (input.rawText ?? '').split(/\r?\n/);

  const lines = rawLines.map(normalizeOcrLine).filter(Boolean);
  // Keep the header geometry even when OCR splits it across adjacent lines.
  const headers = lines.filter(line=>/每\s*(?:100\s*(?:g|克|ml|毫升)|(?:1\s*)?(?:份|勺|袋|包|支|瓶|杯|片|粒|块))/iu.test(line));
  const header=headers.join(' ');
  const { basis, preferredCol, unknown } = detectBasisAndColumn([header,...lines]);
  const columnCount=(header.match(/每\s*(?:100\s*(?:g|克|ml|毫升)|(?:1\s*)?(?:份|勺|袋|包|支|瓶|杯|片|粒|块))/giu)??[]).length;
  const dual=columnCount>=2;
  const compatible=columnCount===2 && /每\s*100\s*(?:g|克|ml|毫升)/iu.test(header)
    && /每\s*(?:1\s*)?(?:份|勺|袋|包|支|瓶|杯|片|块)\s*\(?\s*(?:约\s*)?\d+(?:\.\d+)?\s*(?:g|克|ml|毫升)/iu.test(header)
    && !(/每\s*100\s*(?:ml|毫升)/iu.test(header) !== (basis.unit==='ml'));
  let ambiguous=dual&&!compatible;
  const isPer100 = !unknown && (basis.unit === 'g' || basis.unit === 'ml') && basis.quantity === 100;

  let rawEnergy: { num: number; unit: string; nrvPercent: number | null } | null = null;
  let protein: number | null = null;
  let fat: number | null = null;
  let carbs: number | null = null;
  const repairedFields: string[] = [];

  const pickCol = (arr: {num:number; unit:string}[]) => {
    // Never fall back to another column. A whole missing column can pass the
    // 4/4/9 check because all four numbers are wrong by the same factor.
    if (dual) {
      const per = arr[preferredCol], hundred = arr[1-preferredCol];
      const norm = (u:string)=> /^(?:g|克)$/iu.test(u)?'g': /^(?:kj|千焦)$/iu.test(u)?'kj':u.toLowerCase();
      if(!compatible || arr.length!==2 || !per || !hundred || !per.unit ||
        norm(hundred.unit)!==norm(per.unit) ||
        Math.abs(per.num-hundred.num*basis.quantity/100)>Math.max(.2,per.num*.08)) {
        ambiguous=true;
        return;
      }
    } else if(arr.length>1){
      // Permit an equivalent kJ/kcal pair in a single energy cell.
      const kj=arr.find(x=>/^(?:kj|千焦)$/iu.test(x.unit));
      const kcal=arr.find(x=>/^(?:kcal|千卡|大卡)$/iu.test(x.unit));
      if(arr.length===2&&kj&&kcal&&Math.abs(kjToKcal(kj.num)-kcal.num)<2)return kj;
      ambiguous=true;
      return;
    }
    return arr[preferredCol];
  };

  const afterName = '(?=\\s|[:：(/（\\d<＜≤未]|$)';
  const energyRe = new RegExp(`^(?:营养成分\\s*)?(?:能量|热量|Energy|Calories)${afterName}(.*)$`, 'iu');
  const proteinRe = new RegExp(`^(?:蛋白质|Protein)${afterName}(.*)$`, 'iu');
  const fatRe = new RegExp(`^(?:总?脂肪|Total\\s*Fat|Fat)${afterName}(.*)$`, 'iu');
  const carbsRe = new RegExp(`^(?:总?碳水化合物|碳水|Total\\s*Carbohydrate|Carbohydrate)${afterName}(.*)$`, 'iu');

  for (const line of lines) {
    if (rawEnergy === null) {
      const m = line.match(energyRe);
      if (m) {
        const extracted = extractRowNumbers(m[1]);
        const chosen = pickCol(extracted.values);
        if (chosen) {
          rawEnergy = { ...chosen, nrvPercent: extracted.nrvPercent };
        }
        continue;
      }
    }

    if (protein === null && !/胶原蛋白/u.test(line)) {
      const m = line.match(proteinRe);
      if (m) {
        const extracted = extractRowNumbers(m[1]);
        const chosen = pickCol(extracted.values);
        if (chosen && !/mg|毫克/iu.test(chosen.unit)) {
          const rep = maybeRepairDecimal(chosen.num, dual ? null : extracted.nrvPercent, 60, isPer100);
          protein = rep.value;
          if (rep.repaired) repairedFields.push('蛋白质');
        }
        continue;
      }
    }

    if (
      fat === null &&
      !/饱和|反式|单不饱和|多不饱和|Saturated|Trans/iu.test(line)
    ) {
      const m = line.match(fatRe);
      if (m) {
        const extracted = extractRowNumbers(m[1]);
        const chosen = pickCol(extracted.values);
        if (chosen && !/mg|毫克/iu.test(chosen.unit)) {
          const rep = maybeRepairDecimal(chosen.num, dual ? null : extracted.nrvPercent, 60, isPer100);
          fat = rep.value;
          if (rep.repaired) repairedFields.push('脂肪');
        }
        continue;
      }
    }

    if (
      carbs === null &&
      !/膳食纤维|低聚|赤藓糖醇|Fiber|Sugars/iu.test(line)
    ) {
      const m = line.match(carbsRe);
      if (m) {
        const extracted = extractRowNumbers(m[1]);
        const chosen = pickCol(extracted.values);
        if (chosen && !/mg|毫克/iu.test(chosen.unit)) {
          const rep = maybeRepairDecimal(chosen.num, dual ? null : extracted.nrvPercent, 300, isPer100);
          carbs = rep.value;
          if (rep.repaired) repairedFields.push('碳水化合物');
        }
        continue;
      }
    }
  }

  const hasAllMacros = protein !== null && carbs !== null && fat !== null;
  const atwaterKcal =
    protein !== null || carbs !== null || fat !== null
      ? Math.round(((protein ?? 0) * 4 + (carbs ?? 0) * 4 + (fat ?? 0) * 9) * 10) / 10
      : null;

  let kcal: number | null = null;
  let energyKj: number | null = null;
  let energyOriginalText: string | undefined;

  if (rawEnergy !== null) {
    const { num, unit, nrvPercent } = rawEnergy;
    const explicitKj = /^(?:kj|千焦|焦耳)$/iu.test(unit);
    const explicitKcal = /^(?:kcal|千卡|大卡|cal)$/iu.test(unit);

    if (explicitKj) {
      energyKj = num;
      kcal = kjToKcal(num);
      energyOriginalText = `识别原文：${num} kJ → 约 ${kcal} kcal`;
    } else if (explicitKcal) {
      kcal = Math.round(num * 10) / 10;
      energyOriginalText = `识别原文：${kcal} kcal`;
    } else {
      // Unit omitted or blurred in OCR: infer kJ vs kcal via GB 28050 NRV (8400 kJ) and Atwater sum
      const nrvImpliesKj =
        nrvPercent !== null && nrvPercent > 0 && Math.abs(num / nrvPercent - 84) < 22;
      const atwaterImpliesKj =
        atwaterKcal !== null &&
        atwaterKcal >= 15 &&
        num / atwaterKcal >= 3.2 &&
        num / atwaterKcal <= 5.3;
      const per100TooHighForKcal = isPer100 && num > 900 && num <= 4000;

      if (nrvImpliesKj || atwaterImpliesKj || per100TooHighForKcal) {
        energyKj = num;
        kcal = kjToKcal(num);
        energyOriginalText = `识别原文：${num} kJ → 约 ${kcal} kcal`;
      } else {
        kcal = Math.round(num * 10) / 10;
      }
    }
  }

  let crossCheckWarning: string | undefined;
  if (kcal !== null && hasAllMacros && atwaterKcal !== null) {
    const diff = Math.abs(kcal - atwaterKcal);
    if (diff > Math.max(25, kcal * 0.18)) {
      crossCheckWarning = `三大营养素折算热量约 ${atwaterKcal} kcal（4×蛋白质 + 4×碳水 + 9×脂肪），与识别能量 ${kcal} kcal 相差 ${Math.round(diff)} kcal，请瞄一眼是否有数字识别偏差。`;
    }
  }

  const decimalRepairedWarning = repairedFields.length
    ? `已根据营养参考值自动补正「${repairedFields.join('、')}」的小数点，请顺手核对。`
    : undefined;

  return {
    basis,
    basisDetected: !unknown && (!dual||compatible),
    columnWarning: ambiguous ? "表格有缺列或数量不一致。已留空可疑项，请按同一列补全。" : undefined,
    kcal,
    energyKj,
    energyOriginalText,
    protein,
    carbs,
    fat,
    atwaterKcal,
    crossCheckWarning,
    decimalRepairedWarning,
    lines,
  };
}
