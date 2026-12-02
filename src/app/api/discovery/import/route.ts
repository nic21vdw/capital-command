import { NextRequest, NextResponse } from "next/server";
import { MAX_CSV_ROWS, addProspects, csvToInputs } from "@/lib/prospecting/intake";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { agentId, csv } - header row name,title,company,companySize,industry,location,linkedinUrl,email,website,about,signalType,signalNote,signalAt. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ agentId?: unknown; csv?: unknown }>(request);
  if (typeof body?.agentId !== "string" || typeof body.csv !== "string") return badRequest("Send { agentId, csv }.");
  const { inputs, skipped, capped } = csvToInputs(body.csv);
  try {
    let counts = { added: 0, merged: 0, discarded: 0 };
    let found = true;
    const store = await updateDiscoveryStore((current) => {
      const agent = current.agents.find((entry) => entry.id === body.agentId);
      if (!agent) {
        found = false;
        return current;
      }
      const result = addProspects(current, agent, inputs);
      counts = { added: result.added, merged: result.merged, discarded: result.discarded };
      return result.store;
    });
    if (!found) return NextResponse.json({ error: "No agent with that id." }, { status: 404 });
    return NextResponse.json({ ...store, ...counts, skipped, capped, cap: MAX_CSV_ROWS });
  } catch (error) {
    return failure(error);
  }
}
