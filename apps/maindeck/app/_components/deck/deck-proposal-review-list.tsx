"use client";

import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  approveDeckProposal,
  rejectDeckProposal,
} from "@/app/_actions/deck/collaboration";
import type { DeckProposalView } from "@maindeck/lib/deck/collaboration/service";
import { groupDeltasByZone } from "@maindeck/lib/deck/revision/group-deltas";
import { squashDeltas } from "@maindeck/lib/deck/revision/deltas";
import type { Zone } from "@maindeck/db/generated/prisma/enums";

interface DeckProposalReviewListProps {
  deckId: string;
  proposals: DeckProposalView[];
}

const ZONE_LABEL: Record<Zone, string> = {
  MAINBOARD: "Mainboard",
  SIDEBOARD: "Sideboard",
  CONSIDERING: "Considering",
  COMMANDER: "Commander",
  COMPANION: "Companion",
};

const STATUS_LABEL: Record<DeckProposalView["status"], string> = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export function DeckProposalReviewList({
  deckId,
  proposals,
}: DeckProposalReviewListProps) {
  const pending = proposals.filter((p) => p.status === "PENDING");
  const resolved = proposals.filter((p) => p.status !== "PENDING");

  if (proposals.length === 0) {
    return (
      <div className="flex h-[120px] items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">
        No proposals yet
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Pending ({pending.length})
        </h2>
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to review.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {pending.map((p) => (
              <ProposalCard key={p.id} deckId={deckId} proposal={p} />
            ))}
          </ul>
        )}
      </div>

      {resolved.length > 0 && (
        <div className="flex flex-col gap-4">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Resolved
          </h2>
          <ul className="flex flex-col gap-4">
            {resolved.map((p) => (
              <ProposalCard key={p.id} deckId={deckId} proposal={p} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ProposalCard({
  deckId,
  proposal,
}: {
  deckId: string;
  proposal: DeckProposalView;
}) {
  const router = useRouter();
  const grouped = groupDeltasByZone(squashDeltas(proposal.changes));

  return (
    <li className="rounded-md border bg-card">
      <header className="flex items-center justify-between gap-4 px-4 py-3 border-b">
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-sm font-medium truncate">
            {proposal.proposer.username}
          </span>
          <time
            dateTime={new Date(proposal.createdAt).toISOString()}
            className="text-xs text-muted-foreground"
          >
            {new Date(proposal.createdAt).toLocaleString()}
          </time>
        </div>
        {proposal.status === "PENDING" ? (
          <div className="flex items-center gap-2 shrink-0">
            <RejectProposalButton
              deckId={deckId}
              proposalId={proposal.id}
              onResolved={() => router.refresh()}
            />
            <ApproveProposalButton
              deckId={deckId}
              proposalId={proposal.id}
              onResolved={() => router.refresh()}
            />
          </div>
        ) : (
          <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {STATUS_LABEL[proposal.status]}
          </span>
        )}
      </header>

      <div className="flex flex-col gap-3 px-4 py-3">
        {proposal.message && (
          <p className="text-sm text-muted-foreground italic">
            &ldquo;{proposal.message}&rdquo;
          </p>
        )}
        {grouped.map(({ zone, deltas }) => (
          <div key={zone} className="flex flex-col gap-1">
            {grouped.length > 1 && (
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                {ZONE_LABEL[zone]}
              </div>
            )}
            <ul className="flex flex-col gap-0.5 text-sm">
              {deltas.map((d) => (
                <li
                  key={`${d.cardId}-${d.zone}`}
                  className="flex items-center gap-2 tabular-nums"
                >
                  <span
                    className={
                      d.delta > 0
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-red-600 dark:text-red-400 font-medium"
                    }
                  >
                    {d.delta > 0 ? `+${d.delta}` : d.delta}
                  </span>
                  <span>{d.cardName || `Card #${d.cardId}`}</span>
                  {d.categories.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      ({d.categories.join(", ")})
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </li>
  );
}

function ApproveProposalButton({
  deckId,
  proposalId,
  onResolved,
}: {
  deckId: string;
  proposalId: string;
  onResolved: () => void;
}) {
  async function handleApprove() {
    await approveDeckProposal(deckId, proposalId);
    onResolved();
  }

  return (
    <ConfirmDialog
      title="Approve this proposal?"
      description="The proposed changes will be applied to the deck and recorded as a new revision, credited to the proposer."
      confirmLabel="Approve"
      pendingLabel="Approving…"
      variant="default"
      trigger={
        <Button type="button" size="sm">
          <Check className="size-3.5" aria-hidden />
          Approve
        </Button>
      }
      onConfirm={handleApprove}
    />
  );
}

function RejectProposalButton({
  deckId,
  proposalId,
  onResolved,
}: {
  deckId: string;
  proposalId: string;
  onResolved: () => void;
}) {
  async function handleReject() {
    await rejectDeckProposal(deckId, proposalId);
    onResolved();
  }

  return (
    <ConfirmDialog
      title="Reject this proposal?"
      description="The proposal will be marked rejected. The deck will not be changed."
      confirmLabel="Reject"
      pendingLabel="Rejecting…"
      variant="outline"
      trigger={
        <Button type="button" variant="outline" size="sm">
          <X className="size-3.5" aria-hidden />
          Reject
        </Button>
      }
      onConfirm={handleReject}
    />
  );
}
