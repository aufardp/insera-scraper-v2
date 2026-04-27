import { Browser, BrowserContext, chromium } from "playwright";
import * as fs from "fs";
import { ENV } from "../config/env.js";
import { SessionData } from "../types/index.js";
import { logger } from "../utils/logger.js";
import { AlertService } from "./alerts.js";

const MOD = "Auth";

export class AuthService {
  private browser: Browser | null = null;
  private alerts: AlertService | null = null;

  constructor(alerts?: AlertService) {
    this.alerts = alerts || null;
  }

  private readSession(): SessionData | null {
    try {
      if (!fs.existsSync(ENV.SESSION_FILE)) return null;
      const raw = fs.readFileSync(ENV.SESSION_FILE, "utf-8");
      const data = JSON.parse(raw) as SessionData;
      if (!data.cookies?.length) return null;
      return data;
    } catch {
      return null;
    }
  }

  private saveSession(state: {
    cookies: SessionData["cookies"];
    origins: SessionData["origins"];
  }): void {
    const data: SessionData = { ...state, savedAt: new Date().toISOString() };
    fs.writeFileSync(ENV.SESSION_FILE, JSON.stringify(data, null, 2));
    logger.info(MOD, `Session saved (${data.cookies.length} cookies)`);
  }

  async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = await chromium.launch({
        headless: true,
        args: [
          "--disable-blink-features=AutomationControlled",
          "--no-sandbox",
          "--disable-dev-shm-usage",
        ],
      });
    }
    return this.browser!;
  }

  async createContext(): Promise<BrowserContext> {
    const browser = await this.getBrowser();
    const ctx = await browser.newContext({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    });
    const session = this.readSession();
    if (session?.cookies) await ctx.addCookies(session.cookies);
    return ctx;
  }

  async verifySession(): Promise<boolean> {
    const session = this.readSession();
    if (!session) return false;

    const ctx = await this.createContext();
    const page = await ctx.newPage();
    try {
      await page.goto(ENV.OSS_URL, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      await page.waitForTimeout(3000);
      const url = page.url();
      const len = (await page.content()).length;
      const valid = !url.includes("/login") && len > 8000;
      logger.info(
        MOD,
        `Session verify: ${valid ? "VALID" : "INVALID"} (url=${url.slice(0, 60)}, len=${len})`,
      );
      if (!valid) {
        await this.alerts?.sendSessionExpired();
      }
      return valid;
    } catch (e) {
      logger.error(MOD, `Verify error: ${String(e)}`);
      return false;
    } finally {
      await page.close();
      await ctx.close();
    }
  }

  async manualLogin(): Promise<void> {
    logger.info(MOD, "=== MANUAL LOGIN REQUIRED ===");
    logger.info(MOD, `1. Browser will open at: ${ENV.OSS_LOGIN_URL}`);
    logger.info(MOD, "2. Login with your account (including OTP if required)");
    logger.info(MOD, "3. Wait until ticket list page is fully loaded");
    logger.info(MOD, "4. Script will auto-detect and save session\n");

    const browser = await chromium.launch({ headless: false });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    await page.goto(ENV.OSS_LOGIN_URL, { timeout: 60000 });

    const loginCheck = async (): Promise<boolean> => {
      try {
        const url = page.url();
        if (url.includes("/login")) return false;
        const len = (await page.content()).length;
        return len > 8000;
      } catch {
        return false;
      }
    };

    let loggedIn = false;
    for (let i = 0; i < 36; i++) {
      if (await loginCheck()) {
        logger.info(
          MOD,
          `Login detected! Content: ${(await page.content()).length} chars`,
        );
        loggedIn = true;
        break;
      }
      await page.waitForTimeout(5000);
      logger.info(MOD, `Waiting... (${(i + 1) * 5}s)`);
    }

    if (!loggedIn) {
      await browser.close();
      throw new Error("Manual login timeout (3 minutes)");
    }

    const state = await ctx.storageState();
    this.saveSession({
      cookies: state.cookies as SessionData["cookies"],
      origins: [],
    });
    await page.close();
    await ctx.close();
    await browser.close();
    logger.info(MOD, "Session saved successfully. App ready to run.");
    await this.alerts?.sendLoginSuccess(process.env.OSS_USERNAME || "user");
  }

  async ensureValidSession(): Promise<void> {
    logger.info(MOD, "Checking session...");
    const valid = await this.verifySession();
    if (!valid) {
      logger.warn(MOD, "Session invalid or expired");
      await this.alerts?.sendSessionExpired();
      await this.manualLogin();
    } else {
      logger.info(MOD, "Session OK");
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }
}
