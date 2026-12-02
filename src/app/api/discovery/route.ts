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

const patchSchema = z.object({ sender: senderSchema.optional(), blocklist: z.array(z.string()).optional() });

/** PATCH { sender?, blocklist? } - the sender identity and the do-not-contact list. */
export async function PATCH(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const parsed = patchSchema.safeParse(await jsonBody(request));
  if (!parsed.success || (!parsed.data.sender && !parsed.data.blocklist)) return badRequest("Send { sender } or { blocklist }.");
  try {
    const store = await updateDiscoveryStore((current) => ({
      ...current,
      sender: parsed.data.sender ?? current.sender,
      blocklist: parsed.data.blocklist ? [...new Set(parsed.data.blocklist.map(normalizeBlocklistEntry).filter(Boolean))] : current.blocklist
    }));
    return NextResponse.json(store);
  } catch (error) {
    return failure(error);
  }
}
