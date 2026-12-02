import { NextRequest, NextResponse } from "next/server";
import { CRM_PUSHABLE, crmStatus, crmTokens, pushToCrm } from "@/lib/prospecting/crm";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";
import { readDiscoveryStore, updateDiscoveryStore } from "@/lib/prospecting/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET - which CRMs are configured. Booleans only; a token never leaves the server. */
export async function GET() {
  return NextResponse.json(crmStatus());
}

/** POST { target: "hubspot" | "pipedrive", prospectIds } or { target, all: true, confirm: true } - push on an explicit click. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ target?: unknown; prospectIds?: unknown; all?: unknown; confirm?: unknown }>(request);
  if (body?.target !== "hubspot" && body?.target !== "pipedrive") return badRequest('Send { target: "hubspot" | "pipedrive" }.');
  const target = body.target;
  try {
    const current = await readDiscoveryStore();
    let leads;
    if (body.all === true) {
      if (body.confirm !== true) return badRequest("Pushing every approved lead needs confirm: true.");
      leads = current.prospects.filter((prospect) => prospect.status === "approved" || prospect.status === "won");
    } else if (Array.isArray(body.prospectIds)) {
      const ids = new Set(body.prospectIds.filter((id): id is string => typeof id === "string"));
      leads = current.prospects.filter((prospect) => ids.has(prospect.id) && CRM_PUSHABLE.has(prospect.status));
    } else return badRequest("Send prospectIds, or all with confirm.");
    if (leads.length === 0) return badRequest("Only approved or won leads can be pushed.");

    const outcomes = await pushToCrm(target, leads, crmTokens());
    const now = new Date().toISOString();
    const store = await updateDiscoveryStore((latest) => ({
      ...latest,
      prospects: latest.prospects.map((prospect) => {
        const outcome = outcomes.find((entry) => entry.prospectId === prospect.id);
        if (!outcome) return prospect;
        const crm = { ...prospect.crm, ...(outcome.id ? { [target]: { id: outcome.id, pushedAt: now, noteHash: outcome.noteHash ?? prospect.crm[target]?.noteHash } } : {}), lastError: outcome.error };
        return { ...prospect, crm };
      })
    }));
    return NextResponse.json({ ...store, outcomes });
  } catch (error) {
    return failure(error);
  }
}
