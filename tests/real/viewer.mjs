// Run after audit.py. Each browser context only receives one local HTML file.
import assert from 'node:assert/strict';
import { readFile, readdir, copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', {
  paths: [process.env.PLAYWRIGHT_MODULE_DIR || process.cwd()]
}));
const root = path.resolve(process.argv[2]);
const browser = await chromium.launch();
const artifacts = path.join(root, 'browser');
await mkdir(artifacts, { recursive: true });
console.log('Offline Chromium', browser.version());

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.click(selector);
  return await readFile(await (await pending).path(), 'utf8');
}

async function test(mode, mobile) {
  const input = path.join(root, mode);
  const html = (await readdir(input)).find(name => name.endsWith('.html'));
  const isolated = path.join(artifacts, mode + '.html');
  await copyFile(path.join(input, html), isolated);
  const url = pathToFileURL(isolated).href;
  const { components } = JSON.parse(await readFile(path.join(input, 'pcb_data.json'), 'utf8'));
  const context = await browser.newContext({
    offline: true, isMobile: mobile, hasTouch: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  });
  const requests = [];
  const errors = [];
  await context.route(/^https?:/, route => { requests.push(route.request().url()); return route.abort(); });
  const page = await context.newPage();
  const activate = selector => mobile ? page.tap(selector) : page.click(selector);
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__SMT_READY);

  if (mode === 'gerber') {
    // SW2 has an offset copper flash. The placement anchor must be selectable.
    const sw = components.find(c => c.d === 'SW2');
    const position = await page.evaluate(({ x, y }) => {
      const { z, tx, ty } = window.__SMT.state;
      return { x: x * z + tx, y: ty - y * z };
    }, sw);
    const canvas = page.locator('#cv');
    if (mobile) await canvas.tap({ position });
    else await canvas.click({ position });
    assert.equal(await page.evaluate(() => window.__SMT.state.sel?.d), 'SW2');
  }
  if (mode === 'kicad') {
    await page.fill('#search', 'J4');
    await activate('[data-d="J4"] .des');
    assert.equal(await page.getAttribute('.sideseg', 'data-side'), 'bottom');
  }
  await page.fill('#search', 'C1');
  await activate('[data-d="C1"] .des');
  assert.equal(await page.innerText('#detail .des'), 'C1');
  await activate('#bom');
  assert.equal(await page.locator('.group.sel').count(), 1);
  const groupCount = await page.evaluate(() => window.__SMT.state.sel.group.parts.length);
  assert.ok(groupCount > 1);
  await activate('.group.sel .next');
  const mark = await page.innerText('#detail .des');
  await activate('#dt-check');
  await page.waitForFunction(mark => window.__SMT.state.sel.d !== mark, mark);
  assert.equal(await page.innerText('#ptext'), '1 / ' + components.length);
  assert.match(await page.innerText('.group.sel .counts'), /已贴 1/);
  const before = await page.evaluate(() => window.__SMT.state.z);
  if (mobile) await activate('#zoom-in');
  else await page.keyboard.press('+');
  assert.ok(await page.evaluate(() => window.__SMT.state.z) > before);
  if (mobile) await activate('#zoom-out');
  else await page.keyboard.press('-');

  const label = mode + '-' + (mobile ? 'mobile' : 'desktop');
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#toast')).opacity === '0');
  await page.screenshot({ path: path.join(artifacts, label + '.png') });
  await page.reload();
  assert.equal(await page.innerText('#ptext'), '1 / ' + components.length);
  await activate('#manage');
  const backup = await download(page, '#backup');
  assert.deepEqual(JSON.parse(backup).placed, [mark]);
  page.on('dialog', dialog => dialog.accept());
  await activate('#btn-reset');
  assert.equal(await page.innerText('#ptext'), '0 / ' + components.length);
  await activate('#manage');
  await page.setInputFiles('#progress-file', {
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(backup)
  });
  await page.waitForSelector('#files', { state: 'hidden' });
  assert.equal(await page.innerText('#ptext'), '1 / ' + components.length);

  await activate('#btn-csv');
  const placement = await download(page, '#download-csv');
  const placementRows = placement.trimEnd().split('\r\n').slice(1);
  assert.equal(placementRows.length, components.length);
  assert.equal(placementRows.filter(row => row.endsWith(',是')).length, 1);
  const model = components.find(c => c.d === 'C1');
  assert.ok(placementRows.find(row => row.startsWith('C1,')).includes(model.mpn || model.comment));
  await activate('#btn-csv');
  const bom = await download(page, '#bom-csv');
  assert.match(bom, /值,封装,型号,层,未贴位号,总数,已贴,未贴/);
  assert.equal(bom.split('\r\n').slice(1).filter(row => /,1,\d+$/.test(row)).length, 1);
  await activate('#btn-csv');
  const report = await download(page, '#report');
  await page.setContent(report);
  assert.match(await page.innerText('body'), /已贴 1 · 未贴/);
  if (!mobile) {
    const pdf = await page.pdf({ path: path.join(artifacts, mode + '-report.pdf') });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  await context.close();
  console.log(label + ': search, side, BOM, one placement, persistence, backup/restore, CSV and report passed');
}

try {
  for (const mode of ['kicad', 'altium', 'gerber']) {
    await test(mode, false);
    await test(mode, true);
  }
} finally {
  await browser.close();
}
