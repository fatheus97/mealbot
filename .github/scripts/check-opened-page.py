"""The times on our pages about how long food keeps are FoodKeeper's own.

The pages are static HTML in frontend/, the figures are backend/data, and no test
suite sees both, so a typo ("5 až 7 dní" for "3 až 4 dny") would go live. Each
row names its FoodKeeper products in data-fk. Run from the repository root.
"""

import json
import re
import sys

#: Of each page, FoodKeeper's fields behind its columns of times. The first one a product has counts:
#: DOP is from the date of purchase.
PAGES = {
    "frontend/cs/jak-dlouho-vydrzi-po-otevreni.html": [("Refrigerate_After_Opening",)],
    "frontend/cs/jak-dlouho-vydrzi-v-lednici.html": [("Refrigerate", "DOP_Refrigerate"), ("Freeze", "DOP_Freeze")],
}
FOODKEEPER = "backend/data/storage/foodkeeper_en_v128.json"
ROW = re.compile(r'<tr data-fk="([\d ]+)"><th scope="row">([^<]+)</th>((?:<td>[^<]+</td>)+)</tr>')
# one, two to four, five and more
UNITS = {
    "Days": ("den", "dny", "dní"),
    "Weeks": ("týden", "týdny", "týdnů"),
    "Months": ("měsíc", "měsíce", "měsíců"),
    "Years": ("rok", "roky", "let"),
}


def czech(low: float, high: float, unit: str) -> str:
    form = UNITS[unit][0 if high == 1 else 1 if high < 5 else 2]
    return f"{high:g} {form}" if low == high else f"{low:g} až {high:g} {form}"


def source(fields: tuple[str, ...]) -> dict[str, str]:
    """FoodKeeper's times of one kind, in Czech, by product id."""
    with open(FOODKEEPER, encoding="utf-8") as handle:
        sheets = json.load(handle)["sheets"]
    products = next(sheet["data"] for sheet in sheets if sheet["name"] == "Product")
    times = {}
    for cells in products:
        product = {key: value for cell in cells for key, value in cell.items()}
        for field in reversed(fields):
            low, high, unit = (product.get(f"{field}_{part}") for part in ("Min", "Max", "Metric"))
            if low and high and unit in UNITS:
                times[str(int(product["ID"]))] = czech(low, high, unit)
            elif unit == "Not Recommended":
                times[str(int(product["ID"]))] = "nemrazit"
    return times


def check(page: str, columns: list[tuple[str, ...]]) -> int:
    with open(page, encoding="utf-8") as handle:
        html = handle.read()
    rows = ROW.findall(html)
    shown = [(products, name, re.findall(r"<td>([^<]+)</td>", cells)) for products, name, cells in rows]
    # A row the pattern cannot read would be skipped in silence.
    if not rows or len(rows) * len(columns) != html.count("<td") or any(len(times) != len(columns) for _, _, times in shown):
        print(f"::error::{page}: read {len(rows)} rows of {html.count('<td')} times")
        return 1
    wrong = [
        f"{name.strip()}: the page says {time!r}, FoodKeeper {product} {times.get(product)!r}"
        for column, times in enumerate(map(source, columns))
        for products, name, cells in shown
        for product, time in ((product, cells[column]) for product in products.split())
        if times.get(product) != time
    ]
    for line in wrong:
        print(f"::error::{page}: {line}")
    print(f"{page}: {len(rows)} rows, {len(wrong)} wrong")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(max(check(page, columns) for page, columns in PAGES.items()))
