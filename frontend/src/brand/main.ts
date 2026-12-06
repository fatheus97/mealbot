import "@fontsource-variable/archivo";
import "./brand.css";
import { adFormatsText, applyTheme, fillTokenText, renderSwatches, renderTypeScale, type BrandTheme } from "./render";

const root = document.documentElement;
const toggle = document.getElementById("theme-toggle");

function show(theme: BrandTheme): void {
  applyTheme(root, theme);
  toggle?.setAttribute("aria-pressed", String(theme === "dark"));
}

const swatchesLight = document.getElementById("swatches-light");
const swatchesDark = document.getElementById("swatches-dark");
const typeScale = document.getElementById("type-scale");
const adFormats = document.getElementById("ad-formats");
if (swatchesLight) renderSwatches(swatchesLight, "light");
if (swatchesDark) renderSwatches(swatchesDark, "dark");
if (typeScale) renderTypeScale(typeScale);
if (adFormats) adFormats.textContent = adFormatsText();
fillTokenText(document);

show(window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
toggle?.addEventListener("click", () => show(root.dataset.theme === "dark" ? "light" : "dark"));
