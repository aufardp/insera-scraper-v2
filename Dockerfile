FROM mcr.microsoft.com/playwright:v1.42.0-jammy

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY dist/ ./dist/
COPY .env* ./

USER pwuser

ENV NODE_ENV=production

CMD ["node", "dist/main.js"]