# Karaboudjan.art — PRD

## Original problem statement
Trazer o projeto `karaboudjan.art-website` (Job ID `b59eb933-d561-4784-bec1-95357fa5b15b`) para dentro de `/app` e implementar um **proxy de imagens** para contornar hotlink protection (ex.: capas antigas do Firebase Storage), com endpoint `GET /api/img` no backend e helper `proxied()` no frontend, aplicando `proxied()` em todas as capas (`ArtworkCard`, `CuratorsChoice`, `SlidesCarousel`, `Details`, admin slides preview — equivalentes nos arquivos vanilla-JS do projeto real).

Repositório de referência: https://github.com/sirbraz/karaboudjan.art-website

## Architecture
- **Frontend** (`/app/frontend`): site estático vanilla HTML + ES-module JS + Firebase Firestore SDK 9.6.1. Servido em porta 3000 via pacote `serve` (script `yarn start`).
- **Backend** (`/app/backend`): FastAPI + Motor/MongoDB. Adicionadas as libs `httpx==0.28.1` e `pillow==12.3.0`.
- **Proxy path**: navegador -> `/api/img?url=<external>&w=<int>&q=<int>` -> ingress k8s -> FastAPI (porta 8001) -> upstream. Cache em disco em `IMG_CACHE_DIR` (default `/tmp/img_cache`), TTL de resposta 7 dias (`Cache-Control: public, max-age=604800, immutable`).
- **Frontend não usa `REACT_APP_BACKEND_URL`**: como o site é servido no mesmo host do backend (mesma origem), o helper `proxied()` usa caminho relativo `/api/img?...` por padrão. Pode ser sobrescrito com `window.__BACKEND_URL__`.

## User personas
- **Visitante**: navega o feed de livros, buscas e detalhes; espera que capas carreguem mesmo quando o CDN/Storage original bloqueia hotlink.
- **Curador/Admin**: (fora do escopo desta task) mantém a coleção no Firestore com URLs externas de capa.

## Core requirements
- Endpoint `GET /api/img` com validação de URL, timeout (15s), tamanho máx. (10 MB), User-Agent de browser, redirecionamento habilitado, cache em disco por chave `sha256(url|w|q)`.
- Resize opcional preservando formato (JPEG/PNG/WebP) via Pillow; SVG e GIF passam sem alteração.
- Headers `X-Img-Proxy-Cache: HIT|MISS` para observabilidade.
- Helper `proxied(url, {w, q})` no browser: bypass para URLs same-origin, relativas, `data:`, `blob:` ou já apontando para o próprio proxy.

## Implementado (2026-01-03)
- Repositório `karaboudjan.art-website` importado para `/app/frontend/` (index.html, pages/, assets/).
- `/app/frontend/package.json` reescrito para servir estáticos via `serve` na porta 3000 (compatível com supervisor).
- `/app/frontend/serve.json` com regras de cache e rewrite.
- `httpx==0.28.1` e `pillow==12.3.0` adicionados a `backend/requirements.txt` e instalados.
- `backend/server.py`: helpers (`_cache_key`, `_cache_paths`, `_guess_content_type`, `_resize_bytes`) + endpoint `GET /api/img`.
- `frontend/assets/js/proxied.js` criado (ES module).
- `proxied()` aplicado em:
  - `assets/js/index.js` — feed principal (equivalente `SlidesCarousel/CuratorsChoice`), `w=800, q=82`.
  - `assets/js/library.js` — grid de capas (equivalente `ArtworkCard`), `w=400, q=80`.
  - `assets/js/results.js` — busca, `w=400, q=80`.
  - `assets/js/details.js` — capa do livro (`w=1000, q=85`) e miniaturas "mais livros" (`w=400, q=80`).

## Validation results
- `GET /api/img?url=https://picsum.photos/id/237/400/300.jpg` → 200, `X-Img-Proxy-Cache: MISS` na 1ª, `HIT` na 2ª. ✅
- Resize `?w=200&q=75` → imagem entregue em `200x150`. ✅
- URL inválida (`?url=notaurl`) → 400. ✅
- Sem `url` → 422 (FastAPI). ✅
- Upstream não-imagem (`example.com`) → 415. ✅
- Fetch via browser em `https://cover-fetch.preview.emergentagent.com/api/img?url=...picsum...`: 200, 13 KB, image/jpeg. ✅

**Observação**: as capas do bucket Firebase `blog-212cc.appspot.com` retornam HTTP 402 mesmo em fetch direto (fora do proxy) — problema de billing/quota na conta Firebase, não do proxy.

## Backlog / Next actions
- P1: Retomar/regularizar o Firebase Storage `blog-212cc` (fora do escopo de código).
- P2: Considerar `ETag`/`If-None-Match` no proxy para revalidação econômica com o upstream.
- P2: Métrica de hit/miss ratio via endpoint (`/api/img/stats`).
- P3: TTL configurável para cache negativo (evitar re-tentar upstreams em erro por N minutos).
- P3: Rate-limit por IP no `/api/img` para evitar abuso como open proxy.

## File map (proxy-related)
- `backend/server.py` — imports httpx/PIL + helpers + endpoint `/api/img`.
- `backend/requirements.txt` — `httpx==0.28.1`, `pillow==12.3.0`.
- `frontend/assets/js/proxied.js` — helper.
- `frontend/assets/js/{index,library,results,details}.js` — consumidores.

## Environment
- Opcional: `IMG_CACHE_DIR` em `backend/.env` para persistência do cache além de restarts. Padrão: `/tmp/img_cache`.
