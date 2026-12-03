import { NextRequest, NextResponse } from "next/server";
import { CONTACT_REFUSED } from "@/lib/prospecting/campaign";
import { isBlocklisted } from "@/lib/prospecting/model";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { buildLeadSample } from "@/lib/prospecting/sample";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { prospectId } - build this lead's free lead sample from public records for their area and save it. Replaces the sample it had. Reads only; nothing is sent. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ prospectId?: unknown }>(request);
  if (typeof body?.prospectId !== "string") return badRequest("Send { prospectId }.");
  try {
    const current = await readDiscoveryStore();
    const prospect = current.prospects.find((entry) => entry.id === body.prospectId);
    if (!prospect) return NextResponse.json({ error: "No prospect with that id." }, { status: 404 });
    if (isBlocklisted(prospect.facts, current.blocklist)) return NextResponse.json({ error: CONTACT_REFUSED }, { status: 409 });
    const leadSample = await buildLeadSample(prospect, current, new Date().toISOString());
    const store = await updateDiscoveryStore((latest) => ({
      ...latest,
      prospects: latest.prospects.map((entry) => (entry.id === prospect.id ? { ...entry, leadSample, updatedAt: leadSample.builtAt } : entry))
    }));
    return NextResponse.json({ ...store, leadSample });
  } catch (error) {
    return failure(error);
  }
}
