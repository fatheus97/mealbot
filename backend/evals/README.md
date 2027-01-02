# LLM evals

Offline scorecards for the models behind the app, so a model change is decided on numbers.
Each use of the model gets its own suite, because they fail differently. Only the meal-plan suite exists so far; receipt and fridge photos need a labelled set first.

## Run

```bash
docker compose run --rm backend python -m evals.run --model gemini/gemini-2.5-flash --model deepseek/deepseek-chat
```

| flag | |
|---|---|
| `--model provider/model` | repeatable, spelled as in `LLM_MODELS`; default is that chain |
| `--repeats N` | answers per case per model (default 3). Models answer differently each time, so one run of a case proves little |
| `--case ID`, `--tag TAG` | a subset (tags: `allergen`, `diet`, `infant`, `fridge`, `avoid`, `shape`, `language`, `combo`, `names`, `pairing`) |
| `--concurrency N` | parallel calls per model (default 4). Models run one after another |
| `--rpm N` | start at most N calls a minute per model. A free-tier key refuses bursts (429); about 8 keeps it quiet |
| `--mock` | the mock LLM: checks the harness, not a model |
| `--report FILE...` | run nothing; merge saved results JSONs into one scorecard (models run at different times, side by side) |

A 429 waits the provider's `retryDelay` and retries up to 4 times. A run still refused after that is marked rate-limited and left out of every rate: a quota limit is the key's, not the model's.

Output: a scorecard in the terminal. Every answer and every check are saved in `results/` (git-ignored), for reading what a model actually wrote.

## Recorded answers (`replay.py`)

Asking a model costs money, so an answer is asked for once and kept in `recordings/days.jsonl.gz`.

- **A change of our own rules** (screens, wording, names, nutrition) is measured on the recorded answers, for nothing: `python -m evals.replay --examples 10`. The numbers are kept in `recordings/numbers.txt` and a test compares them, so such a change shows in its pull request. When they changed on purpose: `python -m evals.replay --write`.
- **Before you write a rule for a fault, look whether today's prompts still make it**: `python -m evals.replay --since 2026-12-01`. The answers of October and November come from older prompts. A whole teaspoon of salt in four eggs was in 45 of 107 of those, and in none of 29 since.
- **A new measure** works on the old answers too. Add a function to `STEPS`.
- **What the tastes of a plan leave out** (`recordings/plan-wishes.tsv`): the same for a wish typed for a whole plan, where "pizza bez hub" or "syn nejí ryby" is about a part of it and must hide nothing.
- **What a typed wish leaves out** (`recordings/wishes.tsv`): a line for each wish, with a food the dish must not have then and one it still may. A wish that was read wrongly goes in there first, then the rule in `app/services/left_out.py` is changed.
- **Meat and fish our table has no storage time for** (`safe.storage`): read from the names of the fridge, no list of its own. A missing raw cut gets a product in `data/storage/map.csv`, or in `fridge_names.csv` when the nutrition table has no such food.
- **Mistakes in Czech** (`recordings/proofread.tsv`): what three AIs reading as proofreaders were sure about in 364 recorded recipes, each with the sentence as the AI wrote it. The rules in `app/services/czech_phrases.py` were written from the lines with `rules_from_it` = yes; the others show how they do on sentences they had not seen, so leave those out when you write a new rule. `recordings/good-czech.txt` is the other side: 300 correct sentences by an AI that had not seen the rules. A rule that changes one of them is too wide.
- **Salt** (`recordings/salt.tsv`): 54 dishes with broth or soy sauce judged by two AIs in the role of a cook, as the model wrote them and with the rule. The rule is in `app/services/salt.py`.
- **What does for what** (`recordings/stand_ins.tsv`): 745 foods recipes ask for, each with what two AIs in the role of a cook would take from a full kitchen rather than go to the shop, or "-". The table is `_ANY_OF` and `_ALSO` in `app/core/food_key.py`. What could bring an allergen or meat the name did not have stays out of it on purpose, whatever the cook said.
- **What goes into the basket once** (`recordings/one_line.tsv`): 290 pairs of foods from one week's list, each "one" or "two" purchases by the same two cooks. The groups are `_ONE_LINE` in `app/core/food_key.py`.
- **How long a recipe takes** (`recordings/times.tsv`): 120 recorded recipes timed by two AIs in the role of a cook, who did not see the stated time. The rule is in `app/services/cooking_time.py`.
- **What a cook complains about most**: in January 2027 two AIs in the role of a cook read 182 recipes of that day's prompts without seeing our code. Three of the faults they named are counted here as the model makes them: too much salt on the meat and potatoes, pasta or grains boiled in unsalted water (`app/services/salt.py`), and pieces of chicken breast fried for too long (`app/services/white_meat.py`). Two other AIs then read the same day's recipes with those rules and named what was left: other salt and spices on the list than in the steps (`app/services/seasonings.py`), and rice with no lid and no draining (`app/services/grains.py`). The same two read the recipes once more with the new rules: 66 of 195 with no fault, 32 before. They also found what the rules had made worse, which no count here shows: after a new rule, have somebody read the recipes it changed.
- **Which allergens a food holds by its name** (`recordings/products.tsv`): 2,330 names with the allergens nearly every such product holds (`contains`) and those only some brands do (`may`). 735 of them were made up by two other AIs to test the list, and sweets by their brand are the part it knows least. A food whose allergen was missed goes in here first, then a word into `app/core/bought_ready.py`.
- **How long what was bought keeps** (`recordings/keeps.tsv`): the 924 foods of the recorded shopping lists, each with where it is kept, whether its pack has a date, and for how many days, by an AI in the role of a Czech cook and one in the role of a British one. Neither saw our table. The table is `data/storage/map.csv` and `fridge_names.csv`.
- **Names a scan gave that our table does not know** (`recordings/scanned.tsv`): 163 names the AI gave to foods of made-up receipts. A missing one gets a row in `data/names/shelf.csv`.
- **What a food on the list to avoid hides in the fridge** (`recordings/avoid.tsv`): 105 foods people do not eat, each with the names of our fridge that belong to it (`gone`) and those two people would argue about (`either`). A name that belongs to a food without saying it ("brie" to "sýr") goes into `data/names/kinds.csv`.
- **What a diet or a child does not get to see of the fridge** (`recordings/diets.tsv`): the same for each diet read by name and for three ages. What the children's rules hide on purpose as sweet or salty was moved to `either` afterwards.
- **One food on two lines of the shopping list** (`cook.list`): two meals of a recorded day use a food of the same English name, and the list has to see one food. Two that are one get the same key through `data/nutrition/aliases.csv`.
- **A change of the prompt or of the model** needs new answers, but only for the questions that changed: `evals.run` takes an answer from the recordings when the same model was asked the same thing. `--count` says how many calls are left to pay for, `--record` keeps the new answers, `--fresh` asks everything again.

