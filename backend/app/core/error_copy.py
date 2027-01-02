"""User-facing ``detail`` copy for error responses, per locale.

Sibling of ``email_copy``: same ``$name`` placeholders, same "escaping stays at
the call site" rule. What differs is WHO reads the string, and that decides both
what belongs here and how coverage is enforced.

─── Why a Literal + a test, and not email_copy's TypedDict ─────────────────────
``email_copy`` gets its completeness from a total ``TypedDict``, and callers
index it with a written-out key (``COPY[locale]["verify_subject"]``) so mypy
checks the name directly. Here the key is a VALUE — it travels from a ``raise``
in a router to a handler that renders it — so it needs a type of its own, and
that type has to be a ``Literal``. With ``ErrorKey`` spelling out every name
once, a second copy of the same list inside a ``TypedDict`` would be pure
duplication for redundant safety. So the names live in ``ErrorKey``, and
``test_error_copy_covers_every_key`` asserts both locales match it exactly.

The safety is not weaker, just differently timed: mypy still rejects a typo'd
key at every ``raise`` site (it is not a member of the Literal), and the test
rejects a key that is declared but unwritten in either language.

─── What is NOT in here ────────────────────────────────────────────────────────
Only about half the backend's ``detail=`` strings are copy. The rest stay
English on purpose, because translating them buys a user nothing and costs a
translator forever:

* **500-guards** — ``"Invalid user state"`` (a ``user.id is None`` narrowing
  that cannot happen), ``"Plan insert failed"``, ``"Cook Now persistence
  failed"``. If a user ever sees one, the sentence is not their problem.
* **Client-contract violations** — ``"day_index 7 out of bounds"``,
  ``"day_layouts length (3) must match days query param (5)"``. Our own SPA
  never sends these; they are debugging output for whoever wrote the caller.
* **Machine-to-machine** — ``"Invalid webhook signature."`` goes to Stripe.

No test can enforce that split — "is this sentence for a human" is a judgement
call. What IS enforced is the other direction: ``test_no_orphan_error_keys``
fails on a key nothing raises, so a string reclassified OUT of user-facing copy
cannot rot here.

─── Admin is out of scope ──────────────────────────────────────────────────────
``app/api/admin.py`` is the largest single source of ``detail=`` strings (40)
and none of them are here. There is one admin and he reads English — the same
call already made for the operator alert emails.
"""

from __future__ import annotations

from typing import Final, Literal

from app.core.i18n import Locale

#: Every user-facing error sentence, named by CONDITION rather than by wording:
#: ``auth_bad_credentials`` survives a copy rewrite, ``auth_incorrect_email_or_
#: password`` does not. Grouped by the module that raises them.
ErrorKey = Literal[
    # ── Authentication (app/api/auth.py, app/api/deps.py) ──────────────────
    "auth_not_authenticated",
    "auth_bad_credentials",
    "auth_account_disabled",
    "auth_session_ended",
    "auth_refresh_missing",
    "auth_refresh_invalid",
    "auth_refresh_expired",
    "auth_refresh_reuse",
    "auth_user_gone",
    "auth_admin_required",
    "auth_current_password_wrong",
    "auth_new_password_same",
    "auth_email_unchanged",
    "auth_email_taken",
    "auth_admin_cannot_self_delete",
    "auth_delete_billing_unavailable",
    "auth_reset_link_invalid",
    "auth_confirm_link_invalid",
    # ── Account gates (app/api/deps.py) ────────────────────────────────────
    "gate_confirm_email",
    "gate_subscription_required",
    # ── Usage cap 429 (app/services/usage_budget.py cap_reached_message) ────
    # Sentences, joined by the caller; rendered there, not by the handler,
    # because the 429 detail is an object. $amount and $date arrive already
    # formatted for the locale (i18n.format_eur / format_date).
    "usage_cap_trial_used",  # $amount, $date
    "usage_cap_paid_used",  # $amount
    "usage_cap_paid_resets",  # $date
    "usage_cap_shared",
    "usage_cap_paused",
    # ── Safety screens (app/services/allergen_screen.py, infant_screen.py) ──
    "screen_allergen_found",  # $allergens
    "screen_allergen_unchecked",
    "screen_infant_found",  # $rules
    "screen_infant_unchecked",
    "screen_child_found",  # $rules
    "screen_child_unchecked",
    "screen_wish_refused",
    # ── Health-data consent (app/services/health_consent.py) ───────────────
    "health_consent_required",
    "health_consent_version_stale",
    "plan_health_data_removed",
    # ── Households (app/services/fridge_service.py lock_kitchen) ────────────
    "household_changed",
    # ── Household invites (app/api/household.py, app/services/household.py) ──
    "household_full",  # $maximum
    "household_invite_member",
    "household_too_many_invites",  # $maximum
    "household_invite_not_found",
    "household_code_invalid",
    "household_alone",
    "household_join_not_alone",
    "household_join_no_access",
    "household_join_consent",
    "household_join_too_big",  # $fridge, $staples
    # ── People without an account (app/services/people.py) ──────────────────
    "person_not_found",
    "people_full",  # $maximum
    "person_born_invalid",
    "person_changed",
    # ── Shared households: eaters (app/services/health_consent.py) ──────────
    "household_member_consent_required",  # $email
    "household_avoid_too_long",  # $count_given, $maximum
    "plan_eaters_invalid",
    "person_diet_unknown",  # $name
    "person_consent_required",  # $name, $email
    "person_too_young",  # $name
    # ── Meal plans (app/api/plan.py) ───────────────────────────────────────
    "plan_not_found",
    "plan_data_unreadable",
    "plan_data_inconsistent",
    "plan_shopping_confirmed",
    "plan_repeat_not_repeatable",
    "plan_repeat_health_data_removed",
    "plan_repeat_unsafe_for_eaters",  # $meal
    "plan_repeat_unscreened_for_eaters",
    "plan_repeat_unsafe_for_you",  # $meal
    "plan_repeat_unscreened_for_you",
    "plan_repeat_not_for_a_baby",
    "plan_generation_failed",
    "plan_regeneration_failed",
    "plan_regenerate_confirmed",
    "plan_again_rate_limit",  # the limiter message of a dish made again
    "plan_changed_meanwhile",
    "proposal_not_screened",
    "plan_meal_changed_meanwhile",
    "plan_not_confirmed",
    "plan_not_finished",
    "plan_finished",
    "plan_edit_finished",
    "plan_unconfirm_finished",
    "plan_uncook_first",
    "plan_meal_not_found",
    "plan_meal_not_found_confirmed",
    "plan_leftovers_not_cookbookable",
    "plan_leftovers_no_ingredients",
    "plan_meal_cannot_move",
    "plan_rest_not_cooked",
    "plan_rest_reheated",
    "plan_rest_too_late",
    "plan_day_full",
    "plan_meal_stays",
    "finish_fridge_changed",
    "finish_keep_best_before_only",
    # ── Recipes (app/api/recipe.py) ────────────────────────────────────────
    "recipe_generation_failed",
    "recipe_no_meals",
    "missing_not_in_recipe",
    "missing_health_data_removed",
    "missing_failed",
    # ── Accounts (app/api/user.py) ─────────────────────────────────────────
    "user_registration_closed",
    "user_registration_daily_limit",  # the register route's 20/day limiter message
    "user_registration_rate_limit",  # the register route's 5/minute limiter message
    "user_invite_invalid",
    "user_country_unsupported",
    "user_terms_version_stale",
    # ── Billing (app/api/billing.py) ───────────────────────────────────────
    "billing_unavailable",
    "billing_free_access",
    "billing_annual_unavailable",
    "billing_checkout_failed",
    "billing_already_subscribed",
    "billing_household_covered",
    "billing_no_account",
    "billing_portal_failed",
    "billing_trial_used",
    "billing_trial_needs_card",
    "billing_trials_full",
    "billing_apple_subscribed",
    "apple_purchase_invalid",
    "apple_unreachable",
    "apple_used_elsewhere",
    "apple_second_subscription",
    "billing_google_subscribed",
    "google_purchase_invalid",
    "google_unreachable",
    "google_used_elsewhere",
    "google_second_subscription",
    # ── Feedback (app/api/feedback.py) ─────────────────────────────────────
    "feedback_disabled",
    "feedback_paying_only",
    "feedback_duplicate",
    "feedback_too_many_open",
    "feedback_too_short",  # $min_len
    "feedback_no_letters",
    "feedback_low_variety",
    # ── Cookbook (app/api/cookbook.py) ─────────────────────────────────────
    "cookbook_recipe_not_found",
    # ── Fridge / pantry (app/api/fridge.py, app/api/pantry.py) ─────────────
    "fridge_too_many_items",  # $count_given, $maximum
    "pantry_too_many_staples",  # $count_given, $maximum
    "fridge_changed",
    "staples_changed",
    "upload_missing_content_type",
    "upload_bad_file_type",  # $content_type
    "upload_file_too_large",  # $size, $maximum
    "food_photo_needs_image",
    # ── Receipt scanning (app/services/receipt_scanner.py) ─────────────────
    "receipt_pdf_unreadable",
    "receipt_pdf_no_text",
    "receipt_text_length",  # $maximum
    "receipt_pdf_timeout",
    # ── LLM provider chain (app/llm/client.py) ─────────────────────────────
    "llm_unavailable",
    "llm_scan_unavailable",
]

