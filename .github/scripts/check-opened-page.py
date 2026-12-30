"""The times on /cs/jak-dlouho-vydrzi-po-otevreni are FoodKeeper's own.

The page is static HTML in frontend/, the figures are backend/data, and no test
suite sees both, so a typo ("5 až 7 dní" for "3 až 4 dny") would go live. Each
row names its FoodKeeper products in data-fk. Run from the repository root.
"""

import json
import re
import sys

PAGE = "frontend/cs/jak-dlouho-vydrzi-po-otevreni.html"
FOODKEEPER = "backend/data/storage/foodkeeper_en_v128.json"
ROW = re.compile(r'<tr data-fk="([\d ]+)"><th scope="row">([^<]+)</th><td>([^<]+)</td></tr>')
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


def source() -> dict[str, str]:
    """FoodKeeper's time in the fridge once opened, in Czech, by product id."""
    with open(FOODKEEPER, encoding="utf-8") as handle:
        sheets = json.load(handle)["sheets"]
    products = next(sheet["data"] for sheet in sheets if sheet["name"] == "Product")
    times = {}
    for cells in products:
        product = {key: value for cell in cells for key, value in cell.items()}
        low, high, unit = (product.get(f"Refrigerate_After_Opening_{part}") for part in ("Min", "Max", "Metric"))
        if low and high and unit in UNITS:
            times[str(int(product["ID"]))] = czech(low, high, unit)
    return times


def main() -> int:
    with open(PAGE, encoding="utf-8") as handle:
        html = handle.read()
    rows = ROW.findall(html)
    # A row the pattern cannot read would be skipped in silence.
    if not rows or len(rows) != html.count("<td"):
        print(f"::error::{PAGE}: read {len(rows)} rows of {html.count('<td')}")
        return 1
    times = source()
    wrong = [
        f"{name.strip()}: the page says {shown!r}, FoodKeeper {product} {times.get(product)!r}"
        for products, name, shown in rows
        for product in products.split()
        if times.get(product) != shown
    ]
    for line in wrong:
        print(f"::error::{line}")
    print(f"{len(rows)} rows, {len(wrong)} wrong")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
