"""How the whole of Mealbot works, step by step: what the admin's "How it works" tab
draws (owner, 2026-12-30).

One list, and the page only draws it. A test looks up every function named here, so a
step whose code was renamed or deleted turns the build red instead of going stale.
Live numbers are counted in ``services/workflow_numbers.py`` under the step's ``id``;
measurements made once are in ``core/workflow_evals.py``.

When you add a step to the app, add it here; when you plan one, add it with
``PLANNED``.
"""

from enum import StrEnum
from typing import Final, NamedTuple


class By(StrEnum):
    """Who does the step."""

    PERSON = "person"
    #: Our code: a rule or a table. The same answer every time, and free.
    RULE = "rule"
    AI = "ai"
    #: Runs by itself at a set time.
    JOB = "job"
    #: Another company's service, or a machine that is not ours.
    OUTSIDE = "outside"


class State(StrEnum):
    LIVE = "live"
    #: Built, and switched off or not used by anybody yet.
    READY = "ready"
    PLANNED = "planned"


class Step(NamedTuple):
    id: str
    name: str
    #: One or two plain sentences: what goes in, what comes out.
    what: str
    by: By
    #: "app/services/x.py:function", or a path from the root of the repo. None: no code of ours.
    code: str | None = None
    state: State = State.LIVE
    #: Where it goes back to, and when: "Week's menu, when ...".
    back: str | None = None


#: Steps next to each other happen at once, or instead of each other.
Stage = tuple[Step, ...]


class Flow(NamedTuple):
    id: str
    group: str
    name: str
    #: What a person gets out of it.
    why: str
    stages: tuple[Stage, ...]


PERSON, RULE, AI, JOB, OUTSIDE = By.PERSON, By.RULE, By.AI, By.JOB, By.OUTSIDE
READY, PLANNED = State.READY, State.PLANNED

COOKING: Final = "Cooking"
KNOWLEDGE: Final = "What we know about food"
CUSTOMERS: Final = "Customers and money"
OPERATIONS: Final = "Running it"

