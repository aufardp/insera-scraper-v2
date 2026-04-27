import { chromium } from 'playwright';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
dotenv.config();

const SESSION_FILE = './session.json';
const LOGIN_URL = process.env.OSS_LOGIN_URL || '';
const TARGET_URL = process.env.OSS_URL || '';

async function capture() {
  console.log('\n=== OSS Session Capture Tool ===');
  console.log(`Target: ${TARGET_URL}\n`);
  console.log('1. Browser will open');
  console.log('2. Login with your Telkom account (including OTP if required)');
  console.log('3. Wait until ticket list page is fully loaded');
  console.log('4. Script will auto-detect and save session\n');

  const browser = await chromium.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  });

  const page = await ctx.newPage();
  await page.goto(LOGIN_URL, { timeout: 60000 });

  console.log('Waiting for login...');

  const loginCheck = async (): Promise<boolean> => {
    try {
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      const url = page.url();
      if (url.includes('/login')) return false;
      const len = (await page.content()).length;
      return len > 8000;
    } catch {
      return false;
    }
  };

  for (let i = 0; i < 60; i++) {
    if (await loginCheck()) {
      console.log(`\nLogin successful! URL: ${page.url().slice(0, 60)}`);
      break;
    }
    process.stdout.write(`\rWaiting... ${(i + 1) * 5}s`);
  }

  const state = await ctx.storageState();
  const sessionData = {
    cookies: state.cookies,
    origins: state.origins,
    savedAt: new Date().toISOString(),
  };

  fs.writeFileSync(SESSION_FILE, JSON.stringify(sessionData, null, 2));
  console.log(`\nSession saved to ${SESSION_FILE}`);
  console.log(`   Cookies: ${state.cookies.length}`);
  console.log('\nRun: npm start\n');

  await browser.close();
}

capture().catch(err => {
  console.error('\nError:', err.message);
  process.exit(1);
});