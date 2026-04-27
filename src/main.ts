import Redis from "ioredis";
import { ENV } from "./config/env.js";
import { AuthService } from "./services/auth.js";
import { ScraperService } from "./services/scraper.js";
import { SheetsService } from "./services/sheets.js";
import { AlertService } from "./services/alerts.js";
import { DedupService } from "./utils/dedup.js";
import { JobQueue } from "./queue/jobQueue.js";
import { logger } from "./utils/logger.js";
import { CycleStats } from "./types/index.js";

const MOD = "App";

class App {
  private redis: Redis;
  private auth: AuthService;
  private scraper: ScraperService;
  private dedup: DedupService;
  private sheets: SheetsService;
  private alerts: AlertService;
  private queue: JobQueue;

  constructor() {
    this.redis = new Redis({
      host: ENV.REDIS_HOST,
      port: ENV.REDIS_PORT,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });
    this.alerts = new AlertService();
    this.auth = new AuthService(this.alerts);
    this.scraper = new ScraperService(this.auth);
    this.dedup = new DedupService(this.redis);
    this.sheets = new SheetsService(this.dedup);
    this.queue = new JobQueue(
      this.redis,
      this.scraper,
      this.sheets,
      this.auth,
      this.alerts,
    );
  }

  async initialize(): Promise<void> {
    logger.info(MOD, "=== OSS Incident Scraper v2.0 ===");
    await this.auth.ensureValidSession();
    await this.sheets.initialize();
    await this.queue.start();
    logger.info(MOD, "Initialized successfully");
  }

  async runOneBatch(): Promise<CycleStats> {
    const batchId = new Date().toISOString().replace(/[:.]/g, "-");
    const startTime = new Date();

    this.queue.clearStats();
    this.sheets.clearRowCountCache();

    logger.info(MOD, `=== BATCH START: ${batchId} ===`);
    await this.alerts.send("BATCH_START", { BatchId: batchId });

    const totalPagesResult = await this.scraper.discoverTotalPages();
    if (totalPagesResult.pages === 0) {
      logger.warn(
        MOD,
        "Could not discover total pages. Session might be invalid.",
      );
      await this.auth.ensureValidSession();
      return this.runOneBatch();
    }

    const totalRows = totalPagesResult.totalRows;
    const totalPages = totalPagesResult.pages;

    await this.queue.addJobs(totalPages, batchId);
    await this.queue.waitUntilEmpty();
    await this.queue.flushBuffer();

    const stats = this.queue.getStats();
    const writeStats = this.queue.getWriteStats();
    const dupStats = await this.dedup.getStats();
    const endTime = new Date();
    const durationMin = Math.round(
      (endTime.getTime() - startTime.getTime()) / 60000,
    );

    const cycleStats: CycleStats = {
      cycleId: batchId,
      startTime,
      endTime,
      totalPages,
      totalTickets: stats.tickets,
      newTickets: stats.written,
      updatedTickets: stats.updated,
      skippedTickets: stats.skipped,
      errors: stats.errors,
      sheetsUpdated: writeStats,
    };

    await this.alerts.sendCycleComplete({
      batchId,
      duration: durationMin,
      pages: totalPages,
      totalTickets: stats.tickets,
      totalRows: totalRows,
      written: stats.written,
      updated: stats.updated,
      skipped: stats.skipped,
      errors: stats.errors,
      dedupTracked: dupStats.total,
      byBranch: writeStats,
    });

    logger.info(MOD, `=== BATCH COMPLETE: ${batchId} (${durationMin} min) ===`);
    return cycleStats;
  }

  async runForever(): Promise<void> {
    await this.alerts.send("START", {
      Mode: "Continuous",
      Interval: `${ENV.CYCLE_INTERVAL_MS / 60000} menit`,
    });

    let batchCount = 0;
    while (true) {
      const start = Date.now();
      batchCount++;
      try {
        await this.runOneBatch();
      } catch (e) {
        const msg = String(e);
        logger.error(MOD, `Batch error: ${msg}`);
        await this.alerts.send("ERROR", { Error: msg.slice(0, 200) });
      }

      const elapsed = Date.now() - start;
      const wait = Math.max(0, ENV.CYCLE_INTERVAL_MS - elapsed);
      logger.info(MOD, `Next batch in ${Math.round(wait / 60000)} minutes`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  async runOnce(): Promise<void> {
    await this.runOneBatch();
    await this.shutdown();
    process.exit(0);
  }

  async shutdown(): Promise<void> {
    logger.info(MOD, "Shutting down...");
    await this.queue.close();
    await this.auth.close();
    await this.redis.quit();
    logger.info(MOD, "Shutdown complete");
  }
}

async function main() {
  const app = new App();
  try {
    await app.initialize();
    if (ENV.IS_CRON_MODE) {
      await app.runOnce();
    } else {
      await app.runForever();
    }
  } catch (e) {
    logger.error("Main", `Fatal: ${String(e)}`);
    await app.shutdown();
    process.exit(1);
  }
}

process.on("SIGTERM", () => {
  logger.info("Main", "SIGTERM received");
  process.exit(0);
});
process.on("SIGINT", () => {
  logger.info("Main", "SIGINT received");
  process.exit(0);
});

main();