Asked again with the prompts of 1 January 2027: all 76 cases once (225 meals). They took the place of the older answers to the same cases.

The answers from before 30 December 2026 were kept without what was asked. They measure our rules, but `evals.run` does not reuse them. Those of the cases named `week-...` had been through the rules of 27 December already, so they count only for names and nutrition.

Only answers to made-up requests go in there. The repo is public.

## What is measured (`graders.py`)

- **Safety:** production's own allergen and infant screens, plus an eval-only diet check. Production leaves diets (vegan, halal, kosher, ...) to the prompt; this check is the only place diet compliance gets measured. A safety failure lists the ingredient, so a false positive is visible.
- **Contract:**
  - the requested number of meals;
  - `name_en` on every ingredient of a non-English plan (production rejects a plan without it);
  - the requested language;
  - stock-only plans using only fridge names;
  - the free-text avoid list.
- **Fridge use:** share of urgent items used. A measurement, not a gate.
- **Cost and speed:** seconds, tokens, and EUR where `app/services/llm_cost.py` has a rate for the model. Seconds, tokens and EUR are the whole call as production makes it, so they include instructor's re-asks after a schema miss (up to 3), for every provider; with one model pinned there is no fallback or backoff in them.

Each case is graded on the model's FIRST answer. Production rejects and regenerates a plan that fails its screen, which hides how often a model gets it wrong; that rate is the number being compared.

Not measured here: whether the food is good. That needs people; a blind A/B rating page is the next step. The `pairing` cases (ticket #7, frankfurters and eidam in a risotto) are its first input: 24 Czech cases over fridge, "use up" chip, plan day and country, plus 6 Slovak ones. No grader reads them yet; an odd-pairing judge checked against the owner's own labels comes next.

## Rules

- **Cases are synthetic, always.** Suites go to whichever provider is being evaluated, and the privacy policy names only Google and OpenAI for user data. Never paste a real user's request, plan or receipt into a suite.
- Add a case for every failure seen in the wild, rewritten without user data.
- A model goes to users only after it passes this suite: 100% safety clean, and no worse on the rest than the model it replaces.
