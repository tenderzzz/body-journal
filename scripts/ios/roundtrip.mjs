// Production React UIs and Electron IPC, with system pickers replaced by synthetic input.
// The phone bridge below uses the same on-disk Swift SQLite and file transport as the iOS target.
import { _electron, chromium, expect } from '@playwright/test';
import { checkRecordForms } from './check-record-forms.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const dir = mkdtempSync(path.join(tmpdir(), 'bodyjournal-ui-exchange-')),
  shared = path.join(dir, 'cloud'),
  local = path.join(dir, 'phone'),
  vault = path.join(dir, 'mac');
const fixture = JSON.parse(readFileSync('tests/fixtures/device-sync.json', 'utf8'));
const png = Buffer.from(fixture.png, 'base64'),
  photo = { hash: createHash('sha256').update(png).digest('hex'), bytes: png.length, mime: 'image/png' };
const native = path.join(dir, 'phone-test'),
  errors = [];
let app, browser;
try {
  mkdirSync(shared);
  mkdirSync(path.join(local, 'photos'), { recursive: true });
  writeFileSync(path.join(local, 'photos', photo.hash + '.png'), png);
  execFileSync('xcrun', [
    'swiftc',
    '-module-cache-path',
    path.join(tmpdir(), 'bodyjournal-swift-modules'),
    'native/SyncDirectory.swift',
    'native/PhoneDatabase.swift',
    'tests/native/main.swift',
    '-o',
    native,
  ]);
  app = await _electron.launch({
    executablePath: process.env.BODYJOURNAL_APP ?? (await import('electron')).default,
    args: process.env.BODYJOURNAL_APP ? [] : [process.cwd()],
    env: { ...process.env, HEALTH_TEST_VAULT: vault },
    timeout: 45000,
  });
  const mac = await app.firstWindow();
  mac.on('pageerror', (e) => errors.push(e.message));
  await mac.getByRole('navigation', { name: '主导航' }).waitFor();
  await app.evaluate(({ dialog, safeStorage }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    // The isolated test profile has no keychain and never contains a user's key.
    safeStorage.isAsyncEncryptionAvailable = async () => true;
    safeStorage.encryptStringAsync = async (value) => Buffer.from(value);
    safeStorage.decryptStringAsync = async (bytes) => ({ result: bytes.toString(), shouldReEncrypt: false });
  }, shared);
  await mac.getByRole('button', { name: '连接与数据' }).click();
  await mac.getByRole('button', { name: '选择空目录并创建档案' }).click();
  await mac.getByRole('button', { name: '显示配对码 / 恢复码' }).click();
  const recovery = await mac.locator('.pairing-code code').innerText();
  const archive = recovery.split('.')[1],
    device = randomUUID();
  await mac.getByRole('button', { name: '收起配对码' }).click();
  browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome', headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    timezoneId: 'Asia/Shanghai',
    deviceScaleFactor: 1,
  });
  const iphone = await context.newPage();
  iphone.on('pageerror', (e) => errors.push(e.message));
  let connected = false;
  const version = JSON.parse(readFileSync('package.json','utf8')).version;
  const build = readFileSync('ios/App/App.xcodeproj/project.pbxproj','utf8').match(/CURRENT_PROJECT_VERSION = (\d+);/)[1];
  let modelCalls = 0, releaseFirst;
  const scans = [
    ['项目 每100克', '能量 200 kcal', '蛋白质 10g', '碳水化合物 22g', '脂肪 8g'],
    null,
    ['项目 每100毫升', '能量 150 kcal', '碳水化合物 20g', '脂肪 4g'],
    ['能量 20 kcal', '蛋白质 0g', '碳水化合物 5g', '脂肪 0g'],
  ];
  const firstRequest = new Promise((resolve) => { releaseFirst = resolve; });
  await iphone.exposeFunction('syntheticJournal', (opts) => {
    if (opts.method === 'modelRead') return {value:opts.name === 'deepseek' ? 'synthetic-ui-test' : null};
    if (opts.method === 'modelFetch') {
      if (opts.route !== 'deepseek') throw Error('Unexpected model route in the isolated fixture');
      const analysis = {summary:'合成队列结果',ingredients:[{name:'白米饭（熟）',foodId:168878,grams:{low:100,high:100},assumption:'合成分量'}],questions:[],assumptions:[]};
      const chunk = {choices:[{delta:{content:JSON.stringify(analysis)},finish_reason:'stop'}],
        usage:{prompt_tokens:10,completion_tokens:10}};
      const response = {status:200, body:'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n'};
      return ++modelCalls === 1 ? firstRequest.then(() => response) : response;
    }
    if (opts.method === 'identity') return { device, archive, enabled: true, folder: '测试目录', version, build };
    if (opts.method === 'ocrPick') {
      const lines = scans.shift();
      return lines ? { observations:lines.map((text,i)=>({text,minX:0.1,topY:i*0.08,height:0.03})) } : {cancelled:true};
    }
    if (opts.method === 'folder' && !connected) throw Error('测试设备处于离线状态');
    if (opts.method === 'pick') return { photos: [photo] };
    if (opts.method === 'preview') return { url: 'data:image/png;base64,' + fixture.png };
    return JSON.parse(
      execFileSync(native, [], {
        input: JSON.stringify({ folder: shared, code: recovery, local, ...opts }),
        encoding: 'utf8',
      }),
    );
  });
  await iphone.addInitScript(() => {
    window.webkit = { messageHandlers: { bridge: {} } };
    window.Capacitor = {
      PluginHeaders: [{ name: 'Journal', methods: [{ name: 'request', rtype: 'promise' }] }],
      nativePromise: (_, __, opts) => window.syntheticJournal(opts),
    };
  });
  await iphone.route('https://journal.test/**', (route) => {
    const url = new URL(route.request().url()),
      file = path.join('dist-mobile', url.pathname === '/' ? 'index.html' : url.pathname);
    return route.fulfill({
      body: readFileSync(file),
      contentType: file.endsWith('.js')
        ? 'application/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html',
    });
  });
  await iphone.goto('https://journal.test/');
  await iphone.evaluate(checkRecordForms);
  await iphone.getByRole('button', {name:'记训练',exact:true}).click();
  await iphone.getByLabel('原文').fill('肩：\n哑铃推肩 14kg 3x9\n飞鸟 9+6+3kg递减组 11+9+7');
  const preview=iphone.locator('.strength-preview');
  await expect(preview).toContainText('按轮记录');
  for(const name of ['飞鸟指侧平举','哑铃按单只','递减按轮'])
    await preview.getByRole('button',{name,exact:true}).click();
  await expect(preview).toContainText('6 个非热身组');
  await expect(preview).toContainText('第1轮各 11 次，第2轮各 9 次，第3轮各 7 次');
  await expect(preview.locator('.strength-question')).toHaveCount(0);
  if(await iphone.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('训练预览超出手机屏幕');
  await iphone.locator('button.back').click();
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-home.png') });
  await iphone.getByRole('button', { name: '记一餐', exact: true }).click();
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-meal.png') });
  await iphone.getByLabel('原文').fill(fixture.text);
  await iphone.getByRole('group', { name: '添加照片' }).getByRole('button', { name: '从相册选取' }).click();
  await expect(iphone.getByLabel('选入照片 1')).toBeChecked();
  await iphone.getByRole('button', { name: '保存到本机' }).click();
  await expect(iphone.locator('.entry-text')).toHaveText(fixture.text);
  await iphone.reload();
  await iphone.locator('.entry').click();
  await expect(iphone.locator('.entry-text')).toHaveText(fixture.text);
  await expect(iphone.getByRole('button', { name: '查看照片 1' })).toBeVisible();
  connected = true;
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await iphone.getByRole('button', { name: /^同步/ }).click();
  await iphone.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(iphone.getByText('最近一次检查')).toBeVisible();
  await expect.poll(() => readdirSync(shared).filter((f) => f.startsWith('op-')).length).toBe(1);
  await mac.getByRole('button', { name: '立即同步', exact: true }).click();
  await expect
    .poll(
      async () =>
        await mac.evaluate(
          async () => (await window.health.invoke('records:list', { limit: 20 })).items.length,
        ),
    )
    .toBe(1);
  await mac.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /记录/ }).click();
  await mac.locator('.record-row').filter({ hasText: fixture.text }).click();
  const detail = mac.getByRole('dialog');
  await detail.getByRole('button', { name: '补充 / 修正食材和分量' }).click();
  await detail.getByRole('button', { name: '添加食材' }).click();
  await detail.getByPlaceholder('搜索食材中英文名称或 FDC 编号').fill('米饭');
  await detail.locator('.food-results button').filter({ hasText: '米饭' }).first().click();
  await detail.getByLabel('实际吃下的比例').selectOption('0.5');
  await detail.getByRole('button', { name: '保存并重新计算' }).click();
  await expect(detail.getByRole('button', { name: '保存并重新计算' })).toHaveCount(0);
  await mac.evaluate(() => window.health.invoke('device:sync'));
  await iphone.getByRole('button', { name: '立即同步' }).click();
  await expect(iphone.getByRole('button', { name: '立即同步' })).toBeEnabled();
  await expect(iphone.getByText('本机 iPhone ' + version + '（构建 ' + build + '）')).toBeVisible();
  await expect(iphone.getByText('Mac · ' + version + ' · 上次报告')).toBeVisible();
  const peer = await mac.evaluate(async () => (await window.health.invoke('device:sync')).peerVersion);
  expect(peer?.build).toBe(build);

  const foods = iphone.locator('summary').filter({hasText:'常用食物与营养表扫描'});
  await foods.click();
  await iphone.getByRole('button', {name:/新增常用食物/}).click();
  const scan = iphone.locator('.nutrition-label-card');
  const pickLabel = scan.getByRole('button', {name:'相册选图识表'});
  const protein = scan.getByLabel('蛋白质 (g)');
  await scan.getByLabel('食物名称').fill('合成饮品');
  await pickLabel.click();
  await expect(protein).toHaveValue('10');
  await protein.fill('11');
  await pickLabel.click();
  await expect(pickLabel).toBeEnabled();
  await expect(protein).toHaveValue('11');
  await pickLabel.click();
  await expect(scan.getByLabel('计量单位')).toHaveValue('ml');
  await expect(protein).toHaveValue('');
  await scan.getByRole('button',{name:'保存常用食物'}).click();
  await expect(scan.getByRole('alert')).toContainText('请核对能量');
  await pickLabel.click();
  await expect(protein).toHaveValue('0');
  await expect(scan.getByLabel('标签计量数量')).toHaveValue('');
  await expect(scan.getByLabel('计量单位')).toHaveValue('');
  await scan.getByRole('button',{name:'保存常用食物'}).click();
  await expect(scan.getByRole('alert')).toContainText('请核对标签计量数量和单位');
  await scan.getByRole('button',{name:'取消'}).click();
  await foods.click();
  console.log('双端版本互认、连续重扫、取消重拍、零值与未识别字段检查通过。');
  await iphone.getByRole('button', { name: '手记', exact: true }).click();
  await expect(iphone.locator('.entry')).toHaveCount(1);
  await iphone.locator('.entry').click();
  await expect(iphone.getByText(/米饭.*吃了一半/)).toBeVisible();
  await expect(iphone.getByRole('button', { name: '查看照片 1' })).toBeVisible();
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT });
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await iphone.getByRole('button', { name: '全部记录', exact: true }).click();
  await expect(iphone.locator('.entry')).toHaveCount(1);
  await iphone.getByRole('button', { name: '能量', exact: true }).click();
  await expect(iphone.getByRole('heading', { name: '已记录摄入' })).toBeVisible();
  await expect(iphone.getByText(/1 餐记录，1 餐已估算/)).toBeVisible();
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-energy.png') });
  await iphone.getByRole('button', { name: '趋势', exact: true }).click();
  await iphone.getByLabel('趋势指标').selectOption('intake');
  await expect(iphone.getByRole('img', { name: /摄入趋势/ })).toBeVisible();
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-trends.png') });
  // Use separated actual measurement dates. A connector must span the gap without adding a measurement.
  await mac.evaluate(async () => {
    for (const offset of [5, 2]) {
      const day = new Date();
      day.setDate(day.getDate() - offset);
      day.setHours(12, 0, 0, 0);
      await window.health.invoke('record:create', {
        kind: 'body',
        text: '',
        body: { weightKg: 60 + offset },
        occurredAt: day.toISOString(),
        dateLocked: true,
      });
    }
    await window.health.invoke('device:sync');
  });
  await iphone.evaluate(() => window.dispatchEvent(new Event('online')));
  await iphone.getByLabel('趋势指标').selectOption('weight');
  const plot = iphone.getByRole('img', { name: /体重趋势/ });
  await expect(plot.locator('circle')).toHaveCount(2);
  await expect(plot.locator('polyline')).toHaveCount(1);
  const connectedPoints = await plot.evaluate((svg) => {
    const dots = [...svg.querySelectorAll('circle')].map((p) => [p.cx.baseVal.value, p.cy.baseVal.value]);
    const line = [...svg.querySelector('polyline').points].map((p) => [p.x, p.y]);
    return JSON.stringify(dots) === JSON.stringify(line);
  });
  if (!connectedPoints) throw Error('趋势线应直接连接实际记录点');
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-gap.png') });
  await iphone.getByRole('button', { name: '手记', exact: true }).click();
  await iphone.getByRole('button', { name: '按日期', exact: true }).click();

  // At 02:00, yesterday is relative to the civil date, even though the journal itself rolls over at 04:00.
  await iphone.clock.setFixedTime(new Date('2026-04-01T02:10:00+08:00'));
  await iphone.reload();
  const enterSteps = iphone.getByRole('button', { name: '记步数', exact: true });
  await enterSteps.click();
  await expect(iphone.getByLabel('步数日期')).toHaveValue('2026-03-31');
  await expect(iphone.getByLabel('步数覆盖范围')).toHaveValue('full');
  await iphone.getByRole('button', { name: '今天', exact: true }).click();
  await expect(iphone.getByLabel('步数日期')).toHaveValue('2026-04-01');
  await expect(iphone.getByLabel('步数覆盖范围')).toHaveValue('partial');
  await expect(iphone.getByLabel('截至时间')).toHaveValue('02:10');
  await iphone.getByRole('button', { name: '昨天', exact: true }).click();
  await iphone.getByLabel('全天总步数').fill('4321');
  await iphone.getByRole('button', { name: '保存到本机' }).click();
  await expect(iphone.locator('.date-sub')).toContainText('2026-03-31');
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await enterSteps.click();
  await expect(iphone.getByRole('heading', { name: '修改步数' })).toBeVisible();
  await expect(iphone.getByLabel('全天总步数')).toHaveValue('4321');
  await iphone.getByLabel('全天总步数').fill('4322');
  await iphone.getByRole('button', { name: '保存到本机' }).click();
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await expect(iphone.locator('.entry')).toHaveCount(1);
  await iphone.clock.setFixedTime(new Date('2026-04-02T14:00:00+08:00'));
  await enterSteps.click();
  await expect(iphone.getByLabel('步数日期')).toHaveValue('2026-04-01');
  if (process.env.BODYJOURNAL_SCREENSHOT)
    await iphone.screenshot({ path: process.env.BODYJOURNAL_SCREENSHOT.replace('.png', '-steps.png') });
  await iphone.getByLabel('全天总步数').fill('6000');
  await iphone.getByRole('button', { name: '保存到本机' }).click();
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await expect(iphone.getByLabel('查看日期')).toHaveValue('2026-04-02');
  await iphone.getByRole('button', { name: '记一餐', exact: true }).click();
  await expect(iphone.getByLabel('发生时间')).toHaveValue('2026-04-02T14:00');
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  await iphone.getByLabel('查看日期').fill('2026-03-26');
  await enterSteps.click();
  await expect(iphone.getByLabel('步数日期')).toHaveValue('2026-03-26');
  await expect(iphone.getByLabel('步数覆盖范围')).toHaveValue('full');
  await iphone.getByLabel('步数日期').fill('2026-03-31');
  await expect(iphone.getByLabel('全天总步数')).toHaveValue('4322');
  await iphone.getByRole('button', { name: '返回', exact: true }).click();
  connected = false;
  await iphone.getByLabel('查看日期').fill('2026-04-12');
  await iphone.evaluate(() => localStorage.setItem('bodyjournal.model.preferences.v1', JSON.stringify({provider:'deepseek'})));
  for (const text of ['队列测试甲','队列测试乙','队列测试丙']) {
    await iphone.getByRole('button', {name:'记一餐',exact:true}).click();
    await iphone.getByLabel('原文').fill(text);
    await iphone.getByRole('button', {name:'保存到本机'}).click();
    await expect(iphone.locator('.entry-text')).toHaveText(text);
    await iphone.getByRole('button', {name:'返回',exact:true}).click();
  }
  await iphone.getByRole('button', {name:'批量分析'}).click();
  await iphone.locator('.entry').filter({hasText:'队列测试甲'}).click();
  await iphone.locator('.entry').filter({hasText:'队列测试乙'}).click();
  await iphone.getByRole('button', {name:'加入队列（2）'}).click();
  await expect.poll(() => modelCalls).toBe(1);
  await iphone.getByRole('button', {name:'能量',exact:true}).click();
  await iphone.getByRole('button', {name:'手记',exact:true}).click();
  await iphone.locator('.entry').filter({hasText:'队列测试丙'}).click();
  await iphone.getByRole('button', {name:'分析这条记录'}).click();
  await expect(iphone.getByRole('button', {name:'排队中',exact:true})).toBeVisible();
  await iphone.getByRole('button', {name:'返回',exact:true}).click();
  releaseFirst();
  await expect(iphone.locator('.analysis-queue summary')).toContainText('已完成 3', {timeout:20000});
  if (modelCalls !== 3) throw Error('批量和单条分析调用次数不匹配');
  await iphone.locator('.entry').filter({hasText:'队列测试乙'}).click();
  await expect(iphone.getByText('合成队列结果', {exact:true})).toBeVisible();
  const overflow = await iphone.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (overflow || errors.length) throw Error('布局或脚本错误 ' + errors.join(' / '));
  console.log('记录、趋势及双端同步通过。手机批量排队期间可以切换页面、追加单条分析，三条结果都已保存。');
} finally {
  await browser?.close();
  await app?.close();
  rmSync(dir, { force: true, recursive: true });
}
