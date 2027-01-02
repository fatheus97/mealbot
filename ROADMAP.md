# Mealbot Roadmap

> Structured from personal notes (`confirm_cok.md`) and reconciled against the
> actual codebase on **2026-07-02**, re-reconciled **2026-07-10** after the
> in-recipe UX thrust, the edit-telemetry work, two production-hardening passes,
> and the mobile-friendly + camera-capture thrust, then again **2026-07-11** after
> the stability run (LLM outage recovery, chain-resilience prep, CI review-gate
> fix), and **2026-07-12** after the full Admin & operations epic shipped
> (usage tracking → RBAC → stats API → dashboard, #189/#191/#192/#193), and
> **2026-07-16** after the **Stripe subscription paygate shipped and went live**
> (the Monetization / Billing milestone below — #199–202, #211–213), and the
> same-day **post-launch hardening** that cleared two Cross-cutting loose ends —
> the `authsession` cleanup job (#215) and the password-change endpoint (#216),
> and **2026-07-17** after the **calendar-dates thrust** — plan `start_date` plus
> a month-grid calendar built on a reusable `ModalShell` (#220–222), and the
> post-use UX polish that followed (#224), and **2026-07-19→20** after the
> **leftovers thrust** — modelled as a LINK to an earlier meal rather than the
> `meal_type` enum value the notes proposed (#226–229, #232, #234, #235). The
> same pass **parked user-edits-as-feedback** (the capture keeps running, but
> there aren't enough users to learn from yet) and added a **Growth / marketing
> pipeline** milestone, since the binding constraint is now users rather than
> features, plus seven new product items agreed with the owner in the same pass
> (pantry staples, shopping-list export, repeat-this-week, waste tracking,
> bigger leftover batches, nutrition/macros, household sharing), and finally
> **2026-07-20 (same day, second pass)** after checking the *running deployment*
> rather than the document and finding that **registration is still closed on
> prod** — which gates the entire Growth milestone and had no entry anywhere.
> That added the **Launch readiness** milestone, and finally **2026-07-21** after
> **clearing that milestone's engineering**: password reset (#238/#239, E2E-
> verified on prod), the funnel-instrumentation thrust (#240), and the owner
> verifying the Resend sender domain + setting `ALERT_EMAIL_FROM` — which left the
> launch a single owner action (flip `REGISTRATION_ENABLED`). The same pass added
> a **periodic Docker disk-cleanup** ops item and an **admin-dashboard polish**
> item (both owner-requested after a build-cache disk outage), a prod
> env-change / recovery runbook in *Operating the deployment*, and a
> **combinable dietary-restrictions & allergies** item the owner flagged as the
> likely paid differentiator (today `diet_type` is single-select — you can't
> stack restrictions), which the owner then generalised into a **cross-cutting
> "evidence-grounded" product direction** (authoritative, cited data anywhere it
> helps — dietary, nutrition, food safety, baby-food weaning — as both a quality
> bar and a marketing pillar), then researched the dietary reference layer into
> `docs/dietary-reference.md` (v1.1, source-cited). Finally, **2026-07-23 the
> owner PARKED the launch flag** — engineering is ready but the product "still
> feels incomplete", so registration stays closed until the differentiator lands
> (a product-readiness call, not an engineering blocker), and **2026-07-26** after
> scoping the **landing page** (Growth phase 2) via a 10-agent design workflow
> and shipping it as three independently-mergeable slices — SEO/meta (#309) and
> the `/app` namespace split + deep-link repoint (#310) are live; the marketing
> page itself (Slice 3) is built, tested, and held for the owner's liability
> read before merge, since merge is also the deploy (`docs/landing-page-plan.md`).
> A same-day **2026-07-26** pass then filed two owner product ideas: **inline
> "tap the time in the step to start a timer"** — which turned out to be **already
> shipped in #152**, so it is recorded as a 🟡 reach/robustness follow-up (the
> countdown stalls on a locked phone, parses English only, and runs one timer at a
> time) rather than a new feature — and a **pieces-instead-of-grams display
> preference**, scoped as a display-layer conversion over a sourced piece-weight
> table because grams are load-bearing arithmetic and must stay canonical.
> Where the notes and the code disagreed, the code wins and the discrepancy is
> called out.
>
> **Re-reconciled 2026-08-08, and this pass was mostly about work this document
> said was still open when it had already shipped.** Three entries were stale in
> the same direction: the **translated UI** row still listed slices 3/4/5 (the
> whole body of the app) as open, when #367/#368/#372/#374/#376/#377 had
> translated all of them on 2026-08-04→06; the **disk-usage alert** was listed as
> ⬜ in three separate places after shipping hourly in #351; and the **off-box
> backup copy** was listed as ⬜ with a recommendation to build it on a Hetzner
> Storage Box, when #357 had already built it on Backblaze B2 and parked it
> pending the owner's activation. A roadmap that under-reports shipped work is
> worse than one that is merely out of date — it sends the next session to
> rebuild something that exists. Also folded in six PRs that had landed with no
> entry anywhere: #403 (need-to-use master toggle), #404 (feedback screenshots),
> #408 (systemd unit sync), #423 (Stripe checkout locale), #427 (per-field list
> caps) and #428 (persistent legal footer). What this pass did **not** find is any
> newly-discovered work: everything still genuinely open was already on the
> document, which is the part that worked.
>
> **Re-reconciled 2026-11-26** against the merged PR list and the code, again
> mostly for shipped work the document did not show. The **food storage thrust**
> (design #630, then #632 to #637, #643 to #646, #648 and #649, live 2026-11-26)
> had no row at all; the **household** row still
> read 🟡 "PR 0-2" although phase 1 has been live since 2026-11-09 (phase 2,
> shared billing, is still unbuilt); the **nutrition** row still called the Open
> Food Facts rows "next" after #609 to #611, #613 and #614 shipped them; and the LLM entries
> still described the chain as all-Gemini and the luna fallback as pending. Also
> folded in the evals scorecard (#503, #505), Claude as an eval provider (#508),
> the dark A/B arms (#504), the CI job timeouts (#647) and seven smaller PRs with
> no entry anywhere. No plan or priority changed.
>
> **Re-reconciled 2026-12-20.** Registration has been **open since 2026-12-17**, and
> this document still called it closed in six places. Also new here: the paid test
> of the Czech ads and the organic posts (Growth), the new look of the whole app
> (#677 to #735), one shopping list for the household (#782 to #791), the checks of
> billing, households and the first week with two people (#793 to #810), and the
> iPhone app, whose own document is [`docs/mobile-apps.md`](docs/mobile-apps.md).

## How to read this

- **Status** reflects what's *in the code today*, not what the notes claimed.
  - ✅ Shipped · 🟡 Partial · ⬜ Not started · 🅿️ Parked (deliberate non-goal)
- **Effort**: S (≤ half day) · M (1–2 days) · L (multi-day / needs its own design).
- **Deps**: what must land first. Chase these before starting an item.
- Items are grouped by milestone: **Alpha (last mile) → Beta → Full release**,
  plus **Cross-cutting** and **Parked**.

---

## Where we actually are

**Live at https://trymealbot.com** since 2026-03-17 (Hetzner CX23, Caddy
auto-HTTPS, UptimeRobot on `/health`), **open to everybody since
2026-12-17** with a 10-day trial.
Shipped and verified in the codebase:

- **Auth**: HttpOnly cookie + JWT (15-min) + rotating refresh tokens in an
  `AuthSession` table, CSRF double-submit, device sessions, reuse-detection theft
  alarm, `token_version` revocation. The demo is gone since 2026-12-27 (owner: there is a trial now).
- **Planning**: multi-day "Plan Ahead" generation, single-recipe "Cook Now"
  (persists as a `kind='cook_now'` 1-meal plan), selective regeneration with
  frozen meals, per-day meal-slot layouts.
- **Plan lifecycle**: generated → confirm → cook/uncook per meal (FIFO fridge
  debit + snapshot, exactly restored) → finish → **reopen/unconfirm**. **The
  fridge is what is at home** (owner, 2026-12-27): a confirmed plan's meals still
  to cook only claim food, worked out on every read (`planned_food`), so the
  fridge list, the shopping list and the next plan each get the right number. The
  Fridge shows both, „Doma teď" and „Po jídlech z plánu". A past day's uncooked
  meal claims nothing; the Fridge asks about those of the last 14 days (`PastMeals`)
  and marks the ticked ones as cooked in one go. Orchestration now lives in `plan_service` (thin
  route handlers), the state machine is unit-tested directly.
- **In-recipe UX** (shipped 2026-07-02): recipe results are **editable** in place
  — name/ingredients/steps via `PATCH /plan/.../meals/{id}` (`edit_meal` +
  `MealEditor`), including edit-after-confirm — and a **real-time cooking mode**
  (`CookMode`: tick-box checklist for ingredients/steps, fullscreen).
- **Edit telemetry** (shipped): every machine generation is persisted
  (`MachineGeneration`) and every user correction to it is captured
  (`MachineCorrection`) across plan generation, meal edits, regeneration, Cook
  Now, and receipt-scan merges — the raw data for "learn from edits". *Not yet
  consumed* in generation (see Full release → user edits as feedback).
- **Cookbook**: favorite heart (both modes; was a star until 2026-10-31), open-book popup UI + floating icon,
  RAG over favorites (all-MiniLM-L6-v2 + pgvector HNSW), auto-switch to
  cookbook-only retrieval at 100+ favorites.
- **Fridge**: inventory with expiration + need-to-use flags, receipt OCR scan,
  merge flow.
- **LLM**: `instructor`-enforced Pydantic output, retry/backoff/timeout over a
  model fallback chain, baby-food diet mode, avoid/need-to-use tested across 50
  scenarios. The in-repo default chain is `gemini-2.5-flash` → `gemini-2.5-flash-lite`
  (config.py). **The prod chain is no longer all-Gemini:** since 2026-11-01 the
  deployed `LLM_MODELS` also carries `openai/gpt-6-luna` (Responses API with
  `store=False`, #517), and the privacy policy names OpenAI (#518). Model choices
  are made on numbers: `backend/evals` is an offline scorecard over synthetic cases
  (#503, #505), Claude was added as a provider so it could be scored next to Gemini
  and OpenAI (#508), and dark A/B arms (`LLM_EXPERIMENT`, #504) run a model only if
  it is in `EVAL_APPROVED` (empty today) and its provider is in
  `DISCLOSED_PROVIDERS` (Google and OpenAI), so no experiment sends a user's request
  to Anthropic. See Cross-cutting.
- **Infra/CI**: prod compose + Caddy auto-HTTPS, non-root multi-stage images,
  one-shot `migrate` service, SSH auto-deploy (`deploy.sh` + `deploy.yml`),
  registration lock + `create_user` CLI, CI (pytest/mypy-strict/ruff/eslint/build
  /gitleaks) + Claude AI PR review (with a guard step that reds the check when
  the review did not actually complete — #184, rewritten in #230 after it was
  caught passing an errored review; unit-tested by the `review-guard` CI job),
  Dependabot auto-merge. Every `ci.yml` job has a `timeout-minutes` limit since
  #647 (2026-11-25), after a hung backend test job ran past 30 minutes with
  nothing to stop it short of GitHub's 6-hour default. #647 sized the six jobs
  that had no limit at about five times their run on #645; the five that already
  had one kept their old 5 minutes, which were not sized that way.
- **Hardening** (two `/review-for-prod` passes: #79–84 Apr, #165–173 Jul, 0
  CRITICAL): bcrypt offloaded off the event loop + constant-time login, all LLM
  templates prompt-injection fenced, untrusted input bounded, untrusted-parse
  (PDF/embedding) isolated on a dedicated bounded thread pool so it can't
  queue-starve auth, list pagination + catalog index, deps current (Python 3.14,
  node 26, plugin-react v6).
- **Mobile** (shipped 2026-07-10, #176–180): responsive across the app via a
  `useIsMobile()` hook (inline styles can't use CSS `@media`), plus camera
  receipt capture (`getUserMedia` → canvas → JPEG). Verified on a real iPhone.
- **Stability (2026-07-10→11)**: recovered a prod LLM outage — a dropped
  `jsonref` dep broke every Gemini structured-output call (#182, + a guard test
  since the mocked-LLM suite couldn't catch it); shipped LLM-chain resilience prep
  (#183); and fixed a silently-broken CI review gate — a dead `CLAUDE_CODE_OAUTH_TOKEN`
  (401) made reviews no-op green, so #184/#187 added a guard that turns a no-op
  review red (owner rotated the token, verified restored). **That guard was itself
  holed** — it counted comments across the whole PR, so any PR whose first review
  round succeeded was exempt on every later push, and it passed an errored review
  on #229. Rewritten in #230: scoped to the current run via the job backlink, and
  it measures review *content* (banner/checklist stripped) rather than comment
  length — #229's dead comment is 540 chars but only 36 of content. Replaying all
  74 `claude[bot]` comments on #185–#229 gives 71 green / 1 red (the #185 stub).
- **Billing / paygate** (LIVE 2026-07-16): Stripe subscriptions (**€4.99/mo**, or **€2.99/mo**
  billed annually at €35.88/yr; 10-day trial), a `require_active_subscription` **402** gate on the four
  generation endpoints, entitlement as a local read on webhook-mirrored
  subscription state (admin/comped bypass, monotonic out-of-order guard),
  Customer Portal, an append-only revenue ledger with **EU-OSS €10k / CZ 2M CZK
  VAT-threshold** tracking in the admin dashboard, operator email alerts at
  80%/100% (Resend, daily systemd timer), existing alpha users **grandfathered**
  (`is_comped`) so nobody was surprise-paywalled, and cancel-at-period-end UX. On
  stripe SDK 17 (`stripe~=17.0` since #618, 2026-11-21, after #551 took it to
  16.1). See the Monetization / Billing milestone below.
- **Calendar & scheduling** (shipped 2026-07-17, #220–222 + #224): plans carry an
  optional `MealPlan.start_date` (nullable; day N = `start_date + (N-1)`, legacy
  plans backfill to NULL/unscheduled), set at generation / overridable at confirm
  / reschedulable via `PATCH /plan/{id}` — editable inline on every plan in **My
  Plans** as well as from the calendar. Inline dates on day headers + catalog
  cards, plus a month-grid calendar (`PlanCalendar`, blue 📅 FAB over
  `GET /api/plan/calendar`) that shows **every meal per day**, stacked in
  day-layout order (breakfast → dinner), with reschedule-from-calendar. Built on a
  reusable `ModalShell` (#220 — which also fixed the cookbook's mobile "big edges"
  → full-screen). All date math is local-time (dodges the `new Date("YYYY-MM-DD")`
  UTC off-by-one); the calendar query is `staleTime: 0` and is invalidated on
  confirm/delete/un-confirm, so it never shows a stale month (#224 — the app-wide
  5-min staleTime used to delay a newly confirmed plan by minutes). Two pre-push
  adversarial-review passes caught 10 real bugs the test suites missed (#221/#222);
  the #224 polish itself came from real-world use, and its PR review caught 2 more.

- **Leftovers** (shipped + LIVE 2026-07-19→20, #226–229 / #232 / #234 / #235):
  "cook a bigger dinner, eat it as tomorrow's lunch". A meal can carry
  `leftover_of → {day_index, meal_index}` pointing at an **earlier** meal in the
  same plan; it consumes no extra stock, is excluded from the shopping list and
  the fridge debit, and shows its provenance in the planner and on the calendar.
  Built as a **link rather than a `meal_type` value** — an enum entry would have
  destroyed the slot taxonomy and lost *which* meal the food came from. The LLM
  never authors a link (each day is a separate call that sees only prior meal
  names, so it cannot produce a correct cross-day index); the server assigns
  deterministically and tells the model one thing: cook a double batch of that
  slot. Scaling is LLM-side because the prompt requires every step to restate its
  amounts inline, so a Python multiply would desync steps from the ingredient
  list. Shipped as 7 slices, the risky accounting landing **dormant** first:
  schema + L1–L11 invariants (#227) → shopping-list/fridge accounting (#228) →
  server-side assignment + batch prompt (#229) → group-atomic regeneration + edit
  fan-out (#232) → planner/calendar UI (#234) → flag flip (#235), on top of a
  mechanical `MealCard` extraction (#226). `LEFTOVERS_ENABLED` survives as a kill
  switch. Pre-push adversarial review caught **10 real defects** across the
  thrust that green suites missed, and mutation testing repeatedly found guards
  with no killing test — including one test that shadowed the very helper it
  claimed to cover.

- **Landed 2026-08-07→08 with no entry anywhere** (recorded here rather than
  given rows of their own, because each is a self-contained fix rather than a
  milestone): **#403** a master toggle that disables the "need to use" fridge
  feature for users who don't want it; **#404** screenshot attachments on feedback
  reports; **#408** `mealbot-unit-sync.timer`, which installs systemd units from
  the repo and closed the last surface that could merge green and never reach the
  box; **#423** pinning Stripe's Checkout/Portal `locale` from `Accept-Language`,
  because Stripe's `auto` follows browser and IP rather than the app's language;
  **#427** showing the per-field list caps in the planner instead of silently
  dropping entries past them; and **#428** a persistent footer putting Privacy and
  Terms on every screen of the SPA, not just the registration form.

- **Landed 2026-11-01 to 2026-11-22 with no entry anywhere** (same treatment as
  the bullet above): **#519/#520** the policy-change notice, so a material legal
  change bumps `MATERIAL_CHANGE_VERSION` and reaches users as an in-app banner
  and a `send_policy_notice` email, which the Privacy Policy and Terms §12 had
  promised with nothing to send it; **#535** a deploy retries a migration that
  lost a lock race to a live request instead of going red; **#539** a daily
  `mealbot-embedding-backfill` timer embeds cookbook favourites left without a
  vector; **#606** every database session runs in UTC, followed by #627 (every
  timestamp column `timestamptz`) and #628 (sqlmodel 0.0.50, binding every
  timestamp timezone-aware), both covered in the Held dependency
  upgrades row; **#612** the migrate image is built on every
  deploy, after every deploy from #606 on had failed at the migrate step; and
  **#629** google-genai 3.6 pinned to the `v1beta` API, because the `-latest`
  model aliases in the prod chain do not exist on `v1`.

**Everything below is what's left.**

---

## Milestone: Alpha — ✅ shipped (live at trymealbot.com)

Deployed and running since 2026-03-17. Server: Hetzner CX23 (Ubuntu 24.04),
code at `/opt/mealbot`, Caddy auto-HTTPS, all containers non-root, UptimeRobot on
`/health`. Registration locked then, open since 2026-12-17. Nothing left to do here.

**Operating the deployment** (reference):
- **Deploys are automatic — merging to `main` IS the deploy.**
  `.github/workflows/deploy.yml` fires on `push: branches: [main]`, SSHes to the
  box (forced `command=".../deploy.sh"`), and that runs **two** files: the
  installed copy is `scripts/deploy-shim.sh`, which pulls `origin/main` and
  `exec`s `scripts/deploy.sh` — the split exists because the installed copy is a
  COPY and drifted for months, so only the shim is ever installed and everything
  that changes lives in the repo file. A squash-merge is live on trymealbot.com
  in ~2 min, migrations included — `deploy.sh` runs `alembic upgrade head`
  **explicitly before** the container swap, so if a migration fails the old
  containers keep serving traffic (`scripts/deploy.sh:33,36`). It also reloads
  Caddy after the swap, piping the Caddyfile in on stdin — the bind-mounted copy
  inside the container goes stale on a pull (pinned inode), so reloading that
  path silently re-applies the OLD config. The compose `migrate` service also fires during
  the `up -d` swap, but on this path it's a redundant no-op safety net — **don't
  "simplify away" the explicit step**, it's what buys the zero-downtime ordering.
  Check a deploy with `gh run list --workflow=deploy.yml`. *(Caveat: a Dependabot
  **bot** auto-merge does not trigger the workflow — a normal merge does.)*
- **A deploy has a short downtime window, and it does not scale.** `up -d`
  stops the old backend before starting the new one, so the swap is a real gap;
  Caddy's `lb_try_duration 30s` re-dials across it, which is why nobody sees a
  502 today. The gap lasts as long as the slowest in-flight request, capped by
  `stop_grace_period: 30s` — and generation is awaited **inline** (the user is
  waiting for their plan), so a generation still running at 30s is SIGKILLed and
  that user loses it. **Do not "fix" this by raising the grace period:** the
  drain window IS the downtime window, so a longer grace saves one generation by
  502-ing everyone else, and under real concurrency something is always
  generating — you would pay the maximum downtime *and* still kill the request.
  The two numbers are a matched pair; change them together or not at all.
  **The scale answer is to stop trading one for the other:** deploy
  start-before-stop (a second backend replica behind Caddy, or blue/green) so
  draining costs nobody anything, or move generation to a job + polling so no
  request is long-lived. Both are real work. Revisit when deploy-time errors
  stop being theoretical — with one operator and a handful of users, the current
  pairing is the right trade.
- **Installing the shim** — one time, and only if `scripts/deploy-shim.sh` itself
  changes (it is four lines precisely so it shouldn't):
  `cd /opt/mealbot && git pull && cp scripts/deploy-shim.sh deploy.sh`. Confirm
  the forced command's path first with
  `sed "s/ ssh-.*//" ~deploy/.ssh/authorized_keys`. Editing `scripts/deploy.sh`
  needs **no** install — that is the whole point of the split.
- Access: SSH to the server (host + credentials kept in local notes, out of the repo).
- Manual deploy — **fallback only** (if deploy.yml failed, or an out-of-band change
  on the box): `cd /opt/mealbot && git pull && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`.
- Create alpha users: `docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend python -m app.scripts.create_user --email EMAIL --password PASSWORD`.
- **Changing an env var** (e.g. `ALERT_EMAIL_FROM`, `REGISTRATION_ENABLED`): edit
  `/opt/mealbot/.env`, then recreate with **`up -d`**, never `restart` — `restart`
  reuses the container's old environment; only `up -d` re-reads the changed
  `env_file`. When the stack is **healthy**, a single service is fine:
  `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d backend`.
  **If anything is already down/unhealthy, recreate the WHOLE stack** (omit the
  service name) so you don't strand caddy/frontend — see the recovery bullet
  below. Verify:
  `... exec backend python -c "from app.core.config import settings; print(settings.<field>)"`.
- **Prod down / connection refused** (recovery, learned from the 2026-07-21
  outage): the box refusing `:80`/`:443` means **Caddy is down**, not a code bug.
  Caddy proxies `/api/*`+`/health` → `backend:8000` and everything else →
  `frontend:80`, so the app needs **caddy AND frontend AND backend** all up. Fix:
  `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d` (whole
  stack), then `... ps -a`. Note **`curl localhost:8000/health` refusing is
  NORMAL** — the backend port is `!override []` in prod (not host-published), so
  it's only reachable via Caddy; test through Caddy (`curl -sI https://trymealbot.com/health`).
  Root cause was a half-up stack after a partial recreate; **avoid `down` followed
  by a partial `up -d <service>`** — it strands caddy/frontend. Disk pressure can
  cause the same crash — see the **Periodic Docker disk cleanup** item in
  Cross-cutting.

> Loose end tracked in Cross-cutting: tighten SSH access (dedicated sudo user
> instead of root login).

---

## Milestone: Beta

| Item | Status | Effort | Deps | Notes |
|---|---|---|---|---|
| **Editable results** | ✅ | — | — | **Shipped 2026-07-02.** Recipe name/ingredients/steps editable in place (`MealEditor`) via `PATCH /plan/.../meals/{id}` (`edit_meal`), including edit-after-confirm. Was the enabler for edit telemetry (now shipped) and "user edits as feedback" (capture done, consumption pending). |
| **Nicer UI** | ✅ | L | — | Done as the visual remake (December 2026): one design for the landing page, the app and the ads, with the brand manual at `/brand` and its values in `frontend/public/brand/tokens.json`. Further changes come as their own small rows. |
| **Mobile-friendly UI** | ✅ | — | — | **Shipped 2026-07-10** (#176 + on-device fixes #178/#179/#180). Inline styles can't be reached by CSS `@media`, so responsiveness is JS-driven via a `useIsMobile()` hook components branch on; tables→cards, form grids→1-col, cookbook spread→single column, cook-mode ingredients→overlay + step-swipe. On-device iPhone QA caught bugs the static pass missed (AuthBar/plan-list overflow, broken cookbook view). |
| **Camera capture** | ✅ | — | — | **Shipped 2026-07-10** (#177). "Take photo" → `getUserMedia` → canvas → JPEG (sidesteps iOS HEIC + compresses) into the existing scan flow; graceful file-upload fallback. Two adversarial-review rounds caught 6 defects (stream leak, StrictMode dead-camera, races). |
| **Scan from the clipboard** | ✅ | — | — | **Owner idea 2026-12-29, built the same day.** A button next to the camera and the file: a copied picture (a screenshot of an order) is scanned like a photo, copied text (an order confirmation, a list) like the text of a PDF receipt. Not in the Android app: Android's web view cannot ask for the clipboard (crbug.com/1271620), so there it needs a plugin of our own. |
| **Photo of groceries → fridge** | ✅ | — | — | **Shipped 2026-10-29.** The scanner has a Receipt / Food photo choice; `POST /fridge/scan?source=food_photo` uses its own prompt (the receipt prompt returns nothing for a non-receipt image) and rejects PDFs. Quantity: package sizes are read off labels, produce is counted. The model does NOT guess how much is left in an opened package, since a spike over 8 real photos showed it can't (an almost-empty 500 g sugar bag came back as 250 g). It flags `opened` instead, and the review row asks "how much is left?" with quick picks (almost nothing, ¼, ½, ¾) or exact grams. The flag is noisy between runs (sometimes a sealed bag is flagged), which costs the user a tap, not a wrong number. Idea logged by the owner 2026-10-28. |
| **Start fresh: restock the fridge after a long absence, and on first run** | ✅ | — | — | **Shipped 2026-11-11** (#586 the household's "fridge last written" clock and the ask-once endpoints, #587 several scans in one review list, #588 RestockDialog and the Fridge Start fresh button, #589/#590/#592 fixes, #591 the ask-once prompt, #593 the first-run step). One guided flow replaces the fridge list with what photos of the food at home and recent receipts show, saved as one version-checked replace with Undo, never emptied first and never counted as waste. It opens from the Fridge button, from one question once the household list has not changed for 14 days, and as a second onboarding step when a new fridge is empty (an unconfirmed email gets a pointer instead, since every scan returns 403 until then). Design: [`docs/restock-design.md`](docs/restock-design.md). |
| **Translated UI (multi-slice)** | ✅ | L | — | **✅ COMPLETE 2026-08-07 — every user-facing surface except the admin panel is translated.** **Slice 1 shipped 2026-08-04 — mechanism + Czech on the auth screens.** The app has offered 33 languages since launch, but only for what the LLM *writes*: every button, label and error around those recipes was hardcoded English, so a Czech user read Czech recipes inside an English application. `frontend/src/i18n/` now holds an ~80-line runtime (`useI18n` → `t` / `tn`, `<Trans>` for sentences containing markup) with the locale in a zustand store (`store/useLocaleStore.ts`, persisted + `navigator.languages` detection), and `components/LanguageSwitcher.tsx` in the auth panel. **Hand-rolled rather than react-i18next for one decisive reason:** 41 of the 50 frontend test files call RTL's plain `render()` instead of `renderWithProviders`, so any context-based library means editing 41 test files before translating one string — a store needs no provider. The hard parts are the platform's: `Intl.PluralRules` (Czech has **four** categories — one/few/many/other — so no `n === 1 ? a : b` helper can ever be right) and `toLocaleString` (1,5 not 1.5). **Coverage is compiler-enforced, not tooling:** `cs.ts` is typed as a complete `Dictionary` over every key in `en.ts`, so adding an English string without its Czech counterpart fails `tsc -b` and names the missing key. **The rule that matters for every later slice:** a sentence containing a link or bold run stays ONE key with `{holes}` filled by `<Trans>` — never split into fragments. Czech declension makes fragments undecidable ("Podmínky služby" → "Podmínkami služby" after "Souhlasím s"), so a fragment translated in isolation has no correct form. **One language since 2026-12-20** (owner: nobody wants the app in Czech and the recipes in English). Until then recipes had a setting of their own (`User.language`, any of 33). Now the server writes new plans, recipes and scanned names in the locale the request names, `User.language` follows the app and is what emails go by, and a stored plan keeps the language it was made in. **Slice 2 shipped 2026-08-04 — transactional email.** All four user-facing emails (confirm-address, reset-password, address-changed, feedback-credit) now go out in the recipient's language, chosen from `User.language` via `backend/app/core/i18n.py`; copy lives in `backend/app/core/email_copy.py` as a **total `TypedDict`**, so mypy fails on an English string with no Czech counterpart — the same compiler-as-coverage-tool trick as the frontend, verified by breaking it. Operator alerts (`billing_alerts`, `disk_alert`) stay English: audience of one. Two things worth not re-deriving: placeholders are `$name`/`string.Template` here rather than `{name}`, because these templates are whole HTML documents and one `<style>` block would turn every CSS `{` into a format field; and **escaping stays at the call site** — `render()` substitutes verbatim, exactly as the f-strings it replaced did. A **`locale parity` CI job** compares the frontend and backend `UI_LOCALES` declarations, since neither side can import the other and a Czech UI whose confirmation email arrives in English is precisely the seam this closes. **Slices 6, 7 and 8 have since SHIPPED, and 8 was taken out of order.** ✅ (7) the backend `detail=` strings, 2026-08-06 (#380/#383/#384) — resolved by translating in an exception HANDLER rather than threading a locale through every signature, so a raise names a KEY and not a sentence; the logged-out paths read `Accept-Language`. ✅ (8) the Czech marketing landing 2026-08-06 (#387) and the legal pages 2026-08-07 (#396), the latter with **equal authority** in both languages rather than an "English prevails" clause. ✅ (6) billing/paywall 2026-08-07 (#414), which is also where the "goes LAST" warning below came due: shipping the landing page first is precisely what made a Czech visitor land on a Czech page and hit English at the paywall, so #414 translated the whole conversion funnel (paywall, subscription banner, demo banner, password reset/forgot, invite register, change email) and fixed two defects that were not missing strings — the paywall linked Czech readers to the ENGLISH contract, and the renewal date followed the browser locale. Plan and calendar dates followed in #417, with Czech month/weekday names, a Monday-first grid, and the locative case for months inside a sentence in #420.

**✅ Slices 3, 4 and 5 — the bodies of the app — SHIPPED 2026-08-04→06, and this row claimed otherwise for four days.** They landed in the two days either side of the funnel work above, which is why the narrative here reads as if they were still pending: (3) **#367** settings, preferences, onboarding and pantry staples; (4) **#368** the planner form, diets and the EU-14 allergen labels, then **#372** the meal cards, cook mode, Cook Now and the meal editor; (5) **#374** the fridge, the item modal and the receipt scanner, **#376** the cookbook, calendar and plan catalog, and **#377** the feedback modal. `en.ts` now carries **553** keys with real namespaces behind each of them: auth 82, receipt 45, planner 44, fridge 35, prefs 31, meal 22, editor 22, cookNow 20, settings 20, cook 18, cookbook 17, calendar 16, staples 16. Count them with `grep -cE '^\s*"<ns>\.' frontend/src/i18n/en.ts`, and the total with `grep -cE '^\s*"[^"]+":'` — **anchored to the key position, and with no character class to get wrong.** These numbers took three attempts, and both wrong versions were wrong in the *measurement*, never the tree: first a prefix match that counted lines instead of distinct keys, then a `"ns\.[a-zA-Z.]+"` pattern whose class excludes `_`, so every plural-suffixed key (`fridge.batches_one`, `staples.max_other`) matched **nothing at all** and two namespaces silently shrank. The failure mode this row warns about — a component that imports `useI18n` for one string looks identical to a fully translated one — has an exact analogue one layer down, in the grep you check it with. **Explicitly out of scope:** the admin panel (~2,700 lines, audience of one) — reaffirmed by the owner 2026-08-07, including its error strings and its dates, so do not re-propose it. Untranslated components keep rendering English via fallback, so the app is fully usable at every point in the migration. |
| **Request correlation IDs (I-3)** | ✅ | M | — | **Shipped 2026-10-31.** Every backend log line is one JSON object (`app/core/log_config.py`, stdlib only) carrying the `request_id` of the request that caused it, stamped by a log-record factory from a `ContextVar` that an outermost pure-ASGI middleware sets (`app/core/request_context.py`). The id is returned as `X-Request-ID`, including on an unhandled 500 (a catch-all handler, since Starlette sends that one from outside all middleware). One line per request: method, path WITHOUT query (admin user search puts e-mails there), status, duration, client; written when the response goes out, so BackgroundTasks don't inflate it. uvicorn's loggers go through the same handler, and its access log is replaced. The parse executor copies the context into its threads. Existing log calls were not rewritten: their `key=value` messages stay greppable in `msg`, and new calls can pass `extra=` fields. Find a request: `docker compose logs backend | grep <id>`. |
| **Frontend E2E / visual regression (U-8)** | 🟡 | M–L | — | **E2E since 2026-12-20:** every PR walks a real browser from the Czech landing page through sign-up, the confirmation link and the first plan to the shopping list (`e2e/signup.mjs`, mock AI, in the required "frontend security headers" job). **Since 2026-12-23 it walks in Safari's engine as well as in Chrome** (every browser on an iPhone uses that engine, and so does the window of our app there), **and runs axe on every screen it passes**, in the light and the dark scheme, and fails on text that cannot be read or a control without a name. That covers the bugs this row was opened for (white on white in dark mode, #196). A new screen gets one `scan("...")` line there. Screenshot baselines stay unbuilt: they would catch layout shifts too, at the cost of re-approving pictures after every design change. |
| **In-app info hints — "i" hovers everywhere (U-9)** | ✅ | — | — | **Owner's preferred way to explain the app (2026-07-25):** small "i" hovers (`frontend/src/components/InfoHint.tsx`) **instead of** intro tours or coach-mark popups. The primitive is theme-robust, CLS-safe, accessible, CONSUMES Escape (safe inside ModalShell/PaywallModal/CookbookModal) and, since #486, opens toward the roomier side so it never runs off a phone screen. A hint must sit OUTSIDE its `<label>`/`<legend>` (use `htmlFor` / `aria-labelledby`), and a hint that restates its label is noise. **Rollout done 2026-10-30** (#451 planner options, #486 users, #487 admin), from a sweep that verified every claim against the code. **Each hint states backend behaviour, so a change to the code it cites must update the hint:** Confirm / Finish / Delete plan (`confirm_plan_fridge`, `finish_plan_fridge`, `delete_plan` in plan_service.py / plan.py); Shopping List and pantry staples (since Q86 Shopping shows the household's one list, `shared_shopping_list` in app/services/shopping.py, worked out on every read from the uncooked meals of confirmed unfinished plans from the user's today on, minus the fridge, the food those meals took at confirm and the staples, exact lowercase name match; its ticks live on `household.shopping_ticks` and clear when a line needs more or another meal needs it; an open draft shows its own list, what Confirm would add, from `GET /plan/{id}/shopping` (B9), with no ticks); meal-editor ingredients (editing an uncooked meal of a confirmed plan re-holds its food, `rehold_edited_meal` in plan_service.py: what the new recipe no longer needs goes back to the fridge with its dates, what it newly needs is taken as confirm takes it, a shortfall left at confirm is not topped up; a cooked meal keeps what it used; a confirmed meal's edit reaches the shared list, a draft's edit its own list); Fridge heading and Cook Now Mark as cooked (`allocate_fifo`, recipe.py cook skips `is_spice`); scan expiry (fridge.py `_scanned_item`: the purchase date, never later than today, or today, plus the FoodKeeper low end when the table gives days or weeks and the model's guess is not over three times its long end (`app/services/fridge_dates.py`), else plus the model's `shelf_life_days`; an opened pack from a photo gets no date and use soon); fridge date kinds (`DateKindHint`: a table estimate is the FoodKeeper low end, `fridge_dates.py`; the manual-add suggestion in `FridgeItemEditor` is today + `low_days` from POST /fridge/keep-time, add mode with "No" picked only); Ingredients to avoid (prompt-only, nothing re-checks); paywall allowance and trial (`usage_budget.py`, `require_generation_budget`, `trial_guard.py`); change email (auth.py re-verify gate + `token_version`); language picker (the one language for the app, new plans and recipes, and emails; a stored plan keeps its own); resend link (`void_outstanding_tokens`); trial banner (Stripe trial converts at end); admin: activation funnel, LLM calls/tokens, revenue totals (net of refunds, `SaleRefund`), €1 Accept, Comp/Deactivate/Delete vs Stripe (`stripe_service.stop_billing`), Reset onboarding (Welcome returns on Today, `Welcome.tsx`; preferences untouched) (admin.py, revenue_service.py, feedback_credit.py, `LlmUsage`). Dietary chips (sulphite hint) and the Settings toggles (always-visible prose) were covered already. **The four findings the sweep surfaced are all fixed (2026-10-31), each with its hint rewritten:** admin Deactivate stops renewal and Delete cancels at Stripe, failing closed (#491, #493); deleting a confirmed unfinished plan returns its food (#488); Reset onboarding keeps the saved preferences (#490); revenue totals and both VAT bars net out refunds (#489; it needs the `refund.*` events on the Stripe webhook endpoint, enabled in prod 2026-10-31, and a Stripe test-mode run that day confirmed the netting end to end). |

---

## Milestone: Full release

| Item | Status | Effort | Deps | Notes |
|---|---|---|---|---|
| **What a person likes to eat** | ✅ | — | — | **Shipped 2026-12-28 (owner's request).** Five short questions after sign-up (cuisines first since 2026-12-29, then breakfasts, lunches, dinners, and which days are quick), each can be skipped; who signed up before a question existed gets it once in a pop-up (`user.questions_seen`, `QUESTIONS_VERSION` in `frontend/src/utils/tastes.ts`); the same lists in Settings, Preferences. Stored in `user.tastes`, used only for that person's own plans, never stored with a plan. The week's menu gets them as a taste (each named dish once at most). **Since 2026-12-29 each cuisine gets a third of the lunches and dinners** (all of them from three cuisines on), dealt by the code (`deal_cuisines`): asked for "dishes people in Czechia cook" the model had given goulash and schnitzel to somebody who picked Italian and Asian food. **Since 2026-12-30 two more bubbles, "restaurant-style dishes" and "hearty home-style food"**; the first one changes the rule of the menu itself (`eats_as_in_a_restaurant`), because next to that same rule it did nothing. A single meal (Cook Now, one meal replaced) gets a favourite drawn by the code (`services/tastes.py`), because the small model ignored them there. **Since 2026-12-30 the days on which a meal has to be quick** (`tastes.quick`: breakfast in 15 minutes, lunch or dinner in 30; breakfasts from Monday to Friday are ticked for whoever answers): the menu and the recipe are told the minutes, and a dish whose name says it takes longer (`takes_longer` in `services/tastes.py`: goulash, broth, a bake) gives its place to a quick spare one, because the model put one on about every eighth quick day all the same. |
| **Admin: how it all works** | ✅ | — | — | **Shipped 2026-12-30 (owner's request).** A tab with a diagram of every workflow, step by step: who does it (a person, our rule, the AI, a job, another service), whether it runs, what it did in the last days, and what was measured about it. The lists are `backend/app/core/workflows.py` and `workflow_evals.py`, the numbers `services/workflow_numbers.py`; CI checks that every file and function they name exists. What the rules catch (answers sent back, dishes taken out of a menu, menus that failed) is kept as daily totals without a person (`services/rule_counts.py`). |
| **Budget mode** | ⬜ | M | tastes ✅ | **Owner's idea, 2026-12-29, for the future, the owner says when.** A plan for people who count every crown, students first: it stays away from expensive foods, cooks from cheap ones, and is still quick, simple and good. **Proposed shape:** our own table of food groups that are dear, middling or cheap (a level, not a price: we have no source of prices and they differ by shop), so the menu is told what to leave out and a finished recipe can be checked against it, the same way every time. |
| **"Which of these two would you rather eat?"** | ⬜ | M | tastes ✅ | **Owner's idea, 2026-12-28. Not started, the owner says when.** Two dishes by name, each with one light line about what is in it, and the person taps one. Optional, a few pairs at a time, "neither" and stopping always possible. **No pictures, on purpose:** a picture sells one of the two. Two uses. **(1) The person's own tastes:** what wins goes to where the questionnaire's answers already are (`user.tastes`), so plans use it with no new prompt. **(2) The app itself:** how often each dish wins over another, counted without an account (like `pagestepcount`), is the real data the parked work on odd pairings waits for: a dish of the AI's own that nearly everybody turns down shows what to stop cooking. **Proposed shape:** a fixed, hand-checked list of dishes in English and Czech with their allergens, so no AI call and no cost, and nobody is shown a dish with something they avoid. **Proposed place:** the half minute while a plan is being made, where people wait anyway, rather than one more step after sign-up. **Before it ships:** the privacy page says that the answers are counted. |
| **Real-time cooking mode** | ✅ | — | — | **Shipped 2026-07-02** (#152). `CookMode` — fullscreen tick-box checklist for ingredients/steps while cooking (`cookMode.utils.ts`, tested). |
| **Inline step timers — reach + robustness** | ✅ | — | cooking mode ✅ | **The idea is ALREADY SHIPPED (#152, 2026-07-02)** — re-proposed by the owner 2026-07-26, so this entry records what exists and what is genuinely missing rather than duplicating it. `tokenizeStepTimers` (`frontend/src/components/recipe/cookMode.utils.ts`) splits a step into plain-text and duration segments, and `CookMode` renders each duration as a `<button>` that starts the countdown — "Simmer for **10 minutes**" → tap → 10:00 — with pause/cancel, a manual-minutes fallback, a WebAudio alarm and a `Notification`. **What's actually open:** **(1) wall-clock drift — ✅ FIXED 2026-07-26 (#319).** The countdown was a `setInterval` 1-second decrement over React state, so it measured *ticks fired*, not *time passed* — a backgrounded tab (throttled to ~1/min) or a locked phone silently stalled it, and a 20-minute timer set down on the counter would never ring. `remaining` is now derived from a stored `endsAt` deadline: the interval only triggers a re-render and every tick recomputes from the clock, so a throttled or fully suspended interval costs display smoothness, never accuracy. A `visibilitychange` sync corrects instantly on return (and fires the alarm if it expired while away) rather than waiting for the next tick, and pause re-projects the deadline so paused time isn't charged to the timer. Three of the four new tests fail against the old implementation. **Caveat — background alarm 🅿️ PARKED by the owner 2026-07-27, after scoping it.** The alarm cannot *ring* while the phone is locked. Earlier notes here said "needs a service worker", which is **wrong and worth correcting**: a service worker alone cannot do it, because an idle SW is killed and its timers die with it. The web offers exactly two routes, both verified rather than assumed: **(a) Notification Triggers** (`showTrigger`/`TimestampTrigger`), the only API that schedules a local notification with no server — **dead**, per Chrome's own doc banner: *"The development of Notification Triggers API … has ended. It wasn't clear that we could provide consistent and reliable experiences across platforms."* **(b) Web Push** — real but an `L`: service worker + VAPID keys in the prod env + a push-subscription table + a backend scheduler firing at the deadline, and on iOS it works **only for a Home-Screen install** (a plain Safari tab has no `PushManager`). Apple did announce it was removing EU Home-Screen web apps under the DMA, then [reversed on 2024-03-01](https://techcrunch.com/2024/03/01/apple-reverses-decision-about-blocking-web-apps-on-iphones-in-the-eu/), so an EU iPhone *can* do this — but only after the owner installs the app and grants permission. A third, lighter option exists (a silent looping audio track keeps the page alive through a lock, the same mechanism that lets music keep playing, so the existing WebAudio alarm sounds) at the cost of hijacking the phone's audio session and some battery. **The owner weighed all three and chose none of them 2026-07-27** — the timer is always *correct* and alarms the moment you look at it, and that is deemed enough. Don't re-open without a fresh ask; the research is done and recorded here. (`navigator.wakeLock` already keeps the screen awake while cook mode is open, which avoids the common case.) **(2) English-only parsing — ✅ FIXED 2026-07-26 (#318).** Reported by the owner from a real Czech plan: "5 minut" rendered as inert text. The regex was `hours?\|hrs?\|minutes?\|mins?` with a trailing `\b`, and `\b` cannot sit between "min" and "ut" — so the feature was not merely degraded for non-English users, it was **completely dead** for every plan they had ever generated. Fixed by a multilingual time-word table matched with a Unicode `(?![\p{L}\p{N}])` boundary (a lookAHEAD — lookbehind only reached Safari 16.4, and an unsupported construct would throw at import and take cook mode down). The guard is scoped to space-delimited scripts, because CJK/Thai/Hangul always have a letter after the unit ("5分間煮る"). Matching is language-agnostic rather than keyed on the live `language`, since plans freeze their steps into `response_json` while the preference stays mutable. Picked up seconds, decimal commas ("1,5 hodiny"), NBSP, and compound binding ("1 hodinu 30 minut" → one 90-min token) in the same pass. Still unmatched by choice: ranges ("10–12 minutes" arms the upper bound) and spelled-out numbers. **(3) One timer at a time, (4) cook-mode-only reach, (5) timer dies with the modal — ✅ ALL FIXED 2026-07-26 (#321).** These were one problem wearing three hats: the timer was a `useState` inside `CookMode`, making it a property of the *modal* rather than of the cook. Timers now live in an app-level `CookTimerProvider` (`frontend/src/contexts/CookTimerContext.tsx`), so **(5)** closing the overlay to check the fridge no longer destroys a running countdown; **(3)** tapping a duration ADDS a timer instead of replacing the running one, with one shared interval driving all of them (cost does not scale with count) and the alarm treated as a property of the set — it rings while any finished timer is unacknowledged; and **(4)** a `FloatingTimers` bubble makes them reachable from anywhere once cook mode closes, auto-hidden while it is open (reference-counted, so a StrictMode double-mount can't strand it) and anchored bottom-LEFT because the cookbook/calendar FABs own bottom-right. Verified clearing the FAB column at 375px with no horizontal scroll, 7.83:1 contrast identical in both colour schemes. **✅ Final sub-item done 2026-07-26 (#331):** `RecipeSteps` — the plain step list in `MealCard` / `CookNowForm` / `CookbookModal` — now makes durations tappable too, so a timer can be started while *reading* a recipe, not only while cooking it. Opt-in per call site via `timerLabel` (omit it and the list stays plain text, which is what a step list with no meal context should do). Deliberately **not** cook mode's green chip: that lives on cook mode's own pinned dark surface, while this list renders on the planner's light card, the cookbook's parchment AND the adaptive page — `#4ade80` is ~1.7:1 on white. The affordance is `color: inherit` + a dashed underline, legible on every surface by construction (same reasoning as `DietarySelector`'s unselected chips); measured 10.26–17.94:1 across all three surfaces in both colour schemes. The same pass split the timer context into stable **actions** vs per-second **state**, because a step list subscribing to the whole context would have re-tokenized every step once a second while any timer ran — and that also stopped `MealCard` re-rendering on every tick via `useReopenTarget`. |
| **Leftovers** | ✅ | — | — | **Shipped + LIVE 2026-07-19→20** (#226–229, #232, #234, #235). "Cook a bigger dinner, eat it as tomorrow's lunch." Modelled as a **LINK**, not the `meal_type` enum value the notes proposed: `PlannedMeal.leftover_of → {day_index, meal_index}`. An enum value would have destroyed the slot taxonomy (a reheated roast is still a main course) *and* lost which meal the food came from, making portion scaling, shopping-list dedupe and calendar provenance impossible. The LLM never authors a link — generation is one call per day and sees only prior meal *names*, so it structurally cannot produce a correct cross-day index; links are assigned server-side and the model is told exactly one thing: cook a double batch of one slot. Scaling is LLM-side, never a Python multiply (the prompt requires every step to restate its amounts inline). See the ✅ entry in "Where we actually are" for the full slice list. |
| **Token-usage tracking** | ✅ | — | — | **Shipped 2026-07-12 (#189)** as Phase 1 of the Admin epic (below): `LlmUsage` capture + `GET /api/usage/me` + the admin stats surface it in a dashboard. Was the prereq for the paygate (now shipped + live). Since 2026-12-20 the calls of a failed request are recorded too, so they count against the monthly cap. The paygate bills a **flat subscription**, not per-usage, so the `LlmUsage` lower-bound caveat doesn't affect billing. |
| **Paygate** | ✅ | — | — | **SHIPPED + LIVE 2026-07-16** — see the **Monetization / Billing** milestone below. Flat **€4.99/mo** (or **€2.99/mo** billed annually) subscription, 10-day trial — repriced #287, trial cut #267, not usage-metered, so the per-call-billing-exactness caveat never applied. #199–202 + #211–213. |
| **SEO + usage stats** | ✅ (SEO) / ⬜ (stats) | S / M | — | **SEO SHIPPED 2026-07-26→27 (#309, #312).** The "React SPA isn't crawler-friendly without SSR/prerender" caveat this row used to carry is now architecturally dead: `/` is a **static HTML** marketing page (866 lines, no JS needed to read it) and the SPA moved to `/app`, which carries `robots: noindex`. Real meta/OG/Twitter tags, FAQPage JSON-LD, self-hosted favicons and `robots.txt` all landed. The preview picture (`og.png`, and a Czech `og-cs.png` for `/cs`) and `sitemap.xml` came later. "Usage stats" (⬜) still overlaps token-tracking and is unrelated to SEO; split it out if it ever gets picked up. |
| **User edits as feedback** | 🅿️ | M | **usage data** | **PARKED 2026-07-20 — not enough data to learn from.** The capture half is shipped and keeps running (`MachineGeneration` + `MachineCorrection` record every generation and every user correction across plan/meal-edit/regen/Cook-Now/receipt), so nothing is lost by waiting — the corpus accumulates in the background. What's missing is *volume*: the app has very few active users, so consuming corrections now would fit a model to a handful of one-person quirks and make generations **worse**, which is a real risk on a paid product. Parked deliberately, not deprioritised: this is still the differentiator the telemetry was built for. **Un-park when** there's meaningful correction volume (check the admin dashboard's activity/generation counts). Remaining work is then the design choice — prompt context vs few-shot examples vs a per-user preference signal — plus consumption in `meal_planner`/`recipe_retriever`, which read no correction tables today. Gated on usage, and usage is gated on marketing (below). |
| **Shared recipe pool: a second, anonymized search over other accounts' recipes** | ⬜ | M | open registration, many accounts | **Owner idea 2026-11-08 (check-in Q19), backlog until public registration opens.** Since #574 the recipe examples (`USE_RAG`, `False` by default in `backend/app/core/config.py`) come only from the household's own cookbook, because a saved recipe can carry text someone typed. The owner wants two searches: (1) the household's own cookbook with full detail, which steers plans toward what they liked, as #574 does; (2) a shared pool across all accounts, for ideas, with notes, diets, allergies and anything personal cut. **Why later:** with two accounts the pool is the owner's own cookbook (one cookbook once they share a household), so it cannot suggest anything new; it pays off only with many users. **Safeguards to build in:** (a) fill the pool only from the model's original text, which `MachineGeneration.output_json` keeps before any edit, never from what a user typed. Cutting a notes field is not enough, since a note can be typed into the steps. The link from a saved meal to its original is per plan at most (`MachineGeneration.meal_plan_id`, NULL on plan-less surfaces), so the pool needs a per-meal link or its own copy taken when the meal is saved; (b) no diet or allergy data in the pool. Allergies are health data (Art. 9, the reason for the consent box), and with few contributors a recipe without peanuts points at a known person; (c) switch the pool on only once enough distinct accounts contribute; (d) one line in the privacy policy, en and cs (the Czech page is hand-edited), saying saved recipes, in the model's original wording and without diets or allergies, can be sent as examples in other accounts' requests to the LLM providers the policy names, with a material-change bump if it ships after launch. **Measure first** whether examples improve plans at all, for example as an arm in the `backend/evals` scorecard. |
| **Plans ↔ calendar dates** | ✅ | — | — | **Shipped 2026-07-17 (#220–222, polished in #224).** `MealPlan.start_date` (nullable date; day N = `start_date + (N-1)`, backfills NULL/unscheduled), set at generation (`?start_date=`) / overridable at confirm / reschedulable via `PATCH /plan/{id}` — editable inline on every plan in **My Plans** as well as from the calendar; inline dates on day headers + catalog cards; a month-grid calendar (`PlanCalendar`, blue 📅 FAB) over `GET /api/plan/calendar` showing **every meal per day** stacked in day-layout order (breakfast → dinner), with reschedule-from-calendar and no stale-month lag (`staleTime: 0` + invalidation on confirm/delete/un-confirm). Built on a reusable `ModalShell` (#220 — which also fixed the cookbook's mobile "big edges" → true full-screen). Two pre-push adversarial-review passes caught **10 real bugs** across #221/#222 that the test suites missed. **Unlocks leftovers + real scheduling.** |
| **Something's left after cooking** | ✅ | S | — | **Owner-requested 2026-12-29.** A cooked meal has a button "Something's left": how many portions, and whether they go in the freezer. Today and the fridge list them with the last day to eat them (2 days, dishes with rice 1, counted from the plan's day unless they say it was cooked only today; out of the freezer 1), what is frozen stands only in the fridge, and "Not cooking today" asks how many of those portions are eaten instead. Two columns on `mealentry`, `services/rests.py`. Not the planned leftovers above: no plan, portion or shopping list changes, and planning does not count with them. No notification on the last day yet: the app has none but the cooking timer's. |
| **Bigger leftover batches (cook once, eat 3×)** | ✅ | — | leftovers ✅ | **SHIPPED 2026-08-09.** The three limits now come from a `LeftoverPolicy` chosen by DIET, not raised globally: `ADULT_LEFTOVER_POLICY` is byte-for-byte the old behaviour (1-day lookback, no fan-in, 2 links) and `BABY_FOOD_LEFTOVER_POLICY` gets a 3-day window, fan-in up to 2 dependents, and 4 links. The prediction in this row held — it needed almost no new machinery: the invariants already permitted fan-in (L11) and `portions_for_day` already computed `1 + fan-in count`; only `plan_leftover_links` declined to emit it. ⚠️ **Two things worth knowing before touching it again.** (1) The adult policy's `max_per_source=1` is *belt and braces only* — `lookback_days=1` already makes fan-in structurally impossible, so a test asserting adult no-fan-in passes even with the cap deleted; `test_max_per_source_is_what_stops_fan_in__not_just_the_lookback` is the one that actually reaches it. (2) `max_per_source` above 2 pushes portions past 3 — fine for the prompt now (it states the multiplier as a number since this PR), but re-read the batch block before assuming a 5× batch still reads sensibly to a home cook. **Not done:** the same relaxation for other batch-cooked diets (chilli, stews) — nothing has asked for it. |
| **Pantry staples ("always have") list** | ✅ | — | — | **Shipped + LIVE 2026-07-24 (#273).** A per-user `PantryStaple` list (salt/oil/flour…) excluded from `compute_shopping_list_from_plan` so household staples stop landing on every list. The exclusion is applied **at generation time only, in BOTH the initial (`generate_plan_days`) and regenerate (`regenerate_plan`) paths** — keyed per-user, dropped alongside spices — so existing plans' frozen `response_json` lists are never rewritten *and* staples don't reappear after a regenerate. `GET/PUT /api/staples` (auth-scoped, 200-item cap, case-insensitive dedup, no unique constraint), `PantryStaple` table (StockItem-shape minus stock fields, no `ondelete` → `delete_user` purges it), `PantryStaples` chips panel under the Fridge. Two-theme verified; a reusable App.test.tsx QueryClient-stub gotcha was caught + fixed. |
| **Shopping list export / check-off** | ✅ | — | — | **Shipped + LIVE 2026-07-24 (#280).** **One list for all plans (Q86, owner feedback 2026-12-18):** Shopping and the right panel now show the household's one list over every confirmed unfinished plan, worked out live by `GET /api/shopping` (uncooked meals from the user's today on, minus the fridge and the staples), with ticks on the household that clear when a line needs more or a new meal needs it, and „Nakoupeno vše“ with Undo (no fridge change); an open draft shows its own list, what Confirm would add, with no ticks (B9, #788). The list was a dead-end static `<ul>` — people retyped it or squinted at a phone in the aisle. Added **Copy** (plain-text clipboard), **Share** (Web Share, **feature-detected on `navigator.share`** — not gated on viewport, so a capable desktop gets it too; unsupported contexts fall back to the always-present Copy), and **tickable check-off** with strike-through. Ticks were ephemeral component state (no backend, per the v1 call); B3 (2026-12) saved them on the plan; since Q86 (#782) they live on the household's one shared list (`household.shopping_ticks`, `PUT /api/shopping/ticks`) and the per-plan endpoints are gone (#790, and the `mealplan.shopping_ticked` column is dropped). Frontend-only — consumes the already-frozen `shopping_list`, no backend/API/DB/LLM change. Delivers most of the practical value of **rohlik.cz integration** (L, below) at a fraction of the cost. Two-theme verified (`#111` on `#fff`, ~18.9:1 both schemes); the AI review's two non-blocking nits (struck-item contrast → WCAG-AA `#6b7280`; a leaking `navigator` test stub) were fixed in the same PR. |
| **Pieces instead of grams where it makes sense** | ✅ | — | — | **SHIPPED 2026-07-26 — schema+prompt+aggregation (#332) → table, preference and display (#334).** Grams stayed canonical exactly as scoped; the whole feature is a rendering choice over `quantity_grams`, so the FIFO debit, cross-meal aggregation and leftover scaling are untouched. **Trap (a) — name matching — turned out to be the crux and is solved differently than "an English table":** ingredient `name` is written in the user's language, so the model now emits a separate lowercase-singular English `canonical_name`, and the table is keyed on that. Without it the feature would have been dead for the (Czech-speaking) owner — the same trap that killed cook-mode timers in #318. The model proposes a NAME, never a count: the count is derived from grams ÷ a curated typical weight, an unrecognised key falls back to grams, and the key is treated as untrusted since it also arrives on the client-submitted Cook Now / edit / favorite paths. **Trap (b) — edit round-trip — sidestepped rather than solved:** the fridge, receipt-merge and meal editor still read and write grams, so a display rounding can never write back and rewrite stock; only read-only surfaces (ingredient lists, shopping list, and the list's Copy/Share text) show pieces. **Trap (c) — surface count — held the v1 scope** to those. A ±20% plausibility band absorbs real produce variation and anything outside it (half an onion, >24 items, unknown key) renders grams. Preference is `User.show_pieces`, default OFF — flipping every existing user's shopping list to a different unit unasked reads as a bug. **`measurement_system` now exposed too (#336)** — the entry below predicted it would be nearly free, and it almost was, except that exposing it made a latent prompt bug reachable: the templates interpolated the value raw, so the long-legal `"none"` rendered as *"Use none measurement system in steps"*, an instruction the model cannot follow. Nothing could set `"none"` before (no UI, default `"metric"`), so it had never fired. Both templates now branch on it, three parametrized tests pin the wording per value, and the Settings control offers Metric / Imperial / Match-my-language. **Original entry:** **Owner idea 2026-07-26.** Every amount the user reads is grams: `IngredientAmount.quantity_grams` is the only quantity the model ever emits and `IngredientsList` renders it verbatim, so a plan card says **"eggs (120g)"** and a shopping list says "eggs 480g" instead of "2 eggs" / "8 eggs". The mock fixtures show the failure mode exactly — `{"name": "lemons", "quantity_grams": 30}`. Recipe *steps* are already fine (the prompt forces self-contained natural units: "Add 200 g flour and **2 eggs**"), so this is specifically the **structured ingredient / shopping / fridge lists**. **The owner's instinct is right — keep grams canonical and convert at DISPLAY time.** Grams are load-bearing arithmetic everywhere: FIFO fridge debit, cross-meal shopping-list aggregation, leftover portion scaling, staples/spice exclusion, the 30 kg sanity validator — and "half an onion" does not aggregate. Shape: a curated **name → typical piece weight** table (1 egg ≈ 60 g, 1 lemon ≈ 100 g, 1 onion ≈ 150 g), one shared formatter, a per-user preference; anything that doesn't map, or doesn't land near a whole multiple, keeps showing grams. **Ground the table rather than hand-writing it** — USDA FoodData Central publishes standard portion gram weights, so this is another instance of the **evidence-grounded direction**, not a new mechanism. **Three traps:** (a) **name matching is the hard part**, and it's the same problem `allergen_screen.py` already solves (whole-word, plural-tolerant) — including inheriting its English-only limit, while `language` lets the model name ingredients in Czech; (b) **edit round-trip** — `MealEditor`, `FridgeItemModal` and the fridge take *gram* input, so a display rounding must never write back ("130 g onion" shown as "1 onion" saved as 150 g would silently rewrite the user's stock); keep the stored value authoritative; (c) **surface count** — grams render in ~8 places (plan cards, cookbook, shopping list, fridge, receipt-scan merge, cook-mode overlay, editor), so scope v1 to the shopping list + ingredient lists or this is an L, not an M. **Considered and rejected as the primary mechanism:** having the LLM emit a `count`/`unit` alongside grams — cheaper, but an unverifiable hallucinated count on a paid product is what the structured-output rule exists to prevent; the defensible hybrid is model-proposes / table-validates. **Free adjacent win:** `User.measurement_system` ("none"/"metric"/"imperial") already exists end-to-end — column, `PATCH /api/users/me`, prompt variable — but **no UI exposes it**, so every user sits on the "metric" default. The pieces toggle belongs beside it in `PreferencesForm`, and surfacing the existing one costs almost nothing. |
| **"Repeat this week" / plan templates** | ✅ | — | calendar dates ✅ | **SHIPPED 2026-08-09 (#437 backend, #439 the Repeat button on every plan card).** Verbatim copy, no LLM call — the cheaper option this row recommended. `services/plan_repeat.py` recomputes the shopping list against the CURRENT fridge/staples/`include_spices` rather than copying the old one, so a repeat buys what you actually still need. Refuses a source whose `kind != "planned"`. |
| **Waste tracking** | ✅ | — | — | **SHIPPED 2026-08-09, both surfaces (#440 fridge removal, #441 finish-plan expired review).** Opt-in via `User.waste_tracking_enabled`, **off by default and enforced server-side** — a disabled user gets `{"recorded": 0}` for a non-empty post. Capture is ungamified and skippable exactly as this row asked: the fridge question rides the removal confirm the user already gets, and the finish-plan review is machine-derived and dismissable in one click. ⚠️ **`WasteRecord` is WRITE-ONLY on purpose and carries a DELETE-BY tripwire** — the signal is a time series that cannot be backfilled, so capture ships before any reader; if nothing consumes it within a couple of months of 2026-08-09, delete the table. ⚠️ **`still_fine` rows are NOT waste** — they are the denominator, so any query that sums "waste" must filter on `reason`. The advertisable number this row wanted needs that consumer, which does not exist yet. |
| **Nutrition / macros** | ✅ | M–L | — | **Picked as the next feature 2026-11-11 (check-in Q22). Design and data-source comparison: [`docs/nutrition-design.md`](docs/nutrition-design.md). Source: Ciqual 2025 (Etalab 2.0), the owner's choice 2026-11-12 (Q23), with every other design default kept (Q25). PR 2 (the weight rule in the prompt, `grams_basis` on each meal, #595) shipped; PR 4 (the calculation and `GET /api/plan/{id}/nutrition`, #597) shipped ahead of the Ciqual table. PR 3, the reviewed table (#600: 372 English and 1,129 Czech ingredient keys, about 91% of eval ingredient grams other than water), shipped after the owner's review of its rows (2026-11-15), followed by the Terms paragraph (PR 5, #596) and the opt-in setting with the per-meal chip and panel (PR 6, #599). The per-person day total in the day header (PR 7, #602, 2026-11-15) completes v1. The label round (#607, 2026-11-15) checked the Czech gaps against Czech and Slovak Open Food Facts labels and counted most of them on near Ciqual foods (kysané zelí, bryndza, potato knedlík, uzené, tvaroh by fat level), and #608 credited Open Food Facts in the notes that quote those labels. The Open Food Facts file under ODbL for the foods Ciqual has nothing close to (check-in Q30, designed in #609 as the design doc's "Open Food Facts label rows" section) shipped as OFF 1 to OFF 4: a plan-end nutrition sources box (OFF 1, #610), food ids that name their source (OFF 2, #611), the provenance cells, ODbL notice and plan-end lines (OFF 3, #613), and the label-median rows for houskový knedlík, odtučněný and jemný tvaroh and cottage in `backend/data/nutrition/off/`, with the Terms sentence and the licence (OFF 4, #614, 2026-11-21). The other follow-ups are listed, unscheduled, at the end of the design doc's PR slices.** `diet_type` already offers `high_protein` / `low_carb` but only nudges the prompt — the user never sees whether it worked. ⚠️ **Accepted with a caveat:** doing this properly needs a real food database (see the design doc), because LLM-estimated macros presented as fact on a paid, health-adjacent product is a liability. If it ships on LLM estimates alone, label them clearly as approximate and keep them out of anything that reads as medical/nutritional advice. Scope the data source before writing code. **An instance of the evidence-grounded product direction** (see that section) — its composition data (Ciqual 2025 recommended in docs/nutrition-design.md) belongs in the same shared reference KB. |
| **Food storage times and cooking temperatures** | ✅ | — | — | **SHIPPED + LIVE 2026-11-26.** Design PR #630 ([`docs/food-storage-design.md`](docs/food-storage-design.md)), approved by the owner 2026-11-22 (check-in Q36), built in 7 slices: (1) food past its date is left out of plans and Cook Now (#632); (2) neutral Czech date labels instead of the statutory use-by words (#633); (3) keep-and-reheat lines on leftovers, with the Terms paragraph "Storage times and cooking temperatures" (#634); (4) `date_kind` on every fridge date, with "Keep it" offered only for best-before (#635); (5) the data in `backend/data/storage/`, first the cooking-temperature rules and every food's cook category (#636), then FoodKeeper v128 fridge times for 133 foods (#644, #645); (6) scanned food dated from the FoodKeeper low end, with an opened pack from a photo never dated (#646), then a FoodKeeper suggestion on a manual add and a kind label on every date (#648, #649); (7) cooking temperatures in cook mode (#637), extended to whole birds and bone-in pieces (#643). Every figure follows one rule: the strictest among the EU, UK and Czech authorities, and a US figure only where none of them gives a number, labelled as US guidance. Left out of v1 by owner decision 1: freezer times, after-opening times, and any AI "is this still good?". The paid legal read of the Terms sentences is a Launch readiness row. **An instance of the evidence-grounded product direction** (its food safety & storage surface). |
| **Dietary restrictions & allergies — combinable + first-class** | ✅ | L | — | **✅ COMPLETE 2026-07-25 — all 5 slices shipped + deployed (schema #283 → reference layer #285 → prompt redesign #288 → allergen screen #291 → multi-select UI #296). The paid differentiator is now live end-to-end: a user declares combinable diets + EU-14 allergens in the UI, generation composes the cited reference layer as hard constraints, and every output is deterministically screened (reject→regenerate, fail-closed).** **🔬 RESEARCH GROUNDWORK DONE 2026-07-23 — [`docs/dietary-reference.md`](docs/dietary-reference.md) v1.1** (source-cited: the EU-14 allergen table + the legal "products thereof" derivatives rule, dietary-pattern definitions with evidence tiers, combination-risk rules, and the labelling/liability backbone — every claim confidence-marked ✅/🔶/✍️). **SLICE 1 (schema + backward-compat) SHIPPED + DEPLOYED 2026-07-24 (#283, merge 3e059e3):** `diet_type` (single) is now a combinable `diet_types` set + a structured `allergens` field (EU-14), backward-compatible and behaviour-preserving — see `backend/app/core/dietary.py` (the `DietType`/`Allergen` enums). At slice 1 this was the **data-contract foundation only** — nothing consumed the new fields yet (prompt/screen/UI were later slices, all since shipped). **SLICE 2 (cited reference layer) SHIPPED + DEPLOYED 2026-07-25 (#285, merge 51aa6c4):** `backend/app/core/dietary_reference.py` encodes `docs/dietary-reference.md` keyed on the enums — the EU-14 allergen derivative sets ("products thereof"), the 13 Part-2 dietary patterns (tier/nutrient-risks/citation/confidence), and the Part-3 combination rules — plus `resolve_dietary_context()` (exact keyed lookup) exposing `allergen_terms()` for the screen and `prompt_lines()` for the prompt. **SLICE 3 (prompt redesign) SHIPPED + DEPLOYED 2026-07-25 (#288, merge b15af1c):** generation now composes the full reference layer — each selected diet's definition, each allergen with its derivative-exclusion list, and any Part-3 combination note — as HARD CONSTRAINTS via a shared `_dietary_constraints.jinja` included by both meal-plan templates, replacing the single `— Diet type:` line (the four app-specific diets balanced/high_protein/low_carb/baby_food are handled explicitly since they aren't reference patterns). **SLICE 4 (deterministic allergen screen) SHIPPED + DEPLOYED 2026-07-25 (#291, merge 5471ba1):** `backend/app/services/allergen_screen.py` scans every generated ingredient against the declared allergens' term sets and regenerates on a hit, FAILING CLOSED if never clean — the guarantee behind "screened against the EU-14". Precision matching (whole-word + plural-tolerant + `-free`/vegan/gluten-free qualifiers + span-aware safe-compounds) so a dairy-free plan doesn't loop on "coconut milk"; sulphites are prompt-only; skipped in mock mode; INERT until slice 5. A **22-defect adversarial safety review** hardened it before merge (14 on the screen incl. the critical gluten gap, 7 on the fixes, 1 from PR review). **SLICE 5 (multi-select UI) SHIPPED + DEPLOYED 2026-07-25 (#296, merge bff2f0b):** the frontend chips that let users declare combinable diets + EU-14 allergens, wired store→request→backend into the deterministic screen — the moment the whole backend stack switched on for real users. A reusable, theme-safe `DietarySelector` (unselected chips adaptive `color: inherit` on transparent, selected chips explicit accent + white, identical borders so toggling causes no CLS), a `v0→v1` `usePreferencesStore` persist migration widening the legacy single `dietType` into the combinable list (no data loss), and a "helper, not a guarantee — always check labels yourself" disclaimer (never "safe"). A pre-push adversarial review + the Claude PR review caught a real cap mismatch (the 17-diet UI met a hardcoded backend cap of 12 → now derived `_MAX_DIET_TYPES = len(DietType)`, so "select all" always validates) plus two FE→BE wiring-coverage gaps, all fixed before merge. The research groundwork (`docs/dietary-reference.md`) is the input the reference-layer slice below builds on, and already de-risks the safety/liability design. **Owner-flagged 2026-07-21 as a likely marketing hook / paid differentiator.** Before slice 1, `diet_type` was **single-select** (`balanced/high_protein/low_carb/vegetarian/vegan/baby_food`) — you **couldn't stack** restrictions, and only `baby_food` has real prompt rules (INFANT FOOD MODE, `meal_plan.jinja:50`); allergies are handled *only* as a free-text `avoid_ingredients` list dropped into the prompt (`meal_plan.jinja:47,74`). Real households have **combined** restrictions (vegan + gluten-free + nut allergy), and the common ones are missing: **gluten-free, dairy-free/lactose-free, nut-free, egg-free, shellfish-free, pescatarian, keto, paleo, Mediterranean, halal, kosher**. **Why it's strategic (owner's thesis):** reliable *multi*-restriction planning is a growing, underserved pain — allergies/intolerances keep rising — and people juggling several restrictions have high willingness to pay and low tolerance for a generic recipe app. It's a real reason to choose *and keep paying for* this, so it bridges product ↔ Growth (a headline for the landing page + campaigns, and a retention driver). **Shape:** `diet_type` (single) → a **combinable set**; a **structured `allergens` field, distinct from taste-`avoid`** (allergies are safety-critical hard constraints, not preferences); expand the option list; redesign the prompt to compose multiple constraints coherently and **detect/warn on conflicting or near-impossible combos** (keto + vegan is very tight); frontend goes single-dropdown → multi-select chips. ⚠️ **Safety caveat (cf. Nutrition/macros):** an LLM recipe labelled "nut-free" that hallucinates a nut is a genuine liability on a paid, health-adjacent product. "Ask the LLM to avoid synonyms/hyponyms" (rule 74) is **not** a guarantee for allergens — add a **deterministic post-generation screen** (scan output ingredients against declared allergens + a synonym list; reject → regenerate on a hit) plus clear "verify labels yourself · not medical advice" disclaimers. Backward-compat: existing plans store a single `diet_type` in `response_json` — read them without breaking (validate-on-write / degrade-on-read, as leftovers does). **This is an `L` because it's several concerns — when picked up, ship it as sequential, independently-shippable slices** (like the leftovers/paygate thrusts): schema + backward-compat first (**✅ SHIPPED #283** — `app/core/dietary.py` + combinable `diet_types`/`allergens` on the request models), then **the curated, sourced reference layer** (**✅ SHIPPED #285** — `app/core/dietary_reference.py` encodes the allergen/diet-pattern table + Part-3 rules keyed on the enums, with `resolve_dietary_context()`; both the prompt and the screen depend on it, so it came early), then the prompt redesign (**✅ SHIPPED #288** — the reference layer composed into both meal-plan prompts as hard constraints via `_dietary_constraints.jinja`), then the deterministic allergen screen (**✅ SHIPPED #291** — `app/services/allergen_screen.py`, reject→regenerate, fail-closed), then the multi-select UI (**✅ SHIPPED #296**). All five slices are now shipped — the sequential, independently-shippable approach held.<br><br>**Ground it in real science, not ad-hoc labels (owner's follow-up — this is also the marketing point). ✅ This research is DONE — [`docs/dietary-reference.md`](docs/dietary-reference.md) v1.1.** It bases the allergen model and the option taxonomy on *recognized standards* rather than a hand-written list: **EU FIC Reg. (EU) No 1169/2011 — the 14 major allergens** (cereals w/ gluten, crustaceans, eggs, fish, peanuts, soy, milk, tree nuts, celery, mustard, sesame, sulphites, lupin, molluscs) as the legal baseline (the operator is EU/CZ), with the US **"Big 9"** (FASTER Act) as the mapping for US traffic — each expanded to its **derivatives/synonyms** (milk → whey/casein/lactose/ghee; wheat → gluten sources). For dietary *patterns*, use established definitions and note their evidence tier: medically-defined (coeliac→gluten-free, lactose intolerance, **low-FODMAP** per the Monash protocol, diabetic/low-GI), strong-evidence patterns (**Mediterranean**, **DASH**), and lifestyle/ethical (vegan/vegetarian/pescatarian, halal, kosher). Encode this as a **curated, sourced reference layer** (structured data, a citation per rule) and feed the *relevant slice* into the LLM as authoritative context — RAG-style, keyed on the user's selected restrictions — so the model reasons from a vetted definition ("nut-free" = the EU-14/Big-9 tree-nut set + derivatives, not the model's guess); the **same table drives the deterministic output screen**. Nutrition surfacing (if built) can be backed by **USDA FoodData Central / EuroFIR** composition data. ⚠️ **Marketing must stay transparency, not medical endorsement:** "every recipe is screened against the EU 14 major allergens and their derivatives" is a concrete, checkable trust claim the safety-conscious audience actually cares about — *far* stronger than "AI meal plans"; but never "safe for your allergy" / "clinically approved", which invites exactly the liability the screen + disclaimers exist to bound. |
| **Household / shared account** | ✅ | L | — | **Phase 1 is LIVE in prod since 2026-11-09** (`HOUSEHOLDS_ENABLED` on; `GET /api/config` returns `households_enabled: true`, checked 2026-11-26). **Designed 2026-11-02; full design in [`docs/household-design.md`](docs/household-design.md).** **Phase 1 slices, all merged 2026-11-02 to 2026-11-08:** PR 0 export (#531), PR 1 `household_01` (#532, every account has a household), PR 2 `household_02` (#534, kitchen tables keyed by household, lock keyed on the household, per-member drafts), PR 3 the plan's health data in `planhealth` rows, saved per-person diet profiles and the eaters a plan is cooked for (3s #542, 3a #544, 3b-1 #547, 3b-2a #548, 3b-2b #552, 3b-2c #555/#556/#557), PR 4 fridge and staples version tokens (#559 API, #560 client), PR 5 invites, leaving, joining and account deletion (#562 to #566), PR 6 the Settings Household section, the profile editor and the eater pickers (#567, #568, #572, #573), and PR 7 the legal texts and the consent bump (#578). Two or more accounts share one plan list, fridge, staples and cookbook; login, billing, consent and preferences stay per person. Phase 1 (the owner and his wife) shipped behind `HOUSEHOLDS_ENABLED`: a `household` table every account belongs to, kitchen tables rekeyed from `user_id` to `household_id`, the kitchen lock keyed on the household, saved per-person diet profiles merged into each plan under each person's consent, household-scoped version tokens so two phones cannot overwrite each other's fridge, and email-bound invites. Owner decisions taken: each member keeps their own access in phase 1 (no shared billing), saved profiles merged automatically, a joiner brings their kitchen, one shared star per recipe. **Phase 2 is built (2026-12-23):** one subscription, one trial and one AI cap per household (`stripe_service.household_access`), feedback credit to whoever pays, covered members out of the admin funnel, and a warning before a payer leaves. Left: say it on the landing pages and in the ads (after the ad test, 2026-12-25). |
| **Who we cook for: children, guests and how strict an allergy is** | 🟡 | L | now, before Apple's review of the iPhone app | **Owner idea 2026-12-26. Approved 2026-12-28. LIVE since 2026-12-30: saving people, who eats, the age rules, traces and the consent texts. Left: the child's share, after the first people from outside have tried the app.** The household should be set up the way a ticket search asks who is travelling: two adults, one of them with an allergy and how strict it is, a child of seven months. Then you pick who a meal is for, Mealbot remembers it, and the recipes count with it: one dish for everybody, with the child's share taken out before the salt, the spices or anything it must not have goes in. **Design of 2026-12-27:** [`docs/who-we-cook-for.md`](docs/who-we-cook-for.md). In order: saved people without an account; the pick with age rules and portions; the consent and privacy texts, then the switch; traces; one dish with the child's share taken out. The prompt is tried against the real model before it ships, in Czech and English. |
| **Lactose as a choice of its own** | ⬜ | S | after "Who we cook for", slice 2 | An intolerance depends on the amount, a milk allergy does not. Today's nearest choice, dairy-free, leaves out all milk ([`docs/dietary-reference.md`](docs/dietary-reference.md), Part 2). The new diet would allow lactose-free milk and hard cheese. It needs a source for what is allowed before it is built. |
| **Favourites from the cookbook in new plans** | ✅ | M | — | **Owner idea 2026-12-28, built the same day** (`services/cookbook_dishes.py`). What he asked for: what people like comes back, and no model is paid for it. The effort decides how soon: up to 30 minutes after 14 days, longer after 28. The fridge has no say, what is missing goes on the list. Not built: a recipe saved for another number of people, because its steps say the amounts and multiplying the ingredients would leave them wrong. A dish only comes back if it was written for every diet, avoided food and taste wish asked for now (a cuisine, dairy-free and gluten-free aside), because no list of words knows that a trout is a fish; one cooked right away is saved without those, so it comes back only when there are none. Allergies are screened again on the recipe itself. |
| **"Not cooking today": a meal moves to a later day** | ✅ | S | — | **Owner idea 2026-12-28, built the same day.** In the middle of a plan he will not cook tonight (food is left over), the food for the meal is bought, and the only way to say so was to finish the whole plan. The button stands beside "Something's missing" on a meal that is not cooked. The meal goes to the next day that has a meal of its kind (breakfast, lunch, dinner), the later ones of that kind go one further, and the plan gets a day longer. Other kinds stay on their days. **How it behaves:** (a) *Planned leftovers keep their distance* to the meal they come from, so they never wait longer in the fridge than planned; an ordinary meal in their new place moves on. (b) *A preview comes first*: which meal goes to which day, and which food at home passes its date meanwhile. Only what it showed is saved. (c) Cooked meals stay. A meal of a past day moves until it is today. (d) No AI call. `services/plan_shift.py`. **Left out on purpose:** rebuilding the rest of the plan with the model (the food for it is bought), and "I won't cook it at all" (an uncooked meal of a past day holds no food back any more). |
| **"Add a meal": one more meal for a day of a running plan** | ✅ | S | — | **Owner idea 2026-12-29, built the same day.** He moved a dinner to today, its leftovers moved on with it, and today had no lunch. The leftovers have to move, but Cook Now could only give him a lunch outside the plan. The button stands under each day from today on; he picks the kind of meal, and it starts at the one the plan's other days have and this day lacks. The meal is written for the same people and wishes, with the food the other meals of the plan do not need, and takes its place in the day; what is not at home joins the shopping list. The dialog that moves a meal says which meal will be missing. Left out: the plan's "only from home" and "use up" wishes, which were about the plan as a whole, and drafts, which can be made again. **"Try another one" (his wish of the same day):** an added meal can be swapped for another; the model is told every earlier try and does not see in the fridge what those were built on. "Regenerate" in a draft does the same (measured: a main food came back in 3 of 5 tries, now 0). **"Not in the mood for this" (his wish of 2026-12-30)** replaced that button and is there for every uncooked meal: his wife opens a recipe, does not feel like it and fries eggs instead. Whoever taps it can say what they feel like (typed or dictated with the phone's keyboard, up to 300 characters, never stored), and those words decide the dish, after diets, allergies, foods to avoid and the rules for a child. Leftovers planned of the old dish follow the new one. Afterwards the dish can join the tastes, when they say so. **A yes or a no first (his feedback of the same day: "not that it just slaps it in there"):** the dish is shown with its recipe, and the plan changes only after a yes. A no can say what was wrong, and the next dish is written with everything said so far; it can go on for as long as they like. The same for an added meal. The offer is stored nowhere, the screen holds it signed (`services/meal_proposals.py`). |
| **"Something is missing": what to use instead** | ✅ | M | — | **Owner idea 2026-12-26, built the same day.** One thing of the recipe is not at home, and he does not know whether to cook without it or what to use instead. "Something's missing" stands under the ingredients of a planned meal that is not cooked yet and of a Cook Now recipe: tick one or more foods, and one AI call answers for each of them. Use this instead (from the fridge and the pantry staples first), leave it out, or the dish does not work without it. The person sees the answers first, then takes the rewritten recipe over or keeps the old one. **How it behaves:** (a) *The answer is generated food, so it is refused, not only warned about*, by the same allergy, diet and infant screens as a new recipe, for everybody the meal is cooked for. (b) *The missing food leaves the fridge list* when the change is saved: it was never there. Where the meal was short of it (the rest was on the shopping list) the list stays as it is. For a Cook Now recipe the dialog says when the fridge list still has it. (c) *"You have it" is checked by code* against the fridge, the staples and the rest of the recipe, never taken from the model's word, and by the full name: ordinary mayonnaise at home is not the mustard-free one the recipe asks for. **Since 2026-12-27 a ticked food takes an optional amount** (owner request: "I need 400 g of carrots and have 250 g, or 4 of the 7"), in grams or in pieces. The food then stays in the recipe with that much, and the answer is about the rest: make it up with something else, what there is will do (a batter gets smaller as a whole), or the dish needs more of it. Code checks that the recipe takes no more than there is, and the fridge list is corrected to the amount. (d) A starred meal is the same recipe as in the cookbook, so it changes there too, and so do the leftovers planned from it. The dialog says both. (e) It counts in the AI usage limit like the others. **Left out on purpose:** the demo (its AI is a mock), a draft (it is shopped for first), a recipe opened from the cookbook, and cook mode. |
| **rohlik.cz integration** | ⬜ | L | Rohlik's written consent | **Designed 2026-10-28; full design in [`docs/rohlik-integration.md`](docs/rohlik-integration.md).** Route: Rohlik's official MCP server (`mcp.rohlik.cz`) with per-user OAuth; there is no public API, and the unofficial password-based API is ruled out. Its terms (effective 16.01.2026) need Rohlik's prior written consent for use by a third-party app; the owner asked on 2026-10-28 and nothing is built or called for users until they reply. v1: one „Poslat do Rohlíku“ button on Czech plans' shopping lists, a review screen, deterministic product preselection that skips promoted results, nothing stored, behind `ROHLIK_ENABLED` (off). Spike 2026-10-28 (owner's personal use): search, match, add to cart and silent re-login all work, but a `trymealbot.com` redirect URI cannot self-register, so Rohlik must allowlist it. If Rohlik refuses: a copy-prompt button for the user's own AI assistant. |
| **iPhone app** | 🟡 | L | the owner, in App Store Connect (T71) | **Approved 2026-12-19 (Q83), iPhone first, sold through Apple.** Plan, rules and setup: [`docs/mobile-apps.md`](docs/mobile-apps.md). Text for the store: [`docs/app-store-page.md`](docs/app-store-page.md). Built: the shell with the brand (#813), Apple Health (#733, #819, #826), timers on a locked phone (#818, #824), the purchase and its server side (#811, #812, #815, #820), the question before AI (#830). The cooking timer is an iPhone alarm from iOS 26, with a button that opens the app (#982, #1015). His account is active since 2026-12-25. The app and its two products exist in App Store Connect. Left there: prices, countries and the review pictures. Then the key for the server, a first TestFlight build, the privacy policy and terms for the app (#828, merged right before the submission). Tried on his iPhone 2026-12-24 (T72). |
| **Android app** | 🟡 | L | the iPhone app | Same shell, sold through Google. Until then an Android phone can put the web app on its home screen: Today offers it once there is a plan (`InstallApp.tsx`). 84 % of the money in the first ad test went to Android phones and 11 % to iPhones. The shell is built and checked in an emulator (`mobile/android`, `.github/workflows/android.yml`); what is left is in [`docs/mobile-apps.md`](docs/mobile-apps.md), "Android". The landing page and the terms have to say who sells what there as well. |
| **Apple Watch app** | ⬜ | L | the iPhone store app ([`docs/mobile-apps.md`](docs/mobile-apps.md), check-in Q83) | **Owner idea 2026-12-18, backlog.** What he wants on the wrist: **cook mode** (the current step, next and back, step timers that tap the wrist when they finish) and the **shopping list while shopping** (tick items off; since Q86 (#782) ticks are saved on the household's shared list, so web, phone and watch would share one list). "Maybe other cool stuff": candidates to weigh then, not promises: tonight's meal as a watch-face complication, a use-soon nudge for food near its date. Not a wrapper: watchOS has no web view, so it is native SwiftUI, and it needs a way to sign in or to reach the API through the iPhone app (the site's cookie session does not carry over). Comes after the iPhone app decision (Q83), which brings the Apple developer account and the native code it would build on. |
| **Open the app without a connection** | ✅ | S | — | **Done 2026-12-22, and in the iPhone app tried on the owner's phone 2026-12-24: the list opens in airplane mode and the ticks stay.** `frontend/public/sw.js` keeps the app's page and files on the device, and `utils/keptShopping.ts` keeps the shopping list and the ticks that have not reached the server, so the app opens in a shop's basement and shows the list. Only the list: plans, recipes and the fridge still need a connection. While the server answers in time, the page comes from it. A page is kept, and a new one shown in place of a kept one, only with every file it names, whole by its checksum, so neither a deploy nor a download that broke off can leave a white screen. The file's header says how to switch it off for everybody. The iPhone app loads the live site in a web view, where iOS runs a service worker only on the addresses in `WKAppBoundDomains` (`mobile/README.md`). The simulator run in `ios.yml` opens the site, cuts it off and takes a picture of the app after that. |
| **Sign in with Google, Apple, Facebook, GitHub** | ⬜ | M | Apple: his developer account (T71); every provider: an app registration he makes | **Owner idea 2026-12-22, backlog.** Suggested order: Google and Apple together, Facebook after them if people ask, GitHub last or never (its users are developers, ours plan dinners). What to know before building: (1) **Google cannot ship without Apple once the iPhone app is out.** An app that offers a third-party login must also offer one that limits data to name and email, lets people keep the email private and does not collect their use of the app for advertising without consent (App Review Guidelines 4.8, read 2026-12-22). With our own email and password only, the rule does not apply. (2) **Google refuses sign-in inside an embedded web view** (error `disallowed_useragent`), and the iPhone app shows the site in one: there the button has to open the system's sign-in sheet, or stay hidden. (3) **Never link by email alone.** Someone can register another person's address with a password and wait for the owner to come in through Google. Link only when the provider says the email is verified and our account has confirmed it too (`email_verified_at`). (4) **An account without a password does not exist today:** `User.hashed_password` is required, and changing the password, changing the email and deleting the account all ask for the current one. They need another proof, a fresh sign-in at the provider. (5) Sign-up through a provider still has to record the accepted terms, the language, the country and where the person came from, as `register_user` does. (6) Use the server-side redirect flow, with no provider script on our pages: the CSP stays `script-src 'self'` and nobody is tracked before they click. The privacy policy names each provider, in both languages. To check at design time: whether Facebook always returns an email and what review it asks for, and what Apple's hidden addresses need so that our mail reaches them. |
| **The lowest possible age limit** | ⬜ | L | the companies whose AI we use have to agree | **Owner idea 2026-12-25, for the distant future, nobody works on it.** He wants the App Store to show the app to younger people too. How low the limit can go depends on the age rules of the AI services ([Gemini API](https://ai.google.dev/gemini-api/terms), [Google Cloud](https://cloud.google.com/terms/service-terms), [OpenAI, 3.3 c](https://openai.com/policies/services-agreement/), all read on 2026-12-25). So it starts with asking them for an agreement, or with an AI whose rules allow it. |

---

## Milestone: Launch readiness (open registration)

> **✅ DONE. Registration is open since 2026-12-17**, on the owner's word. Checked
> on 2026-12-20: `GET https://trymealbot.com/api/config` returns
> `"registration_enabled":true`. Closing it again is `REGISTRATION_ENABLED=false` in
> the prod `.env` and `up -d backend`.

An open door does not expose the AI budget: a new account is not entitled to
anything until it starts the free trial (402 on every generating endpoint before
that). Since 2027-01-02 the trial takes a confirmed address and no card
(`TRIAL_WITHOUT_CARD`); what one can cost is bounded by `USAGE_CAP_TRIAL_EUR`, one
trial per account and household, and `TRIALS_WITHOUT_CARD_PER_DAY`. To look at again
about 2027-02-02: keep one of the two ways and delete the other.

| Item | Status | Effort | Deps | Notes |
|---|---|---|---|---|
| **Verified Resend sender domain** | ✅ | — | — | **DONE 2026-07-21.** Owner verified `trymealbot.com` in Resend (DNS is on **Cloudflare** — not Hetzner — nameservers `rafe`/`bruce.ns.cloudflare.com`; A record grey-clouded to the Hetzner box). `ALERT_EMAIL_FROM=noreply@trymealbot.com` set in the prod `.env` and picked up via `up -d backend`. Was mis-filed as an optional billing follow-up; it silently broke **all** user-facing mail (the sandbox `onboarding@resend.dev` only delivers to the Resend account owner). |
| **Password reset** | ✅ | — | verified sender | **SHIPPED + LIVE + E2E-VERIFIED 2026-07-21** — backend #238, frontend UI #239. Owner ran the full flow on prod: forgot-password → link mail from `noreply@trymealbot.com` → reset → login with the new password. `PasswordResetToken` (sha256-stored, single-use, 30-min TTL, one-live-token-per-user partial unique index, row-locked redemption); the handler does zero inline work and dispatches the send as a background task so a hit and a miss are timing-identical (no enumeration oracle). Frontend: "Forgot your password?" → `ForgotPasswordModal` (neutral no-enumeration copy) + a global `ResetPasswordModal` that consumes `?reset_token=…` and scrubs it from the URL. |
| **Funnel instrumentation** | ✅ | — | — | **SHIPPED + LIVE 2026-07-21 (#240).** UTM/referrer captured first-touch on `User`; every downstream milestone DERIVED at query time (no funnel-event table). `GET /admin/stats/funnel` — signup → generated → confirmed → cooked → paid, overall + by-source. Monotonic rollup (best-effort generation telemetry postdates the app, so a confirmed/cooked user with no generation row still counts as generated); counts only paywall-subject users (`NOT is_demo/is_admin/is_comped`); `by_source` capped top-20 + "other". Admin dashboard "Activation funnel" card. **Had to land before the flip — attribution can't be retrofitted onto a cohort that already arrived.** |
| **Paid legal read of the food-storage sentences** | 🚫 | S | Terms 2026-11-22 | **Dropped by the owner 2026-12-16 (T51)**, which replaces his earlier condition from 2026-11-22 (Q37) that a lawyer reads the storage and cooking-temperature sentences before registration opens. |
| **Flip `REGISTRATION_ENABLED=true`** | ✅ | S | all of the above | **DONE 2026-12-17.** The static landing pages carry the open state too (#760), sign-ups are capped per address and day (#742), and a tag on every ad leads to the account it brought (#659). |
| **The terms against the code** | ✅ | S | open registration | **DONE 2026-12-20 (#829).** About 80 statements checked, 11 wrong or misleading, among them "invitation only". Read again on 2026-12-23, after one subscription began to cover a household (#927): what the browser keeps after signing out was wrong. The privacy policy was then checked statement by statement: the logs held food and allergies (#942), the text of a PDF receipt went to the AI with the buyer's e-mail address, the card hash had no end date, and about a dozen sentences said less than the code does. Do it again after the next change of billing, households or the allergen screen. |

> **Email verification: SHIPPED 2026-07-27 (#317).** This entry used to say
> "there is still no email verification on signup" — it described a live,
> enforced security control as absent. Registration now mints a 48h single-use
> token (`EmailVerificationToken`, sha256-only, 60s resend cooldown, partial
> unique index = one live token per user) and mails a `/app?verify_token=…`
> link. `require_verified_email` runs FIRST in the dependency chain (before
> `require_active_subscription` → `require_generation_budget`), so an
> unverified user **can log in and browse but cannot generate or start
> checkout**. Admin visibility + a force-verify
> action followed in #320.
>
> Two lockout traps that had to be closed, worth remembering: the migration
> **backfills** `email_verified_at` for every pre-existing row (without it the
> entire existing user base loses generation on deploy), and the **operator
> creation paths send no mail so they stamp verified themselves** —
> `scripts/create_user.py` and `POST /admin/users`; unstamped,
> `create_user --admin` produces an admin locked out with no recovery link.
>
> ✅ **Email CHANGE has since shipped.** This entry used to say there was no
> email-*change* path, so a typo'd signup address was a permanent hard lockout
> whose only remedy — admin force-verify — stamped the *WRONG* address as
> verified. No longer true: `POST /auth/email` re-verifies the current password,
> moves the address, mails a confirmation link to the NEW inbox and signs every
> other device out. `ChangeEmailModal` is reachable from the confirm-your-email
> banner (the locked-out case) and from Settings (a verified user who lost access
> to their inbox has the same problem and no banner to click). **The privacy
> policy asserted the opposite** — "You cannot change your email address in the
> app" — until it was corrected in both languages on 2026-08-08.

---

## Milestone: Growth / marketing pipeline

**The bottleneck is users, not features.** The app is live, paid, and now
feature-rich — but almost nobody is using it, which is why *user edits as
feedback* had to be parked (no corrections to learn from) and why there is no
signal about which features matter. Everything below exists to fix that.

Owner's idea: a tool that promotes the app on Meta / Google / etc., regularly
analyses campaign stats, and **redistributes budget toward what's working**.

Two things must be true before any of that is worth building:

1. **There has to be content to run.** Ads need creative — copy, screenshots,
   probably short video of the plan→shop→cook loop. No amount of automation
   substitutes for having something to show.
2. **The funnel has to be measurable end-to-end.** Paying to acquire users into
   a funnel you can't measure is burning money. Today there is admin usage/
   revenue tracking but *no* attribution: nothing links a signup to a campaign,
   and nothing measures signup → first plan → confirm → subscribe.

⚠️ **The automation carries the same statistical trap as the parked
edit-feedback loop.** Reallocating budget on a handful of conversions is
fitting to noise — with a €4.99/mo product and a small budget, a "winning"
campaign at n=3 is indistinguishable from luck. Any auto-reallocation needs a
minimum-sample floor and a spend cap, or it will confidently chase randomness
with real money. Build the measurement first and reallocate manually until the
numbers are big enough to trust.

| Phase | Status | Effort | Deps | Notes |
|---|---|---|---|---|
| **1. Activation funnel instrumentation** | ✅ | — | — | **SHIPPED + LIVE 2026-07-21 (#240)** — this row said ⬜ while the Launch-readiness table said ✅ for the identical work. UTM/referrer captured first-touch on `User`; every downstream milestone **DERIVED at query time** from existing tables (no funnel-event table, no third-party analytics dep). `GET /admin/stats/funnel` — signup → generated → confirmed → cooked → paid. The two blind spots this row used to list are closed since #433: **verified** (the email was confirmed) and **subscribed** (a subscription was started, trials included) are stages of their own, because `paid` cannot show anything in a cohort's first 10 days. |
| **2a. Landing page** | ✅ | — | — | **SHIPPED + LIVE 2026-07-26→27** (#309 SEO/meta + self-hosted assets → #310 SPA namespaced to `/app` → #312 the static marketing page → #313 in-page auth modals → #314 request-access form feeding an admin queue → #315 fix). This row previously said "built and up for review, HELD from auto-merge" — all of it merged and deployed. Scoped via a 10-agent design workflow: a Vite multi-page split (static marketing HTML at `/`, SPA at `/app`) — one image/nginx/CSP, no new service. #310 was the highest-blast-radius slice and a pre-merge adversarial review caught a red-CI test bug and an nginx prefix-match footgun (`location /app` would swallow `/apple-touch-icon.png`) before either shipped. #313 replaced the "go to the old login page" flow with in-page login/register modals and a straight-to-demo button; #314 replaced the `mailto:` with a real form writing `AccessRequest` rows into the admin Invites tab. ✅ **That gap is CLOSED (#432, 2026-08-09).** `landing/cta.ts` gained `applyRegistrationCopy`, which rewrites the CTA note, the availability FAQ answer (matched by TEXT, not question name, so it is locale-agnostic), the access heading and its intro — and `rewriteFaqAnswer` patches the indexed FAQPage JSON-LD to match, so the page and its structured data cannot disagree. No-ops unless `registration_enabled === true`, so nothing changes until the flag flips. |
| **2b. Campaign content** | ✅ | M | 2a | **Runs since 2026-12-18.** Pictures, texts and posts are made in the private repo `mealbot-marketing` from the brand manual (`/brand`, `tokens.json`) and a sheet of facts they may claim. Two landing pages continue the ads' own promise (`/cs/lednice`, `/cs/spotrebovat`, #751). Posts go out on Facebook and Instagram once a person has approved them. |
| **3. Campaign management integration** | 🟡 | L | 1, 2 | **Meta is done, in `mealbot-marketing`:** ads are created through the API and left paused, a person releases the money, and the numbers are read daily. The first test ends 2026-12-25. Anonymous daily totals of landing and sign-up steps per ad are in `pagestepcount` (#809). Google Ads: not started, decide after the first test. |
| **3b. Pages people find by searching** | 🟡 | M | landing | **The first page is live since 2026-12-23** (#839, `/cs/bezlepkovy-jidelnicek`); the next ones are ranked in [`docs/search-pages.md`](docs/search-pages.md) and wait until Search Console shows whether Google lists the first. **The second, `/cs/jak-dlouho-vydrzi-po-otevreni`, needs no recipes** (a table of times from the app's own data), so it did not wait for that. Why: until then the only pages a search engine could find were the landing page and the legal ones, so every visitor cost money or a post. A handful of Czech pages that answer what people type ("bezlepkový jídelníček na týden") with a real plan made by the app and checked by a person. Few and checked, not hundreds: mass-made pages are what search engines throw out. |
| **4. Budget reallocation** | ⬜ | L | 3 | The actual idea: score campaigns on cost-per-activation (not per-click) and shift budget toward the winners. **Needs guardrails before it needs cleverness** — a minimum-conversions-per-campaign floor before any reallocation, a hard daily spend ceiling, a max-change-per-step limit, and an operator alert on every automated change (reuse the existing Resend alert pipeline). Start advisory: report the recommendation and let the owner apply it, exactly as the VAT-threshold alerts do. Automate only once the recommendations have been right for a while. |
| **5. Replies to comments** | ⬜ | M | posting (live) | **Owner idea 2026-12-19, backlog.** People comment on the ads and posts, and he would rather not write the answers himself: a joke read as a complaint gets a defensive reply. Wanted: a new comment under a post, an ad or on Instagram gets a drafted answer, somebody is told, and the draft waits on the posts page for approval, as the posts do. Nothing is ever sent without approval. The draft first says what the comment is (a joke, a question, a complaint, spam), because that decides the tone, and it may claim only what the facts sheet of mealbot-marketing holds. To check first: reading and answering comments needs more Meta permissions than the posting key has, and comments under ads are read through the ad's own post. A comment is personal data of the person who wrote it: keep only what the answer needs and delete it afterwards. Comments are text from strangers, so they are never instructions to the model. Until then he asks in a session for a draft. |

> **What decides here** is how many people come and how many of them start a trial,
> not how much is automated. Phase 4 needs more numbers than a first test gives.

---

## Product direction: evidence-grounded (a cross-cutting differentiator)

**Owner's direction (2026-07-21): lean into authoritative, *cited* data wherever
it materially helps — not just dietary handling — as both a quality bar and a
marketing pillar.** The thesis: an LLM reasoning from vetted, sourced food
science beats one guessing from its priors; customers (especially the
safety-conscious) trust it more; and "grounded in recognized standards, not an
AI guessing" is a concrete, *checkable* marketing claim in a category full of
generic "AI recipe" apps. This is a **direction that informs many items**, not a
single PR — and a positioning pillar for the landing page + campaigns.

**The shared mechanism (build once, reuse):** a **curated, cited reference
knowledge base** — structured food-science / safety / nutrition data with a
source per fact — fed to the LLM as authoritative context via **the RAG stack
the app already runs** (pgvector + `all-MiniLM-L6-v2`, today only over cookbook
favorites — see `MealEntry.embedding`), and used in **deterministic checks** for
anything safety-critical. The dietary reference layer (Full release) is the first
concrete instance; generalize it rather than building a bespoke lookup per
feature.

**Where it applies** — each a candidate slice behind its host feature, not all
at once:

| Surface | Grounding source | Notes |
|---|---|---|
| **Dietary & allergens** | EU-14 (Reg. 1169/2011) / US Big-9 allergen taxonomy + dietary-pattern definitions | Already scoped — Full release. The first instance of the shared KB. |
| **Nutrition / macros** | Ciqual 2025 (ANSES), chosen 2026-11-12; the alternatives are compared in docs/nutrition-design.md. Since OFF 4 (#614), Open Food Facts label medians (ODbL) for four packaged Czech foods Ciqual lacks | Already caveated — Full release. Real data instead of LLM-estimated macros. **v1 shipped 2026-11-15.** |
| **Food safety & storage** | USDA FSIS / EFSA / UK FSA storage times + **safe internal cooking temperatures** | **Shipped 2026-11-26** as the food storage row in Full release: FoodKeeper fridge times for scans and manual adds, cooking temperatures in cook mode, each figure the strictest one the EU, UK and Czech authorities give, with US guidance only as a labelled gap filler. The original note follows. The fridge already tracks `expiration_date` / `need_to_use` (`StockItem`); ground "is this still good?" and recipe done-temps in authorities. Health-critical → deterministic + disclaimed. |
| **Baby-food weaning** | WHO / national pediatric weaning guidance | `baby_food` INFANT FOOD MODE already exists (`meal_plan.jinja:50`); ground age-appropriate textures, **choking-hazard** avoidance, allergen-introduction timing. Health-critical. |
| **Substitutions & portions** | Culinary-science swaps; EFSA/USDA standard serving sizes | Allergen-screened substitutions ("Something is missing", Full release); standard portions instead of guessed ones. |
| **Waste-reduction claims** | Stated methodology | If waste tracking ships, back any "cut waste X%" figure with a method, not a vibe. |

⚠️ **Liability is the load-bearing caveat** (same rule as the dietary + nutrition
items, and it gets *more* important the more authoritative the app sounds):
(1) **transparency, never endorsement** — "grounded in / screened against
recognized standards", never "safe" / "clinically approved" / medical or
nutritional *advice*; (2) **deterministic verification, not just prompting**, for
anything safety-critical (allergens, cooking temps, choking hazards, infant
safety) — an LLM that *sounds* authoritative and is wrong is worse than one that
hedges; (3) **clear disclaimers** + **cited sources** so every claim is
checkable; (4) get a human/legal sanity check before publishing any
health-adjacent *marketing* copy. The deterministic screen + disclaimers are
what let the marketing lean in without the claims becoming a liability.

**Sequencing:** dietary first (already scoped, highest-signal, and it builds the
shared reference-KB mechanism the rest reuse). Everything else follows behind its
host feature. Don't build a grand "food-science platform" up front — grow the KB
one vetted, cited slice at a time.

---

## Milestone: Admin & operations

An admin subsystem for running the app: cost/usage visibility, then a real admin
dashboard, and eventually user management. **Built as phased, independently-
shippable PRs** — each phase is useful on its own and de-risks the next. Stats
are **aggregated in Postgres** (SUM/AVG/COUNT/`date_trunc`), not pulled row-by-row
into the backend/frontend; endpoints are designed around dashboard cards (some
bundle related metrics) rather than one endpoint per number.

| Phase | Status | Effort | Deps | Notes |
|---|---|---|---|---|
| **Access-request triage UI** | ✅ | — | — | **Shipped 2026-07-27 (#314).** Was entirely absent from this roadmap despite being live. The landing page's request-access form writes `AccessRequest` rows (partial unique index on pending email, `pg_advisory_xact_lock` submit throttle) and the admin **Invites** tab lists/actions them. The operator alert fires only on an empty→non-empty queue transition, deliberately: one mail per new address on a key shared with `send_transactional` would have burned the Resend quota and silently killed password-reset delivery. |
| **Email-verification visibility + force-verify** | ✅ | — | #317 | **Shipped 2026-07-27 (#320).** Also absent from this roadmap. `AdminUserRead` surfaces verification state and an audited force-verify action exists, so a user stuck behind a bounced or typo'd address can be diagnosed without direct DB access. ⚠️ Force-verify stamps whatever address is on the account — it is a lockout escape hatch, **not** a fix for a wrong address (see the email-change gap under Launch readiness). |
| **1. LLM usage tracking** | ✅ | — | — | **Shipped 2026-07-12 (#189).** `LlmUsage` capture (request-scoped ContextVar bucket → best-effort recorder, mock-skipped) + migration + `GET /api/usage/me` (per-user, per-surface). `total_tokens` stored verbatim (Gemini bills reasoning tokens beyond prompt+completion). |
| **2. Admin role (RBAC)** | ✅ | — | — | **Shipped 2026-07-12 (#191).** `is_admin` on `User` + migration + a fail-closed `require_admin` dependency; grant via `create_user --admin` (server-set only, no self-service — non-admin → 403). Consolidated the two divergent `_to_read` mappers so the login response carries `is_admin`. |
| **3. Admin stats API** | ✅ | — | — | **Shipped 2026-07-12 (#192).** DB-aggregated, behind `require_admin`: `overview`, `usage?from&to&granularity` (date_trunc time series + by-surface/provider), `usage/by-user` (top users, avg/user, avg/call), `activity` (from `MachineGeneration`). Range bounded to 366d, `granularity` a Literal. |
| **4. Admin dashboard (frontend)** | ✅ | — | — | **Shipped 2026-07-12 (#193).** State-based `/admin` view gated on `is_admin` (real gate is the backend 403); stat cards + hand-rolled CSS `BarChart` (no chart-lib dep) + top-users table over the Phase-3 endpoints. Verified end-to-end in the browser. Since extended with a Revenue & VAT panel (#201) and an Activation-funnel card (#240). |
| **4b. Admin dashboard polish (UX)** | ✅ | — | — | **DONE 2026-07-23 (#260)** as slice 1 of the admin-redesign thrust. The single stacked scroll became a **tabbed IA** (Overview / Revenue / Generation / User Management) via a reusable WAI-ARIA `Tabs`, and every panel adopted a shared `theme.ts` token module (the ad-hoc greys were already the Tailwind slate scale, so consolidation was zero-visual-regression). Verified in both OS colour schemes (the surface pins its own light theme). Owner-requested 2026-07-21 after the dashboard grew organically (stat cards → hand-rolled `BarChart` → revenue → funnel), styled ad-hoc on a pinned light surface. |
| **4c. Usage and Costs tabs** | ✅ | — | — | **2026-12-30 (owner).** Usage replaces Generation: one switch between crowns and tokens, charts with an axis and their numbers written down, cuts by feature, model, person and who the calls were for. Costs: what we pay for (typed in, `CostItem`), the AI bills and Stripe's fees next to the revenue, month by month as an income statement; how many customers cover the fixed costs and the month to be in profit by. Missing on purpose: what Apple and Google pay out (nothing is sold there yet), taxes. |
| **5+. Admin user management** | ✅ | — | 2, 4 | **DONE 2026-07-23** — owner greenlit 2026-07-23 (was deferred), built as the sliced **admin-redesign thrust** (safe UI first, destructive ops last): **backend foundation (#261)** — `User.is_active` + a disable gate at every credential path (get_current_user / login / refresh incl. the grace-collision branch), an append-only `AdminAuditLog` (no FK to `user`, so it survives a hard-delete) + `record_admin_action`, read-only `GET /admin/users` (escaped-LIKE search, status/role filters, pagination); **mutations (#262)** — create / deactivate-reactivate / grant-revoke admin & comp / reset-onboarding / force-logout, each audited + guarded, with an **atomic last-active-admin invariant** (a `FOR UPDATE` lock closing a write-skew the adversarial review found); **UI (#263)** — the User Management tab (table + search/filters/pagination + row actions + create form); **guarded hard-delete (#264)** — shipped last, alone: purges owned data + telemetry (CASCADE), **anonymises `SaleRecord` (SET NULL) so the VAT ledger survives**, self/last-admin guards, type-the-email confirm. Tight authz (no self-sabotage; can't remove the last admin) + an audit trail throughout, all pre-push adversarially reviewed. |
| **5d. Admin invite links (private-beta onboarding)** | ✅ | M | 5+ | **DONE 2026-07-23 (#266).** Owner-requested: onboard hand-picked beta testers without collecting emails / setting throwaway passwords. An admin generates a **single-use, ~48h, comp-by-default** link (`/?invite=<token>`); the invitee opens it and **self-registers their own email+password even while public registration stays closed** (`registration_enabled` stays parked). New `InviteToken` (sha256-hashed token, `used_at`/`revoked_at`, `ondelete=SET NULL` user FKs so hard-delete anonymises not cascades), `invite.py` service mirroring the reset-token single-use + `FOR UPDATE` lock, admin generate/list/**revoke** endpoints (audited, `require_admin`), and a public token-gated `POST /users/register-invite` (CSRF-exempt, rate-limited, bypasses ONLY the registration gate; entitlement from the token never the body). Frontend: `?invite=` landing modal (auto-login, token scrubbed from URL) + a dedicated **Invites** admin tab (generate modal → one-time copyable link; active-invites table + revoke). Two-theme verified; pre-push adversarially reviewed (found only test-coverage nits — no auth/concurrency/FK defects). |
| **5c. Bulk actions / multi-select (user table)** | ✅ | S–M | 5+ | **DONE 2026-07-23 (#265)** as the final slice of the admin-redesign thrust. Row **checkboxes + a select-all header** (indeterminate for a partial page) and a **selection action bar** (deactivate / reactivate / delete / clear), built **frontend-only** over the existing per-user endpoints: a sequential client-side loop with per-item result collection, so a partial batch reports which users failed and why (e.g. the last-admin `409`) rather than aborting. **Guards respected:** self + demo excluded from selection client-side; the acted-on set is derived from visible+selectable rows (no stale off-page id); selection cleared on every navigation; the backend's per-call last-active-admin invariant surfaces as a per-item failure. **Bulk delete carries a type-`DELETE` confirmation** — its blast radius (up to a page of accounts) must not get weaker friction than the single-delete type-the-email gate; the batch is frozen at confirm-open so a re-render can't shift it. Verified in both OS colour schemes. |

---

## Milestone: Monetization / Billing — ✅ shipped & LIVE (2026-07-16)

A Stripe **subscription** paygate: **€4.99/mo**, or **€2.99/mo** billed annually (€35.88/yr), with a **10-day** trial. (Originally €10/mo + 14-day; repriced #287, trial cut #267 — the old €10 Price is archived on Stripe.) Stripe is the
**payment processor** (2.9% + €0.30), **not** merchant-of-record, so the operator
(Czech OSVČ, neplátce DPH) handles their own VAT/OSS — which is *why* the revenue +
VAT-threshold tracking exists. Shipped behind `BILLING_ENABLED`; entitlement is a
**local read** on webhook-mirrored subscription state, so the paywall check stays a
cheap DB read. Every existing non-demo alpha user was **grandfathered** (`is_comped`)
before flip-on, so the launch paywalled only *new* signups. Built as independently-
shippable PRs, each through pre-PR adversarial review + the CI/AI-review loop.

| Phase | Status | PR | Notes |
|---|---|---|---|
| **1. Backend core (402 gate)** | ✅ | #199 | `stripe_service` entitlement (admin/demo/comped bypass; billing-off ⇒ all entitled), `require_active_subscription` → **402** on the four generation endpoints, `/api/billing/{checkout,portal,webhook}`. Webhook is the sole mirror writer — HMAC-verified, CSRF-exempt, guarded by a monotonic `subscription_event_ts` watermark against out-of-order Stripe delivery. |
| **2. Frontend paywall UI** | ✅ | #200 | `authFetch` dispatches `mealbot:paywall` on any 402 → event-driven `PaywallModal`; `SubscriptionBanner` (trialing/active/past_due/subscribe, theme-safe surfaces); `BillingReturnHandler` re-syncs on Stripe return; `AuthContext` mirrors `is_subscribed`/status/period-end. |
| **3. Revenue + VAT threshold tracking** | ✅ | #201 | Append-only `SaleRecord` ledger from the `invoice.paid` webhook (idempotent `ON CONFLICT DO NOTHING`). `compute_revenue_stats` = all-time totals + two **statutorily-windowed** thresholds (EU-OSS €10k cross-border B2C in the calendar year; CZ 2M CZK trailing-12mo turnover). Admin **Revenue & VAT** dashboard. |
| **4. Operator alert emails** | ✅ | #202 + #213 | `billing_alerts` emails at 80%/100% of each threshold + a monthly *identifikovaná osoba* reminder (Resend, never-raises). Scheduled by a committed **systemd timer** (`deploy/systemd/`, #213) running the job daily as the non-root `deploy` user. |
| **5. Pre-launch prep + go-live** | ✅ | #212 | `is_comped` ("friendlist") bypass + a migration that **grandfathers** every existing non-demo user; `create_user --comp`; cancel-at-period-end banner UX. Went live on prod 2026-07-16 (live keys + live webhook + `BILLING_ENABLED=true`). |
| **6. Stripe SDK 12.4 → 15.3** | ✅ | #211 | SDK major bump + webhook adaptation (stripe≥15 `StripeObject` is no longer a dict → read `event.to_dict()`). Caught + fixed a real live-path bug where `invoice.paid` would 500 and never record revenue; hardened webhook tests to use real `stripe.Event` objects. |

**Open follow-up — reclassified 2026-07-20 as a LAUNCH BLOCKER:** verify a Resend
sender domain. It was filed here as cosmetic ("alerts send from your own address
instead of `onboarding@resend.dev`") because the operator *is* the only recipient
of billing alerts, so the sandbox sender's owner-only delivery limit was
invisible. It stops being invisible the moment anything mails a **user** —
password reset is undeliverable until this is done. Tracked in **Launch
readiness**. *(The stripe 15.3 `basil` → `dahlia`
outbound-API-version concern is closed — a real checkout → portal → webhook
round-trip was run on prod 2026-07-16 and billing works end-to-end.)*

---

## Cross-cutting / security loose ends

| Item | Status | Effort | Notes |
|---|---|---|---|
| **Non-root SSH hardening** | ⬜ | S | Server-side, not in repo. Create a personal sudo user, disable root SSH login. Low urgency, easy to forget — do it at deploy time. **Was badged 🟡 with a description in which nothing has happened** — a partial badge on unstarted work reads as "someone is on it", which is how an item gets skipped in a scan. **Scope it honestly, because there are two ways to overstate this and an earlier draft of this very row hit one of them.** Most automation runs as a separate `deploy` user — 7 of the 8 units in `deploy/systemd/` carry `User=deploy`, and the CI deploy key's forced command lives in `~deploy/.ssh/authorized_keys`. But **`mealbot-unit-sync.service` has no `User=` and therefore runs as root**, deliberately and unattended on its timer, because writing `/etc/systemd/system/` and calling `daemon-reload` admit no lesser privilege (its own header says so). So root execution on this box is *not* reducible to the operator's interactive login, and a draft of this row that claimed it was got that from counting the `User=deploy` files without checking the one that had none. Second overstatement to avoid: `deploy` is in the docker group, and the docker socket is root-equivalent by construction (it can mount the host filesystem into a container), so the `deploy`-run units are not sandboxed either. **What closing root SSH actually buys is one narrowed path — the interactive one — not the removal of root from the box.** Worth doing; not worth ticking as though it were containment. |
| **Periodic Docker disk cleanup** | ✅ | S | **Owner-requested 2026-07-21 after a real outage.** Every `deploy.sh` runs `up -d --build`, so Docker **build cache grows without bound** — the box hit ~22 GB of reclaimable build cache and 81% disk, and a half-up stack (caddy + frontend down) took prod offline. Recovery was `up -d` + `docker builder prune -af` (freed ~19 GB). **✅ Timer shipped (#259):** `deploy/systemd/mealbot-docker-cleanup.{service,timer}` — a **weekly** (Sun 04:30) `Type=oneshot` running `docker builder prune -af` (build cache, first — the unbounded grower) then `docker image prune -af` (unused images); **never `--volumes`** (that would delete Postgres/Caddy data); staggered clear of the other timers; **failures now alert** — this entry used to claim "failures surface" when nothing surfaced them beyond the journal, fixed by the `OnFailure=` handler shipped in #329. Mirrors the `authsession-cleanup` pattern + a README §3 install step. **Runs as the non-root `deploy` user, NOT root** — the prunes reach the daemon over the docker socket, so docker-group membership suffices (same access the existing `deploy`-user timers use for `docker compose`); the earlier "runs as root" note here was wrong. **✅ INSTALLED + ENABLED on the box 2026-07-30** — and it had NOT been, for the ~9 days since #259 merged: `systemctl is-enabled mealbot-docker-cleanup.timer` returned `not-found` while build cache had already climbed back to **5.02 GB reclaimable**. The guard written after a real outage had never once run. Shipped-in-git is not installed-on-the-box; the units need a manual `cp` because `deploy.sh` only swaps containers. First scheduled run Sun 2026-08-02. **✅ The disk-usage alert guardrail SHIPPED 2026-08-02 (#351)** — `backend/app/scripts/disk_alert.py` plus `mealbot-disk-alert.{service,timer}`, running **hourly**, so a fill-up from any cause (not just build cache) mails before it crashes. It was split to its own PR exactly as this entry predicted, since unlike the cleanup timer it is app code + tests as well as unit config. |
| **`authsession` cleanup job** | ✅ | — | **Shipped 2026-07-16 (#215).** Nightly service sweep (`sweep_expired_auth_sessions`, retention 7d) + thin CLI + standalone `ix_authsession_expires_at` index (auto-applied via the `migrate` service). Sever-then-delete keeps it FK-safe over the `replaced_by_id` chain regardless of expiry ordering (a demo-user `int()`-truncation edge the review caught). The systemd timer is **installed + enabled on the VPS** (2026-07-16), running daily ~03:30 as the non-root `deploy` user, so the table now self-prunes (rows expired > 7d). Units: `deploy/systemd/mealbot-authsession-cleanup.{service,timer}`; (re)install steps for a box rebuild are in `deploy/systemd/README.md` §2. |
| **Password change + token rotation** | ✅ | — | **Shipped 2026-07-16 (#216).** `POST /auth/password`: re-verify current → rehash → revoke all sessions + bump `token_version` → keep the current device logged in. Also fixed the shared `refresh` handler so a mass-revoked (never-rotated, `replaced_by_id IS NULL`) token replay is an *ended session* (plain 401), not false theft — the pre-push adversarial review caught that this broke multi-device change. The Settings form shipped 2026-11-26 (`ChangePasswordModal`, the "Change password" button under the email address; hidden for demo sessions, whose password is random). ~~Follow-up: `logout_all` still IP-rate-limited.~~ **Already done** — `auth.py` limits it `@limiter.limit("20/minute", key_func=user_id_key_func)`. This follow-up described work that was already in the tree. |
| **Database backup + restore** | ✅ | M | **The only unrecoverable failure mode in the system, and it had no entry here at all.** There was no backup of any kind — no `pg_dump`, no snapshot tooling, nothing reading the `pgdata` volume back out. `SaleRecord` is the VAT/OSS ledger, deliberately `ondelete=SET NULL` so it survives user deletion, legally required to be retained, and reproducible from nothing else. **Shipped #329** (merged 2026-07-30): a nightly `pg_dump --format=custom` on a systemd timer (atomic `.partial` rename, verify-before-publish, 14d retention, free-space precondition) plus `scripts/db-restore.sh`, which rehearses a restore into a **scratch** database and asserts row counts — a dump nobody has restored is a guess. **✅ INSTALLED + ENABLED + RESTORE-REHEARSED on the box 2026-07-30.** Not just installed — proven: a real dump (164 KB) was taken, restored into a scratch database and row-counted (`restored 9 user row(s), 0 salerecord row(s)`), then dropped. Note the **0 salerecord rows**: the pre-push review specifically rejected gating the rehearsal on `sales > 0`, and had that gate existed this first real run would have failed. `OnFailure=` verified live on all four units (`mealbot-alert@<unit>.service.service` — the doubled suffix is correct `%n` expansion). First scheduled run 02:30 daily. **✅ The off-box copy (#357) is ACTIVE since 2026-12-16**, the day before registration opened: `mealbot-offsite-backup.timer` encrypts the nightly dump on the box and uploads it to Backblaze B2, where nobody can delete it early (Object Lock), and the privacy policy names Backblaze (#739). Checked on the box on 2026-12-20: that night's copy was uploaded and verified, five are kept so far. The key that opens them is not on the box, only with the owner. **Rehearsed again on 2026-12-22**, on a local copy and today's schema, this time over the live database with the app coming back up afterwards: rows, tables, indexes and constraints identical, the person still signed in. The runbook now also covers a lost server (`deploy/systemd/README.md` §6.5). |
| **Scheduled-job failure alerting** | ✅ | S | **Shipped #329.** Every timer was `Type=oneshot` with no `OnFailure=`, so a failed job went to the journal and nowhere else — a dead `mealbot-billing-alerts` was indistinguishable from "no VAT threshold reached", the kind of failure you learn about from the tax authority. `Persistent=true` made it worse, not better: **missed** runs catch up after a reboot while **failing** runs stay silent. One templated `mealbot-alert@.service` now backs all four units and mails via the existing Resend operator path; a `deploy units` CI job fails if any unit drops the hook. **✅ The adjacent disk-usage alert shipped 2026-08-02 (#351)** — hourly, its own timer, app code + tests, split from the unit config exactly as predicted. **And the units now reach the box on their own:** `mealbot-unit-sync.timer` (#408) installs them from the repo, closing the "shipped-in-git is not installed-on-the-box" gap that left the docker-cleanup timer un-enabled for nine days after #259 merged. Uninstalling a unit therefore means deleting it from the **repo** first. |
| **Self-service data export + account deletion (GDPR art. 15/17/20)** | ✅ | M | **Shipped 2026-08-08 (#430).** The privacy policy previously stated outright that neither existed and to email us — so every access/erasure request was a manual job, and the policy was honest but the product was not compliant-by-design. `GET /api/users/export` returns one JSON file (profile, plans with their request/response blobs re-parsed, meals, fridge, pantry staples, feedback reports, paid invoices), rate-limited 5/hour because it is the heaviest read in the app. Fields are **picked, not dumped from the table models**: `FeedbackReport` carries advisory LLM triage output and the moderating admin's id, which is state *about* the user, not theirs — and a table dump auto-exports whatever a future migration adds. The payload names its own omissions in `excluded`, since an export that silently drops a category reads as complete. `POST /auth/delete-account` mirrors `admin.delete_user` (one DELETE; owned rows CASCADE, `SaleRecord`/`InviteToken` anonymise via SET NULL so the VAT ledger outlives the person) with two deliberate differences: **no `AdminAuditLog` row** (that row records who deleted whom — here they are the same person, and retaining the address of someone who asked to be erased defeats the point), and **the Stripe subscription is cancelled first, with a Stripe failure aborting the whole request as a 503** — the alternative is a live subscription charging a card for an account with no login and no billing portal. Guards: demo refused, admin refused (so the operator cannot lock themselves out of their own panel with a correctly filled form), then the current password re-verified. Both privacy pages and both terms pages were rewritten in the same PR — the code and the claim have to move together. |
| **`passwordresettoken` retention sweep** | ✅ | S | Housekeeping, **not** a launch blocker. Reset tokens are stamped `used_at` and never deleted, so the table grows monotonically. `ix_passwordresettoken_expires_at` already exists for exactly this (a global `DELETE ... WHERE expires_at < cutoff`) — the index landed ahead of the job, same as `ix_authsession_expires_at` did before `authsession_cleanup`. Simpler than that one: no self-referencing FK to sever, so it's a plain DELETE plus a systemd oneshot. Insert volume is bounded by the 60s per-account cooldown, the 5/min IP limit and the one-live-token-per-user index, so it never threatened the VPS in the meantime. **✅ SHIPPED 2026-08-08** — `services/passwordresettoken_cleanup` + `app.scripts.passwordresettoken_cleanup` + `mealbot-passwordresettoken-cleanup.{service,timer}`, daily 04:00, **30-day** retention (longer than authsession's 7 because a reset row is the audit trail for "someone changed my password", a question that reaches an operator weeks later, and the volume that buys is negligible). Two things the build turned up that the sentence above had subtly wrong: the one-live-token index is predicated on **`used_at IS NULL`, not on expiry**, so a user holds at most one UNSTAMPED row *ever*; and a second reset request does not insert alongside the first, it **supersedes by stamping it** (`void_outstanding_tokens` runs an UPDATE, not a DELETE, and it is called on the mint path at `password_reset.py:102`). So the rows this sweeps are overwhelmingly stamped ones, and the growth driver is reset *requests* rather than outstanding links. No manual step on the box — `sync-systemd-units.sh` installs and enables a new timer on its own (§7). |
| **Cross-provider LLM fallback** | ✅ | — | **LIVE 2026-11-01.** `openai/gpt-6-luna` is in prod `LLM_MODELS` next to the Gemini models, so a Gemini-wide outage (quota, API, a dep break like #182) has a non-Google model to fall through to. Built in #517 (Responses API, `store=False`), disclosed in #518 (privacy policy names OpenAI). The owner skipped the user email: the only accounts are his and his wife's. Prep from #183 still applies: placeholder keys normalize to unset, and a startup check logs a keyless or single-provider chain. |
| **Legal basis + explicit consent for diet data (GDPR Art. 9 / 13)** | ✅ | M | **Shipped 2026-11-01 (#521, #522, #523).** The privacy policy had named no legal basis anywhere, while diets, allergies and ingredients to avoid (health data, and halal/kosher reveal religion) went to Google and OpenAI. Now: a legal-basis table in both policy editions, and explicit consent recorded per person (`HEALTH_CONSENT_VERSION`, `HealthConsentEvent` history) before any request carrying those fields is accepted. Withdrawal empties the fields in saved plans. Plans without them need no consent. A consent text change means bumping `HEALTH_CONSENT_VERSION` in `backend/app/core/legal.py` AND `frontend/src/legal.ts` (CI compares them). The OpenAI DPA is signed (2026-11-01), and the special-category use was declared to privacy@openai.com the same day; their reply is pending. |
| **LLM providers keep nothing they don't have to** | ✅ | S | **Shipped 2026-11-01 (#524, #525).** OpenAI calls send `store=False` (#517). AI Studio logging was ON for the prod Gemini project (55-day retention); the owner switched it off and deleted the logs, and every Gemini request now sends `store: false` as well (#524), so a toggle flipped back on cannot log Mealbot's requests. The flag sits in the genai client's `extra_body`, because instructor drops it from the request config without a word. Gemini's adjustable safety filters are pinned OFF for text and vision (#525, owner's decision; Google's default for 2.5+ is off too per its [safety settings guide](https://ai.google.dev/gemini-api/docs/safety-settings), updated 2026-10-15, and child-safety blocks cannot be disabled). |
| **Delete the old `POST /plan/{id}/regenerate`** | ⬜ | S | After 31 January 2027. Since #1247 the app makes one dish again at a time (`/days/{d}/meals/{m}/again`); the old route only serves tabs still running the bundle from before. Goes with its tests, `RegeneratePlanRequest`, `FrozenMeal` and `expand_leftover_groups` where nothing else uses them. |
| **Held dependency upgrades** | ⬜ | M / S | Three Dependabot updates are held by `ignore` rules in `.github/dependabot.yml`, each with its lift condition beside it. **python ≥ 3.15 image** (closed #619): onnxruntime, pulled in by fastembed, has no cp315 wheel, so the backend image cannot build; lift when it ships one, and move the CI `python-version` in the same PR. **anthropic** stays at instructor's exact extra, `2.3.0` for 1.18; only the evals use it. (**openai** was held too until instructor 1.18 allowed the `jiter` that openai 3 needs.) (**sqlmodel** was held too until 2026-11-21: #627 made every timestamp column `timestamptz`, then the bump to 0.0.50 with SQLAlchemy 2.1 lifted the hold.) **TypeScript 7** (closed #515): `typescript-eslint` 8.71 accepts only `typescript <6.1`, so `npm ci` fails. The ignore covers `>=7` only, so 6.x bumps still arrive. Lift when typescript-eslint supports 7. |

---

## Parked (deliberate non-goals — revisit later)

Trivy/CodeQL/SAST · coverage gates (codecov) · ruff-format/black · auto-merge for
human PRs · pre-commit hooks · blue-green/zero-downtime deploy · staging env ·
multi-region/CDN · load testing. **The app now takes payment (2026-07-16)** — so
several of these (staging env, zero-downtime deploy, coverage gates, SAST) are
worth revisiting as it hardens toward a public launch.

---

## Suggested sequencing (dependency-aware)

```
Alpha LIVE (trymealbot.com)  ──►  real user feedback  ──►  informs the below
     │
     ├─ ✅ done: editable results, real-time cooking mode, edit-telemetry CAPTURE,
     │          two prod-hardening passes, mobile UI + camera, the 07-11 stability
     │          run, the full Admin epic (usage tracking → RBAC → stats → dash),
     │          post-launch hardening (#215/#216/#218), and the calendar-dates
     │          thrust (#220 ModalShell + cookbook mobile → #221 start_date →
     │          #222 month-grid calendar → #224 UX polish)
     │
     ├─ 🅿️ user-edits-as-feedback — capture runs, CONSUMPTION parked until
     │     there are enough users to learn from (see Full release)
     │
     ├─ Monetization track: token-usage tracking ✅ (#189) ─► paygate ✅ LIVE (#199–213)
     │
     ├─ calendar dates ✅ (#220–222, #224) ─► leftovers ✅ (#226–229, #232, #234, #235)
     │
     └─ ⬅ THE BINDING CONSTRAINT IS NOW USERS, NOT FEATURES
           │
           ├─ registration OPEN since 2026-12-17 ✅
           │
           ├─ Growth: first paid test to 2026-12-25 ─► write-up ─► what to change
           │     on the landing page, then pages people find by searching
           │
           ├─ iPhone app: everything but the Apple account and the review
           │
           └─ usage data ─► un-parks the edit-feedback loop
```

**The product is in good shape and almost nobody is using it yet.** More features
do not obviously help, because there is no usage to say which ones matter.
Highest-signal candidates now:
1. **People.** Registration is open, so every step from the ad to the first plan is
   measurable. Read the first paid test after 2026-12-25, fix the step where people
   leave, then repeat it.
2. ~~**Close the edit-feedback loop**~~ — **PARKED 2026-07-20.** Capture keeps
   running so nothing is lost, but there aren't enough active users to learn
   from: consuming a handful of one-person corrections would make generations
   *worse*. Un-parks itself once growth lands. Still the differentiator the
   telemetry was built for — just not yet.
3. ~~**Cheap hygiene wins** (S each): `authsession` cleanup job, password-change
   endpoint.~~ **Both shipped + deployed 2026-07-16 (#215, #216)** — and the cleanup systemd
   timer is now installed + enabled on the VPS, so this track is fully closed.
4. ~~**Cross-provider LLM fallback** (S) — the resilience gap the 07-10 outage
   exposed is still open (chain is all-Gemini); a one-line `LLM_MODELS` change
   once #517 and #518 are live: append `openai/gpt-6-luna` (key in prod since
   2026-11-01), after emailing users about the policy change.~~ **LIVE
   2026-11-01** (#517, #518). `openai/gpt-6-luna` is in prod `LLM_MODELS`; the
   owner skipped the email because the only accounts are his and his wife's. See
   Cross-cutting.
5. ~~**Verified Resend sender domain** (S) — the sandbox `onboarding@resend.dev`
   only delivers to the Resend account owner, making *every* user-facing email
   undeliverable; a hard prerequisite for password reset.~~ **DONE 2026-07-21** —
   owner verified `trymealbot.com` in Resend + set `ALERT_EMAIL_FROM`; password
   reset delivers end-to-end from `noreply@trymealbot.com`. See **Launch
   readiness**.
6. ~~**Leftovers (`meal_type`)** (M) — unblocked by the calendar-dates thrust.~~
   **SHIPPED + LIVE 2026-07-19→20** (#226–229, #232, #234, #235) — and built as a
   **link**, not a `meal_type` value; see the Full-release entry for why that
   distinction mattered.

7. **Cheap product wins** (added 2026-07-20) — small items that improve the
   experience of anyone growth actually brings in, worth slotting between the
   bigger pieces: **pantry staples** (✅ **shipped 2026-07-24, #273** — no more
   salt on every list), **shopping-list export/check-off** (✅ **shipped 2026-07-24, #280** — copy/share/tick), **"repeat this week"** (S–M, drives
   repeat usage), **waste tracking** (M, which doubles as marketing material),
   and **bigger leftover batches** (S–M — mostly a planner-policy change, since
   the invariants and portion maths already support fan-in; motivated by baby
   food, where batch-cook-and-freeze is the normal pattern). **Nutrition/macros**
   and **household/shared account** are also on the board but are genuinely
   larger and each carry a caveat — see their Full-release entries. **Added
   2026-07-26 (owner):** **inline step-timer follow-up** (S–M — the feature
   shipped in #152; the open part is the countdown stalling on a locked phone,
   English-only duration parsing, and one-timer-at-a-time) and **pieces instead
   of grams** (M — a display-layer conversion over a sourced piece-weight table,
   which also drags the never-exposed `measurement_system` preference into the
   settings form). Both are cook-time/shop-time quality-of-life, i.e. exactly the
   kind of thing new users judge the app on. **Status 2026-11-26:** everything in
   this item has shipped (repeat this week #437/#439, waste tracking #440/#441,
   bigger leftover batches, the step-timer follow-ups #318/#319/#321/#331, pieces
   instead of grams #332/#334/#336, nutrition v1 and its Open Food Facts rows,
   and both household phases); see each Full-release row.

**Launch is engineering-ready but 🅿️ parked by the owner (2026-07-23).** The
whole gated chain (Resend domain → password reset → funnel instrumentation) is
shipped and E2E-verified; the flip is mechanically one env var — but the owner is
**holding it until the product feels ready to differentiate on**, rather than
opening an undifferentiated app to its one-shot first impressions. So the
standout work is now **completing the product**: the **dietary differentiator**
(**all 5 slices SHIPPED #283→#296**) and **Growth phase 2a (landing page,
SHIPPED #309→#315)** — both now done, after which the flip
happens whenever the owner judges it ready. **Cross-provider LLM fallback** (#4)
has been live since 2026-11-01.

**If you want something small instead of/alongside growth** — pantry staples
(**shipped 2026-07-24 #273**), shopping-list export/check-off (**shipped
2026-07-24 #280**) and the disk-usage alert (**shipped 2026-08-02 #351**) are all
done, as is the **`passwordresettoken` retention sweep** (**shipped 2026-08-08**);
so are the next-cheapest product win, **"repeat this week"** (shipped 2026-08-09,
#437/#439), and the cheapest remaining risk-reducer, **cross-provider LLM
fallback** (live 2026-11-01, #517/#518). The **admin-dashboard polish** (Admin & operations 4b) and the
**periodic Docker disk-cleanup** ops job (Cross-cutting) are the two owner-
requested items added 2026-07-21; both shipped.

**The one bigger bet worth calling out** (added 2026-07-21; **research groundwork
done 2026-07-23 — `docs/dietary-reference.md`**): **combinable dietary
restrictions & allergies** (Full release). It's an `L`, not a quick win, but it's
the clearest *paid* differentiator on this document — a growing, underserved,
high-intent audience — and it's the value prop the landing page should lead with.
The cited reference is already researched, so the buildable slices are now
schema+compat (**✅ #283**) → reference-layer encoding (**✅ #285**) → prompt (**✅ #288**) → allergen screen (**✅ #291**) → UI. If it pans out, it changes what the whole Growth push is
selling, so it's worth doing *before* pouring spend into campaigns for the
generic "AI meal plans" pitch.
