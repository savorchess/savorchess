import { chromium } from 'playwright';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const studyUrl = process.argv[2] || 'https://lichess.org/study/efo5UeQO';
const outputDir = resolve('.playwright-output/lichess-study');
await mkdir(outputDir, { recursive: true });
await unlink(resolve(outputDir, 'error.txt')).catch(() => {});

let browser;
try {
  const headed = process.env.LICHESS_HEADED === '1';
  browser = await chromium.launch({ headless: !headed });
  const page = await browser.newPage({ viewport: { width: 1815, height: 900 } });
  const observations = [];

  async function capture(name) {
    await page.waitForTimeout(700);
    await page.screenshot({ path: resolve(outputDir, `${name}.png`) });
    observations.push({
      step: name,
      url: page.url(),
      title: await page.title(),
      activeChapter: await page.locator('.study-list button.active').first().count()
        ? await page.locator('.study-list button.active').first().innerText()
        : null,
      chapters: await page.locator('.study-list button[data-id]').allInnerTexts(),
      moveTree: await page.locator('.tview2').first().count()
        ? await page.locator('.tview2').first().innerText()
        : null,
      visibleText: (await page.locator('body').innerText()).slice(0, 5000),
    });
    await writeFile(resolve(outputDir, 'observations.json'), JSON.stringify(observations, null, 2));
  }

  await page.goto(studyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  try {
    await page.locator('.study-list button[data-id]').first().waitFor({ timeout: headed ? 120000 : 30000 });
  } catch (error) {
    await capture('00-page-without-study');
    throw error;
  }
  await capture('01-opening');

  const moves = page.locator('.tview2 move:not(.empty)');
  if (await moves.count()) {
    await moves.first().click();
    await capture('02-first-move');
    if (await moves.count() > 3) {
      await moves.nth(3).click();
      await capture('03-later-move');
    }
  }

  const variation = page.locator('.tview2 interrupt move:not(.empty)').first();
  if (await variation.count()) {
    await variation.click();
    await capture('04-variation');
  }

  const chapters = page.locator('.study-list button[data-id]');
  if (await chapters.count() > 1) {
    await chapters.nth(1).click();
    await capture('05-another-chapter');
  }

  console.log(`Saved screenshots and observations in ${outputDir}`);
} catch (error) {
  await writeFile(resolve(outputDir, 'error.txt'), error instanceof Error ? error.stack || error.message : String(error));
  console.error(`Recorded failure in ${resolve(outputDir, 'error.txt')}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
