import { NextRequest, NextResponse } from "next/server";
import { CONTACT_REFUSED, recordDraft } from "@/lib/prospecting/campaign";
import { proposeProblemChain } from "@/lib/prospecting/chain";
import { isBlocklisted } from "@/lib/prospecting/model";
import { draftStep } from "@/lib/prospecting/drafts";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { buildLeadSample, promisesSample } from "@/lib/prospecting/sample";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { prospectId, stepIndex? } - draft the lead's current (or a chosen) step. Only approved leads get drafts. A lead with no problem chain gets one proposed and saved first, so every draft follows its own chain; a lead whose offer is a lead sample gets its sample built first too. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ prospectId?: unknown; stepIndex?: unknown }>(request);
  if (typeof body?.prospectId !== "string") return badRequest("Send { prospectId }.");
  try {
    const current = await readDiscoveryStore();
    const prospect = current.prospects.find((entry) => entry.id === body.prospectId);
    const agent = prospect && current.agents.find((entry) => entry.id === prospect.agentId);
    if (!prospect || !agent) return NextResponse.json({ error: "No prospect with that id." }, { status: 404 });
    if (isBlocklisted(prospect.facts, current.blocklist)) return NextResponse.json({ error: CONTACT_REFUSED }, { status: 409 });
    if (prospect.status !== "approved") return NextResponse.json({ error: "Approve this lead before drafting for it." }, { status: 409 });
    const stepIndex = typeof body.stepIndex === "number" ? body.stepIndex : prospect.campaign.currentStep;
    const step = agent.campaign[stepIndex];
    if (!step) return NextResponse.json({ error: "This lead has no step left to draft." }, { status: 409 });
    const now = new Date().toISOString();
    const problemChain = prospect.problemChain ?? (await proposeProblemChain(prospect, agent, now));
    const leadSample = prospect.leadSample ?? (promisesSample(agent) && step.kind !== "linkedin-invite" ? await buildLeadSample(prospect, current, now).catch(() => undefined) : undefined);
    let draft;
    try {
      draft = await draftStep({ ...prospect, problemChain, leadSample }, step, agent, current.sender);
    } catch (error) {
      return failure(error, 400);
    }
    const store = await updateDiscoveryStore((latest) => ({
      ...latest,
      prospects: latest.prospects.map((entry) => (entry.id === prospect.id ? recordDraft({ ...entry, problemChain: entry.problemChain ?? problemChain, leadSample: entry.leadSample ?? leadSample }, agent, stepIndex, draft) : entry))
    }));
    return NextResponse.json({ ...store, draft, stepIndex });
  } catch (error) {
    return failure(error);
  }
}
