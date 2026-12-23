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
    "Baked Eggs with Spinach": "Zapečená vejce se špenátem",
    "Tomato Soup with Rice": "Rajčatová polévka s rýží",
    "Creamy Chicken Pasta with Spinach": "Krémové těstoviny s kuřetem a špenátem",
    "Cherry Tomatoes with Cheddar": "Cherry rajčata s čedarem",
    "Cheddar and Tomato Omelette": "Omeleta s čedarem a rajčaty",
    "Fried Rice with Egg and Spinach": "Smažená rýže s vejcem a špenátem",
    "Yogurt Marinated Chicken with Rice": "Kuře v jogurtové marinádě s rýží",
    "Hard-Boiled Egg with Tomatoes": "Vejce natvrdo s rajčaty",
    "Fried Eggs on Garlic Spinach": "Smažená vejce na česnekovém špenátu",
    "Pasta Salad with Chicken and Tomatoes": "Těstovinový salát s kuřetem a rajčaty",
    "Baked Rice with Tomatoes and Cheddar": "Rýže zapečená s rajčaty a čedarem",
    "Yogurt Dip with Tomatoes": "Jogurtový dip s rajčaty",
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
    "Wilt spinach in olive oil for 2 minutes and spread it in a small baking dish.":
        "Na olivovém oleji nechte 2 minuty zavadnout špenát a rozložte ho do malé zapékací misky.",
    "Crack the eggs on top, sprinkle with grated cheddar and bake for 12 minutes, until the yolks are firm.":
        "Navrch rozklepněte vejce, posypte strouhaným čedarem a pečte 12 minut, až žloutky ztuhnou.",
    "Soften chopped onion and garlic in olive oil for 5 minutes.":
        "Nakrájenou cibuli a česnek opékejte 5 minut na olivovém oleji, až změknou.",
    "Add tomatoes and 600 ml of water, simmer for 15 minutes and blend.":
        "Přidejte rajčata a 600 ml vody, 15 minut povařte a rozmixujte.",
    "Stir in the rice and season with salt and pepper.": "Vmíchejte rýži, osolte a opepřete.",
    "Dice the chicken and fry it in olive oil for 8 minutes, until cooked through.":
        "Kuře nakrájejte na kostky a 8 minut opékejte na olivovém oleji, až je propečené.",
    "Add garlic and spinach and cook for 2 more minutes.":
        "Přidejte česnek a špenát a opékejte ještě 2 minuty.",
    "Take the pan off the heat, stir in the yogurt and toss with the pasta.":
        "Pánev odstavte, vmíchejte jogurt a promíchejte s těstovinami.",
    "Halve the tomatoes and serve them with cubes of cheddar.":
        "Rajčata rozpulte a podávejte s kostkami čedaru.",
    "Top with halved tomatoes and grated cheddar and fold in half.":
        "Navrch dejte rozpůlená rajčata a strouhaný čedar a omeletu přeložte napůl.",
    "Fry chopped onion in olive oil for 3 minutes, then add spinach and let it wilt.":
        "Nakrájenou cibuli 3 minuty opékejte na olivovém oleji, pak přidejte špenát a nechte ho zavadnout.",
    "Pour in the beaten eggs and stir until they set.":
        "Vlijte rozšlehaná vejce a míchejte, dokud neztuhnou.",
    "Mix in the rice and season with salt and pepper.": "Přimíchejte rýži, osolte a opepřete.",
    "Mix yogurt, lemon juice, crushed garlic and a pinch of salt, coat the chicken in it and leave it in the fridge for 30 minutes.":
        "Smíchejte jogurt, citronovou šťávu, prolisovaný česnek a špetku soli, obalte v tom kuře "
        "a dejte ho na 30 minut do lednice.",
    "Place the chicken in an oiled baking dish and bake for 25 minutes, until cooked through.":
        "Kuře dejte do pekáče vymazaného olejem a pečte 25 minut, až je propečené.",
    "Boil the egg for 10 minutes, peel it and serve it with halved tomatoes.":
        "Vejce vařte 10 minut, oloupejte a podávejte s rozpůlenými rajčaty.",
    "Wilt spinach with garlic in olive oil for 3 minutes and move it to a plate.":
        "Špenát s česnekem nechte 3 minuty zavadnout na olivovém oleji a přendejte ho na talíř.",
    "Serve them on the spinach.": "Podávejte je na špenátu.",
    "Mix the yogurt with lemon juice, salt and pepper.":
        "Jogurt smíchejte s citronovou šťávou, solí a pepřem.",
    "Combine the pasta, chicken and halved tomatoes with the dressing.":
        "Těstoviny, kuře a rozpůlená rajčata promíchejte se zálivkou.",
    "Soften chopped onion in olive oil for 5 minutes, add halved tomatoes and cook for 5 more minutes.":
        "Nakrájenou cibuli opékejte 5 minut na olivovém oleji, přidejte rozpůlená rajčata "
        "a duste dalších 5 minut.",
    "Mix with the rice in a baking dish, top with grated cheddar and bake at 200°C for 15 minutes.":
        "V zapékací míse promíchejte s rýží, posypte strouhaným čedarem a pečte 15 minut na 200 °C.",
    "Mix the yogurt with crushed garlic, lemon juice and salt and serve it with the tomatoes.":
        "Jogurt smíchejte s prolisovaným česnekem, citronovou šťávou a solí a podávejte s rajčaty.",
    "Serve Greek yogurt chilled as an afternoon snack.":
        "Řecký jogurt podávejte vychlazený jako odpolední svačinu.",
    # LLMClient._MOCK_MEALS_FOR_EVERYBODY
    "apples": "jablka",
    "cinnamon": "skořice",
    "red lentils": "červená čočka",
    "chickpeas": "cizrna",
    "potatoes": "brambory",
    "white beans": "bílé fazole",
    "pears": "hrušky",
    "Rice Porridge with Apples": "Rýžová kaše s jablky",
    "Lentil Soup with Tomatoes": "Čočková polévka s rajčaty",
    "Chickpeas with Spinach and Rice": "Cizrna se špenátem a rýží",
    "Baked Apple with Cinnamon": "Pečené jablko se skořicí",
    "Fried Potatoes with Spinach and Tomatoes": "Opékané brambory se špenátem a rajčaty",
    "Rice Salad with Chickpeas and Lemon": "Rýžový salát s cizrnou a citronem",
    "Baked Potatoes with White Beans": "Pečené brambory s bílými fazolemi",
    "Tomatoes with White Bean Dip": "Rajčata s fazolovou pomazánkou",
    "Warm Rice with Pears and Cinnamon": "Teplá rýže s hruškami a skořicí",
    "Potato Soup with Spinach": "Bramborová polévka se špenátem",
    "Tomato and Lentil Stew with Rice": "Dušená čočka s rajčaty a rýží",
    "Roasted Chickpeas": "Pečená cizrna",
    "Cook the rice in 400 ml of water with a pinch of salt over low heat for 25 minutes until creamy.":
        "Rýži vařte ve 400 ml vody se špetkou soli na mírném ohni 25 minut, dokud nebude krémová.",
    "Grate the apples, stir them in and sprinkle with cinnamon.":
        "Vmíchejte nastrouhaná jablka a posypte skořicí.",
    "Fry the chopped onion and garlic in olive oil for 4 minutes.":
        "Nakrájenou cibuli a česnek opékejte 4 minuty na olivovém oleji.",
    "Add the lentils, halved tomatoes and 500 ml of water and simmer for 20 minutes.":
        "Přidejte čočku, půlky rajčat a 500 ml vody a vařte 20 minut.",
    "Season with salt and pepper and blend half of the soup.":
        "Osolte, opepřete a polovinu polévky rozmixujte.",
    "Cook the rice until tender.":
        "Rýži uvařte doměkka.",
    "Fry the chopped onion and garlic in olive oil, then add the drained chickpeas for 5 minutes.":
        "Nakrájenou cibuli a česnek opečte na olivovém oleji a na 5 minut přidejte scezenou cizrnu.",
    "Stir in the spinach until it wilts, season with salt and serve with the rice.":
        "Vmíchejte špenát, nechte ho zavadnout, osolte a podávejte s rýží.",
    "Core the apple, fill it with cinnamon and bake at 180 °C for 20 minutes.":
        "Jablko zbavte jádřince, vysypte skořicí a pečte 20 minut na 180 °C.",
    "Fry the diced potatoes in olive oil over medium heat for 15 minutes until golden.":
        "Brambory nakrájené na kostky opékejte na olivovém oleji na středním ohni 15 minut dozlatova.",
    "Add the tomatoes and spinach for 3 minutes and season with salt.":
        "Na 3 minuty přidejte rajčata a špenát a osolte.",
    "Cook the rice and let it cool.":
        "Rýži uvařte a nechte vychladnout.",
    "Mix it with the drained chickpeas and halved tomatoes.":
        "Smíchejte ji se scezenou cizrnou a půlkami rajčat.",
    "Dress with lemon juice, olive oil and salt.":
        "Zakápněte citronovou šťávou a olivovým olejem a osolte.",
    "Toss the potato wedges in half of the olive oil and salt and bake at 200 °C for 25 minutes.":
        "Měsíčky brambor promíchejte s půlkou oleje a solí a pečte 25 minut na 200 °C.",
    "Add the drained beans, tomatoes, garlic and the rest of the oil and bake for 12 more minutes.":
        "Přidejte scezené fazole, rajčata, česnek a zbytek oleje a pečte dalších 12 minut.",
    "Blend the drained beans with garlic, lemon juice, olive oil and salt and serve with the tomatoes.":
        "Scezené fazole rozmixujte s česnekem, citronovou šťávou, olivovým olejem a solí a podávejte s rajčaty.",
    "Cook the rice until soft.":
        "Rýži uvařte doměkka.",
    "Simmer the sliced pears with 50 ml of water and cinnamon for 5 minutes and spoon them over the rice.":
        "Hrušky nakrájené na plátky poduste 5 minut s 50 ml vody a skořicí a dejte je na rýži.",
    "Fry the chopped onion in olive oil for 4 minutes.":
        "Nakrájenou cibuli opékejte 4 minuty na olivovém oleji.",
    "Add the diced potatoes, garlic and 600 ml of water and cook for 18 minutes.":
        "Přidejte brambory na kostky, česnek a 600 ml vody a vařte 18 minut.",
    "Stir in the spinach, season with salt and mash a few of the potatoes to thicken it.":
        "Vmíchejte špenát, osolte a pár brambor rozmačkejte, aby polévka zhoustla.",
    "Cook the rice.":
        "Uvařte rýži.",
    "Fry the chopped onion and garlic in olive oil, add the lentils, tomatoes and 300 ml of water.":
        "Nakrájenou cibuli a česnek opečte na olivovém oleji, přidejte čočku, rajčata a 300 ml vody.",
    "Simmer for 18 minutes, season with salt and pepper and serve with the rice.":
        "Duste 18 minut, osolte, opepřete a podávejte s rýží.",
    "Pat the drained chickpeas dry, toss them in olive oil and salt and roast at 200 °C for 30 minutes.":
        "Scezenou cizrnu osušte, promíchejte s olivovým olejem a solí a pečte 30 minut na 200 °C.",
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
