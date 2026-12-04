# ArtWall — Handoff

> ## 🔴 READ FIRST — 2026-12-04: production is serving 500s
>
> Live site: https://artwall-production.vercel.app
>
> | Route | Status |
> | --- | --- |
> | `/` | 200 |
> | `/discover` | 200 |
> | `/walls` | 200 |
> | `/artist/<handle>` | 200 |
> | **`/artists`** | **500** |
> | **`/artwork/<id>`** (all 452) | **500** |
>
> Consistent across repeated requests, not transient. **This is the top
> priority** — artwork pages are the artist SEO surface, so every one of them
> is currently unreachable to both visitors and Google.
>
> **What has been ruled out:**
> - Not the database: Supabase answers fine, 455 artworks present.
> - Not schema drift: `artist_profiles` has 16 columns live and 16 in the
>   Drizzle schema (`packages/db/src/schema.ts:99`), matching exactly. This was
>   the leading hypothesis — `getPublishedArtistProfiles` uses a bare
>   `.select()` with no projection, which breaks if the schema and database
>   disagree — and it was checked and disproved.
> - Not the code in `main`: all 845 unit tests pass and `pnpm build` succeeds.
>
> **What has NOT been checked, and is the obvious next step:** the Vercel
> runtime logs. The HTML carries only a React `digest` with no message, so the
> actual stack trace only exists server-side. `vercel logs <deployment>` or the
> dashboard's Runtime Logs will name it in minutes. This was not done here
> because the Vercel MCP connector is unauthorized in this session.
>
> The common factor between the two failing routes is `artistProfiles`;
> `/artist/<handle>` reads it too and returns 200, so a blanket "that table is
> broken" explanation does not fit either. Start from the logs, not a guess.
>
> ---
>
> ## 2026-12-04: what was done in this session
>
> ### 1. The `/artwork/[id]` "404" bug was a measurement error
>
> Earlier handoffs and sessions recorded "~15 of 451 artworks 404". **That was
> never real.** Those probes were aimed at `artwall.vercel.app`, which is a
> *different app* on a stale alias where `/` returns 200 but every real route
> 404s. A sweep of all 452 public artwork ids against the correct host returned
> **452 × 200, zero failures**.
>
> The one id that genuinely 404s (`4034646d-447f-44c6-b820-eb902a129236`) is
> `isPublic: false` / `published: false`, handle `test-artist` — a 404 is the
> correct response for it.
>
> **Before trusting any HTTP probe of this project, confirm the host** by
> checking that `/discover` returns 200. The real deployment is
> `artwall-production.vercel.app` (Vercel project `artwall-production`). Note
> there are two `.vercel/project.json` files in the tree — `apps/web/.vercel`
> says project `web`, the repo root says `artwall-production`; the root one is
> the real target.
>
> ### 2. Two real SEO bugs — found, fixed, deployed (PR #3)
>
> Artwork pages were reachable and correctly listed in the sitemap, but **none
> of the 452 could be indexed**, for two independent reasons.
>
> **a. The site origin pointed at a different app.** `siteConfig.url` was
> `https://www.artwalllabs.com` — a *separate Vercel project* serving a
> one-page company site. There, `/discover` and every `/artwork/*` return a
> hard 404 (`X-Vercel-Error: NOT_FOUND`). That one constant is the origin for
> every canonical tag, every OpenGraph url, `robots.txt` and all 452 sitemap
> entries, so **the sitemap was handing Google 452 URLs that all 404.**
>
> Now `process.env.NEXT_PUBLIC_SITE_URL ?? "https://artwall-production.vercel.app"`.
> **When the real domain is bought and pointed at this deployment**, set
> `NEXT_PUBLIC_SITE_URL` in Vercel and delete the `artwalllabs.com` assertion
> in `apps/web/src/config/__tests__/site-url.test.ts`. Until then that
> assertion is deliberate, not an oversight. (The user's decision: "as of now
> we will do for vercel.app and in future when we purchase the domain we will
> do the work for that domain".)
>
> **b. Every indexable page inherited the homepage canonical.** The root layout
> sets `alternates: { canonical: "/" }`, and **Next.js inherits that into any
> page whose metadata does not set its own.** Five public routes never did —
> `/artwork/[id]` (452 pages), `/exhibitions/[id]`, `/verify/[hash]`,
> `/discover`, `/artists` — so each declared itself a duplicate of the
> homepage. Each now sets its own path.
>
> Artwork pages also gained OpenGraph and Twitter card metadata using the
> work's own image; previously every artwork shared the generic site-wide share
> card. The not-found branches of `/artwork/[id]` and `/exhibitions/[id]` now
> return `noindex` instead of inheriting the homepage canonical.
>
> **Verified deployed:** the live canonical on `/artwork/show_art_99_0` now
> reads `https://artwall-production.vercel.app/artwork/show_art_99_0`. Guarded
> by `apps/web/src/app/__tests__/canonical-url.test.ts`, which scans the source
> of all nine indexable routes and fails if one lacks a canonical or points at
> the bare site root. **A new public page must be added to that list.**
>
> ### 3. Every red CI check was a real bug — all now green
>
> These had been dismissed as "pre-existing" and merged past for weeks. They
> were not environmental. **Three of the four were bugs in our own code.**
>
> | Check | Was | Now |
> | --- | --- | --- |
> | `contracts` | ❌ 4 failures | ✅ 122/122 |
> | `dependency-scan` | ❌ 4 high CVEs | ✅ 0 high, 0 critical |
> | `test` | ❌ coverage floor | ✅ 1176 tests, no coverage errors |
> | `secrets-scan` | ❌ | ✅ |
> | `check`·`migrations`·`scheduler` | ✅ | ✅ |
> | `Vercel` | ❌ | ❌ — see below, not code |
>
> **`contracts` — all four were test bugs, not contract bugs.** `vm.prank`
> affects exactly **one** call, and a role getter or view read evaluated in the
> same statement consumes it, so the call under test ran as Foundry's default
> sender (`0x7FA9385b…`), which holds no roles:
>
> ```solidity
> vm.prank(admin);
> walls.grantRole(walls.OPERATOR_ROLE(), address(mgr));  // ← prank eaten
> ```
>
> Each now reads the value into a local first. Fixed in `ExhibitionManager.t.sol`
> (its `setUp` was reverting, which hid all 14 of its tests),
> `RevenueDistributor.t.sol` and `MerkleVerifier.t.sol`. **The contracts were
> correctly refusing an unauthorised caller the whole time.**
>
> The fourth, a fuzz failure, was the fuzzer picking a **pre-deployed contract**
> (the CREATE2 deployer `0x4e59b448…`) as a mint recipient. `_safeMint`
> rejecting an address with no `onERC721Received` is the entire point of the
> "safe" variant — correct behaviour. Recipients are now constrained to EOAs
> with `vm.assume(to.code.length == 0)`, and `test_mintToNonReceiverReverts`
> asserts the rejection explicitly so that path stays covered.
>
> No forge on this Windows machine — run it in Docker:
> ```bash
> MSYS_NO_PATHCONV=1 docker run --rm -v "E:/Internship-Work/ArtWall/contracts:/w" \
>   -w /w ghcr.io/foundry-rs/foundry:latest "forge test"
> ```
>
> **`dependency-scan` — both remaining highs were fixable.** `zod` 3.x arrived
> transitively via the wallet libraries (the app's own dependency was already
> 4.6.7) and `vite` is vitest's **peer**. A `pnpm` override cannot move a peer
> dependency, so vite is pinned exactly to `8.2.6` in `pnpm-workspace.yaml` —
> inside vitest's `^8.0.0` peer range. Moderate advisories also fell 26 → 18.
>
> **`test` — the coverage floor was right; the tests were missing.** The floor
> on `src/app/api/blockchain/**` was measured at 64.2/60.9/71.4 but CI measured
> 56.47/54.46/55.55.
>
> A first hypothesis — that `nft-routes.anvil.db.test.ts` skips itself without
> Foundry, and only the `contracts` job installed it — was **partly right but
> not the cause.** Foundry was added to the `test` job (keep that: the logs now
> show `✓ nft-routes.anvil.db.test.ts`), and **the numbers did not move.**
>
> The real cause: **four of the eight routes under that path had no test at
> all** — `wallet/nonce`, `wallet/link`, `ipfs/upload` and `certificates/[id]`
> (PATCH), together 217 of 638 lines. The floor was set when the path had fewer
> routes; these were added later without tests.
>
> 15 tests added in `wallet-ipfs-cert-routes.db.test.ts`, each asserting a
> property the route exists to enforce — not coverage filler:
> - `wallet/link` writes `artist_profiles.wallet_address` only on a signature
>   from *that* wallet; a challenge signed by a **different** key is refused and
>   nothing is written, and an expired challenge is refused.
> - `ipfs/upload` sniffs real magic bytes instead of trusting the declared
>   Content-Type (SEC-2.07), and refuses a CID that does not re-derive from the
>   bytes it uploaded (BC-2.08).
> - `certificates/[id]` PATCH is scoped by `user_id`, so another user's
>   certificate returns **404, not 403** — 403 would leak its existence — and
>   the row is left untouched.
> - every route refuses an unauthenticated caller.
>
> Measured after: **lines 93.78%** (floor 60) · statements 93.90% (55) ·
> **functions 100%** (65) · branches 58.77% (50).
>
> Note `validation_failed` is **422**, not 400, in `lib/blockchain/http.ts` —
> worth knowing before writing more route tests.
>
> **`secrets-scan` — `.gitleaks.toml` added at the repo root.** The new tests
> use anvil's published development keys, which gitleaks matches as private
> keys. They are printed by anvil on every start on every machine and are in
> Foundry's own documentation; they are what lets the NFT-route tests sign real
> EIP-712 vouchers and verify real signatures instead of mocking the crypto.
>
> **Allowlisted by literal value, never by path.** A test file is not a safe
> place for a real secret either, so a genuine key committed to one of these
> files still fails the scan. Allowlisting the path would have created exactly
> that hole. The scan covers full history (`fetch-depth: 0`), so two older
> commits matched too — anvil account #2 under an earlier variable name, and
> the NIST SP 800-38B Appendix D.1 AES-CMAC test vector, which is a value the
> standard itself prints.
>
> Verified: 573 commits scanned, "no leaks found"; a planted Stripe live key is
> still caught; and findings on a control file are **identical with and without
> this config**, so detection is unchanged.
>
> ### 4. Git restructure and attribution (PRs #1–#3)
>
> - `upstream` = `stackfoxtech-maker/ArtWall` (canonical), `origin` =
>   `Mokshagna2k6/ArtWall` (a fork **of stackfox**). `im-alok74/ArtWall` is out
>   of scope — the fork used to be parented to it, which made every PR default
>   to the wrong repo. The old fork was renamed to `Mokshagna2k6/ArtWall-old`
>   (it still exists and holds 4 stale October PRs) and re-forked from stackfox.
>   **The "PR into im-alok74" item in older handoffs is dead — do not chase it.**
> - Workflow, written up in `CONTRIBUTING.md`: branch off current `main` → push
>   to `origin` → PR into `upstream/main` → merge when green → delete the branch
>   in **both** repos. Never push to `upstream/main` directly.
> - `main` had sat six weeks behind the deployed code, with 45 commits existing
>   only on the laptop. PR #1 caught it up (80 commits).
> - Branch sprawl cleaned: local 62 → 1, worktrees 32 → 1, stackfox 18 → 2
>   (`main` + `backup/2026-11-22-pre-restructure`), fork 24 → 7.
> - **Claude is not a contributor.** No commit was ever authored by Claude, but
>   GitHub was synthesising a contributor from 277 `Co-Authored-By` trailers in
>   commit bodies. All 331 commits were rewritten to strip them; the tree hash
>   was verified byte-identical before force-pushing. Contributors now read
>   `stackfoxtech-maker 307`, `im-alok74 15`, `Mokshagna2k6 8`, `v0 3`.
>   **This is a strict standing rule: commits and PRs carry Mokshagna only.**
> - Consequence: that force-push rewrote every commit hash on `main`, so any
>   old hash (including ones quoted in PR #1's record) no longer resolves. This
>   laptop is the only full clone; anyone else would need to re-clone.
>
> ### 5. Earlier in this stretch: Wall Manager, mobile menu, migrations
>
> - **Migration 0086** added what the WallOS hierarchy was missing: location and
>   kind on `venues`, size on `walls` (whole cm), `price_paise` + `period_days`
>   on `slots`. `price_paise is null` means **not for rent**, deliberately
>   distinct from 0 ("free").
> - **`/wall-manager`** — the venue-side console, gated on
>   `venue_role_assignments` (0081), *not* the admin axis, and deliberately
>   outside `/physical-wall/admin` (that subtree requires `user.role = 'admin'`,
>   and a Wall Manager is venue-side staff). Every write re-derives the row's
>   venue by walking the hierarchy rather than trusting the posted id, so a
>   grant on venue A cannot touch venue B. `wall_consultant` is refused
>   throughout (Locked Rule 35).
> - **`/walls`** — artist-facing search over listed venues by city, kind and
>   budget. A plain GET form, so filters are linkable and it works without
>   JavaScript. `setVenueListed` refuses to list a venue with no city, no kind
>   or no priced slot, so search cannot show a dead end.
> - **Virtual-wall art placement** was Super Admin only, so a venue could never
>   change its own display. The gate now also accepts a `wall_manager` grant on
>   the venue owning *that specific slot*.
> - **White-on-white mobile menu** — root cause was a CSS token collision, not a
>   styling mistake. Tailwind resolves `text-<name>` against **both** the
>   font-size scale and the colour palette; a `--color-card` made Tailwind
>   resolve `text-card` as a colour, and the project already used `text-card` as
>   the card-heading *size* token at 62 call sites. Colour wins, so every one of
>   those headings rendered white on white. Renamed to `--color-card-surface`
>   and guarded by `apps/web/src/app/__tests__/text-token-collision.test.ts`.
> - **All 79 migrations are now re-runnable** (DB-2.13): each applies twice
>   without error and leaves an identical schema fingerprint. Fixed in `0003`,
>   `0032`, `0057` and `0060`.
> - **Demo venues**:
>   `node --env-file=apps/web/.env packages/db/scripts/seed-demo-venues.mjs`
>   seeds 8 venues / 15 walls / 55 priced slots across 7 cities. Idempotent
>   (every id `demo_*`, every insert an upsert), reversible with `--remove`.
>   **These are real brand names used as placeholders — remove them before
>   anything public-facing.**
>
> ---
>
> ## In flight: PR #4 (not mine, opened 2026-12-04 by `im-alok74`)
>
> `fix/user-side-bugs-and-hardening` — CI fully green, mergeable. It is large
> and touches **`apps/web/src/app/artwork/[id]/page.tsx`**, the page behind the
> 500s above, plus sign-in return paths, password reset, the offers page,
> checkout resume, and artwork edit/delete. It also raises `ws` to >=8.23.0 and
> adds a Docker dev setup. No migrations.
>
> Two things to know:
> - **It may already fix, or may be implicated in, the 500s.** Check it against
>   the runtime logs before debugging `main` in isolation.
> - **Its author flags two deployment prerequisites**: the deployment must have
>   `SERVER_SECRET` (or legacy `BETTER_AUTH_SECRET`) set, or wallet linking now
>   refuses rather than falling back to a built-in default; and Supabase Auth's
>   redirect allow-list must permit `/api/auth/callback` with a `?next=` query.
>   Read its description before merging.
> - It also edits `HANDOFF.md` (one bullet in the historical block), so whichever
>   of #4 / #5 merges second needs a rebase.
>
> ## Open items, highest priority first
>
> 1. 🔴 **The `/artists` and `/artwork/*` 500s.** Start with Vercel runtime
>    logs; see the top of this file for what is already ruled out. Check PR #4
>    first — it touches the artwork page.
> 2. **Vercel CI check is red: "Authorization required to deploy."** A
>    Vercel↔GitHub app authorization on the stackfox org — **not fixable from
>    the repo.** Production deploys from the laptop via `vercel --prod`, so
>    preview deploys are not part of the flow: either authorize the integration
>    or disconnect it so it stops reporting red.
> 3. **`next build` interrupts once** with a Next.js security-upgrade
>    recommendation and asks to be re-run; the retry builds normally. The
>    upgrade is worth scheduling: run
>    `next upgrade --agent=security` from `apps/web`.
> 4. **Real buyer checkout still does not exist** — unchanged and still the
>    largest product gap. See §4.
> 5. **1 known-flaky DB test**: `rate-limit.db.test.ts` under concurrency, plus
>    `dpdp.db.test.ts` which needs real Cloudinary credentials. **Both fail
>    locally regardless of your changes** — confirm by stashing before blaming
>    your own work. CI has the secrets and skips `dpdp` on forks.
> 6. **Google OAuth** and **SMTP** are still unconfigured on the Supabase side —
>    see the 2026-10-21 notes below, which remain accurate on both points.
>
> ---
>
> ## Current state, verified 2026-12-04
>
> - Branch `main`, clean tree, HEAD `2fb47a9`. Local = `origin` = `upstream`.
> - **845 unit tests pass (63 files)**; CI's merged run: **1176 pass, 0 fail**.
> - `pnpm typecheck` clean · `pnpm lint` 0 errors, 35 pre-existing warnings ·
>   `pnpm build` exits 0 · **122/122** forge tests.
> - 79 migrations, latest `0087_artwork_saves_price_check.sql`. All apply twice
>   cleanly from scratch.
> - No open PRs. 1 worktree, 1 local branch.
> - Production functions now execute in **Singapore** (`X-Vercel-Id: bom1::sin1`),
>   so the Pacific round-trip described in the 2026-10-21 performance notes
>   below has been resolved — that section is kept for the reasoning, but its
>   "still to do" region item is **done**.
>
> ### Supabase project changed
>
> **`gapieybxwatqcclzutgz`** is the current project (Tokyo region). The
> `nibhjciuatdfljwicykm` ref named throughout the 2026-10-21 section below is
> **stale** — mentally substitute the new ref when reading it, including in the
> OAuth callback URL.
>
> Local `.env`'s `DATABASE_URL` must point at the same Supabase project the
> deployment uses. This has drifted at least once and caused real confusion
> about what was actually deployed. Supabase gives two connection strings: the
> **transaction pooler (6543)** for `DATABASE_URL` and the **direct connection
> (5432)** for `DATABASE_URL_UNPOOLED`. Migrations need the direct one — the
> transaction pooler cannot run DDL or hold advisory locks.

---

## ⚠️ Everything below this line predates 2026-11-20

Kept for the reasoning and the decision history, which are still valuable. But
it describes **Neon, better-auth, the `phase-3-complete` branch and the Alok
fork**, all of which are superseded. Where it conflicts with anything above,
the text above is correct. The Supabase ref `nibhjciuatdfljwicykm` throughout
is stale — the project is now `gapieybxwatqcclzutgz`.

> ## 2026-10-21: Supabase migration — DEPLOYED TO PRODUCTION
>
> Live at https://artwall-production.vercel.app
>
> - **Database + Auth:** Supabase (`nibhjciuatdfljwicykm`, ap-southeast-1).
>   74 migrations applied. better-auth is gone (migration `0074`).
> - **Showcase catalogue:** 100 artists, 448 artworks, live on production.
>   Super Admin can remove it at `/physical-wall/admin/showcase`.
> - **Crons: still on Vercel.** Railway had paused new deploys platform-side,
>   so the `crons` array stays in `vercel.json`. `apps/api` is written, tested
>   and committed but NOT deployed — see below.
>
> **Verified on production:** `/`, `/discover`, `/artists`, `/sign-in` all 200 ·
> 48 artworks + 99 images render on `/discover` · 36 artists on `/artists` ·
> sign-in works · admin showcase page redirects an anonymous visitor to
> sign-in rather than exposing the delete control · cron endpoints return 401
> without the secret.
>
> **Verified locally:** typecheck 0 · lint 0 errors · **700 tests** · build OK.
>
> ### The one outstanding deploy
>
> **Railway (`apps/api`).** The account is now correct — the CLI is
> authenticated as `stackfox.tech@gmail.com` and resolves
> "stackfoxtech-maker's Projects". The only blocker left is Railway itself:
> every write returns **"Deploys have been paused temporarily"**, and
> `railway.instatus.com` reports the platform as `HASISSUES`. Reads work
> (`railway list` shows the existing projects), so this is platform-side, not
> an account or permission problem.
>
> When Railway lifts the pause, one command does the whole deploy:
>
> ```bash
> bash apps/api/deploy-railway.sh
> ```
>
> It creates the project in the stackfox workspace, adds the service, sets
> `WEB_APP_URL` / `CRON_SECRET` / `CRON_TZ` from `apps/web/.env`, and deploys.
> Then:
>
> 1. `railway status`, and open `/status` on the generated domain — it must
>    list seven jobs with sensible `nextRun` times.
> 2. Trigger one job to prove auth end to end:
>    `curl -X POST -H "Authorization: Bearer $CRON_SECRET" <url>/trigger/demand-aggregate`
> 3. **Only then** remove the `crons` array from `apps/web/vercel.json` and
>    redeploy Vercel. In the other order, nothing is scheduled at all.
>
> ### Admin logins
>
> `ADMIN-CREDENTIALS.md` (gitignored) holds the working Super Admin password,
> verified against Supabase. **`SEED-CREDENTIALS.md`'s admin passwords are
> stale** — written by a `seed-demo.mjs` run that predates the Supabase fix, so
> they are better-auth values that no longer authenticate. `ADMIN-CREDENTIALS.md`
> supersedes them; `SHOWCASE-CREDENTIALS.md` is artists only, by design.
>
> ### Google OAuth — NOT working yet
>
> The Google Cloud side is correct. The **Supabase side is not configured**, so
> the button fails today:
>
> ```
> $ curl .../auth/v1/authorize?provider=google
> {"code":400,"msg":"Unsupported provider: provider is not enabled"}
> ```
>
> To fix, in **Supabase → Authentication → Providers → Google**: enable it and
> paste the Client ID and Client Secret from Google Cloud. Those values already
> exist in Vercel (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) but Vercel no
> longer owns the OAuth flow — Supabase does.
>
> The only redirect URI Google needs is Supabase's, the same for local and
> production:
>
> ```
> https://nibhjciuatdfljwicykm.supabase.co/auth/v1/callback
> ```
>
> The older `https://artwall-production.vercel.app/api/auth/callback/google`
> entry is a better-auth leftover. Harmless, but nothing sends traffic there.
>
> Also add to **Supabase → Authentication → URL Configuration → Redirect URLs**:
> `http://localhost:3000/**` and `https://artwall-production.vercel.app/**`.
>
> ### Performance — measured 2026-10-21
>
> Production page times (second, warm request):
>
> | Page | Warm |
> | --- | --- |
> | `/discover` | ~0.6s |
> | `/artists` | ~0.8s |
> | `/studio/artworks` | ~1.4s |
> | `/studio/certificates` | ~1.5s |
>
> **The dominant cost is geography.** `X-Vercel-Id` reports `bom1::iad1`:
> requests enter in Mumbai but the function executes in Washington DC, while
> Supabase is in **ap-southeast-1 (Singapore)**. Every query crosses the
> Pacific twice — measured ~85ms per query and ~1.1s per new connection.
>
> Fixed: pool `idleTimeoutMillis` 10s → 60s. Connections were being dropped
> after 10s and re-established at 1.1s each, so any page load after a short
> pause paid it. Verified on production: 1.5s after a 20s idle, versus a
> ~600ms penalty before.
>
> **Still to do — needs the dashboard, not code.** `"regions": ["sin1"]` is in
> `vercel.json` but **Vercel ignores it on Hobby** (confirmed: `iad1` after
> deploying it). Set **Project Settings → Functions → Function Region →
> Singapore (sin1)**. Requires Pro. That should take studio pages from ~1.4s
> to roughly 300-400ms, since the Pacific round trip disappears.
>
> Note that `pnpm dev` is far slower than production (9.7s vs 1.4s for
> `/studio/certificates`) because it recompiles per request. Judge speed on
> production, not locally.
>
> The "Something went wrong loading this page" screen could not be reproduced
> in 12 consecutive production requests across 6 pages, all 200. Most likely a
> timeout under the latency above; worth re-checking after the region move.
>
> ### Still open
>
> 1. **No FK from `public."user"` to `auth.users`** — deleting an auth user
>    orphans the profile row. App-level erasure handles it. `shortcut:` in `0074`.
> 2. **Seed guard's host denylist still protects nothing** — it blocks only
>    the dead Neon host. Destructive runs no longer depend on it: `--purge`
>    refuses unless `SEED_ALLOW_PURGE` names the exact target hostname
>    (`assertPurgeAllowed`, wired into seed-demo / seed-showcase /
>    seed-virtual-wall). Add the production ref to the denylist once prod and
>    dev are separate projects, so plain seeding is covered too.
> 3. **Email confirmation is on with no SMTP configured**, so a public sign-up
>    cannot sign in until confirmed. Configure SMTP in Supabase.
> 4. **`pnpm db:check` reports 6 schema drifts** — pre-existing, identical on Neon.
> 5. Demo content carries placeholder commercial values (refund policy 50%,
>    discount tiers) that need real numbers before launch.


## 1. Project overview

ArtWall is "India's art operating system" — an artist registry, exhibition engine, provenance/certification layer, and a physical-wall rental marketplace, built toward a 165-page internal "Product Bible" spec (not in this repo as a readable file; `docs/WORK_PLAN.md` and code comments encode what's been read from it so far — nobody currently in this project has re-verified the full PDF against the code).

Three user personas are meant to exist: **artist** (makes and shows work), **curator** (curates collections of others' work, commission-enabled), **buyer** (browses/collects — confirmed as of this session to have **no working purchase flow at all**, see §4). A fourth concept, internal **admin/team member**, runs a separate 8-role admin system (Super Admin, Operations, Finance, Content, Support, Analytics, Wall Network, Blockchain Admin) per Bible Section 24.

## 2. Technical architecture

> **PARTLY SUPERSEDED.** This section says **Neon** and **better-auth**; both
> are gone. It is **Supabase** Postgres + **Supabase Auth** (migration `0074`),
> project `gapieybxwatqcclzutgz`. Identity comes from a verified JWT via
> `getSessionUser()` in `src/lib/session.ts`, which uses
> `supabase.auth.getClaims()` — **never `getSession()`**, whose embedded user
> object is forgeable. The repo is also now a pnpm workspace (`apps/web`,
> `apps/api`, `packages/db|security|ratelimit|cache`), so paths like
> `src/lib/db/schema.ts` and `db/migrations/` below are now
> `packages/db/src/schema.ts` and `packages/db/migrations/`. The role/persona/
> admin-axis distinction described below is still correct and still important,
> and there is now a **fourth** axis: `venue_role_assignments` (venue-scoped,
> migration `0081`) for Wall Managers.

- **Stack**: Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind v4, Drizzle ORM over Postgres (Neon), better-auth, Zod, Vitest, Playwright (installed, lightly used).
- **Hosting**: Vercel (production: `artwall-production.vercel.app`). **Database: Neon**, region `ap-southeast-1`, host `ep-royal-wildflower-azaegx8g-pooler...`. ⚠️ A local dev `.env` was found pointed at a *different*, stale Neon instance (`ep-little-tree-...us-east-1`) partway through this session — confirm whoever picks this up is using the same `DATABASE_URL` Vercel production uses, not an old dev branch, before running any migration locally.
- **Email**: Resend (`RESEND_API_KEY`). `docs/WORK_PLAN.md` says AWS SES — that decision was superseded by what was actually built; the doc was never updated. Trust the code (`src/features/physical-wall/notifications.ts`) over the doc on this point.
- **Images**: Cloudinary, signed direct-to-cloud uploads.
- **Blockchain**: Base Sepolia testnet only; wagmi/RainbowKit wallet-connect is what's actually wired (the Bible/WORK_PLAN's "Privy.io MPC wallets" decision was never implemented — this is a second doc/code drift point, flagged but not resolved).
- **Folder structure**: `src/app/` (routes), `src/features/<domain>/actions.ts` (server actions, most follow a `parseInput`/`attempt`/`readSafely`/`Result<T>` contract — see `src/features/physical-wall/actions/shared.ts`), `src/lib/db/schema.ts` (Drizzle schema), `db/migrations/*.sql` (raw SQL, applied via `node scripts/migrate.mjs` — see §9 on the numbering collisions in this directory).
- **Auth**: better-auth, email/password + Google OAuth. `user.role` is a **flat 4-value internal access tier** (`visitor | artist | staff | admin`) — NOT a marketplace persona. Persona (artist/curator/buyer) is tracked separately via `user.onboardingPersona` (nullable, set once at `/welcome`) and the `artistProfiles`/`curators` tables. Do not conflate these two concepts; a past session did and it cost real debugging time.
- **Admin roles**: a second, additive authorization axis — `admin_role_assignments` joined to `admin_roles` (10 rows: 8 Bible-named roles + `curator_admin` + `compliance_admin`, which aren't Bible roles but are kept because folding them into a Bible role would mis-grant/mis-revoke real permissions — see migration `0062`'s header comment for the full reasoning). `super_admin` bypasses every role check. See `src/features/physical-wall/authorize.ts`.

## 3. Decisions made (and why)

- **Resend over AWS SES** for email, despite `docs/WORK_PLAN.md` saying SES. Confirmed mid-session: the actual working `pw_notifications` outbox code was always on Resend; an attempt to migrate it to SES to match the doc was built, verified, then explicitly reverted by the user ("AWS is taking a lot of time") back to Resend. **The doc was never corrected** — if anyone reads WORK_PLAN.md's decision #3 as current, they will be wrong.
- **Collections rebuilt from scratch** as a real many-to-many (Collection ↔ Artwork via a join table) BUYER/ARTIST/CURATOR model, replacing an old single "name + description" bucket. Decision driven by an explicit, detailed product spec the user pasted mid-session (not from the Bible directly — a separate written spec). Buyer collections: any artwork, private by default. Artist collections: own artworks only, one may be featured. Curator collections: any artwork, public by design, commission-enabled (extension point only — no commission calculation exists, see §4).
- **8-role admin nav shell always shows all 8 roles**, locked/grayed for roles the viewer doesn't hold, real server-side enforcement (not just hidden in the UI) — explicit product decision: "in the beginning 1 person will do multiple roles," so the UI must not change shape as grants change.
- **Session-wide admin takeover**: signing in as any admin/team-member account redirects to `/physical-wall/admin` on every page (including "/") via a `pw_view_site` opt-out cookie, not just a one-time post-login redirect. Explicit product decision after the first attempt (route-scoped hiding of the public header only under `/physical-wall/admin`) was rejected as insufficient.
- **No URL rename to `/admin/` or `/team_member/`** — considered and explicitly rejected by the user once told `/admin` is already taken by an unrelated, pre-existing password-gated "virtual wall tiles" tool, and that a full route-group restructure would be large/risky. Current URLs (`/physical-wall/admin/*`) are intentionally kept stable.
- **Granting a team-member admin role now also sets `user.role = 'admin'`** (migration-free, a code change in `grantAdminRole`) — found during this session's review that the pre-existing `/physical-wall/admin` gate required the base `admin` role, which granting a granular role never set, so a team member couldn't reach the area they were just given access to. Confirmed fix via a user decision, not assumed.
- **curator_admin / compliance_admin kept as non-Bible, 9th/10th admin roles** rather than folded into a Bible role, to avoid silently mis-granting or revoking real permissions from existing holders.

## 4. Implementation status

### Done and deployed (verified live on production, not just locally)
- Google OAuth sign-in (new client, redirect URI registered by the user)
- Cloudinary signed-upload fix (three separate occurrences of the same root-cause bug — artist/curator profile photos, The Wall's public upload form)
- Studio: back-to-home link, real account dropdown (Settings + Sign out), sign-out redirect fix
- Dimensions field validation; contacts email field; collections description field (pre-rebuild quick fixes, since superseded by the full Collections rebuild)
- Tag creation (was failing on missing `QR_SIGNING_ED25519_SEED`/`NTAG424_MASTER_KEY_KMS_REF` — generated and set)
- Revenue page's day/week/month filter buttons (root cause: a missing `--color-paper` CSS variable made button text invisible, not a chart bug)
- Waitlist ("join the wall") form's artist/collector toggle (was cosmetic, now actually hides the artwork-upload section for a collector)
- **Collections**: full many-to-many BUYER/ARTIST/CURATOR rebuild, migration `0057`
- **Curator flow**: `/curator/apply` (self-serve), admin approve/reject, `rejected` status added (migration `0059`)
- **Onboarding persona**: `/welcome` screen asking new users "artist / curator / buyer," gates Studio's auto-artist-profile creation (migration `0060`)
- **Survey**: persona-branched questions, "Other, describe" escape hatch on every pain-point list (migration `0061`)
- **Delete my account**: UI entry points added in Studio settings + header dropdown, reusing the pre-existing, already-tested DPDP erasure logic (`eraseUserIn`) — admins/staff excluded by design
- **8-role admin system**: nav shell, migration `0062` (role rename: `readonly_admin`→`analytics_admin`, added `operations_admin`+`blockchain_admin`), per-role landing pages (real data where it exists — Wall Network's WallOS hierarchy, Blockchain's read-only Merkle-root status — honest "not built yet" placeholder where the Bible describes something with no code, e.g. fraud queue, GMV dashboard, escrow tracking)
- **Session-wide admin shell takeover**: redirect-on-every-page, "View site"/"Dashboard" toggle, header notification bell (reads existing `pw_audit_log`, no new logging mechanism)
- A migration ordering bug in `0056` (tag `binding_status` widen) that had silently never applied to production for an unknown period before this session — found and fixed

### Wall Manager + wall search (2026-11-20, deployed)

- **Migration 0086** adds the attributes the WallOS hierarchy was missing: location and kind on `venues`, size on `walls` (whole cm), `price_paise` + `period_days` on `slots`. `price_paise is null` means **not for rent**, which is deliberately distinct from 0 ("free"). Verified by applying all 78 migrations from scratch to a disposable `postgres:17` and exercising every check constraint.
- **`/wall-manager`** — the venue-side console. Gated on `venue_role_assignments` (0081), *not* the admin axis, and it lives outside `/physical-wall/admin` on purpose: that subtree requires `user.role = 'admin'`, and a Wall Manager is venue-side staff. Every write re-derives the row's venue by walking the hierarchy rather than trusting the id posted to it, so a grant on venue A cannot touch a wall or slot in venue B. `wall_consultant` is refused throughout (Locked Rule 35).
- **`/walls`** — the artist-facing search over listed venues, filterable by city, venue kind and budget. A plain GET form, so filters are linkable and it works without JavaScript. Only `listed` venues appear; `setVenueListed` refuses to list a venue that has no city, no kind, or no priced slot, so search cannot show a dead end.
- **Virtual-wall art placement was Super Admin only**, meaning a venue could never change its own display. The gate now also accepts a `wall_manager` grant on the venue owning *that specific slot*.
- **Demo data**: `node --env-file=apps/web/.env packages/db/scripts/seed-demo-venues.mjs` seeds 8 venues / 15 walls / 55 priced slots across Bengaluru, Mumbai, New Delhi, Chennai, Hyderabad, Pune and Kolkata. Idempotent (every id is `demo_*`, every insert an upsert) and fully reversible with `--remove`. **This is sample content, not real partnerships** — the venue names are real brands used as placeholders, so remove them before anything public-facing.
- Still deferred: the WallOS **B2B rental product** (billing venues for the network). `0055_bc3_venue_revenue_share.sql`'s revenue-share schema still has no application code reading it, so a Wall Manager can price a slot but no revenue is split to the venue yet.

### Confirmed gaps, explicitly NOT built (flagged to the user, not silently skipped)
- **No real buyer checkout/purchase flow exists anywhere in the codebase.** Every "payment"/"finance"/"revenue" surface (including the new Finance Admin page) measures **wall-rental booking revenue** (an artist paying to rent a physical wall slot), not a marketplace artwork sale. Confirmed by reading the actual payment code — every payment action requires `role === "artist"`. This is the single biggest product gap found this session; a large fraction of the Bible's admin spec (GMV, escrow-in-flight, dispute resolution, fraud scoring, Blockchain Admin's mint/NFC pipeline status) has no real transaction data to attach to until this exists.
- Blockchain Admin's fraud/escrow/NFC-pin/IPFS-pin pages — explicitly out of scope this round, placeholders only
- Multi-artwork-per-slot booking (data model only supports one artwork per entire booking, not per slot) — confirmed gap, deferred by user decision
- Certificate image/PDF generation — confirmed gap (the Bible/WORK_PLAN calls for a "holographic-style COA PDF"; `coa_certificates.pdf_url` column exists and is never written to) — deferred by user decision
- ~~A PR from `Mokshagna2k6/ArtWall:phase-3-complete` into `im-alok74/ArtWall`~~ — **VOID, do not chase this.** `im-alok74/ArtWall` is out of scope; the work reached `stackfoxtech-maker/ArtWall` `main` via PRs #1–#3 instead. The `phase-3-complete` branch no longer exists.

## 5. Current working state

> **SUPERSEDED.** This section describes branch `phase-3-complete`, HEAD
> `07cd38f`, dozens of stale worktrees and colliding `0057_*.sql` files. All of
> that is gone: the branch is `main` at `2fb47a9`, there is 1 worktree and 1
> local branch, and migrations live in `packages/db/migrations` (79 files, all
> re-runnable). See "Current state, verified 2026-12-04" at the top.

- Branch: `phase-3-complete`, clean working tree (only untracked `.mcp.json`, pre-existing, not part of app code).
- Local HEAD and `myfork` (`Mokshagna2k6/ArtWall`) `phase-3-complete` both at `07cd38f` — confirmed in sync as of this session.
- Production (`artwall-production.vercel.app`) confirmed live and responding; last known-good deploy corresponds to `07cd38f` (the session that built the session-wide admin shell takeover was the last one to deploy).
- No known uncommitted or in-flight code changes.
- **Numerous stale git worktrees** remain under `.claude/worktrees/` (dozens, from this and earlier sessions' parallel agent dispatches) — harmless but untidy; not cleaned up as part of this handoff per the instruction not to modify/discard existing work.
- **Migration numbering has had repeated collisions** today (two separate `0057_*.sql` files both exist and both apply fine since `scripts/migrate.mjs` keys its ledger by filename, not number) — not a functional bug, but the next person adding a migration should run `ls db/migrations | sort -V | tail -5` fresh immediately before picking a number, not trust a cached number from a prior conversation turn.

## 6. Testing

> **SUPERSEDED on the numbers** (585 tests, 34 files, 63 migrations, `db/migrations`).
> Current: **845 unit tests / 63 files**, 1176 in CI's merged run, 79 migrations
> in `packages/db/migrations`, 122/122 forge tests. The *reasoning* below about
> why `pnpm build` must be run and not just `tsc` is still exactly right and
> still bites.

Commands actually run and their results, as of this session (2026-10-10):
- `pnpm typecheck` → clean, 0 errors.
- `pnpm vitest run` → 34 files, **585/585 passing**.
- `pnpm lint` → 0 errors, 28 pre-existing warnings (unused vars in test files, `<img>` vs `next/image` suggestions) — none new.
- `pnpm build` (real production build, not just typecheck) → confirmed passing repeatedly throughout the prior session. **This matters**: a Client Component importing a function from a Server Component page file passed `tsc --noEmit` cleanly but broke the actual Vercel build (`'server-only' cannot be imported from a Client Component module`) — `tsc` alone does not catch this class of bug. Always run a real `pnpm build` before trusting a change is deployable, not just typecheck.
- Migrations: all 63 files apply cleanly in order against a fresh Postgres (verified repeatedly via disposable Docker containers through this session, most recently before merging the 8-role admin work).
- **Not verified**: `pnpm test:e2e` (Playwright e2e suite) was not run this session. `pnpm test:db` (the DB-integration suite) was run piecemeal for specific files during development but not as a full suite in its final state — worth a full run before the next major change.
- **Live-tested, not just read**: the session-wide admin takeover (sign-in → redirect to `/physical-wall/admin`, "View site" → free browse, "Dashboard" → return) was verified against both a local dev server and real production via direct HTTP requests with a real authenticated session — not simulated.

## 7. Remaining work, in priority order

> **SUPERSEDED.** Items 2 (the Alok PR) and 5 (stale worktrees) are done or
> void; item 6 (colliding `0057` files) no longer applies. Item 1 (buyer
> checkout) and item 4 (COA PDF, multi-artwork-per-slot) still stand. The live
> list is "Open items, highest priority first" at the top of this file.

1. **Decide and scope real buyer checkout.** This is the actual blocker behind most of the Bible's admin-panel spec (§4 above). Nothing else in the admin system can become "real" (GMV, disputes, escrow, fraud) until a buyer can actually pay for and receive an artwork. This is a multi-day feature, not a quick addition — needs its own planning pass (cart/order model, payment split from the existing artist-booking Razorpay integration, fulfillment/shipping).
2. ~~**Confirm the PR to `im-alok74/ArtWall` status**~~ — **VOID.** That repo is out of scope; the work landed in `stackfoxtech-maker/ArtWall` `main`.
3. **Correct `docs/WORK_PLAN.md`'s stale decisions** (AWS SES → Resend, Privy.io wallets → RainbowKit/wagmi) or retire the doc in favor of this handoff + `CLAUDE.md`, so a future session doesn't re-trust it and redo work that was already deliberately reverted.
4. **Certificate image/PDF generation** and **multi-artwork-per-slot booking** — both confirmed, scoped gaps the user has deferred; pick back up when prioritized.
5. **Clean up stale worktrees** under `.claude/worktrees/` — purely housekeeping, no functional risk either way.
6. Consider renumbering the colliding `0057_*.sql` migration pair for clarity (both apply correctly today; this is cosmetic, not urgent).

## 8. Important details / constraints

- **Never echo credentials** (API keys, passwords, connection strings) in any tool output or message — this was a hard rule throughout the prior session and should continue.
- **Root-cause fixes only.** Every bug fixed this session was traced to an actual cause (a missing CSS variable, a migration statement-ordering bug, a missing form field wiring) before writing a fix — never patch symptoms.
- **Seeded test accounts exist** (`scripts/seed-accounts.mjs`, idempotent): `stackfox.tech@gmail.com` (real super admin, password set by the user directly — not recorded here), `staff@artwall.test`, `artist@artwall.test`, shared test password set via that script's `SEED_PASSWORD` env var at seed time.
- **Real user data exists in production** (at minimum the seeded accounts above, plus the user's own manual testing). Treat the production database as live, not disposable — this session consistently verified migrations against throwaway local Docker Postgres containers before ever touching production, and that practice should continue.
- **The user is non-technical but sharp and hands-on** — tests the live site directly, reports exact symptoms with screenshots, and pushes back precisely when a fix doesn't match what they actually asked for (e.g. correctly distinguishing "hide the public nav under /admin" from "take over the whole session"). Explain root causes in plain terms; don't assume they want implementation detail unless they ask.
- **`.mcp.json` is untracked and expected to stay that way** — not part of the app, don't add it to git without asking.

## 9. Risks and assumptions

- ~~**Assumption, not verified**: that `myfork/phase-3-complete` is the "real" branch~~ — **RESOLVED 2026-11-22.** The canonical repo is `stackfoxtech-maker/ArtWall` (`upstream`), worked through the fork `Mokshagna2k6/ArtWall` (`origin`). `im-alok74/ArtWall` is out of scope. Written up in `CONTRIBUTING.md`.
- **Assumption**: the 165-page Product Bible's exact text was never read directly in this or the prior session — all "per the Bible" reasoning is from what the user pasted/described, or what `docs/WORK_PLAN.md` and code comments already encoded. Treat any "per the Bible" claim in code comments as secondhand, not independently verified against the source PDF.
- **Unverified**: whether the local dev `.env` (now pointed at the correct `ep-royal-wildflower` Neon instance per §2) could drift again — no mechanism was added to prevent someone from re-pointing it at a stale branch by mistake. Worth a `README`/`CLAUDE.md` note on which Neon branch is canonical if this recurs.
- **Known limitation, not a bug**: the notification bell's "recent activity" count is a rolling 24-hour window, not a true per-admin "unread since last visit" count (no such column exists; adding one was judged out of scope for a badge count). If this feels wrong in use, that's the reason — not a defect.
