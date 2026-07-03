# Karaboudjan.art — PRD

## Original problem statement
Trazer o projeto `karaboudjan.art-website` (Job ID `b59eb933-d561-4784-bec1-95357fa5b15b`) para dentro de `/app` e implementar um **proxy de imagens** para contornar hotlink protection (ex.: capas antigas do Firebase Storage), com endpoint `GET /api/img` no backend e helper `proxied()` no frontend, aplicando-o em todas as capas.

Repositório de referência: https://github.com/sirbraz/karaboudjan.art-website

## Architecture
- **Frontend** (`/app/frontend`): site estático vanilla HTML + ES-module JS + Firebase Firestore SDK 9.6.1. Servido em porta 3000 via pacote `serve`.
- **Backend** (`/app/backend`): FastAPI + Motor/MongoDB. Adicionadas `httpx==0.28.1` e `pillow==12.3.0`.
- **Proxy path**: navegador → `/api/img?url=<external>&w=<int>&q=<int>` → ingress k8s → FastAPI (8001) → upstream. Cache em disco em `IMG_CACHE_DIR=/app/backend/.img_cache` (persistente ao restart do supervisor).
- **Frontend usa caminhos relativos** (`/api/...`), pois o site é servido no mesmo host. Override opcional via `window.__BACKEND_URL__`.

## User personas
- **Visitante**: navega feed, buscas e detalhes; espera que capas carreguem mesmo com o Firebase Storage retornando erro (402 no bucket atual).
- **Curador/Admin**: mantém coleção no Firestore.

## Core requirements (implementados)
- ✅ Endpoint `GET /api/img` com validação, timeout (15 s), tamanho máx. (10 MB), User-Agent de browser, redirects, cache em disco `sha256(url|w|q)`.
- ✅ Resize/quality opcionais, preservando formato (JPEG/PNG/WebP), SVG/GIF passam sem alteração.
- ✅ Headers `X-Img-Proxy-Cache: HIT|MISS` para observabilidade.
- ✅ Helper `proxied(url, {w, q})` no browser.
- ✅ Rate-limit por IP: `IMG_RATE_LIMIT=60` req / `IMG_RATE_WINDOW=60` s (429 + `Retry-After`).
- ✅ Endpoint `GET /api/img/stats` com hits/misses/ratio, arquivos, bytes, cache dir, rate-limit info.
- ✅ Cache persistente em `/app/backend/.img_cache` (adicionado ao `.gitignore`).
- ✅ Visual fallback: gradiente hue-hasheado + `COVER INDISPONÍVEL` + título quando a imagem falha.
- ✅ Badge "Otimização de banda ativa" fixo no rodapé com hit-ratio + arquivos em cache (atualiza a cada 15 s).

## Implementado (2026-01-03)
### Fase 1 — Import + proxy base
- Repositório `karaboudjan.art-website` importado para `/app/frontend/` (index.html, pages/, assets/).
- `package.json` reescrito para servir estáticos via `serve` (compatível com supervisor).
- `serve.json` com regras de cache e rewrite.
- `httpx==0.28.1` e `pillow==12.3.0` adicionados a `backend/requirements.txt`.
- `backend/server.py`: helpers + `GET /api/img`.
- `frontend/assets/js/proxied.js` (ES module) criado e aplicado em `index.js`, `library.js`, `results.js`, `details.js`.

### Fase 2 — Fallback visual, rate-limit, stats, cache persistente
- `frontend/assets/js/cover-fallback.js`: `applyCover()` (para elementos com background-image) e `applyImgCover()` (para `<img>`), com pre-load probe + gradiente hue-hasheado por título + label `COVER INDISPONÍVEL`.
- `frontend/assets/css/cover-fallback.css`: estilos + badge de otimização.
- `frontend/assets/js/stats-badge.js`: badge flutuante que consome `/api/img/stats`.
- Todos os HTMLs (`index`, `pages/library`, `pages/details`, `pages/results`) referenciam `cover-fallback.css` + `stats-badge.js`.
- Backend: rate-limit sliding-window por IP (`_check_rate_limit`), endpoint `/api/img/stats`, cache path via `backend/.env`.

## Validação end-to-end (todos ✅)
- `picsum.photos` → 200 MISS na 1ª, HIT na 2ª chamada.
- `?w=200&q=75` reduz 1200×800 → 200×133.
- URL inválida → 400 · sem `url` → 422 · upstream não-imagem → 415.
- Rate limit: 65 requisições sequenciais → 59 passam, 6 bloqueadas com 429 + `Retry-After: 59`.
- `/api/img/stats` retorna hits/misses/ratio/files/bytes/cache_dir/rate_limit.
- Frontend homepage: 9 cards → 9 fallbacks aplicados (Firebase 402), cada um com gradiente único + título; badge visível `62% cache · 3 img`.
- Library page: 28 cards → 28 fallbacks corretos + badge visível.
- Test injetado com URL válida (picsum) → `.cover--ready` + imagem renderizada via proxy.

**Observação Firebase**: capas do bucket `blog-212cc.appspot.com` retornam HTTP 402 mesmo em fetch direto — é problema de billing/quota da conta Firebase, fora do escopo de código.

## Backlog / Next actions
- P1: Regularizar Firebase Storage `blog-212cc` (billing) para as capas reais voltarem.
- P2: `ETag`/`If-None-Match` no proxy para revalidação econômica com upstream.
- P2: TTL configurável para cache negativo (evita re-tentativa em upstream em erro por N minutos).
- P3: Persistir counters (hits/misses) em Mongo para não perder no restart.
- P3: Rota admin `/api/img/purge?prefix=...` para limpar cache seletivamente.

## File map (proxy + fallback)
- `backend/server.py` — imports, helpers, `/api/img`, `/api/img/stats`, rate-limit.
- `backend/requirements.txt` — `httpx==0.28.1`, `pillow==12.3.0`.
- `backend/.env` — `IMG_CACHE_DIR`, `IMG_RATE_LIMIT`, `IMG_RATE_WINDOW`.
- `frontend/assets/js/proxied.js` — helper.
- `frontend/assets/js/cover-fallback.js` — `applyCover` / `applyImgCover`.
- `frontend/assets/css/cover-fallback.css` — placeholder + badge styling.
- `frontend/assets/js/stats-badge.js` — badge flutuante consumindo `/api/img/stats`.
- `frontend/assets/js/{index,library,results,details}.js` — consumidores atualizados.
- `.gitignore` — inclui `backend/.img_cache/`.

## Environment
- `IMG_CACHE_DIR=/app/backend/.img_cache` — persistente ao restart do supervisor.
- `IMG_RATE_LIMIT=60`, `IMG_RATE_WINDOW=60` — 60 req/min por IP (429 + Retry-After).
