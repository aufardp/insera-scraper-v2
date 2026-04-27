#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${APP_DIR}/logs"
LOG_FILE="${LOG_DIR}/scraper-$(date +%Y-%m-%d).log"
LOCK_FILE="/tmp/oss-scraper.lock"
SESSION_FILE="${APP_DIR}/session.json"
NODE_BIN="$(which node)"
MAX_RUNTIME=7200
MIN_SESSION_AGE=86400

mkdir -p "${LOG_DIR}"
TS() { date '+%Y-%m-%d %H:%M:%S'; }
log() { echo "[$(TS)] $*" | tee -a "${LOG_FILE}"; }

if [ -f "${LOCK_FILE}" ]; then
  PID=$(cat "${LOCK_FILE}")
  if kill -0 "${PID}" 2>/dev/null; then
    log "[WARN] Scraper already running (PID=${PID}). Skipping."
    exit 0
  else
    log "[INFO] Stale lock found. Removing."
    rm -f "${LOCK_FILE}"
  fi
fi

echo $$ > "${LOCK_FILE}"
trap 'rm -f "${LOCK_FILE}"; log "[INFO] Lock released"' EXIT

log "[INFO] ============================================"
log "[INFO] OSS Scraper Cron Started (PID=$$)"
log "[INFO] App dir: ${APP_DIR}"

if ! redis-cli ping > /dev/null 2>&1; then
  log "[ERROR] Redis not running!"
  exit 1
fi

if [ ! -f "${SESSION_FILE}" ]; then
  log "[ERROR] session.json not found!"
  log "[ERROR] Run: npm run capture-session"
  exit 1
fi

SESSION_AGE=$(( $(date +%s) - $(date -r "${SESSION_FILE}" +%s 2>/dev/null || echo 0) ))
if [ "${SESSION_AGE}" -gt "${MIN_SESSION_AGE}" ]; then
  log "[WARN] Session file is ${SESSION_AGE}s old (>${MIN_SESSION_AGE}s). May be expired."
fi

if [ ! -f "${APP_DIR}/dist/main.js" ]; then
  log "[INFO] dist/main.js not found. Building..."
  cd "${APP_DIR}" && npm run build
  if [ $? -ne 0 ]; then
    log "[ERROR] Build failed!"
    exit 1
  fi
fi

log "[INFO] Starting scraper cycle..."
cd "${APP_DIR}"

START_TIME=$(date +%s)

timeout "${MAX_RUNTIME}" "${NODE_BIN}" dist/main.js --mode=cron \
  >> "${LOG_FILE}" 2>&1
EXIT_CODE=$?

END_TIME=$(date +%s)
DURATION=$(( END_TIME - START_TIME ))

case ${EXIT_CODE} in
  0)
    log "[INFO] Cycle completed successfully in ${DURATION}s"
    ;;
  124)
    log "[WARN] Timeout after ${MAX_RUNTIME}s"
    ;;
  1)
    log "[ERROR] Scraper exited with error (code=1)"
    ;;
  *)
    log "[WARN] Scraper exited with code ${EXIT_CODE}"
    ;;
esac

find "${LOG_DIR}" -name "*.log" -mtime +7 -delete 2>/dev/null || true

log "[INFO] ============================================"
exit ${EXIT_CODE}