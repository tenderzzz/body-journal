import { _electron, expect } from '@playwright/test';
import { tsImport } from 'tsx/esm/api';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { HealthStore } = await tsImport('../electron/core/store.ts', import.meta.url);
const { FoodCatalog } = await tsImport('../electron/core/nutrition.ts', import.meta.url);
const { addDays } = await tsImport('../src/shared/energy.ts', import.meta.url);
const vault = mkdtempSync(path.join(tmpdir(), 'bodyjournal-meal-calibration-'));
const dishes = ['青椒鸡饭','番茄炒蛋','香煎豆腐','菌菇面','鲜虾云吞','蒸蛋','清蒸鲈鱼','咖喱鸡','绿豆粥','牛肉饭','红烧茄子','冬瓜汤'];
let app;
try {
  const store = new HealthStore(vault, new FoodCatalog([]), path.join(vault, 'inbox'), false);
  try {
    const today = store.energy.today();
    store.energy.saveProfile({ effectiveDate: addDays(today, -31), age: 30, heightCm: 178, sex: 'male',
      activity: 'seated', strengthMinutes: {low: 60, high: 60}, strengthPerWeek: 0, runMinutes: 20,
      runPerWeek: 0, runPace: 360, generalAdult: true, usualSteps: 5000 });
    for (let i = 0; i < 28; i++) {
      const date = addDays(today, i - 28);
      const common = {version: 1, timezone: 'Asia/Shanghai', dateLocked: true};
      if (i % 2 === 0) store.importEnvelope({...common, id: 'test-weight-' + i, kind:'body',
        occurredAt: date + 'T08:00:00+08:00', text:'体重', body:{weightKg:70}});
      const text = dishes[i % dishes.length];
      const record = store.importEnvelope({...common, id: 'test-meal-' + i, kind:'meal',
        occurredAt: date + 'T12:00:00+08:00', text}).record;
      const value = (n) => ({ low: n, high: n });
      store.applyAnalysis(record.id, {summary:text, ingredients:[{name:text,foodId:null,grams:value(1000),assumption:'标签',
        nutrition:{source:'label',basis:'测试标签',per100g:{kcal:value(233),protein:value(14),carbs:value(26),fat:value(8)}}}]},
        'local', record.revision, true);
    }
    if (!store.energy.calibrationCheck().eligible) throw Error('测试档案缺少可采纳的建议');
  } finally { store.close(); }
  const { extractedBundle } = JSON.parse(readFileSync('release/build.json', 'utf8'));
  app = await _electron.launch({ executablePath: path.join(extractedBundle, 'Contents/MacOS/BodyJournal'),
    env: {...process.env, HEALTH_TEST_VAULT:vault, HEALTH_DEMO:'0'} });
  const page = await app.firstWindow();
  await page.getByRole('button', {name:'记一餐',exact:true}).click();
  const dialog = page.getByRole('dialog'), search = dialog.getByRole('searchbox'), rows = dialog.getByRole('checkbox');
  await expect(rows).toHaveCount(dishes.length);
  await expect(search).toBeVisible();
  await dialog.getByRole('checkbox', {name:dishes[0],exact:true}).check();
  await search.fill(dishes[11]);
  await expect(rows).toHaveCount(1);
  await rows.check();
  await search.fill('');
  await expect(dialog.getByRole('checkbox', {name:dishes[0],exact:true})).toBeChecked();
  await expect(dialog.getByRole('checkbox', {name:dishes[11],exact:true})).toBeChecked();
  await dialog.getByRole('button', {name:'保存这餐'}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', {name:'能量',exact:true}).click();
  const card = page.getByRole('region', {name:'个人消耗校准参考'});
  for (const width of [860, 1300]) {
    await page.setViewportSize({width, height:850});
    await expect(card).toBeVisible();
    const fits = await card.evaluate(el => {
      const b = el.getBoundingClientRect();
      return [...el.querySelectorAll('h2, dd, footer button')].every(node=>{
        const r=node.getBoundingClientRect(); return r.left >= b.left+15 && r.right <= b.right-15 && r.width>0;
      });
    });
    if (!fits) throw Error('校准内容贴边或溢出');
  }
  await card.getByRole('button',{name:'采纳校准'}).click();
  await expect(card).toContainText('已启用校准');
  await card.getByRole('button',{name:'恢复默认公式'}).click();
  await expect(card).toContainText('当前使用默认公式');
  await expect(page.locator('#energy-detail-panel')).toHaveCount(0);
  console.log('Packaged Mac app passed 12-row search, multi-select save, calibration insets, apply and reset from overview.');
} finally {
  await app?.close();
  rmSync(vault,{recursive:true,force:true});
}
