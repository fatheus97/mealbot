# Shared households: design

Status: designed 2026-11-02. Not built. Owner decisions taken that day are marked **(decided)**; the
rest carry a recommended default the owner approves or changes before the slice that needs it.

Goal: two or more accounts (first: the owner and his wife) share one plan list, fridge, pantry
staples and cookbook. Login, consent and preferences stay per person; so did billing until Phase 2.

How this was produced: four read-only mappers listed 212 single-owner assumptions in the code, three
independent designs (MVP-first, risk-first, long-term-first) were scored, the risk-first one won and
took the best parts of the other two, and an adversarial critic added 18 gaps. Every gap is placed
below; the list at the end says where.

## Invariants

| | |
|---|---|
| I1 | A request touches kitchen rows of the caller's current household only. Deliberate global reads stay as they are: admin, the sweeps. RAG examples are the household's own since decision 11. |
| I2 | Every fridge, staples or plan-state write of one household serializes on one advisory key. |
| I3 | Diet and allergy data about a person exists only under a current consent (theirs, or the entering member's for a one-off entry), and a plan whose covering consent is gone is treated as having lost it. |
| I4 | A member's deletion never deletes another member's kitchen. The last member's deletion deletes the household. |
| I5 | `is_admin` and `is_demo` are never inherited through a household. Since Phase 2 an admin's access and uncapped AI allowance do cover the other members, as any payer's do. |

## Phase 1: what the owner and his wife need

Everything ships behind `HOUSEHOLDS_ENABLED` (default false). Until it flips, every account is a
household of one and behaves exactly as today.

### Data model

New:

- `household(id serial PK, created_at, fridge_version int NOT NULL DEFAULT 0, staples_version int NOT NULL DEFAULT 0)`.
- `"user".household_id int NOT NULL`, FK household.id (NO ACTION), indexed. Every account is always in
  exactly one household.
- `dietaryprofile(user_id PK FK user CASCADE, diet_types, allergens, avoid_ingredients jsonb, updated_at)`.
  One row per person, written only under that person's current consent **(decided: saved profiles,
  merged automatically)**.
- `planhealth(id PK, meal_plan_id FK mealplan CASCADE, entered_by_user_id FK user CASCADE, subject_user_id NULL FK user CASCADE, diet_types, allergens, avoid_ingredients jsonb)`.
  `entered_by_user_id` is whose consent covers the row. `subject_user_id` is the member the row
  describes, or NULL for a one-off entry typed for this plan (a guest, a child without an account).
  A row is written for every contributor even when all three lists are empty. Readers check the
  plan's `health_data_removed` first: a removed plan has no usable health data whatever its rows
  say (and its rows are deleted, see Migrations 6). Only on a plan that is not removed does a
  missing row mean a deleted member.
- `householdinvite(id, household_id FK CASCADE, invited_normalized_email, token_hash UNIQUE, created_by_user_id FK user CASCADE, expires_at TIMESTAMPTZ)`.
  Redeem is `DELETE ... WHERE token_hash = :h AND invited_normalized_email = :email AND expires_at > now() RETURNING household_id`,
  so it is single-use by construction and a wrong account burns nothing. Revoke is a delete. No
  status columns.

Changed (the column is renamed in place, then only the rows of accounts whose household id differs
from their user id are rewritten, by a join; see Migrations 5):

| table | after |
|---|---|
| stockitem | `user_id` becomes `household_id`, FK household CASCADE. |
| pantrystaple | `household_id`, plus `UNIQUE (household_id, lower(name))`, declared in the model so `create_all` builds it. |
| mealplan | `household_id` CASCADE; new `created_by_user_id` NULL, FK user SET NULL, backfilled from the old owner; `UNIQUE (id, household_id)`; `ix_mealplan_catalog` follows the rename. `request_json` gains `health_contributors: [user_id, ...]`, every `entered_by_user_id` among the plan's rows, one-off entries included, and new writes carry the four health fields empty. |
| mealentry | `household_id`; composite FK `(meal_plan_id, household_id) -> mealplan(id, household_id) ON DELETE CASCADE ON UPDATE CASCADE` replaces the single plan FK, so an entry cannot sit in another household than its plan. The favourites index `(household_id, is_favorite)` is declared in `__table_args__` (today it exists only in a migration). |
| wasterecord | unchanged, per person. Added to the export (it is missing today). |

Favourites stay one bit per meal: unstarring removes the recipe for every member **(decided)**.

Per person and unchanged: sessions and tokens, flags, the Stripe mirror, trial flag, terms, consent
and its history, feedback, campaigns, telemetry, `LlmUsage`, `SaleRecord`, and every preference
column. In phase 1 whoever generates decides the preferences (language, layout, spices).

Removed: the `User.fridge_items`, `meal_plans` and `meal_entries` relationships, so every stale
kitchen `user_id` read becomes a mypy error.

### Migrations

