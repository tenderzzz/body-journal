// Used only in the disposable simulator. Exercise the real form and read the saved native row.
export async function checkMealSelection() {
  const bridge = args => window.Capacitor.nativePromise('Journal', 'request', args);
  const wait = async predicate => {
    for (let i = 0; i < 150; i++) {
      const value = await predicate();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error('常吃多选界面没有完成操作');
  };
  const setInput = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const names = Array.from({length: 12}, (_, i) => '测试食物' + String(i).padStart(2, '0'));
  const memories = names.map(name => ({
    id: crypto.randomUUID(), text: name, kind: 'food', startsAt: '2020-01-01T00:00:00Z', expiresAt: null,
    sourceIds: [], active: true, confirmed: true, food: { name, labelBasis: {quantity: 100, unit: 'g'},
      perServing: { kcal: 100, protein: 6, carbs: 10, fat: 4 } },
  }));
  await bridge({method: 'personalSet', name: 'personalFoods', doc: JSON.stringify(memories)});
  (await wait(() => [...document.querySelectorAll('.capture button')].find(b => b.textContent.trim() === '记一餐'))).click();
  const choices = () => [...document.querySelectorAll('.meal-option input')];
  await wait(() => choices().length === names.length);
  const search = document.querySelector('.meal-search input');
  const choose = name => choices().find(input => input.getAttribute('aria-label') === name);
  choose(names[0]).click();
  setInput(search, names[11]);
  await wait(() => choices().length === 1);
  choose(names[11]).click();
  const summary = await wait(() => {
    const button = document.querySelector('.meal-selection');
    return button?.textContent.includes('200 kcal') && button;
  });
  setInput(search, '');
  await wait(() => choices().length === names.length);
  if (!choose(names[0]).checked || !choose(names[11]).checked) throw Error('搜索丢失了已选餐食');
  const list = document.querySelector('.meal-options'), top = summary.getBoundingClientRect().top;
  list.scrollTop = list.scrollHeight;
  if (Math.abs(top - summary.getBoundingClientRect().top) > 1 || document.documentElement.scrollWidth > innerWidth) throw Error('列表滚动时汇总栏移位或表单溢出');
  summary.click();
  setInput(await wait(() => document.querySelector('input[aria-label="' + names[11] + '份量"]')), '0.5');
  await wait(() => summary.textContent.includes('150 kcal'));
  document.querySelector('form button[type="submit"]').click();
  const saved = await wait(async () => {
    const {rows} = await bridge({method: 'rows'});
    return rows.map(s => JSON.parse(s).record).find(r => r.text.startsWith(names[0] + ' + ' + names[11]));
  });
  const detail = saved.detail;
  if (detail.pending || detail.status !== 'ready' || detail.analysis.engine !== 'local' ||
      detail.analysis.macros.kcal.low !== 150 || detail.analysis.ingredients.map(i => i.grams.low).join() !== '100,50') {
    throw Error('多选未以一条本地餐食正确保存');
  }
}
