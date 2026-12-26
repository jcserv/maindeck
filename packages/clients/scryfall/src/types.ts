import { z } from "zod";
import { ScryfallCardSchema } from "./schema";

export type ScryfallCard = z.infer<typeof ScryfallCardSchema>;

export type LegalityStatus = "legal" | "not_legal" | "banned" | "restricted";
