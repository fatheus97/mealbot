import { afterEach, describe, expect, it } from "vitest";
import {
  buildContext,
  clip,
  describeElement,
  FEEDBACK_PRIVATE_ATTR,
  installErrorCapture,
  lastErrors,
  nearestHeading,
  resetErrorCapture,
  screenOf,
  selectorOf,
  visibleLabel,
} from "./context";

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

afterEach(() => {
  document.body.innerHTML = "";
  resetErrorCapture();
});

describe("describeElement", () => {
  it("names a button by its text", () => {
    mount(`<button id="lock">Lock</button>`);
    expect(describeElement(document.getElementById("lock")!)).toEqual({
      tag: "button",
      description: 'button "Lock"',
      selector: "#lock",
    });
  });

  it("never reads what was typed into a field, only its label", () => {
    // The privacy policy promises this: a typed allergy or e-mail must not
    // ride along with a report just because the user pointed at the field.
    mount(`<label for="q">Quantity</label><input id="q" placeholder="e.g. 2">`);
    const input = document.getElementById("q") as HTMLInputElement;
    input.value = "peanut allergy, me@example.com";
    const d = describeElement(input);
    expect(d.description).toBe('field "Quantity"');
    expect(JSON.stringify(d)).not.toContain("peanut");
    expect(visibleLabel(input)).toBe("Quantity");
  });

  it("falls back to the placeholder, never the value", () => {
    mount(`<input id="n" placeholder="Search recipes">`);
    const input = document.getElementById("n") as HTMLInputElement;
    input.value = "secret";
    expect(describeElement(input).description).toBe('field "Search recipes"');
  });

  it("reads a password field as dots", () => {
    mount(`<label>Password <input id="p" type="password"></label>`);
    const input = document.getElementById("p") as HTMLInputElement;
    input.value = "hunter2";
    expect(describeElement(input).description).toBe('field "•••"');
  });

  it("never reads typed text from inside a picked section either", () => {
    // React keeps a controlled textarea's child text equal to what was typed,
    // so a plain textContent of the section would read the notes (#676 review).
    mount(`<section id="s"><h3>Notes</h3><textarea>peanut allergy</textarea>
      <div contenteditable="true">me@example.com</div><select><option>Vegan</option></select></section>`);
    const d = describeElement(document.getElementById("s")!);
    expect(d.description).toContain("Notes");
    expect(d.description).not.toMatch(/peanut|example|Vegan/);
  });

  it("never reads other people's data, picked directly or inside a section", () => {
    mount(`<section id="s"><h3>Who is eating</h3>
      <ul id="m" ${FEEDBACK_PRIVATE_ATTR} aria-label="Members"><li id="b">partner@example.cz</li></ul>
      <div ${FEEDBACK_PRIVATE_ATTR}>Allergies: peanuts</div></section>`);
    const section = describeElement(document.getElementById("s")!);
    expect(section.description).toContain("Who is eating");
    expect(section.description).not.toMatch(/partner|peanut/);
    expect(describeElement(document.getElementById("b")!).description).toBe("list item");
    expect(describeElement(document.getElementById("m")!).description).toBe("ul");
    expect(visibleLabel(document.getElementById("b")!)).toBe("");
    // A marker for the picture, not a name worth a selector step.
    expect(selectorOf(document.querySelector("#s > div")!)).toBe("#s > div");
  });

  it("leaves a select's options out of its wrapping label", () => {
    mount(`<label id="l">Diet <select id="s"><option>Vegan</option></select></label>`);
    expect(describeElement(document.getElementById("s")!).description).toBe('dropdown "Diet"');
  });
});

describe("selectorOf", () => {
  it("stops at the nearest id", () => {
    mount(`<section id="plan"><div><ul><li>a</li><li><b>b</b></li></ul></div></section>`);
    const b = document.querySelector("b")!;
    expect(selectorOf(b)).toBe("#plan > div > ul > li:nth-of-type(2) > b");
  });

  it("keeps at most five levels", () => {
    mount(`<div><div><div><div><div><div><i>x</i></div></div></div></div></div></div>`);
    expect(selectorOf(document.querySelector("i")!).split(" > ")).toHaveLength(5);
  });
});

describe("nearestHeading", () => {
  it("takes the last heading before the element in its section", () => {
    mount(`<section><h2>Fridge</h2><p>x</p><h2>Shopping list</h2><button id="b">Add</button></section>`);
    expect(nearestHeading(document.getElementById("b")!)).toBe("Shopping list");
  });

  it("names the dialog when there is no heading", () => {
    mount(`<div role="dialog" aria-label="Settings"><button id="b">Save</button></div>`);
    expect(nearestHeading(document.getElementById("b")!)).toBe("Settings");
  });
});

describe("screenOf", () => {
  it("adds the open dialog's name to the path", () => {
    mount(`<div role="dialog" aria-label="Settings"><button id="b">Save</button></div>`);
    expect(screenOf(document.getElementById("b"), "/app")).toBe("/app › Settings");
    expect(screenOf(null, "/app")).toBe("/app");
  });
});

describe("error capture", () => {
  it("keeps only the last five, each cut to 280 characters", () => {
    installErrorCapture();
    installErrorCapture(); // a second install must not double every error
    for (let i = 1; i <= 7; i++) {
      window.dispatchEvent(new ErrorEvent("error", { message: `boom ${i}` }));
    }
    expect(lastErrors()).toEqual(["boom 3", "boom 4", "boom 5", "boom 6", "boom 7"]);

    window.dispatchEvent(new ErrorEvent("error", { message: "x".repeat(500) }));
    expect(lastErrors().at(-1)).toHaveLength(280);
  });

  it("drops query strings and fragments from URLs in an error", () => {
    // A reset link or a payment session id in an error message must not ride
    // along into the report and the ticket (#674 review).
    installErrorCapture();
    window.dispatchEvent(new ErrorEvent("error", {
      message: "Failed to load https://trymealbot.com/reset?token=abc123#x at /app (see http://x.io/a?b=c)",
    }));
    window.dispatchEvent(new ErrorEvent("error", { message: "POST /api/auth/reset?token=t0k 404, ratio 1/2?" }));
    window.dispatchEvent(new ErrorEvent("error", { message: "/app?a=t0k'/join#t0k'" }));
    expect(lastErrors()).toEqual([
      "Failed to load https://trymealbot.com/reset at /app (see http://x.io/a)",
      "POST /api/auth/reset 404, ratio 1/2?",
      "/app'/join'",
    ]);
  });
});

describe("buildContext", () => {
  it("describes the pick and the window", () => {
    mount(`<h1>Plan</h1><button id="b">Regenerate</button>`);
    const ctx = buildContext(
      { element: document.getElementById("b"), area: { x: 1, y: 2, width: 3, height: 4 } },
      "cs",
    );
    expect(ctx).toMatchObject({
      heading: "Plan",
      element: { tag: "button", description: 'button "Regenerate"' },
      area: { x: 1, y: 2, width: 3, height: 4 },
      language: "cs",
      errors: [],
    });
    expect(ctx.viewport_width).toBeGreaterThan(0);
  });

  it("is a plain window report without a pick", () => {
    expect(buildContext(null, "en")).toMatchObject({ heading: null, element: null, area: null });
  });
});

it("clip folds whitespace and never adds an ellipsis", () => {
  expect(clip("  a \n\n b  ", 10)).toBe("a b");
  expect(clip("abcdef", 3)).toBe("abc");
});