#: Keys whose sentence changes with a count. The copy holds
#: ``{base}_{category}`` for every category ``plural_category`` can return in
#: that locale, and each variant is a WHOLE sentence — see the note in
#: ``errors.py`` for why Czech leaves no other option.
PluralErrorKey = Literal[
    "plan_favorites_block_delete",  # $count
    "plan_favorites_block_unconfirm",  # $count
    # Plural because `max_pages` is a PARAMETER, not the module constant: the
    # cap is 10 in production, which would always land in Czech's 5+ form, but
    # `_extract_pdf_text` takes it as an argument and tests pass small values.
    # Pinning the form to whatever production happens to produce is how a
    # message comes to read "2 stran" the first time someone lowers the cap.
    "receipt_pdf_too_many_pages",  # $count, $maximum
]

_EN: Final[dict[str, str]] = {
    "auth_not_authenticated": "Not authenticated",
    "auth_bad_credentials": "Incorrect email or password",
    "auth_account_disabled": "This account has been disabled.",
    "auth_session_ended": "Session ended; please log in again",
    "auth_refresh_missing": "Missing refresh token",
    "auth_refresh_invalid": "Invalid refresh token",
    "auth_refresh_expired": "Refresh token expired",
    "auth_refresh_reuse": "Refresh token reuse detected",
    "auth_user_gone": "User no longer exists",
    "auth_admin_required": "Admin access required",
    "auth_current_password_wrong": "Current password is incorrect",
    "auth_new_password_same": (
        "New password must be different from the current password"
    ),
    "auth_email_unchanged": "That is already the email address on your account.",
    "auth_email_taken": "Email already registered",
    "auth_admin_cannot_self_delete": (
        "Admin accounts cannot be deleted from Settings. Remove the admin flag first."
    ),
    "auth_delete_billing_unavailable": (
        "We could not cancel your subscription with our payment provider, so we "
        "stopped before deleting anything. Otherwise you would keep being "
        "charged for an account that no longer exists. Please try again shortly."
    ),
    "auth_reset_link_invalid": (
        "This reset link is invalid or has expired. Please request a new one."
    ),
    "auth_confirm_link_invalid": "This confirmation link is invalid or has expired.",
    "gate_confirm_email": "Please confirm your email address to use this feature.",
    "gate_subscription_required": (
        "An active subscription is required for this feature."
    ),
    "usage_cap_trial_used": (
        "You have used the $amount of AI generation included in your free "
        "trial, which runs until $date."
    ),
    "usage_cap_paid_used": "You have used your $amount of AI generation for this month.",
    "usage_cap_paid_resets": "Your allowance resets on $date.",
    "usage_cap_shared": "Everyone in your household shares it.",
    # Retrying is the natural instinct and the one thing that cannot work, so
    # say so, and say what still does, or this reads as an outage. It names
    # every route behind require_generation_budget: plan create, plan
    # regenerate, single recipe and receipt scan.
    "usage_cap_paused": (
        "New plans, recipes and scans are paused until then; "
        "everything you have already saved is unaffected."
    ),
    # "avoids", never "free of" or "free from": that is a guarantee the
    # liability rule forbids (docs/dietary-reference.md Part 4).
    "screen_allergen_found": (
        "We couldn't generate a meal that avoids $allergens. Very restrictive "
        "combinations can be hard to satisfy. Try removing an allergen or "
        "diet and generating again."
    ),
    "screen_allergen_unchecked": (
        "We couldn't check this meal against your allergens, so we "
        "didn't show it. Please try generating again."
    ),
    "screen_infant_found": (
        "We couldn't produce a baby meal that passed our infant-safety "
        "checks (we kept finding: $rules). Try generating again, or loosen "
        "another diet or allergen so there's more to work with."
    ),
    "screen_infant_unchecked": (
        "We couldn't check this baby meal against our infant-safety "
        "rules, so we didn't show it. Please try generating again."
    ),
    "screen_child_found": (
        "We couldn't produce a meal that passed our checks for the child who eats "
        "with you (we kept finding: $rules). Try generating again, or loosen "
        "another diet or allergen so there's more to work with."
    ),
    "screen_child_unchecked": (
        "We couldn't check this meal against our rules for children, so we "
        "didn't show it. Please try generating again."
    ),
    "screen_wish_refused": (
        "We couldn't make what you asked for without food this plan leaves out, "
        "because of a diet or the foods to avoid. Try asking for something else."
    ),
    "health_consent_required": (
        "To use your diets, allergies or ingredients to avoid, first give your "
        "consent: tick the box above the Generate button, or give it in Settings "
        "under Diet and allergy data. Or remove them and continue without them."
    ),
    "health_consent_version_stale": (
        "The consent text changed while this page was open. Please reload the "
        "page and read it again."
    ),
    "plan_health_data_removed": (
        "This plan's diets, allergies and ingredients to avoid were removed, so "
        "regenerating it could not take them into account. Create a new plan "
        "instead."
    ),
    "household_changed": "Your household changed while this was saving. Reload the page and try again.",
    "household_full": "This household already has the most members it can have ($maximum).",
    "household_invite_member": "This person is already in your household.",
    "household_too_many_invites": (
        "Your household already has the most open invites it can have ($maximum). "
        "Cancel one before creating another."
    ),
    "household_invite_not_found": "This invite no longer exists.",
    # One answer for every reason: see join_household.
    "household_code_invalid": (
        "This invite doesn't work. It may have expired, been used or been revoked, or it "
        "may be for another email address than the one on your account."
    ),
    "household_alone": "There is nobody else in this household, so there is nothing to leave.",
    "person_not_found": "This person is no longer saved in your household.",
    "people_full": "You can save $maximum people at most. Remove somebody first.",
    "person_born_invalid": "Check the month and year of birth. It is only for children under 18.",
    "person_changed": (
        "Somebody else has changed what is saved for this person. Look at it first, "
        "then save again."
    ),
    "household_join_not_alone": "You already share a household. Leave it before joining another.",
    "household_join_no_access": (
        "You can't join this household yet: one of you needs an active subscription, "
        "and all its accounts have to be active."
    ),
    "household_join_consent": (
        "You can't join yet: everyone with diets or allergies saved on these plans, you "
        "included, has to confirm the current consent first."
    ),
    "household_join_too_big": (
        "Together, your fridge and staples would be more than one household can keep "
        "(up to $fridge fridge items and $staples staples). Remove some, then try again."
    ),
    "household_member_consent_required": (
        "$email has not consented to the use of their diets, allergies and "
        "ingredients to avoid. They can give it in Settings, or you can plan "
        "without them."
    ),
    "household_avoid_too_long": (
        "Together you have $count_given ingredients to avoid, and one plan can "
        "take at most $maximum. Remove some from a saved profile or from this plan."
    ),
    "plan_eaters_invalid": (
        "Someone chosen to eat is not in your household. Reload the page and "
        "choose again."
    ),
    "person_diet_unknown": (
        "Nobody has said yet what $name must avoid. Fill it in under Settings > "
        "Household, or plan without them."
    ),
    "person_consent_required": (
        "What is saved about $name cannot be used now, because $email has not "
        "consented to the use of diets and allergies. They can give it in "
        "Settings, or you can plan without $name."
    ),
    "person_too_young": (
        "$name is under six months old, and we do not plan meals for a baby that "
        "young. Plan without them for now."
    ),
    "plan_not_found": "Plan not found",
    "plan_data_unreadable": "Stored plan data could not be loaded.",
    "plan_shopping_confirmed": "This plan is confirmed, so its shopping is on the shared list.",
    "plan_data_inconsistent": "Stored plan data is inconsistent; edit aborted.",
    "plan_repeat_not_repeatable": (
        "Only meal plans can be repeated, not a single Cook Now recipe."
    ),
    "plan_repeat_health_data_removed": (
        "This plan's diets, allergies and ingredients to avoid were removed, so "
        "it can't be repeated safely. Create a new plan instead."
    ),
    "plan_repeat_unsafe_for_eaters": (
        '"$meal" may contain something one of the people eating it now must '
        "avoid, so this plan can't be repeated. Create a new plan instead."
    ),
    "plan_repeat_unscreened_for_eaters": (
        "This plan was not made to avoid an allergy of someone eating it now, "
        "and it can't be checked for it, so it can't be repeated. Create a new "
        "plan instead."
    ),
    "plan_repeat_unsafe_for_you": (
        '"$meal" may not fit the allergies or diets you have added since this '
        "plan was made, so the plan can't be repeated. Create a new plan instead."
    ),
    "plan_repeat_not_for_a_baby": (
        "Only a plan of baby food can be copied for a baby. Create a new plan instead, or untick the baby."
    ),
    "plan_repeat_unscreened_for_you": (
        "You have added sulphites to your allergies since this plan was made. "
        "Mealbot can't check recipes for them, so the plan can't be repeated. "
        "Create a new plan instead."
    ),
    "plan_generation_failed": "Meal plan generation failed. Please try again.",
    "plan_regeneration_failed": "Meal plan regeneration failed. Please try again.",
    "plan_regenerate_confirmed": "This plan is confirmed already, so nothing was changed.",
    "plan_again_rate_limit": "That was many meals at once. Please wait a minute and try again.",
    "plan_changed_meanwhile": (
        "This plan changed in the meantime, so nothing was saved. "
        "Look over the current version before you go on."
    ),
    "proposal_not_screened": (
        "The allergies, diets, foods to avoid or ages this plan is made for have changed "
        "since we suggested this dish. Ask for another one."
    ),
    "plan_meal_changed_meanwhile": (
        "This meal changed in the meantime, so your edit was not saved. Your "
        "text is still here. Save it again and it replaces the newer version. "
        "Cancel, and the newer version stays."
    ),
    "plan_not_confirmed": "Plan is not confirmed.",
    "plan_not_finished": "Plan is not finished.",
    "plan_finished": "Plan is finished.",
    "plan_edit_finished": "Cannot edit a finished plan; reopen it first.",
    "plan_unconfirm_finished": (
        "Cannot un-confirm a finished plan; reopen it first."
    ),
    "plan_uncook_first": "Uncook all meals before un-confirming.",
    "plan_meal_not_found": "Meal entry not found",
    "plan_meal_not_found_confirmed": "Meal entry not found for confirmed plan.",
    "plan_leftovers_not_cookbookable": (
        "Leftovers can't be saved to the cookbook. Save the original meal instead."
    ),
    "plan_meal_cannot_move": (
        "This meal can't be moved. It is cooked, or eaten in part as leftovers, or the plan would get too long."
    ),
    "plan_rest_not_cooked": "Mark the meal as cooked first.",
    "plan_rest_reheated": "Food that was reheated once should be eaten or thrown away, not kept again.",
    "plan_rest_too_late": "It was in the fridge too long to freeze it now.",
    "plan_day_full": "This day has as many meals as a day can hold.",
    "plan_meal_stays": "This meal can't be swapped: it is cooked or partly eaten, in your cookbook, or made of leftovers.",
    "plan_leftovers_no_ingredients": (
        "This meal is leftovers from an earlier meal and carries no ingredients "
        "of its own. Edit the source meal instead."
    ),
    "finish_fridge_changed": (
        "The fridge changed in the meantime, so nothing was updated. "
        "Check the list again before you finish."
    ),
    "finish_keep_best_before_only": (
        "Only food with a best-before date can be kept for another week."
    ),
    "recipe_generation_failed": "Recipe generation failed. Please try again.",
    "recipe_no_meals": "The AI returned no meals. Please try again.",
    "missing_not_in_recipe": "This recipe has changed in the meantime. Reload the page and try again.",
    "missing_health_data_removed": (
        "This plan's diets, allergies and ingredients to avoid were removed, so "
        "we can't say what would be safe to use instead."
    ),
    "missing_failed": "We couldn't find out what to do without it. Please try again.",
    # English needs only one/other; Czech's third form is what these exist for.
    "plan_favorites_block_delete_one": (
        "This plan contains $count cookbook recipe. Un-favorite it before "
        "deleting the plan."
    ),
    "plan_favorites_block_delete_other": (
        "This plan contains $count cookbook recipes. Un-favorite them before "
        "deleting the plan."
    ),
    "plan_favorites_block_unconfirm_one": (
        "This plan contains $count cookbook recipe. Un-favorite it before "
        "un-confirming the plan."
    ),
    "plan_favorites_block_unconfirm_other": (
        "This plan contains $count cookbook recipes. Un-favorite them before "
        "un-confirming the plan."
    ),
    "user_registration_closed": (
        "Registration is closed. This is a private alpha. Contact the admin "
        "for access."
    ),
    "user_registration_daily_limit": (
        "Too many sign-up attempts from your network today. Please try again "
        "tomorrow."
    ),
    "user_registration_rate_limit": (
        "Too many sign-up attempts from your network. Please wait a minute and "
        "try again."
    ),
    "user_invite_invalid": "This invite link is invalid or has expired.",
    "user_country_unsupported": "Unsupported country. Pick one from the list.",
    "user_terms_version_stale": (
        "The Terms or Privacy Policy changed again while this page was open. "
        "Please read the latest version."
    ),
    "billing_unavailable": "Billing is not available.",
    "billing_free_access": "Your access is free now, so there is nothing to pay. Reload the page.",
    "billing_annual_unavailable": "Annual billing is not available.",
    "billing_checkout_failed": "Could not start checkout.",
    "billing_already_subscribed": (
        "You already have a subscription, so we did not start another one."
    ),
    "billing_household_covered": (
        "Someone in your household already has access, and it covers you too, so there "
        "is nothing to pay."
    ),
    "billing_no_account": "No billing account yet. Subscribe first.",
    "billing_portal_failed": "Could not open the billing portal.",
    "billing_trial_used": (
        "Your account or your household has already had the free trial. You can subscribe without one."
    ),
    "billing_trial_needs_card": "The free trial has changed. Reload the page.",
    "billing_trials_full": "Too many people are starting a trial right now. Please try again tomorrow.",
    "billing_apple_subscribed": (
        "You already have a subscription through the App Store, so we did not "
        "start another one."
    ),
    "apple_purchase_invalid": "The App Store did not confirm this purchase.",
    "apple_unreachable": (
        "We could not check your purchase with Apple just now. If you paid, "
        "nothing is lost. Please try again in a moment."
    ),
    "apple_used_elsewhere": (
        "This App Store subscription belongs to another Mealbot account. You can "
        "move it here, and the other account then loses access."
    ),
    "apple_second_subscription": (
        "This account already has another App Store subscription, so we did not "
        "add this one. If you pay for both, cancel one of them in your Apple account."
    ),
    "billing_google_subscribed": (
        "You already have a subscription through Google Play, so we did not "
        "start another one."
    ),
    "google_purchase_invalid": "Google Play did not confirm this purchase.",
    "google_unreachable": (
        "We could not check your purchase with Google just now. If you paid, "
        "nothing is lost. Please try again in a moment."
    ),
    "google_used_elsewhere": (
        "This Google Play subscription belongs to another Mealbot account. You can "
        "move it here, and the other account then loses access."
    ),
    "google_second_subscription": (
        "This account already has another Google Play subscription, so we did not "
        "add this one. If you pay for both, cancel one of them in Google Play."
    ),
    "feedback_disabled": "Feedback is not being accepted right now.",
    "feedback_paying_only": "Right now only subscribers can send feedback.",
    "feedback_duplicate": "You've already sent this. Thanks, we have it.",
    "feedback_too_many_open": (
        "You have several open reports already. Please wait for those to be "
        "reviewed before sending more."
    ),
    "feedback_too_short": (
        "Please add a little more detail (at least $min_len characters)."
    ),
    "feedback_no_letters": "Please describe the issue in words.",
    "feedback_low_variety": (
        "That doesn't look like a real report. Please describe the issue."
    ),
    "cookbook_recipe_not_found": "Recipe not found in cookbook",
    "fridge_too_many_items": "Too many items ($count_given); maximum is $maximum.",
    "fridge_changed": (
        "The fridge changed while you were editing, so your change wasn't saved. "
        "Please check the list and make your change again."
    ),
    "staples_changed": (
        "Your pantry staples changed while you were editing, so your change "
        "wasn't saved. Please check the list and make your change again."
    ),
    "pantry_too_many_staples": (
        "Too many staples ($count_given); maximum is $maximum."
    ),
    "upload_missing_content_type": (
        "Missing Content-Type header. Accepted: JPEG, PNG, PDF."
    ),
    "upload_bad_file_type": (
        "Invalid file type '$content_type'. Accepted: JPEG, PNG, PDF."
    ),
    "upload_file_too_large": (
        "File too large ($size bytes). Maximum is $maximum bytes."
    ),
    "receipt_text_length": (
        "The text is empty or longer than $maximum characters. Copy only the part with the food."
    ),
    "food_photo_needs_image": (
        "A food photo must be a JPEG or PNG image. Scan PDF receipts as a receipt."
    ),
    "receipt_pdf_unreadable": (
        "Could not read PDF. The file may be corrupted or password-protected."
    ),
    "receipt_pdf_no_text": (
        "This PDF has no extractable text (likely a scanned image). Please take "
        "a photo of the receipt and upload the image instead."
    ),
    "receipt_pdf_timeout": (
        "Receipt PDF took too long to process. Try a smaller/simpler file."
    ),
    "llm_unavailable": (
        "The AI service is temporarily unavailable. Please try again in a few minutes."
    ),
    "llm_scan_unavailable": (
        "Scanning is temporarily unavailable. Please try again in a few minutes."
    ),
    "receipt_pdf_too_many_pages_one": "The PDF has $count page, the maximum is $maximum.",
    "receipt_pdf_too_many_pages_other": (
        "The PDF has $count pages, the maximum is $maximum."
    ),
}