_PLAN: Final = Flow(
    "plan", COOKING, "A new plan",
    "A menu for some days with recipes and a shopping list, from what is at home and what they like.",
    (
        (Step("plan.asked", "Asks for a plan", "Days, meals, who eats, wishes, and what must be used up.",
              PERSON, "frontend/src/components/MealPlanner.tsx"),),
        (
            Step("plan.who", "Who eats and what they must not",
                 "Puts together the allergies, diets and ages of everybody the plan is for. "
                 "Without their consent to health data it stops here.",
                 RULE, "app/services/health_consent.py:resolve_eaters"),
            Step("plan.wish", "What the wishes leave out",
                 "“No mushrooms” typed among the tastes holds for every dish, like a food to avoid. "
                 "“Dinners without meat” or “our son eats no fish” is left to the AI.",
                 RULE, "app/services/left_out.py:leave_out_of_the_plan"),
            Step("plan.fridge", "What is at home",
                 "The fridge without food that is out of date, that confirmed plans still need or that "
                 "somebody must not eat, and with what spoils first marked. Unless the plan is cooked from "
                 "home, the AI hears only of the food that has to be eaten or was picked to use up.",
                 RULE, "app/services/planned_food.py:stock_for_generation"),
            Step("plan.budget", "Is there AI left for this account",
                 "Every household has a monthly allowance, a trial one for its whole time. "
                 "Over it, nothing is asked of the AI.",
                 RULE, "app/services/usage_budget.py:get_budget_status"),
        ),
        (
            Step("plan.leftovers", "Leftovers", "Decides which dinner is cooked for two meals. "
                 "The AI never decides it.", RULE, "app/services/leftovers.py:plan_leftover_links"),
            Step("plan.favourites", "Favourites from the cookbook",
                 "Puts a favourite dish into some of the places, when it suits everybody and was not cooked lately.",
                 RULE, "app/services/cookbook_dishes.py:place_favourites"),
            Step("plan.home", "Meals only from what is at home",
                 "Says how many meals the food at home is enough for, and deals it among them.",
                 RULE, "app/services/week_outline.py:home_slots"),
            Step("plan.tastes", "Tastes", "Deals the cuisines they picked among the lunches and dinners, "
                 "and says which meals have to be quick.",
                 RULE, "app/services/tastes.py:deal_cuisines"),
        ),
        (Step("plan.menu", "Week's menu", "One call for the names of all dishes, so that no two are alike "
              "and what spoils first is eaten first. Has 20 seconds.",
              AI, "app/services/week_outline.py:draft_week",
              back="Without an answer in time every day is planned by itself"),),
        (Step("plan.settle", "Check of the menu", "Takes out dishes that name what somebody must not eat, "
              "too much of one food, and a slow dish on a quick day. A spare dish takes the place.",
              RULE, "app/services/week_outline.py:settle_outline"),),
        (Step("plan.day", "Recipes", "One call a day, up to four days at once: amounts, steps and minutes of each dish.",
              AI, "app/services/meal_planner.py:generate_single_day",
              back="The next model answers when one is down or too slow"),),
        (
            Step("plan.allergens", "Allergens", "Reads every ingredient by its Czech and its English name, and English "
                 "steps, against our lists of words. Refuses the day when in doubt. Sulphites are only asked of the AI.",
                 RULE, "app/services/allergen_screen.py:screen_meals_for_allergens",
                 back="Back to the recipes with what was refused, up to three times. Then no plan at all"),
            Step("plan.infants", "Small children", "Honey, raw eggs, whole nuts and more, by the child's age. Sizes and amounts are only asked of the AI.",
                 RULE, "app/services/infant_screen.py:screen_meals_for_infant", back="Back to the recipes, the same way"),
            Step("plan.diets", "Diets", "Food that a vegetarian, vegan, pescatarian, halal or kosher diet leaves out. Without "
                 "gluten or milk is checked as an allergy. Diets about amounts, such as keto, are only asked of the AI.",
                 RULE, "app/services/diet_screen.py:foods_off_the_diet",
                 back="Back to the recipes. After the last try the dish is served as it is"),
            Step("plan.sense", "Does it make sense", "Savory food in a sweet porridge, muesli or yogurt, and a soup for breakfast, unless they asked for it.",
                 RULE, "app/services/odd_dishes.py:odd_in", back="Back to the recipes once, without that food. Then it is served as it is"),
        ),
        (
            Step("plan.wording", "Language", "Czech and English as a cookbook prints them, spoons and pinches instead of grams, "
                 "beans from a tin rinsed, pancake batter that is not like water, the oven heated first, linseed oil never in a hot pan, "
                 "how deep the oil for breaded food has to be, a pinch of salt instead of a teaspoon where broth or soy sauce brings it, no teaspoon on 300 g of meat, salted water for potatoes, pasta and grains unless a small child eats, two eggs a head where eggs are the dish, a quarter of a teaspoon of salt for four eggs, a lid or draining for rice, half a teaspoon of pepper for two and no whole lemon where the list has half of one, a goulash with all of its paprika, bread toasted before the eggs, the list with the salt, spices and oil the steps put in, a last taste of every savoury lunch and dinner before it is served, pieces of chicken breast fried for minutes, the sauce before the pasta, and time for cutting, boiling water and heating the oven in the total.", RULE, "app/services/recipe_wording.py:tidy_wording"),
            Step("plan.title", "An honest name", "Takes a food out of the dish's name when the recipe has none of it, and calls meat fried when it never sees the oven or the grill the name promises.",
                 RULE, "app/services/dish_title.py:honest_title"),
            Step("plan.share", "A child's own portion",
                 "How much of the pot is the child's, and what to take out before salting.", RULE, None, PLANNED),
        ),
        (
            Step("plan.nutrition", "Energy and nutrients", "Worked out from the amounts and the official French table of foods. "
                 "Says nothing when it would have to guess.", RULE, "app/services/nutrition.py:plan_nutrition"),
            Step("plan.shopping", "Shopping list", "What the recipes need minus what is at home, in packs as they are sold. "
                 "Onions, eggs and the like by the piece: our own table says which, and the AI only for a food it does not have.",
                 RULE, "app/services/shopping.py:draft_shopping_list"),
        ),
        (Step("plan.review", "Looks at it", "Changes a recipe by hand, or taps the arrow beside a dish they do not like. "
              "From the third tap on the same one they are asked what they would like.",
              PERSON, "frontend/src/components/PlanDraft.tsx"),),
        (Step("plan.another", "Another dish", "One recipe in place of that one, at once, none of those turned down. "
              "The rest of the plan stays, its leftovers follow. The same checks as above.",
              AI, "app/api/plan.py:make_again", back="Back to looking at it"),),
        (Step("plan.confirmed", "Confirms the plan", "From now on the food at home is reserved for it.",
              PERSON, "app/api/plan.py:confirm_plan"),),
    ),
)

