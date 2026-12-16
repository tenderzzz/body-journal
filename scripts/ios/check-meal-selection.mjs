// Used only in the disposable simulator. Exercise the real form and read the saved native row.
export async function checkMealSelection(names, foods, capture) {
  const bridge = args => window.Capacitor.nativePromise('Journal', 'request', args);
  const wait = async predicate => {
    for (let i = 0; i < 150; i++) {
      const value = await predicate();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const summaryText = document.querySelector('.meal-selection')?.textContent ?? '';
    const issue = document.querySelector('form [role="alert"]')?.textContent ?? '';
    throw Error('常吃多选超时 · 选项 ' + document.querySelectorAll('.meal-option input').length +
      ' · ' + summaryText + ' · ' + issue + ' · ' + predicate.toString().slice(0,140));
  };
  const setInput = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await capture('journal');
  (await wait(() => [...document.querySelectorAll('.capture button')].find(b => b.textContent.trim() === '记一餐'))).click();
  const choices = () => [...document.querySelectorAll('.meal-option input')];
  await wait(() => choices().length === names.length + foods.length);
  const search = document.querySelector('.meal-search input');
  const choose = name => choices().find(input => input.getAttribute('aria-label') === name);
  if (![...names,...foods].every(name => choose(name))) throw Error('快选与个人档案清单不同');
  for (const width of [320, 375, 430]) {
    const shell = document.querySelector('.phone');
    shell.style.width = Math.min(width, innerWidth) + 'px';
    const [camera, album] = [...document.querySelectorAll('.photo-actions button')].map(el => el.getBoundingClientRect());
    const field = document.querySelector('.record-date-field input');
    if (Math.abs(camera.top-album.top)>1 || album.left-camera.right<8 || Math.min(camera.height,album.height)<44 ||
        parseFloat(getComputedStyle(search).borderTopWidth) || parseFloat(getComputedStyle(field).borderTopWidth) ||
        document.querySelector('form').scrollWidth > document.querySelector('form').clientWidth+1) throw Error('记一餐控件错位或出现双边框 '+width);
    shell.style.removeProperty('width');
  }
  await capture('meal');
  choose(names[0]).click();
  setInput(search, names[11]);
  await wait(() => choices().length === 1);
  choose(names[11]).click();
  setInput(search, '牛奶');
  await wait(() => choices().length === 1 && choose(foods[0]));
  choose(foods[0]).click();
  setInput(search, '每日补剂');
  await wait(() => choices().length === 1 && choose(foods[1]));
  choose(foods[1]).click();
  const summary = await wait(() => {
    const button = document.querySelector('.meal-selection');
    return button?.textContent.includes('448 kcal') && button;
  });
  setInput(search, '');
  await wait(() => choices().length === names.length + foods.length);
  if (!choose(names[0]).checked || !choose(names[11]).checked) throw Error('搜索丢失了已选餐食');
  const list = document.querySelector('.meal-options'), top = summary.getBoundingClientRect().top;
  list.scrollTop = list.scrollHeight;
  if (Math.abs(top - summary.getBoundingClientRect().top) > 1 || document.documentElement.scrollWidth > innerWidth) throw Error('列表滚动时汇总栏移位或表单溢出');
  summary.click();
  setInput(await wait(() => document.querySelector('input[aria-label="' + names[11] + '份量"]')), '0.5');
  await wait(() => summary.textContent.includes('348 kcal'));
  const milk = document.querySelector('input[aria-label="' + foods[0] + '份量实际用量"]');
  setInput(milk, '550');
  await wait(() => summary.textContent.includes('564 kcal'));
  document.querySelector('form button[type="submit"]').click();
  const saved = await wait(async () => {
    const {rows} = await bridge({method: 'rows'});
    return rows.map(s => JSON.parse(s).record).find(r => r.text.startsWith(names[0] + ' + ' + names[11]));
  });
  const detail = saved.detail;
  if (detail.pending || detail.status !== 'ready' || detail.analysis.engine !== 'local' ||
      detail.analysis.macros.kcal.low !== 564 || detail.analysis.ingredients.map(i => i.amount?.low ?? i.grams.low).join() !== '100,50,550,1' ||
      detail.analysis.ingredients[2].amount.unit !== 'ml' || !saved.text.includes('550 ml')) {
    throw Error('多选未以一条本地餐食正确保存');
  }
  (await wait(() => !document.querySelector('form') && document.querySelector('button.back'))).click();
  const energy = await wait(() => [...document.querySelectorAll('.phone-tabs button')].find(b => b.textContent.trim() === '能量'));
  energy.click();
  const card = await wait(() => document.querySelector('.calibration-readings')?.closest('.calibration-card'));
  const shell = document.querySelector('.phone');
  for (const width of [320, 375, 430]) {
    shell.style.width = Math.min(width, innerWidth) + 'px';
    const bounds = card.getBoundingClientRect();
    const metrics = [...card.querySelectorAll('.calibration-readings > div')];
    const prior = card.previousElementSibling.getBoundingClientRect();
    if (bounds.top - prior.bottom < 14) throw Error('校准卡与总览贴边 '+width);
    for (const metric of metrics) {
      const label = metric.querySelector('dt').getBoundingClientRect(), value = metric.querySelector('dd > span').getBoundingClientRect();
      const unit = metric.querySelector('small').getBoundingClientRect();
      if (value.top < label.bottom || Math.abs(value.left-label.left)>1 || unit.top < value.bottom-1 ||
          value.left < bounds.left+14 || value.right > bounds.right-14 || metric.scrollWidth > metric.clientWidth+1) throw Error('校准数值、单位或边距错误 '+width);
    }
  }
  shell.style.removeProperty('width');
  card.scrollIntoView({block:'center'});
  await capture('energy');

}
