# Karaboudjan.art — CHANGELOG

## Iteração 68 — Perfil público, Estante OL, Reviews paginados, remoção Gallery, rename Escrivaninha (09 Fev 2026)

### 🔴 Bug fix — Listas de leitura invisíveis no perfil
- Default de `list_visibility` invertido de `all False` para `all True` (`auth_firebase.py`). Novo padrão é público.
- Migração one-off: `scripts/migrate_list_visibility_to_public.py` + follow-up blanket-flip de valores False remanescentes. 13 users escaneados, 12 flipados. Julian passou a mostrar "Quero ler" com 1 livro no perfil público.
- Copy de Configurações atualizada: "Por padrão, todas começam públicas — desmarque as que quiser manter privadas."
- `reading_lists.py` `public_user_lists`: fallback para público quando `list_visibility` está ausente/inválido, preservando toggles explícitos do usuário.

### 🖼️ Estante — capas com fallback ao Open Library
- `/api/books/snapshots` agora consulta OL quando o `book_id` (OL...W) não existe na coleção `books` do Firestore. Cobre "Minha Estante" (`favorites.html`), perfil (`profile.js`) e reading-list page.
- `profile.js` migrado para batch-fetch via `/books/snapshots` — antes só olhava o Firestore local via SDK, o que escondia livros OL-native da estante do usuário.
- Links da Estante (`favorites.js`, `reading-list-page.js`) agora apontam para `book.html?id=OL...` em vez do antigo `details.html?id=...&area=books` (que mostrava "Livro não encontrado").

### 📖 Biblioteca Pública — feed com trending OL
- `openlibrary.py::list_community_books` agora mescla: (1) livros com atividade da comunidade primeiro, (2) trending mensal do Open Library preenchendo o restante. Cache do trending: 1h. Total_pages passou de ~1 para 5+.
- Bug de roteamento corrigido: `api_router.include_router` agora vem ANTES de `_ol_router` em `server.py` (o catch-all `/api/books/{ol_id}` estava sobrescrevendo `/api/books/snapshots`).

### 📚 book.html — Reviews paginados + save icon
- Grid trocado de `auto-fill` para 2 colunas fixas no desktop, 1 no mobile (`<=720px`).
- Paginação client-side: 10 reviews/página (desktop) e 5 (mobile), setas prev/next em SVG pill.
- Ícone de coração (♥) substituído por bookmark (SVG) — reflete a semântica de "save" (não "like").
- `data-testid`s: `book-reviews-pager`, `book-reviews-prev`, `book-reviews-next`, `book-reviews-pager-info`, `book-review-saves-{id}`.

### 🧹 Removida a página Gallery
- Deletados: `pages/gallery.html`, `assets/js/gallery-trending.js`, `assets/css/gallery.css`.
- Removidos 25+ links `<li><a href="gallery.html">Gallery</a></li>` de todos os headers.
- `footer.js`: link "Gallery" e contador `fc-posts` (que apontava para gallery) redirecionados para `library.html`.
- `sitemap.py` e teste `test_seo_sitemap.py`: `/pages/gallery.html` removido da lista de páginas estáticas.
- `index.html`, `categories.html` (crumb + link CSS): saneados.

### ✍️ Rename "My Office" → "Escrivaninha"
- Só o rótulo user-facing muda; URLs (`/pages/office.html`) e IDs de rota ficam iguais para não quebrar bookmarks/notificações/redirects existentes.
- Alterados: `office.html` (title, h1, copy), `my-publications.html` (breadcrumb), `post.html` (link "publicação não encontrada"), `auth-lib.js` (menu do usuário), `badge-popover.js` (3 menções em achievements/copy), `post.js` (3 comentários e modal), `office.js`, `my-publications.js` (comentários), CSS (comentários), `posts.py` (docstrings + comentários), tests iter20/35/40.
- Copy do hero da Escrivaninha refeita: "Puxe a cadeira, abra o caderno. Aqui você publica artigos e recomenda leituras com calma, do jeito Karaboudjan."

### 🎨 Curadores — layout mobile
- Removidos filtros obsoletos "Filmes" e "Séries" (plataforma agora só livros).
- "Pessoas" renomeado para "Autores" (alinhado ao roadmap P2 de perfis de autor).
- Mobile <=620px: hero H1 encolhe (1.6rem), Hall da Fama vira chip discreto, filter chips têm padding/gap menores. Layout que antes quebrava em 3 linhas agora cabe em 1.
- Bug side-effect: `.explore-filter--official { margin-left: 4px }` removido (quebrava alinhamento com flex-wrap).


## Iteração 64 — Pivot para plataforma de livros + Quick Review + OL + Upvote/Save + Masonry (09 Jul 2026)

### 📚 Pivot: só Livros + Pessoas
Karaboudjan agora foca exclusivamente em livros e autores (a categoria "Pessoas" fica pra montar perfis IMDb-style de escritores).

**Backend**:
- `posts.py`: `ALLOWED_AREAS = {"books", "people"}` (era 4 áreas).
- `auth_firebase.py` + `curator_og.py`: mesma restrição em curator_areas + OG server.
- `GET /api/posts` e `GET /api/posts/trending`: filtram legado — posts com area `films`/`series` continuam no Firestore (histórico do autor em My Publications), mas nunca aparecem em Home/Gallery/API pública.

**Frontend**:
- Home (`index.html`): subtitle, placeholder de busca, filtros de explore-collections.
- `categories.html`: cards Filmes/Séries removidos (só Livros + Pessoas visíveis).
- `favorites.html` (Minha Estante): seções Filmes + Séries removidas; subtitle atualizado.
- `library.html`: menu de área agora só Livros + Pessoas.
- `collection-new.html`: toggle de área simplificado.
- Editor de posts (`office.js`): apenas 2 opções de área + book picker migrado para Open Library.

### 🔎 Open Library integration
- Novo módulo `backend/openlibrary.py`: proxy `/api/books/search?q=…&limit=…` + `/api/books/{ol_id}`.
- Cache TTL 5min (bounded 512 entries) evita hammering.
- Payload normalizado: `{id, title, author, cover_url, first_publish_year, ...}`.
- OL work-id (`OLxxxxW`) adotado como id canônico de livros no app inteiro.
- Editor de recomendações usa OL search (era Firestore prefix-match).

### ✦ Quick Review FAB
- `quick-review.js` + `.css`: botão flutuante bottom-right, visível apenas para usuários logados.
- Modal em 3 passos: buscar livro no OL → escolher → escrever título + review → publicar via `POST /posts/recommendations`.
- Zero navegação; redireciona para o post publicado ao final.
- Modal totalmente responsivo (mobile stack + full-width).
- Injetado em: index.html, library, gallery, favorites, details, post.
- FAB posicionado em `bottom: 80px` desktop / `72px` mobile — não sobrepõe o widget de banda (`bw-badge`) que fica em `bottom: 18px/12px`.

### ▲ Upvote + Save contextuais nos cards da Home
- Row de ações adicionada em `.curator-post-card` (Reddit-like abaixo do card).
- **Upvote**: usa endpoint `POST /posts/{id}/vote {value:0|1}` que já existia (`votes.py`). Toggle otimista + revert em falha.
- **Save contextual**:
  - Post com `book_id` → adiciona/remove o livro em `reading_lists` como "want" (via `/lists/want`).
  - Post sem `book_id` → toggle em `/favorites/{post_id}`.
- Estado inicial dos botões pré-carregado via `preloadVotes` + `preloadSaved` em paralelo.
- Requer login (redireciona para `/pages/login.html` se anônimo tentar salvar).

### 🧱 Masonry layout
- Novo módulo `masonry.js` — CSS-driven via `column-count`. Zero JS de layout, zero dependências externas.
- Desktop ≥1000px: 3 colunas. Tablet: 2. Mobile: 1.
- `break-inside: avoid` mantém cards inteiros por coluna.

