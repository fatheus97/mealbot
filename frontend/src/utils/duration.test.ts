import { describe, expect, it } from "vitest";
import { formatDuration } from "./duration";

describe("formatDuration", () => {
  it("shows plain minutes below an hour", () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(45)).toBe("45 min");
    expect(formatDuration(59)).toBe("59 min");
  });

  it("switches to hours at 60 and above", () => {
    expect(formatDuration(60)).toBe("1 h");
    expect(formatDuration(480)).toBe("8 h");
  });

  it("keeps a non-zero remainder in minutes", () => {
    expect(formatDuration(90)).toBe("1 h 30 min");
    expect(formatDuration(135)).toBe("2 h 15 min");
  });
});
