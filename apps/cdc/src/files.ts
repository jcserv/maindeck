import fs from "node:fs/promises";
import path from "node:path";

export function resolveFromInvocation(file: string): string {
  return path.resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
}

export function readIfExists(file: string): Promise<string | null> {
  return fs.readFile(file, "utf8").catch(ifMissing(null));
}

export function listIfExists(directory: string): Promise<string[]> {
  return fs.readdir(directory).catch(ifMissing<string[]>([]));
}

function ifMissing<T>(fallback: T): (err: unknown) => T {
  return (err) => {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return fallback;
    }
    throw err;
  };
}

export function parseJson(file: string, raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${file} is not valid JSON`, { cause: err });
  }
}