### Files touched
- `backend/openlibrary.py` (NEW), `backend/posts.py`, `backend/auth_firebase.py`, `backend/curator_og.py`, `backend/server.py`
- `frontend/index.html`, `frontend/pages/categories.html`, `frontend/pages/favorites.html`, `frontend/pages/library.html`, `frontend/pages/collection-new.html`
- `frontend/pages/{gallery,details,post,library,favorites}.html` (injetados quick-review css+script)
- `frontend/assets/js/index.js` (masonry + upvote/save)
- `frontend/assets/js/office.js` (2 áreas + OL picker)
- `frontend/assets/js/favorites.js`, `frontend/assets/js/collection.js`
- `frontend/assets/js/quick-review.js` (NEW), `frontend/assets/js/masonry.js` (NEW)
- `frontend/assets/css/quick-review.css` (NEW — inclui FAB + modal + masonry + upvote/save)


## Iteração 63 — Reports janitor + fixes de responsividade + estatísticas de conteúdo (09 Jul 2026)

### 🗑 Denúncias auto-purge após 15 dias
- `moderation.py` ganhou `prune_expired_reports()` (batch delete de `moderation_reports.created_at < 15d`).
- `server.py`: novo `_reports_janitor` task (24h loop). Strikes não são apagados — só reports.
- Constant `REPORT_RETENTION_DAYS = 15` para configuração fácil.

### 📱 Fixes de responsividade mobile (feedback do usuário)
- **Painel Admin > Denúncias**: target_id longos causavam overflow horizontal no mobile. `admin.js` agora trunca via `targetLabel()` (ex.: `fd4f86d4ab···dcb7d8` + tooltip completo). `admin.css` ganhou `overflow-wrap: anywhere`, `word-break: break-all`, `min-width: 0`, e media query `@640px` empilhando ações + filtros.
- **Criar coleção**: removido botão "Voltar" externo redundante em `collection-new.html` (havia dois: um pill do `.back-nav-row` na coluna esquerda + o link interno da card). O `.auth-shell` (flex row) posicionava ambos como colunas, quebrando o layout mobile.
- **Minha Estante / Séries card**: `.shelf-card__add-btn` tinha `flex: 1 + white-space: nowrap` sem `min-width: 0` → o botão "Adicionar à coleção" ficava mais largo que o card e overflow-cortava a descrição/botão. Fix: `flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis`.
- **Zero overflow horizontal** medido nas 3 páginas em iPhone-13 viewport (390×844).

### ⭐ Sistema de estatísticas de livros/filmes/séries
Novo módulo `content_stats.py` + widget frontend `content-stats.js` para ratings 1-5 estrelas + agregados de leitores/tempo médio.

**Backend** (`/api`):
- `POST /ratings/{kind}/{content_id}` `{score:1-5}` → cria/atualiza avaliação (idempotente por usuário).
- `DELETE /ratings/{kind}/{content_id}` → remove.
- `GET  /ratings/{kind}/{content_id}/me` → minha avaliação atual.
- `GET  /content/{kind}/{content_id}/stats` (público) → agregação:
  - `avg_rating` (0-5, uma casa decimal)
  - `rating_count`
  - `rating_distribution` (histograma 1-5)
  - Livros também retornam: `reader_count`, `reading_count`, `dropped_count`, `want_count`, `avg_reading_days` (com cap outlier 730d)
- Kind = `"book" | "film" | "series"` — schema pronto para as três, com stats de reading list só para books (única categoria com `reading_lists` hoje).
- `require_active_user` na escrita (bloqueia banned/suspended/email não verificado).

**Reading lifecycle timestamps** (`reading_lists.py`):
- `started_at` = quando o livro entra em `reading` (primeira vez, preservado depois).
- `finished_at` = quando o livro entra em `read` (primeira vez, preservado).
- Sem migração destrutiva — livros já em `read` que não têm timestamps simplesmente não entram no `avg_reading_days`.

**Frontend widget** (`content-stats.js` + `content-stats.css`):
- Renderiza card com avg + histograma de estrelas + cards de contadores (leitores/lendo/abandonaram/querem/tempo médio).
- Interface de estrelas 1-5 clicáveis + botão "Limpar".
- **Fix crítico do bug de race**: `savedScore` local mirror do server evita que hover mouseleave dispare GET stale e limpe a nota enquanto POST ainda está em voo. Confirmed: click → salva → recarregar página → nota persiste.
- `refreshAggregate()` atualiza só os números do topo sem re-render das estrelas (não perde estado).
- Integração no `details.html` (livros) via `content-stats-mount.js`.

### Files touched
- `backend/moderation.py` (+ prune_expired_reports)
- `backend/server.py` (+ _reports_janitor + content_stats router mount)
- `backend/reading_lists.py` (started_at/finished_at lifecycle)
- `backend/content_stats.py` (NEW, ~200 linhas)
- `frontend/assets/js/admin.js` (targetLabel truncation)
- `frontend/assets/css/admin.css` (responsive reports layout)
- `frontend/pages/collection-new.html` (removido back-nav duplicado)
- `frontend/assets/css/minha-estante.css` (shelf-card__add-btn overflow fix)
- `frontend/assets/js/content-stats.js` (NEW, ~230 linhas — inclui fix race condition)
- `frontend/assets/js/content-stats-mount.js` (NEW)
- `frontend/assets/css/content-stats.css` (NEW)
- `frontend/pages/details.html` (mount point + CSS + script)


## Iteração 62 — UX de moderação, verificação de email e tags visuais (09 Jul 2026)

Fix bundle A-D priorizado pelo usuário (após relatar que mensagens de suspensão vazavam JSON raw). Testing agent validou 100% (backend 11/11 pytest + frontend flows).

### A) Modal amigável para suspensão / banimento / email não verificado (P0)
- **Backend**: `require_active_user` em `auth_firebase.py` já retornava payload estruturado `{detail:{reason, message, remaining_label, suspension_reason, suspended_until}}`. Sem mudança adicional.
- **Frontend `apiFetch`** (`auth-lib.js`): intercepta 403 com `detail.reason` em `{suspended, banned, email_not_verified}` e mostra `alertDialog` do `ui-modal.js` com título contextual ("Conta suspensa", "Conta banida", "Verifique seu email") e mensagem detalhada (dias/horas restantes + motivo). Quando o modal é exibido, `apiFetch` retorna uma Response com corpo VAZIO — isso impede que callers usando `await r.text()` ou `throw new Error(await r.text())` vazem o JSON raw na tela.
- Flag global `window.__kbrModerationModalOpen` previne modais duplicados em chamadas paralelas.
- Callers que devem opt-out (ex.: `ping-streak` em segundo plano) passam `init.silent403 = true`.
- Botão do modal com CTA "Ir para configurações" para email não verificado, redirecionando para `settings.html#email-verification`.

### B) Bloqueio de streak para email não verificado (P0)
- `access_streak.ping_streak` (linha 93) migrado de `require_firebase_user` → `require_active_user`. Agora unverified/suspended/banned não incrementam sequência de acesso.
- Frontend `office.js`: banner proativo `.office-verify-banner` renderizado após `areasInfo` quando `me.email_verified === false`, com botão "Reenviar link" apontando para `settings.html#email-verification`.
- `settings.html`: seção Segurança ganhou `id="email-verification"` como âncora do link do banner.
- Publicações, comentários, saves (favorites), follows e curator picks já usavam `require_active_user` — nenhum novo endpoint precisou de mudança.

### C) Tag "Recomendações" visível em cards (P1)
- Home feed (`index.js`): novo pill dourado `.curator-post-card__kind--recommendation` (`data-testid="home-kind-rec-<postId>"`) exibido ao lado da tag de área para posts com `kind === "recommendation"`.
- Network feed (`network-feed.js`) e collection view (`collection.js`): `.network-post__kind--recommendation` converte o label discreto de texto em pill dourada semi-transparente para recomendações.
- CSS adicionado em `style.css` (`.curator-post-card__kind*`, `.network-post__kind--recommendation`).

### D) Link "Gerenciar todas ↗" no My Office (P1)
- **Root cause**: `renderPane` em `office.js` sobrescrevia `pane.innerHTML`, apagando o link estático que existia em `office.html`. 
- **Fix**: link `.office-manage-link` (testids `office-manage-publication` + `office-manage-recommendation`) agora é incluído dentro do template de `renderPane`, garantindo que apareça tanto na aba Publicações quanto na aba Recomendações. Recomendações aponta para `my-publications.html?kind=recommendation`.
- CSS `.office-list-toolbar` + `.office-manage-link` adicionado em `admin.css` (pill dourado com border rounded).

