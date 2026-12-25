"use client";

import { useState, useTransition, type ReactNode } from "react";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useOptimistic } from "react";
import type { Zone } from "@maindeck/db/generated/prisma/enums";
import { moveCardTo } from "@/app/_actions/deck/categories";
import { DecklistDnd } from "@/app/_components/builder/decklist-dnd";
import { SideboardConsideringDnd } from "@/app/_components/builder/sideboard-considering-dnd";
import { BulkSelectionProvider } from "@/app/_components/builder/bulk-selection";
import { BulkActionBar } from "@/app/_components/builder/bulk-action-bar";
import {
  applyZoneOptimistic,
  type Deck,
  type DeckCard,
  type ZoneAction,
} from "@maindeck/lib/deck/zone-view";
import type { ViewerHolding } from "@maindeck/lib/inventory/state";

interface DroppableData {
  zone: Zone;
  category: string | null;
}

interface DeckBuilderOwnerProps {
  deck: Deck;
  children: (
    cards: DeckCard[],
    dispatch: (action: ZoneAction) => void,
    lists: ReactNode,
  ) => ReactNode;
  viewerId?: string | undefined;
  viewerHoldings?: ViewerHolding[] | undefined;
}

export function DeckBuilderOwner({
  deck,
  children,
  viewerId,
  viewerHoldings,
}: DeckBuilderOwnerProps) {
  const [cards, dispatch] = useOptimistic(deck.cards, applyZoneOptimistic);
  const [, startTransition] = useTransition();
  const [draggingCard, setDraggingCard] = useState<DeckCard | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  function onDragStart(event: DragStartEvent) {
    const id = String(event.active.id);
    setDraggingCard(cards.find((c) => c.id === id) ?? null);
  }

  function onDragEnd(event: DragEndEvent) {
    setDraggingCard(null);
    const { active, over } = event;
    if (!over) return;

    const target = over.data.current as DroppableData | undefined;
    if (!target) return;
    const deckCardId = String(active.id);
    const source = cards.find((c) => c.id === deckCardId);
    if (!source) return;
    const sourcePrimary = source.categories[0] ?? null;
    if (source.zone === target.zone && sourcePrimary === target.category)
      return;

    // Dropping on a category section makes it the primary while preserving
    // the other memberships; dropping on Uncategorized (or another zone)
    // clears them. Mirrors the `moveCardTo` server action.
    const nextCategories =
      target.zone !== "MAINBOARD" || target.category === null
        ? []
        : [
            target.category,
            ...source.categories.filter((name) => name !== target.category),
          ];

    startTransition(async () => {
      dispatch({
        type: "move",
        deckCardId,
        zone: target.zone,
        categories: nextCategories,
      });
      await moveCardTo(deck.id, deckCardId, target.zone, target.category);
    });
  }

  const lists = (
    <>
      <DecklistDnd
        deck={deck}
        cards={cards}
        dispatch={dispatch}
        isOwner
        viewerId={viewerId}
        viewerHoldings={viewerHoldings}
      />
      <SideboardConsideringDnd
        deck={deck}
        cards={cards}
        dispatch={dispatch}
        isOwner
        viewerId={viewerId}
        viewerHoldings={viewerHoldings}
      />
    </>
  );

  const subcategories = [...deck.categories]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => c.name);

  return (
    <BulkSelectionProvider cards={cards}>
      <DndContext
        id="deck-builder"
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        {children(cards, dispatch, lists)}
        <DragOverlay>
          {draggingCard ? (
            <div className="bg-popover border rounded-md px-2 py-1 text-sm shadow-lg">
              {draggingCard.card.name}
            </div>
          ) : null}
        </DragOverlay>
        <BulkActionBar
          deckId={deck.id}
          cards={cards}
          dispatch={dispatch}
          subcategories={subcategories}
          commanderSet={cards.some((c) => c.zone === "COMMANDER")}
        />
      </DndContext>
    </BulkSelectionProvider>
  );
}
