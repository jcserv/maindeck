import "server-only";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";
import {
  createRevision,
  deleteRevision,
  findLatestRevision,
  updateRevisionChanges,
} from "@maindeck/lib/deck/revision/repo";
import {
  mergeDeltas,
  parseRevisionDeltas,
  REVISION_WINDOW_MS,
  type RevisionDelta,
} from "@maindeck/lib/deck/revision/deltas";

// RevisionDelta[] is structurally compatible with Prisma.InputJsonValue (an
// array of plain JSON objects). Using `satisfies` instead of `as unknown as`
// lets TypeScript verify the structural constraint at compile time.
type JsonCompatible = Prisma.InputJsonValue;

export async function recordDeckRevisionTx(
  tx: DbClient,
  deckId: string,
  userId: string,
  deltas: RevisionDelta[],
  opts?: { skipMerge?: boolean },
): Promise<void> {
  if (deltas.length === 0) return;

  if (opts?.skipMerge) {
    await createRevision(
      {
        deckId,
        userId,
        changes: deltas satisfies JsonCompatible,
      },
      tx,
    );
    return;
  }

  const latest = await findLatestRevision(deckId, userId, tx);

  const now = Date.now();
  const withinWindow =
    latest && now - latest.updatedAt.getTime() < REVISION_WINDOW_MS;

  if (withinWindow) {
    const existing = parseRevisionDeltas(latest.changes);
    const merged: RevisionDelta[] = mergeDeltas(existing, deltas);
    if (merged.length === 0) {
      await deleteRevision(latest.id, tx);
    } else {
      await updateRevisionChanges(
        latest.id,
        merged satisfies JsonCompatible,
        tx,
      );
    }
    return;
  }

  await createRevision(
    {
      deckId,
      userId,
      changes: deltas satisfies JsonCompatible,
    },
    tx,
  );
}
