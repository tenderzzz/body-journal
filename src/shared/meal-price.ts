import type { Ingredient } from './types';
import { ingredientAmount, countUsesMass } from './food';

export type PriceWeight = {
  grams?: number;
  total?: number;
  extras?: number;
  unitPrice?: number;
  unitGrams?: number;
  note: string;
};
const money = '\\d{1,5}(?:\\.\\d{1,2})?';

const weight = '(公斤|千克|kg|斤|两|(?:100|500)\\s*(?:克|g)|克|g)';
const priceText = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/人民币|rmb/gi, '')
    .replace(/(\d)\s+(?=\d)/g, '$1,')
    .replace(/\s/g, '')
    .toLowerCase();
const extraName =
  '(?:白?米饭|饭钱|打包(?:费|盒)?|包装(?:费|盒)?|餐盒(?:费)?|锅底(?:费)?|底料(?:费)?|小料(?:费)?|调料(?:费)?|配送费|服务费|加工费|餐具(?:费)?|饮料|饮品|汤底(?:费)?)';
const unknown = (reason: string): PriceWeight => ({ note: reason + '，保留原分量估算。' });

// Read amounts only from the user's text. No model-generated price, discount or
// allocation can create a weighing. Money is handled in fen until final division.
export function priceWeight(raw: string): PriceWeight | undefined {
  let text = priceText(raw);
  const rates: { value: number; unit: string }[] = [];
  const capture = (x: string, u: string) => {
    rates.push({ value: Math.round(+x * 100), unit: u });
    return ' ';
  };
  text = text
    .replace(new RegExp('(?:¥)?(' + money + ')(?:元|块钱?|¥)?/' + weight, 'g'), (_, x, u) => capture(x, u))
    .replace(
      new RegExp('(?:每|/|一)' + weight + '(?:单价|价格|售价|￥|¥|[:=])?(' + money + ')(?:元|块钱?)?', 'g'),
      (_, u, x) => capture(x, u),
    )
    .replace(new RegExp('(?:¥)?(' + money + ')(?:元|块钱?|¥)(?:每|一)' + weight, 'g'), (_, x, u) =>
      capture(x, u),
    );
  if (!rates.length) return;
  if (
    rates.length !== 1 ||
    /折扣|满减|优惠|红包|折后|打折|实付.{0,8}券|减免|不同价|分开称|第二份半价/.test(text)
  )
    return unknown('存在多个单价或优惠，计价范围不明确');
  const rate = rates[0];
  const unitGrams =
    rate.unit === '斤'
      ? 500
      : rate.unit === '两'
        ? 50
        : /公斤|千克|kg/.test(rate.unit)
          ? 1000
          : rate.unit.startsWith('100')
            ? 100
            : rate.unit.startsWith('500')
              ? 500
              : 1;
  const fees: { fen: number; outside: boolean }[] = [];
  const rest = text.replace(
    new RegExp(
      '((?:另付|另计|另收|另买|另外|不含|不包括|额外|包含|含|包括)?)(?:' +
        extraName +
        ')(?:另计|另收|共|收|花了|:|为)?(?:¥)?(' +
        money +
        ')(?:元|块钱?)',
      'g',
    ),
    (whole, prefix, x) => {
      fees.push({
        fen: Math.round(+x * 100),
        outside: /^另|^不|^额外/.test(prefix) || /另计|另收/.test(whole),
      });
      return ' ';
    },
  );
  const totals = [
    ...rest.matchAll(
      new RegExp(
        '(?:¥(' +
          money +
          ')(?:元)?|(' +
          money +
          ')(?:元|块钱)|(?:总价|合计|共计|一共|实付|共|花了|金额|总共|结账|价格)[:=]?(' +
          money +
          ')(?:块(?=[,。；;) ]|$)|(?=[,。；;) (]|$)))',
        'g',
      ),
    ),
  ];
  if (!totals.length) return unknown('只有单价，缺少计价金额');
  if (
    totals.length > 1 ||
    /另[加收计买付]|另外|含(?!油)|加收|套餐|打包费|餐盒费|配送费|底料费|加工费|锅底费|不包|额外收费|称后|带盒称/.test(
      rest.replace(/(?:含|包括)\s*(?=[,。)；;]|$)/g, ''),
    )
  )
    return unknown('附加费用或多笔金额无法区分');
  const total = Math.round(Number(totals[0][1] ?? totals[0][2] ?? totals[0][3]) * 100);
  const extras = fees.reduce((n, f) => n + (f.outside ? 0 : f.fen), 0);
  if (total <= extras || rate.value <= 0) return unknown('金额或单价异常');
  const grams = Math.round(((total - extras) * unitGrams) / rate.value);
  if (grams < 2 || grams > 10000) return unknown('推算重量超出单餐范围');
  const formula =
    (extras ? '（' + total / 100 + ' − ' + extras / 100 + '）' : String(total / 100)) +
    ' ÷ ' +
    rate.value / 100 +
    ' × ' +
    unitGrams;
  return {
    grams,
    total: total / 100,
    extras: extras / 100,
    unitPrice: rate.value / 100,
    unitGrams,
    note: '计价重量约 ' + grams + ' g，按 ' + formula + ' 计算。未注明的附加费用无法扣除。',
  };
}

