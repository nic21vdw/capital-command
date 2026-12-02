import { NextRequest, NextResponse } from "next/server";
import { applyReply } from "@/lib/prospecting/campaign";
import { makeId } from "@/lib/prospecting/model";
import { draftReply } from "@/lib/prospecting/replies";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { prospectId, text } - classify a pasted reply and draft an answer. not-interested and unsubscribe stop the campaign. Nothing is sent. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ prospectId?: unknown; text?: unknown }>(request);
  if (typeof body?.prospectId !== "string" || typeof body.text !== "string" || !body.text.trim()) return badRequest("Send { prospectId, text }.");
  try {
    const current = await readDiscoveryStore();
    const prospect = current.prospects.find((entry) => entry.id === body.prospectId);
    const agent = prospect && current.agents.find((entry) => entry.id === prospect.agentId);
    if (!prospect || !agent) return NextResponse.json({ error: "No prospect with that id." }, { status: 404 });
    const draft = await draftReply(body.text, prospect, agent);
    const record = { id: makeId("reply"), at: new Date().toISOString(), incoming: body.text, class: draft.class, draft: draft.body, draftedBy: draft.draftedBy };
    const store = await updateDiscoveryStore((latest) => applyReply(latest, prospect.id, record));
    return NextResponse.json({ ...store, reply: record });
  } catch (error) {
    return failure(error);
  }
}
