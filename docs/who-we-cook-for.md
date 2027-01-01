# Who we cook for: design

Status: designed 2026-12-27. **Live since 2026-12-30**: saved people and their screen, the age rules, who eats
and traces (slices 1 to 4). `PEOPLE_ENABLED` is on in production. Left is slice 5, the child's share. The owner's idea of 2026-12-26. It replaces decision 8 of [`household-design.md`](household-design.md) (a child is a one-off entry).
On 2026-12-28 the owner decided what is marked **(owner)**, as it is written here. The rest is decided here and he
can overrule it. An adversarial review against the code changed fifteen places before this version; the traps it
found are written in below.

Goal: a household is set up the way a ticket search asks who is travelling. Two adults, one with an
allergy, a child of seven months. Then you tick who a plan is for, Mealbot remembers it, and the recipes
and the portions follow.

## Today

- Only members with an account have a saved profile (`DietaryProfile`). A child's allergy goes into the
  form's common fields, and nobody owns it.
- `EaterPicker.tsx` shows only in a household of two or more accounts, and a reload forgets the pick.
- Nobody has an age. The number of people is a separate number, 1 to 10.
- An allergy is on or off.
- `baby_food` turns the whole plan into food for a baby of about seven months.

## Rules that hold in every slice

1. **Nothing here loosens a check.** The allergen screen treats every ticked allergy as it does today,
   whatever else is set beside it. A new setting may only add.
2. **Unknown is refused, by name.** A person whose allergies we do not know stops the plan until somebody
   fills them in or leaves them out. Members have it the other way round: no profile means nothing to avoid.
3. **An allergen stays out of the whole dish.** It is never "added later for the others": the same pan,
   spoon and board carry it over. The allergen screen already refuses it for the whole meal, so this needs
   no code, only that nobody weakens that.
4. **What is saved always counts.** The switch hides the screens and refuses new people. It never stops the
   server from reading the people who are there, or an allergy would vanish on a rollback without an error.
5. **No name leaves the server.** The model, the telemetry, the logs and the examples get an age group. The
   form says that a nickname is enough. Names on screens are `FEEDBACK_PRIVATE`.
6. **We say "screened", never "safe for your child"** (`dietary-reference.md`, Part 4).

## Data

| Table | Columns | Goes away with |
|---|---|---|
| `householdperson` | `id`, `household_id`, `name` (30 characters), `born` (first day of the month, NULL for an adult), `created_at` | the household |
| `persondiet` | `person_id` (primary key), `entered_by_user_id`, `vouched_at`, `diet_types`, `allergens`, `avoid_ingredients`, later `traces`, `updated_at` | the person, and the account that entered it |

Two tables, because the second one is health data under somebody's consent and the first is not. An account
can be deleted with no code of ours running (the cascade does it). Then the row in `persondiet` is gone while
the person stays:

- **no row** means "we do not know". The person shows as "fill in what they must avoid";
- **an empty row** means "nothing to avoid", confirmed by whoever saved it. It carries no health data and
  needs no consent.

At most 10 people in all eat one plan, members included: `people_count` ends at 10.

**Saving cannot lose what you did not see.** Today's profile save replaces everything and checks nothing,
which was fine while only the owner of a profile could write it. Here two parents can. So:

- a save sends the `updated_at` it started from, and another one is a 409;
- a row the caller may not see (the consent of the one who entered it has lapsed) cannot be replaced. The
  card says that something is saved there, and offers to delete it and start again;
- the name and the age save on their own and never change `entered_by_user_id`.

**`planhealth` gets `subject_person_id`, a plain number without a foreign key.** A cascade would hide a loss:
`merged_request_json` notices lost data only when a contributor has no row left at all, and a parent with a
profile of their own still has one. SET NULL would turn the row into a one-off entry, which a repeat copies
for ever. A number that points at nobody says what happened: this was about a person who has been deleted.
It also cannot fail a paid generation when the person is deleted while it runs. Every ticked person gets a
row, also an empty one, so the plan knows who it is for. A baby that counts although nobody chose it ("Age"
below) has its number there with a minus.