1. **`household_01`** backfills `household.id = user.id` for every user, then `setval`. The lock key
   `(KTCH, id)` therefore keeps its value for every account that exists at migration time, so old and new code
   serialize for those accounts during the deploy window. An account the old stack creates inside
   the window gets its household id from the sequence instead; for those seconds its old-code key can
   contend with another household's, and old and new code do not serialize for it. Accepted.
   `household_01` (#532) also starts the household sequence at `user_id_seq`'s next value, so new
   accounts usually get a household id equal to their user id too. Usually, not always: two
   concurrent inserts can swap their pair, and an insert that names its household (a join) uses a
   user id without a household one. Nothing may assume `household_id = user_id`.
2. A **BEFORE INSERT trigger** on `"user"` creates a household when `household_id` is NULL. It also
   covers the old stack during the deploy window (which still inserts users without the column), Core
   inserts, `scripts/create_user.py` and hand-run SQL. It is also attached as a metadata `DDL`
   listener so pytest's `create_all` schema has it.
3. An **AFTER DELETE trigger** on `"user"` deletes the household when no user references it. It
   first runs `SELECT 1 FROM household WHERE id = OLD.household_id FOR UPDATE`, so two last members
   deleting at once (or one deleting while the other leaves) cannot both miss the last-member case.
   Leave takes the same row lock. These are the repo's first triggers, justified by three bare
   `DELETE FROM "user"` paths that run no app code.
4. **Test sequence offset:** conftest restarts `household_id_seq` at 1000001 after `create_all`.
   Otherwise user ids and household ids coincide in tests (as in prod for most accounts), and a
   swapped-id bug passes. This offset is load-bearing.
5. **`household_02`** renames the kitchen columns and their indexes (`ALTER INDEX ... RENAME`, including
   the migration-only `ix_mealentry_user_id_is_favorite`), so prod and the `create_all` schema match.
   The test-db dry run compares the prod index list with the metadata. After the renames the
   columns still hold user ids, so before the FKs go on every kitchen table moves its rows to the
   account's household in one statement:
   `UPDATE t SET household_id = u.household_id FROM "user" u WHERE u.id = t.household_id AND u.household_id <> u.id`.
   For accounts that existed at `household_01` the two ids are equal and nothing is rewritten; the
   dry run seeds an account whose ids differ and checks its rows land in its own household.
   The renames, the remap and the FKs are one migration transaction, so no row is written in
   between. `household_02` first refuses to run if any household has more than one member: none
   can before PR 5 ships joins, and two members' rows landing in one household could collide on
   the new staples unique key. Before adding the FKs it checks that every kitchen row's
   `household_id` exists in `household` and fails with the table and the count if not, which
   reads better in a deploy log than an FK violation. Every unique key that includes
   `household_id` (the staples key, `uq_mealplan_id_household_id`) is created after the remap,
   so a swapped pair (A with ids 5/7, B with 7/5) cannot collide midway through the UPDATE; the
   dry run seeds such a pair holding the same staple name.
6. **`household_03` copies, it does not move.** It writes a creator `planhealth` row for every plan
   that is not already removed and has a creator (attributed to `created_by_user_id`, exact while
   every household has one member), holding that plan's health fields, and **leaves the blob as it
   is**. The reason is the deploy window, read the
   other way round: the old container keeps serving until the swap, and it reads only the blob. A
   blob emptied by the migration would make it fail OPEN, silently: a regenerate sent to the model
   without the allergens, an edit with no warning, a withdrawal that clears nothing and leaves rows
   behind. Copying keeps the old code correct. After the swap the new code reads the rows, writes
   rows for new plans with the four blob fields empty, and a withdrawal clears both. The window
   has two cases, and both fail closed:
   - **the old stack writes a plan:** a carrying blob and no row. Readers treat that blob as the
     creator's row;
   - **the old stack withdraws:** it empties the blob and sets `health_data_removed`, but the copied
     row survives. `health_data_removed` is a key of the stored request in `request_json` (the
     `MealPlanRequest` field), not a column, and stays there in 3a; it is the one flag both stacks
     read and write. It takes precedence over every row and the blob: a removed plan is never generated from, screened with or exported as health data,
     whatever rows it still has. And because consent was withdrawn, those rows must also go: the
     new code runs one idempotent statement at startup that deletes the `planhealth` rows of every
     plan whose blob says `health_data_removed`, so they are gone seconds after the swap. It scans
     every plan's `request_json` (no index covers the key), which is fine at today's scale and
     temporary: the contract migration (`household_04`, 3b-1) runs the same delete once, before
     emptying the blobs, and takes the startup statement out. The old code never rewrites the health fields of a blob otherwise (an edit touches
     `response_json` only), so withdrawal is the only blob change a row can miss.

   The contract step that empties the old blobs ships as `household_04` in 3b-1, when the code
   serving during its deploy window is 3a's, which reads the rows first.
   Details the map of the code settled:
   - every plan that is not already removed gets its creator row, even with three empty lists; the
     row's existence is also what makes the copy idempotent. A plan whose blob already says
     `health_data_removed` (withdrawn before the migration) gets no row: it has nothing to copy,
     and a row would only be deleted again at the first startup;
   - `diet_types` is copied reconciled (a legacy blob with only `diet_type` becomes `[diet_type]`),
     `balanced` included, because generation reads it; order is kept, since it drives the prompt
     lines and the screen;
   - `subject_user_id` is NULL for copied rows: a blob was typed per generation and may describe a
     child or partner, so it is not evidence about the creator's own health. 3b treats such a row
     like any one-off entry: its consent is `entered_by_user_id`'s, it is merged as typed, and
     when that member's consent is not current a regenerate answers 403 naming that member (the
     creator), as for the stored request today;
   - a plan with `created_by_user_id` NULL cannot be attributed: it gets no row and its blob is
     emptied with `health_data_removed` set. This is the one deliberate exception to "copy, don't
     move", and it fails closed. Zero such plans are expected, since the last member's delete
     cascades the household's plans; the dry run seeds one;
   - three blob shapes live in `request_json` (a plan's `MealPlanRequest`, Cook Now's
     `CookRecipeRequest`, the cookbook's `FavoriteRecipeRequest` with no health fields), and the
     frozen predicate is `health_data_consent_01`'s `_carries` (the earlier draft of this doc called
     it `_blob_carries`).
7. Descriptive revision ids, the first with `down_revision = "health_data_consent_01"`. Re-check for a
   single head right before each merge. CI does not run migrations: every one gets an
   upgrade/downgrade/upgrade dry run on `test-db` with seeded rows, never the shared dev DB.
   `downgrade()` refuses when any household has two or more members. Downgrading `household_03`
   writes each plan's creator row back into its blob (the inverse of the lift) and drops every other
   contributor's row. A plan whose creator was deleted (`created_by_user_id` NULL) has no creator
   row to restore, so its health data is dropped too; the dry run seeds that case. Downgrading
   `household_05` drops `dietaryprofile`: an emergency rollback loses saved profiles, the one
   downgrade that destroys Art. 9 data rather than moving it, and it logs how many it dropped.
8. **Deploy window (default: accept).** Between migrate and swap the old container's kitchen
   endpoints fail for seconds. The alternative is expand/contract, three extra PRs.

### Authorization

- `Kitchen(user_id, household_id: HouseholdId)` comes only from `Kitchen.of(user)`, reading the row
  `get_current_user` already loaded; never from the client. An AST test allows `HouseholdId(` only
  there and in test helpers.
- `lock_kitchen(session, kitchen)` takes the advisory lock on the household id, re-reads the user's
  `household_id` and returns 409 `household_changed` on a mismatch. Join and leave take it too, in
  ascending id order for two households. All 17 current call sites move to it.
- `replace_fridge_items` and `replace_staples` both refuse to run without the lock (staples has no
  lock today), and `PUT /staples` takes it.
- `load_plan(session, kitchen, id)` and `load_entry(...)` return 404 for another household. They
  replace the 15 `.user_id != current_user.id` checks and become the only `session.get(MealPlan|MealEntry)`
  callers in the API.
