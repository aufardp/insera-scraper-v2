import { google, sheets_v4 } from 'googleapis';
import * as fs from 'fs';
import { TicketRow } from '../types/index.js';
import { TICKET_COLUMNS, SHEET_HEADER_ROW, mapRowToValues } from '../constants/columns.js';
import { getBranchFromWorkzone, getSpreadsheetIdForBranch, BranchName } from '../constants/branchMapping.js';
import { DedupService } from '../utils/dedup.js';
import { ENV } from '../config/env.js';
import { logger } from '../utils/logger.js';

const MOD = 'Sheets';
const SHEETS_DELAY_MS = 350;
const MAX_ROWS_PER_REQUEST = 500;
const QUOTA_RETRY_DELAY = 5000;

interface SheetTarget {
  spreadsheetId: string;
  branch: BranchName;
  sheetName: string;
}

export class SheetsService {
  private jatimAuth: any;
  private jatengAuth: any;
  private initializedSheets = new Set<string>();
  private sheetRowCount = new Map<string, number>();

  constructor(private dedup: DedupService) {
    const jatimCreds = JSON.parse(fs.readFileSync(ENV.CREDENTIALS_JATIM, 'utf-8'));
    this.jatimAuth = new google.auth.JWT(
      jatimCreds.client_email, undefined, jatimCreds.private_key,
      ['https://www.googleapis.com/auth/spreadsheets']
    );
    
    try {
      const jatengCreds = JSON.parse(fs.readFileSync(ENV.CREDENTIALS_JATENG, 'utf-8'));
      this.jatengAuth = new google.auth.JWT(
        jatengCreds.client_email, undefined, jatengCreds.private_key,
        ['https://www.googleapis.com/auth/spreadsheets']
      );
      logger.info(MOD, `JATIM credentials: ${jatimCreds.client_email}`);
      logger.info(MOD, `JATENG credentials: ${jatengCreds.client_email}`);
    } catch {
      logger.warn(MOD, 'Using same credentials for JATENG');
      this.jatengAuth = this.jatimAuth;
    }
  }

  private getApiForSpreadsheet(spreadsheetId: string): sheets_v4.Sheets {
    if (spreadsheetId === ENV.SPREADSHEET_ID_JATENG) {
      return google.sheets({ version: 'v4', auth: this.jatengAuth });
    }
    return google.sheets({ version: 'v4', auth: this.jatimAuth });
  }

  async initialize(): Promise<void> {
    await (this.jatimAuth as unknown as { authorize(): Promise<void> }).authorize();
    if (this.jatengAuth !== this.jatimAuth) {
      await (this.jatengAuth as unknown as { authorize(): Promise<void> }).authorize();
    }
    logger.info(MOD, 'Google Sheets API initialized');
  }

  private unknownWorkzones = new Set<string>();

  resetUnknownWorkzones(): void {
    this.unknownWorkzones.clear();
  }

  private getTarget(ticket: TicketRow): SheetTarget | null {
    const wz = ticket['WORKZONE'] || '';
    const witel = ticket['WITEL'] || '';
    const incident = ticket['INCIDENT'] || '';
    
    if (!wz || wz.length < 2) {
      logger.warn(MOD, `Missing WORKZONE for ${incident}. WITEL=${witel}`);
      return null;
    }
    
    const branch = getBranchFromWorkzone(wz);
    if (!branch) {
      if (!this.unknownWorkzones.has(wz)) {
        this.unknownWorkzones.add(wz);
        logger.warn(MOD, `Unknown workzone: "${wz}" (Witel:${witel}) for ticket ${incident}. Total unknown: ${this.unknownWorkzones.size}`);
      }
      return null;
    }
    const spreadsheetId = getSpreadsheetIdForBranch(branch, {
      SPREADSHEET_ID_JATIM: ENV.SPREADSHEET_ID_JATIM,
      SPREADSHEET_ID_JATENG: ENV.SPREADSHEET_ID_JATENG,
    });
    return { spreadsheetId, branch, sheetName: branch };
  }

