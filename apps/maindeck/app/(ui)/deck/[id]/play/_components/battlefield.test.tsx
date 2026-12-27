import { Activity } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaytestCard } from "../playtest-reducer";
import { Battlefield } from "./battlefield";

const bears: PlaytestCard = {
  instanceId: "bears:0",
  deckCardId: "bears",
  name: "Grizzly Bears",
  manaCost: "{1}{G}",
  cmc: 2,
  typeLine: "Creature",
  imageUri: null,
  gameChanger: false,
  tapped: false,
  zone: "battlefield",
};

function page(mode: "visible" | "hidden") {
  return (
    <Activity mode={mode}>
      <Battlefield
        cards={[bears]}
        onTap={vi.fn()}
        onUntap={vi.fn()}
        onSendTo={vi.fn()}
      />
    </Activity>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(Element.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete (Element.prototype as { setPointerCapture?: unknown }).setPointerCapture;
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

describe("Battlefield", () => {
  it("opens the card actions on a long press", () => {
    render(page("visible"));

    fireEvent.pointerDown(screen.getByText("Grizzly Bears"));
    act(() => vi.advanceTimersByTime(500));

    expect(
      screen.getByRole("dialog", { name: "Grizzly Bears" }),
    ).toBeInTheDocument();
  });

  describe("when the page is hidden mid-press", () => {
    function pressThenLeaveAndReturn() {
      const { rerender } = render(page("visible"));
      fireEvent.pointerDown(screen.getByText("Grizzly Bears"));
      rerender(page("hidden"));
      act(() => vi.advanceTimersByTime(1000));
      rerender(page("visible"));
      rerender(page("visible"));
    }

    it("does not open the card actions on return", () => {
      pressThenLeaveAndReturn();

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("does not drag the card with a released pointer on return", () => {
      pressThenLeaveAndReturn();
      const card = screen.getByText("Grizzly Bears");
      const before = card.closest("[style]")!.getAttribute("style");

      fireEvent.pointerMove(card, { clientX: 60, clientY: 60 });

      expect(card.closest("[style]")).toHaveAttribute("style", before);
    });
  });

  it("does not show the card as dragged on return when the page was hidden mid-drag", () => {
    const { rerender } = render(page("visible"));
    const card = screen.getByText("Grizzly Bears");
    fireEvent.pointerDown(card, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(card, { clientX: 60, clientY: 60 });
    expect(card.closest("[style]")).toHaveStyle({ cursor: "grabbing" });

    rerender(page("hidden"));
    rerender(page("visible"));

    expect(card.closest("[style]")).toHaveStyle({ cursor: "grab" });
  });
});
