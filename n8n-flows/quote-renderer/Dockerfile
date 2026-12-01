# Quote PDF renderer (server.js): headless Chromium behind a small HTTP API,
# for the quote-pdf n8n flow. Same base image and Playwright version as the
# ProfitPad CRM's renderer (deploy/renderer in profitpad_crm).
FROM mcr.microsoft.com/playwright:v1.65.1-noble
WORKDIR /app
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright-core@1.65.1
# POST /image: HEIC / HEIF (iPhone photos) to PNG or JPEG with libheif's
# command-line decoder; the HEVC decoder is a separate plugin package.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libheif-examples libheif-plugin-libde265 \
  && rm -rf /var/lib/apt/lists/*
COPY server.js /app/server.js
USER pwuser
EXPOSE 3000
CMD ["node", "/app/server.js"]
