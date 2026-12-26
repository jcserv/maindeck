import type { Format, Zone } from "@maindeck/db/generated/prisma/enums";
import type { ExternalSource } from "../external-deck-url";

type ExternalEntry = {
  name: string;
  quantity: number;
  zone: Zone;
};

export type ExternalDeckRaw = {
  name: string;
  format: Format;
  entries: ExternalEntry[];
};

export interface ExternalDeckSource {
  readonly id: ExternalSource;
  detect(url: string): boolean;
  fetch(url: string): Promise<ExternalDeckRaw>;
}

type CachedFetchInit = RequestInit & { next?: { revalidate?: number } };

export const EXTERNAL_DECK_FETCH_INIT: CachedFetchInit = {
  next: { revalidate: 300 },
};

export class ExternalFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExternalFetchError";
  }
}
