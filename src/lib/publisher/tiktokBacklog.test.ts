import { rm } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAutomationPaused } from "@/lib/automations/store";
import { runDue } from "@/lib/publisher/runner";
import { isBacklogItem, openBacklogTime, pickTiktokBacklog, sendNextTiktokBacklog, tiktokBacklogStore, type TiktokBacklog } from "@/lib/publisher/tiktokBacklog";
import type { PlatformState, QueueItem } from "@/lib/publisher/types";

const queue = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/lib/publisher/runner", () => ({ runDue: vi.fn(async () => ({ outcomes: [] })) }));
vi.mock("@/lib/publisher/queue", () => ({ publishQueue: () => ({ list: async () => queue.items }) }));
vi.mock("@/lib/publisher/config", () => ({ publisherConfig: () => ({ timezone: "America/Toronto" }) }));
vi.mock("@/lib/publisher/tiktokInbox", () => ({ tiktokRelayOn: () => true }));
vi.mock("@/lib/automations/store", () => ({ isAutomationPaused: vi.fn(async () => false) }));

const NOW = new Date("2027-01-04T20:05:00Z");

function old(id: string, tiktok: Partial<PlatformState> = {}, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    clipPath: `data/${id}.mp4`,
    title: id,
    caption: "",
    hashtags: [],
    publishAt: "2026-10-01T16:00:00Z",
    visibility: "public",
    createdAt: "2026-09-30T00:00:00Z",
    platforms: { youtube: { status: "published", attempts: 1 }, tiktok: { status: "pending", attempts: 0, ...tiktok } },
    ...overrides
  } as QueueItem;
}

function backlog(overrides: Partial<TiktokBacklog> = {}): TiktokBacklog {
  return { enabled: true, times: ["15:00", "20:00"], ids: ["a", "b"], sent: [], ...overrides };
}

const pick = (value: TiktokBacklog, items: QueueItem[], now = NOW, relayOn = true) => {
  const result = pickTiktokBacklog({ backlog: value, items, now, timeZone: "America/Toronto", relayOn });
  return "item" in result ? result.item.id : null;
};

describe("choosing the next old TikTok post", () => {
  it("takes the first listed post, and only listed ones", () => {
    expect(pick(backlog(), [old("z"), old("b"), old("a")])).toBe("a");
    expect(pick(backlog({ ids: [] }), [old("z")])).toBeNull();
  });

  it("does nothing when switched off or TikTok is not connected", () => {
    expect(pick(backlog({ enabled: false }), [old("a")])).toBeNull();
    expect(pick(backlog(), [old("a")], NOW, false)).toBeNull();
  });

  it("sends one per time and never catches up on a missed one", () => {
    const sent = [{ id: "a", at: NOW.toISOString() }];
    const items = [old("a", { status: "published" }), old("b")];
    expect(pick(backlog({ sent }), items, new Date("2027-01-04T20:30:00Z"))).toBeNull();
    expect(pick(backlog({ sent }), items, new Date("2027-01-05T01:10:00Z"))).toBe("b");
    expect(openBacklogTime(["15:00"], [], new Date("2027-01-04T21:00:00Z"), "America/Toronto")).toBeNull();
    expect(openBacklogTime(["15:00"], [], new Date("2027-01-04T19:59:00Z"), "America/Toronto")).toBeNull();
  });

  it("waits while the last one has not gone out", () => {
    const sent = [{ id: "a", at: "2027-01-03T20:05:00Z" }];
    expect(pick(backlog({ sent }), [old("a", { status: "failed", attempts: 5 }), old("b")])).toBeNull();
    expect(pick(backlog({ sent }), [old("a", { status: "published" }), old("b")])).toBe("b");
  });

  it("leaves out new, sponsored, private and already started posts", () => {
    expect(isBacklogItem(old("a"), NOW)).toBe(true);
    expect(isBacklogItem(old("a", {}, { publishAt: "2027-01-04T17:30:00Z" }), NOW)).toBe(false);
    expect(isBacklogItem(old("a", {}, { paidPartnership: true }), NOW)).toBe(false);
    expect(isBacklogItem(old("a", {}, { visibility: "private" }), NOW)).toBe(false);
    expect(isBacklogItem(old("a", { containerId: "buffer:1" }), NOW)).toBe(false);
    expect(isBacklogItem(old("a", { status: "published" }), NOW)).toBe(false);
  });
});

describe("sending it", () => {
  beforeEach(async () => {
    await rm(tiktokBacklogStore.filePath(), { force: true });
    vi.mocked(runDue).mockClear();
    vi.mocked(isAutomationPaused).mockResolvedValue(false);
    queue.items = [old("a"), old("b")];
  });

  it("is off until someone switches it on", async () => {
    expect((await sendNextTiktokBacklog(NOW)).skipped).toContain("switched off");
    expect(runDue).not.toHaveBeenCalled();
  });

  it("sends one post to TikTok only, and records it before sending", async () => {
    await tiktokBacklogStore.write(backlog());
    vi.mocked(runDue).mockImplementationOnce(async () => {
      expect((await tiktokBacklogStore.read()).sent).toEqual([{ id: "a", at: NOW.toISOString() }]);
      return { outcomes: [] } as never;
    });
    expect(await sendNextTiktokBacklog(NOW)).toEqual({ sent: "a" });
    expect(runDue).toHaveBeenCalledWith(NOW, { itemId: "a", force: true, platforms: ["tiktok"] });
    await sendNextTiktokBacklog(new Date(NOW.getTime() + 5 * 60_000));
    expect(runDue).toHaveBeenCalledTimes(1);
  });

  it("stays quiet while publishing is paused", async () => {
    await tiktokBacklogStore.write(backlog());
    vi.mocked(isAutomationPaused).mockResolvedValue(true);
    expect((await sendNextTiktokBacklog(NOW)).skipped).toContain("paused");
    expect(runDue).not.toHaveBeenCalled();
  });
});
