# SPEC

## §G GOAL
MCR (Chinese Official) mahjong web game. v0 = static site, no sign-up, 1 human vs 3 bots, adjustable difficulty. Current phase: multiplayer → Jackbox-style tables: host gets a 4-letter code + share link, friends join, no sign-up needed; bots fill empty & dropped seats. Optional accounts (email, Google, Apple) add basic friends.

## §C CONSTRAINTS
- pnpm workspace monorepo. `pnpm-workspace.yaml` → `apps/*`, `packages/*`.
- `packages/engine` (`@mahjong/engine`): pure TS. ⊥ DOM, ⊥ framework, ⊥ network, ⊥ browser/Node APIs. Portable → future Colyseus server + Capacitor apps.
- engine `exports` → `./src/index.ts`. ⊥ build step.
- engine tsconfig `lib` = `["ES2022"]` only. ⊥ `"DOM"`.
- engine deterministic. ∀ randomness via seedable PRNG. ⊥ `Math.random`, ⊥ `Date.now` in engine.
- `apps/web` (pkg `web`): Vite + Vue 3 + TS SPA. client-only, ⊥ SSR. DOM/CSS render, ⊥ canvas engine.
- `packages/bots` (`@mahjong/bots`): bot strategy + `timeoutAction`. pure TS like engine. runs in Web Worker (solo) & on server (online).
- `packages/protocol` (`@mahjong/protocol`): room codes + client/server message types. shared by web & server.
- `apps/server` (pkg `server`): Node + Colyseus 0.18 (`@colyseus/core`, `@colyseus/ws-transport`). authoritative: holds the only full `Match`. tables live in memory, mirrored to the DB (`live_tables`, ≤ 1 s behind) so a restart / deploy brings them back; no DB ⇒ memory only, restart ends open tables. esbuild → `dist/server.mjs` + `dist/migrate.mjs`.
- backend: Railway Postgres (app DB; Logto uses its own `logto` DB on the same instance) + self-hosted Logto (OIDC) as its own Railway service. decision record → `docs/backend.md`. ⊥ BaaS (Supabase/PocketBase/Neon rejected). server = only DB client; ⊥ browser → DB. Kysely + `pg`; migrations listed in code (`apps/server/src/db/migrations.ts`), applied by Railway pre-deploy `node migrate.mjs`. realtime = Colyseus only (online status via Colyseus Presence).
- accounts optional forever: ∀ modes (solo, multiplayer) playable w/o sign-in. sign-in = Logto hosted page: email + password (verified email), Google, Apple. friends need an account.
- Vitest for engine tests.
- engine src also typechecked by web's vue-tsc (`verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`) ∴ engine ! use `import type` for types, ⊥ `enum`, ⊥ `namespace`.
- scope now: multiplayer + optional accounts + friends + match history, stats & rankings. ⊥ seasons, ⊥ mobile shell.
- roadmap order (fixed): hardening → multiplayer (Colyseus) → accounts & friends → leaderboards (Railway Postgres + Logto) → Capacitor apps.
- leaderboards ! multiplayer only (server-authoritative results). ⊥ single-player / bot results on leaderboards. solo matches → signed-in player's own history & stats only (the browser holds the whole wall ∴ untrusted).
- rule sets: `mcr` (default), `hk` & `sg` playable; picker also lists Japanese Riichi & Taiwanese 16-tile as coming soon (disabled). switching rules → new match.
- hk: faan scoring, win ! ≥ 3 faan incl flowers, cap 13 (limit hands), half-spicy base table, discarder pays 2b / others b, self-draw each 2b. ⊥ re-seating, ⊥ dealer repeat, ⊥ heavenly/earthly hands. source: en.wikipedia.org/wiki/Hong_Kong_mahjong_scoring_rules.
- sg: 148 tiles (136 + 8 flowers/seasons + 4 animals 猫 鼠 鸡 蜈蚣 = bonus tiles 9–12, set aside & replaced like flowers). tai scoring, win ! ≥ 1 tai incl bonus-tile tai, cap 5 (limit hands score the cap). 1 tai: dragon pung, seat wind, prevailing wind, each animal, each own flower/season, little ping hu (ping hu shape held with bonus tiles), concealed self-draw, win on kong replacement / bonus replacement / robbing kong / last tile; +1: complete flower set, complete season set, all 4 animals; 2: all pungs, half flush, mixed terminals (adds to all pungs); 3: small three dragons (incl its dragon pungs); 4: ping hu (4 chows, pair ⊥ dragon/seat/prevailing wind, ⊥ bonus tiles, discard win ! two-sided wait, self-draw any wait ⊥ single wait after 4 melded chows), full flush, small four winds (⊥ half flush, + wind tai), seven pairs; limit: big three dragons, big four winds, thirteen wonders, nine gates, all honours, all terminals, all green, four kongs, four concealed pungs (! self-drawn). base b = 2^(tai−1) (0 tai pays as 1); discard win: shooter pays 4b (包铳); self-draw each 2b. bites (咬) paid at once by each other seat: cat+mouse 2, rooster+centipede 2, own flower+season (wedding) 2, all 4 animals +4, all 4 flowers 4, all 4 seasons 4, melded kong 2, concealed kong 4 (robbed promotion ⊥ bite); pair bites completed in the deal pay double; bites stand on a drawn hand. ⊥ re-seating, ⊥ dealer repeat, ⊥ heavenly/earthly, ⊥ bao, ⊥ dead wall, self-draw adds ⊥ tai. sources: sgmahjong.com/scoring.html, singaporemahjongclub.com/scoring-guide, mahjongpictureguide.com/pdf/Singaporean-Reference.pdf, mahjongpros.com official Singaporean rules; where they disagree (seven pairs on & 4, shooter pays default, mixed terminals 2) the family house rules the set was made for decide.
- house rules (`packages/engine/src/house.ts`, plan & research → `docs/house-rules.md`): closed option lists per rule set; defaults = the standard tables above. hk: kong faan (none | 1 each | melded 1 / concealed 2), min faan 3|1|0 (0 → chicken hand 鸡胡 wins), limit 13|10|8, curve half-spicy|full-spicy, payment half-shoot (半铳)|full-shoot (全铳: discarder pays 4b), flowers on|off (off → 136 tiles). mcr: min fan 8|4|0, flowers on|off; everything else official. sg: min tai 1|0|2|3 (0 → chicken hand, paid as 1 tai), limit 5|4|10, payment shooter (包铳, 4b)|split (discarder 2b, others b), seven pairs wins on|off, bites on|off, animals on|off (off → 144 tiles); flowers always on. `RuleConfig = {rules, house}`; each hand carries its house rules; `withHouse` changes them from the next hand. `normalizeHouseRules` is the only validator (storage, network, DB).
- terminology: zh strings & engine Chinese fan names carry `{t:term}` tokens resolved per player (和|胡, 点和|点炮|放炮|放铳, 荒庄|流局, 饼|筒, 条|索, 将|眼); display only, never a table setting. spoken win callout stays 胡.
- onboarding: mandatory full-screen flow, settings key `mahjong.settings.v2` (v1 dropped → everyone re-onboards once): language → rule set → house rules (optional, one question per page, skippable) → terminology (zh only) → defaults (easy bots, claim timer off, sound on) → profile (name + face) → solo | host | join | sign in. invite links wait for it. signed-in players' preferences sync via the social room (newer copy wins; an account with preferences skips onboarding).
- rules: MCR (Chinese Official, 81 fan). win ! ≥ 8 fan excl flower fan. no dead wall; replacement draws (flower, kong) from wall back end. wall empty → drawn hand, 0 payment.
- seating: official MCR re-seating at each prevailing-wind round boundary (pattern per rulebook, source cited in code). dealer rotates every hand, ⊥ dealer repeat.
- final discard (wall empty) → claimable only for win.
- v0 simplification: ⊥ false-win penalty (UI offers only legal actions).
- i18n: UI languages `en` & `zh-Hans`. tile faces stay traditional glyphs (萬 筒 條 東 發). engine holds fan names in both; ⊥ other UI strings in engine.
- engine = single source of truth for rules. web & bots ⊥ reimplement rules; call engine only. same reducer → future Colyseus server.
- future (not now): Capacitor iOS/Android (`@logto/capacitor`), seasons, ranked solo vs server-run bots.

