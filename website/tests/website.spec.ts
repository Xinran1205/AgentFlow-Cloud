import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { cells, height, sample, rise } from '../src/illustration/field';
import { chooseReplica, replay, reviewSchedule } from '../src/illustration/decisions';
import { cluster } from '../src/illustration/fleet';

test('英文默认，语言可切换，指南保留页面和语言', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const menu = page.locator('.language summary');
  await menu.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(page.locator('.language a').first()).toBeHidden();
  await menu.click();
  await page.getByRole('link', { name: '简体中文' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await page.locator('.hero .primary').click();
  await expect(page).toHaveURL(/\/zh\/docs\/$/);
  await expect(page.locator('article')).toContainText('node tools/control-test.mjs');
  await menu.click();
  await page.getByRole('link', { name: 'English' }).click();
  await expect(page.locator('h1')).toHaveText('Quickstart');
  await expect(page.locator('article')).toContainText('fixture-2');
});

test('模拟状态计数与绘制边界', () => {
  expect(cells.length).toBe(336);
  for (const cell of cells) {
    expect(cell.base + rise).toBeLessThan(height);
    for (let t = 0; t <= 60; t += .4) {
      if (sample(cell, t).y < rise) throw Error('Clipped crest');
    }
  }
});

test('可暂停、聚焦任务状态，离屏停止，返回不取消暂停', async ({ page }) => {
  await page.goto('./');
  const canvas = page.locator('canvas[data-ready]');
  const frame = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  const pause = page.getByRole('button', { name: 'Pause animation' });
  await pause.click();
  const still = await frame();
  const queued = page.getByRole('button', { name: 'Queued', exact: true });
  await queued.click();
  await expect(queued).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.hero output')).toContainText('Example · 53 runs');
  expect((await frame()) === still).toBeFalsy();
  await queued.click();
  await expect(page.locator('.hero output')).toBeEmpty();
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(canvas).not.toBeInViewport();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(canvas).toBeInViewport();
  expect((await frame()) === still).toBeTruthy();
  await page.getByRole('button', { name: 'Play animation' }).click();
  await expect.poll(async () => (await frame()) !== still).toBeTruthy();
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(canvas).not.toBeInViewport();
  await page.waitForTimeout(150);
  const hidden = await frame();
  await page.waitForTimeout(200);
  expect((await frame()) === hidden).toBeTruthy();
});

test('两个调用共用同一个名额，保持各自的测试依赖，交付时间与期限对应', () => {
  for (const policy of [false,true]) {
    const {runs:[a,b], onTime} = reviewSchedule(policy);
    expect([a.modelStart,b.modelStart].sort()).toEqual([0,6]);
    expect(a.model + b.model).toBe(12);
    expect(a.checkStart).toBe(0);
    expect(b.checkStart).toBe(b.modelStart + b.model);
    expect([a.finish,b.finish,onTime]).toEqual(policy ? [12,14,2] : [12,20,1]);
  }
});

test('缓存命中和拥堵时的选择不同，队列清空且回放没有丢弃请求', () => {
  for (const busy of [false,true]) {
    const {replicas,selected} = chooseReplica(busy);
    expect(selected).toBe(busy ? 1 : 0);
    expect(replicas[selected].total).toBe(Math.min(...replicas.map(r => r.queue+r.prefill)));
    const result = replay(busy);
    expect(result.processed).toBe(488);
    expect(result.history.at(-1)).toBe(0);
    expect([result.chat,result.batch]).toEqual(busy ? [4,19] : [14,13]);
  }
});

test('桌面中英文首页约六至七屏，移动端允许按内容延展', async ({page}) => {
  for (const url of ['./', './zh/']) {
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    for (const [width,height] of [[1440,900],[1280,800],[1366,768],[1920,1080],[390,844]]) {
      await page.setViewportSize({width,height});
      const screens = await page.evaluate(() => document.documentElement.scrollHeight/innerHeight);
      expect(screens, url+' '+width).toBeGreaterThanOrEqual(6);
      expect(screens, url+' '+width).toBeLessThanOrEqual(width < 600 ? 7.5 : 7.1);
    }
  }
});

for (const width of [390, 1440]) {
  test('集群状态与负载一致，调度对比支持反向滚动和手选 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('./');
    await expect(page.locator('h1')).toContainText('The control plane');
    await expect(page.locator('body')).not.toContainText(/Developer preview|Worker A|A thousand agents/);
    const fleet = page.locator('#fleet');
    await fleet.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    for (const i of [0,2,1]) {
      const block = fleet.locator('button').nth(i);
      await block.press('Enter');
      await expect(block).toHaveAttribute('aria-pressed','true');
      await expect(fleet.locator('figcaption b:visible')).toHaveText(cluster(i).counts.map(String));
      await expect.poll(() => block.locator('img').evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBeGreaterThan(0);
    }
    const stage = page.locator('#how-it-works');
    const scrollToSchedule = () => stage.evaluate(el => el.scrollIntoView({block:'start',behavior:'instant'}));
    await expect(stage).toHaveAttribute('data-view','0');
    await scrollToSchedule();
    await expect(stage).toHaveAttribute('data-view','1');
    await expect(stage.locator('.finish:visible')).toHaveText(['12s','14s']);
    await fleet.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await expect(stage).toHaveAttribute('data-view','0');
    await page.locator('.actions a').last().click();
    await expect(stage.locator('.switch')).toBeInViewport();
    await expect(stage).toHaveAttribute('data-view','1');
    await stage.locator('button').first().click();
    await expect(stage.locator('.finish:visible')).toHaveText(['12s','20s']);
    await scrollToSchedule();
    await stage.locator('summary').click();
    await expect(stage.locator('details p')).toContainText('in parallel');
    await expect(stage).toHaveAttribute('data-view','0');
    await stage.locator('button').last().press('Space');
    await expect(stage.locator('strong:visible')).toContainText('2 / 2');
  });

  test('路由选择、策略推演与执行记录可独立操作 ' + width, async ({page}) => {
    await page.setViewportSize({width,height:850});
    await page.goto('./zh/#inference');
    const gpu = page.locator('#inference');
    await expect(gpu.locator('.selected:visible')).toContainText('GPU 01');
    await gpu.locator('button').last().click();
    await expect(gpu.locator('.selected:visible')).toContainText('GPU 02');
    await expect(gpu.locator('.selected:visible td').last()).toHaveText('480 ms');
    const ai = page.locator('#intelligence');
    await expect(ai.locator('.metrics b:visible')).toHaveText(['14s','13s']);
    await ai.locator('button').last().press('Enter');
    await expect(ai.locator('.metrics b:visible')).toHaveText(['14s → 4s','13s → 19s']);
    await ai.locator('summary').click();
    await expect(ai.locator('details p')).toContainText('退回原策略');
    await expect(gpu.locator('.selected:visible')).toContainText('GPU 02');
    await page.locator('#execution summary').nth(1).click();
    await expect(page.locator('#execution details[open] p')).toContainText('只读任务');
    await page.locator('#execution a').click();
    await expect(page).toHaveURL(/zh\/docs\/#handoff/);
  });

  test('滚动回看和重载保持任务交接步骤 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('./docs/#handoff');
    const story = page.locator('#handoff');
    const readout = story.locator('.line:visible');
    await expect(story.locator('figure')).toBeInViewport({ ratio: .8 });
    await expect(readout).toContainText('Worker A running');
    const next = page.getByRole('button', { name: 'Next step' });
    await next.click();
    await expect(readout).toContainText('Worker B running');
    await next.click();
    await expect(readout).toContainText('Report accepted');
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: 'Previous step' }).click();
    await expect(readout).toContainText('Worker B running');
    await page.waitForTimeout(550);
    await page.reload();
    await expect(readout).toContainText('Worker B running');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect(readout).toContainText('Worker A running');
  });
}

