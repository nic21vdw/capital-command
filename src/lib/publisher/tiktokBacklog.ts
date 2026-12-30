import { z } from "zod";
import { isAutomationPaused } from "@/lib/automations/store";
import { legUnsent } from "@/lib/publisher/approval";
import { publisherConfig } from "@/lib/publisher/config";
import { publishQueue } from "@/lib/publisher/queue";
import { runDue } from "@/lib/publisher/runner";
import { localCalendarParts, zonedToUtc } from "@/lib/publisher/time";
import { tiktokRelayOn } from "@/lib/publisher/tiktokInbox";
import type { QueueItem } from "@/lib/publisher/types";
import { createJsonStore } from "@/lib/storage/json-store";

const MINUTE = 60_000;
export const BACKLOG_WINDOW_MINUTES = 60;

export const backlogSettingsSchema = z
  .object({
    enabled: z.boolean(),
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).max(4),
    ids: z.array(z.string().min(1)).max(1000)
  })
  .strict();

const backlogSchema = backlogSettingsSchema.extend({
  sent: z.array(z.object({ id: z.string(), at: z.string() }))
});

export type TiktokBacklog = z.infer<typeof backlogSchema>;

export const tiktokBacklogStore = createJsonStore("tiktok-backlog.json", backlogSchema, {
  enabled: false,
  times: ["15:00", "20:00"],
  ids: [],
  sent: []
});

export function isBacklogItem(item: QueueItem, now: Date): boolean {
  const leg = item.platforms.tiktok;
  return Boolean(
    leg &&
      legUnsent(leg) &&
      Date.parse(item.publishAt) < now.getTime() - 24 * 60 * MINUTE &&
      item.visibility === "public" &&
      !item.paidPartnership &&
      !item.marketing
  );
}

export function openBacklogTime(times: string[], sent: TiktokBacklog["sent"], now: Date, timeZone: string): Date | null {
  const [year, month, day] = localCalendarParts(now, timeZone).dateKey.split("-").map(Number);
  for (const time of times) {
    const [hours, minutes] = time.split(":").map(Number);
    const at = zonedToUtc(timeZone, year, month, day, hours, minutes, 0).getTime();
    if (now.getTime() < at || now.getTime() >= at + BACKLOG_WINDOW_MINUTES * MINUTE) continue;
    if (sent.some((entry) => Date.parse(entry.at) >= at)) continue;
    return new Date(at);
  }
  return null;
}

export type BacklogPick = { item: QueueItem } | { skipped: string };

export function pickTiktokBacklog(input: {
  backlog: TiktokBacklog;
  items: QueueItem[];
  now: Date;
  timeZone: string;
  relayOn: boolean;
}): BacklogPick {
  const { backlog, now } = input;
  if (!backlog.enabled) return { skipped: "Sending old TikTok posts is switched off." };
  if (!input.relayOn) return { skipped: "TikTok is not connected through Buffer or Upload-Post." };
  if (!openBacklogTime(backlog.times, backlog.sent, now, input.timeZone)) return { skipped: "No open time for an old TikTok post right now." };
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const last = backlog.sent.at(-1);
  const lastLeg = last ? byId.get(last.id)?.platforms.tiktok : undefined;
  if (lastLeg && lastLeg.status !== "published") {
    return { skipped: "The last old TikTok post has not gone out yet, so the next one waits." };
  }
  const tried = new Set(backlog.sent.map((entry) => entry.id));
  const next = backlog.ids
    .map((id) => byId.get(id))
    .find((item): item is QueueItem => item !== undefined && !tried.has(item.id) && isBacklogItem(item, now));
  return next ? { item: next } : { skipped: "Every listed old TikTok post has been sent." };
}

export async function sendNextTiktokBacklog(now: Date = new Date()): Promise<{ sent?: string; skipped?: string }> {
  if (!(await tiktokBacklogStore.read()).enabled) return { skipped: "Sending old TikTok posts is switched off." };
  if (await isAutomationPaused("publisher")) return { skipped: "Publishing is paused in Automations." };
  const config = publisherConfig();
  const items = await publishQueue(config).list();
  let pick: BacklogPick = { skipped: "" };
  await tiktokBacklogStore.update((backlog) => {
    pick = pickTiktokBacklog({ backlog, items, now, timeZone: config.timezone, relayOn: tiktokRelayOn() });
    return "item" in pick ? { ...backlog, sent: [...backlog.sent, { id: pick.item.id, at: now.toISOString() }] } : backlog;
  });
  const chosen = pick as BacklogPick;
  if (!("item" in chosen)) return chosen;
  await runDue(now, { itemId: chosen.item.id, force: true, platforms: ["tiktok"] });
  return { sent: chosen.item.id };
}
