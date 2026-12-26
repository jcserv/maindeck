import { createHash } from "node:crypto";
import type {
  CardCreateData,
  PrintingCreateData,
} from "@maindeck/lib/scryfall/map";
import { toCardCreate } from "@maindeck/lib/scryfall/map";
import type { ScryfallCard } from "@maindeck/adapter-scryfall/types";
import { logWarn } from "@maindeck/utils/telemetry";

/**
 * Existing Card columns the diff needs. Provided by the caller (Prisma
 * `findMany`) so the diff itself stays storage-free.
 */
export type ExistingCardRow = {
  id: number;
  name: string;
  version: string | null;
  nameSlug: string | null;
  legalities: unknown;
};

export type ExistingPrintingRow = {
  scryfallId: string;
  version: string | null;
};

type CardReslug = { id: number; previousSlug: string; nameSlug: string };

export type CardDiff = {
  reslugs: CardReslug[];
  toInsert: CardCreateData[];
  toUpdate: CardCreateData[];
  unchangedIds: Map<string, number>;
  updateIds: Map<string, number>;
};

export type PrintingDiff = {
  toInsert: PrintingCreateData[];
  toUpdate: PrintingCreateData[];
  unchanged: number;
};

/** Collapse a Scryfall card batch by name, keeping the first occurrence. */
export function dedupeCards(
  cards: readonly ScryfallCard[],
): Map<string, CardCreateData> {
  const cardByName = new Map<string, CardCreateData>();
  for (const c of cards) {
    const create = toCardCreate(c);
    if (!cardByName.has(create.name)) cardByName.set(create.name, create);
  }
  return cardByName;
}

function isPlayable(legalities: unknown): boolean {
  if (typeof legalities !== "object" || legalities === null) return false;
  return Object.values(legalities).some((status) => status !== "not_legal");
}

/**
 * The slug for a card whose base slug belongs to a different card. Derived
 * from the name alone, so it is the same on every run.
 */
export function fallbackSlug(slug: string, name: string): string {
  const suffix = createHash("md5").update(name).digest("hex").slice(0, 6);
  return `${slug}-${suffix}`;
}

type SlugOwner = { name: string; playable: boolean; id: number | undefined };

/**
 * Decide the slug each incoming card is stored under. Names that slugify
 * identically ("Lava Axe" and "Lava, Axe") share a base slug: the current
 * owner keeps it unless the challenger is playable in some format and the
 * owner is not, and the other card takes its fallback slug. `reslugs` lists
 * existing rows that lose their slug to an incoming card.
 */
function resolveSlugs(
  incoming: Map<string, CardCreateData>,
  existing: readonly ExistingCardRow[],
): { slugByName: Map<string, string | null>; reslugs: CardReslug[] } {
  const owners = new Map<string, SlugOwner>();
  for (const e of existing) {
    if (e.nameSlug === null) continue;
    owners.set(e.nameSlug, {
      name: e.name,
      playable: isPlayable(e.legalities),
      id: e.id,
    });
  }

  const slugByName = new Map<string, string | null>();
  const reslugs: CardReslug[] = [];
  for (const [name, create] of incoming) {
    const slug = create.nameSlug ?? null;
    if (slug === null) {
      slugByName.set(name, null);
      continue;
    }
    const owner = owners.get(slug);
    const playable = isPlayable(create.legalities);
    if (owner === undefined || owner.name === name) {
      owners.set(slug, { name, playable, id: owner?.id });
      slugByName.set(name, slug);
      continue;
    }
    if (owner.playable || !playable) {
      slugByName.set(name, fallbackSlug(slug, name));
      continue;
    }
    const demoted = fallbackSlug(slug, owner.name);
    logWarn(
      { source: "scryfall.diff", slug, kept: name, moved: owner.name },
      "slug reassigned to a playable card",
    );
    if (owner.id !== undefined) {
      reslugs.push({ id: owner.id, previousSlug: slug, nameSlug: demoted });
    }
    if (slugByName.has(owner.name)) slugByName.set(owner.name, demoted);
    owners.set(slug, { name, playable, id: undefined });
    slugByName.set(name, slug);
  }
  return { slugByName, reslugs };
}

/**
 * Split incoming cards into insert / update / unchanged buckets vs. the
 * given existing rows. Every card is written: one whose slug belongs to a
 * different card is stored under its fallback slug.
 */
export function diffCards(
  incoming: Map<string, CardCreateData>,
  existing: readonly ExistingCardRow[],
): CardDiff {
  const existingByName = new Map(existing.map((e) => [e.name, e] as const));
  const { slugByName, reslugs } = resolveSlugs(incoming, existing);
  const reslugById = new Map(reslugs.map((r) => [r.id, r.nameSlug] as const));

  const diff: CardDiff = {
    reslugs,
    toInsert: [],
    toUpdate: [],
    unchangedIds: new Map(),
    updateIds: new Map(),
  };

  for (const [name, incomingCard] of incoming) {
    const create = { ...incomingCard, nameSlug: slugByName.get(name) ?? null };
    const found = existingByName.get(name);
    if (!found) {
      diff.toInsert.push(create);
      continue;
    }
    const storedSlug = reslugById.get(found.id) ?? found.nameSlug;
    if (found.version !== create.version || storedSlug !== create.nameSlug) {
      diff.toUpdate.push(create);
      diff.updateIds.set(name, found.id);
    } else {
      diff.unchangedIds.set(name, found.id);
    }
  }
  return diff;
}

/**
 * Split incoming printings into insert / update / unchanged buckets vs. the
 * given existing rows (keyed by `scryfallId`).
 */
export function diffPrintings(
  incoming: readonly PrintingCreateData[],
  existing: readonly ExistingPrintingRow[],
): PrintingDiff {
  const versionById = new Map(
    existing.map((e) => [e.scryfallId, e.version] as const),
  );

  const diff: PrintingDiff = { toInsert: [], toUpdate: [], unchanged: 0 };
  for (const p of incoming) {
    const v = versionById.get(p.scryfallId);
    if (v === undefined) diff.toInsert.push(p);
    else if (v !== p.version) diff.toUpdate.push(p);
    else diff.unchanged += 1;
  }
  return diff;
}
