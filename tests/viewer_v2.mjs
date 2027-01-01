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

async function coincidentParts() {
  const data = JSON.parse(await readFile(path.join(root, 'disp_kicad/pcb_data.json'), 'utf8'));
  data.components[0].mpn = 'B';
  data.components.push({ ...data.components[0], mpn: 'A' });
  const input = path.join(root, 'stack.json');
  async function rebuild() {
    await writeFile(input, JSON.stringify(data));
    execFileSync(process.env.PYTHON || 'python3', ['scripts/build_html.py', input, html, '--no-readme']);
  }
  await rebuild();
  const page = await open();
  await page.click('[data-d="R1"] input');
  const before = await checkBoard(page, 'remaining', 3);
  [data.components[0], data.components[3]] = [data.components[3], data.components[0]];
  for (const pad of data.pads) if (pad.c === 0) pad.c = 3;
  await rebuild();
  await page.reload();
  assert.deepEqual(await checkBoard(page, 'remaining', 3), before);
  await page.close();
}

async function repeatedReferences() {
  const data = JSON.parse(await readFile(path.join(root, 'disp_kicad/pcb_data.json'), 'utf8'));
  const first = data.components[0];
  const copy = { ...first, x: first.x + 5, bb: null };
  const index = data.components.push(copy) - 1;
  for (const pad of data.pads.filter(p => p.c === 0)) {
    data.pads.push({ ...pad, x: pad.x + 5, c: index });
  }
  const input = path.join(root, 'panel.json');
  await writeFile(input, JSON.stringify(data));
  execFileSync(process.env.PYTHON || 'python3', ['scripts/build_html.py', input, html, '--no-readme']);
  const page = await open();
  await page.fill('#search', '10k');
  await page.click('#bom');
  await page.click('.next');
  await page.click('#dt-check');
  await page.waitForFunction(() => window.__SMT.state.sel.key === 'R1#2');
  assert.match(await page.innerText('.counts'), /剩余 1/);
  await page.click('#btn-csv');
  assert.ok((await download(page, '#bom-csv')).includes(',R1#2,2,1,1'));
  await page.reload();
  assert.ok(await page.isChecked('[data-d="R1"] input'));
  assert.ok(!await page.isChecked('[data-d="R1#2"] input'));
  await page.click('[data-d="R1#2"] input');
  assert.equal(await page.innerText('#ptext'), '2 / 4');
  await page.close();
}

async function revisedBoard() {
  const page = await open();
  await page.click('[data-d="R1"] input');
  const data = JSON.parse(await readFile(path.join(root, 'disp_kicad/pcb_data.json'), 'utf8'));
  const part = data.components.find(c => c.d === 'C1');
  data.components[0].mpn = '   ';
  data.components[0].value = '10k';
  data.components[0].comment = '=A1,"B"\rbackup';
  part.value = '1µF';
  part.comment = '=A1,"B"\rtest';
  part.rot = -22.5;
  part.mpn = '=中文,"电容"\n<img src=x>';
  data.title = '实验板 <script>test</script>';
  const input = path.join(root, 'revision.json');
  await writeFile(input, JSON.stringify(data));
  execFileSync(process.env.PYTHON || 'python3', ['scripts/build_html.py', input, html, '--no-readme']);
  await page.reload();
  assert.equal(await page.innerText('#ptext'), '0 / 3');
  await page.fill('#search', 'R1');
  const [fallback] = await checkBoard(page, 'filtered', 1);
  assert.ok(fallback.includes(`"'=A1,""B""\rbackup"`));
  await page.fill('#search', '1uf');
  const [row] = await checkBoard(page, 'filtered', 1);
  assert.ok(row.includes(`1µF,"'=中文,""电容""\n<img src=x>",`));
  assert.ok(row.endsWith(',-15.000,337.5,2,'));
  await page.click('#bom');
  assert.deepEqual(await checkBoard(page, 'filtered', 1), [row]);
  await page.click('.next');
  await page.click('#dt-check');
  assert.ok(await page.isDisabled('.next'));
  await page.check('#only-unplaced');
  assert.equal(await page.locator('.group').count(), 0);
  await page.click('#btn-csv');
  const bomCsv = await download(page, '#bom-csv');
  assert.ok(bomCsv.includes(`"'=中文,""电容""\n<img src=x>"`));
  await page.click('#btn-csv');
  await page.setContent(await download(page, '#report'));
  assert.equal(await page.locator('img,script').count(), 0);
  assert.match(await page.innerText('h1'), /实验板 <script>/);
  assert.ok((await page.textContent('tbody')).includes(part.mpn));
  await page.close();
}

