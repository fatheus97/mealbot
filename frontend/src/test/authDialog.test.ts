/// <reference types="node" />
// The sign-in dialog is written out in four static pages. These hold each copy
// to the two things a newcomer gets stuck without: the password rules before
// the first try, and a way to a new password.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN_PASSWORD_LENGTH } from "../landing/authApi";

const page = (file: string) =>
  new DOMParser().parseFromString(readFileSync(resolve(process.cwd(), file), "utf8"), "text/html");

describe.each([
  ["index.html", `At least ${MIN_PASSWORD_LENGTH} characters, with an upper-case letter, a lower-case letter and a digit.`, "Forgot your password?"],
  ["cs/index.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/lednice.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/spotrebovat.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/jak-dlouho-vydrzi-po-otevreni.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/jak-dlouho-vydrzi-v-lednici.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/kolik-ryze-testovin-a-masa-na-osobu.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/kolik-vazi-cibule-mrkev-a-vejce.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
  ["cs/bezlepkovy-jidelnicek.html", `Aspoň ${MIN_PASSWORD_LENGTH} znaků, velké i malé písmeno a číslice.`, "Zapomněli jste heslo?"],
])("the dialog on %s", (file, rules, forgot) => {
  it("says what the password needs, next to the field", () => {
    const doc = page(file);
    const input = doc.querySelector("#auth-register-form #auth-new-password")!;
    const hint = doc.getElementById(input.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent?.trim()).toBe(rules);
    expect(hint?.closest("form")?.id).toBe("auth-register-form");
  });

  it("leads someone who forgot it to the reset, from the login form", () => {
    const link = page(file).querySelector<HTMLAnchorElement>('#auth-form a[href="/app?forgot=1"]');
    expect(link?.textContent?.trim()).toBe(forgot);
  });
});
