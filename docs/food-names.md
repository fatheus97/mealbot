# What a food is called in the fridge

A scan reads names as a shop prints them. A recipe asks for food the way a person writes it. Between the two stands our own table, `backend/data/names/shelf.csv`, and not a prompt.

**Why a table (owner, 2026-12-29).** The prompt was tuned three times: one example too general and tinned beans became dried ones, one too exact and Grana Padano stayed a food no recipe asks for. Where that line runs is a decision about each food. A table keeps the decision, gives the same answer every time, costs nothing per scan, and grows.

## How a name is found

1. The model reads the name from the receipt or the photo, in the language of the app, with an English one beside it.
2. `shelf_name` (`app/core/shelf_names.py`) adds "v konzervě" when only the English name says the food is tinned, and looks the name up in the table. Case, word order and inflection do not matter (`food_key`).
3. A name the table does not have stays as the model gave it.
4. A food that is already in the fridge under another spelling joins that row (`named_as_at_home`). A row with a name the table gave up keeps it and gets no company: it was saved before.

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

## What keeps it right

`tests/test_shelf_names.py` reads the whole table on every pull request: no new name hides an allergen or a food a diet leaves out, turns frozen into fresh, or is another food in the nutrition table; every new name is final and has a row of its own; two spellings of one food get one name; the shopping list goes by the table; two foods of one language never become one because the other language calls them the same.

"Paprika" is the one name the matching does not take from here: in Czech it is a vegetable, in English a spice.

The first 6,083 rows were written in four parts by Claude from general knowledge, without a shop's catalogue, and two readers who had not written them went through every rename. They found 78 of 3,359 wrong or doubtful, and those are corrected. No person has read the list.

## Not built yet

- The scan does not return the words printed on the receipt, only the name the model made of them. With both, the table could answer before the model generalises.
- A name the table does not know should be kept with the model's answer, marked as not verified, and go to a queue in the admin. A person who scans gets at most one question per scan, and one answer alone changes nothing for anybody else. This needs a sentence on the privacy page first.
