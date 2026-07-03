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
- `frontend/assets/js/cover-fallback.js`: `applyCover()` e `applyImgCover()`, com pre-load probe + gradiente hue-hasheado por título.
- `frontend/assets/css/cover-fallback.css`: estilos + badge de otimização.
- `frontend/assets/js/stats-badge.js`: badge flutuante que consome `/api/img/stats`.
- Backend: rate-limit sliding-window por IP, endpoint `/api/img/stats`, cache path via `backend/.env`.

### Fase 3 — ETag/If-None-Match, negative cache TTL, Mongo counters, refinamento do fallback
- **Fallback simplificado**: placeholder mostra apenas `COVER INDISPONÍVEL`, sem o título do livro dentro do card. Hue-hash por título mantido para variedade visual.
- **ETag emitidos** em toda resposta de proxy. Se cliente enviar `If-None-Match` casando → **304 REVALIDATED**.
- **Revalidação com upstream**: proxy envia `If-None-Match`/`If-Modified-Since` do meta anterior; upstream 304 → cache com `X-Img-Proxy-Cache: UPSTREAM-304`.
- **Meta em JSON**: `{"content_type","etag","last_modified"}`, retrocompatível.
- **Negative cache** de erros upstream por `IMG_NEG_CACHE_TTL` (default 300 s).
- **Persistência de counters em Mongo** — sobrevive a restart. Novos campos em `/api/img/stats`.

### Fase 4 — Firebase Storage voltou + capa Details proporção fixa
- Firebase Storage foi upgradado para plano **Blaze** pelo usuário → todas as capas do bucket voltaram a carregar via proxy.
- `.cover` em details.css passou a usar **`aspect-ratio: 313 / 478`** (2:3 book) em vez de altura fixa, mantendo proporção correta em qualquer viewport (era colapsada para 0 em telas < 768 px).

### Fase B (Auth) — Firebase Auth completo
**Backend (`backend/auth_firebase.py`)**:
- Firebase Admin SDK init com service-account em `/app/backend/secrets/firebase-admin.json`.
- Dependência FastAPI `require_firebase_user` verifica `Authorization: Bearer <ID token>` via `verify_id_token`.
- Dependência `require_verified_user` exige email verificado.
- Endpoints:
  - `GET  /api/auth/username-available?u=` — validação client+server side.
  - `POST /api/auth/claim-username`, `POST /api/auth/init-profile` — reserva atômica via Firestore transaction (`usernames/{lower}` + `users/{uid}`).
  - `GET  /api/users/me` — perfil do usuário logado.
  - `PATCH /api/users/me` — atualiza `display_name`, `bio`, `list_visibility` (merge parcial).
  - `GET  /api/users/search?q=` — prefix-search em `username_lower` (range query Firestore).
  - `GET  /api/users/{username}` — perfil público (respeita `list_visibility`).
- Regras de username: 3–20 chars; `[A-Za-z0-9._]`; sem começar/terminar em `.`/`_`; sem `..`, `__`, `._`, `_.`; blocklist reservada (~30 nomes).

**Frontend**:
- `assets/js/auth-lib.js`: init Firebase Web SDK 9.6.1, helpers `getIdToken`, `apiFetch` (Bearer automático), `onAuthReady`, `signOut`, `validateUsername`, `mountAuthNav` (avatar/dropdown quando logado; "Entrar / Criar conta" quando não).
- Páginas HTML: `pages/{login,register,forgot,verify,settings,profile}.html`.
- Scripts JS: `assets/js/{login,register,forgot,verify,settings,profile}.js`.
- Fluxo de signup: valida username em tempo real → cria auth user → `sendEmailVerification` com `actionCodeSettings` → chama `POST /auth/init-profile` (idempotente) → redireciona home com `?verify=sent`.
- Fluxo de recovery: `sendPasswordResetEmail` do próprio Firebase → link cai em `/pages/verify.html?mode=resetPassword` → `verifyPasswordResetCode` + `confirmPasswordReset`.
- Troca de email em Settings: `verifyBeforeUpdateEmail` → link cai em verify.html com `mode=verifyAndChangeEmail`.
- Reenviar verificação: `sendEmailVerification` (botão em settings + auto no login se não-verificado).
- Nav com avatar/dropdown injetado via `data-auth-nav` em todas as páginas (index, library, details, results, about, contact, settings, profile).
- `assets/css/auth.css`: design system para cards de auth, toggles de privacidade, dropdown do usuário, perfil.

**Firestore collections novas**:
- `users/{uid}` — `{ username, username_lower, email, display_name, bio, photo_url, list_visibility, follower_count, following_count, created_at, updated_at }`.
- `usernames/{username_lower}` — `{ uid, created_at }` (uniqueness enforcement via transaction).

**Environment novas**:
```
FIREBASE_ADMIN_CREDENTIALS=/app/backend/secrets/firebase-admin.json
FIREBASE_PROJECT_ID=blog-212cc
FRONTEND_URL=https://karaboudjan.art
```

**Validado end-to-end**:
- Signup → user criado no Firebase Auth + `users/{uid}` + `usernames/{lower}` no Firestore.
- `POST /auth/init-profile` idempotente → repetir chamada não duplica.
- `PATCH /users/me` atualiza bio/display_name/list_visibility (merge parcial).
- `GET /users/{username}` público sem token.
- `GET /users/search?q=leitor` → retorna prefix matches.
- Endpoints protegidos → 401 sem token / 401 com token inválido.
- UI: nav troca dinamicamente para avatar quando logado; dropdown com "Meu perfil / Configurações / Sair".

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
- P0: Adicionar `cover-fetch.preview.emergentagent.com` (ou o domínio final) em **Firebase Console → Authentication → Settings → Authorized domains** para os emails de verificação/reset funcionarem em produção. `karaboudjan.art` também precisa estar lá.
- Fase C (próxima sessão): Reading lists (JÁ LI / LENDO / PAREI DE LER / QUERO LER) — CRUD por usuário, respeitando `list_visibility`.
- Fase D: Follow system + feed personalizado no /pages/feed.html.
- Fase E: Widget "Sustentabilidade digital" na About consumindo `/api/img/stats` + agregando outros assets.
- P3: Rota admin `/api/img/purge` para limpar cache seletivamente.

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
- `IMG_NEG_CACHE_TTL=300` — segundos para memoizar erros upstream (0 desativa).
- `IMG_STATS_FLUSH_INTERVAL=30` — período do flush de counters para Mongo.
