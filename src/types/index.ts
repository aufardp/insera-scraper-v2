export interface TicketRow extends Record<string, string> {}

export interface SessionData {
  cookies: CookieEntry[];
  origins: OriginEntry[];
  savedAt: string;
}

export interface CookieEntry {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

export interface OriginEntry {
  origin: string;
  localStorage: Record<string, string>;
}

export interface JobPayload {
  pageNumber: number;
  cycleId: string;
  jobId: string;
}

export interface JobResult {
  success: boolean;
  tickets: TicketRow[];
  pageNumber: number;
  error?: string;
  sessionExpired?: boolean;
}

export interface ScrapeResult {
  success: boolean;
  tickets: TicketRow[];
  totalRows: number;
  hasNextPage: boolean;
  sessionExpired?: boolean;
  error?: string;
}

export interface WriteResult {
  success: boolean;
  rowsWritten: number;
  sheetsUpdated: Record<string, number>;
  error?: string;
}

export interface CycleStats {
  cycleId: string;
  startTime: Date;
  endTime?: Date;
  totalPages: number;
  totalTickets: number;
  newTickets: number;
  updatedTickets: number;
  skippedTickets: number;
  errors: number;
  sheetsUpdated: Record<string, { written: number; updated: number; skipped: number }>;
}