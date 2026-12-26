import "server-only";
import { prisma } from "@maindeck/db";
import { Prisma } from "@maindeck/db/generated/prisma/client";
import type { CardCreateData, PrintingCreateData } from "./map";

export function createIngestLock(source: string, workflowId: string) {
  return prisma.ingestLock.create({ data: { source, workflowId } });
}

export function stealStaleIngestLock(
  source: string,
  workflowId: string,
  staleBefore: Date,
) {
  return prisma.ingestLock.updateMany({
    where: { source, acquiredAt: { lt: staleBefore } },
    data: { workflowId, acquiredAt: new Date() },
  });
}

export function deleteIngestLock(source: string, workflowId: string) {
  return prisma.ingestLock.deleteMany({ where: { source, workflowId } });
}

export function findCheckpointUpdatedAt(source: string) {
  return prisma.ingestCheckpoint.findUnique({
    where: { source },
    select: { updatedAt: true },
  });
}

export function findCheckpointRanAt(source: string) {
  return prisma.ingestCheckpoint.findUnique({
    where: { source },
    select: { ranAt: true },
  });
}

export function findCheckpoints(sources: string[]) {
  return prisma.ingestCheckpoint.findMany({
    where: { source: { in: sources } },
  });
}

export function upsertCheckpoint(source: string, updatedAt: string) {
  return prisma.ingestCheckpoint.upsert({
    where: { source },
    create: { source, updatedAt },
    update: { updatedAt },
  });
}

export function upsertDeckFailure(input: {
  source: string;
  externalId: string;
  reason: string;
  details: Prisma.InputJsonValue;
}) {
  return prisma.ingestDeckFailure.upsert({
    where: {
      source_externalId: {
        source: input.source,
        externalId: input.externalId,
      },
    },
    create: {
      source: input.source,
      externalId: input.externalId,
      reason: input.reason,
      details: input.details,
      resolved: false,
    },
    update: {
      reason: input.reason,
      details: input.details,
      resolved: false,
    },
  });
}

export function resolveDeckFailures(source: string, externalId: string) {
  return prisma.ingestDeckFailure.updateMany({
    where: { source, externalId, resolved: false },
    data: { resolved: true },
  });
}

export function findCardIdsByNames(names: string[]) {
  return prisma.card.findMany({
    where: { name: { in: names } },
    select: { id: true, name: true },
  });
}

export function findExistingCardsForDiff(names: string[], slugs: string[]) {
  return prisma.card.findMany({
    where: { OR: [{ name: { in: names } }, { nameSlug: { in: slugs } }] },
    select: {
      id: true,
      name: true,
      version: true,
      nameSlug: true,
      legalities: true,
    },
  });
}

export function updateCardSlug(id: number, nameSlug: string) {
  return prisma.card.update({ where: { id }, data: { nameSlug } });
}

export function insertCards(data: CardCreateData[]) {
  return prisma.card.createMany({ data, skipDuplicates: true });
}

export async function upsertCardRows(
  chunk: readonly CardCreateData[],
): Promise<void> {
  const rows = chunk.map(
    (c) =>
      Prisma.sql`(${c.name}, ${c.nameSlug}, ${c.mainType}::"CardType",
        ${c.typeLine}, ${c.oracleText}, ${c.manaCost}, ${c.cmc},
        ${c.colors}::text[], ${c.colorIdentity}::text[], ${c.keywords}::text[],
        ${c.power}, ${c.toughness}, ${c.games}::text[],
        ${JSON.stringify(c.legalities)}::jsonb,
        ${c.reserved}, ${c.gameChanger}, ${c.version}, now())`,
  );
  await prisma.$executeRaw`
    INSERT INTO card (name, name_slug, main_type, type_line, oracle_text,
      mana_cost, cmc, colors, color_identity, keywords, power, toughness,
      games, legalities, reserved, game_changer, version, updated_at)
    VALUES ${Prisma.join(rows)}
    ON CONFLICT (name) DO UPDATE SET
      name_slug      = EXCLUDED.name_slug,
      main_type      = EXCLUDED.main_type,
      type_line      = EXCLUDED.type_line,
      oracle_text    = EXCLUDED.oracle_text,
      mana_cost      = EXCLUDED.mana_cost,
      cmc            = EXCLUDED.cmc,
      colors         = EXCLUDED.colors,
      color_identity = EXCLUDED.color_identity,
      keywords       = EXCLUDED.keywords,
      power          = EXCLUDED.power,
      toughness      = EXCLUDED.toughness,
      games          = EXCLUDED.games,
      legalities     = EXCLUDED.legalities,
      reserved       = EXCLUDED.reserved,
      game_changer   = EXCLUDED.game_changer,
      version        = EXCLUDED.version,
      updated_at     = now()
    WHERE card.version IS DISTINCT FROM EXCLUDED.version
      OR card.name_slug IS DISTINCT FROM EXCLUDED.name_slug
  `;
}

