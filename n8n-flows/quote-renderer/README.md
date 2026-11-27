# quote-renderer

Headless Chromium that prints the quote HTML to PDF for the `quote-pdf` n8n flow. Modelled on the ProfitPad CRM's renderer (Playwright 1.65.1, scripts off, no network, `printBackground`, `preferCSSPageSize`), wrapped in a plain HTTP API because n8n cannot drive a Playwright websocket.

- `POST http://quote-renderer:3000/pdf` with the page HTML as the body → `application/pdf`
- `GET http://quote-renderer:3000/health` → `{ ok: true }`

Images must be inlined (`data:` URLs); every network request from the page is blocked.

## Install on the n8n server

Server: SSH alias `fairbank_profitpad`, compose project in `/home/profitpad/docker` (network `n8n_net`).

1. Copy this folder to `/home/profitpad/docker/quote-renderer/` (`Dockerfile`, `server.js`).
2. Add to `docker-compose.yml` under `services:`

```yaml
  quote-renderer:
    container_name: quote-renderer
    build:
      context: ./quote-renderer
    image: quote-renderer
    restart: unless-stopped
    init: true
    # Chromium needs more shared memory than Docker's 64 MB default
    shm_size: 512m
    mem_limit: 1g
    networks:
      - n8n_net
```

3. `docker compose build quote-renderer && docker compose up -d quote-renderer` (only starts the new container; n8n, Postgres and Redis are left running).
4. Check from the n8n container: `docker exec n8n wget -qO- http://quote-renderer:3000/health`.
