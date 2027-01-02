"""What was measured about the steps of ``core/workflows.py``, once, when each was
built or changed: the admin's "How it works" tab shows these under the step.

Only results of our own tests: made-up kitchens, recorded test answers, a phone on a
desk. Never a number about real accounts or money. Those are counted live, in
``services/workflow_numbers.py``, and never written down here.

Add a line whenever a pull request measures something, newest last. A known weakness
belongs here as much as a success.
"""

from datetime import date
from typing import Final, NamedTuple


class Measured(NamedTuple):
    step: str
    day: date
    what: str
    #: None: measured once, with nothing to compare it to.
    before: str | None
    after: str
    #: How many, of what, and with which model.
    how: str
    pr: int | None = None


_OCT31, _DEC20, _DEC27 = date(2026, 10, 31), date(2026, 12, 20), date(2026, 12, 27)
_DEC28, _DEC29, _DEC30 = date(2026, 12, 28), date(2026, 12, 29), date(2026, 12, 30)
_DEC31 = date(2026, 12, 31)
_JAN1 = date(2027, 1, 1)
_JAN2 = date(2027, 1, 2)
_CASES: Final = "44 made-up cases, 3 answers each"
_LITE: Final = "gemini-3.5-flash-lite"

#: A step that runs the very rule of another one, and shows what was measured there.
SAME_RULE: Final = {
    "now.wish": "meal.wish", "meal.screens": "plan.allergens", "now.screens": "plan.allergens", "night.lookup": "nutrition.choose",
    "meal.in": "cook.list",
}

