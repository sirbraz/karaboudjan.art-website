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
  - `POST /api/auth/claim-username`, `POST /api/auth/init-profile` — reserva atômica via Firestore transaction (`usernames/{lower}` + `Users/{uid}`).
  - `GET  /api/users/me` — perfil do usuário logado.
  - `PATCH /api/users/me` — atualiza `name`, `userbio`, `image`, `cover`, `list_visibility` (merge parcial).
  - `GET  /api/users/search?q=` — prefix-search em `username`.
  - `GET  /api/users/{username}` — perfil público (respeita `list_visibility`).
- Regras de username: 3–20 chars; `[A-Za-z0-9._]`; sem começar/terminar em `.`/`_`; sem `..`, `__`, `._`, `_.`; blocklist reservada (~30 nomes).

**Frontend**:
- `assets/js/auth-lib.js`: init Firebase Web SDK 9.6.1, helpers `getIdToken`, `apiFetch` (Bearer automático), `onAuthReady`, `signOut`, `validateUsername`, `mountAuthNav` (avatar/dropdown quando logado; "Entrar / Criar conta" quando não), `VERIFIED_SVG` para selo de curadoria.
- Páginas HTML: `pages/{login,register,forgot,verify,settings,profile}.html`.
- Scripts JS: `assets/js/{login,register,forgot,verify,settings,profile}.js`.
- Fluxo de signup: valida username em tempo real → cria auth user → `sendEmailVerification` com `actionCodeSettings` → chama `POST /auth/init-profile` (idempotente) → redireciona home com `?verify=sent`.
- Fluxo de recovery: `sendPasswordResetEmail` do próprio Firebase → link cai em `/pages/verify.html?mode=resetPassword` → `verifyPasswordResetCode` + `confirmPasswordReset`.
- Troca de email em Settings: `verifyBeforeUpdateEmail` → link cai em verify.html com `mode=verifyAndChangeEmail`.
- Reenviar verificação: `sendEmailVerification` (botão em settings + auto no login se não-verificado).
- Nav com avatar/dropdown injetado via `data-auth-nav` em todas as páginas (index, library, details, results, about, contact, settings, profile).
- `assets/css/auth.css`: design system para cards de auth, toggles de privacidade, dropdown do usuário, perfil, badge de verificação.

**Firestore collections**:
- `Users/{uid}` (capital U, **coleção pré-existente compartilhada com o app mobile**) — campos: `uid`, `username`, `name`, `email`, `image`, `cover`, `userbio`, `verified` (string), `list_visibility` (adicionado por nós), `follower_count`, `following_count`, `created_at`, `updated_at`.
- `usernames/{username_lower}` — `{ uid, created_at }` para uniqueness enforcement via transaction. Não substitui `Users`; é só reserva atômica.

**Environment novas**:
```
FIREBASE_ADMIN_CREDENTIALS=/app/backend/secrets/firebase-admin.json
FIREBASE_PROJECT_ID=blog-212cc
FRONTEND_URL=https://karaboudjan.art
```

### Fase C — Reading lists (JÁ LI / LENDO / PAREI / QUERO LER) + Bug fixes headers
**Bug fixes**:
- Logo agora usa `logo.svg` (não existia `logo.png`) em todos os headers: login, register, forgot, verify, gallery, profile, settings, admin, office.
- Links "Gallery" nos headers de todas as páginas apontam corretamente para `pages/gallery.html` (estavam `href="#"` em várias).
- Placeholder da barra de busca padronizado como **"Buscar livros, filmes, séries, pessoas..."** em home/details/results/profile; **"Buscar livros..."** somente na Library.

**Search bar global** (`assets/js/search-lib.js`):
- Auto-mounta em qualquer página com `#search-input` + `#suggestions`.
- Consulta livros (Firestore) + usuários (`/api/users/search`) em paralelo.
- Adicionado ao header de `profile.html` (visível em desktop, colapsando abaixo do nav em mobile via media queries em `style.css`).
- Fecha suggestions quando clica fora + ESC no input.

**Header responsivo** (`style.css`):
- `< 900 px`: nav vai para segunda linha (`order: 3`), search cresce livre.
- `< 500 px`: search vai para própria linha em largura total; logo diminui.

**Reading Lists — backend** (`backend/reading_lists.py`):
- Coleção Firestore `reading_lists/{uid}_{book_id}` flat com `{uid, book_id, list, added_at}`.
- Um livro só pode estar em UMA lista por usuário — adicionar em outra move.
- Endpoints:
  - `GET  /api/lists/me` — dono vê tudo (com `Authorization: Bearer`).
  - `POST /api/lists/{list_type}` body `{book_id}` — adiciona/move.
  - `DELETE /api/lists/{list_type}/{book_id}` — remove daquela lista específica.
  - `GET  /api/books/{book_id}/status` — descobre em qual lista o livro está para o caller.
  - `GET  /api/users/{username}/lists?viewer=<uid>` — respeita `list_visibility`. Owner (viewer==uid) vê tudo; outros veem `null` nas listas privadas.

**Reading Lists — frontend**:
- `assets/js/reading-lists.js`: 4 botões (Já li / Lendo / Quero ler / Parei de ler) montados em `#reading-lists-mount` na details page. Clique único adiciona/move; clique repetido remove. Se não logado, mostra CTA "Entre para salvar em suas listas".
- `profile.js` reescrito para carregar `/users/{username}/lists`, renderizar tabs por lista com counts, e grid de capas de livros (2:3, hover lift). Listas privadas mostram badge "Esta lista está privada"; se tudo privado, o "empty state" atual é preservado.
- Estilos em `auth.css` — `.rl-btn`, `.profile-lists-tab`, `.profile-books`, `.profile-list-private`.
- **Correção do erro "Email not verified"** no toggle de visibilidade: `PATCH /users/me` deixou de exigir email verificado. Usuários podem configurar perfil/privacidade mesmo antes de clicar no link. `verify.js` também força `getIdToken(true)` após verificação.
- **Logo em todos os headers**: profile.html, settings.html, admin.html, office.html, gallery.html agora abrem com o logo Karaboudjan à esquerda linkando para `/`.
- **Contact removido dos headers** — botão só aparece na página About (fluxo do site: Library / Gallery / About).
- **Header com z-index: 50** + `position: relative` — fica acima de qualquer conteúdo (exceto pop-ups) sem ficar sticky no scroll.
- **Renomear Projects → Gallery** em todos os labels + links dos headers de todas as páginas. Criada `/pages/gallery.html` com 3 cards: **Livros** (ativo → library.html), **Filmes** e **Séries** (badges "Em breve").
- **Busca global expandida** (`assets/js/index.js`): agora consulta livros (Firestore) + usuários (`/api/users/search`) em paralelo. Suggestions com heading "Livros" + "Usuários", avatar, badges de verificado/curador ao lado do @handle, clique leva à página do perfil ou detalhes do livro.
- **Busca da Library segue só livros** (`assets/js/library.js` sobrescreve `window.searchBooks` com uma versão books-only).
- **Detecção automática de admin / curador**:
  - Backend `/api/users/me` retorna `is_admin`, `is_curator`, `curator_areas`.
  - `require_admin` bloqueia endpoints `/api/admin/*` (403 se `Users/{uid}.admin != "true"`).
  - `PATCH /api/admin/users/{uid}/curator` grava `curator: "true"|"false"` + `curator_areas: [...]` (subset de `books/films/series`) no doc do usuário-alvo.
  - `GET /api/admin/users?q=&limit=` lista/pesquisa usuários (limit 100).
- **Painel Admin** (`/pages/admin.html`, `admin.js`, `admin.css`):
  - Renderiza somente para `is_admin`; senão mostra "Acesso restrito".
  - Cada linha tem toggle "Curador" + chips de área (Livros/Filmes/Séries) que salvam ao clicar.
  - Busca por username com debounce.
- **My Office** (`/pages/office.html`, `office.js`):
  - Renderiza somente para `is_curator`; senão "Só curadores".
  - Mostra áreas liberadas pelo admin no topo.
  - Tabs "Publicações" / "Recomendações" com placeholders (editor + persistência ficam na próxima fase D).
- **Selo de curador** (`CURATOR_SVG` em `auth-lib.js`) — círculo dourado #B8860B com estrela branca. Aparece ao lado do @handle no perfil, dropdown do menu, e em resultados de busca. Só quando `Users/{uid}.curator == "true"`.
- **Menu do usuário no header** agora mostra dinamicamente: "Painel Admin" (se admin), "My Office" (se curador) — persistente em todas as páginas via `mountAuthNav()`.
- **`brunetederibeiro@gmail.com`** setado como admin (`Users/xqzaZsGYaFh69T6IURN0LsSjcJc2.admin = "true"`) para testar o fluxo.
- **`ricky`** setado como curador (`curator: "true"`, `curator_areas: ["books","films","series"]`) para demonstrar os dois selos juntos no perfil.
- **Rate limit aumentado**: `IMG_RATE_LIMIT` 60→**300 req/min por IP** (60 era baixíssimo para páginas com 28+ capas + navegação; causava o "loop" reportado).
- **Negative cache mais permissivo**: TTL 300→30 s + só cacheia status *permanentes* (404, 410, 415, 451). Erros transitórios (5xx, 429, timeouts) são retentados na próxima requisição — evita "capa presa quebrada por 5 min por causa de pico do upstream".
- **Migração para coleção `Users`** (capital U, já existente + usada pelo app mobile):
  - Docs em `Users/{uid}` com campos originais: `uid`, `username`, `name`, `email`, `image`, `cover`, `userbio`, `verified` (string "true"/"false").
  - Backend converte `verified` string→bool na serialização das APIs.
  - Uniqueness ainda garantida via `usernames/{username_lower}` (reservation table) + fallback query `Users.where(username==key)` para contas legadas criadas pelo app mobile sem passar pela reservation.
  - Frontend passou a usar os nomes de campo `name` / `userbio` / `image` em vez de `display_name` / `bio` / `photo_url`.
