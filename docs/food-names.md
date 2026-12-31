# What a food is called in the fridge

A scan reads names as a shop prints them. A recipe asks for food the way a person writes it. Between the two stands our own table, `backend/data/names/shelf.csv`, and not a prompt.

**Why a table (owner, 2026-12-29).** The prompt was tuned three times: one example too general and tinned beans became dried ones, one too exact and Grana Padano stayed a food no recipe asks for. Where that line runs is a decision about each food. A table keeps the decision, gives the same answer every time, costs nothing per scan, and grows.

## How a name is found

1. The model reads the name from the receipt or the photo, in the language of the app, with an English one beside it.
2. What the owner decided in the admin goes first (`learnedname`, below).
3. `shelf_name` (`app/core/shelf_names.py`) adds "v konzervě" when only the English name says the food is tinned, and looks the name up in the table. Case, word order and inflection do not matter (`own_key`). When it is not there, it is looked up once more without the word for how it was cut ("plátky", "diced"), except for stock and sugar.
4. A name the table does not have stays as the model gave it.
5. A food that is already in the fridge under another spelling joins that row (`named_as_at_home`). A row with a name the table gave up keeps it and gets no company: it was saved before.

Names a person types are never changed. They are only read by the table, in two places:

- when a recipe is checked for allergens (`edit_warnings`): "horalky" are peanut wafers;
- when the shopping list, the planner and the cook ask whether two names are one food (`food_key`). Two names with one shelf name are one purchase, in both languages. So "mleté maso (směs hovězího a vepřového)" in a recipe is the "mleté vepřové a hovězí maso" in the fridge, and a case like it is fixed by a row here.

What only does **instead of** another food is not in the table. Parmesan does for "tvrdý sýr" and pork mince for "mleté maso", but not the other way round: that list is `_ALSO` in `food_key.py`.

## The rule for a row

`lang,name,shelf`. Two foods share a shelf name only when **all** of this holds:

- a cook who has one can make a recipe that asks for the other and change nothing else in it;
- they are in the same state: raw, frozen, dried, tinned, smoked, cured, pickled, minced and sliced for bread are different foods;
- the new name hides no EU-14 allergen and nothing a diet leaves out, and keeps words such as "bezlepkový", "bez laktózy" and "veganský";
- they keep about as long, and their figures are about the same.

Brand, producer, origin, farming, size, package and grade go. The animal and the cut stay, and so do the kind of flour, rice, pulse, bread, oil, milk and cream. A brand people use as a word goes to the thing: "lučina" is "čerstvý sýr".

When in doubt the more exact name wins. Too exact costs one line on a shopping list, too general spoils a dish.

A row `x,x` says that somebody looked at the name and it is right as it is.

## What belongs to a food somebody does not eat

`backend/data/names/kinds.csv` (`lang,kind,name`) is for the list of foods to avoid: who writes "sýr" does not want brie either, and no rule of letters knows that. It is read by `names_of` in `app/services/left_out.py`, for the fridge a recipe may use (`is_avoided`), for the dishes of the week, and for a food turned down in a typed wish. Groups the allergen screen knows (fish, nuts, shellfish, dairy) are read there instead, and pork by the words of the halal diet (`holds_pork`).

- `kind` is the first name of the food in `left_out.py`, or any other word people write there. Upper case, accents and endings of what they write do not matter for the foods of `left_out.py`.
- Forms of the word itself need no row: "houbová polévka", "okurkami" and "jablečný" are found by `foods_named` (`app/core/food_words.py`).
- A word that means another food beside its neighbour (olive oil, coffee beans, "koření na ryby") goes to `_NONE_OF_IT` in `app/services/week_outline.py`.
- `python -m evals.replay --step plan.fridge --examples 20` shows what is still missed or hidden wrongly.

## What keeps it right

`tests/test_shelf_names.py` reads the whole table on every pull request: no new name hides an allergen or a food a diet leaves out, turns frozen into fresh, or is another food in the nutrition table; every new name is final and has a row of its own; two spellings of one food get one name; the shopping list goes by the table; two foods of one language never become one because the other language calls them the same.

"Paprika" is the one name the matching does not take from here: in Czech it is a vegetable, in English a spice.

The first 6,083 rows were written in four parts by Claude from general knowledge, without a shop's catalogue, and two readers who had not written them went through every rename. They found 78 of 3,359 renames wrong or doubtful; 3,296 are left after their corrections and the checks above. No person has read the list.

## Names the table does not know

`app/services/food_names.py`, table `learnedname`: the name of a food, its language, how often scans read it and in which month last, how many people said the name is right or wrong, and the owner's decision. No account or household stands with it, and nothing says which names were scanned together: no number that counts up, no day, and the queue sorts equal ones by name. A name nobody decided, or that is no food, goes about a year after the last scan (every night, `scripts/food_lookup.py`).

- **At a scan** every name that neither the table nor the owner knows is kept or counted. The person sees it as the model gave it.
- **One question.** At most one row of a scan asks whether its name is right: a name we do not know, the most seen first, else one the table changed. After one answer nobody is asked about that name again. The answer is counted and changes nothing by itself. The server takes answers only for names it could have asked about, so nobody can fill the list with words. Anybody with an account can still answer about any name the table changes, more than once, so the counts are a hint and no proof.
- **The queue** is the admin tab "Food names": names people called wrong first, then the most seen. The owner writes what the fridge should call the food, keeps it as it is, or says it is no food. That works from the next scan on, in every kitchen and in any spelling of the name, and goes before the table. A name that would hide an allergen of the old one is refused.

Names that prove right can move into `shelf.csv`, where the tests read them. That file is public, so somebody reads each one first: a scan can take any text for a name. Only the owner sees the names; nothing here says how many households a name came from, so a Claude session does not read the rows.

## Not built yet

- The scan does not return the words printed on the receipt, only the name the model made of them. With both, the table could answer before the model generalises.
