import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { setMobileViewport } from "../../test/media";
import { BarChart, type Bar } from "./BarChart";

const days = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ label: `day ${i + 1}`, value: (i + 1) * 100 }));
const bar = (container: HTMLElement, label: string) => container.querySelector<HTMLElement>(`[data-bar="${label}"]`)!;

beforeEach(() => setMobileViewport(false));

describe("BarChart", () => {
  it("says so when there is nothing to show", () => {
    render(<BarChart data={[{ label: "Mon", value: 0 }]} title="Calls" />);
    expect(screen.getByText("Nothing in this period")).toBeInTheDocument();
  });

  it("writes every number down, with an axis, before anybody points at it", () => {
    const { container } = render(<BarChart data={[{ label: "Mon", value: 1900 }, { label: "Tue", value: 400 }, { label: "Wed", value: 0 }]} title="Tokens" />);
    expect(bar(container, "Mon")).toHaveTextContent("1,9k");
    expect(bar(container, "Tue")).toHaveTextContent("400");
    expect(bar(container, "Wed").textContent).toBe("Wed");
    for (const tick of ["2k", "1k"]) expect(screen.getByText(tick)).toBeInTheDocument();
  });

  it("numbers the highest bar where the bars are too thin for all, and lists the rest", () => {
    setMobileViewport(true);
    const { container } = render(<BarChart data={days(30)} title="Tokens" />);
    expect(bar(container, "day 30")).toHaveTextContent("3k");
    expect(bar(container, "day 29").textContent).toBe("");
    expect(within(screen.getByRole("table")).getByText("2 900")).toBeInTheDocument();
  });

  it("repeats a bar in full when it is pointed at or tapped", () => {
    const { container } = render(<BarChart data={[{ label: "Mon", value: 1234, note: "3 calls" }]} title="Tokens" />);
    expect(screen.queryByTestId("bar-tip")).not.toBeInTheDocument();
    fireEvent.click(bar(container, "Mon"));
    expect(screen.getByTestId("bar-tip")).toHaveTextContent("1 234 Mon3 calls");
  });

  it("names the parts of a stacked bar and lists each of them", () => {
    const parts = [{ name: "Fixed", value: 30, color: "red" }, { name: "AI", value: 5, color: "blue" }];
    render(<BarChart data={[{ label: "Dec", value: 35, parts }]} title="Crowns" />);
    expect(screen.getAllByText("Fixed")).toHaveLength(2);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["Dec", "30", "5", "35"]);
  });
});
