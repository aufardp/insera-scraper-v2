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

interface SheetTarget {
  spreadsheetId: string;
  branch: BranchName;
  sheetName: string;
}

export class SheetsService {
  private jatimAuth: any;
  private jatengAuth: any;
  private sheetsWithHeader = new Set<string>();
  private sheetExists = new Set<string>();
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
    
    if (this.sheetsWithHeader.has(cacheKey)) {
      const rowCount = await this.getCurrentRowCount(spreadsheetId, sheetName);
      this.sheetRowCount.set(cacheKey, rowCount);
      return;
    }

    const api = this.getApiForSpreadsheet(spreadsheetId);

    if (!this.sheetExists.has(cacheKey)) {
      const meta = await api.spreadsheets.get({ spreadsheetId });
      const exists = meta.data.sheets?.some(s => s.properties?.title === sheetName);
      if (!exists) {
        await api.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: { requests: [{ addSheet: { properties: { title: sheetName } } }] },
        });
        logger.info(MOD, `Created sheet: ${sheetName}`);
      }
      this.sheetExists.add(cacheKey);
      await this.delay(SHEETS_DELAY_MS);
    }

    const headerCheck = await api.spreadsheets.values.get({
      spreadsheetId, range: `${sheetName}!A1:A1`,
    }).catch(() => null);

    if (headerCheck?.data?.values?.[0]?.[0] !== 'INCIDENT') {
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

    this.sheetsWithHeader.add(cacheKey);
    await this.delay(SHEETS_DELAY_MS);
  }

  private async getCurrentRowCount(spreadsheetId: string, sheetName: string): Promise<number> {
    const api = this.getApiForSpreadsheet(spreadsheetId);
    const countRes = await api.spreadsheets.values.get({
      spreadsheetId, range: `${sheetName}!A:A`,
    }).catch(() => null);
    return countRes?.data?.values?.length || 1;
  }

  private async appendNew(spreadsheetId: string, sheetName: string, tickets: TicketRow[]): Promise<number> {
    if (tickets.length === 0) return 0;

    const api = this.getApiForSpreadsheet(spreadsheetId);
    const cacheKey = `${spreadsheetId}:${sheetName}`;
    let written = 0;
    const locationBatch: Array<{ incidentId: string; spreadsheetId: string; sheetName: string; rowIndex: number }> = [];
    let currentRowIndex = await this.getCurrentRowCount(spreadsheetId, sheetName);

    for (let i = 0; i < tickets.length; i += MAX_ROWS_PER_REQUEST) {
      const chunk = tickets.slice(i, i + MAX_ROWS_PER_REQUEST);
      const rows = chunk.map(t => mapRowToValues(t));
      const startRow = currentRowIndex + 1;

      let chunkSuccess = false;
      try {
        await api.spreadsheets.values.update({
          spreadsheetId,
          range: `${sheetName}!A${startRow}`,
          valueInputOption: 'RAW',
          requestBody: { values: rows },
        });
        written += chunk.length;
        chunkSuccess = true;
      } catch (e: unknown) {
        if (String(e).includes('429') || String(e).includes('quota')) {
          logger.warn(MOD, `Rate limit hit, waiting 10s...`);
          await this.delay(10000);
          continue;
        }
        logger.error(MOD, `Append chunk failed: ${e}`);
      }

      if (chunkSuccess) {
        for (const ticket of chunk) {
          currentRowIndex++;
          if (ticket['INCIDENT']) {
            locationBatch.push({ incidentId: ticket['INCIDENT'], spreadsheetId, sheetName, rowIndex: currentRowIndex });
          }
        }
        this.sheetRowCount.set(cacheKey, currentRowIndex);
      }
      await this.delay(SHEETS_DELAY_MS);
    }

    if (locationBatch.length > 0) {
      await this.dedup.saveRowLocationBatch(locationBatch);
    }

    logger.info(MOD, `Appended ${written} new rows to ${sheetName}`);
    return written;
  }

  private async updateChanged(spreadsheetId: string, sheetName: string, tickets: TicketRow[]): Promise<number> {
    if (tickets.length === 0) return 0;

    const api = this.getApiForSpreadsheet(spreadsheetId);
    const toAppend: TicketRow[] = [];
    const updateRequests: Array<{ range: string; values: (string | number)[][] }> = [];
    const BATCH_UPDATE_SIZE = 50;
    let updated = 0;

    const incidentIds = tickets.map(t => t['INCIDENT'] || '');
    const locationMap = await this.dedup.getRowLocationsBatch(incidentIds, spreadsheetId, sheetName);

    tickets.forEach((ticket) => {
      const loc = locationMap.get(ticket['INCIDENT'] || '') || null;
      if (!loc) {
        toAppend.push(ticket);
        return;
      }
      const range = `${sheetName}!A${loc.rowIndex}:${this.colLetter(TICKET_COLUMNS.length)}${loc.rowIndex}`;
      updateRequests.push({ range, values: [mapRowToValues(ticket)] });
    });

    for (let i = 0; i < updateRequests.length; i += BATCH_UPDATE_SIZE) {
      const chunk = updateRequests.slice(i, i + BATCH_UPDATE_SIZE);
      try {
        await api.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: 'RAW',
            data: chunk.map(req => ({ range: req.range, values: req.values })),
          },
        });
        updated += chunk.length;
      } catch (e: unknown) {
        if (String(e).includes('429') || String(e).includes('quota')) {
          logger.warn(MOD, `Rate limit during batchUpdate, waiting 10s...`);
          await this.delay(10000);
          i -= BATCH_UPDATE_SIZE;
          continue;
        }
        logger.error(MOD, `batchUpdate chunk failed: ${e}`);
      }
      await this.delay(SHEETS_DELAY_MS);
    }

    if (toAppend.length > 0) {
      await this.appendNew(spreadsheetId, sheetName, toAppend);
    }

    if (updated > 0) logger.info(MOD, `Batch-updated ${updated} rows in ${sheetName}`);
    return updated;
  }

  async writeBatch(tickets: TicketRow[]): Promise<{
    written: number; updated: number; skipped: number;
    byBranch: Record<string, { written: number; updated: number; skipped: number }>;
  }> {
    if (tickets.length === 0) return { written: 0, updated: 0, skipped: 0, byBranch: {} };

    let totalWritten = 0;
    let totalUpdated = 0;
    let skipped = 0;
    const byBranch: Record<string, { written: number; updated: number; skipped: number }> = {};
    let newTickets: TicketRow[] = [];
    let changedTickets: TicketRow[] = [];

    try {
      const classified = await this.dedup.classifyBatch(tickets);
      newTickets = classified.newTickets;
      changedTickets = classified.changedTickets;
      skipped = classified.skipped;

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

      for (const { target, tickets: sheetTickets } of newByTarget.values()) {
        try {
          this.sheetRowCount.delete(`${target.spreadsheetId}:${target.sheetName}`);
          await this.ensureSheet(target.spreadsheetId, target.sheetName);
          const w = await this.appendNew(target.spreadsheetId, target.sheetName, sheetTickets);
          totalWritten += w;
          const branchName = target.sheetName;
          if (!byBranch[branchName]) byBranch[branchName] = { written: 0, updated: 0, skipped: 0 };
          byBranch[branchName].written += w;
        } catch (e) {
          logger.error(MOD, `Failed to write new tickets to ${target.sheetName}: ${e}`);
        }
      }

      if (changedTickets.length > 0) {
        for (const { target, tickets: sheetTickets } of changedByTarget.values()) {
          try {
            this.sheetRowCount.delete(`${target.spreadsheetId}:${target.sheetName}`);
            await this.ensureSheet(target.spreadsheetId, target.sheetName);
            const u = await this.updateChanged(target.spreadsheetId, target.sheetName, sheetTickets);
            totalUpdated += u;
            const branchName = target.sheetName;
            if (!byBranch[branchName]) byBranch[branchName] = { written: 0, updated: 0, skipped: 0 };
            byBranch[branchName].updated += u;
          } catch (e) {
            logger.error(MOD, `Failed to update tickets in ${target.sheetName}: ${e}`);
          }
        }
      }

      await this.dedup.markWritten([...newTickets, ...changedTickets]).catch(e => {
        logger.warn(MOD, `markWritten failed (non-fatal): ${e}`);
      });
    } catch (e) {
      logger.error(MOD, `writeBatch overall error: ${e}`);
    }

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