import { parseArchidektDeckId } from "@maindeck/client-archidekt/url";
import { parseMoxfieldDeckId } from "@maindeck/client-moxfield/url";

export type ExternalSource = "moxfield" | "archidekt";

export function detectExternalSource(raw: string): ExternalSource | null {
  if (parseMoxfieldDeckId(raw) !== null) return "moxfield";
  if (parseArchidektDeckId(raw) !== null) return "archidekt";
  return null;
}

export function isExternalDeckUrl(raw: string): boolean {
  return detectExternalSource(raw) !== null;
}