- **Selo de verificação por curadoria**:
  - SVG inline (`VERIFIED_SVG` em `auth-lib.js`) — estrela azul (#0088A9) com check branco.
  - Renderizado **somente** quando `Users/{uid}.verified == "true"`. Contrário → completamente invisível.
  - Aparece ao lado do @handle no perfil público (`data-testid="profile-verified-badge"`) e no dropdown do menu de usuário (`data-testid="user-menu-verified"`).
  - `/api/users/search` retorna `verified: bool` para consumo no listagem futura (Fase D).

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
- P0: Adicionar `cover-fetch.preview.emergentagent.com` (ou domínio final) em **Firebase Console → Auth → Settings → Authorized domains** para os emails de verificação/reset funcionarem.
- **Fase C** (próxima sessão): Reading lists (JÁ LI / LENDO / PAREI / QUERO LER) — CRUD + exibição no perfil.
- **Fase D**: Follow system, feed personalizado, editor de publicações e recomendações para curadores.
- **Fase E**: Widget "Sustentabilidade digital" na About com métricas de todos os assets.
- **Melhorias**: Gallery grid layout responsivo em telas grandes; suporte a login social (Google/Apple) quando o usuário quiser.


### Fase D (batch grande) — Milestones, Sustentabilidade, Editor de curadores, Feed personalizado, Quadro de recados (2026-02-04)
- **Bug fix visibility 500** (`auth_firebase.py:336-354`): PATCH /users/me com `list_visibility` agora usa `snap.to_dict().get(...)`.
- **Bug fix register mobile alignment** (`auth.css`): `@media (max-width: 500px)` para `.auth-shell` e `.auth-card`.
- **Padronização de search** — 6 páginas atualizadas (`about.html`, `gallery.html`, `settings.html`, `contact.html`, `admin.html`, `office.html`) com `.search-container.search-container--header` + `search-lib.js`. Placeholder unificado 'Buscar livros, filmes, séries, pessoas...'.
- **Milestone badge no perfil**: tiers 10 / 100 / 500 / 1000 / 10 mil seguidores. Ex: "🌟 100 seguidores desde 2026".
- **Widget Sustentabilidade Digital** na About: 4 stats live + barra, consumindo `/api/img/stats` a cada 15s.
- **Editor de curadores My Office**: formulário Publicações + Recomendações com validação, listagem, delete. Backend: `posts.py` (`/api/posts/publications`, `/api/posts/recommendations`, `/api/posts/me`, `/api/posts/{id}` DELETE, `/api/posts`, `/api/feed`).
- **Feed personalizado "Da sua rede" na Home**: consome `/api/feed?limit=12` (posts dos usuários seguidos).
- **Quadro de recados no Contato**: `wall.py` com POST/GET/DELETE `/api/wall/messages`. Delete pelo autor ou admin.
- **Race condition fix** (`settings.js`): toggles de visibilidade `disabled` até `/users/me` carregar.

### Fase D (batch 5) — Backfill, Notificações in-app, Share, Padronização final de header (2026-02-05)
- **Backfill script** (`backend/scripts/backfill_follow_counts.py`): recomputa `follower_count`/`following_count` para todos os `Users`. Idempotente. Executado uma vez (11 users).
- **Notificações in-app** (`backend/notifications.py` + `frontend/assets/js/notifications.js`):
  - Backend: `GET /api/notifications/me`, `GET /api/notifications/me/unread-count`, `POST /api/notifications/mark-read` (aceita `{ids}` ou `{all:true}`), `DELETE /api/notifications/{id}`.
  - Triggers: `create_follow_notification()` chamado em `follows.py`; `create_new_post_notifications()` (fanout) chamado em `posts.py` após criar publication/recommendation.
  - Frontend: `notifications.js` auto-mounta o sino no `<header>` de TODAS as páginas (inclusive Contato), fica hidden para anônimos, polling da contagem a cada 30s, dropdown com últimas 20 notificações, mark-all-as-read.
- **Post permalink** (`backend/posts.py`: `GET /api/posts/{id}` + `frontend/pages/post.html` + `assets/js/post.js`): página shareable de uma publicação/recomendação.
- **Botão compartilhar** nos cards da Home + no post.html: `navigator.clipboard.writeText` com fallback via `window.prompt`, feedback visual 'Copiado!' por 1.6s.
- **Padronização final de header**: login/register/forgot/verify/thankyou/library/results/details agora têm mesmo `<a class='logo'>...</a>` + nav Library/Gallery/About + `.search-container` + `.nav-auth-area` idênticos à Home. Contato mantém o dele (exceção requisitada).



### Fase D (batch 6) — Favoritos, Web Push, Follow/Fav em cards, Trocar email/senha (2026-02-06)
- **Favoritos** (`backend/favorites.py` + `frontend/pages/favorites.html` + `assets/js/favorites.js`): POST/DELETE `/api/favorites/{post_id}`, GET status + list. Botão coração no card da Home e no permalink. Página `/pages/favorites.html` (auth required) lista tudo com opção de remover.
- **Web Push Notifications** (`backend/webpush_module.py` + `assets/js/push-lib.js` + `service-worker.js`): VAPID keys em `/app/backend/secrets/` + `.env`. Endpoints `/api/push/{public-key,subscribe,unsubscribe}`. Toggle em Configurações liga/desliga a assinatura + auto-resume no load quando permissão já concedida. Fanout automático integrado em `create_follow_notification` e `create_new_post_notifications` via `send_push_to_user()` — prune de 404/410 subs.
- **Botão Seguir no card** (Home + permalink): `.follow-btn--card` (preto ↔ 'Seguindo' branco com borda). Escondido se autor for o próprio usuário logado ou anônimo.
- **Botão Favoritar no card** (Home + permalink): coração, vermelho quando ativo, alterna via /api/favorites.
- **Change email/password via Firebase**: `settings.js` já usa `verifyBeforeUpdateEmail` (email) e `sendPasswordResetEmail` (senha). UI reorganizada em `.settings-actions-row` com 3 botões.

### Fase D (parcial) — Follows + Foto de perfil + Bug fixes (2026-02-03)
- **Follow system backend** (`backend/follows.py`): `POST/DELETE /api/follow/{username}`, `GET /api/follow/{username}/status`, `GET /api/users/{username}/followers|following`. Contadores `follower_count`/`following_count` mantidos com `Increment` atômico em `Users/{uid}`.
- **Follow UI no perfil** (`profile.html` + `profile.js`): botão Seguir/Seguindo com update otimista + rollback em erro, contadores clicáveis, "Editar perfil" quando é o próprio user.

### Fase D (batch 7) — Contadores sociais, Notif fav/share/comment, Comentários, Coleções (2026-02-07)
- **Contadores nos posts** (`posts.py`, `favorites.py`): `favorite_count`, `share_count`, `comment_count` no doc do post via `firestore.Increment` atômico. Exibidos como '❤ N 💬 N ↗ N' nos cards da Home e no permalink.
- **Compartilhar agora "conta"** (`posts.py`: `POST /api/posts/{id}/share`): incrementa share_count e notifica o autor (in-app + push).
- **Notificações fav/share/comment** (`notifications.py`): 3 novos producers — `create_favorite_notification`, `create_share_notification`, `create_comment_notification`. Todos disparam fanout push via `send_push_to_user`.
- **Comentários públicos** (`backend/comments.py` + comments-section em `post.html`/`post.js`): `POST/GET /api/posts/{id}/comments`, `DELETE /api/comments/{id}`. Autor do comentário, admin e dono do post podem apagar. Contador `comment_count` mantido no post.
- **Coleções de favoritos** (`backend/favorite_collections.py` + UI em `favorites.html`/`favorites.js`): `POST/GET/PATCH/DELETE /api/collections`, `/items` (add/remove) e `/reorder`. Ordem persistida na array de items. UI com nome/descrição, lista expansível, reorder via ▲▼, remover, renomear, apagar. Select "Adicionar a coleção" em cada card de favorito. `GET /api/collections/{id}` público para futuros links compartilháveis.
- **Módulo renomeado**: `collections.py` → `favorite_collections.py` para evitar conflito com stdlib Python.
- **Acessibilidade**: emojis dos stats agora com `aria-hidden` + `aria-label` no span externo.

- **Upload de foto de perfil** (`backend/user_uploads.py`, `settings.js`): `POST /api/users/me/photo` (multipart) processa via Pillow (EXIF rotate, downscale 512x512, JPEG q85), salva em `USER_UPLOADS_DIR=/app/backend/.user_uploads/`, atualiza `Users/{uid}.image = /api/users/photo/{uid}.jpg?v=<ts>`. `DELETE /api/users/me/photo` remove. `GET /api/users/photo/{filename}` serve com `Cache-Control: 86400`. Client-side downscale via Canvas antes do upload para economizar banda.
- **Bug fix admin curator 500** (`auth_firebase.py`): `admin_set_curator` usa `allowed_areas = {books, films, series}` local, sem referência a variável indefinida.

### Fase D (batch 8) — Subcol migration, página pública de coleção, drag&drop, comment threading, capas 2×2 (2026-02-08)
- **Subcollection migration** (`favorite_collections.py`): quando uma coleção ultrapassa 200 items no array, `_migrate_to_subcol()` move tudo para a sub-coleção `items` do doc e limpa o array. `_load_items()` abstrai a leitura em ambos modos. Todas as operações (add/remove/reorder) suportam ambos.
- **Página pública** `/pages/collection.html?id=` (backend `GET /api/collections/{id}` já retorna owner snapshot): link compartilhável, capa 2×2 gerada automaticamente, share button que copia URL, grid de posts.
- **Capa 2×2 automática** também no card de cada coleção em `/pages/favorites.html` (mini-cover 64×64) — usa a imagem do autor de cada um dos primeiros 4 posts, com fallback para gradient tinted por área com a inicial do autor.
- **Drag-and-drop real** (`favorites.js` `wireDragDrop/persistOrder`): HTML5 nativo com handle '⋮⋮', outline visual durante drag, persiste automaticamente via `POST /api/collections/{id}/reorder` no dragend. Removidos os botões ▲▼.
- **Threading em comentários** (`backend/comments.py` + `frontend/post.js`): `parent_id` no schema com validação (parent existe + é do mesmo post). Autor do comentário pai também recebe notif quando alguém responde. UI: botão "Responder" abaixo de cada comentário, form inline com Cancelar/Responder. Depth limite de 2 no client (server sem limite).
- **Bug de contraste**: `.collection-view` usava `<header>` interno que colidia com o `header` global (bg preto). Trocado para `<div class="collection-view__head">`.

- **QA test accounts** semeadas: `qa.alice@example.com` (admin) e `qa.bob@example.com` (curator) com senha `Test1234!` e email_verified=true.
- **Testes automatizados** (`backend/tests/test_p0_flows.py`): 9/9 pytest passaram. Frontend testado via Playwright — 100%.

### Fase E (Iteração 8) — Explorar Coleções, reorder de coleções, depth cap (2026-02-05)
- **Home — "Explorar coleções"** (`frontend/index.html`, `assets/js/index.js`, `assets/css/style.css`): nova seção `#explore-collections` renderiza cards com mosaico 2×2 de avatares (com fallback tint por área), owner, nome, descrição e badge de contagem. Consome `GET /api/collections/popular?limit=12` (público). Section fica `hidden` quando não há resultados.
- **Reorder de coleções** (`favorites.js`, `favorite_collections.py`): novos botões ▲/▼ (`col-move-up-*` / `col-move-down-*`) em cada `col-card`, swap local + persist via `POST /api/collections/reorder` (payload `{col_ids:[...]}`). Backend também aceita ids desconhecidos ignorando-os e faz append das coleções owned que não estão no payload.
- **Comment thread depth cap** (`backend/comments.py`): `MAX_THREAD_DEPTH=3`, helper `_thread_depth()` faz walk até raiz (com hop cap 8). Se um reply chegaria em depth ≥ MAX, o `effective_parent_id` é silenciosamente remapeado para o ancestor mais raso ainda dentro do limite — nunca 500, sempre 200 com doc.
- **Popular endpoint** (`GET /api/collections/popular`): agrega `favorite_count` dos posts (cap 30) de cada coleção; preview_posts com 4 primeiros items; retorna também `owner` snapshot para render sem N+1 no cliente.
- **Testes iteração 8**: 6/6 backend (`test_iteration8_flows.py`) + 100% frontend (Playwright).

### Fase F (Iteração 9) — Materialised score, "Novas essa semana", refactor JS Home (2026-02-05)
- **`favorite_score` materializado** (`favorite_collections.py`): novos campos `favorite_score` + `score_updated_at` no doc. Helpers `_compute_score()` (soma `favorite_count` dos primeiros 30 items), `_write_score()` e `_refresh_score_if_stale()` (TTL 15 min). Recomputado em `add_item`/`remove_item` (com `logger.warning` em falha).
- **`/api/collections/popular` v2**: em vez de N+1 por request, ordena pelo `favorite_score` persistido; refresh lazy quando `score_updated_at` está stale (>15 min). Endpoint continua público.
- **`/api/collections/recent`** (novo, público): últimas coleções não-vazias por `created_at DESC` (limit 12).
- **Home — "Novas essa semana"** (`#recent-collections`): novo carrossel horizontal com scroll-snap, ao lado do "Explorar coleções". Mesmo card design; testids `recent-col-<id>`.
- **Refactor `index.js`**: quebrado em `home-search.js` (Firebase + busca de livros/usuários, expõe `window.searchBooks`), `network-feed.js` (feed personalizado), `explore-collections.js` (popular + recent), `home-common.js` (helpers). `index.js` agora só orquestra.
- **Backfill**: `python3 -m scripts.backfill_collection_scores` popula `favorite_score` em todas as coleções existentes. Idempotente, seguro pra re-run.
- **Testes iteração 9**: 5/5 backend (`test_iteration9_flows.py`) + 100% frontend, sem regressão da iteração 8.



### Fase G (Iteração 10) — Seguir Coleção + cache popular + filtros + rate-limit (2026-02-05)
- **Seguir coleção (feature de engajamento)** (`favorite_collections.py` + `notifications.py`): nova collection Firestore `collection_follows` com id determinístico `{col_id}_{uid}` (idempotente), campo `follower_count` no doc da coleção. Endpoints:
  - `POST /api/collections/{id}/follow` (auth, 400 em `own_collection`)
  - `DELETE /api/collections/{id}/follow` (auth)
  - `GET /api/collections/{id}/follow/status` (público, retorna `{following, self, follower_count}` — parse do Bearer opcional)
- **Fanout de notificações**: `_fanout_new_item_notification()` disparado em `add_item`, criando notif `kind=collection_new_item` para todos os followers (exceto actor + owner) com in-app + web push (`create_collection_item_notifications` em `notifications.py`).
- **Frontend** (`collection.html`/`.js`): botão `#col-follow-btn` com estados Seguir/Seguindo, badge de contagem, hover vermelho para desfazer. Anon users veem o botão e são redirecionados para `login.html?next=<url>` (login.js agora honra `?next=` param).
- **Popular Cache** (`system/popular_cache`): TTL 30 min, invalidado automaticamente em `add_item`/`remove_item`/cron. Endpoint `/collections/popular` retorna `{results, cached}`. Cold hit constrói top-50 unfiltered; filtros por `area` operam sobre o cache quente.
- **Filtros por área**: `dominant_area` computado durante `_compute_score()` (moda das áreas dos primeiros 30 items). Chips na Home (`Todas/Livros/Filmes/Séries`) com `aria-pressed`. Empty state `[data-testid=explore-empty]`.
- **Rate-limit `POST /collections/reorder`**: 30 req/min por uid, in-memory bucket com prune quando dict > 5000 entries. 429 `rate_limited`.
- **Cleanups**: `_parse_iso()` helper unifica parse ISO-8601; `system/popular_cache` acessado via `fs.collection('system').document('popular_cache')` (mais legível).
- **Cron**: `scripts/refresh_stale_scores.py` (30 min) refresca scores + `dominant_area` + invalida cache. Idempotente.
- **Testes iteração 10**: 12/12 backend (`test_iteration10_flows.py`) + 100% frontend.


### Fase H (Iteração 11) — Social-proof, "Coleções que sigo", warmer, a11y (2026-02-05)
- **Social-proof avatars** (`collection.html`/`.js` + `favorite_collections.py`): novo endpoint público `GET /api/collections/{col_id}/followers?limit=N` (sort in-memory, sem exigir composite index). Strip `.col-followers` com avatares sobrepostos + `+X` link para overflow. Atualiza após toggle do próprio botão de seguir.
- **"Coleções que sigo"** (`profile.html`/`.js`): novo endpoint autenticado `GET /api/collections/me/following` (path `/me/following` para evitar shadow do `/{col_id}`). Seção renderiza apenas quando `viewer === profile.uid` (dono vendo seu próprio perfil).
- **A11y**: `aria-live="polite"` + `aria-atomic="true"` no `.col-follow-btn__count` (screen readers anunciam a mudança de contagem).
- **Warmer assíncrono**: task `_popular_cache_warmer` em `server.py` roda a cada 15 min (initial delay 5s) — rebuild do `system/popular_cache` em background, cold-hit users nunca pagam o scan de 500 docs.
- **login.js**: honra `?next=` param, para redirect pós-login (usado pelo botão "Seguir esta coleção" em fluxo anon).
- **Rate-limit distribuído (Redis)**: DEFERRED — requer provisão de Redis. In-memory bucket com prune > 5000 uids fica como solução atual.
- **Testes iteração 11**: 7/7 backend (`test_iteration11_flows.py`) + 100% frontend.


## File map (proxy + fallback)
- `backend/server.py` — imports, helpers, `/api/img`, `/api/img/stats`, rate-limit.

### Fase I (Iteração 12) — Curadores em destaque, cursor pagination, empty state (2026-02-05)
- **Curadores em destaque** (`/pages/curators.html` + `backend/curators.py`): novo endpoint público `GET /api/curators/featured?limit=N&area=books|films|series` cacheado em `system/curators_cache` (30 min TTL). Score = `sum(favorite_score)` + `5*recent_posts_30d` (posts nos últimos 30 dias pesam mais). Cada card mostra avatar, nome, `curator_areas` como pills, contagem de publicações recentes, favoritos totais e mosaico 2×2 da coleção top do curador.
- **Filtro por área** na página `/pages/curators.html` — chips reutilizam a estética de `explore-filters` e filtram sobre `curator.curator_areas`.
- **Link "Curadores" na navegação global**: adicionado em todas as páginas via sed (`nav__links`).
- **Empty-state em "Coleções que sigo"**: quando o dono do perfil ainda não segue nada, exibe copy `Você ainda não segue nenhuma coleção` + CTAs para `/pages/curators.html` e `/`. Estilos em `.profile-followed-empty`.
- **Cursor pagination em `/collections/{id}/followers`**: aceita `?before=<iso_timestamp>` e retorna `next_cursor` no payload — suporta follower counts arbitrariamente grandes sem exigir composite index.
- **Testes iteração 12**: 7/7 backend (`test_iter12_curators.py`) + 100% frontend.

### Fase J (Iteração 13) — Streaks, denormalização de recent_followers, precomputed favorite_score_total, All Followers page (2026-02-05)
- **Streaks (feature de engajamento)** (`streaks.py` + `posts.py`): campos `posts_streak_weeks`, `posts_streak_best`, `posts_streak_last_iso_week`, `posts_streak_updated_at` no user doc. `bump_publication_streak()` hookado em `POST /posts/publications` e `POST /posts/recommendations`. Same-week idempotent; gaps ≥1 semana zeram a sequência; incremento na semana imediatamente seguinte. Badge "🔥 X semanas publicando" no perfil (só curadores) e no card de `/pages/curators.html`.
- **Denormalização `recent_followers[10]`** (`favorite_collections.py`): array mantido em sincronia via `_push_recent_follower` (follow) e `_remove_recent_follower` (unfollow). Fast-path em `/collections/{id}/followers?limit<=10&&!before` retorna imediatamente sem o in-memory sort de 500 docs.
- **Precomputed `favorite_score_total`** no user doc (`_refresh_owner_total`): recomputado automaticamente sempre que qualquer collection do dono tem score refreshed. `curators.py` prefere o valor cacheado. Elimina O(N·collections) por curador em `_build_featured`.
- **All Followers page** (`/pages/collection-followers.html`): lista paginada de todos os seguidores usando cursor `?before=<iso>`. "+X" badge no card da coleção agora linka para essa página.
- **Backfill** (`scripts/backfill_denormalised.py`): materializa `favorite_score_total` em todos os users + `recent_followers` em todas as collections com follower_count > 0. Idempotente.
- **Bugfix descoberto pelo testing agent**: `new URL('/api/…')` sem base URL falha; `collection-followers.js` agora passa `window.location.origin` como segundo argumento.
- **Testes iteração 13**: 8/8 backend (`test_iter13_denormalised.py`) + 100% frontend.


### Fase K (Iteração 14) — UI polish + pagination + editor picker (2026-02-05)
- **Library rebuild** (`pages/library.html` + `assets/js/library.js`): header agora usa `style.css` (idêntico ao Home). Removido `library.css` standalone. In-memory pagination (12 livros/página, ← → sem reload).
- **Rename global**: "Library" → "Estante" e "About" → "Sobre" em todos os HTMLs via sed. Zero menções antigas.
- **Home feed** (`assets/js/index.js`): substituído grid de livros pelo grid de posts dos curadores (`/api/posts?limit=9`). Card `.curator-post-card` com cover como bg, pill de área (Livros/Filmes/Séries), título truncado em 60 chars com `…`, nome do autor.
- **Bandwidth badge** (`stats-badge.js` + `cover-fallback.css`): clicável, colapsa para ícone 📊 com `.is-collapsed`; estado persiste em `sessionStorage`.
- **Follow button na coleção**: label "Seguir coleção" (era "Seguir esta coleção"), SVG 14px, gap/padding rebalanceados.
- **Admin pagination** (`admin.html` + `admin.js`): 10 usuários/página com ← → sem reload; busca mantida. Backend `/admin/users` limit cap 100 → 500.
- **Editor picker** (`office.js`): campo raw "ID do livro" substituído por autocomplete searchável — busca `books` no Firestore por prefix, seleção salva id no hidden input + chip com botão × para limpar. Zero necessidade de o curador conhecer IDs.
- **Testes iteração 14**: 3/3 backend + 100% frontend (`test_iter14_smoke.py`).



### Fase L (Iteração 15) — "Em alta", Hall of Fame, streak-at-risk push, editor area filter (2026-02-05)
- **"🔥 Em alta" badge** (`posts.py` + `index.js`): endpoint `/api/posts` marca top-3 posts com engagement > 0 nos últimos 14 dias (`favorite_count + share_count*2 + comment_count`) como `is_trending=true`. Home renderiza pill vermelho animado (pulse 2.6s) na meta strip do card.
- **Hall of Fame** (`curators.py` + `/pages/hall-of-fame.html`): novo endpoint `GET /api/curators/hall-of-fame?limit=10` (top by `posts_streak_best`). Página com hero 🏆, medalhas 🥇🥈🥉 para top-3, avatar+nome+username+streak. Trophy button na hero da página `/pages/curators.html` linka pra lá.
- **Streak-at-risk push**: task `_streak_at_risk_reminder` em `server.py` roda hourly, dispara web push a curadores com `posts_streak_weeks >= 2` que ainda não publicaram na ISO week atual, apenas na janela **Dom 20-22h America/Sao_Paulo (UTC 23-01 Mon)**. Deduped por `_streak_reminder_last_sent_iso_week`.
- **Editor picker area filter** (`office.js`): quando `area` do formulário de recomendação é `films` ou `series`, o input é desabilitado + mostra aviso amarelo ("Ainda não é possível vincular filmes/séries à recomendação — em breve"). Volta a ser editável ao selecionar `Livros`.
- **Bugfix descoberto**: bloco `.office-picker__empty {` sem `}` no `style.css` (linha 2087) — o parser CSS ignorava silenciosamente todas as regras posteriores. Corrigido + confirmado com `getComputedStyle(...).display === 'grid'` na Hall of Fame.
- **Testes iteração 15**: 6/6 backend (`test_iter15_trending_hof.py`) + 100% frontend.

- `backend/requirements.txt` — `httpx==0.28.1`, `pillow==12.3.0`.
- `backend/.env` — `IMG_CACHE_DIR`, `IMG_RATE_LIMIT`, `IMG_RATE_WINDOW`.
- `frontend/assets/js/proxied.js` — helper.

### Fase M (Iteração 16) — Trending Hero, HoF cache, webpush cleanup (2026-02-05)
- **"Trending esta semana" hero** (`trending-hero.js` + `posts.py`): novo endpoint `GET /api/posts/trending?limit=<N>` retorna top-3 posts com `engagement_score = fav + share*2 + comment` nos últimos 7 dias. Frontend renderiza 3 cards grandes (aspect 4:3) com rank badge #1/#2/#3, cover, area pill, 🔥 Em alta pill, título, autor, e stats de engajamento — na primeira dobra da Home, antes do network feed.
- **HoF cache** (`curators.py`): `system/hall_of_fame_cache` com TTL 15 min. Response inclui `cached: bool`.
- **Webpush malformed subscription cleanup** (`webpush_module.py`): expandido `except` catch — subscriptions com ASN.1/InvalidKey/deserialize errors são apagadas do Firestore + logs `webpush: reaped malformed subscription {id} ({exc_type})`. Streak-at-risk push agora não falha silenciosamente em subs corrompidas.
- **Bug fix descoberto e corrigido**: `<a class='trending-card__author-link'>` estava aninhado dentro de `<a class='trending-card'>` — HTML inválido, browser fragmentava cada card em 3 `.trending-card` elements. Trocado inner por `<span class='trending-card__author-name'>`.
- **Testes iteração 16**: 5/5 backend (`test_iter16_trending_hof_cache.py`) + 100% frontend.


### Fase N (Iteração 17) — Página de detalhes do Curador + Em alta na Gallery + banner colapsável polido (2026-02-05)
- **Banner "Otimização de banda ativa" refinado** (`stats-badge.js` + `cover-fallback.css`): quando colapsado agora é um círculo 34×34 mostrando **apenas o ícone 📊** (o dot pulsante e todos os textos são escondidos). Toggle mantém `aria-expanded` sincronizado com o estado, aria-label muda entre "clique para minimizar" / "clique para expandir". Estado persiste em `sessionStorage` (chave `bw-badge-collapsed`).
- **"Em alta esta semana" na Gallery** (`/pages/gallery.html` + `assets/js/gallery-trending.js` + `gallery.css`): consome `GET /api/posts/trending?limit=3` e renderiza strip entre o hero e a grid de categorias, apenas se houver resultados (`section[hidden]` até então). Cards compactos com rank #1/#2/#3, avatar, area pill, 🔥 Em alta pill, título e stats de engajamento — linka para `post.html?id=<pid>`.
- **Página de detalhes do Curador** (`/pages/curator.html?u=<username>` + `assets/js/curator-details.js` + `assets/css/curator-details.css`):
  - Backend: `GET /api/curators/{username}/streak-history?weeks=<4..52>` retorna `{curator, current, best, last_iso_week, favorite_score_total, weeks:[{iso_week, count, start_date}]}`.
  - Hero: avatar (foto ou inicial gradient), nome + badge, @handle, area pills, bio, 3 stats (🔥 semana atual, 🏆 melhor streak, ❤ favoritos totais).
  - Gráfico semanal: 12 barras verticais (padrão) com barra `--current` destacada.
- **Streak badges viraram links**: `curators.js`, `hall-of-fame.js` e `profile.js` agora usam `<a href="curator.html?u=<username>">`.
- **Bug fix descoberto**: `<header class="curator-streak__head">` e `<header class="gallery-trending__head">` estavam sendo estilizados pelo `header {}` global. Trocado para `<div>` em ambas as páginas.
- **Testes iteração 17**: 6/6 backend (`test_iter17_streak_history.py`) + 100% frontend.


### Fase O (Iteração 18) — Compartilhar streak + P2 finais + fix generalizado do bug <header>/<footer> aninhados (2026-02-05)
- **Estante — 15 itens por página**: `library.js` `PAGE_SIZE=15` (era 12).
- **Header padrão em `details.html`**: linkado `style.css`, removidas as regras duplicadas de `header/logo/nav/search` em `details.css`. Search input recebeu a classe helper `.search-container--header`. Visualmente idêntico à Home.
- **P2 — Notificação in-app 12h antes de quebrar streak**: novo helper `notifications.create_streak_at_risk_notification(uid, weeks, iso_week)` (idempotente por `iso_week` via id determinístico `streak_at_risk_<uid>_<iso_week>`); novo task periódico em `server.py` `_streak_at_risk_in_app_reminder` roda 1x/hora e dispara em `weekday=6, hour in (12,13)` UTC (≈ Domingo 9h BRT — ~12h antes do push já existente das 20-22h BRT). `notifications.js` agora renderiza o kind `streak_at_risk` com CTA para `/pages/office.html`.
- **Enhancement — Compartilhar streak**:
  - Backend: novo módulo `curator_og.py` com `GET /api/curators/{username}/streak-og.png?weeks=4..24`. Gera PNG 1200×630 com Pillow (gradiente diagonal + glow laranja + nome/handle + 3 estatísticas grandes: 🔥 semanas atuais / 🏆 melhor streak / ❤ favoritos + gráfico semanal com barra "current" destacada em vinho). Cache in-memory 10 min, chave `uid:weeks`, LRU-ish prune quando >200.
  - Frontend: novo botão `.btn--share` (gradiente laranja→vinho) em `curator.html`. Onclick → `navigator.share({files:[png]})` se disponível, senão abre `.streak-share-modal` com preview da imagem OG, `⬇ Baixar imagem` (download attr), `📋 Copiar link` (com feedback ✓ Copiado 1.6s), e botões Twitter/X, WhatsApp, Telegram usando intents.
- **Bug fix generalizado — <header>/<footer> aninhados**: o CSS global `header { padding: 30px 10%; background: var(--off-dark); ... }` e `footer { background: var(--off-dark); ... }` afetavam TODA `<header>`/`<footer>` da página (incluindo dinâmicas geradas por `post.js`, `wall.js`, `network-feed.js` etc). Solução: escopar todas essas regras para `body > header` / `body > footer` em `style.css`, `library.css`, `results.css`, `details.css`. Feature-work HTML (curator.html, gallery.html, post.html) que já tinha sido convertida para `<div>` continua igual, mas agora qualquer semântica de `<header>` interna é segura.
- **Testes iteração 18**: 8/8 backend (`test_iter18_share_og_streak.py`) + 100% frontend (iter18 + iter18b após hotfix).


### Fase O.1 (Iteração 18c) — Polimentos de UI (2026-02-05)
- **Comentários em `/pages/post.html` — nome dos autores** estava com `color: var(--off-white)` porque o `contact.css` (que define `.wall-item__name { color: #24252A }`) não estava linkado em `post.html`. Só `wall.js` na página de Contato/Recados carregava esse CSS. **Fix**: adicionado `<link rel="stylesheet" href="../assets/css/contact.css" />` em `post.html` — `.wall-item__name` agora renderiza com `rgb(36,37,42)` (escuro) tanto em Alice QA quanto Bob QA. Handles em cinza (`.wall-item__handle`) permanecem intactos.
- **Ícone verificado (VERIFIED_SVG)** foi redesenhado. Antes era uma estrela poligonal (starburst com 10 pontos) que parecia esquisita; agora é um **círculo cheio** azul (`#0088A9`) com checkmark branco — usando exatamente o mesmo `viewBox="0 0 24 24"` e `circle cx=12 cy=12 r=10` do `CURATOR_SVG`. Como ambos usam as mesmas classes `.verified-badge--inline` / `.curator-badge--inline` (14px), agora aparecem **redondos e do mesmo tamanho** lado a lado.
- **Botão "Hall of Fame" em `/pages/curators.html`** era só um troféu 🏆 dentro de um círculo dourado — parecia decorativo, não clicável. Redesenhado como **pill CTA**: `🏆 Hall of Fame →` com gradiente dourado, ícone dentro de um círculo interno translúcido, seta que translada no hover. Em mobile (`<= 620px`) o botão vira position: static para não sobrepor o título.
- **Banner "Otimização de banda ativa" refinado** (`stats-badge.js` + `cover-fallback.css`): quando colapsado agora é um círculo 34×34 mostrando **apenas o ícone 📊** (o dot pulsante e todos os textos são escondidos). Toggle mantém `aria-expanded` sincronizado com o estado, aria-label muda entre "clique para minimizar" / "clique para expandir". Estado persiste em `sessionStorage` (chave `bw-badge-collapsed`).
- **"Em alta esta semana" na Gallery** (`/pages/gallery.html` + `assets/js/gallery-trending.js` + `gallery.css`): consome `GET /api/posts/trending?limit=3` e renderiza strip entre o hero e a grid de categorias, apenas se houver resultados (`section[hidden]` até então). Cards compactos com rank #1/#2/#3, avatar, area pill, 🔥 Em alta pill, título e stats de engajamento — linka para `post.html?id=<pid>`. Fica escondido silenciosamente quando não há posts com engajamento na semana.
- **Página de detalhes do Curador** (`/pages/curator.html?u=<username>` + `assets/js/curator-details.js` + `assets/css/curator-details.css`):
  - Backend: `GET /api/curators/{username}/streak-history?weeks=<4..52>` retorna `{curator, current, best, last_iso_week, favorite_score_total, weeks:[{iso_week, count, start_date}]}` com resolução de username seguindo o mesmo fallback de `get_user_profile` (reservation → query por campo).
  - Hero: avatar (foto ou inicial gradient), nome + badge, @handle, area pills, bio, 3 stats (🔥 semana atual, 🏆 melhor streak, ❤ favoritos totais), botão "Ver perfil completo".
  - Gráfico semanal: 12 barras verticais (padrão) — Segunda de cada ISO week no eixo X. Bar `--active` (laranja), `--current` (destaque com halo laranja) e `--miss` (cinza baixo). Legenda embaixo. Contagem grande de publicações escrita no topo do bar quando > 0.
  - Empty/404: seção `curator-notfound` mostrada com CTA "Ver todos os curadores".
- **Streak badges viraram links**: 
  - `curators.js` `.curator-card__streak` → `<a href="curator.html?u=<username>">`
  - `hall-of-fame.js` `.hof-item__best` → `<a href="curator.html?u=<username>">`
  - `profile.js` streak badge → `<a class="profile-streak-link" href="curator.html?u=<username>">`
- **Bug fix descoberto**: `<header class="curator-streak__head">` e `<header class="gallery-trending__head">` estavam sendo estilizados pelo `header {}` global (`background-color: var(--off-dark)`, `padding: 30px 10%`), aparecendo como bloco azul-marinho dentro do conteúdo. Trocado para `<div>` em ambas as páginas.
- **Testes iteração 17**: 6/6 backend (`test_iter17_streak_history.py`) + 100% frontend.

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


### Fase P (Iteração 19) — Bugs P0 + Editor rico + Ownership + Aba Artigos (2026-02-07)

**Fase 1 — Bugs P0 do usuário:**
- **Home "Artigos mais recentes"** ganhou wrapper `<section class="recent-posts">` com header padrão. Cards `.feed .curator-post-card` mudaram de `aspect-ratio: 3/4` (alto demais, título somia) para **`4/3` + `min-height: 220px`**.
- **Gallery** libera navegação real: Livros/Filmes/Séries agora linkam para `library.html?area=<X>`.
- **Estante multi-categoria** com **drop-up** (`bottom: calc(100% + 8px)`). Selecionar troca URL via `history.replaceState` sem full reload. Films/Series exibem placeholder "Nenhum item em X ainda.".
- **Busca universal**: `search-lib.js` consulta `books` + `films` + `series` + `users`, agrupado por seção. `window.searchBooks` set incondicionalmente. Linkado em index/library/details.

**Fase 2 — Editor + Ownership:**
- **Backend novos endpoints**:
  - `POST /api/posts/covers/upload` (Pillow 1600×900 quality 82, 8 MB limit).
  - `PATCH /api/posts/{id}` owner-only (`title/body/blurb/cover_image/archived`). Content changes bumpa `edited_at`; archive toggle NÃO.
  - `GET /api/posts?author_username=<u>&include_archived=<bool>`.
  - Serializer inclui `cover_image`, `cover_seed`, `edited_at`, `archived`.
- **`editor-lib.js`** novo módulo: `mountRichEditor()` (contenteditable + toolbar de 12 comandos) e `sanitizeHtml()` (whitelist de tags/atributos, força `target=_blank rel=noopener` em anchors externos, bloqueia `javascript:`).
- **Cover placeholder colorido** (`.cover-placeholder`): hash de `cover_seed` → paleta de 8 gradientes, título centrado sobre o gradiente.
- **My Office**: form com editor rico + uploader de capa; lista paginada 5x5 in-place; cada card com botões Editar (modal com editor pré-preenchido) / Arquivar / Apagar; cover+título linkam para post detail.
- **Post detail**: renderiza body com `sanitizeHtml`; cover (imagem OU placeholder); "Última edição: DD/MM/YYYY" quando editado; banner "arquivado" quando `archived=true`; **owner actions** (Editar/Arquivar/Apagar) visíveis SÓ para o autor.
- **Perfil do curador — aba Artigos**: nova `#profile-articles` renderizada **antes** das reading-lists tabs em curadores; paginação 5x5 in-place; não aparece para não-curadores.

**Testes iteração 19**: 11/11 backend pytest (`test_iter19_editor_ownership.py`) + 100% frontend flows.


### Fase Q (Iteração 20) — Hotfixes UI + Auto-save + Fase 3 Coleções (2026-02-08)

**Hotfixes UI:**
- **Drop-up da Estante**: reescrito com `position: fixed` + JS `getBoundingClientRect` para posicionar sempre 8-15px acima do botão. Fecha no scroll, reposiciona no resize. Se não houver espaço acima, cai para baixo do botão automaticamente.
- **Página de cadastro (register.html)**: `.auth-shell` agora tem `padding: 72px 20px 60px` (era 48px 20px), media query estendida para 640px (era 500px). Card fica com >=40px de gap ao topo do main e ao site-footer em qualquer viewport.

**Comportamento de arquivamento**:
- Backend: `GET /api/posts/{id}` valida Bearer token opcional e retorna 404 para archived posts quando o caller não é o autor. Trending e listagem pública ignoram archived. `/posts/me` continua retornando archived para o owner.
- Comportamento final: post arquivado só é visível ao autor no My Office (badge "Arquivado") e via link direto quando autenticado.

**Enhancement — Auto-save de rascunho** (`editor-lib.js`):
- Nova opção `draftKey` em `mountRichEditor(host, {draftKey})`. Throttle de 3s para salvar o `innerHTML` sanitizado em localStorage.
- Barra "Rascunho salvo · HH:MM" abaixo do surface.
- Ao recarregar, o rascunho é recuperado automaticamente e uma barra "Rascunho recuperado · descartar" aparece — o botão descarta limpa o localStorage e o editor.
- `clearDraft()` chamado após publish success — some com a barra e limpa a chave.
- Key namespaced por uid + kind: `karaboudjan:draft:publication:<uid>`.

**Fase 3 — Coleções (parte 1):**
- **Backend**:
  - `CollectionIn` / `CollectionPatch` aceitam `dominant_area` (`books|films|series`).
  - `_build_popular_results` reescrito: `score = follower_count * 10 + favorite_score`, filtra coleções criadas nos últimos 30 dias (TTL destaques). Response inclui `score`, `follower_count`, `favorite_score`.
  - `/collections/recent` reescrito para "Coleções da Curadoria": apenas owners com `is_curator=true` + `created_at >= now - 30 days`, ordenado por `follower_count` DESC.
- **Frontend**:
  - Nova página `/pages/collection-new.html` com form (radio pills books/films/series + nome + descrição), acessível pelo botão "＋ Criar coleção" no `library-hero__actions`.
  - `collection-new.js` cria via `POST /collections` (com dominant_area no payload) e redireciona para `collection.html?id=<id>`.
  - Home: renomeado h2 para **"Coleções da Curadoria"** com subtítulo "As coleções mais salvas entre os curadores neste mês.".

**Testes iteração 20**: 4/4 backend pytest (`test_iter20_hotfixes.py`) + 100% frontend flows.

**Fase 3 restante (para próxima iteração):**
- UI para adicionar/remover items dentro da coleção após criação
- Página `/pages/collection.html` polida (já existe backend, precisa revisar frontend)
- Empty state visual quando "Coleções da Curadoria" está vazia (atualmente `hidden`)

**Backlog restante:**
- 🟠 Fase 3 — Coleções (página de criação, popularidade por saves+views, "Coleções da Curadoria", TTL 1 mês)
- 🟠 Fase 4 — Seguidores/Bloqueios (páginas 20/página, privacidade, remover seguidor, bloquear + página bloqueados)
- 🟠 Fase 5 — Moderação (denúncias, restringir/banir, 3 strikes, pop-ups, "[CONTA BANIDA]")
- 🟢 Fase 6 — LGPD (Danger Zone → deletar conta, Política de Privacidade, banner de cookies)

---

## Iteração 22 — Fase 4 completa + Bugs UX (07 Jul 2026)

**Fase 4 (Sociais) FINALIZADA — Frontend wire-up completo:**
- **Profile (`profile.html` + `profile.js`)**: contadores "Seguidores/Seguindo" agora são links clicáveis (`profile-followers-link`, `profile-following-link`) → abrem `/pages/followers.html?u=<username>&mode=followers|following`. Botão **"Bloquear"** (`.follow-btn--block`, `[data-testid=profile-block-btn]`) exibido ao visitar perfil alheio; ao clicar abre modal `confirmDialog` de confirmação.
- **Settings (`settings.html` + `settings.js`)**: novo toggle **"Lista de seguidores"** (`#vis-followers-private`) que faz `PATCH /users/me { followers_private }`; nova seção "Pessoas bloqueadas" com botão `settings-blocked-link` → `blocked.html`.
- **UI Modal compartilhado** (`/assets/js/ui-modal.js` — NOVO): exports `confirmDialog({title, message, confirmLabel, danger}) → Promise<bool>` e `alertDialog(...)`. Usado por: bloquear usuário, apagar coleção, apagar post. CSS em `auth.css`.

**Bugs corrigidos:**
- **Post viewer glued text**: `<div>` blocks no body agora respeitam quebras via `.post-view__body p, .post-view__body div { margin: 0 0 0.9em }`. Também trata `<blockquote>`, `<ul>/<ol>`, `<h2>/<h3>`, `<img>`, links.
- **Favoritos mostrando `<div>` HTML**: novo helper `stripHtml()` em `favorites.js` gera preview em texto puro antes do `slice(200)`.
- **Confirm feio ao apagar coleção**: substituído `confirm()` por `confirmDialog()` bonito.
- **Adicionar item à coleção** (UX ruim): removido dropdown por card. Agora, ao expandir a coleção, aparece **inline `col-item-adder`** com campo de busca (`col-adder-search-<colId>`) + lista dos favoritos que ainda não pertencem à coleção com botão "＋ Adicionar" por item.

**Admin edit/archive de posts (nova feature):**
- Backend (`posts.py`): `PATCH /posts/{id}` agora aceita edições de **admin OR owner**. Se editor for admin não-dono, salva `edited_by_admin_uid` e `edited_by_admin_username` no doc.
- Serializer expõe esses campos publicamente.
- Frontend (`post.js`): `renderOwnerActions` async agora consulta `/users/me` → mostra Editar/Arquivar/Apagar para admin também; badge visual "🛡 Ação de moderador" ao lado dos botões.
- Banner `#post-edited`: quando `edited_by_admin_username` presente, mostra "Última edição: DATA · **editado pelo moderador @X**".

**Cover Cropper (curador):**
- `office.html` importa Cropper.js 1.6.2 via CDN.
- `office.js` — nova função `openCropModal(file)` → abre modal com aspect ratio fixo 16:9, zoom/rotate/reset, exporta canvas 1600×900 JPEG que é enviado ao `/posts/covers/upload`. Cancelar → sem upload.

**Backend fixes (índice do Firestore):**
- `blocks.py`: `GET /me/blocked` — removido `.order_by()` (composite index missing) → over-fetch + sort em memória.
- `follows.py`: `_paginate_follows` — mesmo pattern. Também corrigido bug de assinatura em `_optional_firebase_user` (faltava `request: Request` annotation → gerava 422).

**Testes iteração 22:**
- `/app/backend/tests/test_iter21_admin_and_privacy.py` (5/5): admin edit/archive, followers_private roundtrip + 403 para terceiros, block/unblock/status, cannot_block_self.
- `/app/backend/tests/test_iter22_review.py` (6/6): regressões cobertas.
- Total backend suite: 37/37 pytest passing.
- Frontend testing agent: 15/15 flows verificados 100%.

**Decisão de escopo (LGPD/Fase 6):**
- Usuário confirmou: NÃO haverá banner de cookies. Ao criar conta, usuário aceita automaticamente Política de Privacidade + tratamento de dados. Fase 6 simplificada — só precisa: (a) Danger Zone (deletar conta permanentemente); (b) página estática de Política de Privacidade linkada no footer/registro.

---

## 🟠 Próximas iterações (Fase 5 — Moderação P1)

- Sistema de **denúncias** (perfis + comentários) — modelo `reports` (target_type, target_id, reason, reporter_uid, status).
- Página Admin `/pages/admin.html` com denúncias paginadas 10/pág.
- Restringir/banir usuário (temp + permanente): `users.restricted_until`, `users.banned=true`.
- **3-Strike Penalty System**: `users.strikes:int`; ao chegar 3 → suspensão 90d; ao 4º → ban 120d. Pop-up de aviso no login + email automático (Resend/SendGrid).
- Fluxo "[CONTA BANIDA]"/"[CONTA DELETADA]" nos posts/comentários órfãos.

## 🟢 Fase 6 (LGPD — P2, escopo reduzido)
- Danger Zone em settings → deletar conta permanentemente.
- Página estática `/pages/privacy.html` (LGPD, política de retenção, 3-strikes).
- **NÃO** banner de cookies (usuário aceitou implicitamente ao criar conta).

## 🔵 Refatorações futuras
- Quebrar `server.py` (lifespan events + registro de routers → módulos separados).
- Extrair `stripHtml()` para util compartilhado (usado em favorites, cards de trending).


---

## Iteração 23 — UI Polish + Block Redesign + Danger Zone + Transparência (07 Jul 2026)

**Bugs corrigidos:**
- Cards da Home "Da sua rede" e Favoritos: (a) preview limpo (sem `<div>` HTML) via `stripHtml()`; (b) card inteiro clicável (não só o título); (c) ícone `↗` substituído por SVG paperplane (`SHARE_SVG` em auth-lib.js).
- Delete comment/wall/collection/post: todos usam `confirmDialog` bonito em vez de `confirm()`. Padrão único no site inteiro.
- Botão "Escolher imagem" no editor: agora `#0088A9` bg + branco (readable, era escuro no escuro).
- Upload de capa: melhor logging de erros (URL/status/body) pra debugar o "404 page not found" reportado — endpoint testado end-to-end via curl (200 OK).

**Sistema de bloqueio redesenhado:**
- Follow relations **PRESERVADAS** ao bloquear (não são mais severed). Ao desbloquear, tudo volta ao normal — como Instagram/Twitter.
- Bloqueado NÃO vê profile do bloqueador → `GET /users/:username` retorna 404 quando ou o viewer bloqueou o target ou vice-versa.
- Bloqueado NÃO aparece em search (`GET /users/search` filtra ambas direções).
- Comentários de blocked users **filtrados** do `GET /posts/:id/comments`.
- Botão "Bloquear/Desbloquear" no profile é toggle in-place (não redireciona para Home).

**Post-login banners → Home:**
- Novo `/assets/js/home-alerts.js` renderiza banners em `#home-alerts`. Login não faz mais delay de 2.5s — redireciona imediatamente com flag `kar_verify_sent` no sessionStorage.
- Banner de "Verifique seu email" aparece na Home com botão "Reenviar email".
- Endpoint futuro `/me/warnings` pré-preparado no home-alerts.js para os pop-ups da Fase 5 (3-strikes).

**Danger Zone (Configurações) — estilo GitHub:**
- Nova seção `[data-testid=settings-danger-zone]` no fim das settings. Header vermelho.
- **Desativar temporariamente**: `POST /me/deactivate` → conta invisível; próximo login reativa.
- **Deletar conta** (fluxo 3-step):
  1. Modal 1: "Antes de deletar…" oferece Desativar em vez.
  2. Modal 2 `[data-testid=delete-account-modal]`: exige typing exato "DELETAR MINHA CONTA" (botão disabled até bater).
  3. Confirma → `POST /me/delete` seta `pending_deletion_at`+`restore_token`, retorna `restore_url`. Usuário é deslogado.
  4. Após 7 dias, `hard_delete_expired_accounts()` limpa (nome → "[CONTA DELETADA]", username liberado).
- Página `/pages/restore.html?t=<token>` para reversão via link. `POST /api/account/restore/:token` faz o rollback.
- **⚠ Email NÃO wired ainda** — restore_url é retornado no body da response e copiado ao clipboard via modal. Precisa RESEND_API_KEY do user.

**Página de Transparência pública:**
- `/pages/transparency.html` + endpoint `GET /transparency/monthly?months=12` agrega da coleção `mod_actions`.
- 4 summary cards + tabela mensal com posts_removed/comments_removed/bans_temporary/bans_permanent/reports_resolved/warnings_issued/avg_report_resolution_hours.
- Link no footer de `index.html`. Requer coleção `mod_actions` popular quando Fase 5 rodar.

**Outros ajustes:**
- Estante do profile paginada em **8 itens/página** com pager `[data-testid=shelf-prev|next|info-<key>]`.
- Página Sobre — quando logado, título vira "Você faz parte disso", remove botão "Criar conta", mensagem de agradecimento personalizada.
- Push notifications no settings — toggle NUNCA disabled por permission denied. Clique em estado denied mostra alertDialog com instruções por navegador (Chrome/Firefox/Safari).
- Post viewer: parágrafos e ícone share fixados via SVG.

**Backend/Firestore:**
- Novo `account_lifecycle.py` (5 endpoints).
- Novo `transparency.py` (1 endpoint).
- `blocks.py`: adiciona `list_blocking_me_uids`, `either_direction_blocked`.
- `auth_firebase.py`: `get_user_profile` e `search_users` agora usam `Request` para inspecionar viewer.
- `comments.py`: `list_comments` recebe `Request` e filtra bloqueados.

**Testes (iter23):**
- `/app/backend/tests/test_iter23_review.py` → 9/9 pytest passing.
- Frontend testing agent: 100% dos 17 itens validados via Playwright.

---

## 🟠 Ainda pendente (Fase 5 — Moderação)

- Modelo `reports` + endpoints (report profile/comment) e página admin com paginação.
- Sistema 3-strikes: `users.strikes`, warning banners no home (endpoint `/me/warnings` já placeholder), suspensão 90d/ban 120d.
- Restringir/banir usuários (temp + permanente).
- **Emojis de reação** (❤️ 👏 😮 🤔 🎯) — só em COMMENTS, deferred pelo user.
- **Curadores em destaque** redesign de cards — deferred pra próxima iteração de polish.

## 🔴 Integração pendente (bloqueando o fluxo de email)
- **Resend**: user precisa criar API key em https://resend.com/api-keys.
   1. Login → API Keys → Create → "Sending access" → nome (ex: "Karaboudjan Prod").
   2. Copiar key (começa com `re_`).
   3. Verificar domínio em https://resend.com/domains (ou usar `onboarding@resend.dev` p/ testes).
   4. Passar API key + "from" email pro agent.


---

## Iteração 24 — Resend + LGPD Export + Bugfixes críticos (07 Jul 2026)

**🔴 Bugs críticos corrigidos:**
- **Vazamento de bloqueio**: `profile.js` usava `fetch` sem token → backend não sabia quem era o viewer → não aplicava 404 para bloqueados. Trocado para `apiFetch` que envia Bearer. Agora bloqueado vê `#notfound` no perfil de quem o bloqueou.
- **Counter drift de seguidores/seguindo**: `get_user_profile` agora recompõe `follower_count`/`following_count` on-the-fly a partir da coleção `follows`. Salva de volta se houver drift. Cache TTL 60s por-processo pra evitar recontagem em hot profiles.

**🎨 UI fixes:**
- Botão "Criar coleção" na Estante — troquei do trophy gradient laranja gigante para um pill preto discreto (`.library-create-btn`), fica no `.library-hero__actions` sem invadir o layout.
- Página `/pages/transparency.html` — header padrão restaurado (`img.logo`, `ul.nav__links`, `.search-container`) — antes usava tags antigas sem CSS aplicado.
- Painel Admin `.admin-user-list` — agora `display:grid` 2 colunas em desktop (>900px), 1 coluna em mobile.

**📧 Resend (email transacional) — WIRED:**
- API key configurada em `/app/backend/.env` (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `FRONTEND_URL`).
- Novo módulo `/app/backend/mailer.py` — wrapper async + templates HTML inline.
- `POST /api/me/delete` agora envia email real "Sua conta foi deletada" com link de restore. Retorna `email_sent:true`.
- Template também usado para `data_export_ready_template`.

**💾 LGPD Data Export (enhancement implementada):**
- `/app/backend/data_export.py` (NEW) — endpoints:
   - `POST /me/export` → dispara job background, retorna `{job_id, status:'processing'}`. 409 se já houver job (retorna `job_id` existente).
   - `GET /me/export/{job_id}` → status/download_url quando `done`.
   - `GET /exports/{token}.zip` → download token-based sem auth (48h TTL).
- Empacota: `profile.json`, `posts.json`, `comments.json`, `favorites.json`, `collections.json`, `follows.json`, `README.txt`, e `covers/<uid>-*.jpg`.
- Envia email `data_export_ready_template` com link ao concluir.
- Frontend: `/pages/settings-export.html` + `settings-export.js` — polling a cada 3s, mostra tamanho do arquivo, link direto pra baixar.
- Link em Settings: `[data-testid=settings-export-link]`.

**Testes iter24:**
- `/app/backend/tests/test_iter24_review.py` → 4/4 pytest passing.
- Testing agent v3: 100% em 10 flows (backend + frontend).

---

## 🟠 Backlog Fase 5 (Moderação) — próxima iteração
- Modelo `reports` (report profile/comment), página admin com paginação 10.
- Sistema 3-strikes: `users.strikes`, warning banners no home (`/me/warnings` já placeholder), suspensão 90d/ban 120d.
- Restringir/banir usuários (temp + perma).

## 🎨 Backlog cosmético
- Redesign dos cards em `/pages/curators.html` (mais artístico, profissional).
- Emoji reactions (❤️ 👏 😮 🤔 🎯) apenas em comentários.

## 🔧 Débitos técnicos (do code review)
- Wire cron (startup task) para `cleanup_expired_exports()` e `hard_delete_expired_accounts()`.
- Consider stream-based ZIP se houver usuários com milhares de capas.


---

## Iteração 25 — Voting + Block semântica correta + Footer global + LGPD refactor (07 Jul 2026)

**🔴 Correções críticas:**
- **Semântica de bloqueio corrigida**: Nova função `has_blocked(blocker, blocked)` DIRECIONAL em blocks.py. `is_blocked()` continua sendo either-way (para search/comments). Profile guard agora usa `has_blocked(target, viewer)` — quem bloqueia AINDA vê o perfil-shell do bloqueado (com is_blocked_by_me:true), quem foi bloqueado recebe 404.
- Fix da coleção `POSTS_COL` em votes.py + data_export.py de "posts" → "curator_posts" (que é o nome real).

**🗳 Voting System (novo):**
- Endpoints `POST /api/posts/{id}/vote {value: -1|0|1}` e `GET /api/posts/{id}/vote`.
- Denormaliza `vote_up_count`, `vote_down_count`, `vote_score` no post doc + `author_vote_score` no user doc (para ranking futuro de curadores).
- 1 voto por usuário, 400 `cannot_vote_own_post` para o autor.
- Trending engagement passa a incluir `vote_score * 3` (peso alto).
- Widget UI no post detail: setas up/down + score no meio. Verde quando upvoted, vermelho quando downvoted.

**📅 Timestamp com hora:**
- `fmtDateTime()` em post.js formata edited_at como "7 de julho de 2026, 15:42".

**💾 LGPD refactor:**
- Export **removido** do delete flow automático. Agora só via link do email.
- Nova página `/pages/export-during-deletion.html?t=<token>` — anônima, gated por restore_token. Explica LGPD, exige "Sim, gerar meu backup".
- Endpoint `POST /account/export-during-deletion/{token}` — checa `pending_deletion_at` + `deletion_grace_expires_at` (410 se expirado). TTL do arquivo: **24h** (não 48h).
- Email de deleção agora inclui **2 botões**: "Não fui eu — recuperar" (vermelho) + "Solicitar meus dados (LGPD)" (azul).

**🎨 Footer redesign global (`footer.js`):**
- Componente único auto-injetado em `#app-footer` OU replaceando `<body > footer>`.
- 3 colunas: **Descobrir** / **Comunidade** / **Sua conta**.
- Link "Relatório de Transparência" em TODAS as páginas (via `[data-testid=footer-transparency-link]`).
- Responsive: 3-col → 2-col ≤780px → 1-col ≤480px. Base line separada com email `contato@karaboudjan.art`.

**🎨 UI polish:**
- Card `.auth-card` — remove `justify-self: end` global, aplica só quando dentro de `.auth-layout`. Padding responsivo.
- Curator cards clicáveis inteiros (`.curator-card--clickable`), navegam para o perfil.
- Página `settings-export.html` — texto invisível fixado (`li` color forçado #24252A), header agora tem `<a class="logo-link">` funcional.
- Página `transparency.html` — importa `cover-fallback.css` (widget bw-badge estilizado corretamente), logo link home funcional.
- Placeholder "Uma frase que traduza a curadoria" → "Uma frase que traduza essa coleção".

**Testes iter25:**
- 4/4 pytest novos + 4/4 iter24 regression + 16/16 iter19+21 (todos passam).
- Testing agent v3: 100% em 12 flows (backend + frontend).

---

## 🟠 Próxima iteração (Fase 5 — Moderação)
- Modelo `reports` (report profile/comment) + página admin com paginação 10.
- Sistema 3-strikes (banner na home via /me/warnings placeholder) + suspensão 90d/ban 120d.

## 🎨 Backlog cosmético
- Redesign completo dos cards em `/pages/curators.html` (mais artístico/editorial).
- Emoji reactions em comentários (❤️ 👏 😮 🤔 🎯) — deferred pelo user.

## 🔧 Débitos técnicos (do code review iter25)
- votes.py: usar Firestore transaction para vote toggle (race window pequena mas real).
- votes.py: mover `author_vote_score` increment pra background task.
- footer.js: adicionar `<noscript>` baseline para acessibilidade sem JS.
- blocks.has_blocked/is_blocked: cache TTL nas negativas pra economizar Firestore reads em profile GETs frequentes.
- Cron para `cleanup_expired_exports()` e `hard_delete_expired_accounts()`.


---

## Iteração 26+27 — Bug fixes + Anonymous voting + Trending page (07 Jul 2026)

**Bugs corrigidos:**
- 🔴 **Email change usava `prompt()` nativo** → novo `promptDialog()` bonito em ui-modal.js com validação inline, input estilizado, error label.
- 🔴 **Search leak (blocked users apareciam na busca)**: search-lib.js usava `fetch` sem token → trocado para `apiFetch`. Backend já filtrava se detectasse viewer.
- 🔴 **Cards apertados/clipados** em `/pages/register.html` e `/pages/collection-new.html`: `.auth-shell` mudou de `align-items: center` para `align-items: flex-start`, com centering apenas em `@media (min-height: 760px)`. Título nunca mais clipa.
- 🎨 **Vote widget label** "¡Vótame!" → "Vote em mim!"
- 🎨 **Banner "perfil bloqueado"** melhorado com ícone 🚫 grande, texto centralizado e claro.
- 🐛 (iter27) profile.js `getElementById('profile-lists-content')` → corrigido para `'lists-content'` (match com HTML).
- 🐛 (iter27) trending.html span sem `id='trending-info'` → adicionado.

**🗳 Voting anônimo (IP+UA fingerprint):**
- `votes.py` refatorado: não mais `Depends(require_firebase_user)`. `_voter_key(request)` retorna `(uid, "user")` OU `(hash(IP+UA), "anon")`.
- Anonymous votes contam pro post (`vote_score`) mas NÃO pro autor (`author_vote_score` só cresce com votos autenticados). Reduz superfície de manipulação.
- Frontend `mountVoteWidget` — widget aparece pra todos exceto o próprio autor.

**🔥 Trending page dedicada:**
- Nova `/pages/trending.html` — top 50 posts, 3 em podium destacado + 9 por página em galeria.
- Backend `list_trending_posts` limit ampliado 10→50.
- Botão `[data-testid=trending-see-all]` na home linkando pra página.

**Testes iter26+27:**
- 6/6 pytest novos + 32/32 regression (iter20-25) + 7/9 frontend inicial + 2/2 retest = **100% após retest**.

---

## 🟠 Backlog priorizado (para próximas iterações)
1. Redesign completo dos cards em `/pages/curators.html` (mais editorial/artístico)
2. Emoji reactions (❤️ 👏 😮 🤔 🎯) nos comentários
3. Débitos técnicos: Firestore transaction em votes.py, cache TTL em blocks.has_blocked, cron pra cleanup_expired_exports + hard_delete_expired_accounts
4. Rate-limit no anonymous vote (evitar spam via IP spoofing)
5. **Fase 5 (Moderação)**: reports + página admin + sistema 3-strikes + ban temp/perma



---

## Iteração 28 — UI polish P0 + Redesign Curators + Top Voted Post badge (2026-02-07)

**🔴 Bugs P0 corrigidos:**
- **Trending top-3 cards redesenhados** (`trending.js` + `style.css`): cards do pódio agora usam a `cover_image` do post como background com overlay de gradiente 55% em cor de rank (Ouro #FCD34D→#78500A para #1, Prata #A0A8B4→#3C4048 para #2, Bronze #C87832→#5A2D0A para #3). Fallback para gradiente determinístico via `cover_seed` quando não há imagem. Cards ganharam: emoji medal (🥇🥈🥉), pill de rank ("#1 1º lugar"), pill de área, stats com ▲/❤/💬. Aspect-ratio 4/5, borda colorida por rank.
- **Texto "Os próximos em alta" → "O que mais está em alta"** em `trending.html`.
- **CSS collision fix**: `.trending-card` era usado tanto em trending.js (página trending) quanto em trending-hero.js (Home/Gallery). O `.trending-card::after` overlay escuro estava vazando para os cards da página trending. Renomeadas as classes da PÁGINA trending para `.trending-item` / `.trending-item__title` / `.trending-item__preview` / `.trending-item__meta` / `.trending-item__stats` / `.trending-item__rank` — CSS light-theme (fundo branco, texto #24252A) restaurado.
- **Barra branca acima do footer** (`style.css`): removido `margin-top: 20px/40px` de `body > footer` e `body > footer.app-footer` — o main preto/gradient agora encosta direto no footer preto. Fix global (afeta TODAS as páginas).
- **Auth-shell padding-bottom** aumentado de 60px → 96px (72px em mobile) para garantir espaçamento entre `.auth-card` e o footer em qualquer viewport. Afeta login, register, forgot, verify, settings, collection-new.

**🟠 Enhancement — Curators redesign + Top Voted Post badge (P1):**
- **Backend** (`curators.py`): `_build_featured` agora computa e retorna `top_voted_post` — o post do curador com maior `vote_score` publicado nos últimos 7 dias (deve ter ≥1 upvote e não estar arquivado). Retorna `null` quando não há candidato. Serializa via `_serialize_post` para consistency com outros endpoints. Curators sem sinal nenhum (nem score, nem coleção, nem top-voted) continuam filtrados.
- **Frontend** (`curators.js`): cada card renderiza um novo bloco `curator-card__tvp` (Post Mais Votado) — pill com ícone ▲ e label "Post mais votado · 7 dias", título do post (truncado 2 linhas), stats de votos/fav/comments. Link para `post.html?id=<pid>`. `data-testid="curator-tvp-<username>"`.
- **CSS** (`style.css`): cards com `border-radius: 18px`, ribbon editorial no topo (`::before` linear-gradient azul→escuro→laranja), avatar 56×56 com borda branca+shadow, header/identity mais respiráveis, bloco `curator-card__tvp` com gradiente sutil azul/laranja + hover state. Grid: `repeat(auto-fill, minmax(310px, 1fr))` para acomodar 3 colunas a 1180px shell. `.curators-shell` recebeu `width: 100%; box-sizing: border-box` — antes o main estava em 688px (era só o content-width, não o max-width).

**Testes iter28:**
- Backend: 3/3 pytest (`test_iter28_top_voted_post.py`) — validam presença do campo, tipo dict/None correto, e valores esperados para `bubbles`.
- Regressão em `test_iter12_curators.py` estendida para validar shape do `top_voted_post`.
- Frontend: 8/8 review items validados pelo testing agent (podium cores, medals, área pill, título/autor/stats; trending-item white bg; curators grid multi-col; tvp badge; footer flush).

**🟠 Próximas iterações (Backlog priorizado)**:
1. Emoji reactions (❤️ 👏 😮 🤔 🎯) em comentários
2. Débitos técnicos: Firestore transaction em votes.py, cache TTL em blocks.has_blocked, cron pra cleanup_expired_exports + hard_delete_expired_accounts, rate-limit anon vote
3. **Fase 5 (Moderação)**: reports (perfis + comentários) + página admin + sistema 3-strikes + ban temp/perma + fluxo "[CONTA BANIDA]"
4. Weekly digest via email para coleções/curadores seguidos (P2)
5. Distributed rate-limiting (Redis) quando escalar > 1 worker



---

## Iteração 29 — Vote-icon inversion + Trending podium polish + Curator vote_total + Home feed pager + Pin featured collection (2026-02-07)

**🔴 UI polish P0:**
- **Vote icon inversion**: novo helper compartilhado `/app/frontend/assets/js/vote-icon.js` (funções `voteIcon(score)` e `voteInline(score, opts)`). Retorna `▲` (verde) quando score ≥ 0, `▼` (vermelho) quando score < 0. Aplicado em: trending podium, trending item cards, curator card stats, curator TVP badge. CSS classes `.vote-icon--pos` (#10b981), `.vote-icon--neg` (#ef4444). Em contexto dark (podium) usa tons mais claros (#6ee7b7 / #fca5a5).
- **Trending podium**: (a) Removido `#N` prefix — só `Nº lugar` fica. (b) Overlay reduzido (55%→42%) para deixar a `cover_image` visível (fallback: `book_cover` → `author_image` → seed gradient). (c) SEM pen emoji no top-3 (removido a pedido do usuário).
- **Trending items (rank 4+)**: **COM** pen emoji (✒) ao lado do nome do autor num pill discreto (`.trending-item__author-icon`), para indicar autoria. Vote score também usa triangle inversion.
- **Curator cards**: substituído contador de `favs` por `vote_score_total` (soma de `vote_score` em todos os posts não-arquivados do curador, pode ser negativo). Formato: `▲/▼ N votos`. Novo campo backend em `_build_featured` (calculado no mesmo scan de posts, custo O(1) extra).
- **Auth-shell layout definitivo**: removido `min-height: calc(100vh - 200px)` e `align-items: center` (causava overflow do card sobre o footer em telas curtas). Agora sempre `align-items: flex-start` + `padding: 60px 20px 96px` (72px bottom em mobile). Corrige: Criar coleção, Criar conta, Entrar, Verify.

**🟠 Home network-feed refactor (P1 solicitado):**
- **Sem botão Seguir/Seguindo** nos cards de `.network-post` (apenas Favoritar + Compartilhar).
- **6 cards por página** com pager de setas (`.network-feed__pager` + `.network-feed__pager-btn`) — ← anterior, "Página X de Y", → próxima.
- Backend `/api/feed` limit teto raised: 50 → 120.
- Módulo `/app/frontend/assets/js/network-feed.js` reescrito com paginação client-side.

**🟢 Enhancement — Pin featured collection (P1 sugerido pelo agente, aprovado pelo usuário):**
- Backend `favorite_collections.py`: novo campo `pinned_as_featured` (bool) no doc da coleção. Endpoints:
  - `POST /api/collections/{col_id}/pin` — owner-only. Sets `pinned=true` E desativa pin de qualquer outra coleção do mesmo owner (single-pin invariant).
  - `DELETE /api/collections/{col_id}/pin` — owner-only. Sets `pinned=false`.
  - Ambos invalidam `system/curators_cache` automaticamente.
- Backend `curators.py`: `_build_featured` agora prefere qualquer coleção com `pinned_as_featured=true` como `top_collection` do curador. Fallback para maior `favorite_score` quando nenhuma pinada.
- Frontend `collection.html` + `collection.js`: novo botão `#col-pin-btn` (data-testid=collection-pin-btn) só visível ao owner. Estados: "📌 Fixar como destaque" (default) → "📌 Fixada como destaque" (gradiente dourado, `is-pinned`). Aria-pressed sincronizado.
- CSS `.col-pin-btn` + `.col-pin-btn.is-pinned` com hover states diferenciados.

**Testes iter29:**
- Backend: `test_iter29_pin_featured.py` — 4 novos testes (pin/unpin roundtrip, owner-only 403, auth required, 404 for unknown, curator uses pinned as top).
- Regressão `test_iter12_curators.py` estendida para validar `vote_score_total: int` no shape.
- Frontend: 8/8 review items validados pelo testing agent (vote inversion em 4 lugares, podium sem #N, pen só em items, curator vote_total, home feed 6+pager+no follow, auth-shell no clip, pin toggle).

## 🟠 Próximas iterações
1. **Emoji reactions em comentários** (P1 solicitado) — ❤️ 👏 😮 🤔 🎯 nos threads de comentários (backend: coleção `comment_reactions`, endpoints add/remove/list).
2. **Débitos técnicos** (P1): Firestore transactions em votes.py, cache TTL em blocks.has_blocked, cron jobs (cleanup_expired_exports + hard_delete_expired_accounts), rate-limit anti-spam anon vote.
3. **Fase 5 (Moderação — P2)**: sistema de reports (perfis/comentários) + painel admin + 3-strike penalty (aviso → suspensão 90d → ban 120d) + fluxo "[CONTA BANIDA]".

## Backlog / Future
- Weekly digest via email para coleções/curadores seguidos
- Distributed rate-limiting (Redis) quando escalar > 1 worker
- Refactor: quebrar `server.py`, extrair `stripHtml()` util compartilhado




---

## Iteração 29.1 — Hotfixes (2026-02-07 tarde)

**🔴 Bug reports do usuário:**

1. **"Minhas coleções" não estava acessível** — não havia link no menu do usuário para `/pages/favorites.html`. Fix: `auth-lib.js` `mountAuthNav()` agora inclui `<a href="/pages/favorites.html">Minhas coleções</a>` (`data-testid=nav-my-collections`) entre "Meu perfil" e os links condicionais de curador/admin.

2. **Julian (admin) não conseguia ver ações admin em posts** — race condition em `post.js` `renderOwnerActions()`. Verificava `auth.currentUser` sem esperar o `onAuthStateChanged` resolver. Fix: `await new Promise((r) => auth.onAuthStateChanged((u) => { un(); r(u); }))` no início da função. Backend estava correto (Julian tem `admin: True` bool + `_is_verified` aceita bool/string).

3. **"📌 Fixar como destaque" não visível** — feature está em `/pages/collection.html?id=<colId>` (página da COLEÇÃO), não na página do POST. Owner check funcional (validado com curl+screenshot). Usuário provavelmente confundiu com a página do post.

**Files changed:**
- `/app/frontend/assets/js/auth-lib.js` — novo item de menu "Minhas coleções".
- `/app/frontend/assets/js/post.js` — await auth-ready em `renderOwnerActions`.


---

## Iteração 30 — Rename modal + Coleção com "Todo o Karaboudjan" + Chips no feed (2026-02-07 tarde)

**🔴 Hotfixes solicitados:**

1. **Prompt feio ao renomear coleção → promptDialog Karaboudjan-style** (`favorites.js`). Importado `promptDialog` do `ui-modal.js` (que já existia). Modal com title "Renomear coleção", input pré-preenchido, botões "Renomear"/"Cancelar", validação inline (min 2 chars, max 80). data-testid=ui-prompt-modal.

2. **Adicionar publicações a coleções agora funciona 100%** — o adder antes só listava favoritos do próprio usuário (frustrante para curadores começando do zero). Agora tem **toggle de modo** em pill (`.col-item-adder__mode`):
   - **"Meus favoritos"** (padrão) — comportamento original, filtra `allFavorites`
   - **"Todo o Karaboudjan · <Área>"** — busca em `/api/posts?area=<dominant_area>&limit=100`, exclui archived e itens já na coleção. Cache local do fetch (uma única chamada por sessão da coleção). Loading state enquanto carrega.
   - Search input filtra ambos os modos por título/autor/username. Data-testids: col-adder-mode-fav-{cid}, col-adder-mode-all-{cid}.

**🟢 Enhancement — Chips de área no feed "Da sua rede":**
- `network-feed.js`: adicionado `currentArea` state (`all`|`books`|`films`|`series`) + `filteredPosts` derivado + criação lazy do `.network-feed__chips` (Todas/Livros/Filmes/Séries) inserido após o header. `applyAreaFilter()` chamado na troca de chip. Paginação recalculada. Data-testid=network-feed-chip-{key}.
- Empty state elegante (`.network-feed__empty`) quando um filtro não encontra publicações.
- Chip ativo em preto `#24252A` com box-shadow, inativos em pill branco com hover state.

**Files changed:**
- `/app/frontend/assets/js/favorites.js` (rename modal + mode toggle)
- `/app/frontend/assets/js/network-feed.js` (chips + filtered pagination)
- `/app/frontend/assets/css/auth.css` (mode-btn styles)
- `/app/frontend/assets/css/style.css` (network-feed__chips + empty)

**Testes iter30:** 100% frontend (all reviewed items pass) + 100% backend sequential (11/11 curators + pin) via testing_agent_v3_fork. Sem regressões.

## Ainda pendente (P1) — próxima iteração
1. **Emoji reactions em comentários** (❤️ 👏 😮 🤔 🎯) — coleção `comment_reactions`, endpoints add/remove/list
2. **Débitos técnicos**: Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron jobs para `cleanup_expired_exports` + `hard_delete_expired_accounts`, rate-limit anti-spam para votos anônimos
3. **Fase 5 (Moderação — P2)**: reports (perfis/comentários) + painel admin + 3-strikes + ban temp/perma



---

## Iteração 31 — Private Collections + Emoji Reactions em Comentários (2026-02-07 noite)

**🟢 Enhancement 1 — Coleções privadas:**
- Backend `favorite_collections.py`:
  - Novo campo `is_private: bool` em CollectionIn, CollectionPatch, `_serialize` retorna.
  - POST /collections aceita `is_private` no body.
  - PATCH /collections/{id} aceita toggle (auto-unpina se `is_private=true`).
  - GET /collections/{id}: quando `is_private=true`, valida Bearer token do caller; se não for owner → 404 (mesma UX do bloqueio, URL não-verificável de fora).
  - `_build_popular_results` + `recent_collections` filtram private.
  - `curators.py._build_featured` também pula private (top_collection).
- Frontend:
  - `collection-new.html`: novo checkbox "Coleção privada" com explicação.
  - `collection.html` + `collection.js`: novo `#col-private-btn` (data-testid=collection-private-btn), owner-only, toggle 🔒 estado. Badge "🔒 Privada" ao lado do título quando ativa.
  - CSS `.col-private-btn` + `.col-private-badge` + `.auth-field label.checkbox-field` (fix uppercase inheritance).

**🟢 Enhancement 2 — Emoji Reactions em Comentários (P1):**
- Backend `comments.py`:
  - `ALLOWED_REACTIONS = ["❤️", "👏", "😮", "🤔", "🎯"]` (allowlist).
  - Nova coleção Firestore `comment_reactions/{comment_id}_{emoji_hex}_{uid}` + summary materializado em `post_comments/{cid}.reactions = {emoji: count}`.
  - `POST /api/comments/{id}/reactions` body `{emoji}` — toggle-add idempotente.
  - `DELETE /api/comments/{id}/reactions?emoji=X` — remove.
  - `GET /api/posts/{pid}/comments/reactions/me` — batch (dict comment_id→emojis) para hidratar UI sem N chamadas.
  - Bônus: fix `is_admin` string check em `delete_comment` para usar `_is_verified` (aceita bool True, resolve bug do Julian).
- Frontend `post.js`:
  - Nova `renderReactionBar(cid, reactions, mine)` — 5 emojis pill, count exibido só se > 0, borda teal + fundo quando active.
  - `wireReactionActions()` — click toggle otimista + confirmação servidor + rollback em erro.
  - `loadComments()` faz batch `/reactions/me` no início pra hidratar todas as reactions dos usuário logado.
- CSS `.wall-item__reactions` + `.wall-item__reaction` com hover/active/count states.

**🔴 Hotfixes durante o test cycle iter31:**
1. `collection.js` usava `fetch()` sem Bearer token → owner tentando ver own private collection recebia 404. **Fix**: usar `apiFetch()` + await `onAuthReady` antes da chamada.
2. Quando `posts` estava vazio, `render()` fazia `return` ANTES de wirePinButton/wirePrivateButton, escondendo os controles do owner em coleções recém-criadas. **Fix**: mover `wireFollowButton/wirePinButton/wirePrivateButton/share` para ANTES do early return.

**Testes iter31:**
- Backend: `test_iter31_privacy_reactions.py` com 7 novos testes (private create + owner-only view + patch toggle + popular filtering + reaction roundtrip + invalid emoji + auth required). **100% pass sequencial**.
- Frontend (testing_agent_v3_fork iter32 hotfix retest): **100% pass** (private create → redirect → badge + toggle visible + working + emoji reactions live count OK).

## Próximas iterações (backlog)
1. **Débitos técnicos** (P1): Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron jobs (cleanup_expired_exports + hard_delete_expired_accounts), rate-limit anti-spam anon vote
2. **Fase 5 (Moderação — P2)**: reports (perfis/comentários) + painel admin + 3-strike penalty + ban temp/perma + fluxo "[CONTA BANIDA]"
3. Weekly digest via email (P2/future)



---

## Iteração 32 — Bugfixes + Nova área Pessoas + UX Coleções (2026-02-07 noite tarde)

**🔴 Bugfixes críticos:**
1. **Admin edit forbidden** — `posts.py` `edit_post` verificava `admin == "true"` (string). Julian tem `admin: True` (bool) → 403 forbidden. **Fix**: usar `_is_verified()` (aceita ambos). Também aplicado em `posts.py delete_post`, `wall.py`, `comments.py` (defesa em profundidade).
2. **HTML tags aparecendo em cards de coleção** — `collection.js` fazia `esc(p.blurb || p.body)` em body raw (HTML). **Fix**: importar `stripHtml` do `home-common.js` e aplicar antes do slice.
3. **Coleção privada leaking on Home** — `PATCH /collections/{id}` invalidava `curators_cache` mas NÃO `popular_cache`. Coleção continuava aparecendo em "Explorar coleções". **Fix**: adicionar `fs.collection("system").document("popular_cache").set({"invalidated_at": _now()}, merge=True)` no toggle.
4. **Owner 404 na própria coleção privada** — já resolvido em iter31 hotfix (apiFetch + await onAuthReady). Confirmado em teste manual.

**🟢 Nova categoria "Pessoas" (biografias):**
- Backend: `posts.py` ALLOWED_AREAS + `PublicationIn.area` + `RecommendationIn.area` + `ListQuery.area` incluem "people". `favorite_collections.py` CollectionIn/Patch/popular query patterns aceitam "people". `curators.py` featured query aceita. `auth_firebase.py` allowed_areas.
- Frontend: AREA_LABEL global includes `people: "Pessoas"` em 8 módulos JS. `curators.html`, `library.html`, `collection-new.html`, `network-feed.js` chips incluem 5ª opção. CSS `.curator-card__area--people` em laranja (#B45309).

**🟢 UX Coleções melhorada:**
- **Nova coleção**: botão em favorites.html agora `<a href="collection-new.html">` — leva ao form completo (nome + descrição + área + private toggle) em vez do form inline reduzido.
- **Ver coleção →**: pill button azul no card de Minhas Coleções (substituiu ícone "↗" que abria em nova aba) — mesma-aba, mais visível.
- **Badge 🔒**: coleção privada mostra ícone next to name na listagem.
- **Toast + preserve state**: ao adicionar item à coleção, aparece toast "Item adicionado a '<nome>' ✓" no canto inferior direito. Search input + mode (fav/all) são preservados após re-render.

**Testes iter32:** 100% (7/7 iter32 backend + 17/17 regression + frontend visual review). Sem retests.

## 🟠 Próximas iterações (backlog)
1. **Upload de capa personalizada em coleção** (opcional) + mosaico automático das 4 primeiras capas quando não houver upload. (Solicitado)
2. **Editor inline de coleção com alerta de mudança de categoria** (na página da coleção, dono pode editar nome/desc/área — se mudar área, popup avisando perda de itens). (Solicitado)
3. **Área "Minhas coleções" no perfil público**: profile.html mostra coleções PÚBLICAS do dono. (Solicitado)
4. **Débitos técnicos**: Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron jobs, rate-limit anti-spam anon vote.
5. **Fase 5 (Moderação P2)**: reports + admin panel + 3-strikes.



---

## Iteração 33 — Fiscalização Admin + Soft-delete (lixeira 7d) + Editor completo (2026-02-08)

**🔴 UI hotfix:**
- Username `@moderador` estava em fonte maior que o texto — CSS `.post-view__edited-mod a` agora força `font-size: inherit` e `font: inherit`. Agora fica exatamente no mesmo tamanho do resto da linha.

**🟢 Fiscalização (admin-only) em My Office:**
- Nova aba "🛡 Fiscalização" em `/pages/office.html`, visível somente para admins (`office-tab--admin` hidden por default, unhide em `office.js` se `me.is_admin`).
- Chips de filtro: **Todas / Publicadas / Arquivadas / 🗑 Lixeira**.
- Lista todos os posts dos curadores oficiais com badges de status:
  - `✅ Publicado` (verde)
  - `📦 Arquivado` (cinza)
  - `🗑 Deleta-se em Xd Yh Zmin` (vermelho, com **countdown ao vivo** atualizado a cada segundo). Cor vira urgente quando <2h e "Expirado" quando 0.
- Botões: `Abrir`, `↺ Restaurar` (para lixeira), `⚡ Purgar agora` (com confirm).

**🟢 Soft-delete de posts de curadores (lixeira 7 dias):**
- Backend `posts.py` `delete_post` reescrito:
  - Se autor é **curator verificado** → soft delete (grava `pending_delete_at` + `archived: true`), retorna `{ok, soft_deleted: true, grace_days: 7}`.
  - Se autor não-curator → hard delete imediato (backward compat).
- `_serialize_post` inclui `pending_delete_at`, `pending_delete_by`.
- `list_public_posts` NUNCA retorna posts com `pending_delete_at` (não vazam para feed público).
- Novos endpoints admin-only:
  - `GET /admin/posts/all?state={published|archived|pending_delete}&limit=N`
  - `POST /admin/posts/{id}/restore` — un-delete (limpa pending fields + un-archive)
  - `POST /admin/posts/{id}/purge` — hard delete imediato
  - `POST /admin/posts/purge_expired` — cron-safe: apaga posts com `pending_delete_at` >7 dias

**🟢 Editor de publicação completo (edit modal):**
- Adicionado campo **Área** (radio de 4 opções: Livros/Filmes/Séries/Pessoas) — se mudar, confirm dialog "Trocar de X para Y?".
- Adicionado **upload de nova capa** com preview + botão "Remover capa". Usa `/posts/covers/upload` (endpoint existente do fluxo de criação). Hidden `<input id="edit-cover">` sincroniza URL após upload.
- Backend `PublicationEditIn` aceita `area: Optional[Literal[...]]`.

**Testes iter33:**
- Backend: `test_iter33_admin_fisc.py` — 6 novos (list all, non-admin 403, state filter, soft-delete roundtrip, patch area, patch area invalid).
- Suite total: **23/24 passed sequential** (1 skip conhecido).

## 🟠 Backlog remanescente (para próximas iterações)
1. ~~**Upload de capa personalizada em coleção** + mosaico automático 4-capas quando sem upload~~ ✅ **DONE (iter34)**
2. ~~**Editor inline de coleção** na página da própria coleção (dono edita nome/desc/área com alerta ao mudar categoria)~~ ✅ **DONE (iter34)**
3. ~~**Área "Minhas coleções" no perfil público** (só coleções públicas)~~ ✅ **DONE (iter34)**
4. **Débitos técnicos** (P1): Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron scheduled `admin/posts/purge_expired`, rate-limit anti-spam anon vote
5. **Fase 5 Moderação** (P2): reports (perfis/comentários) + painel admin + 3-strikes + ban temp/perma

## Iter42 (2026-02-08) — E2E completo + pluralização + tags Trending
### Reformulação visual do Trending esta semana
- **Tags "Séries/Filmes/Livros" + "🔥 Em alta" movidas** do topo para depois do autor (nova `.trending-card__tags`) — cover art fica desobstruída acima.

### Bug fix minor (pluralização)
- `office.js` bulk-delete confirmDialog: `${n} publicação${n>1?"ões":""}` → `${n} publicaç${n===1?"ão":"ões"}` (corrigido "publicaçãoões" reportado pelo E2E).

### E2E completo (testing_agent_v3_fork iter36)
- **Backend**: 12/12 ✅ (PATCH publication title/area/body/cover_image; add/remove item de coleção; non-owner 403; add-item modal fluxo; admin listing; admin abre archived post de curador; anon 404; popular collections não vaza author_image).
- **Frontend**: 4/4 fluxos + 2 regressões ✅:
  - FLUXO 1 — Editor post com cropper 16:9 + upload deferred.
  - FLUXO 2 — Coleção com dono adicionando de posts públicos globais + toggle Todos/Meus salvos.
  - FLUXO 3 — Minha Estante com popover + criar nova coleção.
  - FLUXO 4 — Fiscalização bulk-select + paginação + Karaboudjan confirmDialog.
  - REGRESSÃO — Trending tags após autor + triângulos ▲/▼ nos votos.
  - REGRESSÃO — Explorar coleções não vaza author_image.
- **Test file salvo**: `/app/backend/tests/test_iter42_e2e_flows.py` (12 pytest tests, auto-cleanup).

### Notes do E2E (documentados para next agent)
- Alice está com admin=True mas NÃO tem `curator` flag em algumas seeds — Bob é o autor para todos os fixtures de publication.
- Data-testid do tab: `office-tab-fiscalization` (não `-fisc`).
- Code review sugestões low-priority (não bloqueiam entrega): validar `cover_image` URL scheme com HttpUrl; hoist imports em `get_post` archived branch; check parity do fanout notification para add_item idempotente.

## Iter41 (2026-02-08) — Fixes visuais + padronização Karaboudjan
### Bug fixes
- **Cards da capa da coleção usam capa do ARTIGO, não do autor**: 4 arquivos corrigidos:
  - `/app/frontend/assets/js/collection.js::renderCover` (mosaico da página da coleção).
  - `/app/frontend/assets/js/explore-collections.js::tileFor` (cards "Explorar coleções" na home + "Novas essa semana").
  - `/app/frontend/assets/js/profile.js::tileForFollowed` (previews de coleções seguidas no perfil).
  - `/app/frontend/assets/js/index.js` (cards "Curadores em destaque" na home — fallback caiu de `cover_image → book_cover → author_image` para `cover_image → book_cover → gradiente colorido` apenas).
  - **Rationale**: capa de coleção é identidade visual do ITEM, não da pessoa que publicou. Antes, quando um curador (ex: Bubbles) postava múltiplos artigos sem capa, a mesma face aparecia em todos os tiles do mosaico.
- **Modal "Adicionar itens" — busca em posts públicos globais**: fonte trocada de `/favorites/me` (só salvos do dono) para `/posts` (feed público) com toggle segmentado **Todos / Meus salvos**. Cache por escopo, busca por título e username.
- **Padronização Karaboudjan em popups do My Office**: 4 usos de `confirm()` / `alert()` nativos substituídos por `confirmDialog` / `alertDialog` do módulo `ui-modal.js` (troca de área da publicação, purga de post, exclusão em lote na Fiscalização, aviso de falhas em ações em lote).
- **Segmented control "Todos / Meus salvos"** repaginado: fundo escuro sólido, sombra sutil, cor de texto contrastante, acessibilidade `focus-visible`, responsivo em mobile.
- **Botão "×" para remover item** da coleção (visível no hover do dono) — z-index acima do stretched-link.

## Iter40 (2026-02-08) — Adicionar posts públicos de qualquer usuário à coleção

**Feature única desta rodada** (bug crítico de UX resolvido):
- **Modal "Adicionar itens" agora aceita posts públicos de qualquer autor**:
  - Fonte padrão trocada de `/favorites/me` (só salvos do dono) → `/posts` (feed público global).
  - Adicionado **toggle "Todos / Meus salvos"** (segmented control) para o dono poder alternar entre buscar em toda a plataforma ou só nos que ele salvou.
  - Busca filtra por título E por username do autor.
  - Cache por escopo evita re-fetch ao alternar (dados carregam sob demanda).
  - Rotulação limpa e mensagens de vazio contextuais ("Nenhum post público encontrado" vs "Você ainda não salvou nenhum item").

**Motivação**: user pedia poder curar coleções incluindo o trabalho de outros curadores (ex: uma coleção "Melhores resenhas de Scorsese" que junta posts de vários autores) — o backend já suportava (`POST /collections/{id}/items` só valida que o post existe e é público), a limitação era só na UI do modal.

**Screenshot validado**: Alice agora vê 14 posts públicos no modal, com posts do @bubbles, @qa_bob etc. Todos com botão "+ Adicionar". Item já na coleção → badge "✓ Já na coleção".

## Iter39 (2026-02-08) — Gestão de itens em coleção pelo dono + Bulk Fiscalização + fixes
### Novas features
- **Gerenciamento de itens da coleção (dono)**:
  - Toolbar "Gerenciar itens" com botão "+ Adicionar item" no topo do grid da coleção.
  - Modal `openAddItemModal` lista os itens salvos do usuário (`/favorites/me`) com busca por título; badge "✓ Já na coleção" para os já presentes; ao adicionar mostra "✓ Adicionado" e flag `modal._changed=true` para recarregar a página no fechamento.
  - Botão × discreto no canto superior direito de cada card (visível no hover do dono) para remover item — usa `DELETE /collections/{id}/items/{post_id}`, com `confirmDialog` de segurança.
- **Modo Seleção em massa na Fiscalização** (Admin):
  - Toolbar `fisc-bulk-bar` com botão "Selecionar" que ativa o modo; ao ativar aparecem: contador, "Selecionar página", "Limpar", "Arquivar", "Desarquivar", "Excluir".
  - Grid da linha adiciona 4ª coluna (28px) para checkbox quando `.fisc-item--selectable` — layout responsivo colapsa para 2 colunas em <640px.
  - Ações em lote via `Promise.all` de PATCH/DELETE; recarrega apenas o listing (sem full page reload).
- **Paginação Fiscalização** — 20 posts por página; setas prev/next embaixo; apenas re-renderiza o listing (mantém abas/header intactos).
- **Editor de post — categoria/área editável**: adicionado `<select>` de área (books/films/series/people) no modal Editar publicação; backend já aceita `area` no PATCH `/posts/{id}` (P1).

### Bug fixes
- **Minha Estante** cards agora clicáveis inteiros (stretched-link CSS `::after` no `.shelf-card--clickable`); botões internos preservados via `z-index:2`.
- **Popover "Adicionar à coleção"** — clique em item já presente agora mostra toast "Já está em X" (antes o botão disabled bloqueava o clique sem feedback); toast também aparece em erro de API.
- **z-index do confirmDialog** (`.ui-modal`) subiu de 260 → **7000**, agora fica ACIMA do modal "Editar coleção" (z-index 5000) que estava cobrindo o popup de confirmação de troca de área.
- **Trending esta semana**: cards mostram triângulos de voto (▲ verde para score ≥ 0, ▼ vermelho para negativo) ao lado dos outros stats. Também removido `author_image` do fallback do background dos podium cards (evita o mesmo avatar borrado em todos os 3).
- **CSS Fiscalização — modo seleção**: grid `1fr auto auto` → `28px 1fr auto auto` quando selectable + responsive 2-col grid abaixo de 640px.

### Não implementado nesta sessão (aguardando priorização do usuário)
- **Rebrand Favoritos → Salvos** (escopo grande: ~30+ arquivos, tanto backend `FAV_COL`/`favorite_count` quanto frontend em toda UI).
- **Sistema de Badges/Conquistas** no perfil (nova collection Firestore, modelo, endpoints, UI de aba, seletor de badge exibido).
- **Reforma "Livros" na Estante como listas de leitura** (Já li / Lendo / Quero ler / Parei de ler) — precisa novo modelo `book_status` no backend + UI que não é apenas de favoritos por área.
- **Página Contato ativa** com feed moderado (filtros de palavrão / info sensível, opção anônimo/username).

## Iter38 (2026-02-07) — Minha Estante, Curador de Plantão, Cropper na edição
### Novas features
- **Minha Estante** (rebrand de Favoritos): página `/pages/favorites.html` reescrita como estante pessoal com 5 seções — Livros, Filmes, Séries, Pessoas, Minhas coleções. Cada seção é um **carrossel horizontal** com 4 cards por viewport e setas prev/next (scroll snap CSS). Cada card de favorito tem:
  - Cover mini com fallback colorido por área (gradient books/films/series/people)
  - Título + preview + autor
  - **Botão "+ Adicionar à coleção"** que abre popover inline com as coleções do usuário
  - Botão de coração para desfavoritar in-place
- **Popover "Adicionar à coleção"**: lista todas as coleções do usuário (marca com ✓ as que já contêm o item, desabilita re-adição), + botão "**+ Nova coleção**" que abre `promptDialog` para criar coleção e já adicionar o item nela em uma única ação.
- **Botão "📚 Minha Estante" na Library** (`library.html` hero actions) — atalho direto para a estante do usuário logado.
- **Modo Curador de Plantão**: quando um curador oficial arquiva 3+ posts em 24h (via `PATCH /posts/{id} {archived:true}` como owner), sistema notifica **todos os admins** via in-app notification (kind `curator_archive_watch`, cooldown de 1h por curador, sliding window em `moderation/archive_watch_{uid}`, deep-link para Fiscalização filtrada). Renderizado no dropdown de notifs com "🛡️ Plantão: X arquivou Y posts em 24h".
- **Cropper na edição de capa do artigo**: ao escolher imagem no modal Editar publicação, abre `openCropModal` (16:9, 1600×900 JPEG); recorte fica em memória (Blob + object URL para preview) e só faz **upload de fato ao clicar em Salvar alterações** — se o usuário cancelar o modal, nenhum arquivo órfão é enviado ao servidor. Extraído `openCropModal` para `/app/frontend/assets/js/crop-lib.js` (compartilhado entre `office.js` e `post.js`).

### Header dropdown atualizado
- Item "Minhas coleções" → "**Minha Estante**" (data-testid `nav-my-shelf`).

### Endpoints novos/afetados
- `POST /api/collections` + `POST /api/collections/{id}/items` — reusados via popover.
- Notif kind `curator_archive_watch` — payload: `curator_uid`, `curator_username`, `curator_name`, `archive_count_24h`, `url`, `actor_name="Karaboudjan · Plantão"`.

### Novos arquivos
- `/app/frontend/assets/js/crop-lib.js` — cropper wrapper compartilhado
- `/app/frontend/assets/css/minha-estante.css` — carrossel + cards + popover

### Testes
- Manual QA via curl: 3 arquivamentos consecutivos por qa_bob (curator) dispararam 1 notif para admin qa_alice com `archive_count_24h=3`, watch doc criado em `moderation/archive_watch_{bob_uid}`, cleanup automático testado.
- Screenshot final da Minha Estante + botão CTA na Library validados visualmente.

## Iter37 (2026-02-07) — Modal do editor da publicação com uploader de capa
- **Nova UI de capa** no `Editar publicação` (`post.js::openEditModal`):
  - Preview live 16:9 da capa atual (imagem full-cover).
  - Placeholder cinza com ícone quando não há capa (avisa que ficará com "placeholder colorido no card").
  - Botão principal: "Escolher capa" (empty) / "Trocar capa" (populated) — chama `POST /api/posts/covers/upload`.
  - Botão secundário "Remover capa" (aparece só quando populated) — limpa o hidden input; ao salvar, backend recebe `cover_image=""`.
- Substituiu o antigo campo URL de texto puro (pouco descoberto e sem preview).
- Upload usa endpoint existente `POST /api/posts/covers/upload`; hidden field carrega o valor que é enviado no PATCH `/posts/{id}`.
- CSS `.post-edit-cover*` em `post-editor.css` seguindo o mesmo padrão pill do sistema Karaboudjan Buttons.

## Iter36 (2026-02-07) — Admin visibility over archived curator posts + UI polish
- **Backend rule**: `GET /api/posts/{id}` para post arquivado agora retorna 200 também para **admins** quando o autor é **curador oficial** (`curator ∈ {True, "true"}`).
- **Race condition fix** em `post.js::render`: agora `await onAuthReady(...)` ANTES do primeiro `apiFetch`, garantindo que o Bearer do Firebase esteja anexado quando o admin abre um URL direto de post arquivado.
- **Fiscalização swap button**: pill "Arquivado" no admin agora é um `<button>` que muda para "↺ Desarquivar" no hover/focus; clique chama `PATCH /posts/{id} {archived:false}` (mesma rota do curador em My Office).
- **Header dropdown**: item "Minhas coleções" renomeado para "Minha Estante" (data-testid `nav-my-shelf`).
- **Trending podium**: card de top-3 agora usa a `cover_image` real do artigo como background (bug de aspas `"` dentro de `url("...")` fechava prematuramente o `style="..."` — trocado para aspas simples). Sem cover_image → gradiente de rank sem seed pattern.
- **Fix minor iter35**: `collection_og.collection_share_html(request: Request)` — annotation adicionada.
- **Testes**: `test_iter36_admin_archived_curator.py` — 3/3 ✅. Regressão iter35 12/12 ✅.

## Iter34 (2026-02-07) — Coleções avançadas + bug fixes de UX
### Novas features
- **Filtro de curador na Fiscalização** (`office.html` + `office.js`): `<select data-role="curator-filter">` ao lado dos chips de status. Popula dinamicamente com os autores presentes no payload atual; filtra client-side sem novo request. Preserva a seleção quando o status é trocado.
- **Capa customizada de coleção** (P1): upload de imagem 800×800 JPEG via `POST /api/collections/covers/upload`; salvo no PATCH `/collections/{id}` no campo `cover_image`. Fallback para o mosaico 2×2 existente quando `cover_image` é nulo. Controle "Remover capa" volta ao mosaico.
- **Editor inline de coleção** (P1): botão "Editar coleção" abre modal com nome/descrição/área. Trocar área dispara `confirmDialog` alertando que os itens atuais podem ficar off-topic.
- **Coleções públicas no perfil** (P1): novo endpoint `GET /api/users/{username}/collections` — anônimos veem só públicas; dono (Bearer) vê privadas com badge 🔒. Renderizadas em `profile.html` na seção `#profile-collections` com card de capa (single para custom, mosaic para fallback).

### Bug fixes
- **Post arquivado retornava 404 ao autor** (screenshot do usuário): `post.js` linha 46 usava `fetch()` puro sem Bearer; backend só serve arquivados ao autor. Trocado para `apiFetch()` que anexa o token do Firebase. Fluxo de arquivar também redireciona para My Office (ou referrer) em vez de recarregar em cima do próprio post.
- **Barras de busca não funcionavam em 3 páginas** (trending, transparency, settings-export): faltavam handlers inline `oninput="searchBooks(...)"`. Corrigido na raiz em `search-lib.js` que agora auto-conecta o input via `addEventListener` no DOMContentLoaded — qualquer página futura com `<input id="search-input">` funcionará sem depender de handlers inline.
- **Botões desalinhados na página de coleção** (screenshot): criado sistema **Karaboudjan Button** — regras `.collection-view__actions > button` forçam `height:38px`, `padding:0 16px`, `white-space:nowrap`, `font-size:0.84rem` para todos os botões filhos. `.col-cover-edit__btn` reduzido para 32px pill compacto. Container recebeu `flex-wrap: wrap` para responsividade.
- **Card do item da coleção clicável inteiro**: pattern "stretched link" via `::after` no `.network-post__title-link` cobrindo todo o `<article>` (`.network-post--clickable`). Links internos (autor, stats) mantêm `z-index:2` para permanecerem clicáveis.

### Endpoints novos
- `POST /api/collections/covers/upload` (auth) — upload de capa; retorna `{ok, cover_image: "/api/collections/covers/<file>.jpg"}`.
- `GET /api/collections/covers/{filename}` — servir capa.
- `GET /api/users/{username}/collections?limit=<n>` — coleções do usuário; anônimos veem só públicas.

### Modelos alterados
- `CollectionIn` e `CollectionPatch` agora aceitam `cover_image: Optional[str]`.
- `_serialize` inclui `cover_image` (pode ser `null`).

### Testes iter34
- Backend: `test_iter34_covers_public_collections.py` — 15/15 passed (upload valid/invalid, PATCH cover_image, cover file GET/404/traversal, public endpoint owner-vs-anon, invalid username 400).
- Frontend: 9/10 flows verificados via Playwright (limitação de tooling em file-input escondido; wiring auditado em code review).
- Total suite: **~38 testes passando**.



---

## Iteração 43 — Rebrand "Salvos" + Badges/Conquistas + Livros → Listas de Leitura (08 Feb 2026)

**Contexto**: batch P1 completo em ordem (a → b → c) conforme solicitado pelo usuário. Modais/popups mantiveram padrão Karaboudjan.

### (a) Rebrand "Favoritos" → "Salvos" (UI/UX only)
- Escopo: apenas texto visível ao usuário + ícones. Backend/DB (`post_favorites`, `favorite_collections`) intencionalmente não renomeados para evitar migração de risco.
- `auth-lib.js`: novos exports `BOOKMARK_SVG` e `BOOKMARK_SVG_FILLED`.
- Substituições globais: `Favoritar` → `Salvar`, `Favorito` → `Salvo`, `Favoritos` → `Salvos`, `favoritou` → `salvou`. Ícones ❤ → bookmark SVG em: `network-feed.js`, `trending.js`, `trending-hero.js`, `gallery-trending.js`, `curators.js`, `collection.js`, `post.html`, `favorites.js`, `curator-details.js`.
- Reactions bar (❤️ 👏 😮 🤔 🎯) NÃO alterada.

### (b) Sistema de Badges / Conquistas
- Backend novo: `backend/badges.py` (12 badges no catálogo):
  - Auto: `verified`, `curator`.
  - Thresholded: `first_post`/`creator_5`/`creator_25`, `saver_10`/`saver_50`, `collector_1`/`collector_5`, `follower_10`/`follower_100`, `book_lover` (20+ em "Já li").
- Endpoints: `GET /api/badges/catalog`, `GET /api/badges/me` (auth), `POST /api/badges/display` (auth, 400/403), `GET /api/users/{username}/badges` (público).
- `auth_firebase._serialize_user` inclui `displayed_badge`.
- Frontend novo: `assets/js/badges.js` (`badgeInlineHTML`, `mountBadgesSection`) + `assets/css/badges.css` (cards com locked/unlocked/displayed, progress bars).
- Integrado em `profile.js` — painel após "Coleções que sigo"; chip inline do badge escolhido aparece ao lado do @handle.
- Optimistic UI update no clique de EXIBIR (feedback imediato + rollback em falha).

### (c) Reforma "Livros" na Estante → 4 sub-shelves de leitura
- Backend novo: `GET /api/lists/books/snapshots?ids=csv` em `reading_lists.py` — batch fetch metadata (name, author, cover_image) da coleção `books`.
- `favorites.html`: seção "Livros" reestruturada em 4 `.shelf-sublist`:
  - `read` (✓ Já li), `reading` (📖 Lendo), `want` (★ Quero ler), `dropped` (⏹ Parei de ler).
  - Cada sub-shelf com header (título + count + prev/next) e carrossel horizontal.
- `favorites.js`: `AREAS` excluir `books`. `render()` fetch paralelo de `/favorites/me`, `/collections/me`, `/lists/me`, `/books/snapshots?ids=...`. Nova `bookCardHTML(bookId, listKey)` com fallback "Livro" quando book_id ausente. Ação `unlist` → `DELETE /api/lists/{list}/{book_id}`.
- `minha-estante.css` +58 linhas de `.shelf-sublist`.

### Bug fix pré-existente
- `backend/tests/test_iter42_e2e_flows.py`: 5 erros ruff `E701` corrigidos (linhas 51, 97, 197).

### Testes iter43
- Backend: `test_iter43_rebrand_badges_livros.py` — 14/14 pytest passing (catalog, me, display flow 400/403/200, public reflection, reading lists CRUD, favorites regression).
- Frontend: testing_agent_v3 validou 100% dos 3 fluxos + regressões visuais (ícones bookmark, labels "Salvar", painel Conquistas com 12 cards, sub-shelves funcionais).

### Arquivos criados
- `/app/backend/badges.py`, `/app/backend/tests/test_iter43_rebrand_badges_livros.py`
- `/app/frontend/assets/js/badges.js`, `/app/frontend/assets/css/badges.css`

### Arquivos alterados
- Backend: `server.py`, `auth_firebase.py`, `reading_lists.py`.
- Frontend JS: `auth-lib.js`, `home-common.js`, `network-feed.js`, `trending.js`, `trending-hero.js`, `gallery-trending.js`, `curators.js`, `collection.js`, `post.js`, `profile.js`, `favorites.js`, `notifications.js`, `home-alerts.js`, `curator-details.js`.
- Frontend HTML: `post.html`, `settings.html`, `library.html`, `favorites.html`, `settings-export.html`, `export-during-deletion.html`, `profile.html`.
- CSS: `minha-estante.css`, `badges.css` (novo).

### Tech-debt observado (não bloqueia)
- `badges.py::_compute_unlocked` faz 5 counts sequenciais por request — considerar denormalização em user doc ou TTL cache.
- `favorites.js` valida contra `LIST_ORDER` hardcoded — se backend adicionar 5º tipo, front-end dropa silenciosamente.

## 🟠 Próximas iterações
- **Página Contato ativa (P2)**: feed público moderado, filtros de palavrões/dados sensíveis, postagem anônima vs @username.
- **Fase 5 — Moderação**: denúncias, restrições, 3-strikes.
- **Tech Debt**: Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron `purge_expired`, rate-limiting anti-spam pra voto anônimo, denormalização de contadores para badges.


---

## Iteração 44 — Reações + Conquistas colapsáveis + Livros redesign + Notificação de badge + Single-badge display + Bulk Purgar (08 Feb 2026)

### Solicitações do usuário
1. Emoji 😂 na barra de reações de comentários (penúltima posição, antes do 🎯).
2. Painel de Conquistas colapsável — preview de 2-4 conquistas, expandir mostra todas (paginado 12/página com setas ← → se > 12).
3. Redesign dos cards de "Livros" na Minha Estante para replicar o visual da Estante pública (capa dura 2:3 limpa + título + ano, sem pill/botão visível). Único adorno: marcador de página no canto superior colorido por lista.
4. Notificação in-app + web push quando usuário desbloqueia badge ("Você desbloqueou 'X'!").
5. Apenas 1 conquista pode ser exibida por vez ao lado do @handle no perfil.
6. Botão "Purgar agora" em ações em massa da Fiscalização com modal Karaboudjan de confirmação (cancelar preserva seleção, confirmar apaga permanentemente).

### Implementações

**(1) Reactions 😂**
- `post.js:603` — `REACTION_EMOJIS = ["❤️", "👏", "😮", "🤔", "😂", "🎯"]`.

**(2) Conquistas colapsáveis + paginação**
- `badges.js` reescrito com module-level `_state` (expanded, page, catalog, unlocked, displayed, counts).
- `PREVIEW_COUNT = 4` quando collapsed; `PAGE_SIZE = 12` quando expandido.
- Head clicável (button semantic com `aria-expanded`) + chevron SVG que rotaciona.
- Pager (`[data-testid=badges-pager]`) só aparece se `total > 12`.
- Cards priorizam unlocked primeiro, depois padded com locked.
- Optimistic UI update no clique EXIBIR preservado.

**(3) Livros redesign**
- `favorites.js:35+` — `bookCardHTML` reescrito: `.shelf-book` > `.shelf-book__link` > `.shelf-book__cover` (aspect 2/3 hardcover) + `.shelf-book__title` + `.shelf-book__year`.
- `.shelf-book__ribbon` — marcador de página no canto (top-right), cor por lista:
  - `read` → #4CAF50 verde
  - `reading` → #0088A9 azul
  - `want` → #B8860B dourado
  - `dropped` → #6B7280 cinza
- `.shelf-book__remove` × button — `opacity:0` por padrão, `opacity:1` no `:hover`/`:focus-within`. Sem pill de categoria (só o marcador).
- Backend `reading_lists.books/snapshots` inclui `date` para exibir o ano.
- `minha-estante.css:504+` — ~130 linhas de estilos para .shelf-book (spine highlight, hardcover shadow, initial letter fallback).

**(4) Badge unlock notification**
- Backend `notifications.py` novo helper `create_badge_unlocked_notification(uid, badge_id, badge_name)`:
  - Id determinístico `badge_<uid>_<badge_id>` (idempotente — nunca notifica duas vezes o mesmo badge).
  - Kind `badge_unlocked`.
  - Web push via `send_push_to_user` com título "Nova conquista desbloqueada!".
- Backend `badges.py` novo helper `award_new_badges(uid) -> list[str]`:
  - Compara unlocked atual com snapshot persistido em `Users/{uid}.badges_unlocked`.
  - Persiste novo snapshot + dispara notification para cada novo badge.
  - Idempotente e seguro para chamar de qualquer handler.
- Hooked em 5 pontos:
  - `favorites.py:62` — após favoritar post (saver_10/saver_50)
  - `favorite_collections.py:370` — após criar coleção (collector_1/collector_5)
  - `posts.py:161,247` — após criar publication/recommendation (creator/first_post)
  - `follows.py:96` — após novo seguidor (para o followee — follower_10/follower_100)
  - `reading_lists.py:103` — após adicionar livro em "read" (book_lover)
- Frontend `notifications.js:104` — renderiza kind='badge_unlocked' com "🏆 Você desbloqueou a conquista 'X'" + link pra /profile.html.
- Validado E2E: alice com 3 coleções → criou 2 → collector_5 disparou → notif criada com `badge_id=collector_5, badge_name=Organizador(a)`.

**(5) Single-badge policy no @handle**
- `profile.js:301+` — reescrito: mostra APENAS `p.displayed_badge` (não empilha mais verified/curator). Se displayed=verified/curator, renderiza aquela; caso contrário, renderiza a customizada via `badgeInlineHTML`. Sem badge selecionado → só @username.
- `badges.js:renderPanel` — botão EXIBIR agora aparece para QUALQUER badge unlocked (verified/curator inclusive), permitindo escolha genuína de qual mostrar.

**(6) Purgar agora em bulk actions**
- `office.html:109` — novo botão `<button class="fisc-bulk-btn fisc-bulk-btn--purge" data-role="fisc-bulk-purge" data-testid="fisc-bulk-purge">⚡ Purgar agora</button>`.
- `office.js:866` — handler estendido para `fisc-bulk-purge`:
  - Modal Karaboudjan (`confirmDialog`): título "⚠️ Purgar permanentemente?" + warning "NÃO PODE ser desfeita" + label "Purgar N definitivamente".
  - **Cancelar preserva seleção** (return early sem tocar em `fiscSelected`).
  - Confirmar: `POST /api/admin/posts/{pid}/purge` em paralelo para cada id selecionado.
- `admin.css:392` — `.fisc-bulk-btn--purge` estilo vermelho sólido (#B91C1C hover #7F1D1D).

### Testes
- **Backend endpoints validados via curl**: `POST /api/lists/read` + `POST /api/collections` (2×) dispararam badge award, notification criada com id determinístico, snapshot atualizado. Cleanup automático.
- **Frontend E2E validado** por testing_agent_v3 (iter38 report): T1-T6 todos PASS. Reactions bar mostra 6 emojis na ordem correta. Conquistas colapsa/expande, pager esconde com 12 badges. Livros com ribbon colorido, sem pill, × só em hover. Notif badge_unlocked renderiza corretamente.
- **Iter39 report**: Single-badge policy validada (plain @handle sem displayed, chip único após EXIBIR, chip removido no toggle off). Bulk Purgar validado — modal ⚠️, cancel preserva seleção (fisc-bulk-count intacto), confirm dispara parallel POST /admin/posts/{id}/purge e valida com GET 404 após.

### Arquivos alterados nesta iteração
- Backend: `badges.py` (award_new_badges + __all__), `notifications.py` (create_badge_unlocked_notification), `favorites.py`, `favorite_collections.py`, `posts.py` (_award_badges_bg), `follows.py`, `reading_lists.py`.
- Frontend JS: `post.js` (😂 emoji), `badges.js` (colapsável + pager), `favorites.js` (bookCardHTML redesign), `profile.js` (single-badge), `office.js` (bulk purge), `notifications.js` (badge_unlocked kind).
- HTML: `office.html` (Purgar agora btn).
- CSS: `badges.css` (head button + pager), `minha-estante.css` (+130 linhas .shelf-book), `admin.css` (.fisc-bulk-btn--purge).

### Code-review notes (pre-existente, fora do escopo desta iteração)
- `office.js` cover upload response usa `url` mas `/posts/covers/upload` retorna `{cover_image}` — quebra edit-cover flow. Não é regressão, é bug antigo. Vale corrigir em iteração futura.

## 🟠 Próximas iterações
- **Página Contato ativa (P2)**: feed público moderado, filtros palavrões/dados sensíveis, postagem anônima vs @username.
- **Fase 5 — Moderação**: denúncias, restrições temp/permanente, 3-strikes com pop-ups + emails.
- **Tech Debt**: correção do `url` vs `cover_image` no office.js edit-cover, denormalização de contadores em user doc para acelerar `/badges/me`, Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron `purge_expired`, rate-limiting anti-spam.


---

## Iteração 45 — Bug fix cover + Streak badge + Rate limit anon + Composite indexes + Admin audit log (08 Feb 2026)

### Solicitações do usuário
1. Fix bug pré-existente: `office.js` edit-cover lê `data.url` mas backend retorna `cover_image`.
2. Enhancement de retenção — badge secreto "Colecionador de Conquistas" (streak: N badges em X dias).
3. Backlog batch: rate-limiting anônimo em votos + composite indexes + auditoria de ações admin.

### Implementações

**(1) Bug fix `office.js` edit-cover** — `office.js:478` lê `data.cover_image` com fallback pra `data.url`. Verificado via pytest `TestCoverUploadResponse`.

**(2) Streak badge — `streak_hunter`**
- `badges.py` novo badge `{id:"streak_hunter", kind:"secret", icon:"trophy"}`.
- `STREAK_THRESHOLD=3`, `STREAK_WINDOW_DAYS=7`.
- `award_new_badges()` reescrito: mantém `Users/{uid}.badge_unlock_history` (rolling window de timestamps das últimas desbloqueadas não-secret). Se `len(history) ≥ 3` e streak_hunter ainda não unlocked → dispara badge + notification.
- Deduplicação: history só recebe entradas não-secret; streak não se auto-trigger.
- Idempotente: `previous.add(streak_hunter)` impede reemissão em execuções subsequentes.
- `badges.js` frontend: novo ícone SVG `trophy` no catálogo `SVG.trophy` + mapeamentos `BADGE_ICON_BY_ID` e `BADGE_LABEL_BY_ID`.

**(3) Rate-limiter anônimo em votos**
- `votes.py` novo `_check_anon_rate_limit(voter_key)`:
  - Sliding window in-memory (thread-safe via `Lock`).
  - Config: `ANON_RATE_MAX=5` votos por `ANON_RATE_WINDOW_SEC=60`s por voter_key.
  - Retorna `429 anon_vote_rate_limited` com `Retry-After` header.
- Hooked em `cast_vote()` só para `voter_type=="anon"` — usuários logados bypassam.
- Validado E2E: 5 votos passam, 6º recebe 429.

**(4) Composite Firestore indexes**
- Novo `/app/backend/firestore.indexes.json` — 9 índices documentados com `_purpose`:
  - `curator_posts`: (author_uid, kind, created_at DESC), (kind, created_at DESC)
  - `favorite_collections`: (public, created_at DESC)
  - `wall_posts`: (target_uid, created_at DESC)
  - `notifications`: (user_uid, created_at DESC)
  - `reading_lists`: (uid, list, added_at DESC)
  - `blocks`: (target_uid, created_at DESC)
  - `admin_audit`: (admin_uid, ts DESC), (action, ts DESC)
- Deploy: `firebase deploy --only firestore:indexes`.

**(5) Admin audit log**
- Novo módulo `backend/admin_audit.py`:
  - Collection `admin_audit` com `admin_uid`, `admin_username`, `admin_name`, `action`, `target_kind`, `target_id`, `meta`, `ts` + `created_at` (SERVER_TIMESTAMP).
  - `record_audit(admin_uid, action, target_kind, target_id, meta=None)` — helper try/except-wrapped, nunca bloqueia.
  - `GET /api/admin/audit?limit=&action=&admin_username=` — admin/curator only, ordena por ts DESC.
- Registrado em `server.py`.
- Hooks em:
  - `posts.py::admin_purge_post` — action=`purge`, meta com title/author/kind/was_archived.
  - `posts.py::admin_restore_post` — action=`restore`, meta com title/author.
  - `posts.py::admin_purge_expired` — action=`purge_expired`, meta com count + ids (cap 50).
  - `posts.py::edit_post` — só quando admin edita post de outro, action=`edit`/`archive`/`unarchive`, meta com changed_fields.
- Validado E2E: alice (admin) purga post do bob → entrada aparece com admin_username=`qa_alice`, meta.title=`AUDIT_TEST_iter45`.

### Testes
- Pytest novo `/app/backend/tests/test_iter45_streaks_ratelimit_audit.py` — **7/7 passing**:
  - `TestStreakBadge::test_catalog_includes_streak` — catálogo inclui streak com kind=secret, icon=trophy.
  - `TestStreakBadge::test_streak_hidden_from_metric_kinds` — sem `threshold`.
  - `TestAnonVoteRateLimit::test_sixth_anonymous_vote_is_throttled` — 429 no 6º voto rápido.
  - `TestAdminAudit::test_non_admin_forbidden` — bob → 403.
  - `TestAdminAudit::test_admin_can_read` — alice → 200 lista.
  - `TestAdminAudit::test_purge_creates_audit_entry` — end-to-end (create → purge → audit query).
  - `TestCoverUploadResponse::test_endpoint_returns_cover_image_key` — regression pro bug do office.js.

### Arquivos criados
- `/app/backend/admin_audit.py`
- `/app/backend/firestore.indexes.json`
- `/app/backend/tests/test_iter45_streaks_ratelimit_audit.py`

### Arquivos alterados
- Backend: `badges.py` (+streak logic + rolling history + trophy icon), `votes.py` (+rate limiter), `posts.py` (+audit hooks em edit/purge/restore/purge_expired), `server.py` (registrar admin_audit_router).
- Frontend: `office.js` (bug fix cover response), `badges.js` (trophy SVG + mapeamentos streak_hunter).

## 🟠 Próximas iterações (mantidas no backlog)
- **P2 Página Contato ativa**: feed público moderado + filtros de palavrões/dados sensíveis + postagem anônima vs @username.
- **Fase 5 — Moderação**: sistema de denúncias, restrições temp/permanente, 3-strikes com pop-ups + emails.
- **Tech Debt restante**: denormalização de counters em user doc pra acelerar `/badges/me` (5 counts sequenciais por request), Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron `purge_expired`.


---

## Iteração 46 — Relatório público de moderação (08 Feb 2026)

### Solicitação do usuário
Expor um relatório público mensal de moderação usando o `admin_audit` — página `/pages/moderation-report.html` com estatísticas agregadas por mês (X posts purgados, Y arquivamentos, Z restaurações), sem revelar títulos/autores.

### Implementação

**Backend** (`transparency.py`)
- Novo endpoint público `GET /api/moderation/report?months=12` (default 12, bounds 1-36).
- Agrega da collection `admin_audit` (que já existe desde iter45).
- Mapeia actions → buckets: `purge`→`posts_purged`, `purge_expired`→`posts_purged_expired`, `archive`→`posts_archived`, `unarchive`→`posts_unarchived`, `restore`→`posts_restored`, `edit`→`posts_edited_by_admin`.
- Retorna `{months: [...], totals: {...}, generated_at, notes}` — NENHUMA info sensível vaza (sem admin_uid, admin_username, author_username, target_id, meta, ou title no payload).
- `purge_expired` respeita `meta.count` para contar corretamente batches.

**Frontend** — Nova página `/pages/moderation-report.html`
- Hero com breadcrumb `Relatório de Transparência › Ações de moderação`.
- 4 cards de totais (12m): Purgadas (danger red), Arquivadas (warning gold), Restauradas (info blue), Editadas pelo mod. (neutral).
- Tabela mensal por 12 meses com pills coloridos por categoria + labels acessíveis.
- Seção "O que cada categoria significa" com glossário detalhado.
- Fine print apontando `admin_audit` como fonte e email de contestação.

**Assets criados**
- `/app/frontend/pages/moderation-report.html`
- `/app/frontend/assets/js/moderation-report.js` (formatação PT-BR, meses abreviados, fetch pro endpoint)
- `/app/frontend/assets/css/moderation-report.css` (~200 linhas, seguindo palette Karaboudjan — dourado #B8860B, danger #B91C1C, info #0088A9)

**Descoberta / Navegação**
- Link inline no `transparency.html` — parágrafo "Para um detalhamento por ação (purgas, arquivamentos, restaurações e edições de moderador) mês a mês, veja o Relatório de Moderação".
- Novo link no `footer.js` — coluna Comunidade agora tem "Relatório de Transparência" + "Relatório de Moderação" ([data-testid=footer-moderation-report-link]).

### Testes
- Pytest novo `/app/backend/tests/test_iter46_moderation_report.py` — **8/8 passing**:
  - `test_endpoint_is_public` — 200 sem auth.
  - `test_response_shape` — estrutura completa.
  - `test_month_shape` — todos os campos por mês.
  - `test_no_sensitive_data` — **crítico**: garante que nenhum admin_uid, admin_username, author_uid, author_username, target_id, meta ou title aparece no payload público.
  - `test_totals_sum_matches_months` — sanity check da agregação.
  - `test_bounds[0/37/-1]` — validação de query params (422).
- Smoke visual: página carrega totais reais (2 purgadas de testes iter45), grid mensal 12 rows, sem erros JS no console.

### Arquivos alterados
- Backend: `transparency.py` (+ `moderation_report` endpoint).
- Frontend HTML: `transparency.html` (link cross-page), `moderation-report.html` (nova página).
- Frontend JS: `footer.js` (link), `moderation-report.js` (novo).
- Frontend CSS: `moderation-report.css` (novo).

## 🟠 Próximas iterações (backlog mantido)
- **P2 Página Contato ativa**: feed público moderado + filtros palavrões/dados sensíveis + postagem anônima vs @username.
- **Fase 5 Moderação**: denúncias + restrições temp/permanente + 3-strikes.
- **Tech Debt restante**: denormalização de counters em user doc pra `/badges/me`, Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron `purge_expired`.

## Implementado (2026-02-08)
### Reordenar mosaico da capa (drag-and-drop)
- Botão "▤ Reordenar mosaico" na área de edição de capa, visível apenas ao dono e quando NÃO há capa custom + a coleção tem 2+ posts.
- Modal `openCoverReorderModal` (Vanilla JS drag-and-drop nativo, sem libs) com grade responsiva de até 24 tiles: cada tile mostra badge numerado (posição), miniatura do post, título truncado.
- Os 4 primeiros tiles recebem borda dourada + badge dourado indicando "aparece na capa".
- Ao salvar, chama `POST /api/collections/{id}/reorder` com a nova ordem (endpoint já existente). Backend preserva leftovers.
- Após save, atualiza a array local `posts` in-place e re-renderiza `renderCover()` sem reload.
- Arquivos: `frontend/assets/js/collection.js`, `frontend/pages/collection.html`, `frontend/assets/css/style.css` (`.col-reorder-modal*`, `.col-reorder-tile*`).

### Redesign Minha Estante — prateleiras de Livros
- Fundo creme (`#FAF6ED` → `#F3ECDD` gradient) substitui o retângulo cinza opaco anterior.
- Faixa lateral colorida por estado (verde/azul/dourado/cinza para Já li/Lendo/Quero ler/Parei de ler).
- Linha de estante dourada (gradient hairline) sob cada carrossel — livros "descansam" sobre ela com shadow suave.
- Título italic em serif + hairline dourado embaixo (estilo magazine).
- Cards de livro com sheen dourado top-left, sombra profunda, hover translate-Y 6px.
- Fix bug "04/0" no ano — regex `\d{4}` extrai só 4 dígitos consecutivos.
- Arquivos: `frontend/assets/css/minha-estante.css`, `frontend/assets/js/favorites.js`.

### Conquistas responsivas 2-col
- Grid de badges muda de `auto-fill(220px)` para `repeat(2, 1fr)` fixo em desktop.
- Media queries: ≤900px reduz gap, ≤640px colapsa para 1 coluna.
- Arquivo: `frontend/assets/css/badges.css`.

### RARE vitrine — conquistas raras em destaque
- Backend `badges.py`: 5 badges marcadas com `"rare": True` — `creator_25`, `saver_50`, `follower_100`, `book_lover`, `streak_hunter`. Catalog `/badges/catalog` propaga o campo sem alterar contrato.
- Frontend `badges.js`: quando o card é `is-rare` E `is-unlocked` (nunca antes — vira uma revelação recompensadora), injeta:
  - Selo "RARO" no top-left, gradient dourado com animação `pulse 3.2s`.
  - Overlay `.kb-badge__shine` com sweep diagonal 5.5s.
- CSS `badges.css`: fundo bronze escuro `linear-gradient`, borda dourada `rgba(207,168,79,0.55)`, ícone com halo dourado, título em `#F1D48A`. Padding-top +12px para espaço do selo.
- Respeita `prefers-reduced-motion`.
- Cards travados (locked) permanecem no visual normal — o "vitrine" só aparece quando desbloqueada, dando frisson de revelação.

### Reading list: "Ver todos" (setas de carrossel substituídas)
- HTML `favorites.html`: removidos os botões prev/next buggados de cada sublista de Livros. Substituídos por link `<a class="shelf-sublist__more" href="reading-list.html?list=…">Ver todos →</a>`.
- JS `favorites.js` `wireCarousel`: guarda com `if (!prev || !next) return;` para não quebrar quando arrows ausentes.
- CSS `minha-estante.css` `.shelf-sublist__more`: pill italic serif com hover translateX + inversão dark/cream.
- Backend `reading_lists.py`: endpoint novo `POST /api/lists/{list_type}/reorder` body `{book_ids: [...]}` — atribui timestamps decrescentes ao `added_at` de cada doc, respeitando o sort DESC existente. Filtra ids que não pertencem à lista (server-side security).

### Página dedicada de lista de leitura (P0 concluído)
- **Rota**: `/pages/reading-list.html?list=read|reading|want|dropped` — só donos (redireciona pra login se anonymous).
- **Arquivos novos**: `pages/reading-list.html`, `assets/js/reading-list-page.js`, `assets/css/reading-list-page.css`.
- **Hero** com faixa lateral colorida por estado (verde/azul/dourado/cinza), título italic serif com hairline dourado, badge "N LIVROS" pill.
- **Grid** editorial responsivo (auto-fill 190px, 140px em mobile) com cards livro (aspect 2/3, sombra profunda, sheen dourado).
- **Ações por card** (hover-only em desktop, sempre visíveis em touch/mobile):
  - Handle `☰` top-left → drag-and-drop reorder → `POST /api/lists/{list}/reorder`.
  - Menu `⋯` top-right → 3 opções "Mover para X" (POST /api/lists/{outra} overwriting o `list` no doc) + "Remover da lista" (DELETE /api/lists/{list}/{book_id}).
- **Optimistic UI + rollback** em erros. Toast auto-dismiss para feedback (is-ok, is-error).
- **Empty state** editorial com CTA para Estante geral.
- Testado via curl: POST reorder (3 books), DELETE remove, POST move-to (list overwrite). Screenshot desktop confirma menu, handle, count, hero.

## 🟠 Próximas iterações (backlog mantido)
- **P2 Página Contato ativa**: feed público moderado + filtros palavrões/dados sensíveis + postagem anônima vs @username.
- **Fase 5 Moderação**: denúncias + restrições temp/permanente + 3-strikes.
- **Tech Debt restante**: denormalização de counters em user doc pra `/badges/me`, Firestore transactions em `votes.py`, cache TTL em `blocks.has_blocked`, cron `purge_expired`.

## 💡 Ideias arquivadas (para depois)
- **Badge Trophy Card OG**: ao clicar num badge no perfil, gerar imagem 1200x630 com selo + nome + username + gradient Karaboudjan (backend endpoint `/api/badges/{bid}/og.png` renderizando via Pillow/canvas). Ideal pra compartilhamento viral no Twitter/Instagram — meta OG tag no `<head>` de `profile.html`. Alavanca visibility + reforça identidade.


---

## Iteração 25 — My Office aberto a todos + Selo "◈ Curadoria Oficial" + Popover universal (08 Jul 2026)

**🔴 Paradigma novo — My Office democratizado:**
- `/pages/office.html`: gate `is_curator` removido. QUALQUER usuário logado pode publicar em QUALQUER área (books/films/series/people).
- `allowedAreas` fixo em `["books","films","series","people"]` no `office.js`; `officialAreas` (Set) = `curator_areas` do usuário + todas as áreas se `is_admin`.
- Toggle **"◈ Marcar como Artigo Oficial"** aparece SOMENTE quando a área selecionada está em `officialAreas` — nos formulários de criação (`renderPane` publication + recommendation) e nos DOIS modais de edição (`office.js openEditModal` e `post.js openEditModal`).
- Textos ajustados: subtítulo "Bem-vindo(a) ao seu escritório. Publique artigos… curadores oficiais têm o poder extra…". `denied` agora fala "Entre para publicar" em vez de "Só curadores".

**Backend `posts.py`:**
- `_require_curator_for_area` → REMOVIDO. Substituído por `_load_author_for_post(uid, area, want_official) -> (profile, is_official)` que soft-denies (coerce False) se o usuário não é curador oficial daquela área. Admins ganham official em todas as áreas automaticamente.
- `PublicationIn`, `PublicationEditIn`, `RecommendationIn` agora aceitam `is_official: Optional[bool]`.
- `_serialize_post` inclui `is_official: bool`.
- PATCH `/posts/{id}`: `is_official=true` re-valida contra `curator_areas` do AUTOR do post (não do editor admin, para evitar escalation).

**Frontend — selo dourado condicional:**
- `post.js`: antes o `.post-view__official-seal` era renderizado via heurística (fetch /users/{u} e checar curator_areas). Agora é renderizado APENAS se `p.is_official === true`. Muito mais simples e correto.

**🎨 Popover universal (estilo X/Twitter) em TODOS os selos:**
- Novo módulo `/app/frontend/assets/js/badge-popover.js` — sistema de popover por **event delegation**. Um único elemento global reutilizado, posicionado via JS (`getBoundingClientRect` + flip vertical se overflow).
- Seletor universal: `.post-view__official-seal, .verified-badge, .curator-badge, .karaboudjan-badge`. Detecta tipo via classes, resolve copy no catálogo `TYPE_DEFAULTS` + `ACHIEVEMENT_COPY` (11 IDs de badges).
- Desktop: hover-in com delay 120ms; grace 180ms no mouseleave; focus/blur pro teclado.
- Mobile: tap para abrir/fechar. Tap-outside/Escape/✕ fecha.
- Upgrade lazy: transforma `<span>` inerte em `role="button" tabindex="0"` no primeiro contato — só o que interage é modificado.
- Import side-effect via `notifications.js` (que já é carregado em toda página com header) — zero mudanças nos 32 HTMLs.
- Compat: `official-popover.js` virou shim reexportando o novo API.

**🎨 Switch moderno (iOS-style) para "Artigo Oficial":**
- Antes: `<input type="checkbox">` bruto.
- Agora: `.office-official-switch` + `.office-official-switch__slider` — knob 20px, slider dourado gradient (`#F1D48A → #B48C36`) quando `:checked`, cubic-bezier bouncy nas transições, focus-visible ring.
- Container `.office-official-toggle` com `:has(input:checked)` muda bg + border para reforço visual.

**📱 UI + UX:**
- **Notificações mobile**: `.notif-panel` no mobile agora `max-height: min(60vh, 460px)` (era `calc(100vh - 84px)`). O painel não devora mais a tela toda.
- **7-day TTL em notificações**: `list_my_notifications` e `unread_count` filtram por `created_at >= now - 7 dias`. Itens antigos somem silenciosamente.
- **"Hall of Fame" → "Hall da fama"**: renomeado em `curators.html` (trophy link), `hall-of-fame.html` (`<title>` + `<h1>`), `hall-of-fame.js` (erro state).
- **"◈ N áreas oficiais"** debaixo do @handle nos cards de `/pages/curators.html` — `data-testid=curator-official-count-<username>`.
- **Bug corrigido**: subtítulo do modal "Refine seu artigo" tinha frase truncada "…um registro *editado em*." — reescrito para "…A data da última alteração aparece publicamente no artigo."

**Files touched:**
- Backend: `posts.py`, `notifications.py`
- Frontend JS: `office.js`, `post.js`, `curators.js`, `hall-of-fame.js`, `notifications.js`, `official-popover.js` (shim), `badge-popover.js` (NEW)
- Frontend HTML: `office.html`, `curators.html`, `hall-of-fame.html`
- CSS: `style.css` (novos ~350 linhas — `.badge-popover*`, `.office-official-switch*`, `.office-official-toggle*`, `.curator-card__official-count*`, `.notif-panel` mobile)

**Testes iteração 25**: 9/9 backend (`test_iter40_office_official.py`) + 100% frontend via testing agent.

## 🟠 Backlog atualizado
- Search bar + paginação para Séries/Filmes/Pessoas/Coleções (P0)
- Live Preview no editor estilo Ghost/Notion (P1)
- Case-insensitive search para books/films/series (requer campo `name_lower` indexado)
- Auditoria mobile completa (Gallery, Profile) (P2)
- Fase 5 Moderação (denúncias + 3-strikes + suspensões)
- Tech debt: denormalizar counters, transactions em votes, cron purge_expired

---

## Iteração 26 — Multi-frente + Curator Pick + Crop Modal Universal (08 Jul 2026)

**🟡 Mobile & Layout:**
- **Estante pública** (`/pages/library.html`): `pageSize` agora é dinâmico via `matchMedia("(max-width:640px)")` — **12 items/página no mobile**, 15 no desktop. Debounced resize handler re-renderiza ao cruzar o breakpoint.
- **Hall da fama button mobile**: reorganizado o `.curators-hero` em `flex-column` com `order: 1/2/3` — o botão fica ao final do stack em <620px, não mais sobrepondo o `<h1>`.
- **Explore coleções (Home)**: `explore-collections.js` agora respeita `c.cover_image` — se a coleção tem capa personalizada, renderiza `.exp-col-card__cover--single` (full-bleed background-image); senão, cai no mosaico 2x2 de posts.

**🎨 Nova Feature — Escolha do Curador (Editorial Pick):**
- **Backend**: `POST /api/posts/{id}/curator-pick` — toggle. Curador oficial da área do post (ou admin) promove artigo não-oficial de outro usuário. Rejeita `own_post` (400), `already_official` (400), `not_curator_of_area` (403).
- Campos novos: `picked_by_uid`, `picked_by_username`, `picked_by_name`, `picked_by_image`, `picked_at`. Removidos via `firestore.DELETE_FIELD` em toggle-off (sem órfãos).
- Notificação `curator_pick` — feed + web push para o autor quando é destacado.
- **Frontend**: selo alternativo `.post-view__pick-seal` (silver/teal `#3F4E63`, ícone `✦`) rendered SÓ quando `p.picked_by_uid && !p.is_official`. Se ambos setados, gold vence.
- Botão `.post-view__pick-btn` visível SÓ para curador da área (que NÃO é autor + não é post oficial). Toggle recarrega a página para refetch do payload.
- Mini-selo no cards do Home Feed (`network-feed.js`): "Oficial" | "Destaque" | none.
- Popover universal (`badge-popover.js`) reconhece `curator-pick` type com copy diferenciada.

**📎 Crop Modal Universal:**
- `crop-lib.js` **parametrizado**: `openCropModal(file, {aspectRatio, targetWidth, targetHeight, title, hint, confirmLabel, fillColor, quality})`. Backwards-compatible: sem opções mantém 16:9 / 1600x900.
- **Coleção → Trocar capa**: agora abre crop modal com aspect 1:1 / 1200x1200. `collection.html` carrega CDN CropperJS.
- **Perfil → Foto**: `settings.js` abre crop modal 1:1 / 640x640 antes do upload. `settings.html` carrega CDN CropperJS. Se cropper falhar por CDN offline, fallback para o downscale existente.
- **CSS movido para `style.css` global**: antes vivia em `post-editor.css` (só office/post). Agora `.crop-modal` está disponível site-wide.
- **Mobile-first no crop modal**:
  - Painel `max-height: calc(100dvh - 16px)` com `overflow-y: auto`, `-webkit-overflow-scrolling: touch`.
  - Slide-from-bottom em <640px (`align-items: flex-end`, border-radius 18/12).
  - Botões de controle 44x44 (Apple HIG); actions viram column-reverse (primary por cima).
  - CropperJS `.cropper-point` engordado para 12px com `touch-action: none` — melhor precisão do drag no touch.
  - `-webkit-tap-highlight-color: transparent` + `touch-action: manipulation` nos botões.

**Files touched (Iteração 26):**
- Backend: `posts.py`, `notifications.py`
- Frontend JS: `post.js`, `network-feed.js`, `badge-popover.js`, `library.js`, `explore-collections.js`, `collection.js`, `settings.js`, `crop-lib.js`
- Frontend HTML: `collection.html`, `settings.html`
- Frontend CSS: `style.css` (crop-modal global + mobile), `post-editor.css` (crop-modal removido)

**Testes**: 
- Iteração 25 — 9/9 backend + 5/5 frontend (test report 40)
- Iteração 26 — 6/6 backend + 5/5 frontend (test report 41) — curator pick, library pagination, hall da fama order, explore covers
- Crop universal validado por curl (CDN carrega em collection + settings)


---

## Iteração 27 — Back Navigation (08 Jul 2026)

**🟡 P0 — Botão "Voltar" reutilizável:**
- Novo módulo `/app/frontend/assets/js/back-nav.js` — event delegation global. Qualquer elemento com `[data-back-nav]` vira um botão inteligente:
  - Se referrer for same-origin E `window.history.length > 1` → `history.back()` (preserva scroll + estado).
  - Senão → navega para `data-fallback` (URL segura de destino).
- Novo componente CSS `.back-nav-btn` + `.back-nav-row` — pill dourado sutil com arrow ← animado no hover. Mobile-first (44px touch target, oculta label longa em <640px via `.back-nav-btn__label--long`).
- Variante dark: `.back-nav-btn--on-dark` para páginas com hero escuro.
- Import side-effect via `notifications.js` — zero mudanças de infra necessárias nos HTMLs.

**Páginas com back-nav (10 no total):**
| Página | Fallback | data-testid |
|---|---|---|
| collection.html | /pages/profile.html | collection-back-btn |
| post.html | / | post-back-btn |
| hall-of-fame.html | /pages/curators.html | hof-back-btn |
| reading-list.html | /pages/profile.html | reading-list-back-btn |
| collection-new.html | /pages/profile.html | collection-new-back-btn |
| collection-followers.html | / | collection-followers-back-btn |
| followers.html | /pages/profile.html | followers-back-btn |
| favorites.html | /pages/profile.html | favorites-back-btn |
| curator.html | /pages/curators.html | curator-back-btn |
| blocked.html | /pages/settings.html | blocked-back-btn |
| moderation-report.html | / | mod-report-back-btn |

**Files touched:**
- Frontend JS: `back-nav.js` (NEW), `notifications.js` (import shim)
- Frontend HTML: `collection.html`, `post.html`, `hall-of-fame.html`, `reading-list.html`, `collection-new.html`, `collection-followers.html`, `followers.html`, `favorites.html`, `curator.html`, `blocked.html`, `moderation-report.html`
- Frontend CSS: `style.css` (~90 linhas — `.back-nav-btn*`, `.back-nav-row`, mobile media query)


---

## Iteração 28 — details mobile + estante paginada + menu My Office (08 Jul 2026)

**🔴 Fixes:**
- **Menu "My Office" agora aparece para TODOS os usuários logados** (não só curadores). O bug estava em `auth-lib.js` onde `curatorLink` era gerado só quando `isCurator===true`. Renomeado para `officeLink` e sempre incluído; curadores mantêm o styling dourado `user-menu__item--curator`.
- **details.css `.book-details` mobile**: a base em flex estava DECLARADA DEPOIS da media query — a cascata do CSS fazia o mobile herdar a flex desktop. Movi as declarações base para ANTES da @media, e agora o mobile efetivamente vê `grid-template-columns: 1fr 1fr` (2x2).

**🟡 Estante paginada (P0):**
- **Filmes / Séries / Pessoas / Coleções** agora usam `wirePaginatedSection` em vez de `wireCarousel`:
  - Input de busca inline por seção (case-insensitive; matches title/blurb/author/name/description/items).
  - Debounce 180ms.
  - Prev/next PAGE arrows + indicador `n/m`.
  - 8 items/página desktop, 4/página mobile — adapta ao viewport via `matchMedia` + resize handler.
  - Empty state (`.shelf-empty-filter`) quando filtro não bate.
  - `.shelf-carousel__track` usa `:has(.shelf-page-indicator)` para virar grid wrap.
- **Livros** mantém carousel (sub-shelves Já li/Lendo/etc. usam `wireCarousel`).

**🟢 Case-insensitive search (name_lower) — PENDENTE:**
- O usuário pediu para adicionar campo `name_lower` a todos itens do Firestore e criar um padrão para futuros. Isso requer:
  1. Backfill script para percorrer collections `books`, `films`, `series`, `people` e escrever `name_lower = doc.name.lower()`.
  2. Update de todos os endpoints de escrita para setar automaticamente `name_lower`.
  3. Update de `search-lib.js` para usar `name_lower` em vez de `name`.
- Não implementado nesta iteração — deferido para próxima sessão para não introduzir migration Firestore mal testada.

**Files touched:**
- `/app/frontend/assets/js/auth-lib.js` — officeLink universal
- `/app/frontend/assets/css/details.css` — cascata mobile
- `/app/frontend/pages/details.html` — back button
- `/app/frontend/pages/favorites.html` — toolbars nas 4 seções
- `/app/frontend/assets/js/favorites.js` — wirePaginatedSection + matches
- `/app/frontend/assets/css/minha-estante.css` — toolbar/search/page-indicator/grid override
- 11 páginas — botões "Voltar" padronizados

---

## Iteração 29 — Editor bug (invisible text) + Multi-token Search (08 Jul 2026)

**🔴 P0 — Bug crítico do editor de artigos (Chrome execCommand injeta texto branco):**
- **Sintoma**: Ao aplicar Bold/Italic/Underline no editor, o Chrome injetava `<span style="color: rgb(255,255,255); background-color: ...">` herdado da seleção — deixando o texto INVISÍVEL após deselecionar.
- **Fix em 3 camadas (defence in depth)**:
  1. **Sanitizer** (`editor-lib.js`): novo `sanitizeStyleAttr` — whitelist só permite `font-weight`, `font-style`, `text-decoration*`, `text-align`. Descarta `color`, `background*`, `text-shadow`, `url()`, `expression()`, `javascript:`.
  2. **DOM scrubber em tempo real** (`scrubInlineColors`) — invocado após cada `execCommand()` e no evento `input` (paste/drop). Remove `color`, `background`, `background-color`, `text-shadow` de qualquer `[style]` in-place.
  3. **CSS defensivo em `post-editor.css`**: `.rich-editor__surface *` força `color: #24252A !important; background-color: transparent !important`. Blockquote/link mantêm suas cores próprias.

**🔴 P0 — Case-insensitive + Multi-token Search:**
- **Backend `search_index.py` (novo)** — helpers puros:
  - `strip_diacritics()` — "cão" → "cao"
  - `tokenize()` — retorna lista de tokens ≥ 2 chars, deduplicados, lowercased, sem acentos
  - `normalize_search_fields(name)` → `{name_lower, name_tokens}`
  - `apply_name_search_fields(doc)` — muta em place
  - `query_matches(tokens, query)` — AND-of-prefixes
- **Backend `search_index_admin.py` (novo)** — endpoint admin `POST /api/admin/backfill-search-index`:
  - Whitelist: `books | films | series | people` (bloqueia collections como `users`)
  - Batched writes (400/batch)
  - Idempotente: skip quando `name_lower` + `name_tokens` já match
  - Retorna `report {collection: {scanned, updated, skipped}}`
- **Testes**: `test_search_index.py` — 10/10 passando (diacritics, dedup, empty, AND-semantics)
- **Backfill inicial rodado**: 28 books atualizados; 0 em films/series/people (collections vazias).

**🔴 Frontend — search-lib.js + home-search.js + results.js multi-token:**
- **Single-token queries** (usuário digita 1 palavra): usa `name_lower` prefix search — anchored, case-insensitive, diacritic-free.
- **Multi-token** ("tolkien silmar"): usa `name_tokens array-contains-any` (Firestore) + client-side AND filter (verifica que cada query-token é prefixo de algum name-token).
- **Fallback graceful**: se collection ainda não foi backfilled, cai no legacy `name`/`nameLowerCase` prefix.
- **Tokenizer replicado no JS**: mesmo regex `/[a-z0-9]+/g`, mínimo 2 chars, dedupe, strip diacritics — 100% simétrico com o backend Python.

**Files touched:**
- Backend: `search_index.py` (NEW), `search_index_admin.py` (NEW), `server.py` (mount router)
- Backend tests: `tests/test_search_index.py` (NEW, 10 tests)
- Frontend JS: `editor-lib.js` (sanitize + scrub), `search-lib.js`, `home-search.js`, `results.js`
- Frontend CSS: `post-editor.css` (defensive color rules)

**Como reproduzir a busca multi-token**:
1. Backfill: `POST /api/admin/backfill-search-index` como admin (já executado).
2. Client: digitar `"tolkien silmar"` na barra de busca — deve retornar "O Silmarillion, J.R.R. Tolkien".
3. Novos itens (via seed/admin scripts) — chamar `apply_name_search_fields(doc)` antes de gravar no Firestore.


---

## Iteração 30 — Rascunho com Título + Smart Typo Suggestions (08 Jul 2026)

**📝 Rascunho estendido — preserva título + área + capa (não só corpo):**
- **`editor-lib.js`**: payload do draft mudou de string HTML pura → JSON `{body, extra: {title, area, cover_image}}`.
- **Backwards compat**: se `localStorage` tiver o formato legado (string HTML), continua sendo restaurado como body-only.
- **Nova API `attachDraftInput(el, key)`** — o caller registra qualquer input adicional (title/area/cover) para ser salvo/restaurado no mesmo ciclo de 3s throttle.
- **Discard**: além de limpar o body, também zera os inputs extras registrados.
- **office.js** wire-up: title, area e cover_image são atrelados ao draft do form de publicação. Quando o area é restaurado, `syncOfficialRow()` roda para re-avaliar o toggle "Artigo Oficial".

**🔍 Smart Typo Suggestions ("Você quis dizer …?"):**
- **`fuzzy-search.js` (novo)** — biblioteca client-side:
  - `levenshtein(a, b)` — algoritmo clássico O(n*m), single-row DP para memória O(min(n,m)).
  - `levenshteinLE(a, b, maxDist)` — versão com **early exit** quando o mínimo da linha atual excede o limite (roughly O(min(m,n) * maxDist)).
  - `suggestSimilar(query, corpus, {limit})` — token-a-token, respeita AND-of-tokens.
- **Threshold dinâmico** por tamanho da query:
  - `len ≤ 4` → 1 edit permitida
  - `5 ≤ len ≤ 7` → 2 edits
  - `len ≥ 8` → 3 edits
- **`search-lib.js` + `home-search.js`** — quando zero hits, faz um fetch amplo (`name_lower prefix` de 2-3 chars) e roda Levenshtein no client. Zero custo Firestore adicional além dessa varredura ampla.
- **Casos validados via Node**:
  - `tolkin` → `tolkien` (dist 1) ✅
  - `silmarrillion` → `silmarillion` (dist 1) ✅
  - `harri` → `harry` (dist 1) ✅
  - Filtra prefix-matches (não sugere `silmarillion` para `silmar` — já é match anterior).
- **Diacritics stripped** — "Coração" e "coracao" tratados como iguais.

**UI:**
- Novo heading amber "Você quis dizer:" na dropdown do search.
- Item com ícone `↻`, termo em bold, e origem "em Livros / Filmes / Séries".
- Click no item preenche o input e dispara `input` event — re-executa search com o termo corrigido.

**Files touched:**
- Frontend JS: `editor-lib.js` (draft JSON + attachDraftInput), `office.js` (wire title/area/cover), `fuzzy-search.js` (NEW), `search-lib.js` (gatherSuggestions), `home-search.js` (typo hints)
- Frontend CSS: `style.css` (~50 linhas — `.suggestion-heading--typo`, `.suggestion-item--typo*`)


---

## Iteração 31 — Draft History + Live Preview + Mobile Audit (08 Jul 2026)

**📚 Histórico de Rascunhos (undo discard):**
- Chave `<draftKey>:history` em localStorage — array de `{payload, discardedAt}`, máximo 3 entradas.
- Ao clicar "descartar", o payload atual é empurrado no histórico ANTES da limpeza.
- UI `.rich-editor__history` — chips clicáveis com timestamp + preview 42-char do body. Click restaura o payload (e envia o CURRENT para history — recursão-friendly).
- Renderiza sempre no mount, mesmo sem draft ativo (rascunhos descartados em sessões anteriores continuam recuperáveis).

**👁 Live Preview (Ghost/Notion style):**
- Botão `👁 Preview` no toolbar do editor. `aria-pressed` + `.is-active` styling.
- Painel `.rich-editor__preview` com classe `post-view__body` — herda o CSS EXATO do artigo publicado.
- **Desktop (≥900px)**: split-pane 50/50 lado-a-lado; editor com borda tracejada divisora.
- **Mobile (<900px)**: swap panes — editor OU preview, um por vez (não split de tela phone).
- Debounce 120ms nos updates; sanitize + scrubInlineColors respeitados.
- Preferência persistida em `localStorage`: `karaboudjan:editor:preview`.
- Empty-state placeholder quando não há conteúdo.

**📱 Auditoria Mobile — Gallery + Profile:**
- **`gallery.css`** (`@media max-width: 640px`):
  - `.gallery-shell` padding 32/14/60 (era 60/24/100)
  - Hero H1 3rem → 2.05rem; parágrafo 1.05rem → 0.94rem
  - Cards art height 220px → 150px; meta padding e h2 downscaled
  - Trending grid 1-col; items compactos (avatar 36px, gap 10px)
  - `@media max-width: 380px`: hero 1.75rem, cards 130px
- **`auth.css`** (`.profile-*` `@media max-width: 640px`):
  - Header `flex-direction: column`, avatar 78x78 (era 96)
  - H1 1.4rem, bio 0.88rem com `word-break: break-word`
  - Tabs (Já li/Lendo/etc) com `overflow-x: auto` + scrollbar hidden — não wrap
  - Books grid 3-col em <640px, 2-col em <380px
  - `.pager-btn` menor

**Files touched:**
- Frontend JS: `editor-lib.js` (history + preview)
- Frontend CSS: `post-editor.css` (~180 linhas — history chips, preview split-pane), `gallery.css` (~65 linhas — mobile), `auth.css` (~80 linhas — profile mobile)


---

## Iteração 32 — Modo Foco + Fase 5 Moderação (08 Jul 2026)

**🎯 Modo Foco no editor:**
- Botão `⛶ Foco` no toolbar. `.rich-editor--focus` classe fixed inset com backdrop.
- Backdrop blur + trava scroll do body enquanto ativo.
- Escape sai. Não persistido entre sessões (UX proposital).
- Combinável com preview split-pane — split 50/50 no modo foco desktop; swap panes no mobile.
- CSS animações: `focusBackdropIn` fade + `focusPanelIn` bounce cubic-bezier.

**🛡️ Fase 5 Moderação — Denúncias + 3-strikes + Suspensões:**

### Backend `/app/backend/moderation.py`:
- **`POST /api/moderation/reports`** — user cria denúncia:
  - Rate limit: 5 abertas/hora (client-side filter, evita índice composto)
  - 400 `own_target` — não pode denunciar próprio conteúdo
  - 400 `duplicate_report` — mesma target já com report open
  - Reasons: spam, harassment, hate, porn, illegal, misinfo, off_topic, other
- **`GET /api/moderation/reports?status=`** (admin) — lista com filtro em memória
- **`POST /api/moderation/reports/{id}/resolve`** — admin escolhe:
  - `dismiss` → sem strike
  - `strike` → aplica strike ao autor; severity escala automaticamente
  - `purge` → strike + `delete` do post
- **`POST /api/moderation/strikes`** — admin issue manual strike
- **`GET /api/users/me/strikes`** — user vê próprio histórico
- **`GET /api/moderation/users/{uid}/strikes`** — admin vê histórico de qq user
- **`POST /api/moderation/lift`** — admin remove suspensão/ban

### Escalação automática (3-strikes ladder):
| Strikes antes | Severity aplicada | Efeito |
|---|---|---|
| 0 → 1 | `warn` | Aviso apenas |
| 1 → 2 | `susp7` | Suspenso por 7 dias (`suspended_until`) |
| 2 → 3 | `susp30` | Suspenso por 30 dias |
| ≥ 3 | `perma` | `banned=true`, indefinido |

### Frontend:
- Botão "⚠ Denunciar" em `.post-view__meta` — só aparece para logged-in não-autor.
- Modal `report-modal` com 8 razões + textarea 500 chars + validação.
- Mapping de erros amigáveis: duplicate_report, own_target, rate_limited.

### Testes: **7/7 pytest passando** (`tests/test_moderation.py`) — cobre reports, duplicates, own_target, admin_only, dismiss, manual strike, lift.

**Files touched:**
- Backend: `moderation.py` (NEW ~280 linhas), `server.py` (mount router), `tests/test_moderation.py` (NEW)
- Frontend JS: `editor-lib.js` (focus mode ~60 linhas), `post.js` (renderReportAction + openReportModal ~110 linhas)
- Frontend CSS: `post-editor.css` (~70 linhas focus mode), `style.css` (~110 linhas report modal + button)

**Pendente para próxima iteração:**
- 🔵 Middleware que bloqueia calls de users suspensos/banidos (403 `suspended`)
- 🔵 Admin panel UI — queue visual + resolver com dropdown de ações (hoje via API direto)
- 🔵 UI em /pages/settings.html para user ver os próprios strikes com friendly copy
- 🔵 Denúncia de comments + users (hoje só posts têm botão)


---

## Iteração 33 — Notificações: privacidade + performance (08 Jul 2026)

**🔒 Filtro de notificações por privacidade:**
Usuário reportou que as notificações estavam expondo a atividade dos usuários que ele seguia (salvar itens, criar coleção, novo post) — um vazamento de privacidade + processamento desnecessário. Regra nova: **notificar APENAS interações diretas com o destinatário.**

### Notificações MANTIDAS (interações diretas):
- `follow` — alguém te seguiu
- `post_favorited` — alguém favoritou SEU post
- `post_shared` — alguém compartilhou SEU post
- `post_commented` — alguém comentou no SEU post
- `curator_pick` — curador oficial destacou SEU post
- `badge_unlocked` — SUA conquista
- `streak_at_risk` — SEU streak em risco
- `curator_archive_watch` — alerta admin (moderação)

### Notificações REMOVIDAS (broadcast a seguidores):
- **`new_post`** — usuário que sigo publicou algo → REMOVIDO. Timeline organiza isso naturalmente.
- **`collection_new_item`** — usuário que sigo adicionou item à coleção → REMOVIDO. Era vazamento de atividade privada.

### Implementação:
1. **Produtores viraram no-ops**: `create_new_post_notifications` e `create_collection_item_notifications` em `notifications.py` retornam None imediatamente. Chamadas em `posts.py::_fanout_new_post` e `favorite_collections.py::_fanout_new_item_notification` também no-op'd (double defence).
2. **Filtro na listagem**: `GET /api/notifications/me` e `GET /api/notifications/me/unread-count` excluem docs legados com `kind in {"new_post", "collection_new_item"}`. Notifs criadas antes da iteração 33 desaparecem automaticamente da UI.

### Impacto:
- **Privacidade**: minha atividade em coleções/favoritos volta a ser privada (só EU vejo, no meu perfil).
- **Performance**: elimina o fan-out (potencialmente 2000 writes por post) do caminho crítico de criação. Menos pressure em Firestore, menos push notifications.
- **Testado via curl**: Alice criou post novo; Bob (que segue Alice) NÃO recebeu notificação. Contagem: 0 antes e 0 depois. Apenas os 5 tipos de interação direta aparecem no feed.

**Files touched:**
- Backend: `notifications.py` (2 producers viraram stubs, list + count filtram legacy), `posts.py` (`_fanout_new_post` stub), `favorite_collections.py` (`_fanout_new_item_notification` stub)


---

## Iteração 34 — Access Streak + Suspension Middleware (08 Jul 2026)

**🔥 Access Streak (Reddit/Duolingo style):**
- **`access_streak.py`** (novo módulo, ~150 linhas). Endpoints:
  - `POST /api/users/me/ping-streak` — bump idempotente por dia UTC. Retorna `{current, longest, last_day, freeze_available, next_freeze_at, saved_by_freeze, unchanged}`.
  - `GET  /api/users/me/streak` — snapshot sem mutação.
- **Regras (spec do usuário)**:
  - Um ping por dia UTC (idempotente).
  - Consecutivo (`last_day == today - 1`) → `current += 1`; `longest = max(longest, current)`.
  - Gap de 2 dias + freeze disponível → **auto-consume freeze**: `current += 1`, próximo freeze em now + 5 dias.
  - Gap > 2 dias OU sem freeze → reset para 1.
  - Freeze não usado fica "ready" indefinidamente até ser consumido.
- **Badge milestones**: 7 → "Semana firme", 30 → "Mês devoto", 100 → "Centenário", 365 → "Ano inteiro". Grava em `badges` com doc_id determinístico (idempotente).
- **Frontend**:
  - `auth-lib.js` chama `POST /ping-streak` uma vez por sessão (via `sessionStorage`).
  - Renderiza pill `🔥 N dias` no `.user-menu__meta` do dropdown.
  - CSS: gradient dourado/laranja com animação `streakGlow` suave.

**🛡️ Suspension middleware:**
- **`require_active_user`** em `auth_firebase.py`:
  - Verifica `banned` → 403 `banned`
  - Verifica `suspended_until > now` → 403 `suspended`
  - Malformação da data → **fail-open** (não trava user por bug de format).
- **Aplicado nos write endpoints críticos**:
  - `posts.py`: `create_publication`, `create_recommendation`, `edit_post`, `toggle_curator_pick`
  - `comments.py`: `create_comment`, `react_to_comment`
  - `favorites.py`: POST endpoints (add favorite)
  - `follows.py`: `follow_user`
- **Delete + Read endpoints continuam com `require_firebase_user`** para o usuário poder ver por que foi suspenso e limpar próprio conteúdo.

**🐞 Bug encontrado durante testes**: `moderation.py` estava escrevendo em `USERS_COL = "users"` (minúsculo) enquanto `auth_firebase.USERS_COL = "Users"` (capital U). Isso fazia strikes atualizarem uma coleção paralela e o middleware nunca via `suspended_until`. Corrigido — `access_streak.py` também atualizado para consistência.

**Testes end-to-end passando**:
- ✅ ping-streak incrementa e é idempotente same-day
- ✅ Alice aplica strike susp7 em Bob → Bob POST retorna **403 suspended**
- ✅ Bob GET /users/me/strikes ainda funciona (para ver a razão)
- ✅ Alice lift → Bob POST volta a 200

**Files touched:**
- Backend: `access_streak.py` (NEW), `auth_firebase.py` (`require_active_user`), `moderation.py` (USERS_COL fix), `posts.py`+`comments.py`+`favorites.py`+`follows.py` (require_active_user em POST), `server.py` (mount router)
- Frontend JS: `auth-lib.js` (streak ping + pill)
- Frontend CSS: `style.css` (~25 linhas — streak pill + glow animation)



## Iteração 50 — Cache invalidation wiring + Rate limit distribuído (08 Jul 2026)

**Header fix**: `pages/office.html` estava sem o link para `curators.html`. Adicionado entre "Gallery" e "Sobre", consistente com o resto das páginas.

**🔗 `invalidate_badge_counts_cache` wiring (roadmap P2 — DONE):**
- Cache de counts em `Users/{uid}._badge_counts_cache` agora invalida imediatamente após qualquer ação que muda os counts (antes tinha só o TTL de 5 min).
- **CREATE sites (5 handlers cobertos automaticamente)**: `award_new_badges()` chama `invalidate_badge_counts_cache(uid)` no topo. Como `award_new_badges` já rodava em posts.py/favorites.py/favorite_collections.py/follows.py/reading_lists.py, um único point-of-change wireou tudo.
- **DELETE sites (chamadas explícitas)**: `delete_post`, `remove_favorite`, `delete_collection`, `unfollow_user`, `remove_from_list` (só quando list=='read').
- Testes: `tests/test_badge_cache_invalidation.py` (3/3 passando).

**🚦 Rate limit distribuído (roadmap P2 — DONE, sem terceiros):**
- Novo módulo `backend/rate_limiter.py`: **sliding-window counter** com backend Firestore (sem Redis, sem serviço externo). Mantém escopo dentro da stack existente do usuário.
- Effective count = `prev.count * prev_weight + cur.count` onde `prev_weight = 1 - (now%window)/window`. Correto na fronteira de janelas (31 requisições 9+22 = 31, não 22).
- Fallback in-memory (`RATE_LIMIT_BACKEND=memory` ou em caso de erro Firestore) — degradação graciosa.
- Migrados 3 limiters ad-hoc: `_rate_limit_reorder`, `_check_react_rate_limit`, `_check_anon_rate_limit`.
- Img proxy (300/60s por IP) permanece in-memory — volume alto demais pra Firestore-per-hit fazer sentido.
- Janitor periódico `_rate_limits_janitor()` (1×/hora) purga buckets expirados via `cleanup_expired()`.
- Nova coleção: `rate_limits/{scope}_{sha1(key)[:16]}_{bucket_index}` (auto-podável).
- Testes: `tests/test_rate_limiter.py` (4/4) + regressão em `test_iteration10_flows.py::test_reorder_rate_limit` (agora exato mesmo cruzando bucket boundary) — tudo verde.

**Backlog restante:**
- P2 — Seed de `name_search_fields` no legado (opcional; backfill já foi rodado, manter caso apareçam dados legados novos).


## Iteração 51 — Count-up animation nos badges (08 Jul 2026)

**Contexto**: Iter 50 wireou `invalidate_badge_counts_cache` em todo write site. Agora que o `/badges/me` retorna números frescos imediatamente, era o momento certo pra criar o "reward moment" clássico Duolingo/Reddit — o número subindo com um flash dourado.

**Implementado**:
- Snapshot local por usuário em `localStorage['kb_badges_snap:<username>']` guardando `{counts, unlocked}`. Na próxima visita ao próprio perfil, diff contra o snapshot dispara:
  - **Count-up animation** (900ms, cubic ease-out, stagger 120ms) nos badges cujo count subiu.
  - **Newly-unlocked pop** (1.1s spring bounce + gold ring + icon twirl) nas badges que passaram de locked→unlocked entre snapshots.
- Estado visual durante animação: `.is-counting` deixa o número dourado (`#F1D48A`), bold, com text-shadow gold glow.
- `@media (prefers-reduced-motion: reduce)` desativa animação — número final aparece direto.
- Só roda em `isSelf`; visitar perfil alheio nunca dispara. Diff é limpo após primeiro render pra não re-animar em pagination/expand.
- Files: `frontend/assets/js/badges.js` + `frontend/assets/css/badges.css`.

**Backlog pendente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter no backlog caso apareçam dados legados novos sem esse campo. Script existente: `/app/backend/scripts/backfill_denormalised.py`.


## Iteração 52 — Compartilhar conquista + Confete + Responsividade (08 Jul 2026)

**Contexto**: fecha a "trilha de reward" iniciada na iter 50 (cache instant) + 51 (count-up + pop). Agora o usuário além de ver o número subir, tem confete real ao desbloquear + pode compartilhar em WhatsApp/X.

**Implementado**:
- **Confete CSS-only** (`.kb-badge__confetti`): 8 partículas douradas com ângulos via `cos()`/`sin()` do CSS. Fallback `@supports not` para Safari antigo. `prefers-reduced-motion: reduce` desativa.
- **Botão "Compartilhar" no card** (só isSelf + unlocked): ícone SVG discreto na `.kb-badge__actions` ao lado do "Exibir".
- **Modal de share** (`share-badge-modal.js`): reaproveita endpoint `GET /users/{username}/badges/{badge_id}/trophy-og.png` (já existia com cache 1h) + reaproveita CSS `.share-streak-modal__…`. Preview PNG 1200×630 + WhatsApp/X/copy/download/Web Share API nativa.
- **Responsividade audit** (testado desktop 1440 → iPad 768 → iPhone 12 390 → iPhone SE 320):
  - `.kb-badge__actions` container agrupa Exibir+Share verticalmente
  - Tap targets 30×30px em ≤640px
  - Share modal: grid reflow → 2 cols em ≤380px + max-height + scroll interno em landscape
  - Confete origin shrink em mobile para não sair do card
- **Bug fix**: `prev*` state agora aponta pra cópia do current após primeiro render — paginação/expand não re-dispara animação (era `null` → todo unlocked virava "newly").

**Files**:
- `frontend/assets/js/badges.js` (+35 linhas)
- `frontend/assets/js/share-badge-modal.js` (NEW, 115 linhas)
- `frontend/assets/css/badges.css` (+90 linhas)
- `frontend/assets/css/style.css` (+40 linhas responsividade share modal)

**Backlog remanescente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos. Script: `/app/backend/scripts/backfill_denormalised.py`.


## Iteração 53 — Open Graph dinâmico por perfil (08 Jul 2026)

**Contexto**: fecha a trilha viral (iter 52 adicionou share; agora a URL compartilhada renderiza preview rico em WhatsApp/X/Discord/Slack).

**Implementado**:
- **`GET /api/u/{username}`** (novo em `curator_og.py`): retorna HTML minimalista com meta tags OG/Twitter + meta-refresh 0s pra `/pages/profile.html?u=<user>`.
  - Bots parseiam head → rich preview
  - Humanos veem redirect transparente <100ms
  - OG image reutiliza access-streak-og.png (já cacheado 5min)
  - X-Forwarded-Host/Proto → HTTPS absoluto correto
  - Bio smart-fallback (streak / pitch genérico) + truncate 200 chars
- **Share modais** (`share-streak-modal.js`, `share-badge-modal.js`) agora usam `${window.location.origin}/api/u/${username}` como shareUrl. WhatsApp, X, Copy, Web Share nativo — todos.
- **`profile.html`** ganhou default OG tags como fallback (caso alguém compartilhe a URL estática direto).
- Testes: `test_social_og.py` (5/5 verdes) — valida OG tags, redirect, 404, 400, e que a imagem OG realmente responde 200.

**Files**:
- `backend/curator_og.py` (+90 linhas)
- `frontend/assets/js/share-streak-modal.js` + `share-badge-modal.js` (URL absoluta)
- `frontend/pages/profile.html` (default OG tags)
- `backend/tests/test_social_og.py` (NEW, 5 testes)

**Backlog remanescente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos. Script: `/app/backend/scripts/backfill_denormalised.py`.


## Iteração 54 — OG dinâmico para posts + coleções (08 Jul 2026)

**Fecha a trilha de social/viral** (iter 53 fez profile; agora post + collection).

**Implementado**:
- `GET /api/p/{post_id}` — HTML com OG tags + redirect pra `/pages/post.html?id=<id>`.
- `GET /api/c/{col_id}` — HTML com OG tags + redirect pra `/pages/collection.html?id=<id>`.
- `GET /api/posts/{post_id}/og.png` — PNG 1200×630 dark gold-tinted com badge de área, título wrap 3 linhas, curador + @handle. Cache 1h.
- `GET /api/collections/{col_id}/og.png` — PNG 1200×630 cream com faixa diagonal dourada, título wrap 3 linhas, pill de item count (respeita dominant_area), "Curada por". Cache 30min.
- Refatoração: helper `_render_social_html()` + `_abs_base()` compartilhados entre os 3 landings (profile, post, collection).
- 404 pra posts deletados/arquivados e coleções privadas.
- Fallback OG default em `post.html` e `collection.html` (branded genérico).
- Testes: `test_social_og.py` agora tem 11/11 verdes.

**Files**:
- `backend/curator_og.py` (+280 linhas)
- `backend/tests/test_social_og.py` (+6 testes; total 11)
- `frontend/pages/post.html` + `collection.html` (OG default fallback)

**Backlog remanescente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos. Script: `/app/backend/scripts/backfill_denormalised.py`.
- Compartilhamento explícito no frontend: botões "Compartilhar" nas páginas de post e coleção (hoje as URLs OG funcionam se coladas manualmente; um botão dedicado com modal WhatsApp/X/copy seria a próxima camada de UX).


## Iteração 55 — Botões "Compartilhar" com modal em posts + coleções (08 Jul 2026)

**Fecha o loop de share UX** iniciado na iter 52 (badge share). Agora posts + coleções também têm modal com preview.

**Implementado**:
- **`share-modal.js`** genérico (frontend): recebe params e produz o modal padrão (preview + WhatsApp + X + copy + download PNG + Web Share nativo). Reaproveita CSS `.share-streak-modal__…` já responsivo.
- **Post detail**: `#post-share-btn` (antes só copiava link) → abre modal com preview `dark-gold` do PNG `/api/posts/{id}/og.png`.
- **Collection page**: `#col-share-btn` (antes só copiava link) → abre modal com o mosaico rico existente do `collection_og.py`.
- **Cleanup**: removidos endpoints duplicados de collection do `curator_og.py`. Mantido só o alias `/api/c/{col_id}` → 307 redirect pra `/api/collections/{col_id}/share`.
- **Fix bonus**: `collection_og.py` agora usa X-Forwarded-Host/Proto (antes hardcode `https://karaboudjan.art` — quebrava em dev).
- Testes: `test_social_og.py` continua com 11/11 verdes.

**Files**:
- `frontend/assets/js/share-modal.js` (NEW, 130 linhas — genérico reutilizável)
- `frontend/assets/js/post.js` + `collection.js` (wire para openShareModal)
- `backend/curator_og.py` (removidas 130 linhas duplicadas)
- `backend/collection_og.py` (fix X-Forwarded-Host)

**Backlog remanescente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos. Script: `/app/backend/scripts/backfill_denormalised.py`.
- Refactor futuro: migrar `share-streak-modal.js` e `share-badge-modal.js` para usar o novo `share-modal.js` genérico (reduz 200+ linhas de duplicação, baixo risco). Não é blocker.


## Iteração 56 — Refactor share modals + cleanup de imports (08 Jul 2026)

**Consolidação + hygiene**:
- 3 share modals viraram 1 genérico + 2 thin wrappers (~200 linhas duplicadas eliminadas). API pública preservada.
- `ruff --fix` no backend removeu **27 imports não usados** em 15 arquivos (`collection_og`, `curator_og`, `moderation`, `wall`, `votes`, `webpush_module`, `transparency`, `category_votes`, `blocks`, `account_lifecycle`, `data_export`, `favorite_collections`, `posts`, `favorites`, `reading_lists`).
- `__pycache__/` purgados. Nenhum arquivo `.bak`/`.old`/`.tmp` encontrado. Nenhum JS/CSS/Python órfão.
- Testes: 20/20 verdes na bateria completa (`test_social_og.py`, `test_badge_cache_invalidation.py`, `test_rate_limiter.py`, `test_iter45_streaks_ratelimit_audit.py`, `test_iteration10_flows.py::test_reorder_rate_limit`).

**Deixado por segurança** (candidato futuro P3):
- `curator-details.js` tem inline share modal com classes CSS ligeiramente diferentes (`.streak-share-modal__…` vs `.share-streak-modal__…`). Refactor requer análise visual dedicada — baixo risco mas não urgente.

**Files**:
- `frontend/assets/js/share-streak-modal.js` (120→35 linhas)
- `frontend/assets/js/share-badge-modal.js` (115→30 linhas)
- `backend/` — 15 arquivos com imports removidos via ruff

**Backlog remanescente (P2)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos.
- (P3) Migrar `curator-details.js` inline modal para o `share-modal.js` genérico.


## Iteração 57 — Sitemap XML dinâmico + robots.txt (08 Jul 2026)

**Fecha o loop de descoberta orgânica**: Google/Bing/DuckDuckGo agora podem indexar automaticamente todo o conteúdo público do site sem crawling manual.

**Implementado**:
- `GET /api/sitemap.xml` (novo módulo `sitemap.py`) — XML válido `sitemaps.org/0.9` com 8 páginas evergreen + todos curadores públicos + posts publicados + coleções públicas.
- URLs absolutos HTTPS via X-Forwarded-Host/Proto.
- Cache in-process 1h (evita hammer no Firestore read budget).
- Fallback resiliente: se subquery falha, retorna 200 com só as páginas estáticas.
- `frontend/robots.txt` (novo): Allow / com Disallow explícito para páginas admin/moderação/auth. `Sitemap:` directive aponta pro endpoint dinâmico.
- Priority calibrada: 1.0 homepage, 0.9 gallery/curators/oficial-posts, 0.8 curadores com streak, 0.6-0.7 restante.
- Testes: `test_seo_sitemap.py` (8/8 verdes).

**Files**:
- `backend/sitemap.py` (NEW, 205 linhas)
- `backend/server.py` (+2 linhas: import + include_router)
- `frontend/robots.txt` (NEW)
- `backend/tests/test_seo_sitemap.py` (NEW, 8 testes)

**Backlog remanescente (P2/P3)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos.
- (P3) Migrar `curator-details.js` inline share modal pro `share-modal.js` genérico.
- (P3) Se o site crescer >10k entradas totais no sitemap, splitar em `sitemap-users.xml` + `sitemap-posts.xml` + sitemap index.


## Iteração 58 — Fix modo foco do editor + Comunidade em números (08 Jul 2026)

**Bug fix P0**: modo "Foco" do editor renderizava com conteúdo borrado quando ativado de dentro de um modal (`.edit-modal`). Root cause: `backdrop-filter` no modal parent limitava o stacking context — `position: fixed` no rich editor não escapava.
Fix: **portal DOM** para `document.body` ao ativar foco + restore ao original ao sair. Escape agora usa capture phase + stopPropagation para não cascatear.

**Feature nova**: página `/pages/transparency.html` ganhou seção "Comunidade em números" — contadores ao vivo de curadores/publicações/coleções/comentários via novo endpoint `GET /api/community/stats` (Firestore Count Aggregations, cache 5min).

**Bonus fix**: `sitemap.py` estava com `POSTS_COL = "posts"` incorreto → agora `"curator_posts"`.

**Files**:
- `frontend/assets/js/editor-lib.js` (portal + Escape captura)
- `backend/community_stats.py` (NEW, 100 linhas)
- `backend/server.py` (+2 linhas)
- `backend/sitemap.py` (bugfix)
- `frontend/pages/transparency.html` (nova seção)
- `frontend/assets/js/transparency.js` (fetch + count-up + IntersectionObserver)
- `frontend/assets/css/transparency.css` (+105 linhas)
- `backend/tests/test_community_stats.py` (NEW, 4 testes)

**Backlog remanescente (P2/P3)**:
- Seed de `name_search_fields` no legado — backfill já rodou; manter caso apareçam dados legados novos.
- (P3) Migrar `curator-details.js` inline share modal pro `share-modal.js` genérico.
- (P3) Se site crescer >10k URLs no sitemap, splitar em sitemap index.


## Iteração 59 — Prompt modal Karaboudjan + mini counters no footer (08 Jul 2026)

**UX fix P1**: `window.prompt()` do browser substituído por modal 100% Karaboudjan (Libre Baskerville, cream + gold, validação in-place). Novo módulo genérico `ui-prompt.js` — reutilizável em qualquer lugar que precise pedir texto ao usuário. Substituídas as 2 chamadas em `editor-lib.js` (link + image).

**Feature nova**: mini widget "Comunidade em números" no footer global (todas as ~20 páginas). Linha discreta com `N curadores · X publicações · Y coleções · Z comentários`, números dourados clicáveis levando pra páginas relevantes. Reutiliza `/api/community/stats` (cache 5min). Hidden até fetch resolver (sem layout shift). Responsivo 4-in-line → 2×2 wrap.

**Files**:
- `frontend/assets/js/ui-prompt.js` (NEW, 195 linhas)
- `frontend/assets/js/editor-lib.js` (prompt substituído)
- `frontend/assets/js/footer.js` (+HTML dos counters + fetch)
- `frontend/assets/css/style.css` (+55 linhas de footer counter styles)

**Backlog remanescente (P2/P3)**:
- Seed de `name_search_fields` no legado — backfill já rodou.
- (P3) Migrar `curator-details.js` inline share modal pro `share-modal.js` genérico.
- (P3) Auditoria: outros `window.prompt()`/`window.confirm()` no codebase que ainda poderiam usar `ui-prompt.js` (curator-details.js e alguns places tem `window.prompt` para reason de moderação).
- (P3) Sitemap index quando >10k URLs.


## Iteração 60 — Fiscalização redesign + limpeza de dados + fix contadores (08 Jul 2026)

**Novo filtro autor + barra Estante-style**:
- `/admin/posts/all` ganhou query param `author_type` (`curators` | `users` | `all`); frontend agora tem 3 pills para alternar.
- Barra de bulk actions da Fiscalização virou pill flutuante estilo Estante (reaproveita `.reading-list-actionbar`). "Ações ▾" dropdown agrupa ações raras.
- **Bug fix**: wrapper duplicado no DOM (search_replace anterior) causava layout quebrado — corrigido.

**Fix crítico contadores**:
- Firestore `.where("banned", "!=", True)` NÃO retorna docs sem o campo → 2 em vez de 12 curadores. Fix: count all - count(banned == True).

**Limpeza server-side** (a pedido do usuário):
- 25 posts (só 2 do @bubbles preservados)
- 41 comentários
- 7 coleções + 4 collection_follows
- Denormalised counts nos users zerados

**Backlog remanescente (P2/P3)**:
- Seed de `name_search_fields` no legado (backfill já rodou).
- (P3) Migrar `curator-details.js` inline share modal.
- (P3) Adicionar mesma barra Estante-style ao gerenciamento de posts do próprio usuário (precisa criar a página/área — não tem hoje).
- (P3) Sweep de `window.prompt()`/`window.confirm()` restantes pro `ui-prompt.js` genérico.
- (P3) Sitemap index quando >10k URLs.


## Iteração 61 — Limpeza + janitor + Minhas Publicações (08 Jul 2026)

**Limpeza**:
- 254 notificações apagadas.
- Janitor diário `_notifications_janitor()` adicionado — deleta docs > 7 dias automaticamente (antes só somiam do painel, ficavam no Firestore).

**Nova página `/pages/my-publications.html`**:
- Filtros de status + barra flutuante estilo Estante + confirmação promptModal ("CONFIRMAR") + toast custom.
- Reaproveita `/api/posts/me`, `admin.css` e `reading-list-page.css`.
- Link "Gerenciar todas ↗" no office.html.

**Files**:
- `backend/notifications.py` (+30 linhas)
- `backend/server.py` (+janitor)
- `frontend/pages/my-publications.html` (NEW)
- `frontend/assets/js/my-publications.js` (NEW)
- `frontend/pages/office.html` (+link)


## ✅ Iteração 63 — Janitor de denúncias + fixes mobile + estatísticas de conteúdo (09 Jul 2026)

- **Janitor de denúncias**: `prune_expired_reports()` + `_reports_janitor` task (24h). Reports com `created_at > 15 dias` são apagados permanentemente do Firestore.
- **Fixes de responsividade mobile**:
  - Admin > Denúncias: target_id truncado (`fd4f86d4ab···dcb7d8`) + tooltip, layout responsivo com `overflow-wrap: anywhere` e `min-width: 0` em toda a hierarquia; ações empilhadas em `@640px`.
  - Criar coleção: removido botão Voltar externo duplicado (mantido apenas o link "Voltar para a Estante" dentro do card). Zero overflow no iPhone.
  - Minha Estante / Séries card: `shelf-card__add-btn` ganhou `min-width: 0` + `text-overflow: ellipsis` — resolve o "Adicionar à coleção" cortando o card.
- **Estatísticas de livros/filmes/séries** (P2 completo):
  - Backend: novo módulo `content_stats.py` com endpoints POST/DELETE/GET `/api/ratings/{kind}/{id}` + GET público `/api/content/{kind}/{id}/stats` (avg, distribuição, contadores por lista, tempo médio de leitura).
  - Reading lifecycle: `reading_lists` agora carimba `started_at` (quando entra em "reading") e `finished_at` (quando entra em "read") — não-destrutivo, docs antigos entram na média só quando ganharem timestamps.
  - Frontend: widget `content-stats.js` com cards de contadores + avaliação 1-5 estrelas + botão limpar. Fix crítico de race condition (mouseleave GET stale competindo com POST) via `savedScore` local mirror. Integrado em `details.html`.
- Testes E2E: rating salva → recarrega → nota permanece (4 estrelas). Backend curl valida stats agregado.



## ✅ Iteração 62 — Fix bundle UX de moderação (09 Jul 2026)

Priorizado pelo usuário após relatar 4 problemas de UX. Todos resolvidos e validados 100% pelo testing agent (backend 11/11 pytest + frontend flows).

- **A) Modal amigável para 403 estruturado** (suspensão/banimento/email não verificado): `apiFetch` em `auth-lib.js` intercepta e mostra `alertDialog` com mensagem detalhada (motivo + tempo restante). Corpo da response é blankado após modal para evitar leak de JSON raw em callers que fazem `await r.text()`.
- **B) Email verification enforcement**: `access_streak.ping_streak` agora usa `require_active_user` (não incrementa streak sem verificar email). Banner `.office-verify-banner` renderiza proativamente em office.html quando `me.email_verified === false`. Publicações/comentários/saves/follows já bloqueiam desde iterações anteriores.
- **C) Tag "Recomendações"** visual em cards: pill dourado `.curator-post-card__kind--recommendation` no home feed + `.network-post__kind--recommendation` no network feed e coleções, aparece só quando `p.kind === "recommendation"`.
- **D) Link "Gerenciar todas ↗"** restaurado: `renderPane` do office.js agora inclui o link no template (antes era wipe do innerHTML). Presente nas duas abas (Publicações + Recomendações).

Arquivos: `access_streak.py`, `auth-lib.js`, `office.js`, `index.js`, `network-feed.js`, `collection.js`, `style.css`, `admin.css`, `settings.html`, `backend/tests/test_iter49_moderation_403.py` (novo).



## 🔮 Nova FEATURE REQUEST massiva (P1, backlog em análise)

O usuário pediu implementações grandes que precisam ser priorizadas juntas antes de codificar:

**A. Perfis de "Pessoas" estilo IMDb + Wikipedia + Goodreads**
- Campos: foto, nome completo, nome artístico, nascimento/morte/idade, nacionalidade, profissão, biografia, curiosidades, citações famosas, prêmios, obras, entrevistas, redes sociais, cronologia da carreira.
- Cross-references (ex.: Stephen King → todos livros, filmes adaptados, roteiros, prêmios, autores parecidos).

**B. Tags dentro da categoria "Pessoas"** (searchable filters):
- escritores, diretores, atores, roteiristas, ilustradores, cientistas, filósofos, artistas, músicos, personalidades históricas.
- **REMOVER** essas tags do sistema de votação de próximas categorias (para não competir com o que está sendo implementado).

**C. Novas categorias**:
- Curtas-metragens
- Documentários
- Também remover essas do sistema de votação se estiverem lá.

**D. Perfil de livro enriquecido**:
- autor · tradutores · ilustrador · adaptação para cinema · adaptações para séries · obras semelhantes · livros da mesma coleção · livros do mesmo universo.

**E. Estatísticas por livro/filme/série** (estilo Skoob/Goodreads):
- média de avaliação, quantidade de leitores, quantos estão lendo, quantos abandonaram, tempo médio de leitura.
- Precisa da UI para usuários alimentarem esses dados (adicionar informações).

**Ordem sugerida de implementação** (para conversar com o usuário):
1. Estatísticas dos livros/filmes/séries (aproveita o schema atual — menos disruptivo, ganho de engajamento imediato).
2. Tags de "Pessoas" + remoção correspondente do sistema de votação.
3. Novas categorias (Curtas + Documentários) + remoção do votação.
4. Perfil de livro enriquecido (autor/tradutor/adaptações/similares).
5. Perfis de "Pessoas" completos (IMDb-style) — maior escopo, deixar por último.
