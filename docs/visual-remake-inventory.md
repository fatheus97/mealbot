# Klidný trh UX inventory (approved boards)

Companion to `docs/visual-remake-build.md`: what each approved board shows and the component specs the screen PRs build to. Read from the canvas on 2026-12-06; the canvas stays the source if they differ.

Source: claude.ai/artifact/FNaLgmcjChEx24mKzwBnzC, version 1796566888-4c7e, `project/Ux-*.dc.html` (read only).
Boards: Ux-Map, 21 `Ux-P-*` (390x844), 13 `Ux-D-*` (1440x900, flex-wrap, `min-height: 900px`).
EN variants exist only for: P-Today, P-New-CookNow, P-Result-Recipe, P-Fridge, D-Today, D-New, D-Draft, D-Login.
"Today" checks below were made against `frontend/src` at main 49411d8.

Ten approved new behaviours, used as tags in the table:
B1 drafts in plans list/calendar · B2 fridge units ks/ml/g · B3 saved shopping ticks · B4 optional onboarding prefs ·
B5 cook from cookbook · B6 "+" use-soon items · B7 one finish screen · B8 language in Settings · B9 draft shopping list ·
B10 per-meal calendar chips.

## 1. Navigation model

### Phone: top bar + 5-tab bottom bar
| Tab | Shows |
|---|---|
| Dnes | Running plan's day: day nav, 3 meal cards, "tomorrow" summary line. Meal opens Recipe, which opens Cook. With no plan, a big "Nové jídlo" (Map note). First run shows Welcome. |
| Plány | Section switch Jídelníčky / Kalendář / Kuchařka. Jídelníčky groups Probíhá / Návrh / Dokončené; per-card ⋯ menu: Opakovat, Přeplánovat, Dokončit, Smazat, Otevřít znovu. |
| + Nové (centre) | 36px green box icon. Form with mode switch Uvařit hned / Naplánovat, then Generuje se, then Result recipe or Draft. |
| Lednice | List by date (or name), pack groups, Naskenovat do lednice (the board says Naskenovat nákup; renamed to match the scan screen), add manually, ⋯ Začít nanovo. |
| Nákup | One list for all planned meals (Q86): what the uncooked meals of every confirmed, unfinished plan still need from today on, ticks shared by the household, Nakoupeno vše with Undo, then „Přidat je i do lednice?“ (and Přidat odškrtnuté do lednice while a line is ticked) opening the scan's review prefilled with the ticked lines; once they are in the fridge the Undo goes. Kopírovat / Sdílet. While a draft is open, the draft's own list (B9). |

- Top-level top bar: wordmark left, account icon right (Map note: running cook timers also sit right of the wordmark).
- Sub-screens: back chevron + title bar, no tab bar (Recipe, New, Generating, Results, FridgeItem, Scan, Finish, Settings, Household).
- Cook mode: own full-screen layout, no shell, only × leaves. Paywall: full-screen dialog with ×.
- The cookbook and calendar FABs are gone: both live under Plány.

### Desktop: three panels (left 240 / main / right 280)
| Panel | Holds |
|---|---|
| Left `aside "Navigace"` | Wordmark, primary "Nové jídlo", nav Dnes / Kalendář / Kuchařka, "Jídelníčky" plan list (Probíhá, Návrh ke schválení, Dokončeno), "Účet a nastavení" pinned bottom. |
| Main | Day plan + open recipe (Dnes), New form, Generating, Result recipe, Draft review, Calendar, Cookbook, Settings. |
| Right `aside "Lednice a nákup"` | Tabs "Lednice · 14" / "Nákup · 6", past-date notice, fridge rows, Naskenovat + manual add. While a draft is open the Nákup tab shows the draft's list (B9). |

- Cook mode and Scan open full screen (own header, × close). Paywall is a modal dialog over the shell with a scrim.
- Settings render in the main panel with their own section nav.

