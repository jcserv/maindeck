const FORCED_DRAIN_AFTER_MS = 24 * 60 * 60 * 1000;

export interface EndpointActivity {
  marginMs: number;
  lastActiveAt(): Promise<Date>;
}

interface GateDecision {
  run: boolean;
  reason: string;
}

export async function decideGate({
  now,
  lastDrainEndedAt,
  activity,
}: {
  now: Date;
  lastDrainEndedAt: Date | null;
  activity: EndpointActivity | null;
}): Promise<GateDecision> {
  if (!activity) return { run: true, reason: "source has no activity gate" };
  if (!lastDrainEndedAt) {
    return { run: true, reason: "no drain has completed yet" };
  }
  if (now.getTime() - lastDrainEndedAt.getTime() >= FORCED_DRAIN_AFTER_MS) {
    return { run: true, reason: "last completed drain is 24 hours old" };
  }

  const lastActiveAt = await activity.lastActiveAt();
  const run =
    lastActiveAt.getTime() > lastDrainEndedAt.getTime() + activity.marginMs;
  return {
    run,
    reason:
      `endpoint last active ${lastActiveAt.toISOString()}, ` +
      `last drain ended ${lastDrainEndedAt.toISOString()}`,
  };
}
