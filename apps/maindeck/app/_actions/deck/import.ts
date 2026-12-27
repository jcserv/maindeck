"use server";

import { requireSession } from "@maindeck/lib/auth/session";
import { intakeDecklist } from "@maindeck/lib/deck/io/intake";
import { createDeckWithImport as createDeckWithImportForUser } from "@maindeck/lib/deck/service";
import { withActionLogging } from "@maindeck/utils/telemetry";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import {
  deckMetaMutationTagsAll,
  invalidateTags,
} from "@maindeck/lib/deck/cache-tags";
import {
  createDeckWithImportSchema,
  importTextSchema,
  type CreateDeckWithImportInput,
} from "@maindeck/lib/deck/forms";

type ImportResult = {
  added: number;
  unmatchedCount: number;
  unmatchedNames: string[];
  warnings: string[];
};

export const importDeck = runOwnerDeckMutation(
  "deck.import",
  "none",
  async ({ deckId, userId }, input: string): Promise<ImportResult> => {
    const text = importTextSchema.parse(input);

    const result = await intakeDecklist({
      deckId,
      userId,
      text,
      mode: "append",
    });

    return {
      added: result.added,
      unmatchedCount: result.unmatchedNames.length,
      unmatchedNames: result.unmatchedNames,
      warnings: result.warnings,
    };
  },
);

/**
 * Creates a new deck and bulk-adds cards parsed from `importText` in a single
 * server round-trip. Returns the new deck ID.
 */
export const createDeckWithImport = withActionLogging(
  "deck.createWithImport",
  async (input: CreateDeckWithImportInput): Promise<string> => {
    const session = await requireSession();
    const parsed = createDeckWithImportSchema.parse(input);

    const deckId = await createDeckWithImportForUser(session.userId, parsed);

    invalidateTags(deckMetaMutationTagsAll({ deckId }));

    return deckId;
  },
);
