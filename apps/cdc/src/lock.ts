import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { listIfExists, parseJson, readIfExists } from "#cdc/files";

const HolderSchema = z.object({
  pid: z.number().int(),
  processIdentity: z.string(),
  label: z.string(),
});

type LockHolder = z.infer<typeof HolderSchema>;

// Returns a value unique to the running process, so a reused pid is not mistaken for it.
type IdentifyProcess = (pid: number) => Promise<string | null>;

type LockResult =
  | { acquired: true; release(): Promise<void> }
  | { acquired: false; holder: LockHolder };

interface Claim {
  path: string;
  holder: LockHolder;
  live: boolean;
}

async function readClaims(
  file: string,
  identify: IdentifyProcess,
): Promise<Claim[]> {
  const claims: Claim[] = [];
  for (const name of await listIfExists(path.dirname(file))) {
    if (!name.startsWith(path.basename(file))) continue;
    const claim = path.join(path.dirname(file), name);
    const raw = await readIfExists(claim);
    if (raw === null) continue;
    const parsed = HolderSchema.safeParse(parseJson(claim, raw));
    if (!parsed.success) {
      throw new Error(`${claim} is not a valid CDC lock file`);
    }
    const holder = parsed.data;
    const live = (await identify(holder.pid)) === holder.processIdentity;
    claims.push({ path: claim, holder, live });
  }
  return claims;
}

export async function readLockHolder(
  file: string,
  identify: IdentifyProcess,
): Promise<LockHolder | null> {
  const claims = await readClaims(file, identify);
  return claims.find((claim) => claim.live)?.holder ?? null;
}

/**
 * Every process publishes its own uniquely named claim beside `file` and only
 * then looks for others, so of two competing processes at least one sees the
 * other and backs off. Both may back off. No process ever replaces another's
 * claim, so removing a dead one cannot remove a live one.
 */
export async function acquireLock({
  file,
  pid,
  label,
  identify,
}: {
  file: string;
  pid: number;
  label: string;
  identify: IdentifyProcess;
}): Promise<LockResult> {
  const processIdentity = await identify(pid);
  if (!processIdentity) throw new Error(`Cannot identify process ${pid}`);

  const id = randomUUID();
  const own = `${file}.${id}`;
  const temporary = path.join(path.dirname(file), `.${id}.tmp`);
  const holder: LockHolder = { pid, processIdentity, label };
  const release = () => fs.rm(own, { force: true });

  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temporary, JSON.stringify(holder));
  await fs.rename(temporary, own);
  try {
    const others = (await readClaims(file, identify)).filter(
      (claim) => claim.path !== own,
    );
    const live = others.find((claim) => claim.live);
    if (live) {
      await release();
      return { acquired: false, holder: live.holder };
    }
    for (const dead of others) await fs.rm(dead.path, { force: true });
    return { acquired: true, release };
  } catch (err) {
    await release();
    throw err;
  }
}
