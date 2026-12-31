import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { noteRefreshAccepted, noteRefreshRejected } from "@/lib/platform-health/refresh";
import { primaryAccountId } from "@/lib/publisher/accounts";
import { publisherConfig } from "@/lib/publisher/config";
import {
  isYoutubeReconnectRequired,
  isYoutubeScopeInsufficient,
  youtubeRefreshTokenFor,
  YOUTUBE_RECONNECT_FOR_SCOPE,
  YOUTUBE_RECONNECT_REQUIRED
} from "@/lib/publisher/googleAuth";
import { PermanentError, TransientError, fetchJson, fetchRaw } from "@/lib/publisher/http";
import { IMAGE_REFUSALS, isImagePost } from "@/lib/publisher/images";
import { bareTags, composeDescription } from "@/lib/publisher/metadata";
import { YOUTUBE_READ_UNITS, YOUTUBE_UNITS_PER_UPLOAD, YOUTUBE_UPDATE_UNITS } from "@/lib/publisher/quota";
import { youtubeHoldsForReview } from "@/lib/publisher/reviewHold";
import { formatInTimezone, toRfc3339Utc } from "@/lib/publisher/time";
import { debitUpload } from "@/lib/youtube/quotaSpend";
import type {
  FinalizeOptions,
  PlatformAdapter,
  PlatformState,
  PostResult,
  PublishInput,
  PublishPlan,
  QueueItem
} from "@/lib/publisher/types";

/**
 * YouTube Data API v3 — the one platform with native scheduling.
 *
 * A short is uploaded as privacyStatus "private" with status.publishAt set
 * to the target RFC3339 time; YouTube flips it public at that moment on its
 * own, so the schedule holds even if our runner never wakes again. A
 * long-form video is uploaded private with no publishAt and is left that
 * way: finalize() clears a go-live time instead of forcing it public.
 * Uploads use the resumable protocol (videos.insert, uploadType=resumable).
 * As a safety net for shorts, finalize() runs after the slot time and forces
 * the video public if YouTube did not flip it (some API projects have
 * publishAt silently ignored until they pass Google's audit).
 *
 * Quota: each upload costs ~1600 units of the default 10,000/day, so roughly
 * six uploads/day before requesting a quota increase.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const PAID_UPLOAD_URL = `${UPLOAD_URL},paidProductPlacementDetails`;
const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const THUMBNAIL_URL = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=media";
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;

const cachedTokens = new Map<string, { accessToken: string; expiresAt: number }>();

/**
 * Shared by the upload adapter and the channel-schedule reader. Each account
 * refreshes with its own stored refresh token (the primary account's comes
 * from .env or the original Connect YouTube flow) and caches its own access
 * token.
 */
export async function youtubeAccessToken(accountId: string = primaryAccountId("youtube")): Promise<string> {
  const { youtube } = publisherConfig();
  const refreshToken = await youtubeRefreshTokenFor(accountId);
  if (!youtube.clientId || !youtube.clientSecret || !refreshToken) {
    throw new PermanentError(
      "This YouTube account is not connected. Set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET, then use Connect YouTube in the Uploading Center (or set YOUTUBE_REFRESH_TOKEN for the primary account)."
    );
  }
  const cached = cachedTokens.get(accountId);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
  try {
    const data = await fetchJson<{ access_token: string; expires_in: number }>(TOKEN_URL, {
      label: "YouTube token refresh",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: youtube.clientId,
        client_secret: youtube.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token"
      })
    });
    cachedTokens.set(accountId, { accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 });
    await noteRefreshAccepted("youtube", accountId);
    return data.access_token;
  } catch (error) {
    if (isYoutubeReconnectRequired(error)) {
      cachedTokens.delete(accountId);
      // A revoked grant cannot recover through backoff. Record a permanent,
      // user-safe reason so the UI asks for one reconnect instead of exposing
      // Google's raw invalid_grant JSON or promising a retry that cannot work.
      const reconnect = new PermanentError(YOUTUBE_RECONNECT_REQUIRED);
      await noteRefreshRejected("youtube", accountId, reconnect);
      throw reconnect;
    }
    await noteRefreshRejected("youtube", accountId, error);
    throw error;
  }
}

type YoutubeBody = {
  snippet: { title: string; description: string; tags?: string[]; categoryId?: string };
  status: { privacyStatus: string; publishAt?: string; selfDeclaredMadeForKids: boolean };
  paidProductPlacementDetails?: { hasPaidProductPlacement: true };
};

