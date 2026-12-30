# USDA rows

Foods that Ciqual 2025 does not have and people cook with: capers, kimchi, salsa, sriracha, nut butters, edamame and others. Each is used because a line of `../aliases.csv` names it (`usda:<fdc_id>`).

Source: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central, 2019. fdc.nal.usda.gov. The values are from SR Legacy, the release of April 2018, which is its last one. FoodData Central is in the public domain (CC0 1.0), and the USDA asks to be named as the source. A food can be looked up at `https://fdc.nal.usda.gov/food-details/<fdc_id>/nutrients`.

## What is recalculated

The American figures do not mean the same as the ones on a European packet and in Ciqual, so `app/scripts/usda_rows.py` recalculates them. Per 100 g:

| figure | the USDA | here |
|---|---|---|
| protein | nitrogen times a factor of the food's own, 5.18 for almonds | nitrogen times 6.25; as the USDA has it where it names no factor (sauces, dressings, wonton wrappers, wheat gluten) |
| carbohydrate | what is left of the weight, fibre included | without fibre, and without what the protein gained |
| energy | factors of the food's own | 4 kcal a gram of protein and carbohydrate, 9 of fat, 2 of fibre, 7 of alcohol (kJ: 17, 17, 37, 8, 29) |

`usda_kcal`, `usda_protein`, `usda_carbohydrate` and `protein_factor` are the values a row was made from. `backend/tests/test_usda_rows.py` calculates every row again from them and compares the energy with the American one.

A food without a value for fibre cannot be recalculated and gets no row (tempeh, coconut milk, soba).

## Rebuilding foods.csv

After a new `usda:` line in `../aliases.csv`, with the SR Legacy CSV files unpacked in a folder (`https://fdc.nal.usda.gov/download-datasets`), run in the backend container:

    python -m app.scripts.usda_rows <folder>

Nothing in this repository downloads the files or reads them at runtime.
