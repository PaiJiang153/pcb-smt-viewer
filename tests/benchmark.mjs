// From repo root: node tests/benchmark.mjs [directory containing scripts/build_html.py]
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', {
  paths: [process.env.PLAYWRIGHT_MODULE_DIR || process.cwd()]
}));

const board = {
  title: 'Bench 5000', bbox: [0, 0, 400, 150],
  outline: [[[0, 0], [400, 0], [400, 150], [0, 150], [0, 0]]],
  components: [], pads: [], tracks: [], filltracks: [], arcs: [], vias: [],
  silk: [], silkarcs: [], polygons: []
};
for (let i = 0; i < 5000; i++) {
  const x = (i % 100) * 4 + 2;
  const y = Math.floor(i / 100) * 3 + 1.5;
  const value = (i % 100 + 1) + 'k';
  board.components.push({
    d: 'R' + (i + 1), side: 'top', fp: '0603', value, comment: 'RES-' + value,
    x, y, rot: 0, np: 2, bb: [x - 1.2, y - 0.5, x + 1.2, y + 0.5]
  });
  for (const offset of [-0.8, 0.8]) {
    board.pads.push({ c: i, x: x + offset, y, w: 0.8, h: 1, s: 2, r: 0,
      l: 'TOP', p: offset < 0 ? '1' : '2', hole: 0 });
  }
}

const dir = await mkdtemp(path.join(tmpdir(), 'smt-bench-'));
const html = path.join(dir, 'bench.html');
const input = path.join(dir, 'bench.json');
const browser = await chromium.launch();
try {
  await writeFile(input, JSON.stringify(board));
  const builder = path.resolve(process.argv[2] || '.', 'scripts/build_html.py');
  execFileSync(process.env.PYTHON || 'python3', [builder, input, html, '--no-readme']);
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => { throw error; });
  await page.goto(pathToFileURL(html).href);
  await page.waitForFunction(() => window.__SMT_READY);
  const samples = await page.evaluate(() => {
    const input = document.querySelector('#search');
    const list = document.querySelector('#list');
    const results = { search: [], select: [] };
    function search(q) {
      input.value = q;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function measure(key, action, round) {
      const start = performance.now();
      action();
      void list.scrollHeight; // include synchronous layout, exclude deferred paint
      if (round >= 2) results[key].push(performance.now() - start);
    }
    for (let round = 0; round < 11; round++) {
      search('100k');
      void list.scrollHeight;
      measure('search', () => search('0603'), round);
      const d = round % 2 ? 'R2' : 'R3';
      measure('select', () => list.querySelector('[data-d="' + d + '"] .des').click(), round);
      if (window.__SMT.state.sel.d !== d) throw Error('incorrect selection');
    }
    return { results, mounted: list.querySelectorAll('.row').length };
  });
  console.log('Chromium', browser.version(), 'mounted rows', samples.mounted);
  for (const [name, timings] of Object.entries(samples.results)) {
    timings.sort((a, b) => a - b);
    console.log(name, 'median (ms)', timings[4].toFixed(1), timings.map(t => t.toFixed(1)));
  }
  if (!process.argv[2]) {
    assert.equal(samples.mounted, 60);
    assert.equal(await page.innerText('#results'), '5000 项');
    await page.click('#page-next');
    assert.equal(await page.innerText('.row:first-child .des'), 'R61');
    await page.click('#bom');
    assert.equal(await page.innerText('#results'), '100 组');
    await page.click('#page-next');
    assert.equal(await page.locator('.group').count(), 40);
    await page.click('.group:first-child .next');
    assert.equal(await page.innerText('#detail .des'), 'R61');
    await page.click('#bom');
    await page.fill('#search', 'R5000');
    assert.equal(await page.innerText('#detail .des'), 'R5000');
  }
} finally {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