export function matchPriceWeight(text: string, ingredients: Ingredient[], apply: boolean) {
  const price = priceWeight(text);
  if (!price) return { items: ingredients, notes: [] as string[] };
  const notes = [price.note];
  const grams = price.grams;
  const stop = (reason: string) => ({ items: ingredients, notes: [...notes, reason] });
  if (!grams || !apply) return { items: ingredients, notes };
  const active = ingredients.filter((i) => !i.excludedFromTotal);
  const separate = (i: Ingredient) =>
    i.priceScope === 'separate' ||
    i.role === 'added_fat' ||
    /烹调油|食用油|锅底|底料|调味|蘸料|酱汁|餐盒|包装费|饮料|汽水|可乐|奶茶|咖啡|白?米饭/.test(i.name);
  const candidates = active.filter((i) => !separate(i));
  const tagged = candidates.filter((i) => i.priceScope === 'included');
  const group = tagged.length ? tagged : candidates;
  const bySelection = /香锅|麻辣烫|冒菜|称菜|自选菜|按斤|称重/.test(text);
  if (
    !group.length ||
    (!tagged.length && candidates.length > 1 && !bySelection) ||
    (tagged.length && tagged.length !== candidates.length)
  )
    return stop('计价食材范围不完整，未按价格改动。');
  if (
    group.some((i) => i.foodState === 'cooked' && !/熟重计价|按熟重|熟食称重/.test(text)) &&
    (bySelection || /生重|生料|下锅前/.test(text))
  )
    return stop('选菜重量与熟重不能直接换算，已保留熟重估算。');
  if (
    group.some((i) => /带骨|带皮计价|去皮|果肉|净肉|可食部|含骨|剥壳|去壳/.test(i.name + i.assumption)) ||
    /连皮|毛重|带骨|带壳|带皮|香蕉|西瓜|榴莲|柚子/.test(text)
  )
    return stop('购买重量和可食重量不同，已分开处理。');
  const rows = group.map((i) => {
    const a = ingredientAmount(i);
    const m = a.unit === 'g' ? a : a.unit === 'serving' && countUsesMass(i) ? i.grams : undefined;
    return {
      i,
      m,
      fixed:
        i.userCorrected ||
        i.portionSource === 'measured' ||
        (i.portionSource === 'reported' && a.unit === 'g'),
    };
  });
  if (rows.some((x) => !x.m || x.m.low <= 0)) return stop('有食材缺少质量依据，未按价格分摊。');
  let fixed = 0,
    variable = 0;
  for (const x of rows) {
    const mid = (x.m!.low + x.m!.high) / 2;
    if (x.fixed) fixed += mid;
    else variable += mid;
  }
  if (!variable || fixed >= grams)
    return Math.abs(grams - fixed - variable) > 10
      ? stop('计价重量与已确认用量不符，请核对计价范围。')
      : { items: ingredients, notes };
  const factor = (grams - fixed) / variable;
  if (factor < 0.5 || factor > 2) return stop('计价重量与食材估计差异很大，请核对单价和另收费项目。');
  const scaled = new Map<Ingredient, Ingredient>();
  const round = (n: number) => Math.round(n * 10) / 10;
  for (const { i, m, fixed } of rows) {
    if (fixed) continue;
    const mass =
      group.length === 1
        ? { low: grams, high: grams }
        : { low: round(m!.low * factor), high: round(m!.high * factor) };
    if (mass.low <= 0 || mass.high > 10000) return stop('分配后重量异常，已保留原估算。');
    const amount = ingredientAmount(i);
    // Keep per-piece counts and the eaten fraction. Scale only the gross amount.
    scaled.set(i, {
      ...i,
      grams: mass,
      ...(amount.unit === 'g' ? { amount: { ...mass, unit: 'g' as const } } : {}),
      portionSource: 'estimated',
      portionEvidence: price.note,
      assumption: ('依据计价重量分配，原估 ' + m!.low + '–' + m!.high + ' g。' + i.assumption).slice(0, 600),
    });
  }
  notes.push(
    '已按价格校对' +
      group
        .map((i) => i.name)
        .join('、')
        .slice(0, 320) +
      '，保留食用比例。',
  );
  return { items: ingredients.map((i) => scaled.get(i) ?? i), notes };
}
