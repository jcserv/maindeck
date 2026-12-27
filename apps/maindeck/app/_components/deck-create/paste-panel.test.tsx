import { Activity, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PastePanel } from "./paste-panel";

const fetchMock = vi.fn<typeof fetch>();

function Harness() {
  const [text, setText] = useState("");
  return <PastePanel text={text} onTextChange={setText} parseResult={null} />;
}

function typeDecklist(value: string) {
  fireEvent.change(screen.getByLabelText(/paste decklist/i), {
    target: { value },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PastePanel suggestions", () => {
  it("does not search when the panel unmounts before typing settles", async () => {
    const { unmount } = render(<Harness />);
    typeDecklist("4 Light");

    unmount();
    await act(() => vi.advanceTimersByTimeAsync(1000));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not open suggestions on return when the page was hidden mid-search", async () => {
    let respond = (_response: Response) => {};
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((resolve, reject) => {
          respond = resolve;
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Harness />
      </Activity>
    );
    const { rerender } = render(page("visible"));
    typeDecklist("4 Light");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(fetchMock).toHaveBeenCalledOnce();

    rerender(page("hidden"));
    await act(async () => respond(Response.json([{ name: "Lightning Bolt" }])));
    rerender(page("visible"));

    expect(screen.getByLabelText(/paste decklist/i)).toHaveValue("4 Light");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  describe("when an older search responds late", () => {
    let responses: Map<string, (names: string[]) => Promise<void>>;

    beforeEach(() => {
      responses = new Map();
      fetchMock.mockImplementation(
        (url) =>
          new Promise((resolve) => {
            responses.set(String(url), (names) =>
              act(async () =>
                resolve(Response.json(names.map((name) => ({ name })))),
              ),
            );
          }),
      );
    });

    async function settle(value: string) {
      typeDecklist(value);
      await act(() => vi.advanceTimersByTimeAsync(1000));
    }

    it("keeps the suggestions for the newer search", async () => {
      render(<Harness />);
      await settle("4 Light");
      await settle("4 Grizz");

      await responses.get("/api/cards/search?q=Grizz")!(["Grizzly Bears"]);
      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);

      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(["Grizzly Bears"]);
    });

    it("does not suggest cards for a line the user has left", async () => {
      render(<Harness />);
      await settle("4 Light");
      await settle("4 Light\n");

      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);

      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });

    it("keeps the list closed after a pick made before typing settles", async () => {
      render(<Harness />);
      await settle("4 Light");
      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);
      typeDecklist("4 Lightn");

      fireEvent.pointerDown(
        screen.getByRole("option", { name: "Lightning Bolt" }),
      );
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await responses.get("/api/cards/search?q=Lightn")?.(["Lightning Bolt"]);

      expect(screen.getByLabelText(/paste decklist/i)).toHaveValue(
        "4 Lightning Bolt",
      );
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });

    it("keeps the list closed after a pick made during a search", async () => {
      render(<Harness />);
      await settle("4 Light");
      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);
      await settle("4 Lightn");

      fireEvent.pointerDown(
        screen.getByRole("option", { name: "Lightning Bolt" }),
      );
      await responses.get("/api/cards/search?q=Lightn")!(["Lightning Bolt"]);

      expect(screen.getByLabelText(/paste decklist/i)).toHaveValue(
        "4 Lightning Bolt",
      );
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });

    it("keeps the list closed after Escape pressed before typing settles", async () => {
      render(<Harness />);
      await settle("4 Light");
      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);
      typeDecklist("4 Lightn");

      fireEvent.keyDown(screen.getByLabelText(/paste decklist/i), {
        key: "Escape",
      });
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await responses.get("/api/cards/search?q=Lightn")?.(["Lightning Bolt"]);

      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });

    it("keeps the list closed after Escape pressed during a search", async () => {
      render(<Harness />);
      await settle("4 Light");
      await responses.get("/api/cards/search?q=Light")!(["Lightning Bolt"]);
      await settle("4 Lightn");

      fireEvent.keyDown(screen.getByLabelText(/paste decklist/i), {
        key: "Escape",
      });
      await responses.get("/api/cards/search?q=Lightn")!(["Lightning Bolt"]);

      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });
  });
});