Deleting a person says: "Plans you already have keep what they were made with."

## Consent and the law

- A person's diets and allergies are saved under the current consent of the member who enters them, as a
  one-off entry is today. Any member may open the person and save, and becomes the one who entered it.
- Every save carries a tick, kept with who and when: "I am their parent or guardian, or they agreed." That is
  what the privacy policy asks for today in words only.
- The others see the diets only while that consent is current, as with a member's profile.
- **Withdrawing** deletes every row the member entered. Those people then say "fill in".
- The label says "for me and for the household I share". A guest is not the household, so it becomes "for me
  and for the people I cook for", with a new version. Everybody with diets or allergies is asked again, once.
- The privacy policy changes in both languages: other people's needs are stored "without names" today, and
  "we do not knowingly collect data from children". Also the parts on leaving, on deleting and on how long
  things are kept, with `MATERIAL_CHANGE_VERSION` and `CHANGE_SUMMARY`.
- **Open risk:** another adult's allergy needs that adult's own consent (GDPR, Article 9). A tick by the host
  is only his word for it. It is what we do today with one-off entries, but a saved person lasts longer.
  Nobody with a law degree has looked at it.

## When a member leaves, joins or deletes the account

- **Leaves (owner).** The dialog lists the people and the leaver ticks who comes along, those whose diets they
  entered ticked already. A copy lands in their new household, with the diets only where they entered them. In
  the old one the person stays, and says "fill in" where the diets went with the leaver. The plans follow
  today's rule for an entry about somebody else: marked `health_data_removed`.
- **Joins.** The people move over with the kitchen, before the old household is deleted. The check that
  everybody with health data in the kitchen has a current consent counts `persondiet` too. A child both parents
  had saved is there twice, and either of them deletes one.
- **Deletes the account.** As leaving, without the copy.
- **Export:** the people of the household, and the diets of those the asking member entered.
- None of this, nor withdrawing or deleting a person, is behind the switch (the reason is in
  `household-design.md`, "Join and leave").

## Age

The card asks "adult or child", with neither chosen beforehand: a child saved as an adult would get no age rules. A
child needs the month and year of birth, the day is never asked. The age is counted from the **last** day of that
month: from the first, a child born on the 31st would lose the honey rule a month early. The card says so where a
baby has to wait for it ("from 1 July").

