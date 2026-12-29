# Opened packs: design

Status: slice 1 built on 2026-12-29. Asked for by the owner the same day: half a tin of olives keeps two weeks, not the two years printed on the tin, and the app knew nothing of it.

## Goal

Food that is open gets used. Nothing for the user to tick: a cooked meal says in grams what it took, so the app can tell which pack is open.

## How it works

**A fridge row can be open.** `StockItem.opened_on` is the day the pack was opened, NULL for a closed one. An open and a closed pack of one food and one date are two rows.

**A cook opens packs** (`backend/app/services/opened_packs.py`, for a planned meal, a past meal ticked later and Cook Now). It takes the food as before, but an open pack first, also when a closed one goes off sooner: nobody opens a second jar. What it leaves of a pack becomes a row of its own:
- the day opened is today, or the meal's own day when it is ticked later
- the date is that day plus the short end of FoodKeeper's time for the food once opened, never later than the date the pack had
- where there is no usable figure, the date stays and the row is marked to use soon

**Which foods** is `backend/data/storage/opened.csv`: packs that go off sooner once opened. A food that is not in it keeps as long either way (flour, onions, jam) or goes off within days anyway (raw meat), and stays one row. The rules for the file are in `backend/data/storage/README.md`.

**How much of a row is one pack.** The fridge holds grams, not packs, so this is a rule:
- a tin is its usual size (`app/core/tins.py`)
- a piece of 30 g or more is a pack (a yoghurt, a tub of tomato paste), a lighter one is a slice; frankfurters, tortillas and rollmops are several in a pack whatever they weigh
- anything else is one pack up to 1,000 g, and several of 1,000 g above that

So two 100 g packs of cheese, scanned as 200 g, count as one until slice 2.

**An uncook closes the pack again**, when what the cook left open is still there as it was. If another meal has used it since, the packs that are whole again close and the rest stays open.

**A new pack typed over an open one** (more of it, and a later date) is closed.

**"I have this much"** takes what is too much from the open pack and adds what is too little to a closed one.

**A food photo** that shows an open pack sets the day too. The row is marked to use soon as before, and now gets the table's date where there is one.

## Known limits

- Several meals used the same packs and are not uncooked last one first: a pack that is whole again can stay open, because its date as a closed one is known only to the cook that opened it. It is used sooner than it must be, never later.
- A past day's meal ticked on its card opened its packs that day. Somebody who cooks Monday's dinner on Friday sees too early a date, which they can change.
- FoodKeeper times a block of hard cheese. A name that says the cheese is grated or sliced gets no figure, but most names do not say so.
- A pack opened without cooking (a sandwich, a snack) stays closed in the app. Marking one by hand is slice 5.
- The food the coming meals will take is worked out with the dates of today. A pack that Monday's dinner will open is not given a shorter date for Wednesday.
- A name the storage table does not know opens nothing.

## Next slices

2. Packs counted on a scan: "2 x 100 g" is two packs, kept with the row.
3. The planner uses open food first: marked in the prompts, offered among the ingredients to use up.
4. A pack the plan has to buy is spread over the days of the plan, and never into breakfast, lunch and dinner of a single day.
5. Marking a pack opened by hand, and a specific food at home ("Edam") covering a general line on the shopping list ("hard cheese").

Slices 2 to 4 change what the model is asked, so each is checked against the real model first.
