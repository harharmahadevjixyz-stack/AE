'use strict';

const puppeteer = require('puppeteer');

const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0',
];

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
  { width: 1440, height: 900 },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One bounded browser session = one "view". Dwell, scroll, one click, close.
async function runView(browser, { target, dwell }, hooks) {
  const page = await browser.newPage();
  try {
    await page.setUserAgent(pick(UA_POOL));
    await page.setViewport(pick(VIEWPORTS));
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await sleep(dwell * 1000);

    // Human-ish scroll: 3–6 steps, partial viewport each.
    const steps = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < steps; i += 1) {
      const delta = 200 + Math.floor(Math.random() * 500);
      await page.evaluate((d) => window.scrollBy(0, d), delta);
      hooks.onScroll();
      await sleep(400 + Math.floor(Math.random() * 1200));
    }

    // One in-page anchor click, if one is visible and safe to click.
    const clicked = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a[href]')).filter((a) => {
        const r = a.getBoundingClientRect();
        return r.top >= 0 && r.top < window.innerHeight && r.width > 0 && r.height > 0;
      });
      if (!anchors.length) return false;
      anchors[Math.floor(Math.random() * anchors.length)].click();
      return true;
    });
    if (clicked) hooks.onClick();

    hooks.onView();
    await sleep(500);
  } finally {
    await page.close().catch(() => {});
  }
}

// Fixed pool of `tabs` browsers; each slot pulls the next view until the cap.
async function runJob({ target, cap, dwell, tabs, proxies }, hooks) {
  const browsers = [];
  let issued = 0;
  let stopped = false;

  try {
    for (let i = 0; i < tabs; i += 1) {
      const args = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
      const proxy = proxies.length ? proxies[i % proxies.length] : null;
      if (proxy) args.push(`--proxy-server=${proxy}`);
      browsers.push(await puppeteer.launch({ headless: 'new', args }));
    }

    await Promise.all(
      browsers.map(async (browser, slot) => {
        while (!stopped) {
          if (issued >= cap) { stopped = true; break; }
          issued += 1;
          try {
            await runView(browser, { target, dwell }, hooks);
          } catch {
            // Fail closed: a dead tab doesn't burn the cap, it just retries.
            issued -= 1;
            await sleep(2000);
          }
        }
      })
    );
  } finally {
    await Promise.all(browsers.map((b) => b.close().catch(() => {})));
    hooks.onDone();
  }
}

module.exports = { runJob };
