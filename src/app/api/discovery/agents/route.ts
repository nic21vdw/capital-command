import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rescoreProspect } from "@/lib/prospecting/intake";
import { agentInputSchema, agentSchema, makeId } from "@/lib/prospecting/model";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { agent } - save an agent (the person's edited draft; nothing is saved without this call). */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ agent?: unknown }>(request);
  const parsed = agentInputSchema.safeParse(body?.agent);
  if (!parsed.success) return badRequest("An agent needs at least a name.");
  const now = new Date().toISOString();
  const agent = agentSchema.parse({ ...parsed.data, id: makeId("agent"), createdAt: now, updatedAt: now });
  try {
    const store = await updateDiscoveryStore((current) => ({ ...current, agents: [...current.agents, agent] }));
    return NextResponse.json({ ...store, agentId: agent.id });
  } catch (error) {
    return failure(error);
  }
}

const patchSchema = z.object({ id: z.string().min(1), patch: agentInputSchema.partial() });

/** PATCH { id, patch } - edit an agent. Its prospects are re-scored against the new ICP; their statuses are kept. */
export async function PATCH(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const parsed = patchSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return badRequest("Send { id, patch }.");
  try {
    let found = true;
    const store = await updateDiscoveryStore((current) => {
      const existing = current.agents.find((agent) => agent.id === parsed.data.id);
      if (!existing) {
        found = false;
        return current;
      }
      const updated = agentSchema.parse({ ...existing, ...parsed.data.patch, id: existing.id, createdAt: existing.createdAt, updatedAt: new Date().toISOString() });
      return {
        ...current,
        agents: current.agents.map((agent) => (agent.id === existing.id ? updated : agent)),
        prospects: current.prospects.map((prospect) => (prospect.agentId === existing.id ? rescoreProspect(prospect, updated, current.blocklist) : prospect))
      };
    });
    if (!found) return NextResponse.json({ error: "No agent with that id." }, { status: 404 });
    return NextResponse.json(store);
  } catch (error) {
    return failure(error);
  }
}