_ONE_MEAL: Final = Flow(
    "meal", COOKING, "One meal: added, or instead of another",
    "“Not in the mood for this”: another dish for one place in the plan, until they like it.",
    (
        (Step("meal.asked", "Says what they want", "Nothing, or in their own words, typed or dictated.",
              PERSON, "frontend/src/components/AddMeal.tsx"),),
        (Step("meal.wish", "What the words leave out", "“Without meat”, “no onion” or “gluten-free” becomes a real rule for this dish. In Czech, Slovak and English.",
              RULE, "app/services/left_out.py:leave_out"),),
        (Step("meal.write", "One recipe", "Knows the rest of the week and every dish turned down so far.",
              AI, "app/services/meal_planner.py:generate_partial_day"),),
        (Step("meal.screens", "The same checks as in a plan", "Allergens, children, diets. Food they avoid too, once they said what they want.",
              RULE, "app/services/meal_planner.py:ask_and_screen", back="Back to the recipe, with what was refused"),),
        (Step("meal.again", "Is it another dish at all?", "Compared by its foods, not by its name, with what was turned down and what they ate this week.",
              RULE, "app/services/another_dish.py:same_dish", back="Back to the recipe, once, without those foods"),),
        (Step("meal.offered", "Yes, or no and why", "The plan does not change before the yes.",
              PERSON, "app/services/meal_proposals.py:sign_proposal", back="Back to the recipe, with the no and its reason"),),
        (Step("meal.in", "Into the plan", "The shopping list and what is reserved at home change with it. "
              "Refused when somebody added an allergy meanwhile.", RULE, "app/api/plan.py:add_meal"),),
        (Step("meal.taste", "Remember it?", "Offers to add the new dish to what they like.",
              PERSON, "frontend/src/components/RememberDish.tsx"),),
    ),
)

_COOK_NOW: Final = Flow(
    "now", COOKING, "Cook something now",
    "One recipe for today, without a plan.",
    (
        (Step("now.asked", "Asks for a dish", "For whom, what kind of meal, a wish, only from home or not.",
              PERSON, "frontend/src/components/CookNowForm.tsx"),),
        (Step("now.wish", "What the words leave out", "“No onion” or “gluten-free” becomes a real rule for this dish. In Czech, Slovak and English.",
              RULE, "app/services/left_out.py:leave_out"),),
        (Step("now.write", "One recipe", "From what is at home first.", AI, "app/services/meal_planner.py:generate_partial_day"),),
        (Step("now.screens", "The same checks as in a plan", "Allergens, children, diets. Food they avoid too, when the wish leaves some out.",
              RULE, "app/services/meal_planner.py:ask_and_screen", back="Back to the recipe, with what was refused"),),
        (Step("now.missing", "“I don't have this”", "A substitute from the food at home, or the recipe written without it.",
              AI, "app/services/missing_ingredient.py:answer_missing"),),
    ),
)