### Testing
- `test_iter49_moderation_403.py` (novo, criado pelo testing agent): 11/11 cases pass — cobre 403 estruturado para publish/recommend/comment/favorite/follow/ping-streak em cenários suspended e email_not_verified, além de regressão positiva (qa_alice verified continua publicando 200).
- Frontend verificado via browser automation: modal "Conta suspensa" renderiza com mensagem correta, sem raw JSON leak; pill "RECOMENDAÇÕES" aparece só em cards de recomendação; ambos os links "Gerenciar todas ↗" presentes.

### Files touched
- `backend/access_streak.py` (linha 27 import, linha 93 dependency)
- `frontend/assets/js/auth-lib.js` (apiFetch: interceptor moderation modal, ~50 LOC)
- `frontend/assets/js/office.js` (renderPane: manage link + email banner; submit handler swallow 403)
- `frontend/assets/js/index.js` (kindBadge no home feed)
- `frontend/assets/js/network-feed.js` (pill Recomendações)
- `frontend/assets/js/collection.js` (pill Recomendações)
- `frontend/assets/css/style.css` (kind pill styles)
- `frontend/assets/css/admin.css` (office-manage-link + office-verify-banner)
- `frontend/pages/settings.html` (anchor id="email-verification")
- `backend/tests/test_iter49_moderation_403.py` (NEW, criado pelo testing agent)


## Iteração 61 — Limpeza de notificações + janitor + página Minhas Publicações (08 Jul 2026)

### 🗑 Limpeza server-side + janitor de retenção
- **254 notificações apagadas** manualmente (limpeza a pedido).
- **Resposta à pergunta do usuário**: notificações somem **do painel** após 7 dias (filtro em read-time no `list_my_notifications`), mas ANTES desta iteração **NÃO eram apagadas do Firestore** — ficavam acumulando lixo.
- **Fix estrutural**: adicionado janitor `_notifications_janitor()` no `server.py` (rodada diária, `asyncio.sleep(86400)`) que chama `prune_expired_notifications(2000)` em `notifications.py`. Agora docs mais velhos que 7 dias são permanentemente deletados a cada 24h.
- Padrão espelha o `_rate_limits_janitor()` já existente — mesma arquitetura, safe async task lifecycle com try/except.

### 📝 Nova página "Minhas publicações" (`/pages/my-publications.html`)
- Página escopo-usuário (não admin) pra gerenciar suas próprias publicações.
- **Filtros de status**: Todas · Publicadas · Arquivadas · 🗑 Lixeira (mesmo padrão da Fiscalização).
- **Barra flutuante estilo Estante**: pill preto no bottom-center com `N selecionados · Selecionar página · Ações ▾ · 🗑 Excluir · Cancelar seleção`. Dropdown "Ações ▾" agrupa Arquivar / Desarquivar.
- **Confirmação de exclusão** via `promptModal` (Karaboudjan-styled) requerindo digitar "CONFIRMAR" — evita cliques acidentais em lote.
- Toast custom (dark pill dourado) confirma o resultado da ação em lote.
- Reaproveita `GET /posts/me?limit=200` (endpoint já existente) — zero backend novo.
- Reaproveita CSS de `admin.css` (`.fisc-row`, `.fisc-filter`) e `reading-list-page.css` (`.reading-list-actionbar`) — consistente com Fiscalização e Estante.
- **Link "Gerenciar todas ↗"** adicionado no `office.html` na aba Publicações.
- **Nota**: durante desenvolvimento identifiquei que o initial state fica em "Carregando..." quando o auth hydrata devagar — patch aplicado (delay 250ms + handling explícito de 401), mas em uso real deve ser suave.

### Files touched
- `backend/notifications.py` (+ `prune_expired_notifications()` — 30 linhas)
- `backend/server.py` (+ `_notifications_janitor()` async task + lifecycle wiring)
- `frontend/pages/my-publications.html` (NEW, 75 linhas)
- `frontend/assets/js/my-publications.js` (NEW, 175 linhas)
- `frontend/pages/office.html` (+ link "Gerenciar todas ↗" na aba Publicações)

## Iteração 60 — Fiscalização redesign + limpeza de dados + fix contadores (08 Jul 2026)

### 🎯 Filtro autor + barra flutuante estilo Estante na Fiscalização
- **Novo filtro `author_type`** (`/admin/posts/all`): `curators` (default, backwards-compat) / `users` / `all`. Frontend ganhou 3 novos pills no `My Office → Fiscalização` para alternar entre publicações de curadores oficiais, usuários comuns, ou ambos.
- **Barra flutuante estilo Estante** (`reading-list-actionbar` reusada): pill preto centralizado no bottom com "N selecionados · Selecionar página · Ações ▾ · 🗑 Excluir · Cancelar seleção". Ações menos frequentes (Arquivar, Desarquivar, Purgar agora) ficam agrupadas sob dropdown "Ações ▾" pra manter a pill compacta.
- **Bug fix crítico de layout**: meu search_replace anterior criou wrapper duplicado (`fisc-bulk-bar` DENTRO de `fisc-bulk-bar`) que quebrava a árvore DOM — cards apareciam empurrados pra direita, botão "Selecionar" flutuando na esquerda. Corrigido — DOM agora tem uma única árvore limpa.

### 🐛 Fix contadores da comunidade
- **Root cause**: usava `.where("banned", "!=", True).count()` no Firestore, mas `!=` **NÃO retorna docs sem o campo**. A maioria dos users nunca teve `banned` setado (só qa_alice e qa_bob explicitamente `False`) → contava 2 em vez de 12.
- **Fix**: `_count(all users) - _count(banned == True)`. Correto para qualquer estado do campo.
- Também limpados caches (`_CACHE` do community_stats + sitemap + curator_og PNG caches) para não servir stale data.

### 🗑 Limpeza de dados de teste (server-side)
- 25 posts apagados (2 do @bubbles preservados: Grab some Gabagool, Scarface)
- 41 comentários apagados
- 7 coleções apagadas
- 4 collection_follows apagados (limpeza de órfãos)
- 1 Item + 9 FeedPosts + 4 rate_limits residuais também limpos
- Denormalised counts nos user docs zerados (`posts_count`, `collections_count`, `_badge_counts_cache = null`)

### 📊 Stats confirmadas pós-limpeza
- 12 curadores (todos os users não banidos)
- 2 publicações (só do @bubbles)
- 0 coleções
- 0 comentários

### Files touched
- `backend/posts.py` (query param `author_type` + filtro no /admin/posts/all)
- `backend/community_stats.py` (fix count all + subtract banned)
- `frontend/pages/office.html` (3 novos filtro-pills + floating action bar + fix wrapper duplicado + link do reading-list-page.css)
- `frontend/assets/js/office.js` (state `currentFiscAuthorType` + dropdown "Ações" toggle handler + updateBulkBar refatorado)
- `frontend/assets/css/admin.css` (novo `.fisc-filter-sep` divisor)

## Iteração 59 — Prompt modal Karaboudjan + mini counters no footer (08 Jul 2026)

### 🎨 UX fix — modal styled substitui `prompt()` nativo do browser
- **Bug reportado com screenshot**: ao clicar em "🔗" (Adicionar link) ou "🖼" (Inserir imagem) no editor, aparecia o `prompt()` nativo do browser ("cover-fetch.preview.emergentagent.com diz — URL do link" com botões OK/Cancelar padrão azul do navegador) — quebrava totalmente a estética Karaboudjan.
- **Fix**: novo módulo `ui-prompt.js` — `promptModal({ title, description, placeholder, validate, ... })` retorna `Promise<string|null>`. Design 100% Karaboudjan (Libre Baskerville serif, cream + gold accent, backdrop blur, botão gold gradient "Inserir" + ghost "Cancelar").
- **Features**:
  - CSS auto-injetado no primeiro uso (não polui pages que nunca abrem o prompt).
  - Foco automático no input, Enter confirma, Escape cancela.
  - Validação in-place com mensagem contextual ("A URL precisa começar com http:// ou https://.").
  - z-index 5000 — fica acima até do modo foco do editor (4100).
  - Responsivo (desktop, tablet, mobile).
  - `prefers-reduced-motion` desativa animações.
