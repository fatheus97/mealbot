# Opened packs: design

Status: built on 2026-12-29, slice 4 tried and left out. Asked for by the owner the same day: half a tin of olives keeps two weeks, not the two years printed on the tin, and the app knew nothing of it.

## Goal

Food that is open gets used. Nothing for the user to tick: a cooked meal says in grams what it took, so the app can tell which pack is open.

## How it works

**A fridge row can be open.** `StockItem.opened_on` is the day the pack was opened, NULL for a closed one. An open and a closed pack of one food and one date are two rows.

**A cook opens packs** (`backend/app/services/opened_packs.py`, for a planned meal, a past meal ticked later and Cook Now). It takes the food as before, but an open pack first, also when a closed one goes off sooner: nobody opens a second jar. What it leaves of a pack becomes a row of its own:
- the day opened is today, or the meal's own day when it is ticked later
- the date is that day plus the short end of FoodKeeper's time for the food once opened, never later than the date the pack had
- where there is no usable figure, the date stays and the row is marked to use soon

**Which foods** is `backend/data/storage/opened.csv`: packs that go off sooner once opened. A food that is not in it keeps as long either way (flour, onions, jam) and stays one row. **Raw meat and fish** are not in it either, but their rest is open too (owner's report, 2026-12-29: 200 g of minced meat left of a 500 g pack looked sealed, with the date of a sealed one). A sealed pack keeps to its use-by date, an open one only as long as FoodKeeper gives fresh meat: 2 days for minced meat, poultry and most fish, 3 for whole cuts. Meat with no figure (a sausage, a name no table knows) keeps its date and is marked to use soon. Meat in pieces is several in a pack, and stock cubes, fat, dried and frozen meat are no such pack. The rules for the file are in `backend/data/storage/README.md`.

**How much of a row is one pack.** A scan says how many packs an amount is made of (`packs` in the scan's answer, asked for in `backend/prompts/_packs.jinja`), and the row keeps the size of one in `StockItem.pack_grams`: "2 x 100 g" is 200 g with 100. The fridge and the review of a scan show it as "2 × 100 g". A piece that is a pack of its own (a tub out of a sleeve of three) wins over it. Two buys that share a row share the size when it is the same one or only one of them says it, else the row has none.

Food typed by hand, or bought off the shopping list without a scan, has no size, so there it is a rule:
- a tin is its usual size (`app/core/tins.py`)
- a piece of 30 g or more is a pack (a yoghurt, a tub of tomato paste), a lighter one is a slice; frankfurters, tortillas and rollmops are several in a pack whatever they weigh
- anything else is one pack up to 1,000 g, and several of 1,000 g above that

**An uncook closes the pack again**, when what the cook left open is still there as it was. If another meal has used it since, the packs that are whole again close and the rest stays open.

**A new pack typed over an open one** (more of it, and a later date) is closed.

**A pack opened by hand** (a sandwich, a snack). The switch "Open pack" in the editor of an item opens one pack of the row by the rules above and leaves the others closed. The date is the table's, unless the user typed one in the same save. Switched off, the pack is closed and its date stays, because the app no longer knows the one it had. A new item has no such switch: it is saved first and opened then.

**"I have this much"** takes what is too much from the open pack and adds what is too little to a closed one.

**A plan uses open packs first** (`planned_food.stock_for_generation`). The ones that go off within 30 days come first in the fridge a plan sees, the longest open one at the top. The outline of the week says "already open" next to them and gives them the first days they suit; the prompt for one day has a list of its own for them, between the urgent food and the rest. It is a preference: a dish is never bent to take one. Food within two days of its date is urgent as before, so the longer a pack is open, the harder the plan tries. Nothing is put forward while "use soon" is switched off in Settings. Open packs are not filled in as "use up" wishes, because a wish makes a food the base of a dish.

**A food photo** that shows an open pack sets the day too. The row is marked to use soon as before, and now gets the table's date where there is one.

**One food does for another** (`food_key.does_as_well`). A recipe asks for "hard cheese" and there is Parmesan; it asks for chopped tomatoes in a tin and there are peeled ones. Then nothing is put on the shopping list, the cook takes what there is, and the open pack is finished instead of a second one being opened. The list is written by hand, from what two cooks said they would not go to the shop for (`backend/evals/recordings/stand_ins.tsv`). Some foods do for each other (kinds of rice, wheat flour, tinned tomatoes, Edam and Gouda), others one way only: black olives do for "olives", never for green ones, and cream for whipping does for cooking cream. Parmesan, Emmental and Cheddar are hard cheese, Edam and Gouda semi-hard. What the household always has does for another food too. Nothing that could bring an allergen the recipe did not have is on it: no other plant milk, no walnuts for pecans. An open pack goes first, then the food itself, then the rest. What another meal asks for by name is not given away, neither by the list nor by the cook, and nothing past its date stands in. "There is none of it" and "I have this much" are about the food by its own name. On the list two such foods are one line only when one purchase does for both dishes (`food_key.line_key`): kinds of oil for frying, plain flour and "wheat flour", a lemon and its juice. The line bears the name that does for the rest. Red and brown onions stay two lines: nobody goes to the shop for the other one, but who is there takes both.

## Known limits

- Several meals used the same packs and are not uncooked last one first: a pack that is whole again can stay open, because its date as a closed one is known only to the cook that opened it. It is used sooner than it must be, never later.
- A past day's meal ticked on its card opened its packs that day. Somebody who cooks Monday's dinner on Friday sees too early a date, which they can change.
- FoodKeeper times a block of hard cheese. A name that says the cheese is grated or sliced gets no figure, but most names do not say so.
- A pack opened without cooking stays closed in the app until somebody says so.
- The food the coming meals will take is worked out with the dates of today. A pack that Monday's dinner will open is not given a shorter date for Wednesday.
- A name the storage table does not know opens nothing.
- One cook decides for itself which food stands in, and the list for all meals at once. Rarely the cook takes what a later meal could have used in place of a third food, and the list gets a line it did not have. In 4,000 made-up kitchens with nothing but nine cheeses that was 2 times, with open packs 23.

## Next slices

4. A pack the plan has to buy is spread over the days of the plan. **Tried and left out.** With a rule for it in the outline of the week, 18 plans left 1.1 packs open at their end, and 18 without it 1.2 (of 7 to 8 packs that go off once open, milk included). The recipes mostly take whole packs already, and what stays open goes into the next plan first. In 48 plans no such food was in all three meals of a day.
5. **Done.** Switching a pack open by hand, and "One food does for another" above.

What changes the question to the model is checked on the real one first. Slice 2: on four made-up receipts it counted the packs right 121 times of 130 as text and 75 of 78 as pictures. Every miss was on the English receipt that prints "2 @ 1.45" on a line of its own, and there it misread the amount too.
