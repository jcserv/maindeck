"use client";

import { useSyncExternalStore } from "react";

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function readHashToken(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("token");
}

function readPendingToken(): undefined {
  return undefined;
}

export function useHashToken(): string | null | undefined {
  return useSyncExternalStore(subscribeToHash, readHashToken, readPendingToken);
}