function uploadUrl(body: YoutubeBody): string {
  return body.paidProductPlacementDetails ? PAID_UPLOAD_URL : UPLOAD_URL;
}

function buildBody(input: PublishInput): { body: YoutubeBody; scheduled: boolean; held: boolean } {
  const config = publisherConfig();
  const { item } = input;
  const publishAt = new Date(item.publishAt);
  const held = youtubeHoldsForReview(item);
  // publishAt is only honored on videos uploaded as "private", and only makes
  // sense when the end state is public and the time is still in the future.
  // A long-form upload never takes one: it stays private for review. An
  // explicit "Publish now" skips the hold and uploads it public straight away.
  const scheduled = !held && !input.publishNow && item.visibility === "public" && publishAt.getTime() > Date.now();
  const body: YoutubeBody = {
    snippet: {
      title: item.title.slice(0, 100),
      description: composeDescription(item, 5000),
      ...(bareTags(item).length > 0 ? { tags: bareTags(item) } : {}),
      ...(config.youtube.categoryId ? { categoryId: config.youtube.categoryId } : {})
    },
    status: {
      privacyStatus: held || scheduled ? "private" : item.visibility,
      ...(scheduled ? { publishAt: toRfc3339Utc(publishAt) } : {}),
      selfDeclaredMadeForKids: false
    },
    ...(item.paidPartnership ? { paidProductPlacementDetails: { hasPaidProductPlacement: true } } : {})
  };
  return { body, scheduled, held };
}

async function writeYoutubeStatus(videoId: string, token: string, status: Record<string, unknown>): Promise<void> {
  await debitUpload(YOUTUBE_UPDATE_UNITS);
  try {
    await fetchJson(`${VIDEOS_URL}?part=status`, {
      label: "YouTube privacy update",
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ id: videoId, status })
    });
  } catch (error) {
    if (isYoutubeScopeInsufficient(error)) throw new PermanentError(YOUTUBE_RECONNECT_FOR_SCOPE);
    throw error;
  }
}

/**
 * Renames a video that is already on the channel (scheduled or published).
 * videos.update with part=snippet replaces the whole snippet, so the current
 * one is read first and resent with only the title changed — categoryId is
 * required on snippet updates and must be preserved. Works under the existing
 * youtube.upload scope for videos this app uploaded.
 */
export async function updateYoutubeVideoPublishAt(
  videoId: string,
  publishAt: Date,
  accountId?: string
): Promise<void> {
  if (publishAt.getTime() <= Date.now()) {
    throw new PermanentError(`Cannot move YouTube video ${videoId} to a time that has already passed.`);
  }
  const token = await youtubeAccessToken(accountId);
  await debitUpload(YOUTUBE_READ_UNITS);
  const current = await fetchJson<{ items?: Array<{ status?: Record<string, unknown> }> }>(
    `${VIDEOS_URL}?part=status&id=${encodeURIComponent(videoId)}`,
    { label: "YouTube video status read", method: "GET", headers: { Authorization: `Bearer ${token}` } }
  );
  const status = current.items?.[0]?.status;
  if (!status) {
    throw new PermanentError(`YouTube video ${videoId} was not found — it may have been deleted from the channel.`);
  }
  const nextStatus: Record<string, unknown> = {
    ...status,
    privacyStatus: "private",
    publishAt: toRfc3339Utc(publishAt)
  };
  await debitUpload(YOUTUBE_UPDATE_UNITS);
  try {
    await fetchJson(`${VIDEOS_URL}?part=status`, {
      label: "YouTube schedule update",
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ id: videoId, status: nextStatus })
    });
  } catch (error) {
    if (isYoutubeScopeInsufficient(error)) throw new PermanentError(YOUTUBE_RECONNECT_FOR_SCOPE);
    throw error;
  }
}

function imageTypeOf(bytes: Buffer): "image/png" | "image/jpeg" | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  return null;
}

export async function setYoutubeThumbnail(videoId: string, imagePath: string, accountId?: string): Promise<void> {
  const size = (await stat(imagePath)).size;
  if (size > THUMBNAIL_MAX_BYTES) throw new PermanentError("YouTube takes covers up to 2 MB.");
  const bytes = await readFile(imagePath);
  const type = imageTypeOf(bytes);
  if (!type) throw new PermanentError("The cover has to be a PNG or JPEG picture.");
  const token = await youtubeAccessToken(accountId);
  await debitUpload(YOUTUBE_UPDATE_UNITS);
  await fetchJson(`${THUMBNAIL_URL}&videoId=${encodeURIComponent(videoId)}`, {
    label: "YouTube cover upload",
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": type },
    body: bytes,
    timeoutMs: 60_000
  });
}