- **Route matrix test:** every route with a `plan_id` or `meal_entry_id` returns 404 for household B
  on household A's ids; every list endpoint returns none of A's rows; a path parameter the test does
  not classify fails it.
- A draft is for whoever holds it: its creator, and the member who last un-confirmed it
  (`unconfirmed_by_user_id`), who did that to change it. `visible_to` in `app/services/kitchen.py` is
  the one rule: `load_plan` applies it on every route with a plan id, reads and writes alike, and the
  list and the calendar use it too. For anyone else the draft is a 404. While the plan was confirmed
  the whole household saw it, so this never shows more people anything.
- Generating a plan sweeps the drafts no other member holds (`unheld_draft`): your own, and those
  whose creator left or was deleted. A draft two members hold stays until one of them confirms or
  deletes it, whichever of them generates.
- RAG "own" examples become the household's. The admin funnel reads confirmed and cooked through the
  creator.
- Deferred hardening: an ORM scope criterion or row-level security. RLS first needs a non-superuser
  app role; the app connects as the superuser today.

### Concurrency for two phones

The lock serializes transactions, but the fridge and staples are whole-list PUTs, so a stale phone
can still overwrite the partner's edit.

- `replace_fridge_items` and `replace_staples` bump `household.fridge_version` / `staples_version`.
- A plan has a version of its own: `content_version`, a digest of `response_json`, on every answer
  with a plan and on a meal edit's. Regenerate and Confirm act on the whole plan and send the one on
  screen: another one is 409 `plan_changed_meanwhile`, before the model is asked or food is taken.
  A meal edit sends the meal it was made from (`seen`) and is 409 `plan_meal_changed_meanwhile` only
  if that meal changed, so two people can edit two meals at once. The date is not part of it: the
  last choice wins. Confirm sends a date only if one was picked on that screen (or the plan has
  none), so a draft moved in the calendar elsewhere keeps the date it was moved to.
- The shelf token is household-scoped, `<household_id>:<version>`, sent as `X-Fridge-Version` /
  `X-Staples-Version` on GET **and** on PUT and merge responses. A PUT with a token for another
  household, or a stale one, gets 409 `fridge_changed` / `staples_changed` and writes nothing. A PUT
  without a token is accepted, so an old bundle keeps working. An item added by hand is no conflict:
  when its PUT is refused, the client sends that one item to `/fridge/merge`.
- The client stores the token beside the cached list. Every PUT names the token of the list it was
  made from and goes out only after the previous PUT returned. A PUT made from the same list as its
  own caller's previous PUT carries that one's edits, so it sends the token that one got back: two
  quick edits on one phone never 409 each other. A PUT from another component does not carry them,
  so it keeps its old token and the server refuses it rather than letting it overwrite.
- Shared queries (fridge, staples, plan list, calendar, cookbook) get `refetchOnWindowFocus: true`
  and `staleTime: 30s`. The shopping list also reads itself again every 15 s while it is on screen:
  two people tick it off in one shop, each with it open all along.
- Benign writers stay unlocked: reschedule, cookbook remove, star, record waste.

### Diets, allergies and consent

- Each person's profile is saved under their own current consent. The consent text gets a new
  version (backend `HEALTH_CONSENT_VERSION` and `frontend/src/legal.ts` together) saying household
  members see the profile and plans are generated with it. Everyone is asked again, **in PR 7, right
  before the flag flips** (decision 12): `has_health_consent` is an equality check, so a bump makes
  every request with health data 403 until the user consents again, and doing that for a feature
  nobody can use yet would be noise. 3a stays within today's text (the same data, typed by the
  user, for the same purpose); saved profiles and eaters (3b) exist only behind the flag until then.
  The flag must not be able to go on before the new text exists: 3b-2a adds
  `HOUSEHOLD_CONSENT_VERSION: Final[str | None] = None` to `backend/app/core/legal.py`, the first
  consent version whose text covers households. `HOUSEHOLDS_ENABLED` has no effect unless it is set
  and `HEALTH_CONSENT_VERSION >= HOUSEHOLD_CONSENT_VERSION` (compared as dates); set before that,
  the backend logs an ERROR at startup. Not a refusal to start, as first written: in prod that is a
  crash-looping backend, the whole site down over one dark feature. Only PR 7 sets it, together
  with the bump.