_SCAN: Final = Flow(
    "scan", COOKING, "Food into the fridge",
    "A photo of a receipt or of the shopping itself instead of typing.",
    (
        (
            Step("scan.photo", "A photo, a PDF or a text", "From the camera, a file or the clipboard.",
                 PERSON, "frontend/src/components/ReceiptScanner.tsx"),
            Step("scan.shop", "The shop's own receipt", "Straight from the account at an online shop. "
                 "Waits for its written consent.", OUTSIDE, None, PLANNED),
        ),
        (
            Step("scan.receipt", "Reads the receipt", "Names, amounts and packs, and leaves out what is no food.",
                 AI, "app/services/receipt_scanner.py:extract_items_from_receipt",
                 back="The next model answers when one is down or too slow"),
            Step("scan.food", "Reads the photo of food", "What lies on the table and about how much of it.",
                 AI, "app/services/receipt_scanner.py:extract_items_from_food_photo"),
        ),
        (Step("scan.names", "The name we use at home", "“Grana Padano” becomes hard cheese, by our table. "
              "What it lacks keeps the AI's name and waits in Food names.",
              RULE, "app/core/shelf_names.py:shelf_name"),),
        (
            Step("scan.keeps", "How long it keeps", "By the table of storage times, opened packs by a table of their own. "
                 "What they lack has the AI's guess, marked as one.",
                 RULE, "app/services/fridge_dates.py:scan_date"),
            Step("scan.question", "“Did we get this right?”", "At most one question a scan: about a name our table lacks, else one it changed.",
                 PERSON, "app/services/food_names.py:question_for"),
        ),
        (Step("scan.check", "Looks it over", "Corrects what was read badly, copies dates from the packs, and unticks what does not go in.", PERSON,
              "frontend/src/components/ReceiptScanner.tsx"),),
        (Step("scan.saved", "Into the fridge", "Joined with the same food that is there already, when the date is the same.",
              RULE, "app/services/fridge_service.py:merge_into_fridge_buckets"),),
    ),
)

_COOK: Final = Flow(
    "cook", COOKING, "Shopping and cooking",
    "What to buy, how to cook it, and a fridge that knows about it.",
    (
        (Step("cook.list", "One list for all plans", "Ticks are shared with the household.",
              RULE, "app/services/shopping.py:shared_shopping_list"),),
        (Step("cook.bought", "Bought", "What was ticked goes into the fridge, each food with the day it should be eaten by.",
              PERSON, "frontend/src/components/ShoppingList.tsx"),),
        (Step("cook.mode", "Cooking mode", "Step by step with timers. In the phone app they ring on a locked phone.",
              PERSON, "frontend/src/contexts/timerNotifications.ts"),),
        (Step("cook.done", "Cooked", "Marks the meal.", PERSON, "app/api/plan.py:cook_meal"),),
        (
            Step("cook.taken", "Out of the fridge", "The oldest food first, open packs before new ones.",
                 RULE, "app/services/fridge_service.py:allocate_fifo"),
            Step("cook.rests", "Something is left", "How many portions are left and until when they are good.",
                 PERSON, "app/services/rests.py:rests_of"),
            Step("cook.health", "Apple Health and Health Connect", "An adult's serving, only when every figure is known. "
                 "Only in the phone apps. Meals cooked before can be added in Settings. The phone does not tell us, so there is no number.", OUTSIDE, "frontend/src/health/appleHealth.ts", READY),
            Step("cook.waste", "Thrown away", "What went to waste and why. Not counted here on purpose.",
                 PERSON, "app/services/fridge_service.py:record_waste_entries"),
        ),
        (Step("cook.moved", "“Not cooking today”", "The meal and the later ones of its kind move by a day.",
              RULE, "app/services/plan_shift.py:move_later"),),
        (Step("cook.finish", "Finishing the plan", "Frees the food of the meals that were not cooked, and asks what became of food past its date "
              "when they want to be asked.",
              PERSON, "app/services/plan_service.py:finish_plan_fridge"),),
    ),
)

