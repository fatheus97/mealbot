import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { usePreferencesStore } from "../store/usePreferencesStore";
import type { DietaryProfile, HouseholdMember, HouseholdPerson } from "../types";
import { toggled } from "../utils/dietDraft";
import { monthsOld } from "../utils/personAge";
import { useHousehold } from "./useServerState";

/** Somebody the household cooks for: a member with an account, or a saved
 *  person without one (docs/who-we-cook-for.md). */
export interface Eater {
  /** What this device remembers them by: "m1" for a member, "p3" for a person. */
  key: string;
  id: number;
  isPerson: boolean;
  isYou: boolean;
  /** A member's address, a person's name. */
  name: string;
  /** What is saved about them; null too where the server may not use it. */
  profile: DietaryProfile | null;
  /** Whole months of a child, null for a grown-up. */
  months: number | null;
  /** Why the server refuses to cook for them now: it needs your consent or
   *  another member's, or nobody has said what they must avoid. */
  stops: "yours" | "others" | "unknown" | null;
  ticked: boolean;
}

/** Solid food starts at about six months; the server refuses anybody younger. */
export const isTooYoung = (e: Eater) => e.months !== null && e.months < 6;
export const isBaby = (e: Eater) => e.months !== null && e.months < 12;
export const isSmallChild = (e: Eater) => e.months !== null && e.months >= 12 && e.months < 60;

export interface EaterChoice {
  /** Everybody you can cook for. Empty while that is only you, or while
   *  households are off: then nothing is picked, and your saved profile does
   *  not apply. */
  all: Eater[];
  toggle: (eater: Eater) => void;
  /** What the request says. A missing list means everybody, the server's own
   *  default, so whoever joins mid-session is not silently left out. */
  request: { eaters?: number[]; people?: number[] };
  /** Somebody ticked needs your consent, which the form's consent box gives
   *  (Generate refuses you without it). */
  youNeedConsent: boolean;
  /** Your saved profile while you cook only for yourself, where it does not
   *  apply: only what the form says does. Null otherwise, and without a current
   *  consent (the server then sends none of it). */
  unusedProfile: DietaryProfile | null;
  /** How many portions the people ticked come to. */
  portions: number;
  /** Which people that is, for headCount. Empty while it is every member and
   *  nobody without an account. */
  who: string;
}

const ofMember = (m: HouseholdMember, userId: number | null) => ({
  key: `m${m.id}`,
  id: m.id,
  isPerson: false,
  isYou: m.id === userId,
  name: m.email,
  profile: m.profile,
  months: null,
  stops: m.needs_consent ? (m.id === userId ? ("yours" as const) : ("others" as const)) : null,
});

const ofPerson = (p: HouseholdPerson) => ({
  key: `p${p.id}`,
  id: p.id,
  isPerson: true,
  isYou: false,
  name: p.name,
  profile: p.diet,
  months: p.born === null ? null : monthsOld(p.born, new Date()),
  stops: p.diet_hidden
    ? p.diet_yours ? ("yours" as const) : ("others" as const)
    : p.diet === null ? ("unknown" as const) : null,
});

/** A baby eats a few spoons of the others' food, a child up to six half a
 *  portion. Our starting estimate, not a figure from a source. */
const portionOf = ({ months }: Eater) => (months === null || months >= 84 ? 1 : months < 12 ? 0 : 0.5);

/** Who a plan or a Cook Now recipe is cooked for, for the form that sends it.
 *
 *  The device remembers whom you unticked, never whom you ticked: a lost memory
 *  and a new person both mean everybody. A baby under a year is the other way
 *  round, because one baby turns the whole plan into baby food: it is ticked by
 *  hand each time, until its first birthday. */
export function useEaterChoice(): EaterChoice {
  const { userId, householdsEnabled } = useAuth();
  const { data: household } = useHousehold(userId, householdsEnabled);
  const { leftOut, toggleLeftOut } = usePreferencesStore();
  const [babies, setBabies] = useState<string[]>([]);

  const members = (household?.members ?? []).map((m) => ofMember(m, userId));
  const people = (household?.people ?? []).map(ofPerson);
  const together = members.length + people.length > 1 ? [...members, ...people] : [];
  const picked = together.map((one) => {
    const eater = { ...one, ticked: false };
    return { ...eater, ticked: isBaby(eater) ? !isTooYoung(eater) && babies.includes(one.key) : !leftOut.includes(one.key) };
  });
  // Whoever was left ticked may be gone since. Cooking for nobody would be
  // checked against nobody's allergies.
  const all = picked.some((e) => e.ticked) ? picked : picked.map((e) => ({ ...e, ticked: !isBaby(e) }));

  const ticked = all.filter((e) => e.ticked);
  const idsOf = (isPerson: boolean) => ticked.filter((e) => e.isPerson === isPerson).map((e) => e.id);
  const eaters = idsOf(false);
  const everyMember = eaters.length === members.length;
  const everyPerson = all.every((e) => !e.isPerson || (e.ticked && !isBaby(e)));
  return {
    all,
    toggle: (eater) => (isBaby(eater) ? setBabies((was) => toggled(was, eater.key)) : toggleLeftOut(eater.key)),
    request: all.length === 0 ? {} : {
      ...(!everyMember && { eaters }),
      // With no list the server leaves a baby's age aside: it was never chosen.
      ...((!everyPerson || eaters.length === 0) && { people: idsOf(true) }),
    },
    youNeedConsent: ticked.some((e) => e.stops === "yours"),
    unusedProfile: all.length === 0 ? (household?.members[0]?.profile ?? null) : null,
    portions: Math.min(10, Math.max(1, Math.ceil(ticked.reduce((sum, e) => sum + portionOf(e), 0)))),
    who: people.length === 0 && everyMember ? "" : ticked.map((e) => e.key).join(),
  };
}

/** How many people to cook for: what the ticks come to, or the number somebody
 *  set by hand (`count`) while it is still about the same people (`countFor`). */
export function headCount(choice: EaterChoice, count: number, countFor: string | null): number {
  return choice.all.length === 0 || countFor === choice.who ? count : choice.portions;
}
