import "server-only";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import {
  DeckKind,
  Format,
  Visibility,
} from "@maindeck/db/generated/prisma/enums";
import { withTransaction } from "@maindeck/lib/db/repo";
import {
  createDeckCards,
  findDeckCardTuples,
  findDeckColorIdentityRows,
} from "./card-repo";
import { createCategoryLinks, findCategoryIds } from "./category-repo";
import { intakeDecklist } from "./io/intake";
import {
  createDeck,
  createDeckReturningId,
  deleteDeck,
  findDeckForDuplicate,
  findDeckFormatOrThrow,
  findDeckOwnerAndVisibility,
  updateDeck,
} from "./repo";

type PreviousDeck = { userId: string; visibility: Visibility } | null;

export async function updateDeckReturningPrevious(
  deckId: string,
  data: Prisma.DeckUncheckedUpdateInput,
): Promise<PreviousDeck> {
  const prev = await findDeckOwnerAndVisibility(deckId);
  await updateDeck(deckId, data);
  return prev;
}

export async function createDeckWithImport(
  userId: string,
  input: {
    name: string;
    format?: Format | undefined;
    visibility?: Visibility | undefined;
    description?: string | undefined;
    importText: string;
  },
): Promise<string> {
  const deck = await createDeck({
    userId,
    name: input.name,
    format: input.format ?? Format.COMMANDER,
    visibility: input.visibility ?? Visibility.PRIVATE,
    description: input.description ?? null,
  });

  try {
    await intakeDecklist({
      deckId: deck.id,
      userId,
      text: input.importText,
      mode: "append",
      applyOptions: { skipRevision: true },
    });
  } catch (err) {
    await deleteDeck(deck.id).catch(() => {});
    throw err;
  }

  return deck.id;
}

export async function duplicateDeck(
  userId: string,
  deckId: string,
): Promise<{ id: string }> {
  const original = await findDeckForDuplicate(deckId);

  if (!original) {
    throw new Error("Deck not found");
  }

  const isOwner = original.userId === userId;
  const isForkable =
    original.visibility === Visibility.PUBLIC ||
    original.visibility === Visibility.UNLISTED;

  if (!isOwner && !isForkable) {
    throw new Error("Not authorized to duplicate this deck");
  }

  return withTransaction(async (tx) => {
    const deck = await createDeckReturningId(
      {
        userId,
        name: `${original.name} (Copy)`,
        description: original.description,
        format: original.format,
        visibility: Visibility.PRIVATE,
        kind:
          original.kind === DeckKind.PACKAGE ? DeckKind.PACKAGE : DeckKind.DECK,
        forkedFromId: deckId,
        categories: {
          createMany: {
            data: original.categories.map((c) => ({
              name: c.name,
              sortOrder: c.sortOrder,
            })),
          },
        },
      },
      tx,
    );

    if (original.cards.length > 0) {
      // Memberships point at the copy's own DeckCategory rows, so map the
      // original's category names onto the freshly created registry.
      const newCategories = await findCategoryIds(deck.id, tx);
      const categoryIdByName = new Map(
        newCategories.map((c) => [c.name, c.id]),
      );

      // Bulk-create the rows, then re-select and match copies to originals
      // by identity tuple — createMany can't return ids, and a per-row
      // create loop stalls the 5s interactive transaction on large decks.
      await createDeckCards(
        original.cards.map((c) => ({
          deckId: deck.id,
          cardId: c.cardId,
          quantity: c.quantity,
          zone: c.zone,
          isFoil: c.isFoil,
          printingId: c.printingId,
        })),
        tx,
      );
      const copies = await findDeckCardTuples(deck.id, tx);

      const tupleKey = (r: {
        cardId: number;
        zone: string;
        printingId: number | null;
        isFoil: boolean;
      }) => `${r.cardId}|${r.zone}|${r.printingId ?? "-"}|${r.isFoil}`;
      const copyIdsByKey = new Map<string, string[]>();
      for (const r of copies) {
        const key = tupleKey(r);
        const ids = copyIdsByKey.get(key) ?? [];
        ids.push(r.id);
        copyIdsByKey.set(key, ids);
      }

      // Zip same-tuple duplicates in order; the rows are otherwise
      // identical, so any pairing yields the same deck state. Positions are
      // copied verbatim — reads order by position, so gaps are fine.
      const cursor = new Map<string, number>();
      const linkRows: {
        deckCardId: string;
        deckCategoryId: string;
        position: number;
      }[] = [];
      for (const c of original.cards) {
        const key = tupleKey(c);
        const idx = cursor.get(key) ?? 0;
        cursor.set(key, idx + 1);
        const copyId = copyIdsByKey.get(key)?.[idx];
        /* c8 ignore next -- every original row was just copied */
        if (copyId === undefined) continue;
        for (const link of c.categoryLinks) {
          const deckCategoryId = categoryIdByName.get(
            link.deckCategory.name,
          );
          if (deckCategoryId === undefined) continue;
          linkRows.push({ deckCardId: copyId, deckCategoryId, position: link.position });
        }
      }
      if (linkRows.length > 0) {
        await createCategoryLinks(linkRows, tx);
      }
    }

    return deck;
  });
}

export async function getDeckFormatAndColorIdentity(
  deckId: string,
): Promise<{ format: Format; colorIdentity: string[] }> {
  const [deck, rows] = await Promise.all([
    findDeckFormatOrThrow(deckId),
    findDeckColorIdentityRows(deckId),
  ]);

  const colorIdentity = [
    ...new Set(rows.flatMap((r) => r.card.colorIdentity)),
  ];

  return { format: deck.format, colorIdentity };
}
