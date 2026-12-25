// Exhaustiveness guard for discriminated-union switches. TypeScript narrows the
// `value` parameter to `never` when all variants are handled; at runtime it
// throws so a forgotten case is caught immediately rather than silently no-oping.
export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