export function findPrintingVersions(scryfallIds: string[]) {
  return prisma.printing.findMany({
    where: { scryfallId: { in: scryfallIds } },
    select: { scryfallId: true, version: true },
  });
}

export function insertPrintings(data: PrintingCreateData[]) {
  return prisma.printing.createMany({ data, skipDuplicates: true });
}

export async function upsertPrintingRows(
  chunk: readonly PrintingCreateData[],
): Promise<void> {
  const rows = chunk.map(
    (p) =>
      Prisma.sql`(${p.cardId}, ${p.scryfallId}, ${p.setCode}, ${p.setName},
        ${p.collectorNumber}, ${p.isSerialized}, ${p.finishes}::text[],
        ${p.imageUri}, ${p.backImageUri},
        ${p.priceUsd}::decimal(10,2), ${p.priceUsdFoil}::decimal(10,2),
        ${p.priceUsdEtched}::decimal(10,2), ${p.priceEur}::decimal(10,2),
        ${p.priceEurFoil}::decimal(10,2), ${p.priceEurEtched}::decimal(10,2),
        ${p.rarity}::"rarity", ${p.lang}, ${p.printedName}, ${p.version})`,
  );
  await prisma.$executeRaw`
    INSERT INTO printing (card_id, scryfall_id, set_code, set_name,
      collector_number, is_serialized, finishes, image_uri, back_image_uri,
      price_usd, price_usd_foil, price_usd_etched, price_eur,
      price_eur_foil, price_eur_etched, rarity, lang, printed_name, version)
    VALUES ${Prisma.join(rows)}
    ON CONFLICT (scryfall_id) DO UPDATE SET
      card_id          = EXCLUDED.card_id,
      set_code         = EXCLUDED.set_code,
      set_name         = EXCLUDED.set_name,
      collector_number = EXCLUDED.collector_number,
      is_serialized    = EXCLUDED.is_serialized,
      finishes         = EXCLUDED.finishes,
      image_uri        = EXCLUDED.image_uri,
      back_image_uri   = EXCLUDED.back_image_uri,
      price_usd        = EXCLUDED.price_usd,
      price_usd_foil   = EXCLUDED.price_usd_foil,
      price_usd_etched = EXCLUDED.price_usd_etched,
      price_eur        = EXCLUDED.price_eur,
      price_eur_foil   = EXCLUDED.price_eur_foil,
      price_eur_etched = EXCLUDED.price_eur_etched,
      rarity           = EXCLUDED.rarity,
      lang             = EXCLUDED.lang,
      printed_name     = EXCLUDED.printed_name,
      version          = EXCLUDED.version
    WHERE printing.version IS DISTINCT FROM EXCLUDED.version
  `;
}

export async function upsertCardTokenRows(
  chunk: readonly { cardId: number; tokenName: string; tokenScryfallId: string }[],
): Promise<void> {
  const rows = chunk.map(
    (r) =>
      Prisma.sql`(${r.cardId}, ${r.tokenName}, ${r.tokenScryfallId})`,
  );
  await prisma.$executeRaw`
    INSERT INTO card_tokens (card_id, token_name, token_scryfall_id)
    VALUES ${Prisma.join(rows)}
    ON CONFLICT (card_id, token_scryfall_id) DO UPDATE SET
      token_name = EXCLUDED.token_name
    WHERE card_tokens.token_name IS DISTINCT FROM EXCLUDED.token_name
  `;
}
