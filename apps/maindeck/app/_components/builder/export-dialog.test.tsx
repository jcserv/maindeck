import { Activity } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/_actions/deck/export", () => ({
  getDeckExports: async () => ({
    text: "4 Lightning Bolt",
    arena: "4 Lightning Bolt",
    json: "{}",
    availableZones: ["MAINBOARD"],
    availableCategories: [],
  }),
}));

import { ExportDialog } from "./export-dialog";

const originalClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

function page(mode: "visible" | "hidden") {
  return (
    <Activity mode={mode}>
      <ExportDialog
        deckId="deck-1"
        deckName="Burn"
        trigger={<button type="button">Export</button>}
      />
    </Activity>
  );
}

async function openDialog() {
  const view = render(page("visible"));
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await wait(0);
  return view;
}

async function copy() {
  fireEvent.click(screen.getByRole("button", { name: /^(copy|copied)$/i }));
  await wait(0);
}

async function wait(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => {} },
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    delete (navigator as { clipboard?: unknown }).clipboard;
  }
});

describe("ExportDialog copy label", () => {
  it("stays on Copied for the full delay after the latest copy", async () => {
    await openDialog();
    await copy();
    await wait(1000);
    await copy();

    await wait(1000);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

    await wait(500);
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("is back to Copy on return when the page was hidden after a copy", async () => {
    const { rerender } = await openDialog();
    await copy();
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

    rerender(page("hidden"));
    await wait(1500);
    rerender(page("visible"));
    await wait(0);

    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });
});
