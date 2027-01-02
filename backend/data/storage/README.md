# Storage and cooking table

The data behind the cooking temperatures in cook mode and the fridge times (docs/food-storage-design.md). `app/core/storage_reference.py` loads it, and `tests/test_storage_reference.py` holds the gates every row must pass.

## Files

- **rules.csv** has one row per cook category and cited sentence.
  - Every row of a category carries the same figures: `core_c`, or `hold_c` for `hold_min` minutes.
  - Temperatures are whole degrees Celsius.
  - `us_only` is 1 where only US guidance gives a number. The app then labels the line as US guidance.
- **map.csv** has one row per nutrition food (the ids of `../nutrition/foods.csv` and `../nutrition/off/foods.csv`) naming its cook category, or `none`, and its FoodKeeper product and fridge field, or nothing.
  - A categorised food whose name is not raw, and an animal food left at `none`, need an `override_note` saying why.
  - `fk_id` is a FoodKeeper product ID and `fk_field` one of its three fridge fields. The loader refuses a pair the file leaves empty. How the pairs were chosen is under "Fridge times" below.
- **cook_keys.csv** has one row per ingredient name the nutrition table can never resolve, with its cook category: whole birds and fish, bone-in pieces and bare names ("pork", "mleté maso", "duck"). Their figures would need bone, shell or peel arithmetic, or depend on the cut, so they are kept out of `../nutrition/aliases.csv`. How hot they have to be inside is the same for every cut, and the sources name poultry with duck, turkey and game birds, and pork. Cook mode reads it for cook categories only; a Czech name in it decides first on a Czech recipe, an English one when nutrition finds nothing.
  - Names are written as a recipe writes them. A row matches its words in any order, English words in the singular: "chicken thighs, bone-in, skin-on" also covers "bone-in, skin-on chicken thighs". Czech words keep their form, so "stehno" and "stehna" need a row each. The tests refuse two rows with the same words.
  - A name that can have figures belongs in aliases.csv, where they are reviewed too. The tests refuse a name here that the nutrition table already resolves.
  - Left out on purpose: names that are as often sold cooked or are a dish ("párky", "sekaná", meatballs). "Sausages" and one "bílá klobása" get their line from the nutrition table, as raw mince, so the plural "bílé klobásy" is here. Also left out: a burger patty that may be of beans, rabbit and mussels, for which no source here gives a figure.
- **opened.csv** has one row per nutrition food that goes off sooner once its pack is opened, with the FoodKeeper product whose after-opening time it takes (see "Once opened" below).
- **foodkeeper_en_v128.json** is the FoodKeeper export, committed verbatim (see "Fridge times").

## Which figure wins

The strictest figure among the EU, UK and Czech authorities. A US figure is used only where none of them gives a number, and the line says so. Owner decision 6 in the design sets the cooking figures, and leaves out the stricter Czech 75 °C held for 5 minutes because a home cook cannot check a hold time:

- 75 °C in the core, or 70 °C for 2 minutes, for poultry, minced meat and sausages, pork and eggs;
- no number for whole cuts of beef and no line in cook mode: the FSA's note that they can be served pink is adult advice (ledger Q40);
- 63 °C for fish, as US guidance.

## Fridge times

From USDA FSIS FoodKeeper v128, the file https://www.fsis.usda.gov/shared/data/EN/foodkeeper.json as served with Last-Modified 7 Sep 2018 (631,800 bytes, sha256 `037df0d301126acd8a48824506f04d49d8be1a1144b81fa69e4170228dc2e91a`). A test pins the size and hash, and `.gitattributes` keeps the file `-text`. It is CC0 (checked on catalog.data.gov). The file has not changed since 2018 and FSIS answers scripts with 403, so it was downloaded once in a browser, and there is no snapshot script.

The loader reads only the three fridge fields. A suggestion uses the low end of the range (owner decision 8), and only Days and Weeks give a date: Months and Years say nothing day-precise, "Package use-by date" means the pack decides, and no fridge field uses Hours (a few pantry times do, which the loader does not read; an unknown unit fails the load). The times are US guidance, which the design reads as assuming a fridge at 4.4 °C, colder than the 5 °C EU advice allows: one more reason for the low end.

