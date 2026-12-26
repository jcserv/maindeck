import type { LegalityStatus } from "@maindeck/adapter-scryfall/types";
import type { Format } from "@maindeck/db/generated/prisma/enums";

/**
 * Maps lowercased Prisma Format keys to their Scryfall legality status.
 * Keys are lowercase to match Scryfall's wire format (e.g. "commander",
 * "standard") rather than the uppercase Prisma enum values.
 */
export type Legalities = Partial<Record<Lowercase<Format>, LegalityStatus>>;
