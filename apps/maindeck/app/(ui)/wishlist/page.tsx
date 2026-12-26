import { Suspense } from "react";
import { connection } from "next/server";
import { ArrowUpRight } from "lucide-react";
import { Eyebrow } from "@/components/ui/eyebrow";
import { requireSession } from "@maindeck/lib/auth/session";
import { getOrCreateWishlistDeck } from "@maindeck/lib/deck/wishlist-deck";
import { getDeckById } from "@maindeck/lib/deck/queries";
import { getViewerHoldingsForDeck } from "@maindeck/lib/inventory/queries";
import { DeckBuilder } from "@/app/_components/builder/deck-builder";
import { DeckRouteBridge } from "@/app/_components/header-search/header-search-context";
import { DeckVisibilityPicker } from "@/app/_components/deck/deck-visibility-picker";
import Link from "@/app/_components/link";

async function WishlistContent() {
  // Runtime boundary — keep the `use cache` DB reads out of the build-time
  // prerender so `next build` never opens a Neon connection. See sitemap.ts.
  await connection();
  const { userId } = await requireSession();
  const deckId = await getOrCreateWishlistDeck(userId);
  const [deck, viewerHoldings] = await Promise.all([
    getDeckById(deckId),
    getViewerHoldingsForDeck(deckId, userId),
  ]);
  if (!deck) return null;

  return (
    <div className="flex flex-col gap-8">
      <DeckRouteBridge deckId={deck.id} isOwner />
      <div>
        <Eyebrow className="mb-3">Saved</Eyebrow>
        <h1 className="text-5xl font-medium leading-none tracking-tight">
          Wishlist
        </h1>
        <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
          <DeckVisibilityPicker
            deckId={deck.id}
            visibility={deck.visibility}
            descriptions={{
              PUBLIC: "Anyone with the link; others can like and save it",
            }}
          />
          {deck.visibility !== "PRIVATE" && (
            <Link
              href={`/deck/${deck.id}`}
              className="inline-flex items-center gap-1 hover:text-foreground"
            >
              View shared page
              <ArrowUpRight className="size-3" aria-hidden />
            </Link>
          )}
        </div>
      </div>
      <DeckBuilder
        deck={deck}
        isOwner
        viewerId={userId}
        viewerHoldings={viewerHoldings}
        toolbar={{ addLands: false, addPackage: false, autoCategorize: false }}
      />
    </div>
  );
}

export default function WishlistPage() {
  return (
    <div className="px-4 md:px-8 py-6 max-w-[1800px] mx-auto">
      <Suspense
        fallback={
          <div className="flex flex-col gap-4">
            <div className="h-12 w-60 rounded-md bg-muted animate-pulse" />
            <div className="h-[40px]" aria-hidden />
          </div>
        }
      >
        <WishlistContent />
      </Suspense>
    </div>
  );
}
