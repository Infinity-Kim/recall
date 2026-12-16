'use strict';
// Playwright-обход: граф (обзор, узел, фильтры, окрестность, путь), тренажёры (схема: собрать -> проверить ->
// исправить -> сдать; estimate, scenario, order). Скриншоты - в --out.
// Запуск: heavy.sh node test/trainers-harness/walk.js --url http://127.0.0.1:4391 --out <папка>
// playwright берётся из node_modules или из кэша npx (npx -y playwright@latest --version кладёт его туда).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {}
  const root = path.join(os.homedir(), '.npm', '_npx');
  const found = fs.readdirSync(root).map((d) => path.join(root, d, 'node_modules', 'playwright'))
    .filter((p) => fs.existsSync(path.join(p, 'package.json')))
    .map((p) => ({ p, v: require(path.join(p, 'package.json')).version.split('.').map(Number) }))
    .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
  if (!found.length) throw new Error('playwright не найден: запусти npx -y playwright@latest --version');
  return require(found[0].p);
}

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, x, i, arr) => (x.startsWith('--') ? [...acc, [x.slice(2), arr[i + 1]]] : acc), []));
const URL0 = args.url || 'http://127.0.0.1:4391';
const OUT = args.out || path.join(os.homedir(), '.claude/state/recall-friend/shots/app-trainers');
fs.mkdirSync(OUT, { recursive: true });
const log = [];
const errors = [];