export async function updateYoutubeVideoTitle(videoId: string, title: string, accountId?: string): Promise<void> {
  const token = await youtubeAccessToken(accountId);
  await debitUpload(YOUTUBE_READ_UNITS);
  const current = await fetchJson<{ items?: Array<{ snippet?: Record<string, unknown> }> }>(
    `${VIDEOS_URL}?part=snippet&id=${encodeURIComponent(videoId)}`,
    { label: "YouTube video snippet read", method: "GET", headers: { Authorization: `Bearer ${token}` } }
  );
  const snippet = current.items?.[0]?.snippet;
  if (!snippet) {
    throw new PermanentError(`YouTube video ${videoId} was not found — it may have been deleted from the channel.`);
  }
  await debitUpload(YOUTUBE_UPDATE_UNITS);
  await fetchJson(`${VIDEOS_URL}?part=snippet`, {
    label: "YouTube title update",
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ id: videoId, snippet: { ...snippet, title: title.slice(0, 100) } })
  });
}

/**
 * Called by the runner once a scheduled post's slot time has passed, and by
 * publish() when the item already carries a video id.
 * YouTube normally flips a short public itself via status.publishAt, but
 * that is not guaranteed (notably, API projects that haven't completed
 * Google's audit get uploads locked private and publishAt is ignored) — so
 * verify, and force privacyStatus "public" with videos.update if needed.
 * A long-form video is the opposite: leave it private, and clear publishAt
 * so YouTube does not flip it.
 */
async function finalizeYoutube(item: QueueItem, state: PlatformState, options: FinalizeOptions = {}): Promise<PostResult> {
  if (!state.postId) {
    throw new PermanentError(`YouTube post for ${item.clipPath} has no video id recorded — cannot verify it went public.`);
  }
  const token = await youtubeAccessToken(item.accountId);
  await debitUpload(YOUTUBE_READ_UNITS);
  const current = await fetchJson<{ items?: Array<{ status?: Record<string, unknown> }> }>(
    `${VIDEOS_URL}?part=status&id=${encodeURIComponent(state.postId)}`,
    { label: "YouTube video status check", method: "GET", headers: { Authorization: `Bearer ${token}` } }
  );
  const status = current.items?.[0]?.status;
  if (!status) {
    throw new PermanentError(`YouTube video ${state.postId} was not found — it may have been deleted from the channel.`);
  }
  if (youtubeHoldsForReview(item)) {
    if (status.privacyStatus === "public") {
      return { status: "published", postId: state.postId, detail: "already public on YouTube" };
    }
    if (status.publishAt || status.privacyStatus !== "private") {
      await clearYoutubeGoLive(state.postId, token, status);
      return {
        status: "published",
        postId: state.postId,
        detail: "kept private for review - cleared the go-live time so YouTube will not publish it"
      };
    }
    return {
      status: "published",
      postId: state.postId,
      detail: "uploaded private for review - YouTube will not publish it"
    };
  }
  if (status.privacyStatus === "public") {
    return { status: "published", postId: state.postId, detail: "went public on schedule (YouTube honored status.publishAt)" };
  }
  // Reached from publish() on a retry, this can run BEFORE the slot: the video
  // is sitting private with its publishAt ahead of it, exactly as intended, and
  // forcing it public here would post it early. Only the board's explicit
  // "Publish now" (options.publishNow, set by the forced run alone) goes past
  // this guard; a retry and the scheduler never do.
  const early = new Date(item.publishAt).getTime() > Date.now();
  if (early && !options.publishNow) {
    return { status: "scheduled", postId: state.postId, detail: "already uploaded and waiting for its slot on YouTube" };
  }
  // Keep the rest of the status part intact; drop publishAt (it has passed
  // and must not be resent with a non-private video) and set it public.
  const nextStatus: Record<string, unknown> = { ...status, privacyStatus: "public" };
  delete nextStatus.publishAt;
  await writeYoutubeStatus(state.postId, token, nextStatus);
  return {
    status: "published",
    postId: state.postId,
    detail:
      early && options.publishNow
        ? "set public now at your request, ahead of its slot"
        : "YouTube left the video private past its slot time — set it public via videos.update"
  };
}

