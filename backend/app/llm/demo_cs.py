"""The demo's fridge and recipes in Czech, keyed by their English text.

The quantities, times and slots live once, in ``LLMClient._MOCK_MEAL_TEMPLATES``
and ``demo_user._FRIDGE_SEED``; this is only the wording, so the two languages
cannot cook different food. A text missing here is a KeyError, and the tests
walk every template.
"""
from typing import Any, Final

CS: Final[dict[str, str]] = {
    # Fridge and ingredients
    "chicken breast": "kuřecí prsa",
    "eggs": "vejce",
    "pasta": "těstoviny",
    "rice": "rýže",
    "olive oil": "olivový olej",
    "cherry tomatoes": "cherry rajčata",
    "baby spinach": "baby špenát",
    "onions": "cibule",
    "garlic": "česnek",
    "cheddar cheese": "čedar",
    "greek yogurt": "řecký jogurt",
    "lemons": "citrony",
    # Slots
    "Breakfast": "Snídaně",
    "Lunch": "Oběd",
    "Dinner": "Večeře",
    "Snack": "Svačina",
    # Dishes
    "Omelette with Greek Yogurt": "Omeleta s řeckým jogurtem",
    "Garlic Chicken with Spinach Rice": "Kuře na česneku se špenátovou rýží",
    "Cherry Tomato Pasta": "Těstoviny s cherry rajčaty",
    "Greek Yogurt with Lemon": "Řecký jogurt s citronem",
    "Scrambled Eggs with Cheddar": "Míchaná vejce s čedarem",
    "Spinach and Tomato Chicken Salad": "Špenátový salát s kuřetem a rajčaty",
    "Baked Chicken with Onion and Rice": "Pečené kuře s cibulí a rýží",
    "Cheddar Slices": "Plátky čedaru",
    "Eggs with Greek Yogurt": "Vejce s řeckým jogurtem",
    "Cheesy Pasta with Spinach": "Sýrové těstoviny se špenátem",
    "Lemon Chicken with Cherry Tomatoes": "Kuře na citronu s cherry rajčaty",
    "Chilled Greek Yogurt": "Vychlazený řecký jogurt",
    # Steps
    "Whisk eggs and season with salt and pepper.": "Vejce rozšlehejte, osolte a opepřete.",
    "Cook in a non-stick pan over medium heat until set.":
        "Smažte na nepřilnavé pánvi na středním ohni, dokud neztuhnou.",
    "Serve with Greek yogurt and a squeeze of lemon.":
        "Podávejte s řeckým jogurtem a pár kapkami citronu.",
    "Cook rice according to package instructions.": "Rýži uvařte podle návodu na obalu.",
    "Season chicken with garlic and a pinch of salt.": "Kuře potřete česnekem a špetkou soli.",
    "Sear chicken in olive oil for 6 minutes per side until golden.":
        "Opékejte ho na olivovém oleji 6 minut z každé strany dozlatova.",
    "Wilt spinach in the same pan for 2 minutes.":
        "Na stejné pánvi nechte 2 minuty zavadnout špenát.",
    "Serve chicken over spinach rice.": "Kuře podávejte na rýži se špenátem.",
    "Boil pasta in salted water until al dente.": "Těstoviny uvařte v osolené vodě na skus.",
    "Halve cherry tomatoes and sauté with garlic in olive oil for 5 minutes.":
        "Rajčata rozpulte a 5 minut opékejte s česnekem na olivovém oleji.",
    "Toss pasta with the tomato sauce.": "Těstoviny promíchejte s rajčatovou omáčkou.",
    "Finish with grated cheddar cheese.": "Nakonec posypte strouhaným čedarem.",
    "Drizzle lemon juice over Greek yogurt and enjoy.":
        "Řecký jogurt zakápněte citronovou šťávou a podávejte.",
    "Beat eggs with salt and pepper.": "Vejce rozšlehejte se solí a pepřem.",
    "Cook in olive oil over low heat, stirring gently.":
        "Za stálého míchání je smažte na olivovém oleji na mírném ohni.",
    "Fold in cheddar cheese just before serving.": "Těsně před podáváním vmíchejte čedar.",
    "Grill or pan-fry chicken breast until cooked through, then slice.":
        "Kuřecí prsa opečte na grilu nebo na pánvi, až jsou propečená, a nakrájejte je na plátky.",
    "Combine spinach, halved cherry tomatoes, and sliced chicken.":
        "Smíchejte špenát, rozpůlená rajčata a nakrájené kuře.",
    "Dress with olive oil and lemon juice.": "Zalijte olivovým olejem a citronovou šťávou.",
    "Preheat oven to 200°C.": "Troubu předehřejte na 200 °C.",
    "Slice onions and spread in a baking dish with olive oil and garlic.":
        "Cibuli nakrájejte a rozložte do pekáče s olivovým olejem a česnekem.",
    "Place chicken on top, season, and bake for 25 minutes.":
        "Navrch položte kuře, osolte, opepřete a pečte 25 minut.",
    "Serve with steamed rice.": "Podávejte s dušenou rýží.",
    "Slice cheddar and serve as a snack.": "Čedar nakrájejte a podávejte jako svačinu.",
    "Fry eggs in olive oil over medium heat.": "Vejce usmažte na olivovém oleji na středním ohni.",
    "Serve with a side of Greek yogurt.": "Podávejte s řeckým jogurtem.",
    "Boil pasta in salted water.": "Těstoviny uvařte v osolené vodě.",
    "Sauté garlic in olive oil, add spinach and wilt for 2 minutes.":
        "Na olivovém oleji orestujte česnek, přidejte špenát a nechte ho 2 minuty zavadnout.",
    "Toss pasta with spinach and stir in cheddar until melted.":
        "Těstoviny promíchejte se špenátem a s čedarem, až se rozpustí.",
    "Marinate chicken in lemon juice, olive oil, and garlic for 10 minutes.":
        "Kuře naložte na 10 minut do citronové šťávy, olivového oleje a česneku.",
    "Sear in a hot pan for 6 minutes per side.":
        "Opékejte ho na rozpálené pánvi 6 minut z každé strany.",
    "Add halved cherry tomatoes and cook 3 more minutes.":
        "Přidejte rozpůlená rajčata a opékejte ještě 3 minuty.",
    "Serve with remaining lemon wedges.": "Podávejte se zbylým citronem.",
    "Serve Greek yogurt chilled as an afternoon snack.":
        "Řecký jogurt podávejte vychlazený jako odpolední svačinu.",
}


def meal_in_czech(meal: dict[str, Any]) -> dict[str, Any]:
    """One mock meal in Czech, ``name_en`` filled in as a real answer has it."""
    return {
        **meal,
        "name": CS[meal["name"]],
        "meal_type_label": CS[meal["meal_type_label"]],
        "ingredients": [{**i, "name": CS[i["name"]], "name_en": i["name"]} for i in meal["ingredients"]],
        "steps": [CS[step] for step in meal["steps"]],
    }
