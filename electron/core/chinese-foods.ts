// FDC SR Legacy IDs refer only to raw ingredients / specified preparations.
// These ranks help recall. They do not turn restaurant names into exact matches.
const hints: [RegExp, number[]][] = [
  [/(?:干|生)(?:重)?荞麦面|荞麦面.{0,2}(?:干|生)/, [168906]],
  [/荞麦面|荞麦冷面|荞麦挂面/, [168907, 168906]],
  [/白米饭|米饭|大米饭|白饭|熟米|盖浇饭|盖饭|拌饭/, [168878, 168932, 168882]],
  [/生米|大米干重/, [168881]],
  [/米线|米粉|河粉/, [168914, 169742]],
  [/鸡蛋面/, [168919]],
  [/无糖豆[浆奶]|豆[浆奶].{0,3}(?:无糖|不加糖)|不加糖豆浆/, [175215, 173768]],
  [/豆[浆奶]/, [172446, 175215]],
  [/冻豆腐/, [172450, 172475]],
  [/油豆腐|炸豆腐/, [172451]],
  [/豆腐/, [172476, 172475]],
  [/低脂酸奶/, [170886]],
  [/酸奶/, [171284, 170886]],
  [/全脂牛奶|纯牛奶/, [171265]],
  [/鹌鹑蛋/, [172191]],
  [/炒[鸡]?蛋/, [172187]],
  [/煎[鸡]?蛋|荷包蛋/, [173423]],
  [/水煮蛋|水煮鸡蛋|煮鸡蛋|熟鸡蛋|白煮蛋|溏心蛋|茶叶蛋/, [173424]],
  [/鸡蛋(?!面)/, [171287, 173424, 173423]],
  [/鸡腿肉|鸡腿排|烤鸡腿/, [172388, 172385]],
  [/煎鸡|炸鸡排|鸡排|鸡柳/, [171078, 171477]],
  [/鸡胸|鸡脯肉/, [171477, 171478, 171509]],
  [/花生酱/, [172470, 174294]],
  [/生抽|老抽|酱油/, [174277, 172473]],
  [/玉米粒|甜玉米/, [169999, 169998]],
  [/西兰花|绿花菜/, [169967, 170379]],
  [/云吞|馄饨|抄手/, [171821, 169773]],
  [/牛肉片|瘦牛肉/, [168634]],
  [/虾仁|熟虾/, [175180, 175179]],
  [/黄瓜/, [168409]],
  [/小白菜/, [168517, 170390]],
  [/番薯|红薯/, [168484, 168482]],
  [/洋芋|马铃薯|土豆/, [170440, 170026]],
];
export function foodState(text: string) {
  if (
    /生(?:重|的|食)|(?:^|[（(])生(?!菜|姜|抽|蚝|煎)|未煮|干重|干(?:荞麦面|米线|米粉)|\b(?:raw|dry|uncooked|unprepared)\b/i.test(
      text,
    )
  )
    return 'raw';
  if (/熟|煮|蒸|烤|炒|煎|\b(?:cooked|boiled|roasted|fried)\b/i.test(text)) return 'cooked';
}
export function chineseHints(q: string, stateOfId: (id: number) => ReturnType<typeof foodState>) {
  const ranks = new Map<number, number>();
  for (const segment of q.split(/[\n，,、；;。+]|还有|搭配/)) {
    const state = foodState(segment);
    let priority = 180;
    for (const [pattern, ids] of hints) {
      if (!pattern.test(segment)) continue;
      for (const [index, id] of ids.entries()) {
        if (ranks.has(id)) continue;
        const actual = stateOfId(id);
        if (state && actual && actual !== state) continue;
        ranks.set(id, priority - index * 8);
      }
      priority = Math.max(130, priority - 10);
    }
  }
  return ranks;
}