/** Writes the status back private with no go-live time, keeping every other field. */
async function clearYoutubeGoLive(videoId: string, token: string, status: Record<string, unknown>): Promise<void> {
  const nextStatus: Record<string, unknown> = { ...status, privacyStatus: "private" };
  delete nextStatus.publishAt;
  await writeYoutubeStatus(videoId, token, nextStatus);
}

/**
 * Keeps a video the channel already holds from going live: clears its go-live
 * time and leaves it private. This is what Remove does for a post YouTube has
 * already taken - reversible (set a time again in Studio), and it never deletes
 * the video. A video that is already public cannot be taken back by this, and
 * one that no longer exists needs nothing.
 */
export async function holdYoutubeVideoPrivate(
  videoId: string,
  accountId?: string
): Promise<"held" | "already-private" | "already-public" | "missing"> {
  const token = await youtubeAccessToken(accountId);
  await debitUpload(YOUTUBE_READ_UNITS);
  const current = await fetchJson<{ items?: Array<{ status?: Record<string, unknown> }> }>(
    `${VIDEOS_URL}?part=status&id=${encodeURIComponent(videoId)}`,
    { label: "YouTube video status check", method: "GET", headers: { Authorization: `Bearer ${token}` } }
  );
  const status = current.items?.[0]?.status;
  if (!status) return "missing";
  if (status.privacyStatus === "public") return "already-public";
  if (!status.publishAt && status.privacyStatus === "private") return "already-private";
  await clearYoutubeGoLive(videoId, token, status);
  return "held";
}

type SessionState = {
  /** The upload already completed and YouTube handed back this video. */
  videoId?: string;
  /** The session is alive and has this many bytes; undefined means it is gone. */
  receivedBytes?: number;
};

/**
 * Asks an existing resumable session what it received, using the zero-length
 * "PUT with Content-Range: bytes * /<size>" query the protocol defines.
 *
 *  - 200/201 → the bytes all arrived and the video exists; the body is the
 *    video resource, so the id can be adopted without uploading anything.
 *  - 308 → the session is open and partially filled; Range gives the offset.
 *  - 404/410 → the session expired (they last a week) and produced no video.
 *
 * Any other status is left to the caller's normal error handling.
 */
