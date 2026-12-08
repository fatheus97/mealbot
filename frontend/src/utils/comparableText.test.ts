import { describe, expect, it } from "vitest";
import { comparableText } from "./comparableText";

describe("comparableText", () => {
  it("is the same text whatever order the keys were set in, at any depth", () => {
    expect(comparableText({ a: 1, b: [2, 3] })).toBe(comparableText({ b: [2, 3], a: 1 }));
    expect(comparableText({ a: [{ x: 1, y: 2 }] })).toBe(comparableText({ a: [{ y: 2, x: 1 }] }));
  });

  it("tells values apart, top level and nested", () => {
    expect(comparableText({ a: 1 })).not.toBe(comparableText({ a: 2 }));
    expect(comparableText({ a: ["x"] })).not.toBe(comparableText({ a: ["y"] }));
    // A key-list replacer kept only `a` at every depth, so these compared equal.
    expect(comparableText({ a: [{ meal: "lunch" }] })).not.toBe(comparableText({ a: [{ meal: "dinner" }] }));
  });
});
