"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import { requireSession } from "@maindeck/lib/auth/session";
import { withActionLogging } from "@maindeck/utils/telemetry";
import { DeckKind, Format, Visibility } from "@maindeck/db/generated/prisma/enums";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import { deckCreateTags, invalidateTags } from "@maindeck/lib/deck/cache-tags";
import { deckNameSchema } from "@maindeck/lib/deck/forms";
import { getPackagesByUser, type PackageSummary } from "@maindeck/lib/deck/package/queries";
import {
  applyPackageToDeck as applyPackage,
  type ApplyPackageResult,
} from "@maindeck/lib/deck/package/service";
import { createDeckReturningId } from "@maindeck/lib/deck/repo";

const packageIdSchema = z.string().min(1);

export const createPackage = withActionLogging(
  "package.create",
  async (name: string): Promise<string> => {
    const session = await requireSession();
    const parsed = deckNameSchema.parse(name);

    const pkg = await createDeckReturningId({
      userId: session.userId,
      name: parsed,
      format: Format.CASUAL,
      visibility: Visibility.PRIVATE,
      kind: DeckKind.PACKAGE,
    });

    invalidateTags(deckCreateTags({ visibility: Visibility.PRIVATE }));
    return pkg.id;
  },
);

export async function listMyPackages(): Promise<PackageSummary[]> {
  const { userId } = await requireSession();
  return getPackagesByUser(userId);
}

export const applyPackageToDeck = runOwnerDeckMutation(
  "deck.applyPackage",
  "none",
  async (
    { deckId, userId },
    packageId: string,
  ): Promise<ApplyPackageResult> => {
    const id = packageIdSchema.parse(packageId);
    const result = await applyPackage(deckId, userId, id);
    if (result === null) notFound();
    return result;
  },
);