_NUTRITION: Final = Flow(
    "nutrition", KNOWLEDGE, "Energy of a food nobody has asked about yet",
    "The table of nutrients grows by itself, and an unsure answer waits for a person.",
    (
        (Step("nutrition.table", "The reviewed table", "Czech and English names on the rows of the official French table of foods, "
              "read without the words that only say how a food is cut.",
              RULE, "app/core/nutrition_reference.py:nutrition_reference"),),
        (Step("nutrition.missing", "What is missing", "Names in the saved plans that the table lacks, at most 60 a night.",
              RULE, "app/services/nutrition.py:missing_key"),),
        (Step("nutrition.choose", "Two models choose a row", "Each by itself, every night, from rows our rules let through.",
              AI, "app/services/food_lookup.py:match_names"),),
        (Step("nutrition.agree", "Do they agree", "The same row twice, or two with nearly the same figures, is used from then on.",
              RULE, "app/scripts/food_lookup.py:learn"),),
        (Step("nutrition.asks", "The owner decides", "On Sundays both models look again. What is left goes to a mail.",
              PERSON, "app/scripts/food_lookup.py:settle"),),
        (Step("nutrition.usda", "A second official table", "The American one, for foods the French one has not. Recalculated the European way.",
              RULE, "app/scripts/usda_rows.py:european"),),
        (Step("nutrition.mvt", "A third official table", "The Norwegian one, for parsley root and a few more. Copied unchanged.",
              RULE, "app/core/nutrition_reference.py:load_reference"),),
    ),
)

_NAMES: Final = Flow(
    "names", KNOWLEDGE, "Names of foods",
    "The same food has the same name every time, without asking the AI.",
    (
        (Step("names.table", "The table of names", "What a food from a receipt is called at home.",
              RULE, "app/core/names_table.py:shelf_rows"),),
        (Step("names.new", "A name it lacks", "Kept without who bought it and what else was in the basket.",
              RULE, "app/services/food_names.py:note_unknown"),),
        (Step("names.answers", "People's answers", "Good or bad, counted.", PERSON, "app/services/food_names.py:count_answer"),),
        (Step("names.owner", "The owner decides", "In the tab Food names. Used from then on.",
              PERSON, "app/services/food_names.py:decide"),),
        (Step("names.file", "Into the table for good", "Approved names are read once more and moved into the file by hand.",
              PERSON, "docs/food-names.md"),),
    ),
)

_SAFE: Final = Flow(
    "safe", KNOWLEDGE, "The rules that keep a plan safe",
    "Our own lists. Allergens, diets and small children are checked in the finished recipe, the times date "
    "the food in the fridge, and dried pulses are only told to the AI.",
    (
        (
            Step("safe.allergens", "Words of 14 allergens", "And foods that hide one: eggs in a muffin, milk in a pizza. Checked, all but sulphites.",
                 RULE, "app/core/dietary_reference.py:resolve_dietary_context"),
            Step("safe.diets", "Foods a diet leaves out", "By the name of the food. Checked for five diets.",
                 RULE, "app/core/diet_foods.py:is_off_the_diet"),
            Step("safe.children", "What a child must not get",
                 "By age. Checked in the finished recipe for a small child. Wine and other alcohol up to 15 years, "
                 "coffee and tea up to 4, are only not shown to the AI.",
                 RULE, "app/core/diet_foods.py:is_not_for_the_age"),
            Step("safe.storage", "How long food keeps", "Rather a day less than a day more.",
                 RULE, "app/core/storage_reference.py:storage_reference"),
            Step("safe.opened", "How long it keeps once opened", "",
                 RULE, "app/services/fridge_dates.py:fridge_dates"),
            Step("safe.cooked", "Meat cooked through",
                 "A recipe never leaves poultry, pork, liver or minced meat pink inside. A steak may be.",
                 RULE, "app/services/recipe_wording.py:cook_through"),
            Step("safe.pulses", "Dried pulses", "Soaked and boiled, never straight into the pan. A recipe that soaks no beans means a tin, and says so.",
                 RULE, "app/services/recipe_wording.py:say_how_pulses_come"),
        ),
    ),
)

