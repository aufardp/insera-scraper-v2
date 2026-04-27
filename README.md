# OSS Scraper v2.0

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
# Edit .env with your credentials
```

## Login (first time only)
```bash
npm run capture-session
```
Browser will open, login with your Telkom account, wait for ticket page to load.

## Run

**Development (one cycle):**
```bash
npm run dev
```

**Production continuous (loop 24/7):**
```bash
npm run build && npm start
```

**Production via cron (once per run):**
```bash
npm run build
chmod +x scripts/cron.sh
# Edit crontab:
crontab -e
# Add (every 30 minutes):
*/30 * * * * /path/to/oss-scraper-v2/scripts/cron.sh
```

**Via Docker:**
```bash
docker-compose up -d
docker-compose logs -f scraper
```

## Monitoring
```bash
tail -f logs/scraper-$(date +%Y-%m-%d).log
```