(async () => {
  const { chromium } = loadPlaywright();
  // Свежий playwright из npx может ждать браузер, которого нет в кэше: тогда берём установленный Chrome.
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  const shot = async (name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    log.push(name);
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`${name}: ${e.message.split('\n')[0]}`);
      await page.screenshot({ path: path.join(OUT, `ERR-${name}.png`) }).catch(() => {});
    }
  };

  // ── граф ──
  await step('graph', async () => {
    await page.goto(`${URL0}/#/graph`);
    await page.waitForSelector('.kn', { timeout: 10000 });
    await shot('01-graph-overview');
    await page.locator('.kn.st-learning').first().click();
    await page.waitForSelector('.kg-side h3:has-text("Учить с наставником")');
    await shot('02-graph-node');
    await page.click('.kg-chips .chip:has-text("Базы данных")');
    await shot('03-graph-section-filter');
    await page.click('.kg-chips .chip:has-text("Все секции")');
    await page.click('.kg-bar .seg .btn:has-text("2")');
    await shot('04-graph-turn2');
    await page.click('.kg-bar .seg .btn:has-text("Все")');
    await page.click('.kg-today');
    await shot('05-graph-today');
    await page.click('.kg-today');
    // Узел за краем холста не кликнуть: берём закрытый узел, который виден целиком.
    const pt = await page.evaluate(() => {
      const box = document.querySelector('.kg-canvas svg, .kg-body svg').getBoundingClientRect();
      const inside = [...document.querySelectorAll('.kn.st-locked')].map((n) => n.getBoundingClientRect())
        .filter((r) => r.left > box.left + 20 && r.right < box.right - 20 && r.top > box.top + 20 && r.bottom < box.bottom - 20);
      const r = inside[Math.floor(inside.length / 2)];
      return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (!pt) throw new Error('нет видимого закрытого узла');
    await page.mouse.dblclick(pt.x, pt.y);
    await shot('06-graph-ego');
    await page.click('.kg-mode .btn:has-text("Путь к цели")');
    await page.waitForSelector('.kg-path');
    await shot('07-graph-path');
    await page.goto(`${URL0}/#/graph?node=db.replication`);
    await page.waitForSelector('.kn.sel', { timeout: 5000 });
    await shot('08-graph-deeplink');
    await page.click('#theme');
    await page.click('.kg-mode .btn:has-text("Весь граф")');
    await shot('09-graph-dark');
    await page.click('#theme');
  });

  // ── тренажёры: список ──
  await step('list', async () => {
    await page.goto(`${URL0}/#/schema`);
    await page.waitForSelector('.tr-row');
    await shot('10-trainers-list');
  });

  // ── схема: собрать -> проверить -> исправить -> сдать ──
  await step('schema', async () => {
    await page.goto(`${URL0}/#/schema?trainer=fund-pastebin`);
    await page.waitForSelector('.se-svg');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('.se-svg');
    const canvas = page.locator('.se-svg');
    const box = await canvas.boundingBox();
    const drop = async (type, x, y) => {
      await page.locator(`.se-pal[data-type="${type}"]`).dragTo(canvas, { targetPosition: { x, y } });
    };
    await drop('client', 110, 160);
    await drop('service', 330, 160);
    await drop('db_primary', 560, 160);
    const port = async (from, to) => {
      const p = await page.locator(`[data-port="${from}"]`).boundingBox();
      const t = await page.locator(`[data-node="${to}"] .se-box`).boundingBox();
      await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
      await page.mouse.down();
      await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 8 });
      await page.mouse.up();
    };
    await port('client1', 'service1');
    await port('service1', 'db_primary1');
    await shot('11-schema-built');
    await page.click('.se-toolbar .btn:has-text("Проверить")');
    await page.waitForSelector('.se-result');
    await shot('12-schema-violations');
    await page.locator('.se-viol .btn:has-text("Подсказка")').first().click();
    await page.locator('.se-viol').first().click();
    await shot('13-schema-hint');
    // исправить: балансировщик между клиентом и сервисом, 2 экземпляра сервиса
    await page.locator('.se-elabel').first().click();
    await page.click('.se-insp .se-del');
    await drop('lb', 220, 300);
    await port('client1', 'lb1');
    await port('lb1', 'service1');
    await page.locator('[data-node="service1"] .se-box').click();
    await page.click('.se-insp .btn[aria-label="Больше"]');
    await page.click('.se-toolbar .btn:has-text("Проверить")');
    await shot('14-schema-fixed');
    await page.click('.se-toolbar .btn:has-text("Нагрузка")');
    await page.selectOption('.se-load', '3');
    await shot('15-schema-sim-x3');
    await page.selectOption('.se-load', '1');
    await page.click('.se-toolbar .btn:has-text("Сдать")');
    await page.waitForSelector('.se-debrief .panel');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '16-schema-debrief.png'), fullPage: true });
    log.push('16-schema-debrief');
    const dl = page.waitForEvent('download', { timeout: 3000 });
    await page.locator('.se-toolbar .btn:has-text("Экспорт JSON")').click();
    const file = await dl;
    await file.saveAs(path.join(OUT, 'export-fund-pastebin.json'));
  });

  // ── estimate ──
  await step('estimate', async () => {
    await page.goto(`${URL0}/#/schema?trainer=fund-estimate-feed`);
    await page.waitForSelector('.qz-in');
    const vals = ['3500', '10k', '7', '5000', '7 300'];
    const ins = page.locator('.qz-in');
    for (let i = 0; i < vals.length; i++) await ins.nth(i).fill(vals[i]);
    await shot('17-estimate-filled');
    await page.click('.qz .btn:has-text("Проверить")');
    await page.waitForSelector('.qz-score');
    await page.screenshot({ path: path.join(OUT, '18-estimate-result.png'), fullPage: true });
    log.push('18-estimate-result');
  });

  // ── scenario ──
  await step('scenario', async () => {
    await page.goto(`${URL0}/#/schema?trainer=fund-scenario-replica-lag`);
    await page.waitForSelector('.choice button');
    await shot('19-scenario-step');
    await page.locator('.choice button').nth(1).click();
    await shot('20-scenario-answer');
    for (let i = 0; i < 3; i++) {
      const next = page.locator('.btn:has-text("Дальше"), .btn:has-text("Итог")');
      await next.first().click();
      if (await page.locator('.qz-score').count()) break;
      await page.locator('.choice button').first().click();
    }
    await page.waitForSelector('.qz-score');
    await page.screenshot({ path: path.join(OUT, '21-scenario-result.png'), fullPage: true });
    log.push('21-scenario-result');
  });

  // ── order ──
  await step('order', async () => {
    await page.goto(`${URL0}/#/schema?trainer=fund-order-migration`);
    await page.waitForSelector('.qz-item');
    await shot('22-order');
    await page.locator('.qz-item').nth(2).locator('.btn[aria-label="Выше"]').click();
    await page.click('.qz .btn:has-text("Проверить")');
    await page.waitForSelector('.qz-score');
    await page.screenshot({ path: path.join(OUT, '23-order-result.png'), fullPage: true });
    log.push('23-order-result');
  });

  // попытки сохранились
  const attempts = await page.evaluate(async () => (await (await fetch('/api/attempts')).json()).attempts.map((a) => [a.trainer_id, a.score]));
  await browser.close();
  const res = { shots: log, attempts, errors };
  fs.writeFileSync(path.join(OUT, 'walk.json'), JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res));
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
