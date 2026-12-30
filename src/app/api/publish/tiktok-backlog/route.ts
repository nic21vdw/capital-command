import { NextResponse } from "next/server";
import { publisherConfig } from "@/lib/publisher/config";
import { publishQueue } from "@/lib/publisher/queue";
import { backlogSettingsSchema, isBacklogItem, tiktokBacklogStore } from "@/lib/publisher/tiktokBacklog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const now = new Date();
  const items = await publishQueue(publisherConfig()).list();
  const waiting = items
    .filter((item) => isBacklogItem(item, now))
    .map(({ id, title, publishAt, clipPath, jobId, runId }) => ({ id, title, publishAt, clipPath, jobId, runId }));
  return NextResponse.json({ backlog: await tiktokBacklogStore.read(), waiting });
}

export async function PUT(request: Request) {
  const parsed = backlogSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  return NextResponse.json({ backlog: await tiktokBacklogStore.update(({ sent }) => ({ ...parsed.data, sent })) });
}