### How things are reached
| Target | Phone | Desktop |
|---|---|---|
| Cook mode | Recipe or Result recipe: "Začít vařit" | Today article, Result recipe, Cookbook article: "Začít vařit" |
| Settings | Account icon in top bar, opens a section index, then sub-screens (Household, Paywall drawn) | "Účet a nastavení" bottom-left, main panel with 9-section nav |
| Plan generation | "+ Nové" tab, then Naplánovat, Generuje se, Návrh, "Potvrdit jídelníček", then Dnes | "Nové jídlo" button, same chain in the main panel |
| Shopping list | Nákup tab, "Nákup" link on Dnes summary, "Nákup" button on Draft (B9) | Right-panel Nákup tab |
| Finish plan | Plány card ⋯ "Dokončit", Finish screen (B7) | not drawn |

## 2. Board table
| Board | Dev | Today's area | Main UI pieces | Ten |
|---|---|---|---|---|
| Ux-Map | both | n/a | Tab/panel map, two flow strips linking to phone boards | n/a |
| P-Today | P | MealPlanner, confirmed plan | Top bar; eyebrow "Týden od 3. 12. · 2. den ze 7"; H1 day; prev/next 44 icon btns; 3 meal cards (status Uvařeno / Na řadě); "Zítra: ..., nakoupit zbývá 6" line + Nákup link; tab bar | (silent: tomorrow line, "Na řadě") |
| P-Recipe | P | MealCard expanded | Back bar + "2. den ze 7"; meal tabs segmented (tick on cooked); recipe card: meta eyebrow, H1, leftover note, kcal chip (expand), Suroviny, Postup; footer Začít vařit / Uvařeno toggle / edit icon | n/a |
| P-Cook | P | CookMode | × ; "Krok 3 z 6"; timer pill; 4px progress; 26/40 step text with inline duration button; safe-temp note card (SZÚ); wake-lock line; "Suroviny" 52 outline; Zpět 60 outline / Další 60 primary | n/a |
| P-New-CookNow | P | CookNowForm | Mode segmented (links); Typ jídla 4-way; Počet osob stepper; "Kdo jí: Oba" dropdown; Použít z lednice chips + "+ Přidat"; stock-only switch; diet summary + Upravit (links to Household); "Další přání" expander; CTA "Vytvořit recept" | B6 (prefill from "spotřebovat brzy") |
| P-New-Plan | P | MealPlanner form | Mode switch; rows Začátek (date btn), Počet dní, Počet osob steppers, Kdo jí; "Jídla každý den" 4 toggles + "Po dnech jinak"; Spotřebovat přednostně chips; stock switch + diet line; Další přání; CTA "Vytvořit jídelníček · 21 jídel" | B6 |
| P-Generating | P | planner/cook-now loading | Back bar; eyebrow "Generuje se"; H1 26/32; static 4px bar; "Vaše zadání" dl card; "nothing debited until confirm" note; dashed prototype-only links (not product) | n/a |
| P-Result-Recipe | P | CookNow result | Back "Nový recept"; meta, H1; 3 outline btns Uložit (heart) / Upravit / Jiný recept; accent past-date notice; Suroviny "vše z lednice"; Postup; footer Začít vařit + Uvařeno + "nejde vrátit" note | (silent: Jiný recept, notice) |
| P-Result-Draft | P | unconfirmed plan (locks, Regenerate Unlocked, Confirm) | Back "Návrh jídelníčku"; eyebrow; H1; "Nákup" outline btn; lock-count bar + "Přegenerovat nezamčená"; day accordion: meal rows (eyebrow, name, meta, 44 lock; leftover row has no lock); collapsed day rows; footer note + "Potvrdit jídelníček" | B1 framing, B9 |
| P-Shopping | P | shopping list inside plan | Top bar; eyebrow "K jídelníčku ..."; H1; "V košíku 2 z 6"; 22px checkbox rows; "Odškrtnutí se neukládá"; pantry note + Upravit spíž; Kopírovat outline / Sdílet primary 48; tab bar | shows today's unsaved ticks; B3 will change it |
| P-Plans | P | PlanCatalog | Section switch; group labels; plan cards (active: surface + primary border); inline ⋯ menus, Smazat in accent | B1, B7 entry |
| P-Calendar | P | PlanCalendar (FAB modal) | Section switch; H1 month + Dnes + prev/next; list of day cards (today: primary border + ink "Dnes" tag); per-meal rows: type / name / status word | B10 (phone form) |
| P-Cookbook | P | CookbookModal (FAB) | Section switch; search input with icon; "8 receptů · podle typu jídla"; grouped rows (name, meta) + heart remove; row opens P-Recipe | B5 via P-Recipe |
| P-Fridge | P | Fridge section | Eyebrow count, H1, ⋯ popover "Začít nanovo"; sort segmented Podle data / Podle názvu; accent notice; rows with date line + tag (po datu / spotřebovat brzy) + qty; pack groups indented; footer Naskenovat do lednice + add 52; tab bar | B2 (qty in ks/ml) |
| P-FridgeItem | P | FridgeItemModal | Eyebrow "balení 2 ze 2"; Název; Množství + unit radio g/ml/ks; Datum btn + Odhad tag; "Datum z obalu?" Ne / Spotřebovat do / Min. trvanlivost + FoodKeeper note; Spotřebovat brzy switch; Odebrat (danger) / Uložit | B2, B6 note |
| P-Scan | P | ReceiptScanner | Source segmented Účtenka / Fotka potravin; Vyfotit / Vybrat soubor; "Našli jsme 5 položek"; rows name, date + soon tag, 70px qty input, unit, ×; opened-pack fraction radio; footer "Přidat další fotku" + "Přidat 5 položek" | B2 |
| P-Finish | P | Finish Plan + ExpiredReviewDialog | H1 "Co se stane"; 3 icon effect lines; "Něco po datu?" items with Nechat · +1 týden (dashed-disabled for use-by) / Vyhodili jsme; Přeskočit / Dokončit | B7 |
| P-Settings | P | SettingsPopup | Section index: Vaření a domácnost (Předvolby, Spíž, Domácnost, Zdravotní údaje), Účet a předplatné (Účet, Předplatné, Vaše data), Aplikace (Zpětná vazba, Jazyk aplikace); 58px rows with 1-line state; Odhlásit se 48 outline | B8 |
| P-Household | P | HouseholdSettings + HouseholdProfile | Members (30px round avatar); Pozvat + one-time code box + Kopírovat; open invite + Zrušit; diets / allergens toggle chips ("Všech 17 / 14"), avoid chips; consent line; Uložit; "Opustit domácnost" danger text | n/a |
| P-Paywall | P | PaywallModal | Dialog: eyebrow + ×; H1; 4 ticked perks; AI limit note; plan radio cards (Ročně tag "Ušetříte 40 %"); trial note; Začít zkušební verzi / Možná později; legal | n/a |
| P-Login | P | AuthBar login | cs/en switch; 28px wordmark; E-mail, Heslo (eye); forgot link; Přihlásit se; Požádat o přístup / Mám pozvánku; Vyzkoušet ukázku | (silent: Požádat o přístup) |
| P-Welcome | P | OnboardingModal + EmailVerificationBanner | Email-confirm card + Poslat znovu; "Čím začneme?"; recommended Scan card (primary border); Cook now card; "Nastavit předvolby" row; tab bar | B4 |
| D-Today | D | MealPlanner confirmed plan | Shell; day nav + meal tabs; recipe article (H1 34/40, Suroviny / Postup columns); Začít vařit / Uvařeno / Upravit recept / heart | B1 (left list) |
| D-New | D | MealPlanner + CookNowForm | H1 + mode radiogroup; 2-column form card (steppers, Jídla každý den, "Kdo bude jíst" checkboxes, use-up chips, switch, diet + Upravit, tastes / avoid inputs, cook-only note); CTA; right panel fridge rows with "+" 44 / added tick | B6, B1 |
| D-Generating | D | loading | Eyebrow, H1 34, static bar, "Zadání" dl card, dashed prototype box (not product) | n/a |
| D-Result-Recipe | D | CookNow result | Article; Uvařeno locks after click (primarySoft); Upravit only before cooked/saved; heart; Jiný recept right; status note | (silent: Jiný recept) |
| D-Draft | D | unconfirmed plan + its shopping list | Day × meal grid (cells min-h 62, lock 44, leftover dashed with "Ze zbytků"); lock count; Přegenerovat nezamčená (only if locked); Potvrdit; right panel Nákup · 13 for the draft + Kopírovat | B1, B9 |
| D-Cook | D | CookMode + FloatingTimers | Own header (× outline, eyebrow, 20/26 title, wake-lock note); step counter + bar; 34/48 step with inline timer btn; Suroviny card; safe-temp card (26px 700 value); footer inverted timer pills (Pozastavit / Zrušit), "Vlastní čas" input + Spustit; Zpět / Další / "Hotovo, označit jako uvařené" | n/a |
| D-Shopping | D | shopping list | Today main; right panel Nákup tab: eyebrow, pantry note, 20px checkbox rows, "Odškrtnutí se neukládá", Kopírovat | shows today's unsaved ticks |
| D-Calendar | D | PlanCalendar | Month nav + Dnes + legend; 7-col grid (1px line gaps, cells min-h 112, date pill, 24px meal chips); "Naplánované jídelníčky" rows with "Začátek <date>" btn + ink "Otevřít" | B10, B1 |
| D-Cookbook | D | CookbookModal | List column (search, groups by meal type, selectable rows, heart remove) + recipe article with Začít vařit / Odebrat z kuchařky | B5 |
| D-Scan | D | ReceiptScanner | Full screen; source segmented + "Naskenováno: ..."; dashed drop zone + Vyfotit kamerou / Vybrat soubor; review grid per scan (name input, qty + unit + "V lednici bude ...", date + Odhad + keeps line, soon checkbox, ×), dup warning, fraction row; sticky footer Začít nanovo / Zrušit / Přidat 6 položek | B2 (silent: drag-drop) |
| D-Settings | D | SettingsPopup + account / household / billing / data / feedback modals | 9-section radio nav (ink selected) + Odhlásit; panes Předvolby (inputs, choice cards, 6 switches, day-layout editor), Spíž, Domácnost, Zdravotní údaje, Účet, Předplatné, Vaše data, Zpětná vazba (form), Jazyk aplikace | B8 |
| D-Login | D | AuthBar login | Split: surface brand panel + form (max-w 380), lang toggle, 2 invite buttons, demo link | (Požádat o přístup) |
| D-Paywall | D | PaywallModal | Inert shell under scrim; dialog max-w 540, 2 plan cards min-h 104 | n/a |

