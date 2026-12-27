import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "@maindeck/testutils/a11y";

// Mocks — the form hits server actions and a next/navigation router.
const createDeckMock = vi.fn();
const createDeckWithImportMock = vi.fn();
const pushMock = vi.fn();
const backMock = vi.fn();
const fetchMock = vi.fn(async (_url: string) => Response.json([]));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, back: backMock, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/deck/new",
}));
vi.mock("@/app/_actions/deck/crud", () => ({
  createDeck: (...args: unknown[]) => createDeckMock(...args),
}));
vi.mock("@/app/_actions/deck/import", () => ({
  createDeckWithImport: (...args: unknown[]) => createDeckWithImportMock(...args),
}));

import { DeckCreateForm } from "./deck-create-form";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

async function flushSuggestionRequest() {
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cards/search?q=Lightning%20Bolt",
    ),
  );
}

describe("DeckCreateForm", () => {
  it("has no a11y violations", async () => {
    const { container } = render(<DeckCreateForm />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("disables the create button until a name is entered (UI-level guard)", async () => {
    const user = userEvent.setup();
    render(<DeckCreateForm />);

    const createBtn = screen.getByRole("button", { name: /create deck/i });
    expect(createBtn).toBeDisabled();

    const nameInput = screen.getByLabelText(/deck name/i);
    await user.type(nameInput, "My Deck");

    expect(createBtn).toBeEnabled();
  });

  it("explains the disabled state with a contextual hint that updates once a name is typed", async () => {
    const user = userEvent.setup();
    render(<DeckCreateForm />);

    const createBtn = screen.getByRole("button", { name: /create deck/i });
    expect(createBtn).toBeDisabled();
    expect(screen.getByText(/add a deck name to continue/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/deck name/i), "My Deck");

    expect(createBtn).toBeEnabled();
    expect(
      screen.getByText(/you can edit everything later/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/add a deck name to continue/i),
    ).not.toBeInTheDocument();
  });

  it("wires aria-describedby on the submit button to the status hint", () => {
    render(<DeckCreateForm />);

    const createBtn = screen.getByRole("button", { name: /create deck/i });
    const describedBy = createBtn.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();

    const target = document.getElementById(describedBy!);
    expect(target).not.toBeNull();
    expect(target).toHaveTextContent(/add a deck name to continue/i);
  });

  it("blank source: submitting calls createDeck with FormData and navigates to the new deck", async () => {
    const user = userEvent.setup();
    createDeckMock.mockResolvedValue("deck-123");
    render(<DeckCreateForm />);

    await user.type(screen.getByLabelText(/deck name/i), "My Deck");
    await user.click(screen.getByRole("button", { name: /create deck/i }));

    await waitFor(() => expect(createDeckMock).toHaveBeenCalledTimes(1));
    const fd = createDeckMock.mock.calls[0]?.[0];
    expect(fd).toBeInstanceOf(FormData);
    expect((fd as FormData).get("name")).toBe("My Deck");
    expect(createDeckWithImportMock).not.toHaveBeenCalled();
    expect(pushMock).toHaveBeenCalledWith("/deck/deck-123");
  });

  it("paste source: switches to paste tab and shows a parse preview of the typed decklist", async () => {
    const user = userEvent.setup();
    render(<DeckCreateForm />);

    await user.click(screen.getByRole("tab", { name: /paste list/i }));
    const textarea = screen.getByLabelText(/paste decklist/i);
    await user.type(textarea, "4 Lightning Bolt");

    // The CTA label updates to include the imported card count.
    expect(
      await screen.findByRole("button", { name: /create & import 4 cards/i }),
    ).toBeInTheDocument();
    await flushSuggestionRequest();
  });

  it("paste source: submitting with import text calls createDeckWithImport", async () => {
    const user = userEvent.setup();
    createDeckWithImportMock.mockResolvedValue("deck-xyz");
    render(<DeckCreateForm />);

    await user.type(screen.getByLabelText(/deck name/i), "Burn");
    await user.click(screen.getByRole("tab", { name: /paste list/i }));
    await user.type(
      screen.getByLabelText(/paste decklist/i),
      "4 Lightning Bolt",
    );

    await user.click(
      screen.getByRole("button", { name: /create & import/i }),
    );

    await waitFor(() =>
      expect(createDeckWithImportMock).toHaveBeenCalledTimes(1),
    );
    const [call] = createDeckWithImportMock.mock.calls[0]!;
    expect(call).toMatchObject({
      name: "Burn",
      importText: "4 Lightning Bolt",
    });
    expect(createDeckMock).not.toHaveBeenCalled();
    expect(pushMock).toHaveBeenCalledWith("/deck/deck-xyz");
    await flushSuggestionRequest();
  });

  it("surfaces a friendly error inline when the server action throws", async () => {
    const user = userEvent.setup();
    createDeckMock.mockRejectedValue(new Error("boom"));
    render(<DeckCreateForm />);

    await user.type(screen.getByLabelText(/deck name/i), "Deck");
    await user.click(screen.getByRole("button", { name: /create deck/i }));

    expect(
      await screen.findByText(/failed to create deck\. please try again\./i),
    ).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });
});
