"use client";

import { useState, useTransition } from "react";
import { GripVertical, Trash2 } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { MoveCardMenu } from "@/app/_components/builder/move-card-menu";
import { PrintingPicker } from "@/app/_components/builder/printing-picker";
import {
  CardRowName,
  CardRowTrailingMeta,
  isInteractiveTarget,
  resolveRowPrintingId,
  useCardRowShared,
  type CardRowProps,
} from "@/app/_components/builder/card-row";
import { DEFAULT_DECK_VIEW_OPTIONS } from "@/app/_components/builder/decklist-view-options";
import { useRowSelection } from "@/app/_components/builder/bulk-selection";
import {
  type PreviewCard,
  useDeckPreview,
} from "@/app/_components/deck/deck-preview-pane";
import { cn } from "@/components/cn";
import {
  updateCardQuantity,
  removeCardFromDeck,
} from "@maindeck/lib/deck/card/editor-actions";
import { moveCardTo, setCardCategories } from "@/app/_actions/deck/categories";
import type { Zone } from "@maindeck/db/generated/prisma/enums";

const ROW_ZONE_BY_KEY: Record<string, Zone> = {
  "1": "COMMANDER",
  "2": "MAINBOARD",
  "3": "SIDEBOARD",
  "4": "CONSIDERING",
  "5": "COMPANION",
};

function shouldIgnoreRowKeyEvent(e: React.KeyboardEvent<HTMLLIElement>): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const target = e.target;
  if (!(target instanceof HTMLElement)) return false;

  // Ignore if target is not the row root and is an interactive/focusable element
  if (target !== e.currentTarget) {
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "A" || tag === "SELECT") return true;
    if (target.isContentEditable) return true;
    if (target.hasAttribute("tabindex")) return true;
    const role = target.getAttribute("role");
    if (role === "button" || role === "menuitem") return true;
  }

  return false;
}

function handleRowKeyDown(
  e: React.KeyboardEvent<HTMLLIElement>,
  opts: {
    dc: { quantity: number; zone: Zone };
    preview: ReturnType<typeof useDeckPreview>;
    previewPayload: PreviewCard;
    rowRef: React.RefObject<HTMLElement | null>;
    changeQty: (n: number) => void;
    moveToZone: (z: Zone) => void;
    remove: () => void;
    setPrintingPickerOpen: (v: boolean) => void;
  },
) {
  if (shouldIgnoreRowKeyEvent(e)) return;

  if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
    e.preventDefault();
    opts.preview?.openDetail(opts.previewPayload, opts.rowRef.current);
    return;
  }

  if (e.key === "+" || e.key === "=") {
    e.preventDefault();
    opts.changeQty(opts.dc.quantity + 1);
    return;
  }
  if (e.key === "-") {
    if (opts.dc.quantity <= 1) return;
    e.preventDefault();
    opts.changeQty(opts.dc.quantity - 1);
    return;
  }

  const zone = ROW_ZONE_BY_KEY[e.key];
  if (zone) {
    if (zone === opts.dc.zone) return;
    e.preventDefault();
    opts.moveToZone(zone);
    return;
  }

  if (e.key === "p" || e.key === "P") {
    e.preventDefault();
    opts.setPrintingPickerOpen(true);
    return;
  }

  if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    opts.remove();
  }
}

function RowLeadingSlot({
  dc,
  selecting,
  selected,
  dragHandleProps,
}: {
  dc: CardRowProps["dc"];
  selecting: boolean;
  selected: boolean;
  dragHandleProps: React.HTMLAttributes<HTMLButtonElement>;
}) {
  if (selecting) {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center">
        <Checkbox
          data-row-select
          checked={selected}
          aria-label={`Select ${dc.card.name}`}
        />
      </span>
    );
  }
  if (dc.isSecondary) {
    return <span className="hidden md:inline-flex size-5 shrink-0" aria-hidden />;
  }
  return (
    <button
      type="button"
      aria-label={`Drag ${dc.card.name}`}
      {...dragHandleProps}
      className="hidden md:inline-flex size-5 shrink-0 items-center justify-center text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 cursor-grab active:cursor-grabbing"
    >
      <GripVertical className="size-3.5" aria-hidden />
    </button>
  );
}

