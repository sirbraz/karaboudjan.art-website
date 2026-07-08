# Karaboudjan.art — CHANGELOG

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
