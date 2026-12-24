import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import { extractErrorDetail } from "./httpError";

afterEach(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE }));

function res(status: number, body: unknown, { json = true } = {}): Response {
  return {
    status,
    json: () => (json ? Promise.resolve(body) : Promise.reject(new SyntaxError("not JSON"))),
  } as unknown as Response;
}

describe("extractErrorDetail", () => {
  it("has a sentence of its own, in the app's language, for a server that is restarting", async () => {
    useLocaleStore.setState({ locale: "cs" });
    expect(await extractErrorDetail(res(502, null, { json: false }))).toBe(
      "Něco se u\u00a0nás pokazilo. Zkuste to prosím za chvíli znovu. (502)",
    );
  });

  // Written in English in the code, a fallback stays English in the Czech app.
  // The admin panel is English for good and has its own helper.
  it.each(["../api.ts", "../hooks/useServerState.ts"])("gets no fallback in English from %s", (file) => {
    const source = readFileSync(resolve(import.meta.dirname, file), "utf8");
    expect(source.match(/extractErrorDetail\(res, ["'`].*/g) ?? []).toEqual([]);
    expect(source).toContain("extractErrorDetail(res)");
  });

  it("returns a string detail as-is", async () => {
    const out = await extractErrorDetail(res(409, { detail: "Not enough chicken." }), "fb");
    expect(out).toBe("Not enough chicken.");
  });

  it("reads user_detail out of a structured detail", async () => {
    const out = await extractErrorDetail(
      res(429, { detail: { user_detail: "You have used your €2.00.", code: "usage_cap_reached" } }),
      "fb",
    );
    expect(out).toBe("You have used your €2.00.");
  });

  it("falls back for a Pydantic list detail", async () => {
    // Pins the BEHAVIOUR (field errors never reach the user), not the
    // Array.isArray guard — an array has no `user_detail` either way, so the
    // guard is defensive and no test can distinguish it. See httpError.ts.
    const out = await extractErrorDetail(res(422, { detail: [{ msg: "field required" }] }), "fb");
    expect(out).toBe("fb (422)");
    expect(out).not.toMatch(/field required/);
  });

  it("falls back on a non-JSON body", async () => {
    // nginx/Caddy error pages and proxy timeouts are HTML, not JSON.
    const out = await extractErrorDetail(res(502, null, { json: false }), "fb");
    expect(out).toBe("fb (502)");
  });

  it("falls back when detail is absent", async () => {
    const out = await extractErrorDetail(res(500, {}), "fb");
    expect(out).toBe("fb (500)");
  });

  it("falls back on an empty user_detail rather than showing a blank error", async () => {
    const out = await extractErrorDetail(res(429, { detail: { user_detail: "" } }), "fb");
    expect(out).toBe("fb (429)");
  });

  describe("fieldErrors (admin opt-in)", () => {
    // The admin panel is the one caller whose reader typed the bad value, so a
    // Pydantic field message is the actionable half. This option is what let the
    // duplicate `adminErrorDetail` in api.ts collapse into this module.
    it("renders the first Pydantic message when opted in", async () => {
      const out = await extractErrorDetail(
        res(422, { detail: [{ msg: "value is not a valid email address" }] }),
        "Could not create the user",
        { fieldErrors: true },
      );
      expect(out).toBe("value is not a valid email address");
    });

    it("stays off by default, so app users never see field errors", async () => {
      // The pairing that matters: identical body, opposite outcome. Without this
      // the option could default to true and every test above would still pass.
      const body = { detail: [{ msg: "value is not a valid email address" }] };
      expect(await extractErrorDetail(res(422, body), "fb")).toBe("fb (422)");
      expect(await extractErrorDetail(res(422, body), "fb", { fieldErrors: false })).toBe(
        "fb (422)",
      );
    });

    it("falls back when the list carries no usable msg", async () => {
      const out = await extractErrorDetail(res(422, { detail: [{ loc: ["body"] }] }), "fb", {
        fieldErrors: true,
      });
      expect(out).toBe("fb (422)");
    });

    it("still prefers a string detail over the list branch", async () => {
      const out = await extractErrorDetail(res(409, { detail: "Already accepted." }), "fb", {
        fieldErrors: true,
      });
      expect(out).toBe("Already accepted.");
    });
  });
});
