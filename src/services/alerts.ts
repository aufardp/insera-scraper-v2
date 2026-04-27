export type AlertType =
  | 'START' | 'BATCH_START' | 'HEARTBEAT'
  | 'SESSION_EXPIRED' | 'LOGIN_SUCCESS' | 'LOGIN_FAILED' | 'LOGOUT_DETECTED' | 'SESSION_REFRESHED'
  | 'BATCH_COMPLETE' | 'ERROR' | 'WARNING';

const EMOJI: Record<AlertType, string> = {
  START: '🚀', BATCH_START: '🔄', HEARTBEAT: '💓',
  SESSION_EXPIRED: '⚠️', LOGIN_SUCCESS: '🔐', LOGIN_FAILED: '❌', LOGOUT_DETECTED: '👋', SESSION_REFRESHED: '🔄',
  BATCH_COMPLETE: '✅', ERROR: '❌', WARNING: '🟡',
};

export class AlertService {
  private readonly enabled: boolean;

  constructor(
    private token = process.env.TELEGRAM_BOT_TOKEN || '',
    private chatId = process.env.TELEGRAM_CHAT_ID || ''
  ) {
    this.enabled = !!(token && chatId);
  }

  async send(type: AlertType, data?: Record<string, string | number>): Promise<void> {
    if (!this.enabled) return;
    const ts = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    let msg = `<b>${EMOJI[type]} ${type.replace(/_/g, ' ')}</b>\n━━━━━━━━━━━━━━\n⏰ ${ts}\n`;
    if (data) {
      for (const [k, v] of Object.entries(data)) msg += `${k}: <code>${v}</code>\n`;
    }
    await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chatId, text: msg, parse_mode: 'HTML' }),
    }).catch(() => null);
  }

  async sendCycleComplete(data: {
    batchId: string;
    duration: number;
    pages: number;
    totalTickets: number;
    totalRows: number;
    written: number;
    updated: number;
    skipped: number;
    errors: number;
    dedupTracked: number;
    branchDistribution: Record<string, number>;
    byBranch: Record<string, { written: number; updated: number; skipped: number }>;
  }): Promise<void> {
    if (!this.enabled) return;
    const ts = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    
    let byBranchText = '';
    const sortedBranches = Object.entries(data.byBranch).sort((a, b) => b[1].written + b[1].updated - (a[1].written + a[1].updated));
    for (const [branch, stats] of sortedBranches) {
      const total = stats.written + stats.updated;
      if (total > 0) {
        byBranchText += `\n${branch}: +${stats.written} ~${stats.updated} -${stats.skipped}`;
      }
    }
    if (!byBranchText) byBranchText = '\n(none this batch)';

    const sortedDist = Object.entries(data.branchDistribution).sort((a, b) => b[1] - a[1]);
    const distLines = sortedDist.map(([branch, count]) => `${branch}: ${count}`).join(', ');

    const processed = data.written + data.updated;
    const remaining = data.dedupTracked - processed;

    const msg = `<b>✅ BATCH COMPLETE</b>
━━━━━━━━━━━━━━
⏰ ${ts}
Batch ID: <code>${data.batchId}</code>
Duration: <code>${data.duration} menit</code>
Pages: <code>${data.pages}</code>

📊 Summary:
Total tickets in OSS: <code>${data.totalRows}</code>
New (Insert): <code>${data.written}</code>
Updated: <code>${data.updated}</code>
Skipped: <code>${data.skipped}</code>
Errors: <code>${data.errors}</code>
Dedup tracked: <code>${data.dedupTracked}</code>

📈 Progress:
Processed: <code>${processed}</code> / ${data.dedupTracked}
Remaining: <code>${remaining >= 0 ? remaining : 0}</code>

📍 By Branch (this batch):${byBranchText}

📊 Branch Distribution (${data.dedupTracked} tracked):
${distLines || '(no data)'}
`;

    await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chatId, text: msg, parse_mode: 'HTML' }),
    }).catch(() => null);
  }

  async sendLoginSuccess(username: string): Promise<void> {
    if (!this.enabled) return;
    const ts = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    const msg = `<b>🔐 LOGIN SUCCESS</b>
━━━━━━━━━━━━━━
⏰ ${ts}
User: <code>${username}</code>
Status: <code>Session saved successfully</code>
Ready to scrape! 🚀
`;
    await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chatId, text: msg, parse_mode: 'HTML' }),
    }).catch(() => null);
  }

  async sendSessionExpired(): Promise<void> {
    if (!this.enabled) return;
    const ts = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    const msg = `<b>⚠️ SESSION EXPIRED</b>
━━━━━━━━━━━━━━
⏰ ${ts}
Status: <code>Session invalid/expired</code>
Need manual login. Please login via browser!
`;
    await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chatId, text: msg, parse_mode: 'HTML' }),
    }).catch(() => null);
  }
}