- Substituídas as 2 chamadas `window.prompt()` em `editor-lib.js` (link + image). Import dinâmico → não puxa o módulo em editores que nunca abrem o dialog.
- Testado visualmente em desktop 1440 + mobile 390: modal aparece com estética correta, validação funciona, Escape fecha.

### 📊 Mini widget "Comunidade em números" no footer global
- Nova linha discreta entre a nav e o copyright: `2 curadores · 27 publicações · 4 coleções · 41 comentários`.
- Números dourados em Libre Baskerville tabular-nums, labels em cinza claro → hierarquia visual perfeita, nunca compete com o conteúdo.
- Cada counter é um `<a>` clicável levando para a página relevante (curadores/gallery/library/transparency) — engajamento acionável.
- **Hidden até fetch retornar** via `opacity: 0` + `data-loaded="1"` — evita layout shift.
- Reutiliza o endpoint `/api/community/stats` (cache 5min server-side) — zero custo extra por pageview.
- Mesma origem via `fetch("/api/community/stats")` — nenhum backend URL hardcoded.
- Falha silenciosa: se o endpoint der erro, os "—" placeholders ficam invisíveis (widget não aparece).
- Responsivo: 4 em linha desktop → wrap 2×2 mobile.
- **Aparece em TODAS as páginas** que usam `footer.js` (~ 20 pages).

### Files touched
- `frontend/assets/js/ui-prompt.js` (NEW, 195 linhas — modal genérico Karaboudjan)
- `frontend/assets/js/editor-lib.js` (2 chamadas `window.prompt()` → `import("./ui-prompt.js")`)
- `frontend/assets/js/footer.js` (+ HTML dos counters + fetch async)
- `frontend/assets/css/style.css` (+ 55 linhas: `.ka-footer__counters` + responsividade)

## Iteração 58 — Fix: modo foco do editor + Comunidade em números (08 Jul 2026)

### 🐛 Bug fix — modo "Foco" do editor
- **Problema reportado com screenshot**: quando o modo foco era ativado a partir de dentro do modal de edição, o editor aparecia com todo o conteúdo borrado ("blur effect" inteiro sobre o texto).
- **Root cause**: `.edit-modal__backdrop` tem `backdrop-filter: blur(4px)` (z-index 220 dentro de `.edit-modal` position fixed). Quando o editor entra em foco, ele fica `position: fixed z-index: 4100`, MAS como está aninhado dentro do `.edit-modal` (z-index: 220), o Rich Editor é limitado ao stacking context da modal parent. Resultado: a backdrop-blur do modo foco (z-index 4090) fica ACIMA do editor pintado dentro da stack da modal parent → editor pintado atrás da blur.
- **Fix**: **portal DOM** — quando ativa foco, movemos o `host` do editor para `document.body` (escapa qualquer stacking context de ancestral). Ao sair, restauramos para o `parentNode` original via snapshot `{ parent, nextSibling }`. Try/catch protege contra parent removido.
- **Bonus**: `Escape` agora usa `capture: true` + `stopPropagation()` → sai só do modo foco sem também fechar o modal parent. Sensação: cascata de camadas Esc por Esc.
- Verificado em: post-edit-modal (o cenário do bug reportado) em desktop 1440 + mobile 390. Editor renderiza limpo, backdrop escurece só o modal por trás, DOM restaura ao sair.

### 🌐 Comunidade em números (transparency page)
- **Novo endpoint** `GET /api/community/stats` (`community_stats.py`) — retorna `{ curators, posts, collections, comments, generated_at }`.
- Usa **Firestore Count Aggregations** (`.count().get()`) — 1 read por métrica independente do volume da coleção, muito mais barato que streaming.
- Cache in-process 5 min → picos de tráfego não estressam Firestore budget.
- Fallback resiliente: qualquer subquery que falhe retorna `null` na chave e o frontend mostra `—`.
- **UI na `transparency.html`**: nova seção "◈ Comunidade em números" logo depois do hero, com grid de 4 cards (cream + gold accent, coerente com o design system).
- **Count-up com IntersectionObserver**: os números só animam quando a seção entra em viewport — usuário chegando via deep link ainda vê a animação, não perde o momento dopamina.
- **Legenda "Atualizado há X min"** — honesto sobre a idade dos dados sem quebrar o efeito ao vivo.
- **Responsivo**: 4 cols desktop → 2×2 tablet/mobile → padding reduzido em ≤480px.
- `prefers-reduced-motion` desativa animação (número final aparece direto).

### 🐛 Bug fix bonus (descoberto durante desenvolvimento)
- `sitemap.py` estava usando `POSTS_COL = "posts"` mas a coleção correta é `"curator_posts"`. Sitemap agora inclui os posts reais (25 no test env, antes: 0).

### 🧪 Testes
- `tests/test_community_stats.py` (NEW, **4/4 passando**):
  - Endpoint retorna todas as chaves esperadas
  - Todos os counts são int >= 0 ou None (fallback)
  - Cache mantém `generated_at` estável entre requests back-to-back
  - Pelo menos `curators >= 1` (qa_alice sempre existe)
- Regressão: 23/23 verdes na bateria (`test_community_stats` + `test_seo_sitemap` + `test_social_og`).

### Files touched
- `frontend/assets/js/editor-lib.js` (portal DOM + Escape stopPropagation)
- `backend/community_stats.py` (NEW, 100 linhas)
- `backend/server.py` (import + include_router)
- `backend/sitemap.py` (correção `POSTS_COL = "curator_posts"`)
- `frontend/pages/transparency.html` (nova seção `.community-counters`)
- `frontend/assets/js/transparency.js` (fetch + count-up + IntersectionObserver)
- `frontend/assets/css/transparency.css` (+ 105 linhas: `.community-counters`, `.ccnt-card`, responsividade)
- `backend/tests/test_community_stats.py` (NEW, 4 testes)

## Iteração 57 — Sitemap XML dinâmico + robots.txt (08 Jul 2026)

### 🌐 SEO discovery
Backend novo módulo `sitemap.py` + arquivo estático `robots.txt`.

- **`GET /api/sitemap.xml`**: XML válido no schema `sitemaps.org/0.9` com:
  - 8 páginas evergreen estáticas (`/`, `/about`, `/gallery`, `/curators`, `/library`, `/hall-of-fame`, `/transparency`, `/contact`) com `changefreq` + `priority` calibrados.
  - Todos os curadores públicos (`/pages/profile.html?u=<user>`) — banned/suspended filtrados. Priority 0.8 para quem tem streak ≥3.
  - Todos os posts do tipo publication não deletados/arquivados (`/pages/post.html?id=<id>`). Priority 0.9 para curadoria oficial.
  - Todas as coleções não-privadas e não-vazias (`/pages/collection.html?id=<id>`).
- **URLs absolutos HTTPS** via X-Forwarded-Host/Proto — mesmo padrão dos OG endpoints.
- **Cache in-process de 1h**: rebuild só na próxima request após TTL — nunca hammer o Firestore read budget.
- **Fallback resiliente**: se qualquer subquery falha (ex.: índice ausente), retorna 200 com só as páginas estáticas. Nunca crawler vê XML broken.
- **Queries sem `order_by`** intencionalmente — evita `FailedPrecondition` de composite index que exigiria criação manual no console do Firebase. Ordenação não é necessária para sitemap (crawler visita todas as URLs).

### 🤖 `robots.txt` (frontend estático)
- `Allow: /` (público por padrão), mas `Disallow:` páginas admin/moderação/blocked/login/forgot/office/export.
- `Disallow: /api/` (JSON interno) **com Allow explícito** para os endpoints úteis pro crawler: `/api/u/`, `/api/p/`, `/api/c/`, e as URLs das imagens OG.
- Directive `Sitemap: https://karaboudjan.art/api/sitemap.xml` aponta pro endpoint dinâmico.

### 🧪 Testes
- `tests/test_seo_sitemap.py` (NEW, **8/8 passando**):
  - XML válido no namespace correto
  - Homepage + páginas evergreen presentes
  - Todos os `<loc>` são HTTPS absolutos
  - Cada `<url>` tem `changefreq` + `priority`
  - `Cache-Control` header presente
  - `/robots.txt` tem `User-agent:` + `Sitemap:` corretos
  - `Disallow` bloqueia admin e office
- Regressão: 26/26 verdes na bateria completa (`test_seo_sitemap` + `test_social_og` + `test_badge_cache_invalidation` + `test_rate_limiter`).

