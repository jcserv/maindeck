"use server";

import { redirect } from "next/navigation";
import { prisma } from "@maindeck/db";
import { requireSession } from "@maindeck/lib/auth/session";
import { requireDeckOwner } from "@maindeck/lib/auth/deck-access";
import { withActionLogging } from "@maindeck/utils/telemetry";
import { DeckKind, Visibility } from "@maindeck/db/generated/prisma/enums";
import { z } from "zod";
import {
  deckMetaMutationTagsAll,
  deckMutationTags,
  invalidateTags,
} from "@maindeck/lib/deck/cache-tags";
import {
  createDeckSchema,
  deckBracketSchema,
  deckDescriptionSchema,
  deckNameSchema,
  parseDeckForm,
  updateDeckSchema,
} from "@maindeck/lib/deck/forms";

const visibilitySchema = z.enum(Visibility);

export const createDeck = withActionLogging(
  "deck.create",
  async (formData: FormData): Promise<string> => {
    const session = await requireSession();
    const input = parseDeckForm(createDeckSchema, formData, [
      "name",
      "format",
      "description",
      "visibility",
    ]);

    const deck = await prisma.deck.create({
      data: {
        userId: session.userId,
        name: input.name,
        format: input.format,
        description: input.description,
        visibility: input.visibility,
      },
    });

    invalidateTags(deckMetaMutationTagsAll({}));
    return deck.id;
  },
);

export const updateDeck = withActionLogging(
  "deck.update",
  async (deckId: string, formData: FormData): Promise<void> => {
    await requireDeckOwner(deckId);
    const input = parseDeckForm(updateDeckSchema, formData, [
      "name",
      "format",
      "description",
      "visibility",
    ]);

    const prev = await prisma.deck.findUnique({
      where: { id: deckId },
      select: { userId: true, visibility: true },
    });

    await prisma.deck.update({
      where: { id: deckId },
      data: {
        ...(input.name ? { name: input.name } : {}),
        format: input.format,
        description: input.description,
        visibility: input.visibility,
      },
    });

    invalidateTags(
      deckMutationTags({
        deckId,
        visibility: input.visibility,
        ...(prev?.visibility && { prevVisibility: prev.visibility }),
        ...(prev?.userId && { userId: prev.userId }),
      }),
    );
  },
);

export const updateDeckName = withActionLogging(
  "deck.updateName",
  async (deckId: string, name: string): Promise<void> => {
    await requireDeckOwner(deckId);
    const parsed = deckNameSchema.parse(name);

    await prisma.deck.update({
      where: { id: deckId },
      data: { name: parsed },
    });

    invalidateTags(deckMetaMutationTagsAll({ deckId }));
  },
);

export const updateDeckDescription = withActionLogging(
  "deck.updateDescription",
  async (deckId: string, description: string): Promise<void> => {
    await requireDeckOwner(deckId);
    const trimmed = deckDescriptionSchema.parse(description);

    await prisma.deck.update({
      where: { id: deckId },
      data: { description: trimmed || null },
    });

    invalidateTags(deckMetaMutationTagsAll({ deckId }));
  },
);

export const updateDeckVisibility = withActionLogging(
  "deck.updateVisibility",
  async (deckId: string, visibility: Visibility): Promise<void> => {
    await requireDeckOwner(deckId);
    const parsed = visibilitySchema.parse(visibility);

    const prev = await prisma.deck.findUnique({
      where: { id: deckId },
      select: { userId: true, visibility: true },
    });

    await prisma.deck.update({
      where: { id: deckId },
      data: { visibility: parsed },
    });

    invalidateTags(
      deckMutationTags({
        deckId,
        visibility: parsed,
        ...(prev?.visibility && { prevVisibility: prev.visibility }),
        ...(prev?.userId && { userId: prev.userId }),
      }),
    );
  },
);

export const updateDeckManualBracket = withActionLogging(
  "deck.updateManualBracket",
  async (deckId: string, bracket: number | null): Promise<void> => {
    await requireDeckOwner(deckId);
    const parsed = deckBracketSchema.parse(bracket);

    await prisma.deck.update({
      where: { id: deckId },
      data: { manualBracket: parsed },
    });

    invalidateTags(deckMetaMutationTagsAll({ deckId }));
  },
);

export const deleteDeck = withActionLogging(
  "deck.delete",
  async (deckId: string): Promise<void> => {
    await requireDeckOwner(deckId);

    const { kind } = await prisma.deck.delete({
      where: { id: deckId },
      select: { kind: true },
    });

    invalidateTags(deckMetaMutationTagsAll({ deckId }));

    redirect(kind === DeckKind.PACKAGE ? "/packages" : "/decks");
  },
);
