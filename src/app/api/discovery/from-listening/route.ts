import { NextRequest, NextResponse } from "next/server";
import { readListeningStore } from "@/lib/listening/store";
import { addProspects } from "@/lib/prospecting/intake";
import { knownSignalUrls, prospectsFromListening } from "@/lib/prospecting/listeningImport";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { agentId } - at most 200 hits per request (capped: true says more are waiting); file Listening hits that mention the agent's competitors or topics as prospects. Listening itself is only read. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ agentId?: unknown }>(request);
  if (typeof body?.agentId !== "string") return badRequest("Send { agentId }.");
  try {
    const listening = await readListeningStore();
    let counts = { added: 0, merged: 0, discarded: 0, capped: false };
    let found = true;
    const store = await updateDiscoveryStore((current) => {
      const agent = current.agents.find((entry) => entry.id === body.agentId);
      if (!agent) {
        found = false;
        return current;
      }
      const { inputs, capped } = prospectsFromListening(listening.results, agent, knownSignalUrls(current.prospects, agent.id));
      const result = addProspects(current, agent, inputs);
      counts = { added: result.added, merged: result.merged, discarded: result.discarded, capped };
      return result.store;
    });
    if (!found) return NextResponse.json({ error: "No agent with that id." }, { status: 404 });
    return NextResponse.json({ ...store, ...counts });
  } catch (error) {
    return failure(error);
  }
}
