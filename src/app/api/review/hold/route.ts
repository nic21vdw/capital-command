import { NextResponse } from "next/server";
import { z } from "zod";
import { REVIEW_CHANNELS } from "@/lib/publisher/approval";
import { readReviewPolicy } from "@/lib/publisher/approvalStore";
import { publisherConfig } from "@/lib/publisher/config";
import { publishQueue } from "@/lib/publisher/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ channel: z.enum(REVIEW_CHANNELS).exclude(["threads"]), id: z.string().min(1) }).strict();

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Expected a channel and a post id." }, { status: 400 });
  }
  const { channel, id } = parsed.data;
  if (readReviewPolicy()[channel] !== "hold") {
    return NextResponse.json({ error: `Set ${channel} to hold first. On auto, this post would still go out.` }, { status: 409 });
  }
  try {
    const queue = publishQueue(publisherConfig());
    const item = await queue.get(id);
    if (!item?.platforms[channel]) return NextResponse.json({ error: "No such scheduled post." }, { status: 404 });
    if (!(await queue.holdLeg(item, channel))) {
      return NextResponse.json({ error: "This post is already sent or being sent." }, { status: 409 });
    }
    return NextResponse.json({ held: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
