# Rows of the Norwegian food table

Foods that Ciqual 2025 does not have, or only as another kind: parsley root above all, which stood in more Czech recipes without a full figure than any other food and which the American table lacks too. Each is used because a line of `../aliases.csv` names it (`mvt:<food id>`).

Source: [Matvaretabellen 2026](https://www.matvaretabellen.no). Norwegian Food Safety Authority. The data is under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0) (https://www.matvaretabellen.no/en/api/). The figures are copied unchanged from the page of each food, read on 31 December 2026:

| id | page |
|---|---|
| 01.270 | https://www.matvaretabellen.no/en/cheese-halloumi/ |
| 01.294 | https://www.matvaretabellen.no/en/cream-substitute-vegetable-fat-oat-13/ |
| 03.014 | https://www.matvaretabellen.no/en/lamb-leg-for-roast-raw/ |
| 03.044 | https://www.matvaretabellen.no/en/rabbit-raw/ |
| 03.213 | https://www.matvaretabellen.no/en/lamb-tenderloin-raw/ |
| 05.111 | https://www.matvaretabellen.no/en/cake-sponge-plain/ |
| 05.385 | https://www.matvaretabellen.no/en/flatbread-soft-wheat/ |
| 05.426 | https://www.matvaretabellen.no/en/flour-gluten-free-schar/ |
| 05.492 | https://www.matvaretabellen.no/en/rolls-white-gluten-free-industrially-made/ |
| 06.051 | https://www.matvaretabellen.no/en/parsley-root-norwegian-raw/ |
| 06.127 | https://www.matvaretabellen.no/en/mushroom-shiitake-raw/ |
| 06.515 | https://www.matvaretabellen.no/en/lingonberries-cowberries-raw/ |
| 06.600 | https://www.matvaretabellen.no/en/melon-cantaloupe-raw/ |
| 06.765 | https://www.matvaretabellen.no/en/cranberries-raw/ |
| 06.815 | https://www.matvaretabellen.no/en/lingonberry-cowberry-jam/ |
| 09.015 | https://www.matvaretabellen.no/en/syrup/ |
| 09.179 | https://www.matvaretabellen.no/en/agave-syrup/ |
| 10.177 | https://www.matvaretabellen.no/en/chili-sauce-sweet/ |

Nothing is recalculated. The table counts the way a European packet does: carbohydrate is sugar and starch without fibre, protein is nitrogen times 6.25 for these foods (5.70 for the wheat of the flatbread), and energy follows Regulation 1169/2011 with 4, 4, 9, 2 and 7 kcal for a gram of protein, carbohydrate, fat, fibre and alcohol ([about the data](https://www.mattilsynet.no/en/food-and-beverages/matvaretabellen/about-the-data-in-the-norwegian-food-composition-table)). `backend/tests/test_nutrition_reference.py` works the energy out again from the other columns.

A new food is a line here, typed from its page, with its page in the list above. The table is renewed every January.