async function bom(mobile) {
  const page = await open(mobile);
  const activate = selector => mobile ? page.tap(selector) : page.click(selector);
  if (mobile) await activate('#bom');
  else await page.keyboard.press('g');
  await page.fill('#search', '10k 0805');
  assert.equal(await page.locator('.group').count(), 1);
  assert.equal(await page.locator('.group input').count(), 0);
  assert.match(await page.innerText('.counts'), /共 8\s+已贴 0\s+剩余 8/);
  if (mobile) await activate('.overview');
  else await page.press('.overview', 'Enter');
  assert.equal(await page.innerText('.group.sel strong'), '10k');
  assert.equal(await page.innerText('#detail .des'), 'R3');
  assert.equal(await page.innerText('#ptext'), '0 / 45');
  assert.ok(await page.evaluate(() => {
    const canvas = document.querySelector('#cv');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let cyan = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 88 && pixels[i + 1] === 217 && pixels[i + 2] === 255) cyan++;
    }
    return cyan > 10;
  }));
  await activate('.next');
  assert.equal(await page.innerText('#detail .des'), 'R4');
  assert.equal(await page.innerText('#ptext'), '0 / 45');
  await activate('#dt-check');
  await page.waitForFunction(() => window.__SMT.state.sel.d === 'R5');
  assert.match(await page.innerText('.counts'), /共 8\s+已贴 1\s+剩余 7/);
  await activate('#bom');
  assert.ok(await page.isChecked('[data-d="R4"] input'));
  await activate('#bom');
  await page.fill('#search', 'R0805');
  await activate('.group.sel .overview');
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#toast')).opacity === '0');
  await page.screenshot({ path: path.join(root, mobile ? 'bom-mobile.png' : 'bom-desktop.png') });
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 568 });
    await activate('.group.sel .next');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.innerText('#ptext'), '1 / 45');
  } else {
    await page.keyboard.press('n');
    assert.equal(await page.innerText('#detail .des'), 'R5');
    await page.click('#btn-csv');
    const csv = await download(page, '#bom-csv');
    assert.ok(csv.startsWith('\ufeff值,封装,型号,层,未贴位号,总数,已贴,未贴'));
    assert.equal(csv.split('\r\n').length, 22);
    assert.match(csv, /10k,R0805,10k,顶层,R3、R5、R6、R9、R14、R17、R18,8,1,7/);
    await page.click('#btn-csv');
    const report = await download(page, '#report');
    await page.setContent(report);
    assert.equal(await page.locator('tbody tr').count(), 21);
    assert.match(await page.innerText('p'), /共 45 颗 · 已贴 1 · 未贴 44/);
    const row = page.locator('tbody tr').filter({ hasText: 'R3、R5' });
    assert.deepEqual((await row.locator('td').allTextContents()).slice(-3), ['8', '1', '7']);
    const pdf = await page.pdf({ preferCSSPageSize: true });
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  }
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
  if (mobile) await activate('#dt-check');
  else await page.click('[data-d="R14"] input');
  await page.waitForFunction(() => window.__SMT.state.sel.d !== 'R14');
  if (!mobile) {
    await page.keyboard.press('Space');
    assert.ok(await page.isChecked('[data-d="R14"] input'));
    assert.equal(await page.locator('.row input:checked').count(), 2);
    await page.keyboard.press('Space');
  }
  await activate('#only-unplaced');
  assert.equal(await page.locator('[data-d="R14"]').count(), 0);
  await activate('#only-unplaced');
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#toast')).opacity === '0');
  await page.screenshot({ path: path.join(root, mobile ? 'mobile.png' : 'desktop.png') });
  if (mobile) {
    for (const [width, height] of [[390, 844], [320, 568], [500, 360], [568, 320], [844, 390]]) {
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
  await repeatedReferences();
  await coincidentParts();
  await copyFile(path.join(root, 'disp_easyeda_pro/Daaga1.3V_贴片定位图.html'), html);
  const mouse = await open();
  await mouse.setViewportSize({ width: 390, height: 600 });
  await mouse.fill('#search', '10k');
  await mouse.click('[data-d="R3"] .des');
  assert.equal(await mouse.innerText('#detail .des'), 'R3');
  await mouse.close();
  await layout(false);
  await layout(true);
  await bom(false);
  await bom(true);
  assert.deepEqual(errors, []);
  console.log('V2 offline desktop, touch, search, progress and downloads passed');
} finally {
  await browser.close();
}