_CUSTOMER: Final = Flow(
    "customer", CUSTOMERS, "From a visitor to a customer",
    "The way everybody goes. Overview has the whole funnel.",
    (
        (
            Step("customer.ads", "An ad", "Search ads. Text ads on Meta were stopped on 29 December 2026.",
                 OUTSIDE, "app/services/ad_money.py:ad_money_report"),
            Step("customer.posts", "Our posts", "Facebook and Instagram.", OUTSIDE, None),
            Step("customer.search", "A search engine", "Our pages about cooking from what is at home.",
                 OUTSIDE, "docs/search-pages.md"),
        ),
        (Step("customer.page", "Reads the page", "Counted by step, without cookies and without who it was.",
              PERSON, "app/services/page_steps.py:count_step"),),
        (Step("customer.signup", "Signs up", "An address and a password, or an invite.", PERSON, "app/api/user.py:register_user"),),
        (Step("customer.address", "Confirms the address", "One reminder after a day.",
              PERSON, "app/services/email_verification.py:redeem"),),
        (Step("customer.questions", "Questions about taste", "Each can be skipped.",
              PERSON, "frontend/src/components/Tastes.tsx"),),
        (Step("customer.trial", "Trial", "One tap, no card, and it ends by itself. One for an account and its household.", PERSON, "app/services/stripe_service.py:start_trial"),),
        (
            Step("customer.web", "Pays on the web", "Stripe.", OUTSIDE, "app/services/stripe_service.py:create_checkout_session"),
            Step("customer.apple", "Pays in the iPhone app", "Waits for the release in the App Store.",
                 OUTSIDE, "app/services/apple_service.py:apply_state", READY),
            Step("customer.google", "Pays in the Android app", "Waits for the release on Google Play.",
                 OUTSIDE, "app/services/google_play_service.py:sync", READY),
        ),
        (Step("customer.sale", "The sale is written down", "For the taxes, also after the account is gone.",
              RULE, "app/services/revenue_service.py:record_sale_from_invoice"),),
    ),
)

_FEEDBACK: Final = Flow(
    "feedback", OPERATIONS, "From a report to a fix",
    "What somebody writes in the app gets fixed, mostly without anybody programming it by hand.",
    (
        (Step("feedback.sent", "Reports something", "A bubble in the app, with a picture of the screen.",
              PERSON, "app/api/feedback.py:submit_feedback"),),
        (Step("feedback.rules", "Is it a report at all", "Empty ones, spam and too many at once.",
              RULE, "app/core/feedback_gate.py:evaluate_feedback"),),
        (Step("feedback.triage", "Sorted and summed up", "A kind, how bad it is, and a title.",
              AI, "app/services/feedback_triage.py:triage_report"),),
        (Step("feedback.owner", "The owner takes it", "In the tab Feedback, with a comment for whoever fixes it.",
              PERSON, "frontend/src/components/admin/FeedbackPanel.tsx"),),
        (
            Step("feedback.ticket", "A ticket on GitHub", "Only if the sender agreed that Claude reads it.",
                 RULE, "app/services/feedback_ticket.py:create_issue_for_report"),
            Step("feedback.credit", "Thanks", "A discount for a report that was taken, for those who pay monthly on the web.",
                 RULE, "app/services/feedback_credit.py:maybe_grant_credit"),
        ),
        (Step("feedback.fix", "Claude writes the fix", "Every morning. Small ones go on by themselves, big ones wait.",
              AI, ".claude/commands/work-tickets.md"),),
    ),
)

