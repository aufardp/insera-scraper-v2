import Redis from 'ioredis';
import { TicketRow } from '../types/index.js';
import { logger } from './logger.js';

const KEY = 'scraper:incidents:written';
const ROW_MAP_KEY = 'scraper:incidents:rowmap';
const BRANCH_COUNT_KEY = 'scraper:branch:counts';
const TTL = 7 * 24 * 3600;

const HASH_FIELDS = [
  'STATUS', 'STATUS_DATE', 'OWNER', 'OWNER_GROUP', 'DATE_MODIFIED',
  'SUMMARY', 'DESCRIPTION_ASSIGMENT', 'SOLUTION', 'DESCRIPTION_ACTUAL_SOLUTION',
  'TTR_CUSTOMER', 'TTR_AGENT', 'TTR_MITRA', 'TTR_NASIONAL',
  'PERANGKAT', 'TECHNICIAN', 'DEVICE_NAME', 'CAUSE', 'RESOLUTION',
  'REPORTED_PRIORITY', 'URGENCY', 'URGENCY_DESCRIPTION',
  'WORKLOG_SUMMARY', 'LAST_UPDATE_WORKLOG',
];

export class DedupService {
  constructor(private redis: Redis) {}

  async checkStatus(ticket: TicketRow): Promise<'new' | 'changed' | 'same'> {
    const id = ticket['INCIDENT'];
    if (!id) return 'new';
    const stored = await this.redis.hget(KEY, id).catch(() => null);
    if (!stored) return 'new';
    const { hash } = JSON.parse(stored);
    const currentHash = this.hashTicket(ticket);
    return hash === currentHash ? 'same' : 'changed';
  }

  async classifyBatch(tickets: TicketRow[]): Promise<{
    newTickets: TicketRow[];
    changedTickets: TicketRow[];
    skipped: number;
  }> {
    const newTickets: TicketRow[] = [];
    const changedTickets: TicketRow[] = [];
    let skipped = 0;

    const pipeline = this.redis.pipeline();
    tickets.forEach(t => pipeline.hget(KEY, t['INCIDENT'] || ''));
    const results = await pipeline.exec();

    tickets.forEach((ticket, i) => {
      const stored = results?.[i]?.[1] as string | null;
      if (!stored) {
        newTickets.push(ticket);
      } else {
        const { hash } = JSON.parse(stored);
        if (hash !== this.hashTicket(ticket)) {
          changedTickets.push(ticket);
        } else {
          skipped++;
        }
      }
    });

    logger.info('Dedup', `Classified: New=${newTickets.length}, Changed=${changedTickets.length}, Skipped=${skipped}`);
    return { newTickets, changedTickets, skipped };
  }

  async markWritten(tickets: TicketRow[]): Promise<void> {
    if (tickets.length === 0) return;
    const pipeline = this.redis.pipeline();
    tickets.forEach(t => {
      const id = t['INCIDENT'];
      if (id) {
        pipeline.hset(KEY, id, JSON.stringify({ hash: this.hashTicket(t), ts: Date.now() }));
      }
    });
    pipeline.expire(KEY, TTL);
    await pipeline.exec();
    logger.info('Dedup', `Marked ${tickets.length} tickets as written`);
  }

  async saveRowLocation(incidentId: string, spreadsheetId: string, sheetName: string, rowIndex: number): Promise<void> {
    await this.redis.hset(ROW_MAP_KEY, incidentId,
      JSON.stringify({ spreadsheetId, sheetName, rowIndex }));
    await this.redis.expire(ROW_MAP_KEY, TTL);
  }

  async saveRowLocationBatch(
    locations: Array<{ incidentId: string; spreadsheetId: string; sheetName: string; rowIndex: number }>
  ): Promise<void> {
    if (locations.length === 0) return;
    const pipeline = this.redis.pipeline();
    const branchCounts: Record<string, number> = {};

    for (const loc of locations) {
      pipeline.hset(ROW_MAP_KEY, loc.incidentId,
        JSON.stringify({ spreadsheetId: loc.spreadsheetId, sheetName: loc.sheetName, rowIndex: loc.rowIndex }));
      branchCounts[loc.sheetName] = (branchCounts[loc.sheetName] || 0) + 1;
    }

    for (const [branch, count] of Object.entries(branchCounts)) {
      pipeline.hincrby(BRANCH_COUNT_KEY, branch, count);
    }
    pipeline.expire(ROW_MAP_KEY, TTL);
    pipeline.expire(BRANCH_COUNT_KEY, TTL);
    await pipeline.exec();
  }

  async getRowLocation(incidentId: string, spreadsheetId?: string, sheetName?: string): Promise<{ spreadsheetId: string; sheetName: string; rowIndex: number } | null> {
    const data = await this.redis.hget(ROW_MAP_KEY, incidentId).catch(() => null);
    if (!data) return null;
    const loc = JSON.parse(data);
    if (spreadsheetId && sheetName && (loc.spreadsheetId !== spreadsheetId || loc.sheetName !== sheetName)) {
      return null;
    }
    return loc;
  }

  async getRowLocationsBatch(
    incidentIds: string[],
    spreadsheetId?: string,
    sheetName?: string
  ): Promise<Map<string, { spreadsheetId: string; sheetName: string; rowIndex: number } | null>> {
    if (incidentIds.length === 0) return new Map();
    
    const pipeline = this.redis.pipeline();
    incidentIds.forEach(id => {
      if (id?.trim()) {
        pipeline.hget(ROW_MAP_KEY, id);
      } else {
        pipeline.hget(ROW_MAP_KEY, '');
      }
    });
    const results = await pipeline.exec().catch(() => []);

    const map = new Map<string, { spreadsheetId: string; sheetName: string; rowIndex: number } | null>();
    incidentIds.forEach((id, i) => {
      if (!id?.trim()) {
        map.set(id, null);
        return;
      }
      const data = results?.[i]?.[1] as string | null;
      if (!data) {
        map.set(id, null);
        return;
      }
      try {
        const loc = JSON.parse(data);
        if (spreadsheetId && sheetName && (loc.spreadsheetId !== spreadsheetId || loc.sheetName !== sheetName)) {
          map.set(id, null);
        } else {
          map.set(id, loc);
        }
      } catch {
        map.set(id, null);
      }
    });
    return map;
  }

  private hashTicket(ticket: TicketRow): string {
    const key = HASH_FIELDS
      .map(f => (ticket[f] || '').replace(/\s+/g, ' ').trim())
      .join('|');
    return Buffer.from(key).toString('base64');
  }

  async getStats(): Promise<{ total: number }> {
    const total = await this.redis.hlen(KEY).catch(() => 0);
    return { total };
  }

  async getBranchDistribution(): Promise<Record<string, number>> {
    const data = await this.redis.hgetall(BRANCH_COUNT_KEY).catch(() => ({}));
    const result: Record<string, number> = {};
    for (const [branch, count] of Object.entries(data)) {
      result[branch] = parseInt(String(count), 10);
    }
    return result;
  }
}