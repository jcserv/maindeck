import { seedUser } from "@maindeck/lib/__tests__/integration/fixtures";
import { auth } from "@maindeck/lib/auth/server";
import { updateTag } from "next/cache";
import { vi } from "vitest";

export async function signInNewUser() {
  const user = await seedUser();
  vi.mocked(auth.api.getSession).mockResolvedValue({ user } as never);
  return user;
}

export function invalidatedTags(): string[] {
  return vi.mocked(updateTag).mock.calls.map(([tag]) => tag);
}
