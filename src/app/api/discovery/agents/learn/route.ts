import { NextRequest, NextResponse } from "next/server";
import { fetchSiteText, learnBusiness } from "@/lib/prospecting/learn";
import { badRequest, failure, jsonBody, refuseForeignOrigin } from "@/lib/prospecting/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { url } - read the site and draft an agent. The draft is returned, never saved. */
export async function POST(request: NextRequest) {
  const refused = refuseForeignOrigin(request);
  if (refused) return refused;
  const body = await jsonBody<{ url?: unknown }>(request);
  if (typeof body?.url !== "string" || !body.url.trim()) return badRequest("Send { url }.");
  try {
    const site = await fetchSiteText(body.url.trim());
    return NextResponse.json({ website: site.url, draft: await learnBusiness(site) });
  } catch (error) {
    return failure(error, 400);
  }
}