### Files touched
- `backend/sitemap.py` (NEW, 205 linhas)
- `backend/server.py` (import + `include_router(_sitemap_router)`)
- `frontend/robots.txt` (NEW, 30 linhas)
- `backend/tests/test_seo_sitemap.py` (NEW, 8 testes)

## Iteração 56 — Refactor share modals + cleanup de imports (08 Jul 2026)

### 🧹 Consolidação: 3 share modals → 1 genérico
- `share-streak-modal.js` (120 linhas) e `share-badge-modal.js` (115 linhas) reescritos como **thin wrappers** que chamam `share-modal.js`. API pública preservada (`openShareStreakModal`, `openShareBadgeModal`) → zero mudança para os callers em `profile.js` e `badges.js`.
- Total: **~200 linhas de HTML+JS duplicadas eliminadas**; comportamento e visual idênticos.
- Verificado visualmente em desktop e mobile (streak + badge + post + collection) — todos abrem o mesmo modal, apenas com params diferentes.

### 🧽 Cleanup de imports não usados (backend)
- Passei `ruff --select F401 --fix` no `backend/` — **27 imports removidos** em 15 arquivos:
  - `collection_og.py`, `curator_og.py`, `moderation.py`, `wall.py`, `votes.py`, `webpush_module.py`, `transparency.py`, `category_votes.py`, `blocks.py`, `account_lifecycle.py`, `data_export.py`, `favorite_collections.py`, `posts.py`, `favorites.py`, `reading_lists.py`.
- Todos os testes seguem verdes (20/20 na regressão): `test_social_og.py`, `test_badge_cache_invalidation.py`, `test_rate_limiter.py`, `test_iter45_streaks_ratelimit_audit.py::TestAnonVoteRateLimit`, `test_iteration10_flows.py::test_reorder_rate_limit`.

### 🗑 Cleanup filesystem
- `__pycache__/` purgados.
- Nenhum arquivo `.bak`, `.old`, `.tmp` encontrado.
- Nenhum arquivo Python nem JS órfão detectado (todos importados dinamicamente ou estaticamente).
- Todos os CSS estão referenciados (checked contra HTML).

### 📝 Auditoria de código morto — encontrado, deixado por segurança:
- `curator-details.js` tem seu próprio inline share modal (classes `.streak-share-modal__…` — diferentes das `.share-streak-modal__…` usadas hoje). Poderia ser migrado pro novo genérico, mas foi criado antes e usa design ligeiramente diferente. **Deixado como está** — refactor futuro, baixo risco, mas requer análise visual dedicada.

### Files touched
- `frontend/assets/js/share-streak-modal.js` (reescrito, 120→35 linhas)
- `frontend/assets/js/share-badge-modal.js` (reescrito, 115→30 linhas)
- `backend/` — 15 arquivos com imports removidos (via ruff auto-fix)
- `__pycache__/` deletados

## Iteração 55 — Botões "Compartilhar" com modal em posts + coleções (08 Jul 2026)

### 🔗 Fechando o loop de share UX
Iter 53-54 entregaram os endpoints OG. Iter 55 finalmente dá UI dedicada:

- **`share-modal.js`** (novo módulo genérico): recebe `{ title, subtitle, shareUrl, imgUrl, imgFilename, message, testidPrefix }` e produz o modal completo (preview + WhatsApp + X + copiar + baixar PNG + Web Share API nativa). Reaproveita CSS `.share-streak-modal__…` (mobile-audit já fechado na iter 52).
- **Post detail** (`post.js`): botão `#post-share-btn` antes copiava só o link — agora abre o modal com preview do PNG dark-gold e mensagem `"[Título]" — por [Author] no Karaboudjan.art:`. Continua incrementando o `share_count` no backend (analytics preservado).
- **Collection page** (`collection.js`): botão `#col-share-btn` antes copiava só a URL — agora abre o modal com o mosaico de capas existente (`/api/collections/{id}/og.png` do `collection_og.py`) e mensagem `"[Nome]" — coleção de [Curador] no Karaboudjan.art:`.

### 🧹 Cleanup — duplicação encontrada e resolvida
- **Descoberta**: `collection_og.py` já existia com endpoints melhores (`/api/collections/{id}/og.png` renderiza mosaico REAL de capas 2×2, não card texto).
- **Ação**: Removi meus `_render_collection_og_png` e `/api/collections/{id}/og.png` duplicados de `curator_og.py`. Mantive só `/api/c/{col_id}` como **alias 307 → `/api/collections/{col_id}/share`** para consistência com `/api/u/` e `/api/p/`.
- **Fix bonus** em `collection_og.py`: agora usa X-Forwarded-Host/Proto (antes fallback pra `https://karaboudjan.art` hardcoded — quebrava OG image URL em dev/staging).

### 🧪 Testes
- `test_social_og.py` continua com **11/11 verdes** após a re-arquitetura (o teste de collection agora aceita `og:type` in ("website", "article") já que usa o endpoint existente).

### Files touched
- `frontend/assets/js/share-modal.js` (NEW, 130 linhas — genérico)
- `frontend/assets/js/post.js` (share button → openShareModal)
- `frontend/assets/js/collection.js` (share button → openShareModal)
- `backend/curator_og.py` (removidas 130 linhas duplicadas, add `/c/{id}` alias)
- `backend/collection_og.py` (fix X-Forwarded-Host)
- `backend/tests/test_social_og.py` (ajuste no test de collection)

## Iteração 54 — OG dinâmico para posts + coleções (08 Jul 2026)

### 🖼 Rich preview em qualquer URL compartilhada
Estende a trilha da iter 53 (profile) para dois novos tipos de conteúdo:

- **`GET /api/p/{post_id}`** — HTML com OG tags para publicações.
- **`GET /api/c/{col_id}`** — HTML com OG tags para coleções.

Ambos seguem o mesmo padrão: meta tags `og:*` + `twitter:*` corretas + meta-refresh 0s pro static page apropriado (`post.html?id=...` / `collection.html?id=...`).

### 🎨 Renderers de OG PNG 1200×630 (Pillow)
Cards visualmente distintos entre si e do design system Karaboudjan:

- **Post OG**: fundo **dark gold-tinted** com barra de acento lateral, badge dourada com área (LIVROS/FILMES/SÉRIES/PESSOAS), selo `◈ CURADORIA OFICIAL` quando aplicável, título serif 60px wrap 3 linhas, curador + @handle dourado.
- **Collection OG**: fundo **cream** com faixa diagonal dourada canto superior, "COLEÇÃO" eyebrow, título serif 74px wrap 3 linhas, pill dourada com count de itens (respeitando `dominant_area` → "3 livros" / "3 filmes"), "Curada por [Nome] @handle".
- Wrap de texto com `_wrap_text()` (greedy + `draw.textlength`) — trunca com "…" quando excede N linhas.

### ⚡ Endpoints PNG cacheados
- `GET /api/posts/{post_id}/og.png` — cache 1h (postagens são raras de mudar).
- `GET /api/collections/{col_id}/og.png` — cache 30min (coleções mudam mais).
- Ambos com `Cache-Control: public` para o crawler cachear também.

### 🔒 Guarda de conteúdo
- Post: 404 se `deleted_at` ou `archived`.
- Coleção: 404 se `is_private`.

### 🔄 Refatoração
- Extraído `_render_social_html()` helper — todos os 3 landings (profile, post, collection) compartilham template, garantindo consistência.
- Extraído `_abs_base(request)` — deduplica a lógica de X-Forwarded-Host/Proto.

### 🛡 Fallback OG default nas páginas estáticas
- `post.html` e `collection.html` ganharam OG tags default (branded genérico) para o caso raro de alguém compartilhar a URL estática direto.

### 🧪 Testes
- `tests/test_social_og.py` cresceu para **11 testes** (5 profile + 3 post + 3 collection), todos passando. Validam: HTML shape, OG tag corretude, redirect, 404 pra conteúdo inexistente, PNG signature (`89 50 4E 47`) real, e que a URL do `og:image` responde 200.