## 3. Reusable components (light / dark tokens, from every board's `L` / `D`)

Tokens: bg #EFECE8 / #151413 · surface #F9F7F4 / #1E1D1B · line #D6D1CA / #36332F · lineStrong #1C1B1B / #EFECE8 ·
fg #1C1B1B / #EFECE8 · fgMuted #57534E / #ABA59D · primary #2F7D3B / #76C08A · onPrimary #FFFFFF / #0E1A11 ·
primarySoft #DDEBDD / #1F3324 · primaryText #24632F / #8FD3A1 · accentSoft #F3E2DB / #3A211A · accentText #8F3620 / #F4A58F ·
scrim rgba(28,27,27,.55) / rgba(0,0,0,.62). Radius 4 everywhere (switch 16, progress 2). Archivo 400/500/600/700.
Base text 15/22, letter-spacing .01em. All hit targets ≥ 44px. Icons: inline 24-viewBox stroke SVG, 1.6 to 2.2 stroke, round caps.
Czech copy uses a no-break space after single-letter prepositions (`nb()` helper on every board).

| Component | Spec |
|---|---|
| Section label (eyebrow) | 11/16, 600, uppercase, .12em, fgMuted. Context variant in primaryText (recipe meta, "Generuje se", "Návrh · 7 dní", "Doporučujeme"). |
| Headings | Phone H1 24/30 600 (22/28 Calendar/Finish, 26/31 recipe). Desktop H1 28/34 or 24/30; recipe title 34/40 -.01em; dialog 26/32. Card title 18/24 600. Meta 13/19 or 12/17 fgMuted. |
| Wordmark | "MEALBOT" 700 uppercase: 15px .16em (phone bar), 17px .14em (desktop), 28px .16em (phone login). |
| Phone top bar | 52px, border-bottom 1px line. Top-level: wordmark, pad 0 6 0 16, account 44x44 icon. Sub-screen: back 44x44 chevron + title 16px 600, optional right meta 13px fgMuted. |
| Phone tab bar | 68px, 5-col grid, border-top line, bg, pad 0 4 4. Item 56px: icon 20 in 24 box + 11/14 label; current fg 700 stroke 2, others fgMuted 500 stroke 1.6. "Nové": 36px primary box, onPrimary icon stroke 2.2, label fg. |
| Desktop shell | Left flex 1 0 240 border-right pad 18 16 gap 14; main flex 999 1 560 pad 24 36 32 gap 18; right flex 1 0 280 border-left. Nav item min-h 40 pad 0 10, current 600 + surface. Plan item pad 9 10, title 14/20 600, meta 13/18 (draft meta primaryText), current surface + 1px lineStrong. Account row min-h 44 border-top. "Nové jídlo" primary 44; when current, 2px fg outline offset 2. |
| Segmented control | Equal grid, gap 4, item 44px (right-panel tabs 40), 12px 600 .1em uppercase. Selected: fg fill, bg text. Unselected: transparent, 1px lineStrong. Used for section switch, mode switch, meal tabs, sort, scan source, lang toggle. |
| Choice button ("pick") | Same ink-fill selected look on every choice: meal types 44px 13px 500, unit radio 52 wide 14px 600, diet / allergen toggles 36px 13 to 14px, choice cards min-h 60 (label 14 600 + hint 13 in fgMuted, or bg when selected), plan cards min-h 68 / 104. |
| Soft chip (removable) | 36px, pad 0 2 0 12, primarySoft bg, 14px, × in 32x32. Add chip: 36px, 1px dashed lineStrong, "+ Přidat". |
| Tag / badge | Pad 0 6, 11/16 600. primarySoft + primaryText (spotřebovat brzy, Odhad, Ušetříte 40 %); accentSoft + accentText (po datu); fg + bg uppercase .12em ("Dnes"). Desktop scan "Odhad": 22px, 1px line, uppercase .08em fgMuted. |
| Primary button | primary bg, onPrimary, 600. Phone footer 52px 16px full width (cook 60px 17px); desktop 48px pad 0 22 to 26 15px; compact 44px 14px. |
| Secondary button | Transparent, 1px lineStrong, 600, same heights. Icon button 44x44 outline (prev/next, ⋯, lock) or borderless (×, back, remove). |
| Danger | accentText border + text (Odebrat, Smazat účet); menu item text in accentText. |
| Text link button | primaryText 600, 13 to 14px, padding for a 44px target; sometimes underline offset 3. |
| Switch | 52x32, radius 16, pad 3, knob 24. Off: transparent, lineStrong border, fg knob left. On: fg fill, bg knob right. |
| Checkbox row (shopping) | Box 22 phone (1.5px border) / 20 desktop; checked fg fill with bg tick; text fgMuted + line-through. Row min-h 50 / 44, border-bottom line. |
| Stepper row | Label 500; − / output (32 wide, 17px 600) / + as 44 outline buttons; row min-h 50 to 52, border-top line. |
| Index row (settings) | Min-h 58, border-top line, title 500 + 13/18 fgMuted one-line summary, chevron. |
| Card / panel | surface, 1px line, radius 4; pad 16 phone, 30 34 recipe article, 24 28 settings pane, 20 24 summary. Highlight variant: 1px primary border (active plan, next meal, today, recommended). |
| Meal card | Pad 13 14 13 16; eyebrow "LABEL · TIME" + right status (primaryText when next); name 18/24 600 (fgMuted when cooked); "Z lednice: ..." 13/19 fgMuted. Next = surface + primary border, others transparent + line. |
| Ingredient / step lists | Ingredient row: name, amount fgMuted right, pad 5 to 7, border-bottom line, 14/20. Step: "01" 700 primaryText width 22 to 26, text 15/22 to 23, gap 10 to 14. |
| Notices | Past-date: accentSoft, pad 10 12, 13/19, item names 600 accentText. Neutral note: surface + line border (pantry, safe temp). Success: primarySoft + primary border (invite code). Status: primarySoft box (subscription). |
| Progress bar | 4px, radius 2, line track, primary fill. Generating = static segment, never a percentage (board comment). |
| Overflow menu | `details`/`summary` 44x44 outline. Rows min-h 44, pad 0 14, 15px, icon + label. Plans: expands inline under the card. Fridge: popover 252px, surface, lineStrong border. |
| Inputs | 44px (login 48), 1px lineStrong, radius 4; surface bg on phone, bg / transparent on desktop; 16px font on phone (no iOS zoom). Label = eyebrow style or 13 to 15px 500. |
| Timers | Phone header pill and inline step duration: 44 to 48px, primarySoft bg, 1px primary, primaryText, tabular nums. Desktop running timer: 56px inverted (fg bg), clock 22px 700, Pozastavit outline in bg colour, Zrušit underlined. |
| Lock toggle | 44x44 outline. Phone locked = ink fill. Desktop locked = primarySoft + primary border + primaryText, cell border primary. Leftover: dashed lineStrong cell, no lock. |
| Calendar chip | 24px, 12/18, pad 0 6. Cooked: primarySoft + primaryText + tick. Planned: surface + line. Draft: transparent + 1px dashed fgMuted. Leftover icon prefix. Today cell outline lineStrong, date pill fg. |
| Dialog | Scrim over an inert shell; panel max-w 540, surface, 1px line, pad 28 32, gap 18. |

