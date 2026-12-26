import "server-only";
import { archidektSource } from "./archidekt";
import { moxfieldSource } from "./moxfield";
import type { ExternalDeckSource } from "./types";

const externalSources: readonly ExternalDeckSource[] = [
  archidektSource,
  moxfieldSource,
];

export function getSourceForUrl(url: string): ExternalDeckSource | null {
  return externalSources.find((s) => s.detect(url)) ?? null;
}

export { ExternalFetchError } from "./types";