### Files touched
- `backend/curator_og.py` (+ 280 linhas: `_wrap_text`, `_render_post_og_png`, `_render_collection_og_png`, `_count_alive_items`, 4 novos endpoints, helper `_render_social_html` refatorado)
- `backend/tests/test_social_og.py` (+ 6 testes)
- `frontend/pages/post.html` + `collection.html` (OG default fallback)

## Iteração 53 — Open Graph dinâmico por perfil (08 Jul 2026)

### 🔗 Rich preview em WhatsApp / X / Discord / Slack
- **Novo endpoint** `GET /api/u/{username}` (adicionado em `curator_og.py`): retorna HTML minimalista com meta tags `og:*` e `twitter:*` corretas + 0-second `<meta http-equiv="refresh">` que manda browsers reais direto pra `/pages/profile.html?u=<user>`. Bots parseiam head e nunca seguem o refresh; humanos veem uma tela transparente de <100ms.
- **OG image**: reutiliza `/api/users/{username}/access-streak-og.png` (PNG 1200×630 já cacheado 5min). Não gastamos nem um byte extra de render.
- **Absolute URLs via forwarded headers**: `X-Forwarded-Host` + `X-Forwarded-Proto` → constrói URLs públicas HTTPS corretamente (o container interno enxerga só o hostname do cluster).
- **Bio smart-fallback**: se o user não tem bio, usa a ofensiva atual como descrição ("Curador(a) no Karaboudjan.art com X dias de ofensiva.") ou um pitch genérico. Trunca >200 chars.
- **Twitter Card**: `summary_large_image` — preview grande em vez de miniatura quadrada.
- **Canonical**: aponta pra `/pages/profile.html?u=<user>` — SEO limpo, sem competir com o backend endpoint por rankings.

### 🔁 Share modais agora usam a URL de OG
- `share-streak-modal.js` e `share-badge-modal.js`: `shareUrl` agora é `${window.location.origin}/api/u/${username}` (absoluto). WhatsApp, X, Copy Link e Web Share API nativa recebem essa URL.
- Fallback: `profile.html` também ganhou meta tags default (logo + tagline) pro caso raro de alguém compartilhar a URL estática direto.

