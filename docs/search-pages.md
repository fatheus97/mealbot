# Pages for search

Nobody who does not know our name can find us: until December 2026 every page we
had was about Mealbot itself. This file says which few pages are worth having and
how to make one. First page: `/cs/bezlepkovy-jidelnicek`. Second:
`/cs/jak-dlouho-vydrzi-po-otevreni`. Third: `/cs/jak-dlouho-vydrzi-v-lednici`.
Fourth: `/cs/kolik-ryze-testovin-a-masa-na-osobu`. Fifth: `/cs/kolik-vazi-cibule-mrkev-a-vejce`.

## What people look for, ranked

What this rests on: sixteen Czech pages opened and read on 20 December 2026.
We have no search volumes and no Search Console data yet, so the order is a
judgement about how weak today's answers are and how well the app can do better.

1. **Bezlepkový jídelníček na týden** (built). We read seven pages and none that is
   free can be cooked from: dish names without amounts, no shopping list, one of
   them lists barley as gluten-free. Gluten is exactly what the app checks for.
2. **Jídelníček bez lepku a bez mléka na týden.** We found only a paid e-book and
   filler text. The app combines diets, and half of page 1 can be reused.
3. **Vegetariánský jídelníček na týden.** Outlines without amounts and a shop's
   basket. Nobody is hurt by a mistake, so it is the cheapest one to check.
4. **Týdenní jídelníček pro rodinu s nákupním seznamem.** Probably the most asked
   and the best answered (toprecepty.cz, rohlik.cz, kucharkaprodceru.cz). Do it
   only once the first pages show that Google lists us at all.
5. **Co uvařit z toho, co mám doma.** People want a tool here, and sites with
   thousands of recipes have one. Our answer is the app and `/cs/lednice`, not a
   static page.

**A page of another kind, built on 29 December 2026: how long food keeps once
opened.** Three searches ("jak dlouho vydrží potraviny po otevření", the same for
passata and for pesto) and the pages behind them gave no Czech table: a list of
fridge times that says nothing of opened packs, an article, a forum, and a leaflet of
the health institute without a single time. We have the figures anyway, the app dates
opened packs by them. It went ahead of the list above because it needs no recipes and
no checking by hand: every time on it is FoodKeeper's, and
`.github/scripts/check-opened-page.py` compares the page with the data in CI. A change
to the table is a change of the row's `data-fk`, never of the number alone.

**Its sister, built on 31 December 2026: how long raw meat and cooked food keep**, in
the fridge and in the freezer (`/cs/jak-dlouho-vydrzi-v-lednici`). Three searches showed
many forum questions ("jak dlouho vydrží maso v lednici", cooked pasta, dishes with
egg), some articles, and one table by a maker of fridges. Only the lists of results
were read, not the pages. The same script checks it. Cooked rice is left out of the table on purpose:
FoodKeeper has 4 to 6 days, the British food agency 24 hours, and the page says so.

**How much rice, pasta, potatoes and meat for one person, built on 1 January 2027**
(`/cs/kolik-ryze-testovin-a-masa-na-osobu`). One search for a Czech table of such amounts for grown-ups and
children brought calculators and cookery sites in English, and a refugee agency's. The
figures come from a guide for school canteens by the State Health Institute (SZÚ), read
page by page; the British Nutrition Foundation says nearly the same for an adult. The
children's share of potatoes is ours, worked out from the guide's monthly amounts
(1,600, 1,900 and 2,300 g against 2,620 g), and the page says so. The grams stand once,
in the table: `src/landing/perPerson.ts` adds them up for a family, and its test holds
the table to the guide. This one needs no upkeep unless the guide is renewed.

**What one onion, carrot, potato or egg weighs, built on 1 January 2027**
(`/cs/kolik-vazi-cibule-mrkev-a-vejce`). A recipe says "2 onions" and the scale says grams, or the other
way round. Three searches brought crop statistics, calorie pages, garden sites that read like machine
translations, and no Czech table of such weights. Only the lists of results were read, not the pages.

- The pieces are the portions of USDA FoodData Central (SR Legacy, `food_portion.csv`, public domain), to
  the nearest 5 g from 30 g up. They are weights without peel and core: its pepper "2 1/4 per pound" is
  202 g in the shop and 164 g in the table.
- From the Norwegian table, which has them and the American one has not, or has another kind: a head of
  garlic, parsley root, celeriac, aubergine, broccoli.
- Potatoes are ours to judge: small and medium are the Norwegian medium (55 g) and large (100 g), large is
  the American medium (213 g). The page says so.
