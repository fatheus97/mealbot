// Shared by landingCs.test.ts (/cs), adLandings.test.ts (the Czech ad
// landings) and weeklyPlanPage.test.ts: the claims no Czech marketing page may
// make.
/** Czech compound CLAIMS, mirroring FORBIDDEN_PHRASES in landingBody.test.ts.
 *  Compound, never bare words — a bare "bezpečn" would false-positive on the
 *  legitimate "bezpečnostní položka" ("safety field") the copy uses on purpose. */
export const FORBIDDEN_CS: RegExp[] = [
  /bezpečné?\s+pro\s+(vaši|jakoukoli|vaše)/i,
  /bez\s+alergenů/i,
  /hypoalergenn/i,
  /klinicky\s+(ověřen|testován|schválen)/i,
  /doporučeno\s+lékař/i,
  /lékařsky\s+schválen/i,
  /\bzaručujeme\b/i,
  /\bgarantujeme\b/i,
  /\b(léčí|vyléčí|předchází nemocem)\b/i,
  // Kontrolují se jen zadané alergeny, a siřičitany nikdy.
  /kontrol\S*\s+(na|proti)\s+14/i,
];
