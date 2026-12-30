import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formBody, jsonResponse, mockFetchRoutes, testItem } from "@/lib/publisher/test-helpers";
import type { PublishInput } from "@/lib/publisher/types";

/**
 * Mocked integration test: asserts the outgoing requests match the YouTube
 * Data API v3 resumable upload contract (videos.insert). No live calls.
 */

const FUTURE = "2027-01-15T18:30:00.000Z";
let clipPath: string;

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `publisher-yt-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  clipPath = path.join(dir, "clip.mp4");
  await writeFile(clipPath, Buffer.alloc(2048, 7));
});

beforeEach(() => {
  vi.stubEnv("YOUTUBE_CLIENT_ID", "yt-client-id");
  vi.stubEnv("YOUTUBE_CLIENT_SECRET", "yt-client-secret");
  vi.stubEnv("YOUTUBE_REFRESH_TOKEN", "yt-refresh-token");
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function loadAdapter() {
  return (await import("@/lib/publisher/adapters/youtube")).youtubeAdapter;
}

function input(overrides: Partial<PublishInput["item"]> = {}): PublishInput {
  return { item: testItem({ publishAt: FUTURE, platformIds: ["youtube"], ...overrides }), localPath: clipPath };
}

describe("youtube adapter", () => {
  it("turns a revoked refresh grant into a clean reconnect instruction", async () => {
    mockFetchRoutes([
      {
        match: "oauth2.googleapis.com/token",
        respond: () =>
          jsonResponse(
            { error: "invalid_grant", error_description: "Token has been expired or revoked." },
            { status: 400 }
          )
      }
    ]);
    const adapter = await loadAdapter();

    await expect(adapter.validateAuth()).rejects.toThrow(
      "YouTube connection expired or was revoked. Reconnect YouTube to resume the upload automatically."
    );
  });

  it("uploads private with status.publishAt for a future public post", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-1" } })
      },
      { match: "upload.example/session-1", respond: () => jsonResponse({ id: "vid-123" }) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish(input({ visibility: "public", title: "My clip", hashtags: ["#clips", "#shorts"] }));

    // 1. OAuth refresh-token grant.
    const token = requests[0];
    expect(formBody(token)).toEqual({
      client_id: "yt-client-id",
      client_secret: "yt-client-secret",
      refresh_token: "yt-refresh-token",
      grant_type: "refresh_token"
    });

    // 2. Resumable init: metadata body per videos.insert part=snippet,status.
    const init = requests[1];
    expect(init.url).toBe(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status"
    );
    expect(init.headers.Authorization).toBe("Bearer at-1");
    expect(init.headers["X-Upload-Content-Type"]).toBe("video/mp4");
    expect(init.headers["X-Upload-Content-Length"]).toBe("2048");
    const body = JSON.parse(String(init.body));
    expect(body.snippet.title).toBe("My clip");
    expect(body.snippet.tags).toEqual(["clips", "shorts"]);
    // Scheduled publishing contract: private now + RFC3339 publishAt.
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBe("2027-01-15T18:30:00Z");
    expect(body.status.selfDeclaredMadeForKids).toBe(false);

    // 3. Bytes PUT to the session URL.
    const upload = requests[2];
    expect(upload.method).toBe("PUT");
    expect(upload.headers["Content-Type"]).toBe("video/mp4");
    expect(upload.headers["Content-Length"]).toBe("2048");

    expect(result.status).toBe("scheduled");
    expect(result.postId).toBe("vid-123");
  });

  it("marks a sponsored upload as a paid promotion", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-paid" } })
      },
      { match: "upload.example/session-paid", respond: () => jsonResponse({ id: "vid-paid" }) }
    ]);
    const adapter = await loadAdapter();

    await adapter.publish(input({ visibility: "public", paidPartnership: true }));

    expect(requests[1].url).toBe(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails"
    );
    const body = JSON.parse(String(requests[1].body));
    expect(body.paidProductPlacementDetails).toEqual({ hasPaidProductPlacement: true });
    expect(body.status.privacyStatus).toBe("private");
  });

  it("uploads public straight away, with no publishAt, on an explicit Publish now", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-now" } })
      },
      { match: "upload.example/session-now", respond: () => jsonResponse({ id: "vid-now" }) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish({ ...input({ visibility: "public" }), publishNow: true });

    const body = JSON.parse(String(requests[1].body));
    expect(body.status.privacyStatus).toBe("public");
    expect(body.status.publishAt).toBeUndefined();
    expect(result.status).toBe("published");
    expect(result.detail).toMatch(/published now at your request/);
  });

  it("uploads a long-form video private with no publishAt even when visibility is public", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-long" } })
      },
      { match: "upload.example/session-long", respond: () => jsonResponse({ id: "vid-long" }) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish(input({ visibility: "public", format: "long" }));

    const body = JSON.parse(String(requests[1].body));
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBeUndefined();
    expect(result.status).toBe("published");
    expect(result.detail).toMatch(/private for review/);
  });

  it("uploads a long-form file under data/longform private even without the format field", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-path" } })
      },
      { match: "upload.example/session-path", respond: () => jsonResponse({ id: "vid-path" }) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish(
      input({ visibility: "public", clipPath: "data/longform/outputs/proj/edit.mp4" })
    );

    const body = JSON.parse(String(requests[1].body));
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBeUndefined();
    expect(result.status).toBe("published");
  });

  it("uploads directly as private (no publishAt) when visibility is private", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-2" } })
      },
      { match: "upload.example/session-2", respond: () => jsonResponse({ id: "vid-456" }) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish(input({ visibility: "private" }));

    const body = JSON.parse(String(requests[1].body));
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBeUndefined();
    expect(result.status).toBe("published");
    expect(result.postId).toBe("vid-456");
  });

  it("parses a full-size video resource response (larger than the error-truncation limit)", async () => {
    // The real videos.insert response is a whole video resource — snippet with
    // thumbnails at five resolutions, tags, localizations — which runs well past
    // 2000 chars. The body must be parsed in full, not the truncated slice used
    // for error messages, or a successful upload reads back as unparseable JSON.
    const fullResource = {
      kind: "youtube#video",
      etag: "yVzc__mo7l64H3My5Exu93W9nbQ",
      id: "b6qz13I6kck",
      snippet: {
        publishedAt: "2026-07-07T18:16:38Z",
        channelId: "UCNF5WYdRhnWXtWnX6TlI-Xg",
        title: "My clip",
        description: "x".repeat(3000),
        tags: Array.from({ length: 20 }, (_, i) => `tag-${i}`),
        categoryId: "22"
      }
    };
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "uploadType=resumable",
        respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-3" } })
      },
      { match: "upload.example/session-3", respond: () => jsonResponse(fullResource) }
    ]);
    const adapter = await loadAdapter();

    const result = await adapter.publish(input({ visibility: "private" }));

    expect(JSON.stringify(fullResource).length).toBeGreaterThan(2000);
    expect(result.status).toBe("published");
    expect(result.postId).toBe("b6qz13I6kck");
    expect(requests).toHaveLength(3);
  });

  describe("resumable sessions (a retry must never upload a second copy)", () => {
    it("records the session URL before sending any bytes", async () => {
      const handles: string[] = [];
      mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "uploadType=resumable",
          respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-9" } })
        },
        {
          match: "upload.example/session-9",
          respond: () => {
            // The handle has to be persisted BEFORE this point — if the bytes
            // land and the response is lost, that record is the only trace.
            expect(handles).toEqual(["https://upload.example/session-9"]);
            return jsonResponse({ id: "vid-999" });
          }
        }
      ]);
      const adapter = await loadAdapter();
      const request = input({ visibility: "private" });
      request.onHandle = async (handle) => {
        handles.push(handle);
      };

      const result = await adapter.publish(request);

      expect(result.postId).toBe("vid-999");
      expect(handles).toEqual(["https://upload.example/session-9"]);
    });

    it("adopts the video a lost attempt already created instead of re-uploading", async () => {
      // The exact shape of the 2026-08-10 incident: bytes arrived, the response
      // did not, so the item retried with only the session URL to go on.
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        { match: "upload.example/session-lost", respond: () => jsonResponse({ id: "vid-already-there" }) }
      ]);
      const adapter = await loadAdapter();
      const retried = input({ visibility: "private" });
      retried.item.platforms.youtube = {
        status: "pending",
        attempts: 1,
        containerId: "https://upload.example/session-lost"
      };

      const result = await adapter.publish(retried);

      expect(result.postId).toBe("vid-already-there");
      // The session query is a zero-length PUT asking what arrived.
      const query = requests[1];
      expect(query.method).toBe("PUT");
      expect(query.headers["Content-Range"]).toBe("bytes */2048");
      expect(query.body).toBeUndefined();
      // Crucially: no new resumable session, so no second video.
      expect(requests.some((r) => r.url.includes("uploadType=resumable"))).toBe(false);
      expect(requests).toHaveLength(2);
    });

    it("resumes a half-finished session from the byte it stopped at", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "upload.example/session-partial",
          respond: (request) =>
            request.headers["Content-Range"] === "bytes */2048"
              ? new Response(null, { status: 308, headers: { range: "bytes=0-1023" } })
              : jsonResponse({ id: "vid-resumed" })
        }
      ]);
      const adapter = await loadAdapter();
      const retried = input({ visibility: "private" });
      retried.item.platforms.youtube = {
        status: "pending",
        attempts: 1,
        containerId: "https://upload.example/session-partial"
      };

      const result = await adapter.publish(retried);

      const resume = requests[2];
      expect(resume.headers["Content-Range"]).toBe("bytes 1024-2047/2048");
      expect(resume.headers["Content-Length"]).toBe("1024");
      expect(result.postId).toBe("vid-resumed");
      expect(requests.some((r) => r.url.includes("uploadType=resumable"))).toBe(false);
    });

    it("starts a fresh upload when the stored session has expired", async () => {
      // Sessions last about a week. An expired one never produced a video, so
      // starting over is correct rather than dangerous.
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        { match: "upload.example/session-stale", respond: () => new Response(null, { status: 404 }) },
        {
          match: "uploadType=resumable",
          respond: () => jsonResponse({}, { headers: { location: "https://upload.example/session-new" } })
        },
        { match: "upload.example/session-new", respond: () => jsonResponse({ id: "vid-fresh" }) }
      ]);
      const adapter = await loadAdapter();
      const retried = input({ visibility: "private" });
      retried.item.platforms.youtube = {
        status: "pending",
        attempts: 2,
        containerId: "https://upload.example/session-stale"
      };

      const result = await adapter.publish(retried);

      expect(result.postId).toBe("vid-fresh");
      expect(requests.some((r) => r.url.includes("uploadType=resumable"))).toBe(true);
    });

    it("treats a network drop during the session query as transient, not as nothing-uploaded", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL) => {
          if (String(url).includes("oauth2.googleapis.com/token")) {
            return jsonResponse({ access_token: "at-1", expires_in: 3600 });
          }
          throw new TypeError("fetch failed");
        })
      );
      const adapter = await loadAdapter();
      const retried = input({ visibility: "private" });
      retried.item.platforms.youtube = {
        status: "pending",
        attempts: 1,
        containerId: "https://upload.example/session-flaky"
      };

      // It must surface as a retryable error rather than falling through to a
      // fresh upload, which is exactly how duplicates got made.
      await expect(adapter.publish(retried)).rejects.toThrow(/resumable session query network error/);
    });
  });

  describe("finalize (verify the public flip after the slot time)", () => {
    it("marks published without touching the video when YouTube already flipped it", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-123",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "public", selfDeclaredMadeForKids: false } }] })
        }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-123" });

      expect(result.status).toBe("published");
      expect(result.postId).toBe("vid-123");
      // Token refresh + status check only — no videos.update.
      expect(requests).toHaveLength(2);
      expect(requests[1].method).toBe("GET");
    });

    it("keeps a long-form video private and clears publishAt instead of making it public", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-long",
          respond: () =>
            jsonResponse({
              items: [
                {
                  status: {
                    privacyStatus: "private",
                    publishAt: FUTURE,
                    selfDeclaredMadeForKids: false,
                    embeddable: true
                  }
                }
              ]
            })
        },
        { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-long" }) }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", format: "long", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-long" });

      const update = requests[2];
      expect(update.method).toBe("PUT");
      const body = JSON.parse(String(update.body));
      expect(body.status.privacyStatus).toBe("private");
      expect(body.status.publishAt).toBeUndefined();
      expect(body.status.embeddable).toBe(true);
      expect(result.status).toBe("published");
      expect(result.detail).toMatch(/kept private/);
    });

    it("does not pull a long-form video back to private once it is already public", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-live",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "public" } }] })
        }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", format: "long", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-live" });

      expect(result.status).toBe("published");
      expect(requests).toHaveLength(2);
      expect(requests.some((request) => request.method === "PUT")).toBe(false);
    });

    it("forces privacyStatus public via videos.update when the video is still private", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-123",
          respond: () =>
            jsonResponse({
              items: [
                {
                  status: {
                    privacyStatus: "private",
                    publishAt: "2027-01-15T18:30:00Z",
                    selfDeclaredMadeForKids: false,
                    embeddable: true
                  }
                }
              ]
            })
        },
        { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-123" }) }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-123" });

      const update = requests[2];
      expect(update.method).toBe("PUT");
      const body = JSON.parse(String(update.body));
      expect(body.id).toBe("vid-123");
      expect(body.status.privacyStatus).toBe("public");
      // The stale publishAt must not be resent; the rest of the part survives.
      expect(body.status.publishAt).toBeUndefined();
      expect(body.status.embeddable).toBe(true);
      expect(body.status.selfDeclaredMadeForKids).toBe(false);
      expect(result.status).toBe("published");
    });

    it("asks for a reconnect when the grant predates the privacy-update scope", async () => {
      mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-private",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE } }] })
        },
        {
          match: "part=status",
          respond: () =>
            jsonResponse(
              { error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED" } },
              { status: 403 }
            )
        }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", platformIds: ["youtube"] });

      // The upload already succeeded, so the failure must name the fix rather
      // than leaking Google's raw JSON into the queue's error field.
      await expect(
        adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-private" })
      ).rejects.toThrow(/Reconnect YouTube/);
    });

    it("verifies instead of uploading when publish() is called on a video that already exists", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-123",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "public" } }] })
        }
      ]);
      const adapter = await loadAdapter();
      const retried = input({ visibility: "public" });
      retried.item.platforms.youtube = { status: "pending", attempts: 0, postId: "vid-123" };

      const result = await adapter.publish(retried);

      expect(result.postId).toBe("vid-123");
      // Token refresh + status read. No resumable init, no second upload.
      expect(requests).toHaveLength(2);
      expect(requests.some((request) => request.url.includes("uploadType=resumable"))).toBe(false);
    });

    it("leaves a re-armed post scheduled rather than publishing it before its slot", async () => {
      mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-waiting",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE } }] })
        }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ publishAt: FUTURE, visibility: "public", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "failed", attempts: 3, postId: "vid-waiting" });

      expect(result.status).toBe("scheduled");
      expect(result.postId).toBe("vid-waiting");
    });

    it("makes a held video public now when the board's explicit Publish now asks, before its slot", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-waiting",
          respond: () =>
            jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE, selfDeclaredMadeForKids: false } }] })
        },
        { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-waiting" }) }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ publishAt: FUTURE, visibility: "public", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-waiting" }, { publishNow: true });

      const body = JSON.parse(String(requests[2].body));
      expect(body.status.privacyStatus).toBe("public");
      expect(body.status.publishAt).toBeUndefined();
      expect(result.status).toBe("published");
      expect(result.detail).toMatch(/set public now at your request/);
    });

    it("never flips a held video early when publishNow is not set (retry and the scheduler)", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-waiting",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE } }] })
        }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ publishAt: FUTURE, visibility: "public", platformIds: ["youtube"] });

      for (const options of [undefined, {}, { publishNow: false }]) {
        const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-waiting" }, options);
        expect(result.status).toBe("scheduled");
        expect(result.detail).toMatch(/waiting for its slot/);
      }
      expect(requests.some((request) => request.method === "PUT")).toBe(false);
    });

    it("keeps a long-form video private even on Publish now - it is held for review", async () => {
      const requests = mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        {
          match: "id=vid-long",
          respond: () => jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE } }] })
        },
        { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-long" }) }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ publishAt: FUTURE, visibility: "public", format: "long", platformIds: ["youtube"] });

      const result = await adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-long" }, { publishNow: true });

      expect(JSON.parse(String(requests[2].body)).status.privacyStatus).toBe("private");
      expect(result.detail).toMatch(/kept private/);
    });

    it("fails permanently when the video no longer exists", async () => {
      mockFetchRoutes([
        { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
        { match: "id=vid-gone", respond: () => jsonResponse({ items: [] }) }
      ]);
      const adapter = await loadAdapter();
      const item = testItem({ visibility: "public", platformIds: ["youtube"] });

      await expect(adapter.finalize!(item, { status: "scheduled", attempts: 0, postId: "vid-gone" })).rejects.toThrow(
        /not found/
      );
    });
  });
});

describe("updateYoutubeVideoPublishAt", () => {
  it("rewrites status.publishAt while keeping the video private", async () => {
    const requests = mockFetchRoutes([
      { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
      {
        match: "part=status&id=vid-123",
        respond: () => jsonResponse({ items: [{ status: { privacyStatus: "private", publishAt: FUTURE, embeddable: true } }] })
      },
      { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-123" }) }
    ]);
    const { updateYoutubeVideoPublishAt } = await import("@/lib/publisher/adapters/youtube");
    const next = new Date("2027-02-01T15:00:00.000Z");
    await updateYoutubeVideoPublishAt("vid-123", next);
    const update = requests.find((request) => request.method === "PUT");
    expect(update).toBeTruthy();
    const body = JSON.parse(String(update?.body));
    expect(body).toEqual({
      id: "vid-123",
      status: { privacyStatus: "private", publishAt: "2027-02-01T15:00:00Z", embeddable: true }
    });
  });
});

describe("holdYoutubeVideoPrivate (what Remove does for a video YouTube already holds)", () => {
  const route = (status: Record<string, unknown> | null) => [
    { match: "oauth2.googleapis.com/token", respond: () => jsonResponse({ access_token: "at-1", expires_in: 3600 }) },
    { match: "part=status&id=vid-1", respond: () => jsonResponse({ items: status ? [{ status }] : [] }) },
    { match: "youtube/v3/videos?part=status", respond: () => jsonResponse({ id: "vid-1" }) }
  ];

  it("clears the go-live time and keeps the video private, never deleting it", async () => {
    const requests = mockFetchRoutes(route({ privacyStatus: "private", publishAt: FUTURE, embeddable: true }));
    const { holdYoutubeVideoPrivate } = await import("@/lib/publisher/adapters/youtube");

    expect(await holdYoutubeVideoPrivate("vid-1")).toBe("held");

    const update = requests.find((request) => request.method === "PUT")!;
    expect(JSON.parse(String(update.body))).toEqual({ id: "vid-1", status: { privacyStatus: "private", embeddable: true } });
    expect(requests.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("writes nothing when the video is already private with no go-live time", async () => {
    const requests = mockFetchRoutes(route({ privacyStatus: "private" }));
    const { holdYoutubeVideoPrivate } = await import("@/lib/publisher/adapters/youtube");

    expect(await holdYoutubeVideoPrivate("vid-1")).toBe("already-private");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });

  it("does not touch a video that is already public, and says so", async () => {
    const requests = mockFetchRoutes(route({ privacyStatus: "public" }));
    const { holdYoutubeVideoPrivate } = await import("@/lib/publisher/adapters/youtube");

    expect(await holdYoutubeVideoPrivate("vid-1")).toBe("already-public");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });

  it("treats a video that no longer exists as nothing to hold", async () => {
    mockFetchRoutes(route(null));
    const { holdYoutubeVideoPrivate } = await import("@/lib/publisher/adapters/youtube");

    expect(await holdYoutubeVideoPrivate("vid-1")).toBe("missing");
  });
});
