import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "@maindeck/testutils/a11y";

const verifyEmailMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), refresh: refreshMock }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/verify-email",
}));

vi.mock("@/app/_actions/auth", () => ({
  verifyEmail: (...args: unknown[]) => verifyEmailMock(...args),
}));

import { VerifyEmail } from "./verify-email-form";

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = "";
});

describe("VerifyEmail", () => {
  it("renders only a placeholder on the server, where the fragment is unknown", () => {
    window.location.hash = "#token=tok123";
    const html = renderToString(<VerifyEmail />);
    expect(html).toContain("animate-pulse");
    expect(html).not.toContain("tok123");
  });

  it("does not verify until the user confirms", () => {
    window.location.hash = "#token=tok123";
    render(<VerifyEmail />);
    expect(screen.getByRole("button", { name: /confirm email/i })).toBeInTheDocument();
    expect(verifyEmailMock).not.toHaveBeenCalled();
  });

  it("submits the fragment token and shows the verified message", async () => {
    verifyEmailMock.mockResolvedValue({ ok: true });
    window.location.hash = "#token=tok123";
    render(<VerifyEmail />);

    await userEvent.click(screen.getByRole("button", { name: /confirm email/i }));

    expect(await screen.findByText(/email verified/i)).toBeInTheDocument();
    const submitted = verifyEmailMock.mock.calls[0]![0] as FormData;
    expect(submitted.get("token")).toBe("tok123");
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("shows the action error and keeps the confirm button", async () => {
    verifyEmailMock.mockResolvedValue({ error: "This verification link has expired." });
    window.location.hash = "#token=tok123";
    render(<VerifyEmail />);

    await userEvent.click(screen.getByRole("button", { name: /confirm email/i }));

    expect(await screen.findByText(/link has expired/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm email/i })).toBeInTheDocument();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("shows the invalid link message when the fragment has no token", () => {
    render(<VerifyEmail />);
    expect(screen.getByText(/invalid verification link/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to sign in/i })).toHaveAttribute(
      "href",
      "/sign-in",
    );
  });

  it("has no a11y violations", async () => {
    window.location.hash = "#token=tok123";
    const { container } = render(<VerifyEmail />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