export function CardRowSortable({
  dc,
  deckId,
  format,
  subcategories,
  commanderSet = false,
  dispatch,
  showPrintingMeta: _showPrintingMeta,
  viewerId,
  ownership,
  viewOptions = DEFAULT_DECK_VIEW_OPTIONS,
  sortableId,
}: Omit<CardRowProps, "isOwner"> & { sortableId?: string }) {
  const [isPending, startTransition] = useTransition();
  const [printingPickerOpen, setPrintingPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { preview, rowRef, searchClasses, searchAttrs, previewPayload, legality } =
    useCardRowShared(dc, format);
  const rowSelection = useRowSelection(dc);
  const { selecting, selected } = rowSelection;

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: sortableId ?? dc.id,
    // Ghost (secondary-membership) entries are display-only: not draggable.
    disabled: (dc.isSecondary ?? false) || selecting,
    data: { kind: "card", zone: dc.zone, category: dc.categories[0] ?? null },
  });

  const dragStyle = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
  };

  const ownershipBadgePrintingId = resolveRowPrintingId(dc);

  function changeQty(next: number) {
    startTransition(async () => {
      dispatch({ type: "update", deckCardId: dc.id, quantity: next });
      await updateCardQuantity(deckId, dc.id, next);
    });
  }

  function remove() {
    startTransition(async () => {
      dispatch({ type: "remove", deckCardId: dc.id });
      await removeCardFromDeck(deckId, dc.id);
    });
  }

  // Ghost rows list the card under a secondary category. Their Trash strips
  // only that membership; the card stays in the deck under its other
  // categories. Full deletion remains the primary row's job.
  function removeMembership() {
    const next = dc.categories.filter((c) => c !== dc.sectionCategory);
    startTransition(async () => {
      dispatch({
        type: "move",
        deckCardId: dc.id,
        zone: "MAINBOARD",
        categories: next,
      });
      await setCardCategories(deckId, dc.id, next);
    });
  }

  function moveToZone(nextZone: Zone) {
    if (nextZone === dc.zone) return;
    startTransition(async () => {
      dispatch({
        type: "move",
        deckCardId: dc.id,
        zone: nextZone,
        categories: [],
      });
      await moveCardTo(deckId, dc.id, nextZone, null);
    });
  }

  function onRowClickCapture(e: React.MouseEvent<HTMLLIElement>) {
    const target = e.target instanceof Element ? e.target : null;
    const selectable = target?.closest("[data-row-name], [data-row-select]");
    if (isInteractiveTarget(target) && !selectable) return;
    if (rowSelection.onClick(e)) e.stopPropagation();
  }

  function onRowClick(e: React.MouseEvent<HTMLLIElement>) {
    if (isInteractiveTarget(e.target)) return;
    preview?.openDetail(previewPayload, rowRef.current);
  }

  function onRowKeyDown(e: React.KeyboardEvent<HTMLLIElement>) {
    // Keyboard delete mirrors the Trash button: a ghost (secondary) row strips
    // only its membership, a primary row deletes the whole DeckCard.
    handleRowKeyDown(e, {
      dc,
      preview,
      previewPayload,
      rowRef,
      changeQty,
      moveToZone,
      remove: dc.isSecondary ? removeMembership : remove,
      setPrintingPickerOpen,
    });
  }

  const li = (
    <li
      ref={(node) => {
        rowRef.current = node;
        setNodeRef(node);
      }}
      style={dragStyle}
      {...searchAttrs}
      {...rowSelection.attrs}
      data-deck-row
      tabIndex={-1}
      className={cn(
        "group/row @container/row flex items-center gap-1 text-sm py-0.5 cursor-default break-inside-avoid hover:bg-accent/20 hover:ring-1 hover:ring-ring hover:rounded-sm focus-visible:outline-none focus-visible:bg-accent/20 focus-visible:ring-1 focus-visible:ring-ring focus-visible:rounded-sm",
        isPending && "opacity-50",
        dc.isSecondary && "opacity-50",
        searchClasses,
        "data-selected:bg-primary/10 data-selected:ring-1 data-selected:ring-primary data-selected:rounded-sm",
      )}
      onMouseEnter={() => preview?.preview(previewPayload)}
      onFocus={() => preview?.preview(previewPayload)}
      onClickCapture={onRowClickCapture}
      onClick={onRowClick}
      onContextMenu={(e) => {
        if (!viewerId) return;
        e.preventDefault();
        setMenuOpen(true);
      }}
      onKeyDown={onRowKeyDown}
    >
      <RowLeadingSlot
        dc={dc}
        selecting={selecting}
        selected={selected}
        dragHandleProps={{ ...attributes, ...listeners }}
      />

      <span
        className="w-5 text-right text-muted-foreground font-mono text-xs tabular-nums shrink-0 select-none"
        aria-label={`Quantity: ${dc.quantity}`}
      >
        {dc.quantity}
      </span>

      <CardRowName
        dc={dc}
        format={format}
        legality={legality}
        onOpen={() => preview?.openDetail(previewPayload, rowRef.current)}
      />

      <CardRowTrailingMeta
        dc={dc}
        viewerId={viewerId}
        ownership={ownership}
        viewOptions={viewOptions}
        manaCostClassName="shrink-0 hidden @[220px]/row:inline-flex"
      />

      <PrintingPicker
        deckId={deckId}
        deckCardId={dc.id}
        cardId={dc.card.id}
        cardName={dc.card.name}
        currentPrintingId={dc.printingId ?? null}
        currentIsFoil={dc.isFoil}
        open={printingPickerOpen}
        onOpenChange={setPrintingPickerOpen}
        trigger={<span className="hidden" aria-hidden />}
      />

      <MoveCardMenu
        deckId={deckId}
        deckCardId={dc.id}
        cardName={dc.card.name}
        currentZone={dc.zone}
        commanderSet={commanderSet}
        currentCategories={dc.categories}
        subcategories={subcategories}
        quantity={dc.quantity}
        onQuantityChange={changeQty}
        dispatch={dispatch}
        onChangePrinting={() => setPrintingPickerOpen(true)}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        inventory={{
          printingId: ownershipBadgePrintingId,
          isFoil: dc.isFoil,
          ownershipState: ownership?.state ?? "NOT_OWNED",
          isPinned: dc.printingId !== null,
        }}
      />

      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={
          dc.isSecondary
            ? `Remove ${dc.card.name} from ${dc.sectionCategory}`
            : `Remove ${dc.card.name} from deck`
        }
        disabled={isPending}
        onClick={dc.isSecondary ? removeMembership : remove}
        className="size-11 shrink-0 md:size-7 text-muted-foreground hover:text-destructive"
      >
        <Trash2 aria-hidden />
      </Button>
    </li>
  );

  return li;
}
