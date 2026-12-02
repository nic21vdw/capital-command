import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { CONTACT_REFUSED, approveProspect, discardProspect } from "@/lib/prospecting/campaign";
import { addProspects, rescoreProspect } from "@/lib/prospecting/intake";
import { MAX_CHAIN_LINKS, chainLinkSchema, consentBasisSchema, factsSchema, isBlocklisted, prospectInputSchema } from "@/lib/prospecting/model";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.object({ agentId: z.string().min(1), prospect: prospectInputSchema });

/** POST { agentId, prospect: { facts, signal?, consentBasis? } } - add a prospect by hand. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const parsed = postSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return badRequest("A prospect needs a name and an agent.");
  try {
    let counts: { added: number; merged: number; discarded: number } | null = null;
    const store = await updateDiscoveryStore((current) => {
      const agent = current.agents.find((entry) => entry.id === parsed.data.agentId);
      if (!agent) return current;
      const result = addProspects(current, agent, [parsed.data.prospect]);
      counts = { added: result.added, merged: result.merged, discarded: result.discarded };
      return result.store;
    });
    if (!counts) return NextResponse.json({ error: "No agent with that id." }, { status: 404 });
    return NextResponse.json({ ...store, ...(counts as object) });
  } catch (error) {
    return failure(error);
  }
}

const patchSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["approve", "discard", "stop", "won", "edit"]),
  reason: z.string().optional(),
  patch: z
    .object({
      facts: factsSchema.partial().optional(),
      consentBasis: consentBasisSchema.optional(),
      problemChain: z.object({ links: z.array(chainLinkSchema).min(1).max(MAX_CHAIN_LINKS) }).nullable().optional()
    })
    .optional()
});

/** PATCH { id, action: approve | discard | stop | won | edit, reason?, patch? } */
export async function PATCH(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const parsed = patchSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return badRequest("Send { id, action } with action approve, discard, stop, won or edit.");
  const { id, action, reason, patch } = parsed.data;
  try {
    let found = true;
    let refusal: string | null = null;
    const store = await updateDiscoveryStore((current) => {
      const prospect = current.prospects.find((entry) => entry.id === id);
      const agent = prospect && current.agents.find((entry) => entry.id === prospect.agentId);
      if (!prospect || !agent) {
        found = false;
        return current;
      }
      const now = new Date().toISOString();
      let next = prospect;
      if (action === "approve") {
        if (isBlocklisted(prospect.facts, current.blocklist)) {
          refusal = CONTACT_REFUSED;
          return current;
        }
        if (prospect.status !== "approved" && prospect.status !== "pending-review" && prospect.status !== "discarded") {
          refusal = prospect.status === "stopped" ? "This campaign was stopped. It is not restarted from here." : "Only a pending or discarded lead can be approved.";
          return current;
        }
        next = approveProspect(prospect, agent, now);
      }
      else if (action === "discard") next = discardProspect(prospect, reason ?? "", now);
      else if (action === "stop") next = { ...prospect, status: "stopped", updatedAt: now };
      else if (action === "won") next = { ...prospect, status: "won", updatedAt: now };
      else {
        const facts = { ...prospect.facts, ...(patch?.facts ?? {}) };
        const problemChain = patch?.problemChain === null ? undefined : patch?.problemChain ? { links: patch.problemChain.links, source: "manual" as const, updatedAt: now } : prospect.problemChain;
        next = rescoreProspect({ ...prospect, facts, consentBasis: patch?.consentBasis ?? prospect.consentBasis, problemChain, updatedAt: now }, agent, current.blocklist);
      }
      return { ...current, prospects: current.prospects.map((entry) => (entry.id === id ? next : entry)) };
    });
    if (!found) return NextResponse.json({ error: "No prospect with that id." }, { status: 404 });
    if (refusal) return NextResponse.json({ error: refusal }, { status: 409 });
    return NextResponse.json(store);
  } catch (error) {
    return failure(error);
  }
}
