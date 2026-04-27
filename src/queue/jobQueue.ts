import { Queue, Worker, Job } from 'bullmq';
import { v4 as uuidv4 } from 'uuid';
import Redis from 'ioredis';
import { JobPayload, TicketRow } from '../types/index.js';
import { ENV } from '../config/env.js';
import { ScraperService } from '../services/scraper.js';
import { SheetsService } from '../services/sheets.js';
import { AuthService } from '../services/auth.js';
import { AlertService } from '../services/alerts.js';
import { logger } from '../utils/logger.js';

const MOD = 'Queue';
const QUEUE_NAME = 'oss-scraper';

class AsyncMutex {
  private locked = false;
  private queue: Array<() => void> = [];

  async acquire(): Promise<void> {
    if (!this.locked) {
      this.locked = true;
      return;
    }
    return new Promise(resolve => this.queue.push(resolve));
  }

  release(): void {
    if (this.queue.length > 0) {
      const next = this.queue.shift()!;
      next();
    } else {
      this.locked = false;
    }
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

export class JobQueue {
  private queue: Queue;
  private worker: Worker | null = null;
  private buffer: TicketRow[] = [];
  private bufferLock = new AsyncMutex();
  private stats = { processed: 0, errors: 0, tickets: 0, written: 0, updated: 0, skipped: 0 };
  private branchStats = new Map<string, number>();
  private branchWriteStats = new Map<string, { written: number; updated: number; skipped: number }>();

  constructor(
    private redis: Redis,
    private scraper: ScraperService,
    private sheets: SheetsService,
    private auth: AuthService,
    private alerts: AlertService,
  ) {
    this.queue = new Queue(QUEUE_NAME, { connection: redis });
  }

  async addJobs(totalPages: number, cycleId: string): Promise<void> {
    const jobs = [];
    for (let p = 1; p <= totalPages; p++) {
      jobs.push({
        name: 'scrape-page',
        data: { pageNumber: p, cycleId, jobId: uuidv4() } as JobPayload,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential' as const, delay: 2000 },
          removeOnComplete: 100,
          removeOnFail: 50,
        },
      });
    }
    await this.queue.addBulk(jobs);
    logger.info(MOD, `Queued ${jobs.length} jobs for cycle ${cycleId}`);
  }

  private updateBranchStats(tickets: TicketRow[]): void {
    for (const t of tickets) {
      const wz = t['WORKZONE'] || 'UNKNOWN';
      const count = this.branchStats.get(wz) || 0;
      this.branchStats.set(wz, count + 1);
    }
  }

  getBranchStats(): Record<string, number> {
    return Object.fromEntries(this.branchStats);
  }

  getWriteStats(): Record<string, { written: number; updated: number; skipped: number }> {
    return Object.fromEntries(this.branchWriteStats);
  }

  clearStats(): void {
    this.stats = { processed: 0, errors: 0, tickets: 0, written: 0, updated: 0, skipped: 0 };
    this.branchStats.clear();
    this.branchWriteStats.clear();
  }

  private async processJob(job: Job<JobPayload>): Promise<void> {
    const { pageNumber, jobId } = job.data;
    let attempts = 0;
    const maxRetries = 3;
    let lastError: Error | null = null;

    while (attempts < maxRetries) {
      const ctx = await this.auth.createContext();
      try {
        const result = await this.scraper.scrapePage(pageNumber, ctx);

        if (result.sessionExpired) {
          logger.warn(MOD, `Session expired at page ${pageNumber}`);
          await this.alerts.send('SESSION_EXPIRED');
          const valid = await this.auth.verifySession();
          await ctx.close();
          if (!valid) throw new Error('SESSION_EXPIRED');
          continue;
        }

        if (result.success && result.tickets.length > 0) {
          this.updateBranchStats(result.tickets);
          const shouldFlush = await this.bufferLock.run(async () => {
            this.buffer.push(...result.tickets);
            return this.buffer.length >= ENV.BATCH_SIZE;
          });

          if (shouldFlush) await this.flushBuffer();
        }

        this.stats.processed++;
        this.stats.tickets += result.tickets.length;
        await ctx.close();
        return;

      } catch (e) {
        await ctx.close();
        attempts++;
        lastError = e as Error;
        const msg = String(e);
        const isTimeout = msg.includes('TimeoutError') || msg.includes('Timeout');
        
        if (isTimeout && attempts < maxRetries) {
          const delay = Math.min(5000 * Math.pow(2, attempts - 1), 30000);
          logger.warn(MOD, `Page ${pageNumber} timeout (attempt ${attempts}/${maxRetries}), retry in ${delay}ms...`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }

        this.stats.errors++;
        logger.error(MOD, `Job ${jobId} page ${pageNumber} failed after ${attempts} attempts: ${msg}`);
        break;
      }
    }

    if (lastError) throw lastError;
  }

async flushBuffer(): Promise<void> {
    await this.bufferLock.run(async () => {
      if (this.buffer.length === 0) return;

      const batch = [...this.buffer];
      this.buffer = [];

      logger.info(MOD, `Flushing ${batch.length} tickets to sheets...`);
      try {
        const result = await this.sheets.writeBatch(batch);
        this.stats.written += result.written;
        this.stats.updated += result.updated;
        this.stats.skipped += result.skipped;
        
        for (const [branch, data] of Object.entries(result.byBranch)) {
          const existing = this.branchWriteStats.get(branch) || { written: 0, updated: 0, skipped: 0 };
          this.branchWriteStats.set(branch, {
            written: existing.written + data.written,
            updated: existing.updated + data.updated,
            skipped: existing.skipped + data.skipped,
          });
        }
      } catch (e) {
        logger.error(MOD, `Flush failed: ${e}`);
        this.buffer.unshift(...batch);
      }
    });
  }

  async start(): Promise<void> {
    this.clearStats();
    this.worker = new Worker(
      QUEUE_NAME,
      (job) => this.processJob(job),
      {
        connection: this.redis,
        concurrency: ENV.CONCURRENCY,
        limiter: { max: 5, duration: 1000 },
      }
    );

    this.worker.on('completed', job => logger.info(MOD, `Job ${job.id} completed`));
    this.worker.on('failed', (job, err) => logger.error(MOD, `Job ${job?.id} failed: ${err.message}`));
    this.worker.on('error', err => logger.error(MOD, `Worker error: ${err.message}`));

    logger.info(MOD, `Worker started (concurrency=${ENV.CONCURRENCY})`);
  }

  async waitUntilEmpty(): Promise<void> {
    let lastHeartbeat = Date.now();
    const HEARTBEAT_INTERVAL = 5 * 60 * 1000;

    while (true) {
      const counts = await this.queue.getJobCounts('waiting', 'active', 'failed');
      const total = (counts.waiting || 0) + (counts.active || 0);
      if (total === 0) break;

      const now = Date.now();
      if (now - lastHeartbeat >= HEARTBEAT_INTERVAL) {
        lastHeartbeat = now;
        const stats = this.getStats();
        await this.alerts.send('HEARTBEAT', {
          'Waiting': String(counts.waiting || 0),
          'Active': String(counts.active || 0),
          'Buffer': String(this.buffer.length),
          'Processed': String(stats.processed),
          'Tickets': String(stats.tickets),
          'Written': String(stats.written),
          'Errors': String(stats.errors),
        });
      }

      logger.info(MOD, `Queue: waiting=${counts.waiting}, active=${counts.active}, buffer=${this.buffer.length}, tickets=${this.stats.tickets}`);
      await new Promise(r => setTimeout(r, 10000));
    }
  }

  getStats() { return { ...this.stats }; }

  async close(): Promise<void> {
    await this.flushBuffer();
    if (this.worker) await this.worker.close();
    await this.queue.close();
    logger.info(MOD, 'Queue closed');
  }
}