_RELEASE: Final = Flow(
    "release", OPERATIONS, "From a change to the live app",
    "Nothing goes live that did not pass all of this.",
    (
        (Step("release.change", "A change", "On a branch of its own.", AI, "CLAUDE.md"),),
        (
            Step("release.tests", "Tests", "Of the server and of the web, and of our rules on answers the AI gave once.", RULE, ".github/workflows/ci.yml"),
            Step("release.walk", "A walk through the app", "A real Chrome and a real Safari engine: "
                 "sign-up to the first plan, and a check of every main screen for people who see badly.",
                 RULE, "e2e/signup.mjs"),
            Step("release.review", "A second model reads it", "A serious finding stops the change.",
                 AI, ".github/workflows/claude-review.yml", back="Back to the change"),
            Step("release.secrets", "No keys in it", "", RULE, ".github/workflows/gitleaks.yml"),
        ),
        (Step("release.deploy", "Goes live", "By itself, within a few minutes, the database first.",
              RULE, ".github/workflows/deploy.yml"),),
        (Step("release.alive", "Is it alive", "Asked from outside, and a message when it is not.",
              JOB, ".github/workflows/uptime.yml"),),
        (
            Step("release.iphone", "The iPhone app", "Shows the live app, so most changes need no new version.",
                 OUTSIDE, ".github/workflows/ios.yml", READY),
            Step("release.android", "The Android app", "In Google's internal test.",
                 OUTSIDE, ".github/workflows/android.yml", READY),
        ),
    ),
)

_NIGHT: Final = Flow(
    "night", OPERATIONS, "What runs by itself",
    "Timers on the server. A failed one sends a message.",
    (
        (
            Step("night.backup", "Backup", "Every night, and an encrypted copy with another company.",
                 JOB, "deploy/systemd/mealbot-offsite-backup.timer"),
            Step("night.lookup", "Foods without nutrients", "See “Energy of a food nobody has asked about yet”.",
                 JOB, "deploy/systemd/mealbot-food-lookup.timer"),
            Step("night.reminder", "Reminder to confirm the address", "One, never a second.",
                 JOB, "app/services/email_verification.py:remind_unconfirmed"),
            Step("night.trial", "Mail before a free trial ends", "Three days before, once: when it ends, that nothing is charged, how to go on.",
                 JOB, "app/services/trial_mail.py:remind_ending_trials"),
            Step("night.money", "Taxes that need a look", "A reminder every month, and a message when sales come near a VAT limit.",
                 JOB, "app/services/billing_alerts.py:run_billing_alerts"),
            Step("night.clean", "Old records go", "Sessions, links and requests past their time.",
                 JOB, "app/services/authsession_cleanup.py:sweep_expired_auth_sessions"),
            Step("night.disk", "Is the disk filling up", "Every hour.", JOB, "app/scripts/disk_alert.py:decide"),
            Step("night.tidy", "Foods nobody could agree on", "Every Sunday: both models look again, doubles are joined, "
                 "and the owner gets a mail with the rest.", JOB, "deploy/systemd/mealbot-food-tidy.timer"),
            Step("night.room", "Old versions of the app go", "Every Sunday, for room on the disk.",
                 JOB, "deploy/systemd/mealbot-docker-cleanup.timer"),
            Step("night.alike", "Favourites prepared for finding alike ones", "Every night. The AI is not shown them now.",
                 JOB, "deploy/systemd/mealbot-embedding-backfill.timer"),
        ),
    ),
)

_POSTS: Final = Flow(
    "posts", OPERATIONS, "Posts on Facebook and Instagram",
    "A new feature becomes a post without anybody opening a drawing program.",
    (
        (Step("posts.draft", "A draft", "On Mondays, from what went live. No news, no post.",
              AI, None),),
        (Step("posts.rules", "Rules for the text", "No prices, no health claims, only facts from a list.", RULE, None),),
        (Step("posts.picture", "The picture", "Drawn by code from the same design as the app.", RULE, None),),
        (Step("posts.edit", "Read, changed, approved", "By the owner and his wife, on a page of their own.", PERSON, None),),
        (Step("posts.out", "Goes out", "Facebook days ahead, Instagram at its time.", OUTSIDE, None),),
        (Step("posts.replies", "Answers to comments", "", AI, None, PLANNED),),
    ),
)

FLOWS: Final[tuple[Flow, ...]] = (
    _PLAN, _ONE_MEAL, _COOK_NOW, _SCAN, _COOK,
    _NUTRITION, _NAMES, _SAFE,
    _CUSTOMER,
    _FEEDBACK, _RELEASE, _NIGHT, _POSTS,
)


def steps() -> list[Step]:
    return [step for flow in FLOWS for stage in flow.stages for step in stage]
