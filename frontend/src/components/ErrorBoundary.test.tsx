import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { stubLocationReload } from "../test/location";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ErrorBoundary } from "./ErrorBoundary";
import { useLocaleStore } from "../store/useLocaleStore";

function ThrowingChild(): never {
  throw new TypeError("cannot read jan@novak.cz of undefined");
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  stubLocationReload();
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  // Suppress React error boundary console output in test
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  useLocaleStore.setState({ locale: "en" });
});

describe("ErrorBoundary", () => {
  it("tells the server the kind and place of the crash, never its message", () => {
    render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/crash-report");
    expect(init?.credentials).toBe("omit");
    const body = JSON.parse(String(init?.body)) as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(["at", "error", "screen"]);
    expect(body.error).toBe("TypeError");
    expect(body.at).toMatch(/^[\w.-]+:\d+:\d+$/);
    expect(String(init?.body)).not.toContain("novak");
  });

  it("stays on the crash screen when the report cannot be sent", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });

  it("speaks the language the app is in", () => {
    useLocaleStore.setState({ locale: "cs" });
    render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Něco se pokazilo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Načíst znovu" })).toBeInTheDocument();
  });

  it("renders children when no error", () => {
    render(
      <ErrorBoundary>
        <p>All good</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText("All good")).toBeInTheDocument();
  });

  it("renders fallback UI when child throws", () => {
    render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument();
  });

  it("renders custom fallback when provided", () => {
    render(
      <ErrorBoundary fallback={<p>Custom fallback</p>}>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Custom fallback")).toBeInTheDocument();
  });

  it("reload button calls location.reload", async () => {
    const user = userEvent.setup();
    render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );
    await user.click(screen.getByRole("button", { name: /reload/i }));
    expect(window.location.reload).toHaveBeenCalled();
  });
});