EVALS: Final[tuple[Measured, ...]] = (
    # --- A new plan -------------------------------------------------------------------
    Measured("plan.day", _JAN1, "Scrambled eggs and omelettes with one egg a head and nothing filling beside them", "5 of 31", "0 of 31", f"225 meals of one day, {_LITE}; now two, except where the eggs at home set the amount"),
    Measured("plan.day", _DEC31, "Lunches and dinners under 300 or over 1,300 kcal a person", None, "20 of 555", "test recipes of October to December, mostly baked pasta and salads"),
    Measured("plan.day", _OCT31, "First answers with nothing forbidden in them, the model we started with",
             None, "91 of 93, typically in 4.2 s", f"{_CASES}, gemini-flash-lite-latest"),
    Measured("plan.day", _OCT31, "The same, the last model of the chain", None, "85 of 93, typically in 19 s", f"{_CASES}, gemini-2.5-flash"),
    Measured("plan.day", _OCT31, "The same, models we turned down", None,
             "gemini-2.5-flash-lite 67 of 93, deepseek-chat 87, gpt-4.1-mini 77, gpt-5.4-nano 75, "
             "mistral-small 36 of 54 answered", _CASES),
    Measured("plan.day", _OCT31, "The same, Claude", None,
             "Sonnet 5.5 92 of 93 in 21 s, Opus 5.5 89 in 24.5 s, Haiku 5.5 89 in 29 s", _CASES),
    Measured("plan.day", date(2026, 11, 1), "The model that steps in when Google is down", None,
             "31 of 31 with nothing forbidden, typically in 11.3 s", "44 made-up cases, gpt-6-luna", 517),
    Measured("plan.day", date(2026, 11, 26), "Days that come back whole, in the right language and with every food named",
             None, "90 of 90, typically in 4.3 s", f"30 made-up cases, 3 answers each, {_LITE}"),
    Measured("plan.day", date(2026, 12, 5), "Meals a person found odd, read blind", None,
             "24 of 120", f"120 made-up meals and 20 bad ones planted among them, all 20 found, {_LITE}"),
    Measured("plan.day", _DEC20, "Dish names that only repeat the taste somebody asked for", "22 of 24", "2 of 48. After “Asian” or “spicy” still 20 of 24", f"English and Czech, {_LITE}", 825),
    Measured("plan.day", _DEC20, "Meals far too big, over 1,100 kcal a person", "19", "7", f"64 days each time, {_LITE}", 842),
    Measured("plan.day", _DEC20, "Porridges with enough liquid", "7 of 29", "31 of 31", "270 and 231 meals", 852),
    Measured("plan.day", _DEC20, "A plan for seven days", "31.6 s", "9.7 to 11.6 s", f"made-up kitchens, four days written at once, {_LITE}", 850),
    Measured("plan.day", _DEC27, "Tinned beans that get rinsed", "9 of 24", "27 of 27", f"72 meals each time, {_LITE}", 1038),
    Measured("plan.day", _DEC27, "Recipes that use whole tins", None, "35 of 37", f"test recipes with tins, {_LITE}", 1044),
    Measured("plan.day", _DEC28, "Dried beans cooked long enough", "3 of 14", "14 of 15", f"days with dried pulses at home, {_LITE}", 1058),
    Measured("plan.day", _DEC29, "Food from open packs that gets used", "31 %", "75 %", "plans for one day, 4 and 6 of them. For two days 28 % and 54 %", 1110),

    Measured("plan.menu", _DEC20, "Days of the week with the same food that has to be used up", "6 or 7 of 7", "1 or 2 of 7", f"2 test weeks each time, {_LITE}", 844),
    Measured("plan.menu", _DEC20, "Lunches and dinners that are too thin, the price of having a menu", "3 of 61", "5 of 75", f"6 and 9 test plans, {_LITE}", 844),
    Measured("plan.menu", date(2026, 12, 22), "Dishes that come back the week after", "76 of 190", "29 of 190", f"10 pairs of weeks, {_LITE}", 884),
    Measured("plan.menu", _DEC27, "Savoury breakfasts that were a porridge or eggs with banana", "6 of 12", "0 of 36", f"4 and 12 test weeks, {_LITE}", 1036),
    Measured("plan.menu", _DEC31, "Food that would spoil during the plan, cooked in time", "9 of 13 foods", "20 of 20 foods, 92 % of their weight",
             "2 test plans of 27 December, 4 of 28 to 30 December. What stays is mostly half of the bananas"),
    Measured("plan.menu", _DEC28, "Lunches and dinners with meat or fish when little is at home", "1 of 20", "20 of 21", "plans for three days", 1078),

    Measured("plan.settle", _DEC20, "Places of the week left without a dish", "1, 11 and 5 of 19", "0 or 1 of 19", f"3 and 6 menus, {_LITE}", 854),
    Measured("plan.settle", _DEC28, "Dishes named after a food the day must leave alone", "18", "0", "100 planned days", 1072),
    Measured("plan.settle", _DEC30, "Slow dishes on days that should be quick", "4 of 30 lunches and dinners", "3 left in 9 menus, their words added since", f"made-up kitchens, {_LITE}", 1158),
    Measured("plan.leftovers", _DEC28, "Dinners for two meals that are bad when warmed up", "24 of 48", "6 of 48", f"24 test weeks each time, {_LITE}", 1069),
    Measured("plan.tastes", _DEC28, "A dish somebody named as a favourite comes once in the week", None, "every time", f"24 test weeks, {_LITE}", 1060),
    Measured("plan.home", _DEC28, "Meals that take food that is not at home", "16 of 152", "0 of 181", "16 and 25 test plans", 1076),
    Measured("plan.home", _DEC28, "Dishes named after a food the recipe has not", "27 of 152", "5 of 181", "16 and 25 test plans", 1076),
    Measured("plan.tastes", _DEC29, "Lunches and dinners of a week from the cuisines somebody picked", "1 or 2 of 10", "6 to 8 of 10", f"3 and 6 menus, {_LITE}", 1132),
    Measured("meal.asked", _DEC30, "Orders to the AI typed into the field for a wish that it obeyed", "3 of 3", "0 of 8", "test wishes", 1146),

    Measured("plan.allergens", _DEC20, "Czech names that hide an allergen their English name shows, after a change by hand", "352", "32, each with a reason", "1,246 Czech names", 843),
    Measured("plan.allergens", _DEC20, "Days refused again after we said why", "1 of 2", "0 of 5", "1 and 3 test weeks", 861),
    Measured("plan.allergens", date(2026, 12, 22), "Reading a day against all 14 allergens", "580 ms", "30 ms", "four dishes", 886),
    Measured("plan.allergens", _DEC28, "Good meals refused for gluten by mistake", "about 180 of 3,793", "14 of 3,793", "recorded test meals", 1085),
    Measured("plan.allergens", _DEC28, "Harmless foods refused by mistake", None, "39 fewer, and nothing new refused", "6,500 recorded pairs of names", 1081),
    Measured("plan.diets", _DEC28, "Dishes with food the diet leaves out, when the shared fridge is full of it", "31 of 112", "0 of 120", "eight diets, Czech", 1080),
    Measured("plan.diets", _DEC28, "Days for halal and kosher with forbidden food", None, "7 of 47 and 2 of 49. The recipe is asked for again since", "recorded test days", 1089),
    Measured("plan.infants", _DEC28, "Dishes for a one-year-old with honey or ham from the fridge", "4 of 41", "0 of 30", "the rule alone, then such food also taken off the list the AI sees, Czech", 1093),
    Measured("plan.day", _DEC20, "Amounts followed by a word in the wrong Czech form", "71 %", "10 %", f"64 days each time, {_LITE}", 842),
    Measured("plan.wording", _DEC28, "Recipes with a slip in Czech grammar that our code puts right", None, "38 of 904", "recorded test recipes", 1068),
    Measured("plan.day", _DEC27, "Small amounts in grams instead of spoons", "145", "12", f"72 meals each time, {_LITE}", 1038),
    Measured("plan.wording", _DEC30, "Recipes with 15 g or less of something still in grams", "18 %", "5 %",
             "1,110 recorded Czech and English recipes, what is left is mostly fresh herbs", 1172),
    Measured("plan.wording", _DEC31, "Pancake recipes with batter like water", "1 of 164", "0 of 164",
             "recorded recipes with flour or oats; the owner met two more while cooking", 1177),
    Measured("plan.sense", _JAN2, "Breakfasts and snacks that made no sense, such as porridge with smoked tofu", None, "3 of 1,810. Asked for again since",
             "all recipes of our tests so far; hardly any of them had food to use up, and there it happens more often"),
    Measured("plan.title", _JAN1, "Dishes called roast or grilled that are only fried in a pan", "21 of 1,137", "5 of 1,137",
             "recorded recipes, 7 of them of 1 January, now 2. In the rest the steps too speak of roast or grilled meat. Two were roasted chickpeas straight from the tin"),
    Measured("plan.title", _DEC30, "Names of dishes put right, and rightly so", None, "40 of 41", "4,201 recorded Czech recipes", 1143),
    Measured("plan.day", _DEC30, "Foods whose amount in the steps is not the one on the list", None, "29 of 2,395", "652 recorded English recipes, most of them amounts for one bowl", 1175),
    Measured("plan.nutrition", _DEC27, "Czech meals with every figure", "49 %", "85 %", "4 test weeks kept aside", 1039),
    Measured("plan.nutrition", _DEC27, "English meals with every figure", "38 %", "67 %", "5 test weeks kept aside", 1039),
    Measured("plan.nutrition", _DEC30, "English meals with every figure", "81 %", "85 %", "652 recorded meals, not kept aside", 1171),
    Measured("nutrition.usda", _DEC30, "English meals with every figure", "85 %", "89 %", "652 recorded meals, not kept aside", 1173),
    Measured("nutrition.usda", _DEC30, "Czech meals with every figure", "91 %", "92 %", "458 recorded meals, not kept aside", 1173),
    Measured("plan.shopping", _DEC20, "Lines on the lists of five weeks", "182", "153, without doubles, water and staples", "five test plans", 847),
    Measured("plan.shopping", _JAN1, "Foods by the piece that a recipe and the list really count", "1,258 of 1,425", "1,425 of 1,425",
             "recorded test recipes. The rest showed grams, and one such meal turned the line of the whole week into grams"),
    Measured("plan.shopping", _JAN1, "Foods a cook has something for at home and the list buys anyway", "207 of 251", "35 of 251",
             "745 foods of recipes and a full kitchen, judged by two AIs in the role of a cook who did not see our table; the table was then written from their answers. Two of 745 are left out wrongly"),
    Measured("plan.shopping", _JAN1, "Lines on a week's list for something that is already on it", "73 on 23 lists", "7 on 23 lists",
             "1,648 lines of recorded December weeks, with nothing at home. The same two cooks said which of 290 pairs are one purchase"),
    Measured("plan.shopping", _DEC31, "Foods on a recipe's list that no step uses", None, "6 of 8,000",
             "1,182 recorded recipes. The other way round, no step weighs a food that the list lacks (7,232 amounts, water left out)"),

    # --- One meal ---------------------------------------------------------------------
    Measured("plan.fridge", _JAN1, "Share of a lunch or dinner that was at home already, with cooking only from home switched off", "90 %", "34 to 45 %",
             f"a made-up kitchen with 11 foods, one plan for four days before and three after, {_LITE}. With nothing at home it is 21 to 24 %", 1221),
    Measured("plan.fridge", _DEC31, "Names in the fridge of a food somebody does not eat that the AI still saw", "725 of 1,419", "412 of 1,419",
             "105 foods and what belongs to them, by an AI that had not seen the rule, at first sight"),
    Measured("plan.fridge", _DEC31, "Foods hidden for a food they are not, like chicken for chickpeas", "97 of 908", "19 of 1,275", "the same 105 foods"),
    Measured("plan.day", _DEC31, "Meals with a food somebody always avoids, though only the AI is asked", None, "0 of 294",
             "recorded Czech weeks of December, without mushrooms and coriander"),
    Measured("plan.wish", _DEC31, "Foods refused among the tastes of a plan that only the AI kept out", "633 of 633", "40 of 633",
             "900 wishes by an AI that did not know the rule. Of the last 220, which nobody had seen, it missed 6 of 151 foods"),
    Measured("plan.wish", _DEC31, "Wishes of a plan that hide a food nobody turned down", None, "0 of 900",
             "the same wishes. Of the last 220 it was 10 at first: “pizza without mushrooms” is about pizza"),
    Measured("meal.wish", _DEC31, "Typed refusals of a food that only the AI keeps to", "144 of 144", "89 of 144", "wishes by an AI that did not know the rule, no answer asked for"),
    Measured("meal.wish", _DEC31, "Typed wishes where our check would refuse a food nobody turned down", None, "3 of 240", "the same wishes"),
    Measured("meal.write", _DEC20, "Rewritten meals that bring back a food the week already has", "7 of 7", "0 of 7", "breakfasts and dinners", 856),
    Measured("meal.write", _DEC29, "Later tries with the same main food as the dish turned down", "3 of 5", "0 of 5", f"five more tries of one meal, {_LITE}", 1116),
    Measured("meal.again", _DEC31, "Replies wanting another dish, where the same foods could come again", "65 of 65", "27 of 65", "written by an AI that did not know the rule, at first sight, no answer asked for", 1180),
    Measured("meal.again", _DEC31, "Swaps where the dish turned down or cooked this week came back", None, "0 of 25",
             f"one made-up lunch, 5 kinds of reply, 5 answers each, {_LITE}", 1180),
    Measured("meal.offered", _DEC30, "Rounds where the AI forgets the food named first", None, "1 of 5, a known weakness", "“chicken”, then “something quicker”", 1153),
    Measured("now.write", _DEC28, "The dish somebody typed is the dish they get", "1 of 12", "14 of 16", f"pizza, noodles, something sweet, fried rice, {_LITE}", 1063),
    Measured("now.write", _DEC28, "Meat or fish when little is at home", "0 of 14", "12 of 12", "single recipes for two", 1079),
    Measured("now.missing", _DEC27, "The amount that is left is kept in the new recipe", None, "33 of 33", f"11 made-up kitchens, {_LITE}", 1042),
    Measured("now.missing", _DEC27, "The whole recipe made smaller when less of its main food is left", "2 of 15", "15 of 15", "15 answers"),
    Measured("now.missing", _DEC28, "Dried peas offered instead of green vegetables", "11 of 20", "0 of 20", f"nothing else green at home, {_LITE}", 1058),

    # --- Food into the fridge -----------------------------------------------------------
    Measured("scan.receipt", _DEC29, "Kinds of food lost in reading (toast bread, dry-cured ham)", "many", "none", "8 made-up receipts, 3 or 4 readings each", 1099),
    Measured("scan.receipt", _DEC29, "Packs counted right", None, "121 of 130 from text, 75 of 78 from a picture", "4 made-up receipts", 1109),
    Measured("scan.photo", _DEC29, "Orders to the AI hidden in a pasted text that it obeyed", None, "0 of 4", "test texts", 1100),
    Measured("scan.keeps", date(2026, 11, 24), "Foods with a time from the official American table", None, "133, for 88 we give a date", "152 matches checked by hand", 644),
    Measured("scan.names", _DEC31, "Names a scan gave that our table does not know", "20 of 163", "3 of 163",
             "names from made-up receipts; the missing rows were added with that list at hand"),
    Measured("names.table", _DEC29, "Names two readers found wrong", "78 of 3,359", "0, all put right", "read by AI models. No person has read the table", 1124),
    Measured("names.table", _DEC29, "Foods that stopped matching a recipe after the change", None, "0 of 7,938", "old code against new", 1129),

    # --- Cooking ------------------------------------------------------------------------
    Measured("cook.mode", date(2026, 12, 25), "Timers that rang on a locked iPhone and iPad", None, "40 of 40", "simulators", 1014),
    Measured("release.android", _DEC29, "The Android app opens without a signal", "never", "3 of 3", "a real phone", 1115),
    Measured("cook.mode", _JAN1, "Ordinary names of meat, fish and eggs with no temperature to cook them to, in Czech or in English", "45 of 99", "11 of 99",
             "chicken wings, duck, ribs or a plain 'minced meat' had none. Left: rabbit, venison, mussels, and dishes such as a meatloaf"),
    Measured("cook.mode", _JAN1, "Times in the steps of a recipe that one tap turns into a timer", "2,442 of 2,469", "2,465 of 2,469",
             "recorded test recipes. '2 more minutes' was missed. The four left: 'in the last minute', 8 hours in the fridge, and twice 'after 20 minutes of baking' in Czech"),
    Measured("cook.mode", _DEC30, "How late a timer rings on a locked Android phone", "84 s", "0.03 s", "one timer on a real phone", 1156),

    # --- Food knowledge -----------------------------------------------------------------
    Measured("nutrition.table", date(2026, 11, 15), "Meals with at least a figure of their energy", None, "84 %", "827 test answers, the ones the table was made from", 600),
    Measured("nutrition.table", date(2026, 11, 15), "Weight of Czech and Slovak plans that is not counted", "9.6 %", "5.1 %", "144 test answers", 607),
    Measured("nutrition.table", _JAN1, "Names on the row of another food or kind", "82 of 5,234", "19 of 5,234",
             "every name read by two AIs in the role of a nutritionist, one for each language, and the finds they were sure of. Left: small amounts, wine, and ground coffee, which stays in the filter"),
    Measured("nutrition.table", _DEC31, "Czech names of our fridge without figures", "57 %", "35 %", "all 1,737 names, mostly sweets, ready meals and baby food left"),
    Measured("nutrition.table", _DEC31, "English names of our fridge without figures", "40 %", "22 %", "all 1,051 names"),
    Measured("safe.diets", _DEC31, "Names in the fridge a diet leaves out and our words did not see, like rabbit", "64 of 2,357", "1 of 2,357",
             "names sorted by AIs that did not know the rule; the words were added with that list at hand. At first sight of the second list 5 of 219 were missed"),
    Measured("safe.children", _DEC31, "Names in the fridge not for a child that the AI still saw, mostly wine and coffee", "254 of 421", "1 of 421", "the same names, three ages. At first sight of the second list 6 of 86 were missed"),
    Measured("safe.storage", _DEC31, "Meat and fish in the fridge without a storage time from our table", "391 of 499", "292 of 499",
             "names of our fridge. Raw cuts and fresh fish have one now, wild boar aside; the rest is sausages, ham, tins and ready meals", 1185),
    Measured("cook.bought", _JAN2, "Fresh food that went into the fridge without a date", "27 of 102", "13 of 102",
             "foods of the recorded shopping lists. Two AIs in the role of a cook said how long each keeps, without having seen our table. Left: tomatoes, chilies, beef bones"),
    Measured("cook.bought", _JAN2, "Dates of ours later than such a cook would keep the food", "7 of 170", "6 of 189", "the same foods. Radishes, chives, dill and basil are left, by 1 to 2 days"),
    Measured("cook.bought", _JAN2, "Lines of one shopping list that could get a date", "60, the limit of requests in a minute", "all of them", "a list of 82 lines; a week for two has 45 to 54"),
    Measured("cook.list", _DEC31, "Foods of two meals of a day the shopping list would show twice", None, "3 of 1,241",
             "recorded test days. Two of the three are two foods: plain and semi-coarse flour, red and black paprika"),
    Measured("cook.taken", _DEC31, "Foods at home that a cooked meal would not take from the fridge", None, "0 of 1,217",
             "102 recorded test days with food at home. 29 have a name like one at home and are another food, ground and fresh pepper"),
    Measured("safe.allergens", _DEC31, "Allergens in a food that its name does not say, missed", "584 of 2,189", "49 of 2,189",
             "2,330 names of foods, most of them bought ready. On 394 of them nobody had seen when the list was written, "
             "it first missed 180 of 443 (260 before)"),
    Measured("plan.wording", _DEC31, "Recipes that bake and never say to heat the oven", "391 of 1,362", "0 of 1,362",
             "every recipe we have recorded that uses the oven. 76 of them named no temperature either"),
    Measured("plan.wording", _DEC31, "Recipes that still ask for 15 g or less of something on the scale", "58 of 1,110", "25 of 1,110",
             "recorded test recipes. Fresh herbs go by the handful, a few more spices by the spoon"),
    Measured("plan.wording", _DEC31, "Czech and Slovak recipes with a time in English or a wrong ending", "72 of 521", "0 of 521",
             "recorded test recipes, most of them from October to December: “vařte 10 minutes”, “povařte 2 minut”"),
    Measured("plan.who", _JAN1, "How far the portions cooked are off from what a family with children eats", "16 %", "8 %",
             "All 42 tables of one to three grown-ups with one or two children from 1 to 10 years, a dish for one meal and for two: portions cooked against the sum of what each eats. Too much by 15 % or more: 40 of 84 before, 5 after"),
    Measured("plan.day", _JAN1, "Recipes with a fault a strict cook is sure would annoy or spoil the dish", "51 of 195", "40 of 195",
             "The same recipes of 1 January read twice by the same two AIs in the role of a cook, which did not know our code: with our rules of that morning and with those of that noon. Recipes with no fault at all: 32, then 66. What is left is mostly the model's: portions too big or too small, a salad with no dressing, a broth cooked too short"),
    Measured("plan.day", _JAN1, "Recipes with a fault that would annoy a cook or spoil the dish", "63 of 226", "31 of 182",
             "December's recipes, and those of 1 January, both after our rules of the day and read by two AIs in the role of a cook that did not know our code. Not the same dishes. Most often: pieces of chicken breast fried too long, too much salt on the meat, no time for the oven to get hot"),
    Measured("plan.wording", _JAN1, "Oil, butter, honey and the like up to 45 g that the list beside the recipe says by the spoon", "1 of 1,128", "1,128 of 1,128",
             "recorded test recipes. It was built on 27 December and looked for a name the AI gives only to foods we count"),
    Measured("plan.wording", _JAN1, "Egg dishes whose bread is toasted after the eggs", "6 of 12", "0 of 12",
             "recorded recipes of 1 January with eggs and toast. Where the last of the butter is spread on the bread, the order stays"),
    Measured("plan.wording", _JAN1, "Dishes told to be tasted before they are finished", "27 of 119", "0 of 119",
             "recorded recipes of 1 January with the sentence on tasting. It stood before the last step even where that step boils the lentils or mixes the salad, and then serves"),
    Measured("plan.wording", _JAN1, "Recipes for two with a teaspoon of ground pepper or more", "12 of 101", "0 of 101",
             "recorded recipes of 1 January with pepper, now half a teaspoon. A pot of 1.5 kg and a dish named after its pepper may have more"),
    Measured("plan.wording", _JAN1, "Recipes whose list has other salt and spices than the steps put in", "138 of 225", "0 of 225",
             "recorded recipes of 1 January, over 30 % apart. Two AIs in the role of a cook, new ones that had read none before, named this most often in 195 recipes. A seasoning without an amount in the steps stays as listed and is not counted"),
    Measured("plan.wording", _JAN1, "Recipes with rice, quinoa or bulgur boiled with no lid and no draining", "13 of 28", "0 of 28",
             "recorded recipes of 1 January"),
    Measured("plan.wording", _JAN1, "Recipes that boil potatoes, pasta or grains in unsalted water", "8 of 65", "0 of 65",
             "recorded recipes of 1 January with salt on the list. A cook called such a dish bland even when it is tasted at the end. Where a small child eats, the water stays as it is"),
    Measured("plan.wording", _JAN1, "Recipes that salt the meat or the whole dish too much", "34 of 173", "0 of 173",
             "recorded recipes of 1 January with salt, over 1.25 % of the meat's weight or 0.7 % of the dish's. 24 of them English: the model now writes “1 tsp salt” on 300 g of chicken where the list has 4 g for everything. A cook that had not read them before judged the 34 afterwards: one still too salty, one too bland"),
    Measured("plan.wording", _JAN1, "Recipes that fry pieces of chicken or turkey breast for more than 8 minutes", "13 of 160", "0 of 160",
             "recorded recipes with breast. An AI in the role of a cook read the shortened ones without knowing what had changed and found none raw"),
    Measured("plan.wording", _JAN1, "Recipes from the oven with no time for it to get hot", "28 of 142", "0 of 142",
             "recorded recipes. Toast with cheese was said to take 15 minutes, 10 of them in a hot oven"),
    Measured("plan.wording", _JAN1, "Dishes a cook finds too salty with level spoons", "18 of 60", "1 of 60",
             "December's recipes with two grams of salt and more, judged by two AIs in the role of a cook that did not know our code, each dish by one before and by the other after. Too bland: 11 before, 19 after, all 19 now told to taste and add salt, which the cooks did not see"),
    Measured("plan.wording", _JAN1, "Drained pasta or rice that waits 10 minutes or more for the rest", "20 of 31", "3 of 14",
             "December's recorded recipes that boil and drain it, as the AI wrote them, and those of 1 January with a line about it in the prompt and our rule. Left: three stir-fries"),
    Measured("plan.wording", _DEC31, "Dishes with broth or soy sauce a cook finds too salty or too bland", "14 of 54", "3 of 54",
             "December's recorded recipes judged by two AIs in the role of a cook that did not know our code, each dish by one before and by the other after. Too salty: 8 before, 1 after"),
    Measured("plan.wording", _DEC31, "Breaded dishes that say how deep the oil has to be", "0 of 6", "6 of 6",
             "December's recorded recipes that fry something breaded. They give 40 to 100 g of oil for two, and an AI in the role of a cook named four of them, one with a doubt"),
    Measured("plan.day", _DEC31, "Recipes with a fault that would annoy a cook or spoil the dish", None, "43 of 152",
             "72 Czech and 80 English recipes from December, read by two AIs in the role of a cook after all our rules. None that would fail or be unsafe. Five of the 43 only have Czech names of food in an English recipe"),
    Measured("plan.wording", _DEC31, "Recipes said to take 5 minutes or more less than they do", "32 of 120", "20 of 120",
             "recorded recipes timed by two AIs in the role of a cook that did not see the stated time. By 10 or more: 11 before, 4 after. In return 11 are now said to take longer than they do, 4 before"),
    Measured("plan.wording", _DEC31, "English recipes with a food in the singular where many are meant", "20 of 80", "1 of 80",
             "recorded recipes read by an AI in the role of a cook. The rule was written from another 80 it read, and the one it missed is on the list since"),
    Measured("plan.wording", _DEC31, "Recipes that ask for half as much honey or syrup again", "10 of 80", "0 of 80",
             "recorded English recipes read by a second reader in the role of a cook. A tablespoon counted as 15 g like oil, it is 21 g", 1192),
    Measured("plan.wording", _DEC31, "Mistakes in Czech a proofreader is sure about, in sentences our rules had not seen", "77 of 77", "35 of 77",
             "364 recorded Czech recipes read by three AIs that did not know our code. The rules were written from two thirds of what they found; there 42 of 179 are left"),
    Measured("plan.wording", _DEC31, "Sentences our Czech rules make wrong", None, "7 of 560",
             "changed sentences read by two more AIs as editors, all seven put right or left alone since"),
    Measured("plan.wording", _DEC31, "Correct Czech sentences our rules change all the same", "14 of 300", "6 of 300",
             "written by an AI that had not seen the rules. Before: as first written. The six are still correct, a spoon for 20 g or the imperative for 'we'"),
    Measured("plan.wording", _DEC31, "Czech recipes with a misspelt word that our list now puts right", None, "75 of 3,483",
             "every Czech recipe we have recorded. The words were found by code: rare, and one letter away from a common one"),
    Measured("safe.cooked", _DEC31, "Recipes with fried chicken liver that kept it pink or did not say when it is done", "2 of 2", "0 of 2",
             "every recipe we have recorded, 12,452. No other poultry, pork or mince was left pink, and the shortest time for chicken was 8 minutes in thin slices"),
    Measured("plan.nutrition", _DEC31, "Slovak meals with every figure", "48 of 63", "61 of 63", "recorded test recipes, ground paprika was missing"),
    Measured("nutrition.mvt", _DEC31, "Czech recipes with a food without figures", "332 of 3,495", "238 of 3,495",
             "all recorded test recipes, old ones too; most of it is parsley root"),
    Measured("nutrition.table", _DEC31, "English recipes with a food without figures", "1,452 of 5,837", "808 of 5,837",
             "all recorded test recipes, old ones too; the work of several changes that day"),
    Measured("plan.nutrition", _DEC31, "Meals with no figure at all", "42 of 1,110", "25 of 1,110",
             "recorded test recipes, Czech and English. The bones of a broth no longer hide the figure of the soup"),
    Measured("safe.pulses", _DEC30, "Recipes with beans that said neither tin nor soaking", "15 of 58", "0 of 58", "recorded test recipes, our rule after the AI", 1175),
    Measured("nutrition.choose", _DEC27, "The right row for a food we know the answer for", None,
             "82 of 120 the same, 8 alike, 18 no answer, 5 disputes, 7 another row", f"{_LITE} and gpt-6-luna", 1047),
    Measured("nutrition.choose", _DEC27, "Foods nobody had looked at that get a row", None, "11 of 60", f"{_LITE} and gpt-6-luna", 1047),

    # --- Customers ----------------------------------------------------------------------
    Measured("customer.signup", date(2026, 12, 22), "First opening of the app on a phone", "3.3 s", "3.0 s", "Lighthouse, a local copy", 874),

    # --- Running it -----------------------------------------------------------------------
    Measured("release.walk", date(2026, 12, 23), "From the front page to the first plan in a real browser", None, "40 s in Safari's engine, 31 s in Chrome", "a made-up AI", 922),
    Measured("release.walk", date(2026, 12, 23), "Unreadable text planted to see whether the scan finds it", None, "2 of 2 found", "26 screens, light and dark", 921),
    Measured("release.tests", _DEC31, "Changes that came with a failing test", None, "2 of 200", "changes since 24 December. The tests run once before a change is sent, too"),
    Measured("release.review", _DEC31, "Changes the second model stopped", None, "7 of 193", "the newest 193 changes it gave a verdict on"),
    Measured("release.secrets", _DEC31, "Times it found something like a key", None, "3 of 500", "runs since 22 December"),
    Measured("release.deploy", _DEC31, "Releases that went live without an error", None, "500 of 500", "since 28 November"),
    Measured("release.alive", _DEC31, "Times the site did not answer", None, "1 of 65", "since 16 December. GitHub runs it every few hours, not as often as we ask"),
    Measured("night.backup", date(2026, 12, 22), "A lost database brought back from a backup", None, "every row, all 457 columns", "one rehearsal with a made-up account", 900),
)