## §I INTERFACES
- pkg: `@mahjong/engine` → `src/index.ts` re-exports all public symbols.
- api: `Suit` = `'characters'|'dots'|'bamboo'|'winds'|'dragons'|'flowers'`.
- api: `TileKind` = suited `{suit, rank: 1..9}` | wind `{suit:'winds', wind: 'E'|'S'|'W'|'N'}` | dragon `{suit:'dragons', dragon: 'red'|'green'|'white'}` | flower `{suit:'flowers', flower: 1..8}` (1–4 flowers, 5–8 seasons).
- api: `Tile` = `{ id: number, kind: TileKind }`. `id` unique per physical tile ∈ 0..143.
- api: `PLAYABLE_KINDS` → 34 kinds. `FLOWER_KINDS` → 8 kinds. `tileKey(kind)` → stable string key.
- api: `createWall(): Tile[]` → 144 tiles, fixed canonical order.
- api: `mulberry32(seed: number): () => number` → floats ∈ [0,1).
- api: `shuffle<T>(items: readonly T[], seed: number): T[]` → new array, input unmutated.
- cmd: root `pnpm dev` → `pnpm --filter web dev`.
- cmd: root `pnpm build` → `pnpm --filter web build` → `apps/web/dist`.
- cmd: root `pnpm test` → `pnpm -r test`. ! terminate (non-watch).
- cmd: root `pnpm typecheck` → `pnpm -r typecheck`.
- api: `Seat` = 0..3. `SeatWind` = `Wind`. `Meld` = `{ type: 'chow'|'pung'|'kong', tiles: Tile[], exposed: boolean, from?: Seat }`.
- api: `GameState` (hand-level): wall, hands, melds, discards, flowers, turn, phase, dealer, prevailingWind, seed, pending claims. JSON-serializable.
- api: `Action` = `draw` | `discard{tileId}` | `chow{tileIds}` | `pung` | `kong{tileIds?}` (exposed/concealed/promoted) | `win` | `pass`. each tagged w/ `seat`.
- api: `newHand({ seed, dealer, prevailingWind }): GameState` → shuffled, dealt (13 each, dealer 14), flowers replaced.
- api: `legalActions(state, seat): Action[]`. `applyAction(state, action): GameState` (throws on illegal).
- api: `replay(init, actions): GameState`.
- api: `viewFor(state, seat): PlayerView` → own concealed tiles; others' melds, discards, flowers, concealed counts; wall count only. once the hand has ended: every seat's concealed tiles & concealed kongs (post-hand summary).
- api: `decompose(tiles)` → standard (4 sets + pair) | seven pairs | thirteen orphans | knitted forms. `shanten(tiles, melds): number` (-1 = complete).
- api: `scoreHand(winCtx): { fans: {name, points, count}[], total, flowerPoints }`. `settle(winCtx, score): number[4]` point deltas.
- api: `RuleSet` = `'mcr'|'hk'|'sg'`. `GameState.rules`, `Match.rules`, `PlayerView.rules`. `scoreFor` / `meetsMinimumFor` / `settleFor` / `fansFor` / `fanDef` / `paymentFor` dispatch by rule set (exhaustive `switch`); hk fan ids prefixed `hk.`, sg `sg.`.
- api: sg bites: `GameState.bites?: Bite[]` (`{seat, kind, units, deltas}`), public in `PlayerView.bites`; `HandResult.bonus?` = per-seat bite sum (win or drawn); `handDeltas(result)` = win deltas + bonus = what `nextHand` adds. `createWall(flowers, animals)`, `hasAnimals(config)`.
- api: `Match` (16 hands, 4 prevailing winds × 4): `newMatch(seed, rules?, scores?)` (scores carried from an earlier match, default 0), `settledScores(match)` (totals incl ended-but-unrecorded hand), `nextHand(match, result)`, cumulative scores per player.
- api: `Match.seating` / `seatOf(match, player)` / `playerAt(match, seat)`: player ↔ table seat for current round. players 0..3 fixed identities; seats change per round.
- worker: `apps/web/src/bots/bot.worker.ts`. in `{ view: PlayerView, legal: Action[], level: 1..20, seed }` → out `{ action }`. `seed` = fresh random per decision (V71).
- ui: table (4 seats, discards, melds, flowers), own hand, claim prompts, win screen w/ fan breakdown, bot levels, new match; after last hand: Keep going (totals carried) | New match (scores reset). match saved to `localStorage`.
- bots: level 1..20 per bot; one strategy, level = % best / 2nd-best / random legal move (`LEVEL_ODDS`, table & measured strength in `docs/bot-levels.md`). old names → `LEGACY_LEVELS`. solo: settings `botLevels[3]` (Bot 1–3), `autoLevel` (default on). change applies from that bot's next move.
- ui: bot levels: `Lv n` under each bot's name; click a bot (solo; online: host) → card w/ slider ± & link to the levels explainer (solo play waits while open); Settings: all bots | each bot | auto-adjust switch; lobby: level per empty seat (host). solo final score: checkbox "Adjust difficulty automatically" + preview of the change, applied on Keep going / New match.
- ui: language toggle `en` ↔ `zh-Hans`, persisted; defaults from `navigator.language`.
- ui: fan reference page: all 81 fans, points, description, exclusions, both languages.
- ui: pause (top bar) in solo & online: bots & claim timer wait; claim countdown resumes where it stopped; moves ignored while paused.
- ui: claim timer (default 40 s: 20|40|60|120, or off) → auto-pass. keyboard play for every human action. tile animations & sound (toggle; respect `prefers-reduced-motion`).
- pwa: web app manifest + service worker; installable; plays offline after first load.
- deploy: `apps/web/Dockerfile` (repo-root context, Caddy serves `dist` on `$PORT`; build arg `VITE_SERVER_URL` = game server `wss://` URL, `PUBLIC_DOMAIN` = public web domain for invite links, passed to Vite as `VITE_PUBLIC_DOMAIN`). Railway service `web` configured manually in dashboard; ⊥ Config as Code, ⊥ IaC.
- deploy: `apps/server/Dockerfile` (repo-root context, `node server.mjs` on `$PORT`, `GET /health`; pre-deploy command `node migrate.mjs`). Railway service `server` configured manually, own public domain; `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
- deploy: Railway service `logto`: pinned official `svhd/logto:<version>` image, `DB_URL` → `logto` DB, `ENDPOINT` = `https://auth.<domain>`, `ADMIN_ENDPOINT` on its own restricted domain, `TRUST_PROXY_HEADER=1`. per environment: Logto SPA app (redirect `<web origin>/callback`, post sign-out `<web origin>`), API resource = `LOGTO_API_RESOURCE`, email+password w/ email verification (SMTP connector), Google & Apple connectors. Postgres backups on.
- feedback: top bar Feedback → modal {name, email?, message, screenshots?} → `POST /feedback` on the game server → SMTP mail to `yuanmingongling@gmail.com`, `juli@opsinsight.ai` (override: `FEEDBACK_TO`, comma-separated). attachments: `diagnostics.json` (user agent, screen, settings, profile, last 300 console lines + uncaught errors) · `game.json` (solo: full `Match` + this hand's `handLog`; online: player's snapshot ∌ token + server's full `Table.diagnostics()` incl `handLog`). · `screenshot-N.{png,jpg,webp}` (≤ 3, picked via file input or pasted into modal; browser sends PNG/JPEG/WebP ≤ 1.5 MB as is, else redraws as JPEG ≤ 2048 px long side, shrinking until ≤ 1.5 MB; server ! check type ∈ {png, jpeg, webp}, magic bytes, size; else 400, nothing sent). server env: `SMTP_HOST` (unset → 503), `SMTP_PORT` (587; 465 = TLS), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (default `SMTP_USER`). rate limit 5 / 10 min per IP, 50 / 10 min overall.
- cmd: root `pnpm dev:server` → server on :2567 (tsx watch); web dev defaults to `ws://<host>:2567`. `pnpm build:server` → `apps/server/dist/server.mjs`.
- auth: web `@logto/browser`, lazy `import()` only when a saved session exists (`logto:<appId>:idToken`) or the player clicks Sign in; redirect `<origin>/callback` → back to the page they were on. web build vars `VITE_LOGTO_ENDPOINT`, `VITE_LOGTO_APP_ID`, `VITE_LOGTO_RESOURCE` (unset → no account UI). server verifies access tokens (JWT) with `jose` against `${LOGTO_ENDPOINT}/oidc/jwks`, `iss = ${LOGTO_ENDPOINT}/oidc`, `aud = LOGTO_API_RESOURCE`; user id = `sub`. server env `DATABASE_URL`, `LOGTO_ENDPOINT`, `LOGTO_API_RESOURCE`; any unset → accounts off, tables unchanged.
- db (0002): `matches(id uuid, kind online|solo, rule_set, difficulty?, rated, client_key? unique = userId:seed for solo, started_at, ended_at)` · `match_players(match_id, player 0..3, user_id?, name, avatar, bot, final_score, placement, full_match)` · `match_hands(match_id, hand_index, dealer (player), prevailing_wind, seed = handSeed, result jsonb HandOutcome by player, player_deltas, actions jsonb (online))` · `ratings(user_id, rule_set, mu, sigma, matches, firsts)` · `rating_history(match_id, user_id, before/after mu σ)`.
- rating: OpenSkill Plackett–Luce (`openskill`), start mu 25 σ 25/3, per rule set, all-time. displayed = round(1000 + 40·(mu − 3σ)). a finished online match is rated iff ≥ 2 players were signed in & held their seat (same token + account) from its first hand to its last (drops that reconnect allowed; leave, kick, late join, account switch ⇒ not rated, no penalty); rated players ranked by final score among themselves (ties share). leaderboard: ≥ 5 rated matches, top 100, by mu − 3σ.
- matches: table reports a finished match once (last hand scored; `completedMatch`), server saves it in one transaction (idempotent on match id, 3 retries) and sends each rated player at the table `rated {rules, before, after}`. solo: finished match queued in `localStorage` `mahjong.pendingResults` (≤ 50, guests too) → social `soloResult` whenever a signed-in connection opens → `soloSaved {seed, ok}` removes it; server checks shape, 16 hands, zero-sum deltas (a drawn hand moves 0 unless sg bites), totals. migration 0004 widens the `matches` / `ratings` `rule_set` checks to admit `sg`.
- net: social `history {before?}` → `historyPage {matches, more}` · `matchDetail {id}` → `matchDetail {id, match | null}` (own matches only) · `stats {}` → `stats {online: per rule set rating/rank/matches/firsts/avgPlacement, solo: per level group (1–5, 6–10, 11–15, 16–20; by the match's average bot level) matches/firsts/avgScore/best hand}`. public `GET /leaderboard?rules=mcr|hk|sg` → `{entries: [{rank, userId, name, avatar, rating, matches}]}`.
- ui: Settings: touch screens (`pointer: coarse`, any size) or ≤ 640 px wide → full-screen page (sticky Back; `#settings`, browser Back closes; solo paused while open); else dialog.
- ui: Profile page (replaces the profile modal; own badge / lobby seat / Your account; `#profile`, browser Back closes; solo paused while open): name, avatar picker, Save, account (sign in / create account / sign out) up top; tabs Stats · History (list → hand-by-hand detail) · Leaderboards (MCR / HK / Singapore, your row, friends marked); guests: Stats & History → sign-in prompt, Leaderboards works. online final summary shows `Rating a → b (±n)`.
- db (0006): `match_players.bot_level smallint 1..20 null` (null: people, matches from before levels); `matches.difficulty` = old solo matches only, read as `LEGACY_LEVELS`. `soloResult` carries `botLevels[3]` (older apps: `difficulty`).
- db: `live_tables(code text pk, state jsonb = SavedTable, owner text = server boot id, released bool, saved_at)`: one row per open table. owner saves within 1 s of a change, heartbeats `saved_at` every 5 s; graceful shutdown (SIGTERM) saves with `released`; table closed for good ⇒ row deleted; rows > 30 min old purged at boot.
- db: `profiles(user_id text pk = Logto sub, display_name 1..16, avatar bigint seed, friend_code unique 10 chars, created_at, updated_at)` · `friendships(user_low < user_high, requested_by, status pending|accepted, created_at, accepted_at)`, one row per pair. caps: 200 friends, 50 outgoing requests.
- net: table join option `accessToken?`; `PlayerSlot.userId` = verified `sub` | null (guest/bot); client → table `identify {accessToken | null}` (signed in/out while seated).
- net: room `social` (signed-in only; `onAuth` needs a valid token): join `{accessToken, name?, avatar?}` (name/avatar seed the profile on first sign-in; afterwards the account's win). server → client `friends: {me: {userId, name, avatar, friendCode}, friends: [{userId, name, avatar, state: incoming|outgoing|friend, online}]}` pushed on every change; `inviteResult {ok, name} | {ok: false, error}`; `friendError`. client → server `friendRequest {userId}` (reverse pending ⇒ accept) · `friendRespond {userId, accept}` · `friendRemove {userId}` · `acceptInvite {code}` · `profile {name?, avatar?}`. online = ≥ 1 open social connection (Presence hash `social:online`).
- net: table invites. each `TableRoom` records its signed-in seated players in Presence hash `social:at` (userId → code) and its seats in `social:tables` (code → `{openSeats, playing}`; openSeats = bot seats + reservations lapsed > 2 min), then refreshes those players' friends. accepted friends at a table carry `table: {code, openSeats, playing}` in `friends`. client → social `tableInvite {userId, code}` → server → sender `tableInviteResult {ok, name} | {ok: false, name | null, error: offline|full|already|notFriend|notAtTable|tooSoon}`; → invitee `tableInvite {from: {userId, name, avatar}, code}`. per-user Presence topic payload `{kind: refresh} | {kind: invite, invite}`. `friends.me.table` = code of your own table (absent at none); the table room refreshes players who sit down or leave.
- net: host → table `kick {player}`: frees the seat (lobby: empty; match: bot plays on with the score, open to newcomers, no former token), bans that seat token and verified account from the table; their socket closes with code 4006 (`KICKED_CODE`); a banned join is refused with 403 (`REMOVED_CODE`; web: `online.error.removed`, back to solo, toast).
- ui: host removes a player: lobby seat Remove button, or player card (click a seat / table badge) "Remove from table"; both confirm first. Friends dialog in solo play: Play (zh 一起玩) on an online friend you can't join hosts a new table and invites them once `friends.me.table` shows you there (gives up after 10 s).
- ui: account name: a new account's profile starts with the guest name typed, else the sign-in name (ID token `name`, e.g. Google, else `username`); an account still called the default "Player" takes the sign-in name on connect. a name the player chose is never replaced.
- ui: toasts (bottom stack, × on each, newest last, ≤ 4): table invite received (sticky, Join, replaces earlier invite to same table, gone once at that table) · new friend request (sticky, Accept) · friend joined / left your table, invite sent / refused, other notices (auto-close 5 s). Friends dialog: friend at a table shows "At table CODE · N seats open" (or "At your table") + Join if a seat is open; at a table, online friends not at it get Invite (→ "Invited" for 20 s). lobby: "Invite a friend" under Share invite; menu at a table: "Invite a friend" (both signed in only, open Friends dialog). joining a friend's table while at another asks first.
- ui: top bar Friends button: "0 friends" until any friend, else "N online" (+ green dot if any), red badge = incoming requests; Sign in (guest) / Your account (signed in). Friends dialog: scrollable; incoming (Accept/Decline) → online → offline → sent (Cancel); Invite friends shares `?friend=CODE` link (Web Share → clipboard). guest → sign-in prompt. opening `?friend=CODE` ⇒ friends immediately (signed in) or after sign-in (code kept in sessionStorage). click another player (lobby seat, table badge) → player card: Add friend / Request sent / Accept / Friends ✓ / guest or bot note / Sign in to add friends. Profile page: account section (sign in / create account / sign out).
- net: room = Colyseus room `table`, `roomId` = code: 4 letters from `ABCDEFGHJKLMNPQRSTUVWXYZ`, rude words skipped. `client.create('table', {name})` / `client.joinById(code, {name, token})`. join refusals are the matchmaking HTTP status (Colyseus): 522 no such room · 409 `TABLE_FULL_CODE` · 403 `REMOVED_CODE` · 503 `TABLE_MOVING_CODE` (try again).
- net: restarts. `client.create('table', {restore: code, name, token})` brings back a table saved in `live_tables`: claims the row iff `released` or `saved_at` older than 15 s (owner presumed dead) and younger than 30 min; row held by a live owner, or code already open here ⇒ 503; nothing to restore ⇒ 522. a new table's code is reserved in `live_tables` so no other process hands it out. restored: same code, seats, tokens, host, settings, bans, match, step, ready, pause, claim time left; every human seat reserved 2 min from the restore; nobody connected until they rejoin. play holds (no bot move, no timer) until every human connected at save time is back or 20 s pass; the host stays host meanwhile. web: socket closed (server shutdown 4001, failed reconnect, network) ⇒ `joinById` → on 522 `create {restore}`, retried with backoff (0.5 → 5 s) up to 2 min while 503 / network; stops on 522 / 409 / 403. same after a reload (`mahjong.table` in sessionStorage).
- net: server → client `snapshot`: `{code, phase: lobby|playing, you, token, host, players[4]: {name|null=bot, connected}, settings: {rules, house, botLevels[4] (per player), claimSeconds ∈ 20|40|60|120}, match: {avatarSeed, handIndex, scores, seatPlayers, over, step, view, legal, claimMs, ready[4], allReady, final, paused: Player | null, returning: Player[] | null (restored, still waiting for these)} | null}`.
- net: client → server `act {step, action}` · `ready` · `unready` (between hands; bots and away players never hold the table up) · `rename {name}` · `pause` · `resume` (any seated player) · host: `configure {rules?, house?, botLevels?, claimSeconds?, voiceChat?, reactions?}` (older apps: `difficulty?`, lobby only → every bot) (bot levels, house rules, voice & reactions any time — levels from the bots' next move, house rules from the next hand; the rest lobby only; a host's table starts with their default rules & house rules) · `start` · `deal` (next hand, once `allReady` — nothing else deals it) · after last hand: `rematch {keepScores?}` (new match, same people & settings; keepScores → totals carried over, else reset) | `restart` (→ lobby).
- net: hop in / hop out: anyone with the code may join anytime, lobby or mid-match, taking a bot's seat (and its score); ≤ 4 humans. chosen leave → seat freed for a bot / newcomer; leaver's token gets it back while still free. dropped connection → bot covers, seat reserved 2 min for its token, then takeable. seat `token` in localStorage per code. room closes after 30 min with no human connected. idle human: claim timer auto-passes; own turn → bot move after 60 s.
- net: pause: any seated player pauses / resumes during a match. paused ⇒ no bot moves, no timers (claim countdown resumes from where it stopped), `act` rejected.
- net: last hand scored ⇒ summary stays (no auto-deal); host picks Keep going (`rematch {keepScores: true}`, totals carried) · New match (`rematch`, scores reset) · Back to lobby (`restart`); others wait or leave.
- ui: top bar "Play with friends" → dialog (name, Host a table / code + Join). invite link `https://PUBLIC_DOMAIN/?room=CODE` (else current page) opens it prefilled. lobby: big code, Share invite (Web Share → clipboard), seats, host picks rules/bots/timer, Start. solo match paused while at a table; reload rejoins (sessionStorage).

## §V INVARIANTS
V1: engine src ⊥ ref to `window`, `document`, `self`, `navigator`, `fetch`, `Math.random`, `Date.now`, Node builtins.
V2: engine tsconfig `lib` ∌ `"DOM"`; engine typecheck ! pass under that lib.
V3: `createWall()` length = 144.
V4: `createWall()` non-flower count = 136; ∀ kind ∈ `PLAYABLE_KINDS` → exactly 4 copies; `PLAYABLE_KINDS` length = 34.
V5: `createWall()` flowers = 8, all distinct kinds.
V6: ∀ tile ∈ wall → `id` unique.
V7: `shuffle(x, s)` deep-equal `shuffle(x, s)` ∀ seed s.
V8: `shuffle(x, s1)` ≠ `shuffle(x, s2)` for s1 ≠ s2 (test w/ wall + ≥1 seed pair).
V9: `shuffle` ⊥ mutate input; output = permutation of input.
V10: root `pnpm test`, `pnpm typecheck`, `pnpm build` ! exit 0; build → `apps/web/dist`.
V11: engine ⊥ TS `enum`/`namespace`; type-only imports use `import type`.
V12: ∀ reachable state → wall + hands + melds + discards + flowers hold each tile id 0..143 exactly once.
V13: `replay(init, actions)` deterministic: same (seed, actions) → deep-equal state.
V14: `applyAction` ⊥ mutate input state.
V15: action ∉ `legalActions(state, seat)` → `applyAction` throws; state unchanged.
V16: while the hand is live, `viewFor(s, k)` ∌ other seats' concealed tile ids/kinds; always ∌ wall order.
V17: chow claim legal only for seat (discarder + 1) mod 4.
V18: claim priority win > pung/kong > chow. multiple win claims → nearest seat after discarder (head bump) only.
V19: at discard decision: concealed + melded tiles = 14, each kong counted as 3.
V20: flower ⊥ in concealed hand at any decision point; always set aside & replaced from wall back.
V21: `win` legal only if `scoreHand` total excl flowers ≥ 8.
V22: fan exclusion rules (non-repeat, non-separation, non-identical, account-once) → reference hands score = expected total.
V23: `settle` deltas sum = 0. discard win: discarder −(8+fan), other two −8. self-draw: each −(8+fan).
V24: `shanten` = −1 ⇔ `decompose` finds ≥1 complete form.
V25: bots see only `PlayerView`; bot action ∈ `legal`; same (view, legal, level, seed) → same action; ∀ level, a legal `win` is taken.
V26: web & worker ⊥ own rule logic; legality & scoring only via engine.
V27: ∀ prevailing-wind round → each player deals exactly once; seating changes only at round boundaries; each player sits each seat wind exactly once per match.
V28: wall empty → claim options on a discard ⊆ {win, pass}.
V29: en & zh-Hans dictionaries have identical key sets; ∀ UI string rendered via dictionary; ∀ 81 fans have en & zh names + descriptions.
V30: engine totals match ≥ 20 externally sourced scored example hands; each example cites its source.
V31: claim-timer expiry issues only `pass`, and only when `pass` ∈ `legalActions`.
V32: ∀ human action reachable by keyboard alone.
V33: engine src ⊥ browser/Node globals, enforced by automated test (not manual grep).
V34: 1 concealed kong + 1 melded kong → `concealedKongAndMeldedKong` 5 (replaces `concealedKong` + `meldedKong`), per reference calculator.
V35: `fourConcealedPungs` excludes `fullyConcealedHand`; self-drawn 4 concealed pungs score `selfDrawn` 1.
V36: wait fans (edge/closed/single) need exactly one completing kind by shape; kinds whose 4 copies the player holds still count as waits.
V37: knitted straight + chow(s) + suited pair → `allChows` (knitted straight counts as chows).
V38: `nineGates` cancels exactly one `pungOfTerminalsOrHonors`; others still count.
V39: hk `win` legal only if hk total (flowers incl) ≥ 3; hk total ≤ 13; hk settle sums to 0; hk matches keep seating fixed.
V40: bots & UI score via rule-set dispatch (`scoreFor`, `fanDef`), ⊥ hard-coded MCR in rule-dependent paths.
V41: server → seat k snapshot ∌ other seats' concealed tile ids while the hand is live, ∌ match seed (walls derive from it); view = `viewFor(s, k)`.
V42: server applies only actions ∈ `legalActions(s, seatOf(match, sender))` quoting current `step`; applies its own copy of the matching legal action.
V43: room codes unique among live rooms in the process, and (with a DB) among every process's live & restorable tables.
V44: join ⇔ a seat is free (bot-held, own token, or dropped > 2 min); ≤ 4 humans per table; a dropped seat is never taken within 2 min.
V45: claim-timer & turn-timer expiry online: claim → `pass` only (V31); turn → bot move for that seat.
V46: paused ⇒ game state unchanged until resume; remaining claim time preserved.
V47: last hand scored ⇒ no automatic deal; only host `rematch` / `restart` move on.
V48: guests never load the Logto SDK nor contact auth or DB; solo & online play work with accounts unconfigured or down.
V49: `PlayerSlot.userId` & social identity come only from a verified access token (iss, aud, signature, expiry); client-supplied ids ignored. missing/invalid token at a table ⇒ guest, never refused.
V50: every friend operation acts as the verified `sub` of the connection; ⊥ sender id from the client.
V51: at most one `friendships` row per pair; states: none → pending → accepted; crossing requests ⇒ accepted; invite link ⇒ accepted.
V52: friends list order: incoming → online friends → offline friends → sent requests; names A–Z within each.
V53: server boots & serves tables with no `DATABASE_URL` / Logto env (accounts off).
V54: a table invite is delivered only if sender & invitee are accepted friends, the sender is seated at `code` per the table room's own Presence record (⊥ client's word), the invitee is online and not already there, and a seat is open; ≤ 1 invite per sender → friend per 20 s. a refused invite never reveals a non-friend's name.
V55: a player's table code is shown only to their accepted friends.
V56: only the host may remove a player; never themselves or a bot seat. a removed seat token or account can't take a seat at that table again.
V57: solo results never change ratings or appear on leaderboards.
V58: ratings change only from a server-recorded online match with ≥ 2 full-match signed-in players; each match rates at most once (saving is idempotent).
V59: a recorded online match's stored hand seeds + actions replay (engine `replay`) to its stored results.
V60: a finished match is reported once per match; `fullMatch` ⇔ same token & account held the seat from the first hand to the last.
V61: history detail is only served to players of that match; leaderboard lists only players with ≥ 5 rated matches.
V62: house rules never change the hand in play: a hand is scored and settled with the house rules it was dealt with; the stored per-hand rules replay to the stored results. Custom-rule matches are rated on their rule set's ladder like standard ones.
V63: every house-rule option value reaching the engine, server or DB has passed `normalizeHouseRules`; settlement always sums to zero and `paymentTable` matches `settleFor`.
V64: sg `win` legal only if sg total (animals & own flowers incl) ≥ min tai; sg total ≤ limit; every bite & every hand's `handDeltas` sums to 0; each bonus-tile bite at most once per seat per hand; bites only when rules = sg & bites on; sg walls conserve 148 tiles (144 without animals); sg matches keep seating fixed.
V65: a table restored after a restart = the table as last saved (code, seats, tokens, host, settings, bans, match, step, scores, ready, pause, claim time left); each player's own token gets their own seat back.
V66: restored mid-match ⇒ game state unchanged until every human connected at save time has rejoined, or 20 s; then play goes on as after a drop (bots cover the absent, seats reserved 2 min).
V67: bans (V56) survive a restart.
V68: a saved table is restored by at most one process at a time: only once its owner released it or has been silent ≥ 15 s; a former owner can no longer write it.
V69: after a solo match at most one bot moves by 1 level: match points (carried totals excluded) > 0 → lowest up, < 0 → highest down, 0 → none; stays in 1..20; ⊥ if `autoLevel` off; applied at most once per match.
V70: ∀ level odds sum to 100; best strictly ↑, random never ↑ with level; level 1 = 0/50/50, level 20 = 100/0/0; `docs/bot-levels.md` table = `LEVEL_ODDS`.
V71: ∀ bot decision → own fresh random seed (solo: `crypto.getRandomValues` in `BotClient`; online: `TableEnv.random32`); ⊥ derived from wall / match seed, ⊥ shared between bots or reused.

## §T TASKS
id|status|task|cites
T1|x|verify user steps 1–5 (git, root `package.json`, `.gitignore`, `pnpm-workspace.yaml`, vite app, engine `package.json`/`tsconfig.json`); report diffs. known: root `package.json` has placeholder `test`, stray `main: index.js`; engine has 0 devDeps & empty `src/`; engine `test: vitest` = watch in TTY ∴ change → `vitest run`|V2,I.cmd
T2|x|engine tile model: `src/tiles.ts` (`Suit`, `TileKind`, `Tile`, `PLAYABLE_KINDS`, `FLOWER_KINDS`, `tileKey`, `createWall`)|V1,V3,V4,V5,V6,V11,I.api
T3|x|engine PRNG: `src/rng.ts` (`mulberry32`, `shuffle` Fisher–Yates)|V1,V7,V8,V9,V11,I.api
T4|x|`src/index.ts` re-export all; `src/tiles.test.ts` + `src/rng.test.ts` cover V3–V9|V3,V4,V5,V6,V7,V8,V9
T5|x|deps: engine devDeps `vitest`, `typescript`; web dep `"@mahjong/engine": "workspace:*"`; `pnpm install`|V2,I.pkg
T6|x|`apps/web/src/bots/bot.worker.ts` import engine, reply `{ echo, wallSize }`; `App.vue` spawn worker & render reply; drop `HelloWorld` scaffold|C.worker,I.worker,I.ui
T7|x|root scripts `dev`/`build`/`test`/`typecheck`; web `typecheck: vue-tsc -b`; clean root `package.json` placeholders|V10,I.cmd
T8|x|verify: `pnpm test`, `pnpm typecheck`, `pnpm build` exit 0; `apps/web/dist` exists; dev page shows worker reply (headless check)|V10
T9|x|rm `apps/web/railway.json` (dead: service can't use Config as Code)|I.deploy
T10|x|engine state types: `Seat`, `Meld`, `GameState`, `Action`; `newHand` deal + flower replacement|V12,V13,V19,V20,I.api
T11|x|engine turn loop: `legalActions` + `applyAction` for draw, discard, pass, wall exhaustion. win stub = never legal|V12,V13,V14,V15,V19
T12|x|engine claims: chow/pung/exposed kong on discard, concealed & promoted kong, replacement draw, claim window & priority|V12,V15,V17,V18,V19,V20
T13|x|engine `viewFor` + `replay`; property test: random legal play ∀ 200 seeds keeps V12, V19, V20|V12,V13,V16,V19,V20
T14|x|worker protocol → `{ view, legal, difficulty, seed }` → `{ action }`; placeholder bot = seeded random legal action|V25,V26,I.worker
T15|x|UI playable slice: table, own hand, click-to-discard, claim buttons from `legalActions`, bots via worker, hand ends on exhaustion|V26,I.ui
T16|x|engine `decompose` + `shanten` (standard, seven pairs, thirteen orphans, knitted forms)|V24,I.api
T17|x|engine fan framework: win context, fan table (81 entries), exclusion rules; wire `win` legality via shape + (temp) ⊥ 8-fan check|V21,V22
T18|x|engine fans 88 → 6 pt|V22
T19|x|engine fans 4 → 1 pt + flowers|V22
T20|x|reference-hand suite (≥30 hands from official rules/examples); enforce 8-fan min; `settle`|V21,V22,V23
T21|x|engine `Match`: 16 hands, prevailing wind progression, dealer rotation, cumulative scores|V13,V23,I.api
T22|x|bots beginner/easy/medium/hard: shanten-based discard, useful-tile count, claim heuristics, 8-fan awareness, defense (hard)|V25,V26
T23|x|UI full: win screen fan breakdown, scores, difficulty picker, new match, `localStorage` resume|V26,I.ui
T24|x|source ≥ 20 scored MCR example hands (official rulebook / WMO / reputable calculator), cite each; add to reference suite; mismatches → `/ck:spec bug:`|V22,V30
T25|x|V1 enforcement test: scan engine src for browser/Node globals (web vitest, `import.meta.glob` raw); rename `window` locals in `rules.ts`|V1,V33
T26|x|engine official re-seating: `Match.seating`, `seatOf`, `playerAt`; scores per player; UI maps human by player not seat|V27,V13,V23,I.api
T27|x|test last-discard rule explicitly (claims ⊆ win/pass when wall empty)|V28
T28|x|i18n: `en` + `zh-Hans` dictionaries, toggle, persistence, locale default; engine fan table gains zh descriptions; key-parity test|V29,I.ui
T29|x|fan reference page (81 fans, points, description, exclusions, bilingual), linked from result dialog|V29,I.ui
T30|x|claim timer (setting, auto-pass) + keyboard play (tile focus/arrow keys, action shortcuts)|V31,V32,I.ui
T31|x|tile animations + sound effects, toggle, reduced-motion respected|I.ui
T32|x|PWA: manifest, icons, service worker precache; offline smoke test|I.pwa
T33|x|rule sets: engine `RuleSet` + Hong Kong scoring/settlement; settings dropdown w/ rules picker (MCR, HK; Riichi, Taiwan coming soon); fan list per rule set|V39,V40
T34|.|Japanese Riichi rule set|
T35|.|Taiwanese 16-tile rule set|
T36|x|extract `packages/bots` (strategy, protocol, `timeoutAction`); `soundFor`/`calloutFor` accept `PlayerView`; `MatchSource` + `MatchScreen` so table renders any match source|V25,V26
T37|x|`packages/protocol` (codes, messages) + `apps/server`: `Table` (lobby, turn loop, bots, claim/turn timers, ready-up, tokens) + Colyseus `TableRoom`; tests incl leak check & full match|V41,V42,V43,V44,V45
T38|x|web: `useOnline`, host/join dialog, lobby, invite link, online match via `MatchScreen`; bilingual strings|V29,I.ui
T40|x|online pause/resume (any player), end-of-match choice (keep going / back to lobby), hop-in-hop-out seats (take over bots mid-match, chosen leave frees seat, drops reserved 2 min)|V44,V46,V47
T41|x|solo pause: same button & overlay as online; freezes bots & claim timer, countdown resumes|V46
T42|x|accounts + friends backend: Kysely/pg schema & migrations (pre-deploy `migrate.mjs`), Logto token verification, `userId` on seats + `identify`, `social` room (Presence online status, requests, invite codes, profile); tests on PGlite|V49,V50,V51,V53,I.db,I.auth
T43|x|web: lazy Logto sign-in, Friends button/count, Friends dialog, `?friend=` invite links, player card add-friend from lobby & table, account section in profile, Dockerfile build args|V48,V52,V29,I.ui
T46|x|invite friends to a table: table presence (`social:at`, `social:tables`), `tableInvite` on the social room, friend's table + Join / Invite in Friends dialog, lobby & menu Invite a friend, toast stack (invites, friend requests, friend joined/left, invite results); tests|V54,V55,V29,I.ui
T47|x|host removes players (lobby Remove, player card), bans by token & account, close code 4006; Play together from solo (host + invite once seated, `me.table`); sign-in name replaces the default "Player"; tests|V56,V54,V29,I.ui
T48|x|match history & rankings: engine `completedMatch`/`placements`; migration 0002; record online matches (seat occupancy, onMatchEnd, retries, `rated`); OpenSkill ratings; solo uploads (queue, validation); social history/matchDetail/stats; `GET /leaderboard`; Profile page with Stats/History/Leaderboards tabs; tests on PGlite|V57,V58,V59,V60,V61,V29,I.ui
T49|x|house rules, terminology & mandatory onboarding: engine `RuleConfig`/house options/`paymentTable`; `{t:term}` tokens; settings v2 + full-screen onboarding (questionnaire, terms, defaults, profile, start); house rules editor in Settings, lobby & table menu (host edits, others review), join/change notices; migration 0003 (profile preferences, match & per-hand house rules); preference sync; custom-rule matches rated; tests|V62,V63,V29,I.ui
T50|x|Singapore rule set: engine animals (bonus 9–12, 148-tile wall), `sg.ts` tai scoring/settlement, bites in state & `HandResult.bonus`, exhaustive rule-set dispatch; sg house rules; web picker, animal tile art, bite toasts & score breakdown, tai list & guide; migration 0004; solo upload accepts bitten drawn hands; tests|V64,V40,V62,V63,I.ui
T51|x|Singapore values checked against 4 published tables: small dragons 3, small winds 4 (not limit), four concealed pungs ! self-draw, ping hu wait rules + little ping hu, mixed terminals, flower/animal set tai, concealed self-draw, bonus-replacement win (`Phase.afterBonus`), all green, four kongs; bites doubled + wedding + opening double|V64
T51|x|tables survive restarts: `Table.save`/`Table.restore`, migration 0005 `live_tables` (owner lease, heartbeat, release on SIGTERM), `create {restore}`, return grace + `returning`, web retries & restores for 2 min, "waiting for" card; join refusals as valid HTTP statuses; tests (table, PGlite, room)|V43,V65,V66,V67,V68,V44,I.ui
T52|x|bot levels 1–20: `LEVEL_ODDS`, per-bot levels (table card, Settings, lobby), auto-adjust after solo matches, migration 0006, old difficulties mapped, `docs/bot-levels.md`|V25,V69,V70,I.ui,I.db
T53|x|bot dice independent of the wall seed & of each other: fresh seed per decision, solo & online; tests|V25,V71,I.worker
T44|.|Railway: add Postgres (+ `logto` DB, backups), Logto service per env, env vars on `server`/`web`, pre-deploy command; configure Logto apps/connectors|I.deploy
T45|.|Logto Management-API bootstrap script so new environments (PR envs) need no manual console setup|I.deploy
T39|.|deploy: Railway service `server` from `apps/server/Dockerfile` + public domain; set `VITE_SERVER_URL` build variable on `web`|I.deploy

## §B BUGS
id|date|cause|fix
B1|2026-09-25|1 concealed + 1 melded kong scored 2+1; reference scores combination 5 (明暗杠)|V34
B2|2026-09-25|`fourConcealedPungs` kept `fullyConcealedHand` (4); reference gives `selfDrawn` (1)|V35
B3|2026-09-25|wait uniqueness ignored kinds fully held by player ∴ extra `singleWait`; reference counts shape waits|V36
B4|2026-09-25|`allChows` only checked standard form; reference counts knitted straight as chows|V37
B5|2026-09-25|`nineGates` excluded every terminal pung; reference cancels one|V38
B6|2026-10-29|join refusals used close-code-style 4003 / 4006 as matchmaking errors; Colyseus sends them as the HTTP status ∴ 500, web showed every full/removed join as a network error|409 / 403 (`TABLE_FULL_CODE`, `REMOVED_CODE`)
B7|2026-10-31|summary banner read a win that cost you 0 (sg: only discarder pays) as `draw` ∴ showed 荒庄 under "X 胡牌"|`handOutcome` → `other`: banner `{t:win}牌` / "Hand over"; `draw` only for `drawn`
