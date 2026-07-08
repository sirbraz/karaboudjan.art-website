# Karaboudjan.art — CHANGELOG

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