Read on 2026-12-27 at the NHS:
[foods to avoid](https://www.nhs.uk/conditions/baby/weaning-and-feeding/foods-to-avoid-giving-babies-and-young-children/),
[what to feed young children](https://www.nhs.uk/conditions/baby/weaning-and-feeding/what-to-feed-young-children/),
[first solid foods](https://www.nhs.uk/conditions/baby/weaning-and-feeding/babys-first-solid-foods/),
[salt](https://www.nhs.uk/live-well/eat-well/food-types/salt-in-your-diet/). The second and the last are past
their own review date (March and April 2026). Read again on 2026-12-28: unchanged and still not reviewed. The first
was reviewed in February 2026.

Czech guidance, read on 2026-12-28:

- State Health Institute (SZÚ),
  [meals for children from 1 to 3 years](https://mpsv.gov.cz/cms/documents/8f98d2b9-ab93-5f92-9e6c-e6229357282a/V%C3%BD%C5%BEivov%C3%A9%20normy%20pro%20d%C4%9Bti%20od%201%20roku%20v%C4%9Bku%20do%203%20let%20v%C4%9Bku,%20%C4%8Derven%202025.pdf),
  June 2025. Rules for nurseries, so for a family they are advice. **Stricter than the NHS**: only spices that are not
  hot, no meat products or semi-finished meat, no bouillon cubes, no sweeteners, no cheese in brine or with more than
  1.5 g of salt in 100 g, no mould-ripened cheese at all (the NHS allows it cooked).
- General University Hospital in Prague,
  [feeding children up to 1 year](https://www.vfn.cz/files/vyziva/VFN_Pruvodce_vyzivou_deti_v2.pdf), no date. The
  list matches the infant screen; new are raw seafood and undercooked meat, and liver at most one or two teaspoons
  a week.
- Ministry of Health, [first foods](https://mzd.gov.cz/doporuceni-k-zavadeni-komplementarni-vyzivy-prikrmuu-kojencu/),
  2013: from 17 weeks at the earliest, by 26 weeks at the latest. We keep the later start, 6 months.

| Age | Checked in code | Asked of the model |
|---|---|---|
| under 6 months | cannot be ticked. The NHS starts solid food at around 6 months | |
| 6 to 11 months | the whole infant screen, as `baby_food` today | as `baby_food` today |
| 1 to 4 years | the infant screen without honey, salt, sugar and milk as a drink, without grapes, cherries and cherry tomatoes (a "whole grape" is still refused), and without cubes of cheese, chunks of meat and whole boiled eggs | little salt (NHS: at most 2 g a day from 1 to 3 years, 3 g from 4 to 6), no added sugar or sweetener (up to 4 years), small round food cut into quarters, no alcohol; up to 3 years also mild spices only, and no sausages, ham, bouillon cubes or brined cheese (SZÚ) |
| 5 to 15 years | shark, swordfish and marlin (NHS: under 16) | no alcohol |

- What stays checked from 1 to 4 years: whole nuts and rice drinks (NHS: under 5), the three fish, unpasteurised
  and mould-ripened cheese (NHS: "young children", no age), raw or runny egg (stricter than the NHS, as for
  infants), popcorn, hard sweets, frankfurters. Subtracting three words from the list is safer than writing a
  new one: the first draft kept only the nuts and would have let popcorn through.
- Full-fat dairy up to 2 years, and not only wholegrain under 2 (NHS), go to the model for that age.
- "No alcohol" in cooking has no source. The UK's Chief Medical Officers write that "an alcohol-free childhood is
  the healthiest and best option" (guidance of 17 December 2009), and that is about drinking. It is a request to the
  model, and the app claims nothing about it. Since 31 December 2026 the model is not shown wine, beer or spirits
  either when a child up to 15 eats along.
- Coffee and tea are not shown to it for a child up to 4 years: "Tea and coffee are not suitable for babies or young
  children" ([NHS](https://www.nhs.uk/baby/weaning-and-feeding/drinks-and-cups-for-babies-and-young-children/),
  reviewed on 5 October 2022). Energy drinks not to any child.
- Raw seafood and undercooked meat (Prague; the NHS names raw shellfish) are screened from 6 months to 4 years by the
  words that mean they are eaten raw: sashimi, tartare, ceviche, carpaccio, medium-rare.
- **`MealPlanRequest.youngest` turns the diets and the age into the active rules,** and everything asks it: the
  screen, the fridge filter, the cookbook, repeating, leftovers, nutrition and the prompts (`_children.jinja`). A
  younger band refuses all that an older one does, so the youngest child decides. An age alone switches the screen
  on. The warning after an edit, over a saved recipe and over a meal of a plan that did not know of the child names
  what is not for the age (`child_warnings`).
- What is only asked of the model is not offered to it either: the fridge a model sees has no honey and sugar for a
  child under 5, and no ham and the like under 3. Told of the rule and shown the food, it cooked it (measured
  2026-12-28: honey in 3 of 26 dishes, ham in 1 of 15 for a one-year-old; in none of 18 and 12 afterwards).
- The salt is said in spoons for the whole dish (half a gram a person). "At most 0.5 g per person" changed nothing.
- The server works the rules out from the ticked people and writes them into the plan's request, over whatever
  the client sent. So a regenerated meal keeps them, also after the child was deleted. An age is not health data:
  the rules need no consent and stay after a withdrawal.
- Not read: WHO's guideline on complementary feeding (the full text) and EFSA's energy figures (both refused
  automated reading).

## Portions

A child eats a part of an adult's portion: 0.33 at 1 year, 0.46 at 2 and 3, 0.64 from 4 to 6, 0.78 from 7 to 10, and
one from 11 on. Under 1 year it is nothing (a few spoons from the others' food). These are the energy recommended for
a day at that age, the mean of boys and girls, over that of an adult (2,250 kcal, the mean of 2,500 and 2,000). Source:
Public Health England, "Government Dietary Recommendations", August 2016, tables 1 and 2 (Open Government Licence
v3.0). The code is in `backend/app/core/ages.py`, and the app gets each person's part from the server.

- **The number of people** follows from the ticks and can be changed by hand. It is the sum of the parts,
  rounded to the nearest, unless that is over a fifth too little: two adults and a one-year-old (2.33) are 2, one
  adult with that child (1.33) is 2. A dish of two meals is rounded as a whole, so for those three it is 5 portions,
  not 6 (`MealPlanRequest.cooked_for`). Rounded up, as until 2027-01-01, the one-year-old was a third adult.
- **The nutrition figures** divide a dish by the sum itself, `MealPlanRequest.portions`, so with a child at the table
  they are an adult's serving, and that is what goes to Apple Health and Health Connect. Two adults and a one-year-old
  share a dish by 2.33, not by 3. More people set by hand count as guests; fewer is taken as said, and then the split
  is equal. A plan keeps the parts it was made with, and a repeated one gets those of today.
- Without a child nothing changes: equal servings, and the app says so.

## How strict

- **Must not contain** is every allergy today, and stays the default.
- **Traces too** is a tick beside it. The app cannot see traces or how a product was made, so it promises nothing:
  the shopping list and the recipe get one line, "Even traces must be avoided: Peanuts. Check the label of everything
  packaged." It never says whose allergy it is.
  - One tick for all of a person's allergies. It is stored as the list `traces` (some of `allergens`) in
    `dietaryprofile`, `persondiet` and `planhealth`, so with several people eating the line names only what somebody
    ticked. It is not part of what the model is asked, and no check reads it.
  - The line is worked out on every read (`health_consent.traces_to_avoid`): what the plan was made with, and what is
    saved about its people by now. Unticked later, a plan made with it keeps saying so. A plan that lost its health data
    says what is saved in the household.
  - Not there: the cookbook (a recipe there is for nobody in particular), cooking mode, and the text that Copy and Share
    send, because that leaves the household.
- **Weaker (owner).** There is no "mild allergy" that lets some of it through: how the next reaction goes is not
  ours to guess. What does depend on the amount is an intolerance. Lactose is a diet for anybody and has nothing
  to do with saved people, so it is a row of its own in the ROADMAP.

## Choosing who eats

- The picker shows as soon as there is somebody besides you, also a child or a guest without an account. From then
  on your own saved profile counts too, as in a shared household. The form says so the first time.
- The device remembers only the people you **unticked yourself**. A new person starts ticked, and a lost memory
  means everybody. An untick for one evening must not become a habit nobody sees, so above the button it always
  says "Not cooking for: Max (Eggs)" for anyone left out who has something saved.
- A baby under one year starts unticked until slice 5, with the reason next to it: "Tick Ella and the whole plan is
  baby food." That is not an untick of yours, so it ends by itself on the first birthday.
- An old client that sends no people gets the allergies of everybody saved, and the age rules of everybody from one
  year up. With a person nobody filled in, it gets a refusal that names them; a baby nobody filled in stops nothing,
  because it was never chosen. The allergies of a baby nobody chose count too, also those saved after the plan was made, but
  the plan does not become baby food. An empty list of people means "only me", with what I have saved.
- The server takes the age from the month of birth, whatever the request says. Under six months nobody can be ticked.
- **A plan made earlier.** Whatever the model writes for it later (a regenerated meal, "something is missing") adds
  what its people have saved now to what the plan was made with, and keeps the stricter of the two ages. A repeat replaces the rows of members and saved
  people by today's, keeps real one-off entries, and checks the copied meals against the ages too. A plan that was not
  made for a baby is never copied for one: a check of single foods cannot tell that a dish is baby food. For the same
  reason a baby gets no dish from the cookbook that was not written for one.
- **Who was at the table is never forgotten.** When a member leaves or deletes the account, an entry of theirs that
  only says a child was eating goes to another member, so the plan still knows of the child's age. An entry with a diet
  or an allergy is deleted, and the plan then says its details are gone.
- **What could not be looked at is said.** Somebody whose diet is unknown, or whose consent has lapsed, stops a later
  meal of the plan, and an edited meal comes back marked as not fully checked.
- **The cookbook.** A saved recipe shows the warning that an edited meal shows, against everybody saved in the
  household (a baby's age aside), because nobody is ticked there.
- **How many.** The number of people follows the ticks, see "Portions". A number set by hand stays while the same
  people are ticked.
- One place on each side says who eats: `_eaters` in `health_consent.py` and `useEaterChoice.ts`. A plan for the child
  alone can be sent (`WhoEats`). A repeat from the list of plans, the check of an edited recipe and the servings in the
  cookbook ask the same hook.

## One dish, with the child's share taken out

The point of the whole idea, and the hardest part. The infant screen reads all the ingredients of a meal, so today it
refuses the salt that comes after the child's share is out.

Each step says which ingredients it uses and whether it cooks them, and a meal gets one optional field:

```
steps: [{ text: "...", uses: [0, 3], cooks: true }, ...]
share_out: { after_step: 4, for_age: "6-11m", finish: "Mash it with a fork." }
```

Checked in code before the meal is accepted, for a child of any age under 5:

1. no step up to `after_step` uses an ingredient the child's rules refuse. Here salt, stock, sugar, alcohol and chilli
   count for every age, not only under one year: taking the share out before them is the whole promise;
2. meat, fish and egg in the share went through a step that cooks. Otherwise raw mince with egg, shaped and not yet
   fried, passes everything, because salt goes into the mince before the pan;
3. the text of those steps and `finish` pass the infant and the allergen screen. "Maso osolte" names no ingredient, so
   the Czech verbs for salting and peppering are looked for as words.

If one fails, the model gets one more try. If that fails too, the dish stays for the others, and the card says "Not for
Ella: this dish has honey". We do not make a second dish without being asked.

An edit of the meal, a repeat for other people and the cookbook drop `share_out` unless it is checked again: a share for a
three-year-old is wrong for a baby.

In cooking mode the moment is a step of its own: "Take out Ella's share now." The recipe shows which ingredients come
after it.

Before anything is built: 40 recipes from the real model in Czech and 20 in English, read by hand, with the cost agreed
first. What it has to answer: does the small model fill `uses` and `cooks` truthfully?

## Slices

1. **Saved people.** Tables, Settings > Household > "People you cook for", leave, join, withdraw, export. The
   endpoints that save a person are behind the lock of slice 3 too, not only the screens: until the new texts are
   there, nobody can save a child's allergies under the old consent.
2. **The pick, the age rules and the portions.** Plans, Cook Now, repeat, later meals of a plan, cookbook. A baby
   starts unticked until slice 5, so the tests of its rules tick it by hand. An old client with a person nobody
   filled in is a test of its own.
3. **The texts and the switch.** The consent label with its new version, the privacy policy. This is the last change
   before the switch, because on that day everybody with diets is asked again. `PEOPLE_ENABLED` has no effect until the
   texts are there, the same lock households had (`HOUSEHOLD_CONSENT_VERSION`).
4. **Traces.** Built 2026-12-29.
5. **One dish with the child's share.** After the trial above.

**Turned on 2026-12-30 (owner)** with slice 3, before Apple is asked for its review of the iPhone app. The app shows the live
website, so from that request until the approval nothing bigger changes. Before the request, check the privacy answers in
App Store Connect again (a child's nickname and month of birth are new).

## What we do not build

- Weight, height, calories for one person, or a child's growth.
- A portion size for each adult. The number of people can be changed by hand.
- Who eats which meal of the plan. It is the next wish, and the pick for the whole plan comes first.
- Roles, or a child's own account. Nobody under 18 has one.