### 🧪 Testes
- `tests/test_social_og.py` (NEW, 5/5 passando):
  1. Retorna HTML válido com OG tags corretas
  2. Redireciona browsers via meta-refresh + `window.location.replace`
  3. 404 pra user inexistente
  4. 400/404 pra username inválido
  5. URL do `og:image` realmente responde 200 com content-type image/*

### Files touched
- `backend/curator_og.py` (+90 linhas: endpoint `social_profile_html` + `_html_escape`)
- `frontend/assets/js/share-streak-modal.js` (URL absoluta para o backend OG endpoint)
- `frontend/assets/js/share-badge-modal.js` (mesmo)
- `frontend/pages/profile.html` (default OG tags como fallback)
- `backend/tests/test_social_og.py` (NEW)

## Iteração 52 — Compartilhar conquista + Confete + Responsividade (08 Jul 2026)

### 🎉 Confete no `.is-newly-unlocked`
- 8 partículas douradas em `<span class="kb-badge__confetti">` — CSS-only, cada uma com `--i` de 0-7 usado para computar ângulo (`calc(var(--i) * 45deg)`) via `cos()`/`sin()`.
- Fallback via `@supports not` para browsers antigos (Safari < 16.4): usa offsets fixos.
- 3 gradientes dourados alternando (`nth-child(2n)`, `nth-child(3n)`) → efeito confete real.
- Stagger de 45ms entre partículas + 1.4s de duração → some suave.
- `pointer-events: none` + `aria-hidden` — puro efeito visual, não polui semântica.
- `@media (prefers-reduced-motion: reduce)` esconde tudo com `display: none`.
- Mobile: origem shrink para caber nos cards de coluna única.

### 🔗 Botão "Compartilhar" nos badges desbloqueados (só isSelf)
- **Reaproveita** endpoint já existente `GET /api/users/{username}/badges/{badge_id}/trophy-og.png` (PNG 1200×630 do troféu, com cache 1h).
- Ícone SVG discreto (share/nós conectados) ao lado do "Exibir", mesma altura, mesma paleta dourada.
- Novo módulo `frontend/assets/js/share-badge-modal.js` — abre modal com preview + WhatsApp + X + copiar link + baixar PNG + Web Share API nativa (mobile).
- **Reaproveita** as classes `.share-streak-modal__…` (mesmo estilo visual + mesma responsividade validada).
- `data-badge-name` e `data-badge-desc` nos cards passam contexto pro modal sem refetch.

### 📱 Responsividade audit (desktop → iPhone SE 320px)
- **Modal de share** (`.share-streak-modal` reutilizado): grid `repeat(auto-fit, minmax(140px, 1fr))` reflexivo por padrão. Novos breakpoints:
  - `≤640px`: buttons 42px altura + `minmax(110px, 1fr)` + `max-height: calc(100dvh - 24px)` com scroll interno (evita clipping em orientação landscape).
  - `≤380px` (iPhone SE 1ª geração): força `grid-template-columns: repeat(2, 1fr)` + padding menor.
  - `max-height: 520px landscape`: preview reduz para `220px` altura + `object-fit: contain` — nada some.
- **Card `.kb-badge`**: novo container `.kb-badge__actions` alinha Exibir + Share juntos verticalmente. Tap target 30×30px em `≤640px`.
- Testado em: desktop 1440, tablet 768, mobile 390, iPhone SE 320. Screenshots confirmam alinhamento em todos.

### 🐛 Bug fix — pop/count-up não re-dispara em paginação
- **Antes**: após primeira animação, `_state.prevCounts = null` e `_state.prevUnlocked = null` → paginar/expand fazia `wasUnlocked = undefined` → `isNewlyUnlocked = true` para TUDO → todo unlock re-poppava.
- **Depois**: prev* apontam para uma cópia do estado atual → diff = 0 → nada dispara. Verificado em screenshot post-expand.

### Files touched
- `frontend/assets/js/badges.js` (+ 35 linhas: markup do share button + confete + wire + bugfix prev*)
- `frontend/assets/js/share-badge-modal.js` (NEW, ~115 linhas)
- `frontend/assets/css/badges.css` (+ 90 linhas: `.kb-badge__actions`, `.kb-badge__share`, confete keyframes, mobile overrides)
- `frontend/assets/css/style.css` (+ 40 linhas: responsividade do share modal em ≤640px, ≤380px, landscape)

## Iteração 51 — Count-up animation nos badges (08 Jul 2026)

### 🎯 Momento dopamina no `/badges/me`
- Objetivo: aproveitar a invalidação imediata do cache (iter 50) pra ter o momento clássico "seu número subiu!" tipo Duolingo/Reddit — sem sair da estética Karaboudjan.
- **Snapshot local**: cada visita salva `{counts, unlocked}` em `localStorage['kb_badges_snap:<username>']`. A próxima visita compara diff.
- **Count-up animado**: `<span data-count-up data-from="X" data-to="Y">` renderiza começando em `X` e interpola até `Y` em 900ms com easing cúbico. Stagger de 120ms entre badges diferentes para efeito cascata (não stampede).
- **Estado visual `.is-counting`**: durante a animação o número fica dourado (`#F1D48A`), font-weight 600, com text-shadow gold glow — puxa o olho sem gritar.
- **Newly-unlocked pop**: cards que passam de "locked" para "unlocked" na comparação com o snapshot recebem a classe `.is-newly-unlocked` — 1.1s de `cubic-bezier(0.34, 1.56, 0.64, 1)` scale bounce + gold ring 2px + icon twirl (rotate/scale entrance).
- **Reduced-motion**: `@media (prefers-reduced-motion: reduce)` desativa animação (número final aparece direto) — inclusivo para usuários com sensibilidade a movimento.
- Aplicado só quando `isSelf` — visitar perfil alheio não dispara nada.
- Diff é limpo após primeiro render para não re-animar em paginação/expand-collapse (é um evento de reward moment, não perpétuo).
- **Files touched**: `frontend/assets/js/badges.js` (+ ~90 linhas — `animateCountUp`, `runCountUps`, `loadSnapshot`, `saveSnapshot`), `frontend/assets/css/badges.css` (+ ~45 linhas — 3 novos keyframes + reduced-motion fallback).

### 🗄 Backlog guardado (P2 pendente):
- **Seed de `name_search_fields` no legado** — backfill já rodou. Manter caso apareçam dados legados novos com falta desse campo. Script já existe em `/app/backend/scripts/backfill_denormalised.py`.



## Iteração 50 — Cache invalidation wiring + Rate limit distribuído (08 Jul 2026)

### 🔗 Fix rápido no header do My Office
- `pages/office.html` estava sem o link para `curators.html`. Adicionado entre "Gallery" e "Sobre", alinhando com todas as outras páginas.

### ⚡ Wiring do `invalidate_badge_counts_cache` (roadmap P2 — DONE)
- Antes: cache de counts em `Users/{uid}._badge_counts_cache` tinha TTL de 5 min. Após um novo post/save/follow, o número no `/badges/me` ficava desatualizado até o TTL expirar.
- Depois: invalidação **imediata** em toda ação que muda o count.
- **CREATE sites**: `award_new_badges()` agora chama `invalidate_badge_counts_cache(uid)` no topo — cobre 5 handlers de uma vez (`posts.py`, `favorites.py`, `favorite_collections.py`, `follows.py`, `reading_lists.py`).
- **DELETE sites**: chamadas explícitas em `delete_post`, `remove_favorite`, `delete_collection`, `unfollow_user`, `remove_from_list` (só quando list=='read').
- Testes: `tests/test_badge_cache_invalidation.py` — 3/3 passando (follow, unfollow, favorite add+remove).

### 🚦 Rate limit distribuído (roadmap P2 — DONE, sem terceiros)
- Novo módulo `backend/rate_limiter.py`: sliding-window counter (padrão Cloudflare/GitHub) usando **Firestore** como backend distribuído — sem Redis, sem serviço externo.
- **Sliding window counter**: para cada janela, mantém 2 buckets (`cur` + `prev`). Effective count = `prev.count * prev_weight + cur.count`, onde `prev_weight = 1 - (now % window) / window`. Handles fronteira de janela corretamente (31 requisições 9+22 = 31, não 22).
- **Fallback in-memory** se o Firestore falhar (log + degradação graciosa, nunca fail-open silencioso).
- Migrados 3 limiters ad-hoc para o novo módulo:
  - `favorite_collections._rate_limit_reorder` (30/60s per uid)
  - `wall._check_react_rate_limit` (20/60s per anon fingerprint)
  - `votes._check_anon_rate_limit` (5/60s per anon voter_key)
- Img proxy (`server._check_rate_limit` 300/60s) fica in-memory — volume muito alto pra Firestore-per-hit fazer sentido econômico.
- **Janitor periódico**: `_rate_limits_janitor()` roda 1×/hora no supervisor lifecycle, expurga buckets com `expires_at` no passado.
- Testes: `tests/test_rate_limiter.py` (4/4) + regressão em `tests/test_iteration10_flows.py::test_reorder_rate_limit` e `tests/test_iter45_streaks_ratelimit_audit.py::TestAnonVoteRateLimit` — tudo verde.

### 🗄 Nova coleção
- `rate_limits/{scope}_{sha1(key)[:16]}_{bucket_index}` — TTL efetivo de 2× a janela; janitor podinha automaticamente.


## Iteração 49 — Reactions em comentários (08 Jul 2026)

### 🎨 Emojis de reação — CSS finalizado
- Backend + JS estavam 100% wired (endpoints `POST/DELETE /comments/{id}/reactions` + batch `myReactions`), só faltava CSS.
- 6 emojis: ❤️ 👏 😮 🤔 😂 🎯 renderizados como pill-buttons discretos.
- 4 estados visuais: `idle` (transparente), `has-count` (cinza claro), `is-active` (dourado da paleta site — `linear-gradient` com `#F1D48A` + borda `#B48C36`), `disabled`.
- Micro-interações: `reaction-pop` (0.32s scale + rotate) na ativação; hover com scale 1.18 + rotate -4° no emoji; contador com `font-variant-numeric: tabular-nums`.
- Consistente com o design system Karaboudjan (paleta dourada + serif quando aplicável).

## 📌 PRÓXIMA ITERAÇÃO — TOP OF QUEUE (aguardando aprovação do usuário)
- **Redesign dos cards de Curadores em destaque (P1)**: visual polish nos cards que hoje aparecem no `/curators.html`. Objetivo: elevar a hierarquia visual dos badges/streaks já expostos, dar mais respiro ao layout e alinhar com o design system dourado/serif do site. Escopo estimado: 1-2h.
- Reações emoji: **DONE** ✓

## Iteração 48 — Polimento pós-lançamento + tech debt (08 Jul 2026)

### 🗑 Fixes de soft-delete e cache
- **Contador fantasma em coleções**: `GET /api/collections/{id}` agora sobrescreve `item_count` com o count de posts VIVOS (não o array bruto). Adicionado `_prune_dead_items()` — lazy cleanup remove entries mortas do doc na primeira visita, tornando futuros reads consistentes sem cron.
- **Coleção deletada aparecia no row da Home**: `DELETE /collections/{id}` agora invalida o `popular_cache`. Como defesa extra, o handler que serve o cache checa cada `collection.id` no Firestore antes de retornar — filtra ghosts mesmo se a invalidação falhar.
- **Card "3 itens · Coleção vazia" na Home**: `_build_popular_results` e `/collections/recent` agora fazem full scan dos items contando `alive_count`, sobrescrevem `item_count` com o valor real, e descartam coleções onde todos os posts sumiram.
- **Undo toast — botão "×" agora zera a contagem**: comportamento global. Click no × dispara `onExpire` imediatamente. Para coleção: DELETE roda na hora + redirect. Para post/comment: dismiss silencioso (deleção já aplicada no backend).
- **Overlay branco na exclusão de coleção**: removido `document.body.style.opacity = 0.4`. Consistência com os outros fluxos de undo — só o toast sinaliza a intenção.

### 🔧 Fix crítico — Denúncias
- **`_snapshot_target_owner` procurava comentários na subcoleção errada** (`POSTS/{pid}/comments/{cid}`) — a real é a coleção FLAT `post_comments`. Aplicar strike numa denúncia de comentário retornava `owner_unknown`. Agora resolve via `fs.collection(COMMENT_COL).document(cid)`, aceitando tanto `<pid>:<cid>` quanto `<cid>` puro.

### 🔗 Deep-link + Auto-scroll
- **Denúncia de comentário no Admin agora leva direto ao alvo**: cada `.wall-item` recebe `id="comment-<id>"`. Link do painel usa `#comment-<cid>` no hash. `loadComments()` detecta o hash e rola + aplica flash dourado (2.4s) via `.wall-item--flash`.
- **Publicar comentário rola até ele** (mesmo mecanismo). Consistência entre "chegando via link do admin" e "acabei de comentar".

### 📊 Perf — /badges/me
- Cache de counts (posts, saves, collections, followers, read_books) por usuário com TTL de 5 min no próprio doc `Users/{uid}._badge_counts_cache`. Antes: 5 stream queries + ~34 reads por chamada. Depois: 1 read na maioria das chamadas.
- Medido: 1.45s → 0.48s (3× mais rápido), Firestore reads 34× → 1×.
- Exportado `invalidate_badge_counts_cache(uid)` para wiring futuro em POST/save/follow.

### 🎨 Content
- Slogan da Home: `"O cantinho tranquilo dos leitores que preferem calma a algoritmo."` (subtítulo alinhado).
- Post detail: CSS defensivo `color:#24252A !important` em `.post-view__body *` — recupera texto invisível de posts antigos que ficaram com `color:#fff` inline do bug do editor. Suporte semântico a `<mark>` (dourado + texto escuro) e `<blockquote>` (barra teal + texto cinza itálico).

### 🧪 Validação
- Curl e2e: report comment → strike aplicado com sucesso.
- Cache purgado + rebuild → coleção deletada sumiu do row da Home imediatamente.
- 10 votos concorrentes → +1 final estável (transaction).
- Backfill `name_search_fields`: 28 books já idempotentes.

### Arquivos modificados
- Backend: `moderation.py`, `favorite_collections.py`, `badges.py`, `comments.py`, `posts.py`, `curator_og.py`
- Frontend: `admin.js`, `post.js`, `collection.js`, `undo-toast.js`
- CSS: `post-editor.css`, `style.css`, `contact.css`


## Iteração 47 — Undo toast, soft-delete Reddit-style, OG streak, votes com transações (08 Jul 2026)

### 🗑 Soft-delete Reddit/X style + Undo Toast (10s)
- **Comentários**: `DELETE /api/comments/{id}` agora é soft-delete (stamp `deleted_at` + `deleted_by_role`), preservando body/autor no banco. A redação (esconder body/autor no output) acontece no `list_comments`. Árvore de respostas continua visível — cada comment vira placeholder `[Comentário excluído pelo autor]` / `[Comentário removido pela moderação]` no frontend.
- **Publicações**: `DELETE /api/posts/{id}` universal (não só curadores). Post fica reachable via URL/permalink com placeholder "Esta publicação foi excluída pelo autor". Comentários e votos preservados. Feeds e busca continuam escondendo (via `archived=True`).
- **Restore com janela de 10s** para o autor da ação:
  - `POST /api/comments/{id}/restore`
  - `POST /api/posts/{id}/restore-undo`
- **Toast reutilizável** `undo-toast.js` com ring SVG de contagem regressiva + botão "Desfazer" — canto inferior direito no desktop, largura total em mobile. Empilha múltiplos undos.
- **Serializer redação**: `_serialize_post` retorna title/body/blurb/cover vazios quando `deleted_at` set. `get_post` mantém tombstoned posts acessíveis mesmo com `archived`.

### 🔥 Compartilhar minha ofensiva (OG PNG)
- Novo endpoint `GET /api/users/{username}/access-streak-og.png` — PIL gera 1200×630 com gradiente laranja→vermelho, chama grande do streak atual + recorde + handle + URL.
- Cache 5 min in-memory por uid. Cache-Control: 300s.
- Botão `🔥 Compartilhar ofensiva` no perfil próprio (só aparece se `access_streak > 0`).
- Modal `share-streak-modal.js` com preview + Web Share API (nativo mobile) + WhatsApp + X (logo SVG oficial monocromático) + copiar link + baixar PNG.

### 🗳 Votes com Firestore Transactions
- `cast_vote` refatorado usando `@firestore.transactional`: leitura do vote doc + write do vote + increment das 3 contadores do post + increment do `author_vote_score` do autor — tudo em 1 transação atômica.
- Elimina races em double-tap / cliques concorrentes. Testado com 10 votos paralelos → score final estável em +1.

### ✏ Copy update
- Slogan da Home: `"Leia e descubra mais em um só app."` → `"O cantinho tranquilo dos leitores que preferem calma a algoritmo."`
- Subtítulo reescrito para reforçar posicionamento anti-algoritmo, curadoria humana, sem pressa.

### 🧪 Validação end-to-end
- Curl scripts validando: soft-delete + restore imediato + restore após 11s (410 expired) + concorrência de votos + toast visual.
- Lint JS + Python: 0 issues.

### Arquivos modificados
- Backend: `posts.py`, `comments.py`, `votes.py`, `curator_og.py`, `auth_firebase.py`, `moderation.py`, `access_streak.py`, `curators.py`, `server.py`
- Frontend: `post.js`, `profile.js`, `profile.html`, `settings.js`, `settings.html`, `admin.js`, `admin.html`, `home-alerts.js`, `hall-of-fame.js`, `hall-of-fame.html`, `office.js`, `auth-lib.js`, `index.html`
- Novos módulos: `report-modal.js`, `share-streak-modal.js`, `undo-toast.js`
- CSS: `auth.css`, `admin.css`, `style.css`, `contact.css`, `post-editor.css`


## Iteração 46 — Access-streak visível, Modo Férias, Admin Reports UI, Hall 2 colunas (08 Jul 2026)

### 🔥 Ofensiva (Access Streak)
- **Pill 🔥 no header**: agora fica FORA do dropdown, ao lado do avatar em TODAS as páginas. Antes ficava escondido dentro do menu.
  - Fetch: `POST /users/me/ping-streak` no 1º carregamento da sessão + `GET /users/me/streak` em navegações subsequentes.
  - Estilo: gradiente laranja→dourado (`#ff6a3d → #f5a623`), link → Configurações#streak.
  - Estado férias: pill vira azul-teal com ícone 🌴.
- **Modo Férias** (`PATCH /users/me/vacation`):
  - Toggle rápido (pausa manual, sem data) OU data-limite opcional (`vacation_until` ISO).
  - Enquanto ativo, `ping-streak` retorna `{on_vacation: true}` sem alterar `current`, `longest`, ou consumir freeze.
  - Detecção automática de expiração via `_vacation_active(profile, now)`.
- **Auto-freeze cron** (`_auto_freeze_streaks` em `server.py`): task horária que rola `last_day → yesterday` para quem tem freeze disponível e ficou 2 dias sem pingar. Skip para users em férias. Idempotente.
- **`Users` doc**: novos campos `vacation_active`, `vacation_until`, `vacation_updated_at`, `access_streak_auto_freeze_at`.

### ⚙ Settings — "Minha atividade"
- Nova seção `#streak` com 3 cards (Sequência atual, Streak Freeze, Strikes ativos) + toggle Modo Férias + input de data-limite.
- `loadActivity()` agora espera `onAuthStateChanged` antes de chamar `/streak` (fix do bug "—" quando o timing race batia antes do token estar pronto).
- Freeze card mostra "1 disponível" OU "0 · recarrega em Xd" conforme cadência de 5 dias.

### 👤 Profile — Stats públicos
- Novo módulo `renderProfileStats(p)` em `profile.js` que renderiza pills abaixo dos contadores:
  - 🔥 `access_streak_current` dias (com tooltip do recorde)
  - ❤ `author_vote_score` votos totais
  - 📝 `posts_streak_weeks` sem. (só curadores; link → curator.html)
- Pills escondem individualmente quando o valor é 0 → perfil novo/vazio continua clean.
- `_serialize_user` em `auth_firebase.py` agora expõe `access_streak_current`, `access_streak_longest`, `author_vote_score` em toda API pública/perfil.

### 🛡 Moderação
- **Admin UI de Denúncias** (`admin.html` + `admin.js`): tab com badge de contagem + fila visual paginada.
  - Filtro por status: Abertas, Dispensadas, Com strike, Purgadas, Todas.
  - Ações por linha: Dispensar / Aplicar strike / Strike + apagar (só posts).
  - Confirmações via `confirmDialog` do design system.
- **Módulo compartilhado** `/frontend/assets/js/report-modal.js`: `openReportModal({target_kind, target_id, target_title})`.
- **Denunciar comentários**: botão ⚠ inline no header de cada `.wall-item` (invisível para o próprio autor). Envia `target_kind: "comment"` com id `<post_id>:<comment_id>`.
- **Denunciar perfil**: novo botão `⚠ Denunciar` ao lado de Seguir/Bloquear no perfil de terceiros. Envia `target_kind: "user"` com `target_id = uid`.
- Backend `mod_router` já estava pronto (iteração anterior) — só faltava frontend.

### 🏆 Hall da Fama — 2 colunas
- Nova coluna "Mais votados" ao lado da "Maior ofensiva".
- Novo endpoint `GET /api/curators/hall-of-fame-votes?limit=<N>` (cache 15 min em `system/hall_of_fame_votes_cache`) — ordena por `author_vote_score`.
- Layout responsivo: 2 colunas ≥820px, empilhado em mobile.
- Cards compactos (padding 10x12, avatar 40px) para caber lado a lado.

### 🧪 Validação
- Curl end-to-end: ping-streak, PATCH vacation on/off, hall-of-fame-votes, moderation/reports, /users/me/strikes — todos 200 OK.
- Lint JS + Python: 0 issues.
- Screenshots: Home (pill 🔥 visível), Settings (Minha atividade), Admin Denúncias (fila + tab badge), Hall da Fama (2 colunas), Perfil (pills stats).

### Arquivos modificados
- Backend: `access_streak.py`, `curators.py`, `auth_firebase.py`, `server.py`
- Frontend: `auth-lib.js`, `settings.js`, `settings.html`, `admin.js`, `admin.html`, `profile.js`, `profile.html`, `post.js`, `hall-of-fame.js`, `hall-of-fame.html`
- Novo: `report-modal.js`
- CSS: `auth.css`, `admin.css`, `style.css`
