"use server";

import type { Zone } from "@maindeck/db/generated/prisma/client";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import {
  categoryDeleteModeSchema,
  categoryNameSchema,
  reorderCategoriesSchema,
} from "@maindeck/lib/deck/forms";
import type { CategoryDeleteMode } from "@maindeck/lib/deck/constants";
import type { AutogenPreset } from "@maindeck/lib/deck/category/autogen";
import * as categoryService from "@maindeck/lib/deck/category/service";

export const createCategory = runOwnerDeckMutation(
  "deck.createCategory",
  "category",
  async (
    { deckId },
    name: string,
  ): Promise<{ id: string; name: string; sortOrder: number }> =>
    categoryService.createDeckCategory(deckId, categoryNameSchema.parse(name)),
);

export const deleteCategory = runOwnerDeckMutation(
  "deck.deleteCategory",
  "category",
  async (
    { deckId, userId },
    categoryName: string,
    mode: CategoryDeleteMode = "uncategorize",
  ): Promise<void> =>
    categoryService.deleteDeckCategory(
      deckId,
      userId,
      categoryName,
      categoryDeleteModeSchema.parse(mode),
    ),
);

export const renameCategory = runOwnerDeckMutation(
  "deck.renameCategory",
  "category",
  async ({ deckId }, oldName: string, newName: string): Promise<void> =>
    categoryService.renameDeckCategory(
      deckId,
      oldName,
      categoryNameSchema.parse(newName),
    ),
);

export const reorderCategories = runOwnerDeckMutation(
  "deck.reorderCategories",
  "category",
  async ({ deckId }, orderedNames: string[]): Promise<void> =>
    categoryService.reorderDeckCategories(
      deckId,
      reorderCategoriesSchema.parse(orderedNames),
    ),
);

export const moveCardZone = runOwnerDeckMutation(
  "deck.moveCardZone",
  "none",
  async ({ deckId, userId }, deckCardId: string, nextZone: Zone): Promise<void> =>
    categoryService.moveCardZone(deckId, userId, deckCardId, nextZone),
);

export const moveCardTo = runOwnerDeckMutation(
  "deck.moveCardTo",
  "none",
  async (
    { deckId, userId },
    deckCardId: string,
    nextZone: Zone,
    nextCategory: string | null,
  ): Promise<void> =>
    categoryService.moveCardTo(
      deckId,
      userId,
      deckCardId,
      nextZone,
      nextCategory,
    ),
);

export const setCardCategories = runOwnerDeckMutation(
  "deck.setCardCategories",
  "none",
  async (
    { deckId, userId },
    deckCardId: string,
    categories: string[],
  ): Promise<void> =>
    categoryService.setCardCategories(deckId, userId, deckCardId, categories),
);

export const moveCategoryCards = runOwnerDeckMutation(
  "deck.moveCategoryCards",
  "category",
  async (
    { deckId, userId },
    sourceCategory: string,
    targetZone: Zone,
    targetCategory: string | null,
  ): Promise<void> =>
    categoryService.moveCategoryCards(
      deckId,
      userId,
      sourceCategory,
      targetZone,
      targetCategory,
    ),
);

export const autogenerateCategories = runOwnerDeckMutation(
  "deck.autogenerateCategories",
  "category",
  async ({ deckId, userId }, preset: AutogenPreset): Promise<void> =>
    categoryService.autogenerateCategories(deckId, userId, preset),
);
