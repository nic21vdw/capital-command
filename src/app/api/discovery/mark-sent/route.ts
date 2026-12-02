import { NextRequest, NextResponse } from "next/server";
import { markStepSent } from "@/lib/prospecting/campaign";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { prospectId } - the person says they sent the current step by hand; the next one is booked. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ prospectId?: unknown }>(request);
  if (typeof body?.prospectId !== "string") return badRequest("Send { prospectId }.");
  try {
    let found = true;
    const store = await updateDiscoveryStore((current) => {
      const prospect = current.prospects.find((entry) => entry.id === body.prospectId);
      const agent = prospect && current.agents.find((entry) => entry.id === prospect.agentId);
      if (!prospect || !agent || prospect.status !== "approved") {
        found = false;
        return current;
      }
      return { ...current, prospects: current.prospects.map((entry) => (entry.id === prospect.id ? markStepSent(entry, agent) : entry)) };
    });
    if (!found) return NextResponse.json({ error: "No approved lead with that id." }, { status: 404 });
    return NextResponse.json(store);
  } catch (error) {
    return failure(error);
  }
}