_CS: Final[dict[str, str]] = {
    "auth_not_authenticated": "Nejste přihlášeni",
    # Deliberately does not say WHICH of the two is wrong — neither does the
    # English, and an error that distinguishes them turns the login form into an
    # account-enumeration oracle.
    "auth_bad_credentials": "Nesprávný e-mail nebo heslo",
    "auth_account_disabled": "Tento účet byl zablokován.",
    "auth_session_ended": "Relace skončila, přihlaste se prosím znovu",
    "auth_refresh_missing": "Chybí obnovovací token",
    "auth_refresh_invalid": "Neplatný obnovovací token",
    "auth_refresh_expired": "Platnost obnovovacího tokenu vypršela",
    "auth_refresh_reuse": "Zjištěno opakované použití obnovovacího tokenu",
    "auth_user_gone": "Uživatel už neexistuje",
    "auth_admin_required": "Vyžaduje se oprávnění správce",
    "auth_current_password_wrong": "Současné heslo není správné",
    "auth_new_password_same": "Nové heslo se musí lišit od současného",
    "auth_email_unchanged": "Tuto e-mailovou adresu už na účtu máte.",
    "auth_email_taken": "E-mail je už zaregistrovaný",
    "auth_admin_cannot_self_delete": (
        "Účty správců nelze smazat z Nastavení. Nejdřív odeberte příznak správce."
    ),
    "auth_delete_billing_unavailable": (
        "Nepodařilo se nám u platební brány zrušit vaše předplatné, takže jsme "
        "nic nesmazali. Jinak by vám dál účtovala platby za účet, který už "
        "neexistuje. Zkuste to prosím za chvíli znovu."
    ),
    "auth_reset_link_invalid": (
        "Tento odkaz pro obnovení hesla je neplatný nebo mu vypršela platnost. "
        "Vyžádejte si prosím nový."
    ),
    "auth_confirm_link_invalid": (
        "Tento potvrzovací odkaz je neplatný nebo mu vypršela platnost."
    ),
    "gate_confirm_email": (
        "Pro použití této funkce prosím potvrďte svou e-mailovou adresu."
    ),
    "gate_subscription_required": "Tato funkce vyžaduje aktivní předplatné.",
    # "limit využití AI" and "zkušební verze" are the paywall dialog's terms
    # (frontend cs.ts billing.paywall.allowanceHint), so the two read alike.
    "usage_cap_trial_used": (
        "Vyčerpali jste limit využití AI ve výši $amount, který je součástí "
        "vaší zkušební verze zdarma, a ta trvá do $date."
    ),
    "usage_cap_paid_used": (
        "Vyčerpali jste limit využití AI na tento měsíc ve výši $amount."
    ),
    "usage_cap_paid_resets": "Limit se obnoví $date.",
    "usage_cap_shared": "Limit máte společný pro celou domácnost.",
    "usage_cap_paused": (
        "Do té doby nemůžete vytvářet nové jídelníčky a recepty ani skenovat; "
        "vše, co už máte uložené, zůstává beze změny."
    ),
    "screen_allergen_found": (
        "Nepodařilo se nám vytvořit jídlo, které by se vyhnulo těmto alergenům: "
        "$allergens. Když se sejde hodně omezení, nemusí to vyjít. Zkuste "
        "některý alergen nebo dietu odebrat a vytvořit jídlo znovu."
    ),
    "screen_allergen_unchecked": (
        "Tohle jídlo se nám nepodařilo ověřit vůči vašim alergenům, proto ho "
        "neukazujeme. Zkuste ho prosím vytvořit znovu."
    ),
    "screen_infant_found": (
        "Nepodařilo se nám vytvořit jídlo pro miminko, které by prošlo našimi "
        "pravidly pro kojence (opakovaně v něm bylo: $rules). Zkuste to znovu, "
        "nebo uberte jinou dietu či alergen, ať je z čeho vybírat."
    ),
    "screen_infant_unchecked": (
        "Tohle jídlo pro miminko se nám nepodařilo ověřit podle pravidel pro "
        "kojence, proto ho neukazujeme. Zkuste ho prosím vytvořit znovu."
    ),
    "screen_child_found": (
        "Nepodařilo se nám vytvořit jídlo, které by prošlo našimi pravidly pro "
        "dítě, které s vámi jí (opakovaně v něm bylo: $rules). Zkuste to znovu, "
        "nebo uberte jinou dietu či alergen, ať je z čeho vybírat."
    ),
    "screen_child_unchecked": (
        "Tohle jídlo se nám nepodařilo ověřit podle pravidel pro děti, proto ho "
        "neukazujeme. Zkuste ho prosím vytvořit znovu."
    ),
    "screen_wish_refused": (
        "Nepodařilo se nám to vytvořit bez surovin, které tento jídelníček vynechává "
        "kvůli dietě nebo seznamu, čemu se vyhnout. Zkuste si říct o něco jiného."
    ),
    "health_consent_required": (
        "Abychom mohli použít vaše typy stravy, alergie nebo suroviny, kterým se "
        "chcete vyhnout, udělte nejdříve souhlas: zaškrtněte políčko nad "
        "tlačítkem pro generování, nebo ho udělte v Nastavení v části Údaje o dietách "
        "a alergiích. Případně je odeberte a pokračujte bez nich."
    ),
    "health_consent_version_stale": (
        "Text souhlasu se mezitím změnil. Obnovte prosím stránku a přečtěte si "
        "ho znovu."
    ),
    "plan_health_data_removed": (
        "Z tohoto jídelníčku byly odstraněny typy stravy, alergie a suroviny, "
        "kterým se chcete vyhnout, takže by k nim nové generování nemohlo "
        "přihlédnout. Vytvořte místo toho nový jídelníček."
    ),
    "household_changed": "Vaše domácnost se mezitím změnila. Obnovte stránku a zkuste to znovu.",
    "household_full": "Tato domácnost už má největší možný počet členů ($maximum).",
    "household_invite_member": "Tato osoba už je ve vaší domácnosti.",
    "household_too_many_invites": (
        "Vaše domácnost už má největší možný počet otevřených pozvánek ($maximum). "
        "Než vytvoříte další, některou zrušte."
    ),
    "household_invite_not_found": "Tato pozvánka už neexistuje.",
    "household_code_invalid": (
        "Tato pozvánka neplatí. Možná vypršela, už ji někdo použil nebo zrušil, nebo patří "
        "k jiné e-mailové adrese, než jakou máte u účtu."
    ),
    "household_alone": "V této domácnosti není nikdo jiný, takže není z čeho odejít.",
    "person_not_found": "Tato osoba už ve vaší domácnosti uložená není.",
    "people_full": "Uložit můžete nejvýš $maximum osob. Nejdřív někoho odeberte.",
    "person_born_invalid": "Zkontrolujte měsíc a rok narození. Zadává se jen u dětí do 18 let.",
    "person_changed": (
        "To, co je u této osoby uložené, mezitím změnil někdo jiný. Podívejte se na to "
        "a pak uložte znovu."
    ),
    "household_join_not_alone": "Už sdílíte domácnost. Než se připojíte k jiné, musíte z ní odejít.",
    "household_join_no_access": (
        "K této domácnosti se zatím nemůžete připojit: aspoň jeden z vás musí mít aktivní "
        "předplatné a všechny účty v ní musí být aktivní."
    ),
    "household_join_consent": (
        "Zatím se nemůžete připojit: všichni, kdo mají u těchto plánů uložené diety nebo "
        "alergie, včetně vás, musí nejdřív potvrdit aktuální souhlas."
    ),
    "household_join_too_big": (
        "Vaše lednice a zásoby spíže by dohromady přesáhly, co jedna domácnost může mít "
        "(nejvýš $fridge položek v lednici a $staples položek v zásobách spíže). Něco "
        "odeberte a zkuste to znovu."
    ),
    "household_member_consent_required": (
        "Účet $email nemá udělený souhlas s použitím typů stravy, alergií a "
        "surovin, kterým se vyhýbá. Souhlas lze udělit v Nastavení, nebo "
        "plánujte bez tohoto účtu."
    ),
    "household_avoid_too_long": (
        "Dohromady máte $count_given surovin, kterým se vyhnout, a jeden "
        "jídelníček jich pojme nejvýše $maximum. Některé odeberte z uloženého "
        "profilu nebo z tohoto jídelníčku."
    ),
    "plan_eaters_invalid": (
        "Někdo z vybraných strávníků není ve vaší domácnosti. Obnovte stránku "
        "a vyberte znovu."
    ),
    "person_diet_unknown": (
        "$name: zatím nikdo neuvedl, čemu se má tato osoba vyhnout. Doplňte to v "
        "Nastavení v části Domácnost, nebo plánujte bez ní."
    ),
    "person_consent_required": (
        "$name: co je u této osoby uložené, teď nejde použít, protože účet $email "
        "nemá udělený souhlas s použitím typů stravy a alergií. Souhlas lze udělit "
        "v Nastavení, nebo plánujte bez této osoby."
    ),
    "person_too_young": (
        "$name ještě nemá šest měsíců a pro tak malé dítě jídla neplánujeme. "
        "Zatím plánujte bez něj."
    ),
    "plan_not_found": "Jídelníček nenalezen",
    "plan_data_unreadable": "Uložená data jídelníčku se nepodařilo načíst.",
    "plan_shopping_confirmed": "Tento jídelníček je potvrzený, jeho nákup je ve společném seznamu.",
    "plan_data_inconsistent": (
        "Uložená data jídelníčku nejsou konzistentní, úprava byla zrušena."
    ),
    "plan_repeat_not_repeatable": (
        "Zopakovat lze jen jídelníček, ne jednotlivý recept z režimu Uvařit hned."
    ),
    "plan_repeat_health_data_removed": (
        "Z tohoto jídelníčku byly odstraněny typy stravy, alergie a suroviny, "
        "kterým se chcete vyhnout, takže ho nelze bezpečně zopakovat. Vytvořte "
        "místo toho nový jídelníček."
    ),
    "plan_repeat_unsafe_for_eaters": (
        "Jídlo „$meal“ může obsahovat něco, čemu se musí vyhnout někdo z těch, "
        "kdo ho teď budou jíst, proto tento jídelníček nelze zopakovat. "
        "Vytvořte místo toho nový jídelníček."
    ),
    "plan_repeat_unscreened_for_eaters": (
        "Tento jídelníček nevznikl s ohledem na alergii někoho, kdo ho teď bude "
        "jíst, a nelze ho na ni zkontrolovat, proto ho nelze zopakovat. "
        "Vytvořte místo toho nový jídelníček."
    ),
    "plan_repeat_unsafe_for_you": (
        "Jídlo „$meal“ nemusí vyhovovat alergiím nebo typům stravy, které jste "
        "přidali až po vytvoření jídelníčku, proto tento jídelníček nelze "
        "zopakovat. Vytvořte místo toho nový."
    ),
    "plan_repeat_not_for_a_baby": (
        "Pro miminko jde zkopírovat jen jídelníček s dětskou stravou. Vytvořte prosím nový, nebo miminko odškrtněte."
    ),
    "plan_repeat_unscreened_for_you": (
        "Až po vytvoření tohoto jídelníčku jste k alergiím přidali siřičitany. "
        "Na ty Mealbot recepty zkontrolovat neumí, proto jídelníček nelze "
        "zopakovat. Vytvořte místo toho nový."
    ),
    "plan_generation_failed": (
        "Vytvoření jídelníčku se nezdařilo. Zkuste to prosím znovu."
    ),
    "plan_regeneration_failed": (
        "Přegenerování jídelníčku se nezdařilo. Zkuste to prosím znovu."
    ),
    "plan_regenerate_confirmed": "Jídelníček už je potvrzený, takže se nic nezměnilo.",
    "plan_again_rate_limit": "To bylo hodně jídel najednou. Počkejte prosím minutu a zkuste to znovu.",
    "plan_changed_meanwhile": (
        "Jídelníček se mezitím změnil, takže se nic neuložilo. "
        "Než budete pokračovat, projděte si aktuální verzi."
    ),
    "proposal_not_screened": (
        "Od chvíle, kdy jsme tohle jídlo navrhli, se změnily alergie, diety, vynechané "
        "potraviny nebo věk lidí, pro které je jídelníček. Nechte si navrhnout jiné."
    ),
    "plan_meal_changed_meanwhile": (
        "Jídlo se mezitím změnilo, takže se vaše úprava neuložila. Váš text tu "
        "zůstal. Když ho uložíte znovu, nahradí novější verzi. Když úpravu "
        "zrušíte, novější verze zůstane."
    ),
    "plan_not_confirmed": "Jídelníček není potvrzený.",
    "plan_not_finished": "Jídelníček není dokončený.",
    "plan_finished": "Jídelníček je dokončený.",
    "plan_edit_finished": (
        "Dokončený jídelníček nelze upravit, nejprve ho znovu otevřete."
    ),
    "plan_unconfirm_finished": (
        "U dokončeného jídelníčku nelze zrušit potvrzení, nejprve ho znovu "
        "otevřete."
    ),
    "plan_uncook_first": "Před zrušením potvrzení odznačte všechna uvařená jídla.",
    "plan_meal_not_found": "Jídlo nenalezeno",
    "plan_meal_not_found_confirmed": "Jídlo v potvrzeném jídelníčku nenalezeno.",
    "plan_leftovers_not_cookbookable": (
        "Zbytky nelze uložit do kuchařky. Uložte místo nich původní jídlo."
    ),
    "plan_meal_cannot_move": (
        "Tohle jídlo nejde posunout. Buď už je uvařené, nebo jste z něj už snědli zbytky, "
        "nebo by byl jídelníček moc dlouhý."
    ),
    "plan_rest_not_cooked": "Nejdřív jídlo označte jako uvařené.",
    "plan_rest_reheated": "Jednou ohřáté jídlo snězte nebo vyhoďte, znovu ho neschovávejte.",
    "plan_rest_too_late": "V lednici už to bylo moc dlouho, do mrazáku to nedávejte.",
    "plan_day_full": "Do tohoto dne se už další jídlo nevejde.",
    "plan_meal_stays": "Toto jídlo už vyměnit nejde: je uvařené nebo z něj už někdo jedl, je v kuchařce, nebo jsou to zbytky.",
    "plan_leftovers_no_ingredients": (
        "Toto jídlo jsou zbytky z dřívějšího jídla a nemá vlastní suroviny. "
        "Upravte původní jídlo."
    ),
    "finish_fridge_changed": (
        "Lednice se mezitím změnila, takže se nic neupravilo. "
        "Před dokončením seznam zkontrolujte znovu."
    ),
    "finish_keep_best_before_only": (
        "O týden prodloužit jde jen potravina s datem minimální trvanlivosti."
    ),
    "recipe_generation_failed": "Vytvoření receptu se nezdařilo. Zkuste to prosím znovu.",
    "recipe_no_meals": "Umělá inteligence nevrátila žádná jídla. Zkuste to prosím znovu.",
    "missing_not_in_recipe": "Recept se mezitím změnil. Obnovte stránku a zkuste to znovu.",
    "missing_health_data_removed": (
        "Z tohoto jídelníčku byly odstraněny typy stravy, alergie a suroviny, "
        "kterým se chcete vyhnout, takže nejde bezpečně poradit, čím surovinu "
        "nahradit."
    ),
    "missing_failed": "Nepodařilo se zjistit, jak si poradit bez toho. Zkuste to prosím znovu.",
    # The count governs the case of "recept" AND of the pronoun after it, so
    # these are three whole sentences, not one sentence with a swapped ending:
    #   1  → recept   / ho odeberte
    #   2-4→ recepty  / je odeberte
    #   5+ → receptů  / je odeberte
    "plan_favorites_block_delete_one": (
        "Tento jídelníček obsahuje $count recept v kuchařce. Před smazáním "
        "jídelníčku ho odeberte z oblíbených."
    ),
    "plan_favorites_block_delete_few": (
        "Tento jídelníček obsahuje $count recepty v kuchařce. Před smazáním "
        "jídelníčku je odeberte z oblíbených."
    ),
    "plan_favorites_block_delete_other": (
        "Tento jídelníček obsahuje $count receptů v kuchařce. Před smazáním "
        "jídelníčku je odeberte z oblíbených."
    ),
    "plan_favorites_block_unconfirm_one": (
        "Tento jídelníček obsahuje $count recept v kuchařce. Před zrušením "
        "potvrzení ho odeberte z oblíbených."
    ),
    "plan_favorites_block_unconfirm_few": (
        "Tento jídelníček obsahuje $count recepty v kuchařce. Před zrušením "
        "potvrzení je odeberte z oblíbených."
    ),
    "plan_favorites_block_unconfirm_other": (
        "Tento jídelníček obsahuje $count receptů v kuchařce. Před zrušením "
        "potvrzení je odeberte z oblíbených."
    ),
    "user_registration_closed": (
        "Registrace je uzavřená. Jde o soukromou alfa verzi. O přístup si "
        "napište správci."
    ),
    "user_registration_daily_limit": (
        "Z vaší sítě dnes přišlo příliš mnoho pokusů o registraci. Zkuste to "
        "prosím znovu zítra."
    ),
    "user_registration_rate_limit": (
        "Z vaší sítě přišlo příliš mnoho pokusů o registraci. Počkejte prosím "
        "minutu a zkuste to znovu."
    ),
    "user_invite_invalid": "Tato pozvánka je neplatná nebo jí vypršela platnost.",
    "user_country_unsupported": "Nepodporovaná země. Vyberte prosím ze seznamu.",
    "user_terms_version_stale": (
        "Obchodní podmínky nebo zásady ochrany osobních údajů se mezitím znovu "
        "změnily. Přečtěte si prosím aktuální verzi."
    ),
    "billing_unavailable": "Platby nejsou k dispozici.",
    "billing_free_access": "Přístup teď máte zdarma, nic neplatíte. Načtěte stránku znovu.",
    "billing_annual_unavailable": "Roční předplatné není k dispozici.",
    "billing_checkout_failed": "Platbu se nepodařilo zahájit.",
    "billing_already_subscribed": "Předplatné už máte, proto jsme další nezačali.",
    "billing_household_covered": (
        "Někdo z vaší domácnosti už přístup má a platí i pro vás, takže není co platit."
    ),
    "billing_no_account": (
        "Zatím nemáte platební účet. Nejprve si zřiďte předplatné."
    ),
    "billing_portal_failed": "Správu plateb se nepodařilo otevřít.",
    "billing_trial_used": (
        "Váš účet nebo vaše domácnost už zkušební období měla. Předplatné si můžete aktivovat bez něj."
    ),
    "billing_trial_needs_card": "Zkušební období se změnilo. Načtěte stránku znovu.",
    "billing_trials_full": "Zkušební období si teď spouští příliš mnoho lidí. Zkuste to prosím zítra.",
    "billing_apple_subscribed": (
        "Předplatné už máte přes App Store, proto jsme další nezačali."
    ),
    "apple_purchase_invalid": "App Store tento nákup nepotvrdil.",
    "apple_unreachable": (
        "Nákup se nám teď nepodařilo ověřit u společnosti Apple. Pokud jste "
        "zaplatili, o nic nepřijdete. Zkuste to prosím za chvíli znovu."
    ),
    "apple_used_elsewhere": (
        "Toto předplatné z App Storu patří k jinému účtu Mealbotu. Můžete ho "
        "převést sem, druhý účet tím ale přístup ztratí."
    ),
    "apple_second_subscription": (
        "Tento účet už má jiné předplatné z App Storu, proto jsme toto nepřidali. "
        "Pokud platíte obě, jedno z nich zrušte ve svém účtu Apple."
    ),
    "billing_google_subscribed": (
        "Předplatné už máte přes Google Play, proto jsme další nezačali."
    ),
    "google_purchase_invalid": "Google Play tento nákup nepotvrdil.",
    "google_unreachable": (
        "Nákup se nám teď nepodařilo ověřit u společnosti Google. Pokud jste "
        "zaplatili, o nic nepřijdete. Zkuste to prosím za chvíli znovu."
    ),
    "google_used_elsewhere": (
        "Toto předplatné z Google Play patří k jinému účtu Mealbotu. Můžete ho "
        "převést sem, druhý účet tím ale přístup ztratí."
    ),
    "google_second_subscription": (
        "Tento účet už má jiné předplatné z Google Play, proto jsme toto nepřidali. "
        "Pokud platíte obě, jedno z nich zrušte v Google Play."
    ),
    "feedback_disabled": "Zpětnou vazbu teď nepřijímáme.",
    "feedback_paying_only": "Zpětnou vazbu teď mohou posílat jen předplatitelé.",
    "feedback_duplicate": "Tohle už jste nám poslali. Díky, máme to.",
    "feedback_too_many_open": (
        "Máte už několik otevřených hlášení. Počkejte prosím, než je "
        "zpracujeme, a teprve pak posílejte další."
    ),
    "feedback_too_short": (
        "Popište to prosím trochu podrobněji (alespoň $min_len znaků)."
    ),
    "feedback_no_letters": "Popište prosím problém slovy.",
    "feedback_low_variety": (
        "Tohle nevypadá jako skutečné hlášení. Popište prosím problém."
    ),
    "cookbook_recipe_not_found": "Recept v kuchařce nenalezen",
    # "položek" / "surovin" / "bajtů" are genitive plurals governed by "mnoho"
    # and by "maximum je" — they do NOT vary with the number, so these need no
    # plural forms even though they interpolate a count. The PDF-pages message
    # below is the opposite case: there the number governs the noun directly.
    "fridge_too_many_items": (
        "Příliš mnoho položek ($count_given); maximum je $maximum."
    ),
    "fridge_changed": (
        "Lednice se mezitím změnila, takže se vaše změna neuložila. "
        "Zkontrolujte prosím seznam a proveďte změnu znovu."
    ),
    "staples_changed": (
        "Zásoby spíže se mezitím změnily, takže se vaše změna neuložila. "
        "Zkontrolujte prosím seznam a proveďte změnu znovu."
    ),
    "pantry_too_many_staples": (
        "Příliš mnoho základních surovin ($count_given); maximum je $maximum."
    ),
    "upload_missing_content_type": (
        "Chybí hlavička Content-Type. Přijímáme: JPEG, PNG, PDF."
    ),
    "upload_bad_file_type": (
        "Neplatný typ souboru „$content_type“. Přijímáme: JPEG, PNG, PDF."
    ),
    "upload_file_too_large": (
        "Soubor je příliš velký ($size bajtů). Maximum je $maximum bajtů."
    ),
    "receipt_text_length": (
        "Text je prázdný nebo delší než $maximum znaků. Zkopírujte jen část s potravinami."
    ),
    "food_photo_needs_image": (
        "Fotka jídla musí být obrázek JPEG nebo PNG. PDF účtenku naskenujte "
        "jako účtenku."
    ),
    "receipt_pdf_unreadable": (
        "PDF se nepodařilo přečíst. Soubor může být poškozený nebo chráněný "
        "heslem."
    ),
    "receipt_pdf_no_text": (
        "Toto PDF neobsahuje čitelný text (nejspíš jde o sken). Vyfoťte prosím "
        "účtenku a nahrajte fotku."
    ),
    "receipt_pdf_timeout": (
        "Zpracování PDF s účtenkou trvalo příliš dlouho. Zkuste menší nebo "
        "jednodušší soubor."
    ),
    "llm_unavailable": (
        "Služba AI je dočasně nedostupná. Zkuste to prosím za pár minut znovu."
    ),
    "llm_scan_unavailable": (
        "Skenování je dočasně nedostupné. Zkuste to prosím za pár minut znovu."
    ),
    # Here the count DOES govern the noun: 1 strana / 2-4 strany / 5+ stran.
    "receipt_pdf_too_many_pages_one": "PDF má $count stranu, maximum je $maximum.",
    "receipt_pdf_too_many_pages_few": "PDF má $count strany, maximum je $maximum.",
    "receipt_pdf_too_many_pages_other": "PDF má $count stran, maximum je $maximum.",
}

ERROR_COPY: Final[dict[Locale, dict[str, str]]] = {"en": _EN, "cs": _CS}
