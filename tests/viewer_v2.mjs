// Run after run_all.sh builds the bundled boards. Only the HTML travels to the browser.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', {
  paths: [process.env.PLAYWRIGHT_MODULE_DIR || process.cwd()]
}));
const root = path.resolve(process.argv[2]);
const isolated = path.join(root, 'offline');
await mkdir(isolated, { recursive: true });
const html = path.join(isolated, 'board.html');
const url = pathToFileURL(html).href;
const browser = await chromium.launch();
const errors = [];

async function open(mobile = false) {
  const page = await browser.newPage({
    offline: true, isMobile: mobile, hasTouch: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() !== url && !request.url().startsWith('blob:')) errors.push(request.url());
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__SMT_READY);
  return page;
}

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.click(selector);
  const file = await pending;
  return readFile(await file.path(), 'utf8');
}

async function checkBoard(page, scope, count) {
  await page.click('#btn-csv');
  await page.selectOption('#scope', scope);
  assert.equal(await page.innerText('#download-csv'), '下载 CSV · ' + count + ' 项');
  const csv = await download(page, '#download-csv');
  assert.ok(csv.startsWith('\ufeff位号,层,值,型号,封装,'));
  const rows = csv.split('\r\n').slice(1);
  assert.equal(rows.length, count);
  return rows;
}

async function progress() {
  const page = await open();
  await page.fill('#search', '100nf 0805');
  await page.press('#search', 'Enter');
  assert.equal(await page.innerText('#detail .des'), 'C1');
  assert.equal(await page.getAttribute('.sideseg', 'data-side'), 'bottom');
  await page.keyboard.press('Space');
  assert.match((await checkBoard(page, 'filtered', 1))[0], /^C1,底层,.*是$/);
  const remaining = await checkBoard(page, 'remaining', 2);
  assert.ok(remaining.every(row => !row.startsWith('C1,')));
  await checkBoard(page, 'all', 3);
  await page.reload();
  assert.equal(await page.innerText('#ptext'), '1 / 3');
  await page.fill('#search', 'C1');
  await page.check('#only-unplaced');
  await page.click('#btn-csv');
  await page.selectOption('#scope', 'filtered');
  assert.ok(await page.isDisabled('#download-csv'));
  await page.keyboard.press('Escape');
  await page.click('#manage');
  const backup = JSON.parse(await download(page, '#backup'));
  assert.deepEqual(backup.placed, ['C1']);
  page.on('dialog', dialog => dialog.accept());
  await page.click('#btn-reset');
  await page.click('#manage');
  const restore = data => page.setInputFiles('#progress-file', {
    name: 'progress.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
  });
  await restore({ ...backup, boardId: 'other' });
  await page.waitForSelector('#file-error:not(:empty)');
  assert.equal(await page.innerText('#ptext'), '0 / 3');
  await restore(backup);
  await page.waitForSelector('#files', { state: 'hidden' });
  assert.equal(await page.innerText('#ptext'), '1 / 3');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('smt-placed:simple', JSON.stringify(['R1', 'R1', 'unknown']));
  });
  await page.reload();
  assert.equal(await page.innerText('#ptext'), '1 / 3');
  assert.ok(await page.isChecked('[data-d="R1"] input'));
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new Error('unavailable'); }
  }));
  await page.reload();
  await page.click('[data-d="R1"] input');
  assert.equal(await page.innerText('#ptext'), '1 / 3');
  assert.match(await page.innerText('#storage-status'), /未保存/);
  await page.close();
}

async function smallBoard() {
  const page = await open(true);
  await page.tap('[data-d="R1"] .des');
  await page.tap('#dt-more');
  await page.waitForFunction(() => {
    const { sel, z, tx, ty } = window.__SMT.state;
    const canvas = document.querySelector('#cv');
    return Math.abs(sel.cx * z + tx - canvas.clientWidth / 2) < 1 &&
      Math.abs(ty - sel.cy * z - canvas.clientHeight / 2) < 1;
  });
  await page.close();
}

async function revisedBoard() {
  const page = await open();
  await page.click('[data-d="R1"] input');
  const data = JSON.parse(await readFile(path.join(root, 'disp_kicad/pcb_data.json'), 'utf8'));
  const part = data.components.find(c => c.d === 'C1');
  part.value = '1µF';
  part.comment = '=A1,"B"\rtest';
  part.rot = -22.5;
  const input = path.join(root, 'revision.json');
  await writeFile(input, JSON.stringify(data));
  execFileSync(process.env.PYTHON || 'python3', ['scripts/build_html.py', input, html, '--no-readme']);
  await page.reload();
  assert.equal(await page.innerText('#ptext'), '0 / 3');
  await page.fill('#search', '1uf');
  const [row] = await checkBoard(page, 'filtered', 1);
  assert.ok(row.includes(`1µF,"'=A1,""B""\rtest",`));
  assert.ok(row.endsWith(',-15.000,337.5,2,'));
  await page.close();
}

async function layout(mobile) {
  const page = await open(mobile);
  const activate = selector => mobile ? page.tap(selector) : page.click(selector);
  await page.fill('#search', 'r1');
  assert.equal(await page.innerText('.row:first-child .des'), 'R1');
  await page.fill('#search', 'missing-component');
  assert.equal(await page.locator('.row').count(), 0);
  await page.fill('#search', '10k');
  await activate('[data-d="R14"] .des');
  assert.equal(await page.innerText('#detail .des'), 'R14');
  if (mobile) {
    const before = await page.evaluate(() => window.__SMT.state.z);
    await activate('#zoom-in');
    assert.ok(await page.evaluate(() => window.__SMT.state.z) > before);
    await activate('#zoom-out');
    await activate('#dt-more');
    assert.ok(await page.isVisible('#pv'));
    await activate('#dt-close');
    assert.ok(await page.isVisible('#list'));
    await activate('[data-d="R14"] .des');
    await activate('#layers-btn');
    await activate('#tg-grid');
    assert.equal(await page.isChecked('#tg-grid'), false);
    await activate('#layers-btn');
  }
  await activate('#dt-check');
  await page.waitForFunction(() => window.__SMT.state.sel.d !== 'R14');
  await activate('#only-unplaced');
  assert.equal(await page.locator('[data-d="R14"]').count(), 0);
  await activate('#only-unplaced');
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#toast')).opacity === '0');
  await page.screenshot({ path: path.join(root, mobile ? 'mobile.png' : 'desktop.png') });
  if (mobile) {
    for (const [width, height] of [[390, 844], [320, 568], [568, 320], [844, 390]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const selector of ['#btn-csv', '#cv', '#search', '#list', '#dt-check']) {
        const box = await page.locator(selector).boundingBox();
        assert.ok(box && box.height > 30 && box.x >= 0 && box.y >= 0 &&
          box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
          width + ' ' + selector + ' ' + JSON.stringify(box));
      }
    }
  }
  await page.close();
}

try {
  await copyFile(path.join(root, 'disp_kicad/simple_贴片定位图.html'), html);
  await progress();
  await smallBoard();
  await revisedBoard();
  await copyFile(path.join(root, 'disp_easyeda_pro/Daaga1.3V_贴片定位图.html'), html);
  await layout(false);
  await layout(true);
  assert.deepEqual(errors, []);
  console.log('V2 offline desktop, touch, search, progress and downloads passed');
} finally {
  await browser.close();
}