## 4. Not today's behaviour and not in the ten (silent new features)
| What | Boards | Note |
|---|---|---|
| "Jiný recept": regenerate a Cook-now result | P-Result-Recipe, D-Result-Recipe | No such action in CookNowForm today. |
| Meal type preselected by time of day | P-New-CookNow (script comment), D-New | No `getHours` in today's forms. |
| "Jídla každý den" as meal-type toggles instead of a count | P-New-Plan, D-New | Today: "Meals per day" count + optional per-day layout. CTA counts meals ("· 21 jídel"). |
| Form remembers last choice | Ux-Map note | Today's forms keep only cook-mode state in localStorage. |
| Dnes "Zítra: 3 jídla, 1 ze zbytků. Nakoupit zbývá 6 položek." | P-Today | "Remaining to buy" only makes sense once ticks are saved (B3). |
| "Na řadě" next-meal status | P-Today, P-Calendar | Derived from cooked flags; small. |
| Past-date summary banners ("...je po datu, do plánu/receptu nešel") | P-Fridge, P-Result-Recipe, D right panel, D-Result-Recipe | Today shows only a per-row "Past its date" badge. |
| Drag-and-drop upload | D-Scan | No drop handling in ReceiptScanner. |
| "Požádat o přístup" button | P-Login, D-Login | Today: closed-alpha text with a support email. Small if it is just a mailto. |
| Phone diet "Upravit" edits the saved profile | P-New-*, links to P-Household | Today the forms have a per-run DietarySelector next to EaterPicker. D-New expands inline (unclear which). |

Changes and inconsistencies to settle before building:
- Fridge sort drops "Qty": today Name / Qty / Date, boards only Date / Name.
- "Kdo jí": phone uses a single dropdown ("Oba"), desktop keeps per-person checkboxes (today's EaterPicker).
- Lock look differs: phone locked = ink fill, desktop locked = green soft.
- Invite code: P-Household shows today's long one-time token; D-Settings shows a short "R7KD 29QF".
- Member avatar: 30px round (phone) vs 36px square (desktop).
- Feedback sits as a Settings section; the bug-bubble widget is being built on feat/feedback-widget.
- Running timers in the phone header (Map note) are not drawn on any phone board.
- Not drawn on desktop: Finish (B7), fridge item edit, Welcome, plan actions (repeat / delete / finish / reopen menus).
- Not drawn on phone: per-scan grouping, duplicate warning and "V lednici bude ..." preview (today's scanner has them).
- B3: both Shopping boards still say "Odškrtnutí se neukládá" (today's behaviour), so the look PR keeps that line. B3 saves the ticks and drops it.
