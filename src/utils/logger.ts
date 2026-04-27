type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

function log(level: LogLevel, module: string, message: string, data?: unknown): void {
  const ts = new Date().toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  const dataStr = data ? ` ${JSON.stringify(data)}` : '';
  console.log(`[${ts}] [${level.padEnd(5)}] [${module}] ${message}${dataStr}`);
}

export const logger = {
  info:  (module: string, msg: string, data?: unknown) => log('INFO',  module, msg, data),
  warn:  (module: string, msg: string, data?: unknown) => log('WARN',  module, msg, data),
  error: (module: string, msg: string, data?: unknown) => log('ERROR', module, msg, data),
  debug: (module: string, msg: string, data?: unknown) => log('DEBUG', module, msg, data),
};