- What is lost by peeling is SZÚ's (the guide of page four, pages 61 and 62). What to buy is counted from it.
- `src/test/pieceWeights.test.ts` checks the sums, the first sentences and that the app's own pieces
  (`src/utils/pieces.ts`) agree. They differ on purpose for garlic (5 g), lemon, avocado, cucumber, aubergine
  and potato: the app's number has to match what the AI means by "one".

Left out on purpose: low FODMAP (a diet led by a therapist, and its portion data
belongs to Monash), and everything about diabetes, losing weight, pregnancy and
babies. We do not give medical advice.

## The front pages

Their titles name what people type ("jídelníček na týden", "meal planner"), and what is ours: from
the food at home. Until 30 December 2026 they led with the allergen check, which nobody searches for
who does not know us. The headline on the page itself is written for the visitor and may differ.

Robots of the assistants need nothing special (read on 30 December 2026): OpenAI, Anthropic and
Perplexity each have one robot for search that has to be allowed, and `robots.txt` allows everybody.
Google says it reads no `llms.txt` and needs no extra markup for its AI answers. A page has to be
indexed and worth quoting.

## Rules for a page

**It must be useful to somebody who never signs up.**

- A whole week: every meal, every recipe in full, amounts for a stated number of
  people, one shopping list by shop section, some dishes cooked for two days, what
  to use first, rough energy per portion where the app knows it.
- The week is on the first screen of a phone. No introduction, no repeated search
  phrase, no price of food (it is wrong within a month).
- One invitation to the app, with the price next to the button.

**The recipes come from the app and are then corrected by hand.**

- Generate several weeks on a local copy with a made-up account and pick the best
  dishes. One week as it comes is not good enough: the same food returns daily.
- Read each recipe as the person who will cook it: amounts, order, times, whether
  the pot has enough liquid, whether the beans were ever soaked, whether bread is
  on the list. The shop must sell the food in that size.
- Say on the page how it came to be. Never claim that somebody cooked it, that a
  specialist saw it, or how many people use Mealbot, unless it is true.
- Get the energy figures again from the corrected amounts (`day_nutrition` in
  `backend/app/services/nutrition.py`), name what the table does not know, and
  credit the table.
- Weigh the spoons: a level spoon is 13.6 g of oil, 21 g of honey, 15 g of mustard
  or 10 g of rice flour, a teaspoon of sugar 4 g. The table only has prepared
  stock, so count a cube as half a litre of it.

**A diet page is checked ingredient by ingredient.**

- Run `screen_meals_for_allergens` over the corrected week, keep the list of
  forbidden words in the page's test, and say which packaged foods must carry the
  label. Write that it is an aid, not a guarantee. No medical advice.

**Text and links.** Czech in the formal "vy", through the humanizer, with Czech
quotes and no dashes except in ranges. Facts about a diet link to their source.
The owner reads the page before it goes out. It leads on to one or two of our other
pages where the text comes to what they answer, and one of those leads back to it.

## Making the next one

1. Copy `frontend/cs/bezlepkovy-jidelnicek.html`. Leave the first `<style>` block
   alone, it is the brand's. Write each amount twice, as text and as `data-g`.
2. Give `<main>` its own `data-count-as`. A visit without campaign tags is counted
   under that name (daily totals only). A sign-up is not: its name would have to
   be stored with the account, which is a decision for the owner.
3. Add the page to `vite.config.ts`, `nginx.conf` (its own `location =`, otherwise
   the app answers with 200), `public/sitemap.xml`, the footer of `/cs` and the
   three checks in `.github/workflows/ci.yml`.
4. One language means no hreflang, neither in the page nor in the sitemap.
5. Add the page to the lists in `src/test/searchPages.test.ts` (what every page here
   must hold), `landingTheme`, `csRegister`, `authDialog`, `langRedirect` and
   `countStep`, and give what is special to it a check of its own.
6. Once it is live, tell the search engines that take part in IndexNow, Seznam and Bing among them
   (Google does not, it reads the sitemap):

   ```bash
   curl -sS -w '%{http_code}\n' https://api.indexnow.org/indexnow -H 'Content-Type: application/json' -d \
     '{"host":"trymealbot.com","key":"mealbot-indexnow","urlList":["https://trymealbot.com/cs/NEW-PAGE"]}'
   ```

   200 or 202 is good. The key is public by design: they read it back from
   `frontend/public/mealbot-indexnow.txt`, so that file has to hold its own name.
7. A few weeks after publishing, look in Search Console: which words bring people,
   and does Google show the page at all. That decides about page 2.