- **Generation** picks who is eating; the server defaults to all members when the field is missing in
  a household of two or more (an old bundle must not silently skip the partner's allergies). A
  household of one with no selection behaves byte-identically to today. Each eater needs current
  consent, otherwise 403 naming the member, and the UI offers to untick them. One-off entries need
  the generating member's consent. Cook Now follows the same rules.
- **Merge** is a deduplicated union, shown to the user before Generate, with 422 on overflow and no
  silent truncation (`sanitize_input` truncates today).
- Settled in 3b-2b (owner's check-in Q6-Q9, 2026-11-03, defaults he can still overrule): only an
  eater whose saved profile carries health data needs consent; only contributors whose data
  carried something count as lost when deleted; someone alone in their household uses only the
  typed fields, their saved profile does not apply (New says so to whoever has one saved and
  consents, and one tap adds it to the form; it is never filled in by itself); the 403 names the
  member by email (accounts have no name).
- **After the LLM**, under the household lock, keep only contributors who still exist, are still
  members and still consent, then write `planhealth` and `health_contributors`.
- **Lost data is treated as lost.** A plan whose `health_contributors` lists someone with no
  `planhealth` row left (their account was deleted, which cascades with no app code) reads as
  `health_data_removed`: regenerate returns 409, edits warn, repeat refuses. One-off rows are
  entered by a member and cascade with that member, so a child's allergies cannot vanish silently;
  the plan reads as removed instead.
- **Readers fail closed during the deploy window:** a plan whose blob still carries health fields and
  has no `planhealth` rows is read as the creator's row.
- **Withdrawal while staying:** delete the person's profile and every `planhealth` row they entered
  or that describes them in the household, and flag those plans `health_data_removed`.
- Editing screens against the plan's `planhealth` rows whoever edits (since 3b-1). Repeat refuses a
  removed plan (3b-1), and re-screens the copied meals against the current eaters and fails closed
  (3b-2).
- An allergy saved after a plan was made reaches that plan (`with_saved_now`): regenerate and
  "something is missing" add what its members have saved since, also for the one left alone in the
  household, and the warning after an edit reads the allergies too. It only adds. To
  know whom a plan is for, every eater gets a row, an empty one when they had nothing saved. Plans
  made before 27 December 2026 lack the empty ones. Meals already in the plan are not checked again.
- Known limit: a `baby_food` member makes every meal infant food. Shown in the UI; per-slot eaters
  are out of scope.

### Join and leave

A review of this section against the code, running the races on a real Postgres, changed it in
several places before any of it was written (check-in Q15, Q16). The reasons are kept below because
each one is a trap for whoever changes it next.

- **Invites:** any member of a household below the cap mints one: email-bound, single-use, 48 hours,
  at most 3 open. The code is a `create_refresh_token()` plaintext (`secrets.token_urlsafe(32)`, 256
  bits), stored only as its hash, because it unlocks a kitchen holding other people's allergy data:
  never a short human-friendly code. Mint and redeem are rate-limited per user, like the consent
  endpoints. Both the minter and the redeemer must be verified, non-demo accounts, and the minter's
  household must have access. Asking
  again for the same address replaces its invite, since whoever asks has probably lost the code. An
  address already in the household is refused. `GET /household` shows every member the members and
  the open invites, never the code or its hash, and any member can revoke one: there are no roles.
  Expired rows are deleted daily (`mealbot-householdinvite-cleanup`), with no retention window,
  because each holds a third party's address. Redeeming never creates an account; a partner without
  one gets an admin invite first while registration is closed.
- **Billing:** one member with access, on either side, is enough to join, and then covers everyone;
  the AI spend cap is the household's (Phase 2). Until 2026-12 each member needed their own.
- **Join** is allowed only from a household of one. Redeem runs in this order, and the order is the
  point:
  1. The caller is verified and non-demo.
  2. Look up the invite's `household_id` by `token_hash` (a plain SELECT; a miss is 404). The caller's
     own household is also a 404 (a self-minted code would otherwise delete the household it stands
     in, and fail on its foreign key).
  3. Take both households' advisory locks in ascending id, then re-read the caller's household (409
     `household_changed`). `lock_kitchen` cannot do this: it re-reads membership, so it always 409s on
     a household the caller is not in yet, and its record holds one id.
  4. Lock both households' user rows, `ORDER BY id FOR NO KEY UPDATE`. Account deletes take no kitchen
     lock and lock the user row first, so taking plan rows before user rows deadlocks with one (run,
     and it does). This also keeps the target's last member from disappearing mid-join.
  5. The caller must be alone in their household, checked only now: an invitee of theirs could have
     joined during the wait, and moving that person's kitchen would then end in a foreign-key failure.
  6. The email-bound `DELETE ... RETURNING`. Zero rows is the same 404 as an unknown code, so the
     endpoint cannot be used to learn which emails hold invites.
  7. The cap, then every member being active and one of them entitled (an invite minted while its sole member was
     being deactivated outlives the delete of their invites, so this is what closes that door), then
     consent (check-in Q16): everyone holding carrying
     `planhealth` rows on either household's plans must have current consent, because the join shows
     them to the other side. These answer 409 and name nobody. By now the caller has proved a valid
     code and the matching email, so they reveal nothing new. All of it is one transaction, so a
     refusal rolls back the DELETE too and the invite stays usable.
- **Bringing the kitchen (decided):** the joiner's drafts are deleted first. Plans and fridge rows move
  by `UPDATE ... SET household_id` (entries follow through `ON UPDATE CASCADE`, `planhealth` hangs off
  the plan id; fridge rows move as batches, so an item both partners hold becomes two batches of it,
  which the fridge already supports). Staples merge with `INSERT ... SELECT ... ON CONFLICT DO NOTHING`,
  since `UPDATE` has no conflict clause. Then the user row moves, both versions bump, and the old
  household is deleted, which takes its leftover staples and invites with it. No trigger helps: they
  fire on insert and delete of a user, never on an update of `household_id`.
- **Leave:** take the household's advisory lock, then lock its user rows as above. Fewer than two
  members is a 409 that changes nothing, whether by a stale screen or by a partner's delete committing
  during the wait: no trigger would remove the household the leaver left behind. The leaver moves to a
  new household of one with nothing but their profile and export **(default)**. Their drafts and the
  invites they minted are deleted; a plan someone who stays has un-confirmed is left to that person.
  Their own hold on drafts they un-confirmed ends (`unconfirmed_by_user_id` goes NULL), so rejoining
  does not show them what the creator has made of the draft since.
  Their `planhealth` rows go:
  - a row about them (`subject_user_id` is the leaver) is deleted, and they come out of the plan's
    `health_contributors`, so the plan keeps working for whoever stays (check-in Q15). Flagging it as
    withdrawal does would delete every row, so one person leaving would stop the other regenerating
    or repeating most shared plans and silence edit warnings about their own allergens;
  - a carrying row they entered about anyone else, a one-off for a child above all, may describe
    someone still eating there. Its plan is flagged `health_data_removed`, as a withdrawal does: fail
    closed, and all its rows go, because removed wins in every reader;
  - a row carrying nothing just goes.
- **Leave is not behind the flag,** and neither is the deactivation move: turning the flag off must not
  trap anyone in a shared household, the same rule as deleting a saved profile.
- **Admin deactivation** runs the same routine, staged and uncommitted, so a deactivated account cannot
  hold a cap slot. Its kitchen lock comes before `stop_billing`, so a 409 or a 503 changes nothing;
  after it, a 409 would leave billing stopped on an active account. The cost is that this household's
  writers wait for `stop_billing`, several Stripe requests of up to 3 attempts of 20 s each, and past
  the 30 s statement timeout fail: a rare admin action, and only while Stripe hangs. Its user rows are
  locked only after Stripe, so a partner's settings and webhooks do not
  queue behind it, and after the last-active-admin scan, so two admins deactivating each other get that
  scan's 409 and not a deadlock. The audit row names the household left and the plans marked removed. A
  deactivated sole member's invites are deleted too: otherwise someone could join a locked-out person's
  household.
- **Not touched by leaving:** the leaver's id stays in `created_by_user_id` on plans left behind. It is
  how the funnel counts them, and clearing it would make `merged_request_json` read them as unowned.
  It also stays when a member un-confirms one: moving it would lose a withdrawal on an older plan whose
  blob still carries the data, which only its creator's id leads to. Who un-confirmed it has a column of
  its own, `unconfirmed_by_user_id` (SET NULL), and holds the draft beside the creator. So the draft
  outlives the creator leaving, deleting their account or generating a new plan, and the person changing
  it can still confirm it. Until 2026-12-19 it was the creator's alone, and the person who had just
  un-confirmed it got a 404 at the next refetch.
- No removal of another member and no roles in v1. After a join or leave the client reloads the
  page, which drops every cache, so query keys can stay user-keyed.

### GDPR

- **Export:** personal data unchanged, plus the dietary profile and `WasteRecord`. Plans and meals are
  those of the household you are in now, so a leaver stops exporting the kitchen they left and its
  later edits, and a stayer keeps a plan whose maker left. On a plan another member made, only your own
  health data shows, never what they typed. Their draft stays out unless it holds your health data, and
  then its response stays out, also when you un-confirmed it and the app shows it to you: the privacy
  policy says so. Once its creator has left or is deleted, the draft is yours alone and is in your
  export, still without what they typed. A plan you repeat is yours, with the preferences it carried
  (check-in Q18). Fridge, staples, plans and meals are labelled as shared. `planhealth` only where the requester entered it or is its
  subject (Art. 15(4)), also on a plan that reads as lost, where those rows are still stored. `_EXCLUDED`
  names "other members' health entries" and "households you left", with "ask us" for what a leaver
  typed into plans left behind (check-in Q17).
- **Delete dialog:** a household of one keeps today's text. A shared household gets a branch: the
  shared kitchen stays with the other members, your health data is removed. en and cs.
  The dialog for deleting one plan follows the same rule: a shared household reads that the plan
  disappears for everyone in it. A draft is not everyone's, so there it says that it also goes for
  whoever else holds it.
- **Legal:** the privacy policy (en, and the hand-edited cs page, never regenerated) says members see
  the shared kitchen and each other's dietary profiles. `MATERIAL_CHANGE_VERSION`, `CHANGE_SUMMARY`
  (en, cs) and `TERMS_VERSION` move together. All before the flag flips.

### Phase 1 slices

Each is one PR and a no-op for solo accounts until the flag flips. PR 2 and PR 3 get the pre-push
adversarial review.

| PR | content | key tests |
|---|---|---|
| 0 | `fix(export)`: `WasteRecord` in the export. | waste exported; a meta-test that every table with a user FK is exported or named in `_EXCLUDED`. |
| 1 | `household_01`: table, backfill, `user.household_id`, both triggers (migration + DDL listener), sequence offset. | every creation path gets a household; last-member delete removes it, one of two keeps it; two last members deleting at once leave no orphan (two-connection harness); demo sweep leaves none; downgrade refuses on 2+. |
| 2 | `household_02` rekey: renames and index renames, `created_by_user_id`, composite FK, staples unique + lock, `Kitchen`, `lock_kitchen(kitchen)`, `load_plan`/`load_entry`, RAG, per-member drafts. Withdraw and export key on the creator until PR 3. | route matrix; two-member races in the `test_kitchen_lock.py` harness, with a per-user-key negative control that goes red; membership change while waiting returns 409; composite FK rejects a cross-household entry; moving a plan to another household carries its entries (ON UPDATE CASCADE is load-bearing); A's Generate keeps B's draft; index list matches metadata. |
| 3s | Safety net before any of 3: API tests that the stored health data reaches the model on generate, regenerate and Cook Now, survives repeat and a Cook Now save, and is in the export. A 3a that reads the emptied blob must go red. | each test negative-controlled against the production path it pins; the PR records the suite's test count, which 3a reconciles against; it also pins that editing, confirming, cooking, starring and regenerating a plan leave its `request_json` unchanged, the claim that makes withdrawal the only blob rewrite a copied row can miss. |
| 3a | `household_03`: `planhealth` and `health_contributors`, the copy (Migrations 6), every reader and writer switched to rows with the blob as fallback (generate, Cook Now, regenerate, repeat, edit screen, withdraw, export, telemetry), `health_data_removed` taking precedence, and the startup delete of a removed plan's rows. Byte-identical for a household of one, including two behaviours the design later changes (below). No consent change. | 3s stays green unchanged; a new plan's blob holds the four HEALTH_FIELDS empty (legacy diet_type included); copy is idempotent and attributes every blob to its creator; a carrying blob with no row reads as the creator's row; a removed plan with a row left over is never read as health data, and the startup delete removes that row; withdrawal clears rows and blob; dry run up/down/up with all three blob shapes, a NULL creator, and "row copied, then the old stack withdraws". |
| 3b-1 | `household_04`, the contract step: runs the removed-plan delete once and takes the startup statement out, gives a plan the pre-3a stack wrote in 3a's window its creator row, empties the four fields of every blob that has rows and names its contributors. Flips the two kept behaviours, for everyone: the edit screen warns from the plan's rows whoever edits (before, the editor's own consent decided), and repeat refuses a plan whose health data was removed, 409 (before, it copied it, still marked). Split from 3b so the one step that rewrites stored health data ships and deploys on its own. | dry run: the app reads every plan identically before and after, removed rows gone, idempotent, downgrade a no-op, down to `household_02` and back; editor without current consent still gets the allergen warning; repeat of a removed or lost-contributor plan 409s and copies nothing. |
| 3b-2a | `household_05` (`dietaryprofile`, empty), the profile API (GET; PUT behind `HOUSEHOLDS_ENABLED`, under the kitchen lock with the consent read as committed; DELETE), withdrawal and DELETE removing the profile whatever the flag says, the profile in the export, `HOUSEHOLDS_ENABLED` and the `HOUSEHOLD_CONSENT_VERSION` gate. Nothing reads a profile yet. Split from 3b-2 to keep the additive part apart from the generation changes. | flag off or no consent text: PUT 404; carrying data without a current consent, read fresh: 403; "balanced" alone needs none; withdrawal and DELETE remove it with the flag off again; export shows it; the startup log; user delete cascades; migration dry run with the schema equal to the model. |
| 3b-2b | Eaters and the merge for Generate and Regenerate, behind `HOUSEHOLDS_ENABLED`: `eaters` on the plan request (excluded from the stored request, the prompt and telemetry), every member by default, each eater's saved profile as their own row after the typed one, the union for the model, per-eater consent (403 naming them by email), one 422 for any non-member id, the avoid union refused when too long, `merged_request_json` deduplicating across rows, regenerate needing each contributor's consent, and the after-the-LLM re-check of every contributor (exists, still a member, still consents; their user rows FOR KEY SHARE against an unlocked account delete) that saves the plan marked when one fails. `request_to_store` now refuses to run without the kitchen lock. | a household of one, with or without a saved profile, generates byte-identically (model request, stored request, rows, telemetry); default and chosen eaters; non-member 422 names nobody; missing consent names the member; no-data eater needs no consent; the union cap; regenerate's union and consent; withdraw and leave mid-generation save the plan marked; a member with nothing saved is not a contributor. |
| 3b-2c-1 | Cook Now eaters: `/recipe/generate` resolves them like plan Generate (merged union to the model, the same 403/422 before the model call); `/recipe/cook` re-reads every eater's profile at save time, under the kitchen lock, and refuses nothing (the meal is cooked, the fridge must be updated): an eater who left, withdrew or whose consent lapsed since is left out, the others kept (check-in Q10). `SingleRecipeRequest.eaters` (`exclude`). `/recipe/favorite` stays without health data. | a household of one generates and cooks byte-identically, with and without a saved profile; default and chosen eaters on both steps; `eaters` stored nowhere; the three refusals before the model; a profile changed since `/generate` is what `/cook` stores; left, withdrew and lapsed each leave that eater out and keep the rest; the lock-first guard runs with the flag on, so a read before the lock goes red. |
| 3b-2c-2 | Repeat in a shared household: `PlanRepeatRequest.eaters`; the copy keeps the source's one-off rows under their author's consent (403 naming them, not the repeater's consent), takes every current eater's profile (refused like Generate, union cap included), and re-screens the copied meals against that union with the plan's language: an allergen, a baby-food rule or an ingredient the screen cannot read refuses the copy, 409 `plan_repeat_unsafe_for_eaters` naming the meal (check-in Q11). A leftover still carrying the server's step is not re-screened (its source meal is); one whose step was edited is. Sulphites have no screen (prompt-only at generation), so an eater's sulphites the source was not made to avoid refuse the copy, 409 `plan_repeat_unscreened_for_eaters`. On a non-English plan a meal with steps and no ingredients counts as unreadable. The planner shows the server's sentence for a repeat 422 too. Other diets and avoid lists have no deterministic screen; the copy stores them for regenerate. A household of one repeats as before. | a household of one repeats byte-identically with a saved profile and an edited-in allergen; the copy's rows are the one-off rows plus every current eater's profile, a newcomer included; `eaters` picks; an allergen, a baby-food rule and an unreadable ingredient each 409 and copy nothing; a leftover with the server's step naming "butter" passes, an edited one is screened; new sulphites refuse, sulphites the source avoided pass; a Czech meal of steps alone refuses; non-member 422, eater without consent 403, union cap 422; a one-off row's lapsed author 403, and the repeater needs no consent for another's row; repeat joins the lock-first guard. |
| 3b-2c-3 | The edit screen on a plan whose health data is gone (withdrawn, or lost with a contributor's account): in a shared household, or by someone now alone in theirs when the plan's stored `health_contributors` name anyone else, `MealEditResponse.health_data_removed` is true and the planner shows "This edit was not checked for allergies" instead of silence (check-in Q12). `request_to_store` keeps naming the contributors when it saves a plan marked, so a partner who left during generation still counts. The notice resets with Generate and Regenerate. A household of one after its own withdrawal is unchanged, and so is a plan with the flag off that names only whoever is editing it (5c: naming anyone else, it warns whatever the flag says, since leaving works with the flag off). | a plan with its data warns as before and is not flagged; after a withdrawal and after a contributor's account went, the edit is flagged, also in a two-person household left alone (deleted account, partner left during generation); a household of one stays silent, and with the flag off so does the only person a plan names; the planner shows the notice only when the server flags it (and the component test). |
| 4a | Versions, the API: `household_06` (`fridge_version`, `staples_version`, int NOT NULL DEFAULT 0), counted in `replace_fridge_items` / `replace_staples` (every writer: PUT, merge, plan confirm/unconfirm/finish/delete/reopen, Cook Now) by one conditional UPDATE right after the lock guard and before any write; `X-Fridge-Version` / `X-Staples-Version` on GET (version read before the list), PUT and merge; a PUT's token compared by equality, a stale, foreign or unparsable one is 409 `fridge_changed` / `staples_changed` (en + cs); no token accepted (old bundles). The response token is the write's own count, never a post-commit read. | stale, partner-made, foreign and unparsable tokens 409 and write nothing; two edits each with the token before succeed; no token accepted and counted; merge never refused; confirm and Cook Now count; fridge and staples count apart; staples join the lock-first guard; dry run on test-db (a held fridge write makes the upgrade give up in 6 s with nothing changed, existing/old-style/trigger households get 0/0, household columns equal to create_all, downgrade and up again). |
| 4b | Versions, the client: token kept in the query data beside the list; every PUT names the token of the list it was made from, queued behind the previous one (mutation scope, across components), following only its own caller's previous accepted PUT; a GET in flight when a PUT lands is dropped; a 409 reloads without holding the queue on the GET, and the caller shows the server's sentence, in a floating alert that stays until dismissed or the next edit (the planner's expired-items alert has its own, its dialog is gone); waste answers are recorded only once the save is accepted; no edits until a list has loaded, since a save with no token replaces the whole list; a failed background refresh shows no error over a good list; shared queries refetch on focus (staleTime 30 s). Rows are renumbered by every write, so no client identity can lean on a server id: Fridge does not re-seed under an edit or remove dialog or a pending save, and a dialog's save goes out with the old token and is refused if the list moved under it; the planner's expired-items dialog keeps its list and token together for the same reason. PantryStaples keeps unsaved chips through a reload, saves with the version they were made from, and freezes chips during a save. CORS allows and exposes both headers (for a `VITE_API_BASE` bundle). | against a double with the real server's behaviour (equality token check, every write renumbers rows): token cached beside the list; two quick saves, the second with the first's token; a save from another component refused, not overwriting; a 409 reloads and later saves pass; a failed save leaves list and token a matching pair; an in-flight GET cannot roll a save back; focus refetch once stale; no token, no header. Fridge: a reload applies with no dialog open, an edit and a remove dialog keep their row and are refused, cancel shows the reload, an add dialog holds nothing, one phone saves through a dialog left open while its earlier save returns, a queued edit and a just-saved edit stay on screen. Staples: chips survive a reload then refused, a token-only reload is picked up, chips frozen during a save. Planner sentence and token, a reload renumbering rows under its dialog refused, no waste row on a refusal. Add off until loaded, on both shelves. CORS preflight and expose. Negative controls for every guard; Vitest in its own `docker run`. |
| 5a | `POST /recipe/favorite` takes the kitchen lock and embeds after the commit (#562). It was the one writer of a plan without the lock, and a join deletes the household it inserts into. | it joins the lock-first guard; another write gets through during the embed; a failed embed still saves. |
| 5b | Invites behind the flag: `household_07` (`householdinvite`), `GET /household`, mint, list, revoke, the daily sweep and its timer. | flag off: every route 404, even for an account that could not use it; the code is shown once, only its hash stored, never logged; demo, unverified and non-entitled minters refused; cap, three open, an expired invite takes no slot; an address already in the household refused; asking again replaces; any member sees and revokes, a stranger gets 404; the sweep takes only what expired; both foreign keys cascade; lock-first guard; dry run on test-db (migrated table equals `create_all`, TIMESTAMPTZ, down and up again). |
| 5c | Leave, the deactivation move, the export. Not behind the flag. | leaving works with the flag off; alone is a 409 that changes nothing; the leaver takes only their profile and export, the kitchen stays, the new household starts at version 0; only their drafts and invites go, not a draft another member reopened; a row about them goes and the plan keeps working for who stays; a carrying row they entered about anyone else fails the plan closed; a row carrying nothing just goes; a member already lost stays lost; a carrying blob is cleared; a plan they had no part in is untouched. After the leave, a plan left behind that a partner reopens is swept by the next to generate, and with the flag off an edit of a plan marked removed still says it was not checked. Deactivation: a member of two moves, a sole member stays and loses their invites, the kitchen lock comes before billing stops and the user rows after it, a refused billing stop changes nothing (real connections), other changes in the request survive the move, the audit row names the move, a member who left meanwhile gets a sentence about them, reactivating moves nobody. Races on real connections, on a plan with both members' rows, through the real routes where the route is the one waiting: a partner's delete during a leave, a leave during a partner's delete, a partner's delete during a deactivation, two leaving at once; the member lock lets what only references a user through. Export: the household you are in now, your own rows only, nothing another member typed, their draft only with your rows on it and never its response, a plan whose maker left stays, your rows on a lost plan, labelled when shared. |
| 5d | Join behind the flag. | flag off 404, even with a valid code; a redeem while the same person's first is running gets 409; two redeems at the cap: one wins and the other's invite stays; a redeem rejected at the cap leaves the invite in place (real connections: the shared-session harness cannot show it); two people inviting each other: one joins, the other is told they share a household; the two locks are taken in ascending id; demo, unverified and non-entitled redeemers refused; unknown code, email mismatch, expired and a self-minted code all 404 alike; not alone 409; non-entitled or deactivated member refused, named nowhere; lapsed consent refused on either side, named nowhere, also for a plan whose blob carries the data, and not for a row carrying nothing; "bring" moves plans, their meals and health rows, fridge rows and staples (a staple both hold stays once), deletes the joiner's drafts, keeps their profile, bumps both versions, and the old household and its invites are gone; a delete of a member, of the minter, of the joiner during a redeem and of a member during a held redeem neither deadlocks nor orphans; a joiner deactivated during the wait is refused; kitchens past a list cap together are refused, a staple both hold counting once; a later merge keeps both sides' batches of one item. |
| 5e | Deleting an account clears what its plans can no longer use: a plan that reads as lost keeps the other contributors' rows with no reader until they withdraw or leave. Before the flag flips, like the rest of PR 5. Both delete routes, the self-service one and the admin one; the demo sweep needs nothing, since a demo account never shares a kitchen. | a plan naming the deleted person is marked removed and every row on it goes, also when the person left only had a row about them; a plan where someone else keeps a row of their own keeps working; a blob the deleted person's plan still carries is cleared; a plan they had no part in is untouched; a failed billing stop changes nothing; a join is no longer refused over a lapsed consent on such rows; on real connections, a leave and a delete in either order neither deadlock nor orphan. |
| 6a | The app learns whether households are on (`/api/config` `households_enabled`). Settings "Household": members, an invite whose code is shown once (copy, revoke), joining with a code, leaving with a confirm that replaces the button; join and leave reload the page, which drops every cache. Hidden while off, and for demo sessions. en + cs. | config reports the flag only once the consent text covers households; hidden while off and for demo; members with you marked; the code shown once and copied; a refusal in the server's words; revoke; full household offers no invite; join trims the code and reloads, a refusal stays put; leaving only after the confirm, cancel changes nothing; a load failure says so; all Czech in a Czech UI; two themes and 375 px in the browser, join and leave run end to end. |
| 6b | The saved-profile editor in the Household section (save behind the consent checkbox, remove with a confirm), the delete dialog telling someone who shares what stays with the household, and the admin Deactivate dialog saying a shared member moves out. en + cs. | shows what is saved and nothing to save until edited; saves the edited lists, leaving out values the app no longer knows; waits for consent before saving health data; cancel restores; a refusal in the server's words; removal only after the confirm and only when something is saved; the delete dialog replaces its "everything is deleted" point for a sharer and asks nothing while off; the deactivate wording only while on; all Czech; two themes in the browser with a real save. |
| 6c | Eater picker with the merged summary before Generate and Cook Now, unticking a member the server refuses for consent, the `baby_food` limit. `GET /household` gives each member's saved profile, which the consent covers, and only with a current consent: without it the server would not use the profile, so it shows nothing of it either, only `needs_consent` when it carries health data by the rule Generate refuses with ("balanced" alone does not). Nothing is sent while everyone is ticked, so the server's default stays "every member". Saving or removing your profile and granting consent refresh the household (withdrawing already refreshes everything), and it refetches on focus like the other shared queries, so a partner's change from their phone shows. A member who left since being picked is never sent. Your own saved data without consent is not a note about you: the form's consent box shows and holds Generate, as for typed diets. en + cs. | members see each other's saved profile; a lapsed or missing consent shows none of it and flags `needs_consent`, a dropped value still counts, "balanced" alone does not; nothing shown alone, while off or in a demo; everyone ticked, you marked, the union of their saved data; unticking drops a person's data, re-ticking everyone sends nothing; nobody with anything saved says so; the `baby_food` note; a ticked member the server flags is named until unticked, and nobody else, and "nothing saved" is not claimed beside them; a member who left after being picked is dropped from the request; your own flagged data asks for your consent in the form, and stops once you untick yourself; planner and Cook Now send `eaters` only once someone is unticked; a profile save, a removal and a consent grant refresh the household; all Czech; two themes in the browser, the 403 naming the partner with everyone ticked and the request going through without them. |
| 6d | The eater picker for Repeat, above the plan list in My Plans: `PlanRepeatRequest.eaters` (3b-2c-2) had no client, so a partner without consent made every repeat refuse. Same choice and rules as 6c; its hint and summary say the copy is checked against the ticked members' saved allergies and baby food rather than cooked from them. Your own saved data without consent shows the consent box there and holds Repeat. en + cs. | shared: everyone ticked sends no `eaters`, unticking sends who is left; your own lapsed consent shows the box and holds Repeat until you untick yourself; the repeat wording, also all Czech; negative controls for sending, not sending, dropping the choice, the hold, the box, the wording and the picker itself. |
| 7 | Legal: privacy en + cs, material change, owner's Czech read, the health consent version bump (decision 12). Gate before the flag flips: decision 11 (global RAG examples) is settled and, if it changes code, shipped. Then the owner flips the flag. | legal-version CI job. |

## Phase 2: before strangers use households

Owner's decision 2026-12-23 (check-in Q96): one price for the household, however many of its up to
six members use it.

- **One subscription per household. (built)** `stripe_service.household_access` says whose access a
  person uses: any active member's subscription, trial or free access covers everyone while they
  share the household, the best allowance first. Nothing is stored, so leaving, cancelling and
  deactivating need no code of their own. Joining needs one member with access on either side, not
  access of everybody.
- **Nothing is sold to a covered person. (built)** Checkout returns 403 `billing_household_covered`,
  read under the member's own `lock_billing`. A Checkout page stays open for 24 hours, so what starts
  a household's access (webhook, checkout confirm, an App Store purchase, a join, free access from
  the admin) closes the other members' open pages, under the same lock
  (`close_unneeded_checkouts`). If two members pay all the same, nothing is cancelled or refunded by
  itself: which one to keep is theirs to say. Settings and the banner tell both that one is enough,
  for as long as the other's goes on (`household_access_lasts`), and `billing_two_payers_in_household`
  is logged. An App Store payer reads it in Settings only.
- **Pooled AI spend cap. (built)** `LlmUsage.household_id` is stamped at write time and the cap sums
  the household's rows, whoever made them, plus the payer's own from before. Summing current members'
  rows instead would let a household reset its budget by deleting a throwaway member, and would
  charge a joiner's pre-join spend to the household.
- **Trial: one per household. (built)** When a household splits, both sides count as having had it
  (`has_used_trial`), or leaving and joining again would start another. Deleting the account that had
  it clears it for the others: a new account with a new card gets a trial anyway.
- **No notice about the change (2026-12-23).** `MATERIAL_CHANGE_VERSION` stays: for an account that
  shares with nobody the price, the trial and the AI limit are what they were, and production had one
  shared household, the owner's.
- **Feedback credit (built)** goes to the paying member's Stripe customer, with lock, cap and floor
  keyed on the payer, and only to a customer with a live subscription.
- **Admin funnel: (built)** members covered by someone else's access leave the "paid" denominator.
- **Payer leaving or deleting the account: (built)** a sentence in the confirm says that the others
  lose the access, or that the leaver loses theirs. Never blocked.

## Decisions with defaults (owner approves or changes)

1. Deploy window: accept seconds of kitchen errors per migration (the alternative is expand/contract).
2. Every account is always in exactly one household: yes.
3. Member cap: 6.
4. Join mechanism: an email-bound code, sent as a link since 2026-12-22
   (`/app/settings/household?join=<code>`). It opens Settings, Household, after a sign-in or a new
   account where one is needed; pasting the link or the bare code there works too. The app takes the
   code out of the address once somebody is signed in, and nginx logs no query strings.
5. A leaver keeps their profile and their export, nothing from the shared kitchen.
6. Drafts are per member.
7. Diet merge: union, shown before Generate. Cook Now eaters: all members by default.
8. Children without accounts: one-off entries per plan under the generating member's consent.
   **Replaced:** they are saved with their age ([`who-we-cook-for.md`](who-we-cook-for.md)); an
   entry for one plan alone is still possible.
9. Preferences stay per person; whoever generates decides. Household settings come when it confuses.
10. `WasteRecord` stays per person and joins the export.
11. Global RAG examples across accounts (pre-existing): plan content from one account can shape
    another account's prompt. Decide before the flag flips, not open-ended. **Default taken
    2026-11-08 (check-in Q19, the owner may still overrule): the household's own cookbook only.**
    A saved recipe can carry text someone typed by hand, and the privacy policy never said it is
    shown to other accounts. The small-cookbook boost and both fetch sizes stay as they were for a
    household's own meals.
12. Health consent version bump: in PR 7 with the legal texts, not in PR 3 (see "Diets, allergies
    and consent"). **(decided 2026-11-02)** Decision 1's "accept the window" does not cover the
    health data copy: there the window fails open and silently, so 3a copies and 3b-1 contracts.

## Where each critic gap went

| gap | severity | placed in |
|---|---|---|
| one-off allergies vanish when their member leaves or is deleted | blocker | Diets: `health_contributors`, removed-on-read |
| last-member trigger race leaves an orphan household | major | Migrations 3 |
| two members subscribe through open Checkout sessions | major | Phase 2 |
| version numbers collide across households after a join | major | Concurrency: household-scoped token |
| second quick edit on one phone 409s | major | Concurrency: token on PUT, client queue |
| pooled cap reset by deleting a member | major | Phase 2 |
| old stack writes health blobs after the lift | major | Migrations 6, readers fail closed |
| demo account mints an invite | major | Join: minter must be verified, non-demo |
| feedback credit to a dormant customer | major | Phase 2 |
| Cook Now missing from the planhealth writers | minor | PR 3 |
| missing eater field skips the partner's allergies | minor | Diets: server default all members |
| contributor left or deleted mid-generation | minor | Diets: after-the-LLM filter |
| deactivated member holds a slot or covers the household | minor | Join and Phase 2 |
| leaver's invites stay valid | minor | Leave |
| a deleted member's drafts never swept | minor | Authorization: NULL-creator sweep |
| renamed columns keep old index names | minor | Migrations 5 |
| old stack cannot insert users after `household_01` | minor | Migrations 2: BEFORE INSERT trigger |
| funnel counts covered members as non-payers | minor | Phase 2 |