  private async ensureSheet(spreadsheetId: string, sheetName: string): Promise<void> {
    const cacheKey = `${spreadsheetId}:${sheetName}`;
    if (this.initializedSheets.has(cacheKey)) return;

    const api = this.getApiForSpreadsheet(spreadsheetId);
    const meta = await api.spreadsheets.get({ spreadsheetId });
    const exists = meta.data.sheets?.some(s => s.properties?.title === sheetName);

    if (!exists) {
      await api.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests: [{ addSheet: { properties: { title: sheetName } } }] },
      });
      logger.info(MOD, `Created sheet: ${sheetName} in ${spreadsheetId}`);
    }

    const headerCheck = await api.spreadsheets.values.get({
      spreadsheetId, range: `${sheetName}!A1:A1`,
    }).catch(() => null);

    const hasHeader = headerCheck?.data?.values?.[0]?.[0] === 'INCIDENT';
    if (!hasHeader) {
      await api.spreadsheets.values.update({
        spreadsheetId, range: `${sheetName}!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [SHEET_HEADER_ROW] },
      });
      logger.info(MOD, `Header written to ${sheetName}`);
      this.sheetRowCount.set(cacheKey, 1);
    } else {
      const countRes = await api.spreadsheets.values.get({
        spreadsheetId, range: `${sheetName}!A:A`,
      }).catch(() => null);
      this.sheetRowCount.set(cacheKey, countRes?.data?.values?.length || 1);
    }

    this.initializedSheets.add(cacheKey);
    await this.delay(SHEETS_DELAY_MS);
  }

  private async appendNew(spreadsheetId: string, sheetName: string, tickets: TicketRow[]): Promise<number> {
    if (tickets.length === 0) return 0;

    const api = this.getApiForSpreadsheet(spreadsheetId);
    let written = 0;
    const uniqueTickets: TicketRow[] = [];
    const cacheKey = `${spreadsheetId}:${sheetName}`;

    for (const ticket of tickets) {
      const existingLoc = await this.dedup.getRowLocation(ticket['INCIDENT'], spreadsheetId, sheetName);
      if (existingLoc) {
        continue;
      }
      uniqueTickets.push(ticket);
    }

    if (uniqueTickets.length === 0) {
      logger.info(MOD, `All ${tickets.length} tickets already exist in ${sheetName}, skipping`);
      return 0;
    }

    if (uniqueTickets.length < tickets.length) {
      logger.info(MOD, `Filtered ${tickets.length - uniqueTickets.length} duplicates, writing ${uniqueTickets.length} new tickets to ${sheetName}`);
    }

    for (let i = 0; i < uniqueTickets.length; i += MAX_ROWS_PER_REQUEST) {
      const chunk = uniqueTickets.slice(i, i + MAX_ROWS_PER_REQUEST);
      const rows = chunk.map(t => mapRowToValues(t));

      try {
        await api.spreadsheets.values.append({
          spreadsheetId,
          range: `${sheetName}!A2`,
          valueInputOption: 'RAW',
          insertDataOption: 'OVERWRITE',
          requestBody: { values: rows },
        });
        written += chunk.length;
      } catch (e) {
        logger.error(MOD, `Append failed: ${e}`);
      }

      let rowIndex = this.sheetRowCount.get(cacheKey) || 1;
      for (const ticket of chunk) {
        rowIndex++;
        if (ticket['INCIDENT']) {
          await this.dedup.saveRowLocation(ticket['INCIDENT'], spreadsheetId, sheetName, rowIndex);
        }
      }
      this.sheetRowCount.set(cacheKey, rowIndex);
      await this.delay(SHEETS_DELAY_MS);
    }

    logger.info(MOD, `Appended ${written} new rows to ${sheetName}`);
    return written;
  }

  private async updateChanged(spreadsheetId: string, sheetName: string, tickets: TicketRow[]): Promise<number> {
    if (tickets.length === 0) return 0;

    const api = this.getApiForSpreadsheet(spreadsheetId);
    let updated = 0;
    let quotaErrorCount = 0;

    for (const ticket of tickets) {
      const loc = await this.dedup.getRowLocation(ticket['INCIDENT'], spreadsheetId, sheetName);
      if (!loc) {
        await this.appendNew(spreadsheetId, sheetName, [ticket]);
        continue;
      }

      try {
        const range = `${sheetName}!A${loc.rowIndex}:${this.colLetter(TICKET_COLUMNS.length)}${loc.rowIndex}`;
        await api.spreadsheets.values.update({
          spreadsheetId: loc.spreadsheetId,
          range,
          valueInputOption: 'RAW',
          requestBody: { values: [mapRowToValues(ticket)] },
        });
        updated++;
        quotaErrorCount = 0;
      } catch (e) {
        const errMsg = String(e);
        if (errMsg.includes('quota') || errMsg.includes('QuotaExceeded')) {
          quotaErrorCount++;
          logger.warn(MOD, `Quota exceeded (attempt ${quotaErrorCount}), waiting 5s...`);
          await this.delay(QUOTA_RETRY_DELAY);
          try {
            const range = `${sheetName}!A${loc.rowIndex}:${this.colLetter(TICKET_COLUMNS.length)}${loc.rowIndex}`;
            await api.spreadsheets.values.update({
              spreadsheetId: loc.spreadsheetId,
              range,
              valueInputOption: 'RAW',
              requestBody: { values: [mapRowToValues(ticket)] },
            });
            updated++;
            quotaErrorCount = 0;
          } catch (retryE) {
            logger.error(MOD, `Update row ${loc.rowIndex} failed after retry: ${retryE}`);
          }
        } else {
          logger.error(MOD, `Update row ${loc.rowIndex} failed: ${e}`);
        }
      }
      
      await this.delay(SHEETS_DELAY_MS);
    }

    if (updated > 0) logger.info(MOD, `Updated ${updated} rows in ${sheetName}`);
    return updated;
  }

  async writeBatch(tickets: TicketRow[]): Promise<{
    written: number; updated: number; skipped: number;
    byBranch: Record<string, { written: number; updated: number; skipped: number }>;
  }> {
    if (tickets.length === 0) return { written: 0, updated: 0, skipped: 0, byBranch: {} };

    const { newTickets, changedTickets, skipped } = await this.dedup.classifyBatch(tickets);

    const newByTarget = new Map<string, { target: SheetTarget; tickets: TicketRow[] }>();
    const changedByTarget = new Map<string, { target: SheetTarget; tickets: TicketRow[] }>();

    for (const ticket of newTickets) {
      const target = this.getTarget(ticket);
      if (!target) continue;
      const key = `${target.spreadsheetId}:${target.sheetName}`;
      if (!newByTarget.has(key)) newByTarget.set(key, { target, tickets: [] });
      newByTarget.get(key)!.tickets.push(ticket);
    }

    for (const ticket of changedTickets) {
      const target = this.getTarget(ticket);
      if (!target) continue;
      const key = `${target.spreadsheetId}:${target.sheetName}`;
      if (!changedByTarget.has(key)) changedByTarget.set(key, { target, tickets: [] });
      changedByTarget.get(key)!.tickets.push(ticket);
    }

    let totalWritten = 0;
    let totalUpdated = 0;
    const byBranch: Record<string, { written: number; updated: number; skipped: number }> = {};

    for (const { target, tickets: sheetTickets } of newByTarget.values()) {
      await this.ensureSheet(target.spreadsheetId, target.sheetName);
      const w = await this.appendNew(target.spreadsheetId, target.sheetName, sheetTickets);
      totalWritten += w;
      const branchName = target.sheetName;
      if (!byBranch[branchName]) byBranch[branchName] = { written: 0, updated: 0, skipped: 0 };
      byBranch[branchName].written += w;
    }

    for (const { target, tickets: sheetTickets } of changedByTarget.values()) {
      await this.ensureSheet(target.spreadsheetId, target.sheetName);
      const u = await this.updateChanged(target.spreadsheetId, target.sheetName, sheetTickets);
      totalUpdated += u;
      const branchName = target.sheetName;
      if (!byBranch[branchName]) byBranch[branchName] = { written: 0, updated: 0, skipped: 0 };
      byBranch[branchName].updated += u;
    }

    await this.dedup.markWritten([...newTickets, ...changedTickets]);

    const unknownList = Array.from(this.unknownWorkzones).sort().join(', ');
    logger.info(MOD, `Batch done: +${totalWritten} new, ~${totalUpdated} updated, -${skipped} skipped`);
    if (unknownList) {
      logger.warn(MOD, `Unknown workzones (${this.unknownWorkzones.size}): ${unknownList.slice(0, 200)}`);
    }
    return { written: totalWritten, updated: totalUpdated, skipped, byBranch };
  }

  getUnknownWorkzones(): string[] {
    return Array.from(this.unknownWorkzones).sort();
  }

  clearRowCountCache(): void {
    this.sheetRowCount.clear();
    this.initializedSheets.clear();
  }

  private colLetter(n: number): string {
    let result = '';
    while (n > 0) {
      n--;
      result = String.fromCharCode(65 + (n % 26)) + result;
      n = Math.floor(n / 26);
    }
    return result;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
  }
}