Choosing the pair for a food:
- `DOP_Refrigerate` (from the day it is bought) or `Refrigerate` times the food as it comes home.
- `Refrigerate_After_Opening` is how a pack that keeps in the cupboard until opened (a can, a jar, UHT milk) names its product. The loader gives such a row no time for the closed pack, and a gate holds every product with both a pantry time and an after-opening field to that field.
- A food kept at room temperature gets no product: the fridge list holds the whole kitchen, and a date in the past leaves food out of the plan, so a fridge time that FoodKeeper's own pantry time exceeds, or one that holds only for ripe fruit, would drop potatoes or bananas early. Bread too, whose FoodKeeper figure is for US packaged bread. A gate checks the pantry rule on every row; the dropped rows carry an `override_note`.
- A food usually kept frozen gets no product: peas, whose keys include "peas (fresh or frozen)", and raw shrimp, sold almost only frozen in Czechia. v1 has no freezer place, so a fresh fridge time would drop the bag from plans. A gate refuses a product for any food with a frozen key; shrimp has none, so a spot check holds it.
- A cooked food gets no product: it is a leftover, which the design keeps 2 days (rice 1). Meat bought cooked is the exception: cooked ham, which carries a pack date, and frankfurters (párky), often sold loose at the counter with no pack date, so they take FoodKeeper's cooked smoked links (1 week) rather than its sealed hot-dog pack (2 weeks). The gate sees only names that say cooked, so it lists the hams; a new exception is checked by hand.

- A raw food no nutrition food stands for (a whole bird, wings, plain "hovězí maso", a mushroom of no kind, "měkký tvaroh") has its product in `fridge_names.csv`, by its name. A name the nutrition table knows does not belong there: its `map.csv` row is read. Pork belly has no product of its own and takes the pork shoulder's: every fresh cut of pork has 3 to 5 days.

Since 31 December 2026 every raw meat and fresh fish of `data/names/shelf.csv` has a time, except shellfish, wild boar (not in FoodKeeper) and fish mostly sold frozen (pollock, pangasius). `evals.replay --step safe.storage` counts what is left: sausages, bacon, salami and ready meals, whose packs carry a date.

Every food was matched against the product list, each match was checked a second time against the list, and the 152 matches were then read by hand. The rules above removed 20 of them, and a review before the PR moved lemon juice and frankfurters to the products above and added lime juice. That left 133 rows with a product, 88 of which gave a date; 32 rows of raw meat and fish were added on 31 December 2026.

On 2 January 2027 two AIs in the role of a cook, who had not seen this table, wrote down how long each of the 924 foods of the recorded shopping lists keeps (`evals/recordings/keeps.tsv`, `evals.replay --step cook.bought`). That brought 24 more rows a product and moved the herbs: FoodKeeper lists them together (7 to 10 days) and one by one (2 days for parsley, 2 weeks for mint), and the cooks put them all near a week, so they all take the joint line. Left without a time on purpose: tomatoes (they keep better outside the fridge), raw sprouts (the pack's date, which is shorter), chilies (as often a jar) and a whole duck or goose by its bare name (mostly frozen). Cooked ham keeps its 3 days, which are right for the counter and short for a pack.

## Once opened

opened.csv says how long a pack keeps from the day it is opened (docs/opened-packs.md). It is a file of its own because the product that times a closed pack is often not the one that times an open one, and because most foods need no row.

- `fk_id` is a product whose `Refrigerate_After_Opening` is in days or weeks, and the date takes the low end. The loader refuses any other product.
- A row without `fk_id` needs a `note`. The food goes off once opened, but there is no figure to use: the app then keeps its date and marks it to use soon.
- Wine, kefir and coconut water are such rows although FoodKeeper times them, because its low end is one day: the food would be past its date the day after. A gate holds every figure to two days or more.
- Not in the file: food that keeps for months open or closed (ketchup, mustard, jam, soy sauce), food with no pack or one that opening does not change (vegetables, eggs, bread, butter), raw meat and fish, whose figure is the one map.csv already gives them fresh (`FridgeDates.once_opened` reads it there, two days at the least), and frozen food, whose rest goes back into the freezer. Gates hold the frozen foods, and that no food whose own product has a time in days or weeks once opened is forgotten.

## Sources

| Code | Source | Reuse |
|---|---|---|
| szu | SZÚ (Czech National Institute of Public Health), summary on food-borne infections, updated 7.6.2022 | No licence seen. Cite, do not copy |
| fsa | UK Food Standards Agency: "Cooking your food" (published 18 Dec 2017) and "Home food fact checker" | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) |
| efsa | EFSA Safe2Eat, "Food poisoning" | Reuse terms not checked. Cite, do not copy |
| usda | USDA FSIS, Safe Minimum Internal Temperature Chart (updated 14 Apr 2025) | US public domain |
| FoodKeeper | USDA FSIS FoodKeeper v128 (Last-Modified 7 Sep 2018), the fk columns of map.csv | CC0 |

Each row holds only a short quote, enough to find the sentence on the page, never a copied passage. Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) (the fsa rows).

`retrieved` is the day the sentence was read. For every row that was 2026-11-22: the FSA "Cooking your food" sentences were re-read on that day, and the rest were read during the design research the same day.

## Confidence

- **verified**: the figure, or the sentence the row relies on, is word for word on the page and was read twice.
- **sourced**: the figure comes from a general rule applied to this category, or from a sentence read once.
- **curated**: our own judgement, such as a food's category or FoodKeeper product in map.csv.
