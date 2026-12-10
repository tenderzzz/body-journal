import { _electron, expect } from '@playwright/test';
import { mealNames as dishes, foodNames, seedMealProfile } from './ios/meal-profile-fixture.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const vault = mkdtempSync(path.join(tmpdir(), 'bodyjournal-meal-calibration-'));
let app;
try {
  seedMealProfile(vault);
  const { extractedBundle } = JSON.parse(readFileSync('release/build.json', 'utf8'));
  app = await _electron.launch({ executablePath: path.join(extractedBundle, 'Contents/MacOS/BodyJournal'),
    env: {...process.env, HEALTH_TEST_VAULT:vault, HEALTH_DEMO:'0'} });
  const page = await app.firstWindow();
  await page.getByRole('button', {name:'记一餐',exact:true}).click();
  const dialog = page.getByRole('dialog'), search = dialog.getByRole('searchbox'), rows = dialog.getByRole('checkbox');
  await expect(rows).toHaveCount(dishes.length + foodNames.length);
  await expect(search).toBeVisible();
  await dialog.getByRole('checkbox', {name:dishes[0],exact:true}).check();
  await search.fill(dishes[11]);
  await expect(rows).toHaveCount(1);
  await rows.check();
  await search.fill('');
  await expect(dialog.getByRole('checkbox', {name:dishes[0],exact:true})).toBeChecked();
  await expect(dialog.getByRole('checkbox', {name:dishes[11],exact:true})).toBeChecked();
  for (const name of foodNames) await dialog.getByRole('checkbox',{name,exact:true}).check();
  await expect(dialog.getByRole('button',{name:/已选/})).toContainText('448 kcal');
  const summary = dialog.getByRole('button',{name:/已选/});
  await summary.click();
  const milk = dialog.getByRole('spinbutton',{name:foodNames[0]+'份量实际用量'});
  const ratio = dialog.getByRole('spinbutton',{name:foodNames[0]+'份量倍数'});
  await ratio.fill('12');
  await expect(milk).toHaveValue('1200');
  await expect(summary).toContainText('976 kcal');
  await milk.fill('550');
  await expect(ratio).toHaveValue('5.5');
  await expect(summary).toContainText('664 kcal');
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
  console.log('Packaged Mac app passed profile dishes, foods and supplements, search, multi-select save, calibration insets, apply and reset from overview.');
} finally {
  await app?.close();
  rmSync(vault,{recursive:true,force:true});
}
