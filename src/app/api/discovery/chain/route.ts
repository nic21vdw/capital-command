import { NextRequest, NextResponse } from "next/server";
import { CONTACT_REFUSED } from "@/lib/prospecting/campaign";
import { proposeProblemChain } from "@/lib/prospecting/chain";
import { isBlocklisted } from "@/lib/prospecting/model";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { prospectId } - propose this lead's own problem chain from its signals, facts and website, and save it. Replaces the chain it had. Edit it by hand through PATCH /api/discovery/prospects. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ prospectId?: unknown }>(request);
  if (typeof body?.prospectId !== "string") return badRequest("Send { prospectId }.");
  try {
    const current = await readDiscoveryStore();
    const prospect = current.prospects.find((entry) => entry.id === body.prospectId);
    const agent = prospect && current.agents.find((entry) => entry.id === prospect.agentId);
    if (!prospect || !agent) return NextResponse.json({ error: "No prospect with that id." }, { status: 404 });
    if (isBlocklisted(prospect.facts, current.blocklist)) return NextResponse.json({ error: CONTACT_REFUSED }, { status: 409 });
    const problemChain = await proposeProblemChain(prospect, agent, new Date().toISOString());
    const store = await updateDiscoveryStore((latest) => ({
      ...latest,
      prospects: latest.prospects.map((entry) => (entry.id === prospect.id ? { ...entry, problemChain, updatedAt: problemChain.updatedAt } : entry))
    }));
    return NextResponse.json({ ...store, problemChain });
  } catch (error) {
    return failure(error);
  }
}
