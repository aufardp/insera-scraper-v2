import { BrowserContext, Page } from "playwright";
import { AuthService } from "./auth.js";
import { ENV } from "../config/env.js";
import { ScrapeResult, TicketRow } from "../types/index.js";
import { logger } from "../utils/logger.js";

const MOD = "Scraper";

export class ScraperService {
  constructor(private auth: AuthService) {}

  buildPageUrl(pageNumber: number): string {
    const base = ENV.OSS_URL;
    if (base.includes("d-5564009-p=")) {
      return base
        .replace(/d-5564009-p=\d+/, `d-5564009-p=${pageNumber}`)
        .replace(/d-5564009-ps=\d+/, `d-5564009-ps=${ENV.PAGE_SIZE}`);
    }
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}d-5564009-p=${pageNumber}&d-5564009-ps=${ENV.PAGE_SIZE}`;
  }

  private async getTotalRows(page: Page): Promise<number> {
    try {
      const text = await page
        .$eval(
          '.displayInfo, .dataDisplayInfo, [class*="displayInfo"], [class*="total"], .pagination',
          (el) => el.textContent || "",
        )
        .catch(() => "");

      const patterns = [
        /[\d,]+(?=\s*items?\s*found)/i,
        /[\d,]+(?=\s*results?\s*found)/i,
        /(\d[\d,]*)\s*(?:records?|rows?|entries?)/i,
        /total[:\s]*(\d[\d,]*)/i,
        /showing\s*(\d[\d,]*)/i,
      ];

      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return parseInt(match[1].replace(/,/g, ""), 10);
      }

      const rows = await page.$$("table tbody tr");
      if (rows.length > 0) return rows.length;

      return 0;
    } catch {
      return 0;
    }
  }

  private async hasNextPage(
    _page: Page,
    currentPage: number,
    totalRows: number,
  ): Promise<boolean> {
    const maxPage = Math.ceil(totalRows / ENV.PAGE_SIZE);
    return currentPage < maxPage;
  }

  private async extractRows(page: Page): Promise<TicketRow[]> {
    await page.waitForSelector("table", { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(2000);

    return page.$$eval("table > tbody > tr", (rows) => {
      const results: Record<string, string>[] = [];
      for (const row of rows) {
        const cells = row.querySelectorAll("td, th, td span");
        if (cells.length < 14) continue;

        const incCell =
          cells[2]?.textContent?.trim() ||
          cells[2]?.querySelector("span")?.textContent?.trim();
        if (!incCell || incCell.length < 3) continue;
        if (!incCell.startsWith("INC")) continue;

        const getText = (idx: number): string => {
          const el = cells[idx];
          return (
            el?.textContent?.trim() ||
            el?.querySelector("span")?.textContent?.trim() ||
            ""
          ).replace(/\n/g, " ");
        };

        const ticket: Record<string, string> = {};
        ticket["INCIDENT"] = getText(2);
        ticket["TTR_CUSTOMER"] = getText(3);
        ticket["SUMMARY"] = getText(4);
        ticket["REPORTED_DATE"] = getText(5);
        ticket["OWNER_GROUP"] = getText(6);
        ticket["OWNER"] = getText(7);
        ticket["CUSTOMER_SEGMENT"] = getText(8);
        ticket["SERVICE_TYPE"] = getText(9);
        ticket["WITEL"] = getText(10);
        ticket["WORKZONE"] = getText(11);
        ticket["STATUS"] = getText(12);
        ticket["STATUS_DATE"] = getText(13);
        ticket["TICKET_ID_GAMAS"] = getText(14);
        ticket["REPORTED_BY"] = getText(15);
        ticket["CONTACT_PHONE"] = getText(16);
        ticket["CONTACT_NAME"] = getText(17);
        ticket["CONTACT_EMAIL"] = getText(18);
        ticket["BOOKING_DATE"] = getText(19);
        ticket["DESCRIPTION_ASSIGMENT"] = getText(20);
        ticket["REPORTED_PRIORITY"] = getText(21);
        ticket["SOURCE_TICKET"] = getText(22);
        ticket["SUBSIDIARY"] = getText(23);
        ticket["EXTERNAL_TICKET_ID"] = getText(24);
        ticket["CHANNEL"] = getText(25);
        ticket["CUSTOMER_TYPE"] = getText(26);
        ticket["CLOSED_BY"] = getText(27);
        ticket["CLOSED_REOPEN_BY"] = getText(28);
        ticket["CUSTOMER_ID"] = getText(29);
        ticket["CUSTOMER_NAME"] = getText(30);
        ticket["SERVICE_ID"] = getText(31);
        ticket["SERVICE_NO"] = getText(32);
        ticket["SLG"] = getText(33);
        ticket["TECHNOLOGY"] = getText(34);
        ticket["LAPUL"] = getText(35);
        ticket["GAUL"] = getText(36);
        ticket["ONU_RX"] = getText(37);
        ticket["PENDING_REASON"] = getText(38);
        ticket["DATEMODIFIED"] = getText(39);
        ticket["INCIDENT_DOMAIN"] = getText(40);
        ticket["REGION"] = getText(41);
        ticket["SYMPTOM"] = getText(42);
        ticket["HIERARCHY_PATH"] = getText(43);
        ticket["SOLUTION"] = getText(44);
        ticket["DESCRIPTION_ACTUAL_SOLUTION"] = getText(45);
        ticket["KODE_PRODUK"] = getText(46);
        ticket["PERANGKAT"] = getText(47);
        ticket["TECHNICIAN"] = getText(48);
        ticket["DEVICE_NAME"] = getText(49);
        ticket["WORKLOG_SUMMARY"] = getText(50);
        ticket["LAST_UPDATE_WORKLOG"] = getText(51);
        ticket["CLASSIFICATION_FLAG"] = getText(52);
        ticket["REALM"] = getText(53);
        ticket["RELATED_TO_GAMAS"] = getText(54);
        ticket["TSC_RESULT"] = getText(55);
        ticket["SCC_RESULT"] = getText(56);
        ticket["TTR_AGENT"] = getText(57);
        ticket["TTR_MITRA"] = getText(58);
        ticket["TTR_NASIONAL"] = getText(59);
        ticket["TTR_PENDING"] = getText(60);
        ticket["TTR_REGION"] = getText(61);
        ticket["TTR_WITEL"] = getText(62);
        ticket["TTR_END_TO_END"] = getText(63);
        ticket["NOTE"] = getText(64);
        ticket["GUARANTE_STATUS"] = getText(65);
        ticket["RESOLVE_DATE"] = getText(66);
        ticket["SN_ONT"] = getText(67);
        ticket["TIPE_ONT"] = getText(68);
        ticket["MANUFACTURE_ONT"] = getText(69);
        ticket["IMPACTED_SITE"] = getText(70);
        ticket["CAUSE"] = getText(71);
        ticket["RESOLUTION"] = getText(72);
        ticket["NOTES_ESKALASI"] = getText(73);
        ticket["RK_INFORMATION"] = getText(74);
        ticket["EXTERNAL_TICKET_TIER_3"] = getText(75);
        ticket["CUSTOMER_CATEGORY"] = getText(76);
        ticket["CLASSIFICATION_PATH"] = getText(77);
        ticket["TERRITORY_NEAR_END"] = getText(78);
        ticket["TERRITORY_FAR_END"] = getText(79);
        ticket["URGENCY"] = getText(80);
        ticket["URGENCY_DESCRIPTION"] = getText(81);

        results.push(ticket);
      }
      return results;
    });
  }

  async scrapePage(
    pageNumber: number,
    ctx: BrowserContext,
  ): Promise<ScrapeResult> {
    const url = this.buildPageUrl(pageNumber);
    const page = await ctx.newPage();
    await page.setDefaultNavigationTimeout(ENV.PAGE_TIMEOUT);
    await page.setDefaultTimeout(ENV.PAGE_TIMEOUT);

    try {
      logger.info(MOD, `Fetching page ${pageNumber}: ${url.slice(0, 80)}...`);

      // Anti-detection delay
      await page.waitForTimeout(2000 + Math.floor(Math.random() * 4000));

      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: ENV.PAGE_TIMEOUT,
      });

      if (page.url().includes("/login")) {
        logger.warn(MOD, "Session expired detected");
        return {
          success: false,
          tickets: [],
          totalRows: 0,
          hasNextPage: false,
          sessionExpired: true,
        };
      }

      const tableLoaded = await page
        .waitForSelector("table tbody tr, table.datalist, #grid", {
          timeout: 15000,
          state: "attached",
        })
        .catch(() => null);

      if (!tableLoaded) {
        await page.waitForLoadState("domcontentloaded");
      }

      await page.waitForTimeout(300 + Math.floor(Math.random() * 500));

      const totalRows = await this.getTotalRows(page);
      const tickets = await this.extractRows(page);
      const nextPage = await this.hasNextPage(page, pageNumber, totalRows);

      logger.info(
        MOD,
        `Page ${pageNumber}: ${tickets.length} tickets, total=${totalRows}, hasNext=${nextPage}`,
      );
      return { success: true, tickets, totalRows, hasNextPage: nextPage };
    } catch (e) {
      const msg = String(e);
      logger.error(MOD, `Page ${pageNumber} error: ${msg}`);
      return {
        success: false,
        tickets: [],
        totalRows: 0,
        hasNextPage: false,
        error: msg,
      };
    } finally {
      await page.close();
    }
  }

  async discoverTotalPages(): Promise<{ pages: number; totalRows: number }> {
    const ctx = await this.auth.createContext();
    try {
      const result = await this.scrapePage(1, ctx);
      if (!result.success || result.sessionExpired)
        return { pages: 0, totalRows: 0 };
      const pages = Math.ceil(result.totalRows / ENV.PAGE_SIZE);
      logger.info(
        MOD,
        `Total pages discovered: ${pages} (${result.totalRows} rows)`,
      );
      return { pages, totalRows: result.totalRows };
    } finally {
      await ctx.close();
    }
  }
}
