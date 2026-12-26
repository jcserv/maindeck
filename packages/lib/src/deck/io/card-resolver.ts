import { prisma } from "@maindeck/db";
import { runWithConcurrency } from "@maindeck/utils/concurrency";
import type { ParsedCard } from "./parse";

const FUZZY_CONCURRENCY = 25;

export type Match =
  | { kind: "exact" }
  | { kind: "fuzzy"; confidence: number }
  | { kind: "ambiguous"; candidates: { id: number; name: string }[] }
  | { kind: "none" };

type CardResolution = {
  parsed: ParsedCard;
  cardId: number | null;
  matchedName: string | null;
  match: Match;
  /** Warnings emitted during resolution (e.g. accepted fuzzy substitutions). */
  warnings: string[];
};

const FUZZY_PREFIX_LEN = 4;
const FUZZY_TAKE = 100;
const FUZZY_MIN_CONFIDENCE = 0.85;

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j]! + 1,
        curr[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = curr;
  }
  return prev[b.length]!;
}

/**
 * Pick the prefix candidate with the lowest edit distance to the target.
 * Returns undefined when no candidate shares the prefix or the top two tie
 * (ambiguous, so substituting either would be a guess).
 */
function pickClosest(
  target: string,
  candidates: ReadonlyArray<{ id: number; name: string }>,
): { id: number; name: string } | undefined {
  const ranked = candidates
    .filter((c) =>
      c.name.toLowerCase().startsWith(target.slice(0, FUZZY_PREFIX_LEN)),
    )
    .map((c) => ({ c, d: editDistance(c.name.toLowerCase(), target) }))
    .sort((x, y) => x.d - y.d);
  if (ranked.length > 1 && ranked[0]!.d === ranked[1]!.d) return undefined;
  return ranked[0]?.c;
}

function fuzzyConfidence(matchedName: string, target: string): number {
  const dist = editDistance(matchedName.toLowerCase(), target);
  return Math.max(0, 1 - dist / Math.max(matchedName.length, target.length, 1));
}

/**
 * Resolve parsed card names to canonical Card rows. Tries exact (case-insensitive)
 * first, then a edit-distance fuzzy match per unmatched name.
 */
export async function resolveCardNames(
  parsed: readonly ParsedCard[],
): Promise<CardResolution[]> {
  const names = [...new Set(parsed.map((c) => c.name))];

  const exactMatches = await prisma.card.findMany({
    where: { name: { in: names, mode: "insensitive" } },
    select: { id: true, name: true },
  });

  const exactByLower = new Map<string, { id: number; name: string }>();
  for (const card of exactMatches) {
    exactByLower.set(card.name.toLowerCase(), card);
  }

  const unresolved = names.filter((n) => !exactByLower.has(n.toLowerCase()));

  const fuzzyByLower = new Map<string, { id: number; name: string }>();
  if (unresolved.length > 0) {
    const fuzzyResults = await runWithConcurrency(
      unresolved,
      FUZZY_CONCURRENCY,
      (name) =>
        prisma.card.findMany({
          where: {
            name: {
              startsWith: name.slice(0, FUZZY_PREFIX_LEN),
              mode: "insensitive",
            },
          },
          select: { id: true, name: true },
          take: FUZZY_TAKE,
        }),
    );

    for (let i = 0; i < unresolved.length; i++) {
      const rawName = unresolved[i];
      const candidates = fuzzyResults[i];
      /* v8 ignore next */
      if (rawName === undefined || candidates === undefined) continue;
      const target = rawName.toLowerCase();
      const best = pickClosest(target, candidates);
      if (best) fuzzyByLower.set(target, best);
    }
  }

  return parsed.map((card) => {
    const lower = card.name.toLowerCase();
    const exact = exactByLower.get(lower);
    if (exact) {
      return {
        parsed: card,
        cardId: exact.id,
        matchedName: exact.name,
        match: { kind: "exact" } as Match,
        warnings: [],
      };
    }
    const fuzzy = fuzzyByLower.get(lower);
    if (fuzzy) {
      const confidence = fuzzyConfidence(fuzzy.name, lower);
      if (confidence < FUZZY_MIN_CONFIDENCE) {
        // Low-confidence fuzzy hit — treat as unmatched to avoid silent substitution.
        return {
          parsed: card,
          cardId: null,
          matchedName: null,
          match: { kind: "none" } as Match,
          warnings: [],
        };
      }
      return {
        parsed: card,
        cardId: fuzzy.id,
        matchedName: fuzzy.name,
        match: { kind: "fuzzy", confidence } as Match,
        warnings: [
          `"${card.name}" was not found; substituted "${fuzzy.name}" (fuzzy match)`,
        ],
      };
    }
    return {
      parsed: card,
      cardId: null,
      matchedName: null,
      match: { kind: "none" } as Match,
      warnings: [],
    };
  });
}