test('移动菜单、同页链接、复制与常见问题', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text: string) { document.body.dataset.clip = text; },
    } });
  });
  await page.goto('./');
  await page.locator('.mobile summary').click();
  await page.locator('.mobile a[href$="/#developers"]').click();
  await expect(page.locator('.mobile nav')).toBeHidden();
  const copy = page.getByRole('button', { name: 'Copy code' });
  await expect(copy).toBeInViewport();
  await page.locator('.picker button').nth(1).click();
  await expect(page.locator('pre:visible')).toContainText('Check PR 812');
  await copy.click();
  await expect(page.locator('.example:visible .notice')).toHaveText('Copied');
  await expect(page.locator('body')).toHaveAttribute('data-clip', await page.locator('pre:visible').innerText());
  const why = page.locator('#faq summary').first();
  await why.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#faq details[open] p')).toBeVisible();
  await page.getByRole('link', { name: 'Read the API guide' }).click();
  await expect(page.locator('#api')).toBeInViewport();
});

test('减弱动态效果，画布不可用与脚本禁用', async ({ browser }) => {
  for (const mode of ['reduce', 'canvas', 'no-js']) {
    const context = await browser.newContext({
      javaScriptEnabled: mode !== 'no-js',
      reducedMotion: mode === 'reduce' ? 'reduce' : 'no-preference',
    });
    if (mode === 'canvas') await context.addInitScript(() => {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    });
    const page = await context.newPage();
    await page.goto('./zh/');
    await expect(page.locator('.playback')).toBeHidden();
    if (mode !== 'reduce') await expect(page.locator('.scene img')).toHaveCSS('opacity', '1');
    await expect(page.locator('body')).not.toContainText(/开发者预览|Worker A/);
    if (mode === 'no-js') {
      await expect(page.locator('.switch:visible')).toHaveCount(0);
      await page.locator('#how-it-works summary').click();
      await expect(page.locator('#how-it-works details p')).toContainText('第 20 秒提前到第 14 秒');
      await expect(page.locator('#intelligence .fallback')).toBeVisible();
      await expect(page.locator('#intelligence .fallback')).toContainText('19 秒');
    }
    if (mode === 'reduce') {
      const schedule = page.locator('#how-it-works');
      await expect(page.locator('#intelligence .fallback')).toBeHidden();
      await expect(schedule).toHaveAttribute('data-view','1');
      await schedule.locator('button').first().click();
      await expect(schedule).toHaveAttribute('data-view','0');
      await expect(schedule.locator('.model').first()).toHaveCSS('transition-duration', '0s');
    }
    await page.locator('.hero .primary').click();
    await expect(page.locator('article')).toContainText('node tools/control-test.mjs');
    await expect(page.locator('.story li')).toHaveCount(3);
    if (mode !== 'canvas') {
      await expect(page.locator('.controls')).toBeHidden();
      await expect(page.locator('.line-2')).toBeVisible();
      await expect(page.locator('.story figure')).toHaveCSS('position', 'relative');
    }
    await context.close();
  }
});

for (const path of ['/', '/zh/', '/docs/', '/zh/docs/']) {
  test('页面可达、无横向溢出和可检测的无障碍错误 ' + path, async ({ page, request, baseURL }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('.' + path);
    await page.evaluate(() => document.fonts.ready);
    const root = new URL(baseURL!).pathname;
    const outside = await page.locator('[href^="/"], [src^="/"]').evaluateAll((elements, prefix) =>
      elements.map(el => el.getAttribute('href') ?? el.getAttribute('src')!)
        .filter(url => !url.startsWith(prefix)), root);
    expect(outside).toEqual([]);
    const urls = await page.locator('a[href^="/"]').evaluateAll(links => [...new Set(links.map(a => (a as HTMLAnchorElement).href))]);
    for (const url of urls) {
      const response = await request.get(url);
      expect(response.ok(), url).toBeTruthy();
      const { hash } = new URL(url);
      if (hash) expect(await response.text(), url).toContain('id="' + hash.slice(1) + '"');
    }
    for (const width of [1920, 1280, 881, 801, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(results.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    for (const width of [320, 390, 900, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    expect(errors).toEqual([]);
  });
}
