import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { normalizeBlocklistEntry, senderSchema } from "@/lib/prospecting/model";
import { failure, jsonBody, badRequest, refuseForeignOrigin } from "@/lib/prospecting/http";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** /api/discovery - Client Discovery state. Drafts and scores only: nothing here sends anything. */
export async function GET() {
  try {
    return NextResponse.json(await readDiscoveryStore());
  } catch (error) {
    return failure(error);
  }
}

function mergeBlocklist(current: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removed = new Set(remove.map(normalizeBlocklistEntry));
  const kept = current.filter((entry) => !removed.has(normalizeBlocklistEntry(entry)));
  return [...new Set([...kept, ...add.map(normalizeBlocklistEntry).filter(Boolean)])];
}

const patchSchema = z.object({ sender: senderSchema.optional(), add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() });

/** PATCH { sender?, add?, remove? } - the sender identity, and entries to add to or remove from the do-not-contact list. The list is merged here, never replaced from the client's copy. */
export async function PATCH(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const parsed = patchSchema.safeParse(await jsonBody(request));
  if (!parsed.success || (!parsed.data.sender && !parsed.data.add && !parsed.data.remove)) return badRequest("Send { sender } or { add, remove }.");
  try {
    const store = await updateDiscoveryStore((current) => ({
      ...current,
      sender: parsed.data.sender ?? current.sender,
      blocklist: mergeBlocklist(current.blocklist, parsed.data.add ?? [], parsed.data.remove ?? [])
    }));
    return NextResponse.json(store);
  } catch (error) {
    return failure(error);
  }
}
