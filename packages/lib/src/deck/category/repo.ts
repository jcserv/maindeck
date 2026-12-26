import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

export function findCategoryId(
  deckId: string,
  name: string,
  db: DbClient = prisma,
) {
  return db.deckCategory.findUnique({
    where: { deckId_name: { deckId, name } },
    select: { id: true },
  });
}

export function findLastCategoryOrder(deckId: string, db: DbClient = prisma) {
  return db.deckCategory.findFirst({
    where: { deckId },
    select: { sortOrder: true },
    orderBy: { sortOrder: "desc" },
  });
}

export function findCategoryNames(deckId: string, db: DbClient = prisma) {
  return db.deckCategory.findMany({
    where: { deckId },
    select: { name: true },
  });
}

export function findCategoryIds(deckId: string, db: DbClient = prisma) {
  return db.deckCategory.findMany({
    where: { deckId },
    select: { id: true, name: true },
  });
}

export function findCategoryOrders(deckId: string, db: DbClient = prisma) {
  return db.deckCategory.findMany({
    where: { deckId },
    select: { name: true, sortOrder: true },
  });
}

export function findKnownCategoryNames(
  deckId: string,
  names: string[],
  db: DbClient = prisma,
) {
  return db.deckCategory.findMany({
    where: { deckId, name: { in: names } },
    select: { name: true },
  });
}

export function findCategoryIdsByNames(
  deckId: string,
  names: string[],
  db: DbClient = prisma,
) {
  return db.deckCategory.findMany({
    where: { deckId, name: { in: names } },
    select: { id: true, name: true },
  });
}

export function createCategory(
  data: { deckId: string; name: string; sortOrder: number },
  db: DbClient = prisma,
) {
  return db.deckCategory.create({
    data,
    select: { id: true, name: true, sortOrder: true },
  });
}

export function createCategories(
  data: Prisma.DeckCategoryCreateManyInput[],
  db: DbClient = prisma,
) {
  return db.deckCategory.createMany({ data, skipDuplicates: true });
}

export function upsertCategory(
  data: { deckId: string; name: string; sortOrder: number },
  db: DbClient = prisma,
) {
  return db.deckCategory.upsert({
    where: {
      deckId_name: { deckId: data.deckId, name: data.name },
    },
    create: data,
    update: {},
    select: { id: true },
  });
}

export function renameCategory(
  categoryId: string,
  name: string,
  db: DbClient = prisma,
) {
  return db.deckCategory.update({
    where: { id: categoryId },
    data: { name },
  });
}

export function updateCategoryOrders(categoryIds: readonly string[]) {
  return prisma.$transaction(
    categoryIds.map((id, index) =>
      prisma.deckCategory.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );
}

export function deleteCategory(categoryId: string, db: DbClient = prisma) {
  return db.deckCategory.delete({ where: { id: categoryId } });
}

export function deleteCategoryLinks(deckCardId: string, db: DbClient = prisma) {
  return db.deckCardCategory.deleteMany({ where: { deckCardId } });
}

export function createCategoryLinks(
  data: Prisma.DeckCardCategoryCreateManyInput[],
  db: DbClient = prisma,
) {
  return db.deckCardCategory.createMany({ data });
}
