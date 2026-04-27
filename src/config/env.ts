import * as dotenv from "dotenv";
dotenv.config();

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`[Config] Missing required env: ${key}`);
  return val;
}

export const ENV = {
  OSS_URL: requireEnv("OSS_URL"),
  OSS_LOGIN_URL: requireEnv("OSS_LOGIN_URL"),

  SPREADSHEET_ID_JATIM: requireEnv("SPREADSHEET_ID_JATIM_BALNUS"),
  SPREADSHEET_ID_JATENG: requireEnv("SPREADSHEET_ID_JATENG_DIY"),
  
  CREDENTIALS_JATIM: process.env.GOOGLE_CREDENTIALS_JATIM_BALNUS || process.env.GOOGLE_CREDENTIALS_PATH || "./credentials.json",
  CREDENTIALS_JATENG: process.env.GOOGLE_CREDENTIALS_JATENG_DIY || process.env.GOOGLE_CREDENTIALS_PATH || "./credentials.json",

  REDIS_HOST: process.env.REDIS_HOST || "localhost",
  REDIS_PORT: parseInt(process.env.REDIS_PORT || "6379"),

  CONCURRENCY: parseInt(process.env.CONCURRENCY_WORKERS || "3"),
  BATCH_SIZE: parseInt(process.env.BATCH_SIZE || "100"),
  PAGE_SIZE: parseInt(process.env.PAGE_SIZE || "500"),
  CYCLE_INTERVAL_MS:
    parseInt(process.env.BATCH_INTERVAL_MINUTES || process.env.CYCLE_INTERVAL_MINUTES || "30") * 60_000,
  PAGE_TIMEOUT: parseInt(process.env.PAGE_LOAD_TIMEOUT || "30000"),
  SCRAPE_DETAILS: process.env.SCRAPE_DETAILS === "true",
  HEALTH_PORT: parseInt(process.env.HEALTH_PORT || "3001"),

  TELEGRAM_TOKEN: process.env.TELEGRAM_BOT_TOKEN || "",
  TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID || "",

  SESSION_FILE: "./session.json",
  IS_CRON_MODE: process.argv.includes("--mode=cron"),
} as const;
