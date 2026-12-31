import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, mockFetchRoutes, testItem } from "@/lib/publisher/test-helpers";
import type { QueueItem } from "@/lib/publisher/types";

let item: QueueItem;
let dir: string;

vi.mock("@/lib/publisher/queue", async () => ({
  ...(await vi.importActual<typeof import("@/lib/publisher/queue")>("@/lib/publisher/queue")),
  publishQueue: () => ({ get: async (id: string) => (id === item.id ? item : undefined) })
}));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

const put = async (body: unknown, id = item.id) => {
  const { PUT } = await import("@/app/api/publish/[id]/thumbnail/route");
  return PUT(new Request(`http://localhost:3000/api/publish/${id}/thumbnail`, { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id })
  });
};

const youtube = () =>
  mockFetchRoutes([
    { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "t", expires_in: 3600 }) },
    { match: "thumbnails/set", respond: () => jsonResponse({ items: [] }) }
  ]);

describe("PUT /api/publish/:id/thumbnail", () => {
  beforeEach(async () => {
    vi.stubEnv("YOUTUBE_CLIENT_ID", "yt-client-id");
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "yt-client-secret");
    vi.stubEnv("YOUTUBE_REFRESH_TOKEN", "yt-refresh-token");
    dir = await mkdtemp(path.join(os.tmpdir(), "cover-"));
    item = testItem({ id: "a", platformIds: ["youtube"] });
    item.platforms.youtube!.postId = "vid1";
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  it("sends the picture to that video on YouTube", async () => {
    const calls = youtube();
    const file = path.join(dir, "cover.png");
    await writeFile(file, PNG);

    expect((await put({ file })).status).toBe(200);

    const sent = calls.find((call) => call.url.includes("thumbnails/set"))!;
    expect(sent.url).toContain("videoId=vid1");
    expect(sent.headers["Content-Type"]).toBe("image/png");
    expect(Buffer.from(sent.body as Buffer).equals(PNG)).toBe(true);
  });

  it("refuses a file that is not a picture or is over 2 MB, before any request", async () => {
    const calls = youtube();
    const text = path.join(dir, "notes.png");
    await writeFile(text, "not a picture");
    const big = path.join(dir, "big.png");
    await writeFile(big, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]));

    expect((await put({ file: text })).status).toBe(502);
    expect((await put({ file: big })).status).toBe(502);
    expect(calls).toHaveLength(0);
  });

  it("refuses a post that is missing or not on YouTube yet", async () => {
    expect((await put({ file: "x.png" }, "gone")).status).toBe(404);
    item.platforms.youtube!.postId = undefined;
    expect((await put({ file: "x.png" })).status).toBe(409);
    expect((await put({})).status).toBe(400);
  });
});