async function adoptResumableSession(sessionUrl: string, token: string, size: number): Promise<SessionState> {
  let response: Response;
  try {
    response = await fetch(sessionUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes */${size}` }
    });
  } catch (error) {
    throw new TransientError(
      `YouTube resumable session query network error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (response.status === 404 || response.status === 410) return {};
  if (response.status === 308) {
    // "bytes=0-524287" — the last byte received. No Range header at all means
    // the session exists but has nothing in it yet.
    const range = response.headers.get("range");
    const end = range ? Number(range.split("-")[1]) : NaN;
    return { receivedBytes: Number.isFinite(end) ? end + 1 : 0 };
  }
  if (response.ok) {
    const text = await response.text().catch(() => "");
    let id: string | undefined;
    try {
      id = (JSON.parse(text) as { id?: string }).id;
    } catch {
      id = undefined;
    }
    if (!id) {
      throw new PermanentError(
        `YouTube reported the resumable upload complete but returned no video id: ${text.slice(0, 200)}`
      );
    }
    return { videoId: id };
  }
  const text = await response.text().catch(() => "");
  throw response.status === 408 || response.status === 429 || response.status >= 500
    ? new TransientError(`YouTube resumable session query failed (HTTP ${response.status}): ${text.slice(0, 500)}`)
    : new PermanentError(`YouTube resumable session query failed (HTTP ${response.status}): ${text.slice(0, 500)}`);
}

/** Sends the remaining bytes of a resumable session and returns the video id. */
async function sendResumableBytes(
  sessionUrl: string,
  token: string,
  localPath: string,
  size: number,
  from: number
): Promise<string> {
  // Open only the remaining range, after the session handle is durable. Memory
  // stays bounded even for multi-hour masters, and a resumed upload never reads
  // the already-accepted prefix.
  const remaining = size - from;
  if (!Number.isSafeInteger(from) || from < 0 || remaining <= 0) {
    throw new TransientError("YouTube resumable session returned no valid remaining byte range. Retry to query its status.");
  }
  const media = createReadStream(localPath, { start: from, end: size - 1 });
  try {
    const upload = await fetchJson<{ id?: string }>(sessionUrl, {
      label: "YouTube video upload",
      method: "PUT",
      // This is a media transfer, not a small JSON call. A long-form upload
      // must not inherit the helper's 20-second metadata deadline.
      timeoutMs: 0,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "video/mp4",
        "Content-Length": String(remaining),
        ...(from > 0 ? { "Content-Range": `bytes ${from}-${size - 1}/${size}` } : {})
      },
      body: media
    });
    if (!upload.id) throw new PermanentError("YouTube upload finished but returned no video id.");
    return upload.id;
  } finally {
    // Also close on an early HTTP rejection or network error.
    media.destroy();
  }
}

export const youtubeAdapter: PlatformAdapter = {
  id: "youtube",

  configured(): boolean {
    const { youtube } = publisherConfig();
    return Boolean(youtube.clientId && youtube.clientSecret && youtube.refreshToken);
  },

  async validateAuth(): Promise<void> {
    await youtubeAccessToken();
  },

  buildPlan(input: PublishInput): PublishPlan {
    const config = publisherConfig();
    const { body, scheduled, held } = buildBody(input);
    const publishAt = new Date(input.item.publishAt);
    return {
      platform: "youtube",
      endpoint: uploadUrl(body),
      payload: { ...body },
      publishAtUtc: toRfc3339Utc(publishAt),
      publishAtLocal: formatInTimezone(publishAt, config.timezone),
      notes: [
        held
          ? "Uploads as private and stays private. Make it public yourself after review."
          : scheduled
            ? "Uploads as private with status.publishAt — YouTube publishes it natively at the target time."
            : `Uploads directly as ${body.status.privacyStatus} (no future public time to schedule).`,
        "Upload costs ~1600 quota units of the 10,000/day default."
      ]
    };
  },

  async publish(input: PublishInput): Promise<PostResult> {
    if (isImagePost(input.item)) throw new PermanentError(IMAGE_REFUSALS.youtube!);
    const state = input.item.platforms.youtube;
    // The video is already on the channel — a retry that re-uploaded here would
    // leave two copies of the same clip. Finish that one instead.
    if (state?.postId) return finalizeYoutube(input.item, state, { publishNow: input.publishNow });
    // Everything up to here is safe to repeat: reading config, refreshing the
    // token and checking the file put nothing on the channel. A failure in this
    // stretch (the "token refresh network error" kind) can retry freely.
    const token = await youtubeAccessToken(input.item.accountId);
    const { body, scheduled, held } = buildBody(input);
    const size = (await stat(input.localPath)).size;
    const describe = (id: string): PostResult => ({
      status: scheduled ? "scheduled" : "published",
      postId: id,
      detail: held
        ? "uploaded private for review - YouTube will not publish it"
        : scheduled
          ? `scheduled via status.publishAt=${toRfc3339Utc(new Date(input.item.publishAt))}`
          : input.publishNow
            ? `published now at your request (uploaded as ${body.status.privacyStatus})`
            : `uploaded as ${body.status.privacyStatus}`
    });

    // A session URL left over from a previous attempt means bytes may already
    // have reached YouTube. Ask that session what it got before assuming
    // nothing did — this is the difference between resuming one upload and
    // publishing the same clip twice.
    const existing = state?.containerId;
    if (existing) {
      const resumed = await adoptResumableSession(existing, token, size);
      if (resumed.videoId) return describe(resumed.videoId);
      if (resumed.receivedBytes !== undefined) {
        const id = await sendResumableBytes(existing, token, input.localPath, size, resumed.receivedBytes);
        return describe(id);
      }
      // The session is gone (expired or unknown). Falling through starts a new
      // one, which is safe: an expired session never produced a video.
    }

    // Step 1: open a resumable session; the video's metadata goes here.
    await debitUpload(YOUTUBE_UNITS_PER_UPLOAD);
    const init = await fetchRaw(uploadUrl(body), {
      label: "YouTube resumable init",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "video/mp4",
        "X-Upload-Content-Length": String(size)
      },
      body: JSON.stringify(body)
    });
    const sessionUrl = init.headers.get("location");
    if (!sessionUrl) throw new PermanentError("YouTube resumable init returned no session Location header.");
    // Record the session BEFORE any bytes move. If the upload lands but the
    // response never gets back to us, this is what stops the next run from
    // creating a second video.
    await input.onHandle?.(sessionUrl);

    // Step 2: stream the bytes; the saved session can resume after a drop.
    const id = await sendResumableBytes(sessionUrl, token, input.localPath, size, 0);
    return describe(id);
  },

  finalize: (item, state, options) => finalizeYoutube(item, state, options)
};
