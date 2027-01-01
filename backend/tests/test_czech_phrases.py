"""Turns of phrase a Czech cookbook would not print (app/services/czech_phrases.py).
The sentences are cut from recorded recipes: the model wrote every one."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.recipe_wording import tidy_wording


def _tidied(step: str, name: str = "Večeře") -> PlannedMeal:
    meal = PlannedMeal(name=name, meal_type=MealType.HOT_DINNER, ingredients=[], steps=["Nakrájejte řízek.", step])
    tidy_wording([meal])
    return meal


@pytest.mark.parametrize(("written", "read"), [
    # How long: the lasting verb, and no "po dobu".
    ("Uvařte 200 g rýže v osolené vodě doměkka po dobu 18 minut.", "Vařte 200 g rýže v osolené vodě doměkka 18 minut."),
    ("Rozehřejte tuk a orestujte na něm cibuli dozlatova za 4 minuty.", "Rozehřejte tuk a restujte na něm cibuli dozlatova 4 minuty."),
    ("Opečte párky po dobu 3 minut z každé strany.", "Opékejte párky 3 minuty z každé strany."),
    ("Prohřejte po dobu dalších 3 minut.", "Prohřívejte další 3 minuty."),
    ("Opečte chleba dozlatova, celkem asi 6 minut.", "Opékejte chleba dozlatova, celkem asi 6 minut."),
    # Who is told.
    ("Oloupeme a nakrájíme 600 g brambor na kousky, vložte do hrnce.", "Oloupejte a nakrájejte 600 g brambor na kousky, vložte do hrnce."),
    ("Vaříte 10 minut a poté špagety scedíme.", "Vařte 10 minut a poté špagety sceďte."),
    # The name as the list has it.
    ("Orestujte cibule a mrkev.", "Orestujte cibuli a mrkev."),
    ("Přisypte červená paprika a duste.", "Přisypte červenou papriku a duste."),
    ("Přidejte brambory, červená paprika, kmín a sůl.", "Přidejte brambory, červenou papriku, kmín a sůl."),
    ("Přidejte 400 g hovězí zadní a zalijte vodou.", "Přidejte 400 g hovězího zadního a zalijte vodou."),
    ("Namočte 20 g sušené houby.", "Namočte 20 g sušených hub."),
    # The amount first.
    ("Přidejte utřený 2 stroužky česneku.", "Přidejte 2 utřené stroužky česneku."),
    ("Přidejte prolisovaný 1 stroužek česneku.", "Přidejte 1 prolisovaný stroužek česneku."),
    ("Přidejte nakrájenou 300 g červené papriky.", "Přidejte 300 g nakrájené červené papriky."),
    ("Přidejte nakrájené 750 g brambor.", "Přidejte 750 g nakrájených brambor."),
    ("Oloupejte 2 stroužky česneku a utřete ho.", "Oloupejte 2 stroužky česneku a utřete je."),
    # Butter goes on bread, and nobody salts with pepper.
    ("Namažte 160 g chleba pomocí 1,5 lžíce másla.", "Na 160 g chleba namažte 1,5 lžíce másla."),
    ("Opečte chléb a namažte jej pomocí 20 g másla.", "Opečte chléb a na něj namažte 1,5 lžíce másla."),
    ("Maso osolte 1 lžičkou soli a půl lžičkou mletého pepře.", "Maso osolte 1 lžičkou soli a opepřete půl lžičkou mletého pepře."),
    ("Pečte v předehřáté troubě na 180 °C 30 minut do zlatova.", "Pečte v troubě předehřáté na 180 °C 30 minut dozlatova."),
    ("Na rozpuštěném slunečnicovém oleji opékejte palačinky.", "Na rozehřátém slunečnicovém oleji opékejte palačinky."),
    ("Propláchněte 120 g jáhel horkou vodou, abyste zbavili hořkosti.", "Propláchněte 120 g jáhel horkou vodou, abyste je zbavili hořkosti."),
    ("Mažte 2,5 lžíce másla na chléb.", "Namažte 2,5 lžíce másla na chléb."),
    ("Odvažte 600 ml mléka a 200 g mouky.", "Odměřte 600 ml mléka a 200 g mouky."),
    ("Přilijte 1 plechovku (400 g) loupaných rajčat v plechovce, promíchejte.", "Přilijte 1 plechovku (400 g) loupaných rajčat, promíchejte."),
    ("Přidejte 1 plechovku tuňáka a nechte fazole v plechovce.", "Přidejte 1 plechovku tuňáka a nechte fazole v plechovce."),
    # "Dokud".
    ("Vařte, dokud brambory zcela změknou.", "Vařte, dokud brambory zcela nezměknou."),
    ("Opékejte 8 minut, dokud se maso zatáhne.", "Opékejte 8 minut, dokud se maso nezatáhne."),
    ("Vmíchejte sýr do kaše, dokud se nerozpustí.", "Vmíchejte sýr do kaše a míchejte, dokud se nerozpustí."),
    # Small words.
    ("Vařte rýži v 320 ml vody.", "Vařte rýži ve 320 ml vody."),
    ("Vařte nudle ve 1000 ml vody.", "Vařte nudle v 1000 ml vody."),
    ("Smíchejte těstoviny s 150 g smetany.", "Smíchejte těstoviny se 150 g smetany."),
    ("Rozpalte pánev s 2 lžícemi másla a přidejte smetanu s 3 stroužky česneku.", "Rozpalte pánev se 2 lžícemi másla a přidejte smetanu se 3 stroužky česneku."),
    ("Podávejte s 20 g sýra a s 5 plátky šunky.", "Podávejte s 20 g sýra a s 5 plátky šunky."),
    ("Podávejte s šunkou a s zelím.", "Podávejte se šunkou a se zelím."),
    # Salted once, with a spoon.
    ("Vařte těstoviny v osolené vodě s 1 lžičkou soli.", "Vařte těstoviny ve vodě s 1 lžičkou soli."),
    ("Vložte brambory do osolené vody s půl lžičkou soli.", "Vložte brambory do vody s půl lžičkou soli."),
    ("Osolte maso pomocí půl lžičky soli.", "Osolte maso půl lžičkou soli."),
    ("Vymažte pekáč pomocí 2 lžic másla.", "Vymažte pekáč 2 lžícemi másla."),
    # Eggs are fried.
    ("Vlijte vejce a za občasného míchání opékejte 5 minut.", "Vlijte vejce a za občasného míchání smažte 5 minut."),
    ("Na pánvi upečte 2 vejce jako volská oka.", "Na pánvi smažte 2 vejce jako volská oka."),
    # As the program or an English keyboard would have it.
    ("Přidejte 150.0 g mrkve.", "Přidejte 150 g mrkve."),
    ("Brambory sced'te.", "Brambory sceďte."),
    ("Uvařené brambory Sceďte.", "Uvařené brambory sceďte."),
])
def test_it_is_said_as_a_cookbook_would(written: str, read: str) -> None:
    assert _tidied(written).steps[1] == read


@pytest.mark.parametrize("written", [
    "Namažte každý plátek pomocí 60 g másla.",  # not 60 g on each
    "Osolte půl lžičkou soli a přidejte půl lžičky pepře.",
    "Na rozpuštěném másle a oleji opékejte cibuli.",
    "Pečte v předehřáté troubě 30 minut.",
    "Uvařte rýži doměkka a sceďte.",  # nothing says how long
    "Opečte steak a za 5 minut ho otočte.",  # what comes after five minutes is another act
    "Opečte maso, po 3 minutách otočte.",
    "Uvařte nebo ohřejte v horké vodě 10 minut.",  # the time is for both
    "Pokud používáte čerstvé nudle, vařte je 3 minuty.",
    "Duste, dokud je omáčka řídká.",
    "Vařte, dokud nezměknou.",
    "Podávejte kaši posypanou 30 g nasekaných ořechů.",
    "Podávejte teplé, posypané 30 g nasekaných ořechů.",  # the dish is strewn, not the nuts
    "Přidejte nadrobno nakrájenou 100 g cibule.",  # the adverb would stay behind
    "Přidejte oloupaná rajčata a 5 g bazalky.",
    "Vezměte si s sebou 2 rohlíky.",
    "Omáčku přilijte ve 2 dávkách.",
    "Povařte 5 minut.",
    "Z 1 kg brambor připravíte zhruba 4 porce.",  # nobody is told anything
    "Nádivku připravíme tak, že housky nakrájíme na kostičky.",  # one half would stay behind
    "Těsto se 10 minut hněte.",  # "se" of the verb, not "with"
    "Maso se 5 minut smaží na pánvi.",
    "Polévka se 8 minut vaří.",
    "Vařte brambory 20 minut a smažte 2 vejce jako volská oka.",
    "Vařte brambory a podávejte s volským okem.",
])
def test_the_rest_stays_as_written(written: str) -> None:
    assert _tidied(written).steps[1] == written


def test_a_slovak_sentence_gets_no_czech_verbs() -> None:
    written = "Jablká olúpeme, vykrojíme a nakrájame na plátky."
    assert _tidied(written).steps[1] == written


@pytest.mark.parametrize(("written", "read"), [
    ("Pečené kuřecí prsa s bramborem", "Pečená kuřecí prsa s bramborem"),
    ("Palačinky s švestkovým džemem", "Palačinky se švestkovým džemem"),
    ("vaječná omeleta s sýrem", "Vaječná omeleta se sýrem"),
    ("Míchaná vaječná snídaně s máslem", "Míchaná vejce s máslem"),
])
def test_the_name_of_a_dish_too(written: str, read: str) -> None:
    food = {"prsa": "kuřecí prsa", "džem": "švestkový džem", "sýr": "sýr", "máslo": "máslo"}
    assert _tidied(f"Přidejte {', '.join(food.values())}, brambory, vejce a palačinky.", name=written).name == read
