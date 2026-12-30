import { stat } from "node:fs/promises";
import path from "node:path";
import { getJob } from "@/lib/clipping/jobs";
import { accountIdConfigured, getAccount, isPrimaryAccountId, primaryAccountId } from "@/lib/publisher/accounts";
import { configuredPlatforms, hostingConfigured, publisherConfig } from "@/lib/publisher/config";
import { PUBLISHING_OFF_MESSAGE } from "@/lib/publisher/enabledMessage";
import { hostImages, hostMedia } from "@/lib/publisher/hosting";
import {
  MAX_IMAGES_PER_POST,
  PUBLIC_URL_PLATFORMS,
  isSupportedImagePath,
  splitImagePlatforms,
  SUPPORTED_IMAGE_EXTENSIONS
} from "@/lib/publisher/images";
import {
  DuplicatePostError,
  duplicateQueueMessage,
  findDuplicateInQueue,
  type DuplicateCandidate
} from "@/lib/publisher/duplicates";
import { completePostMetadata } from "@/lib/publisher/postMetadata";
import { withFacebookAlongsideInstagram } from "@/lib/publisher/metaPairing";
import { paidLabelProblem } from "@/lib/publisher/paidPartnership";
import type { QueueWriter } from "@/lib/publisher/audit";
import { newPlatformState, publishQueue, type PublishQueue } from "@/lib/publisher/queue";
import { assertBookable } from "@/lib/publisher/schedule";
import { assertShortsRoom, firstSlotWithShortsRoom, shortsLimit } from "@/lib/publisher/shortsCap";
import { generateSlots, nextBookableSlot } from "@/lib/publisher/slots";
import { finalizeTitle } from "@/lib/title/finalize";
import { resolvePublishAt } from "@/lib/publisher/time";
import { prepareVerticalMedia, type PostFormat } from "@/lib/publisher/vertical";
import type { PlatformId, PlatformState, QueueItem, TiktokPostOptions, Visibility } from "@/lib/publisher/types";

const PLATFORM_LABELS: Record<PlatformId, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  linkedin: "LinkedIn"
};

function manualPlatformState(platform: PlatformId): PlatformState {
  return {
    status: "manual",
    attempts: 0,
    note: `${PLATFORM_LABELS[platform]} isn't connected for this account yet — post this clip by hand at the scheduled time, or connect the account so future posts publish automatically.`
  };
}

function heldForVisibilityState(platform: PlatformId): PlatformState {
  return {
    status: "manual",
    attempts: 0,
    note: `${PLATFORM_LABELS[platform]} only posts publicly, and this post is not public, so it is held as a reminder instead of being posted. Post it by hand at the scheduled time, or schedule it again as a public post.`
  };
}

function platformState(
  platform: PlatformId,
  connected: boolean,
  visibility: Visibility,
  held: (platform: PlatformId) => PlatformState
): PlatformState {
  if (platform === "linkedin" && visibility !== "public") return heldForVisibilityState(platform);
  return connected ? newPlatformState() : held(platform);
}

/**
 * A picture post that can't publish itself is not a clip waiting to be dragged
 * into an upload box — the slides are already rendered, and the only thing
 * missing is knowing there are eight of them and where. The card links to them;
 * this is what it says.
 */
function manualImagePlatformState(platform: PlatformId, pictures: number): PlatformState {
  const what = pictures > 1 ? `all ${pictures} slides are` : "the picture is";
  return {
    status: "manual",
    attempts: 0,
    note: `${PLATFORM_LABELS[platform]} isn't connected for this account yet — ${what} rendered and ready to post by hand at the scheduled time (open them from this card), or connect the account so future posts publish automatically.`
  };
}

/**
 * enqueue(clip_path, caption, publish_at, platforms) — the single entry point
 * the clipper (or you, via CLI/API) calls when a clip is finished. Missing
 * title/caption/hashtags are generated (Claude when ANTHROPIC_API_KEY is set,
 * heuristic otherwise), the publish time is interpreted in PUBLISH_TIMEZONE,
 * and media is uploaded to the hosting bucket when the item needs a public
 * URL (Instagram always; everything when the queue lives in R2, because the
 * GitHub Actions runner has no access to local files).
 */

export type EnqueueOptions = {
  clipPath: string;
  /** "YYYY-MM-DDTHH:mm" in PUBLISH_TIMEZONE, or full ISO-8601 with offset. */
  publishAt: string | Date;
  caption?: string;
  title?: string;
  hashtags?: string[];
  platforms?: PlatformId[];
  visibility?: Visibility;
  jobId?: string;
  /** The pipeline run this output belongs to (see QueueItem.runId). */
  runId?: string;
  /**
   * What this file is being posted AS. `"short"` (the default) is the vertical
   * Shorts/Reels/TikTok path, reshaped and refused above three minutes;
   * `"long"` is a full-length YouTube upload, posted as it is.
   */
  format?: PostFormat;
  /**
   * The social account (accounts.ts) the post belongs to. Omitted or a
   * platform's primary id → the platform's primary account (today's .env
   * credentials), same as before accounts existed.
   */
  accountId?: string;
  /** Extra context for metadata generation (stream title, topic, spoken text). */
  metadataSource?: { streamTitle?: string; topic?: string; spokenText?: string };
  /**
   * The creator's TikTok consent for this post (tiktokPost.ts). Without it a
   * TikTok post takes the inbox flow, where the creator answers the same
   * questions inside TikTok before it goes live.
   */
  tiktok?: TiktokPostOptions;
  /**
   * Books a time today. Only a person asking for it, never anything automatic —
   * see `schedule.ts` for why the day a batch is booked is off limits.
   */
  allowSameDay?: boolean;
  /** Queues a post the queue already carries. Only a person asking for it. */
  allowDuplicate?: boolean;
  /**
   * false books Instagram without the Facebook Page riding along
   * (metaPairing.ts). Only a person asking for it; omitted pairs as before.
   */
  pairFacebook?: boolean;
  /** A sponsored post (paidPartnership.ts): YouTube and Instagram only, labelled there. */
  paidPartnership?: boolean;
  /**
   * Which entry point asked for this post, recorded in the queue's audit log
   * (`audit.ts`). `enqueue` is the one door into the queue, so without this
   * every booking would read the same and the log could not tell the pipeline's
   * unattended run from a person on the Uploading Center.
   */
  by?: QueueWriter;
};

/**
 * A queue item's path must be a FILE. `stat()` alone is not that check — a
 * directory passes it happily, which is how 27 carousel items came to sit on
 * the live queue pointing at `data\carousels\carousel-<uuid>`, the folder,
 * instead of a picture inside it. Nothing noticed until each one failed at its
 * own slot, silently, days apart. The queue is the wrong place to discover
 * this: refuse it at the door.
 */
async function assertRegularFile(absolute: string, missingMessage: string): Promise<void> {
  const info = await stat(absolute).catch(() => null);
  if (!info) throw new Error(missingMessage);
  if (!info.isFile()) {
    throw new Error(
      `${absolute} is a folder, not a file — a scheduled post needs the file itself, not the directory holding it.`
    );
  }
}

/**
 * Resolves the target account. A primary id normalizes back to "no account" so
 * items keep the legacy shape; a non-primary account must exist and can only
 * take posts for its own platform.
 */
async function resolveAccountId(requested: string | undefined, platforms: PlatformId[]): Promise<string | undefined> {
  let accountId = requested;
  if (accountId && isPrimaryAccountId(accountId)) accountId = undefined;
  if (!accountId) return undefined;
  const account = await getAccount(accountId);
  if (!account) throw new Error("That account no longer exists — pick another one in the Uploading Center.");
  if (platforms.some((p) => p !== account.platform)) {
    throw new Error(`Account "${account.label}" is a ${account.platform} account — it cannot take ${platforms.join("/")} posts.`);
  }
  return accountId;
}

/**
 * Platforms without credentials still save — as "manual" reminders — so
 * assigning a post to TikTok/Instagram before those APIs are connected never
 * errors. Configuring credentials is all it takes for the same platforms to
 * publish automatically.
 */
async function configuredPlatformSet(
  platforms: PlatformId[],
  accountId: string | undefined,
  config: ReturnType<typeof publisherConfig>
): Promise<Set<PlatformId>> {
  const configured = new Set<PlatformId>();
  for (const platform of platforms) {
    if (await accountIdConfigured(platform, accountId ?? primaryAccountId(platform), config)) configured.add(platform);
  }
  return configured;
}

/**
 * The two rules every enqueue obeys, checked against the live queue right before
 * the item is added: not today (`schedule.ts`), and not a second copy of
 * something already scheduled (`duplicates.ts`). Both are checked HERE rather
 * than at each call site because there are seven call sites and one of them is
 * an HTTP route that will happily take any instant it is given.
 */
async function assertSchedulable(input: {
  queue: PublishQueue;
  publishAt: Date;
  timeZone: string;
  candidate: DuplicateCandidate;
  allowSameDay?: boolean;
  allowDuplicate?: boolean;
}): Promise<void> {
  assertBookable(input.publishAt, new Date(), input.timeZone, { allowSameDay: input.allowSameDay });
  if (input.allowDuplicate) return;
  const duplicate = findDuplicateInQueue(input.candidate, await input.queue.list());
  if (duplicate) throw new DuplicatePostError(duplicateQueueMessage(duplicate), duplicate.item.id);
}

// Rendering, metadata and hosting can finish concurrently. The final check
// and insertion share one short critical section so neither booking can miss
// the other and queue the same file (or exceed the daily Shorts limit).
let bookings = Promise.resolve();

async function saveBooking(options: Parameters<typeof assertSchedulable>[0] & {
  item: QueueItem;
  writer: QueueWriter;
  shortsPerDay?: number;
}): Promise<void> {
  const pending = bookings.then(async () => {
    await assertSchedulable(options);
    if (options.shortsPerDay !== undefined) {
      assertShortsRoom(
        await options.queue.list(),
        options.publishAt,
        options.timeZone,
        options.shortsPerDay,
        options.item.sourceClipPath ?? options.item.clipPath
      );
    }
    await options.queue.add(options.item, options.writer);
  });
  bookings = pending.catch(() => undefined);
  await pending;
}

export async function enqueue(options: EnqueueOptions): Promise<QueueItem> {
  const config = publisherConfig();
  if (!config.enabled) {
    throw new Error(PUBLISHING_OFF_MESSAGE);
  }

  const absolute = path.isAbsolute(options.clipPath) ? options.clipPath : path.join(process.cwd(), options.clipPath);
  await assertRegularFile(absolute, `Clip file not found: ${options.clipPath}`);

  const platforms = withFacebookAlongsideInstagram(
    (options.platforms?.length ? options.platforms : config.platforms).filter((p, i, list) => list.indexOf(p) === i),
    options.accountId,
    options.paidPartnership ? false : options.pairFacebook
  );
  if (platforms.length === 0) throw new Error("No platforms selected (check PUBLISH_PLATFORMS).");
  const labelProblem = paidLabelProblem(options.paidPartnership, platforms);
  if (labelProblem) throw new Error(labelProblem);

  const accountId = await resolveAccountId(options.accountId, platforms);
  const configured = await configuredPlatformSet(platforms, accountId, config);
  const igAutomated = platforms.includes("instagram") && configured.has("instagram");
  // Facebook Reels are transferred from a public URL too, so a Page riding
  // along on an Instagram post needs the same hosted copy.
  const fbAutomated = platforms.includes("facebook") && configured.has("facebook");

  const needsHosting =
    igAutomated ||
    fbAutomated ||
    config.queueBackend === "r2" ||
    process.env.TIKTOK_UPLOAD_MODE?.trim().toLowerCase() === "url";
  if (igAutomated && !hostingConfigured(config)) {
    // Instagram pulls the clip from a public HTTPS URL. The S3_* variables
    // (Cloudflare R2 free tier) are what make the app host it.
    throw new Error(
      "Add Media hosting in Settings > Accounts first (Instagram and Facebook need a public link to each video)."
    );
  }

  const publishAtDate =
    options.publishAt instanceof Date ? options.publishAt : resolvePublishAt(options.publishAt, config.timezone);
  // Checked before the vertical re-render below, which is minutes of ffmpeg: a
  // post that is refused for its time should be refused straight away.
  assertBookable(publishAtDate, new Date(), config.timezone, { allowSameDay: options.allowSameDay });
  const format: PostFormat = options.format ?? "short";
  if (format === "short") {
    // The video being booked: another platform of a clip already on the day is
    // not another short. Keyed by the file named here, which is what a
    // re-rendered item records as its `sourceClipPath`.
    assertShortsRoom(
      await publishQueue(config).list(),
      publishAtDate,
      config.timezone,
      shortsLimit(config),
      path.relative(process.cwd(), absolute)
    );
  }

  // A short-form post is vertical (Shorts / Reels / TikTok), so a landscape
  // source is re-rendered vertical here — before hosting and before the queue
  // records the path — because YouTube classifies Shorts purely by the file's
  // aspect ratio and duration; a landscape upload would land as a long-form
  // video. A long-form post is meant to land exactly that way and passes
  // through untouched.
  const prepared = await prepareVerticalMedia(absolute, platforms, format);
  if (prepared.converted) {
    console.log(`[publisher] ${path.basename(absolute)} is landscape — posting the 9:16 render ${path.basename(prepared.path)}`);
  }

  // Both the file that will be posted and the one it was rendered from, so a
  // landscape master and its vertical render are one post, not two.
  await assertSchedulable({
    queue: publishQueue(config),
    publishAt: publishAtDate,
    timeZone: config.timezone,
    candidate: { paths: [prepared.path, absolute], jobId: options.jobId, title: options.title, platforms },
    allowSameDay: options.allowSameDay,
    allowDuplicate: options.allowDuplicate
  });

  // Whatever the request left blank is filled here, for every route in.
  const { title: baseTitle, caption, hashtags } = await completePostMetadata(
    options,
    options.metadataSource ?? { streamTitle: path.basename(absolute) }
  );

  const id = crypto.randomUUID().slice(0, 8);

  // Shared post-processing: optionally inject one category-aware emoji and log
  // the title for later CTR analysis. Both the short-form (here) and long-form
  // pipelines run the same finalizeTitle step, so emoji behaviour stays
  // consistent. With emoji disabled this returns the title unchanged.
  const finalized = await finalizeTitle({
    baseTitle,
    category: options.metadataSource?.topic,
    pipelineType: format,
    videoId: id
  });
  const title = finalized.title;
  const visibility: Visibility = format === "long" ? "private" : (options.visibility ?? config.defaultVisibility);
  const item: QueueItem = {
    id,
    clipPath: path.relative(process.cwd(), prepared.path),
    ...(prepared.converted ? { sourceClipPath: path.relative(process.cwd(), absolute) } : {}),
    title,
    caption,
    hashtags,
    publishAt: publishAtDate.toISOString(),
    visibility,
    ...(format === "long" ? { format } : {}),
    ...(options.paidPartnership ? { paidPartnership: true } : {}),
    createdAt: new Date().toISOString(),
    jobId: options.jobId,
    ...(options.runId ? { runId: options.runId } : {}),
    ...(accountId ? { accountId } : {}),
    ...(options.tiktok && platforms.includes("tiktok") ? { tiktok: options.tiktok } : {}),
    platforms: Object.fromEntries(
      platforms.map((p) => [p, platformState(p, configured.has(p), visibility, manualPlatformState)])
    )
  };

  if (needsHosting && hostingConfigured(config)) {
    const hosted = await hostMedia(prepared.path, id);
    item.mediaKey = hosted.key;
  }

  await saveBooking({
    queue: publishQueue(config), publishAt: publishAtDate, timeZone: config.timezone,
    candidate: { paths: [prepared.path, absolute], jobId: options.jobId, title: options.title, platforms },
    allowSameDay: options.allowSameDay, allowDuplicate: options.allowDuplicate,
    item, writer: options.by ?? "enqueue", ...(format === "short" ? { shortsPerDay: shortsLimit(config) } : {})
  });
  return item;
}

export type EnqueueImageOptions = {
  /** Absolute or repo-relative image files, in the order they should appear. */
  imagePaths: string[];
  /** "YYYY-MM-DDTHH:mm" in PUBLISH_TIMEZONE, or full ISO-8601 with offset. */
  publishAt: string | Date;
  caption?: string;
  title?: string;
  hashtags?: string[];
  /** Defaults to the image-capable platforms among PUBLISH_PLATFORMS. */
  platforms?: PlatformId[];
  visibility?: Visibility;
  jobId?: string;
  /** The pipeline run this output belongs to (see QueueItem.runId). */
  runId?: string;
  accountId?: string;
  metadataSource?: { streamTitle?: string; topic?: string; spokenText?: string };
  /** See EnqueueOptions — a person's override, never anything automatic. */
  allowSameDay?: boolean;
  allowDuplicate?: boolean;
  /** See EnqueueOptions. */
  pairFacebook?: boolean;
  /** See EnqueueOptions. */
  by?: QueueWriter;
};

/**
 * enqueueImagePost(image_paths, caption, publish_at, platforms) — the picture
 * twin of enqueue(). One image posts as a single picture; several post as an
 * ordered carousel. Nothing is sent here: the item lands at its slot for the
 * publish runner, exactly like a video.
 *
 * Platforms that cannot carry a picture post are refused NOW, with the reason,
 * rather than queued to fail at their slot.
 */
export async function enqueueImagePost(options: EnqueueImageOptions): Promise<QueueItem> {
  const config = publisherConfig();
  if (!config.enabled) {
    throw new Error(PUBLISHING_OFF_MESSAGE);
  }

  const requested = options.imagePaths.filter((entry) => entry.trim().length > 0);
  if (requested.length === 0) throw new Error("An image post needs at least one picture.");
  if (requested.length > MAX_IMAGES_PER_POST) {
    throw new Error(
      `An image post can carry at most ${MAX_IMAGES_PER_POST} pictures — this one has ${requested.length}. Split the deck.`
    );
  }

  const absolutePaths = requested.map((entry) => (path.isAbsolute(entry) ? entry : path.join(process.cwd(), entry)));
  for (const absolute of absolutePaths) {
    if (!isSupportedImagePath(absolute)) {
      throw new Error(
        `${path.basename(absolute)} is not a supported picture (${SUPPORTED_IMAGE_EXTENSIONS.join(", ")}).`
      );
    }
    await assertRegularFile(absolute, `Image file not found: ${absolute}`);
  }

  const asked = withFacebookAlongsideInstagram(
    (options.platforms?.length ? options.platforms : config.platforms).filter((p, i, list) => list.indexOf(p) === i),
    options.accountId,
    options.pairFacebook
  );
  if (asked.length === 0) throw new Error("No platforms selected (check PUBLISH_PLATFORMS).");

  const { supported, refused } = splitImagePlatforms(asked);
  // An explicit ask for a platform that cannot do this is an error, not a
  // silent drop; falling back to PUBLISH_PLATFORMS just filters.
  if (options.platforms?.length && refused.length > 0) {
    throw new Error(refused.map((entry) => entry.reason).join(" "));
  }
  if (supported.length === 0) {
    throw new Error(
      `None of the switched-on platforms can post pictures. ${refused.map((entry) => entry.reason).join(" ")}`.trim()
    );
  }

  const accountId = await resolveAccountId(options.accountId, supported);
  const configured = await configuredPlatformSet(supported, accountId, config);

  // Instagram and Facebook pull the file from a public HTTPS URL, so an
  // automated image post for either cannot exist without hosting. Say so now.
  const needsPublicUrl = [...configured].some((platform) => PUBLIC_URL_PLATFORMS.includes(platform));
  const needsHosting = needsPublicUrl || config.queueBackend === "r2";
  if (needsPublicUrl && !hostingConfigured(config)) {
    // Operator detail (the S3_* variables and the R2 free tier) belongs here,
    // not in the message the user reads.
    throw new Error(
      "Add Media hosting in Settings > Accounts first (Instagram and Facebook need a public link to each picture)."
    );
  }

  const publishAtDate =
    options.publishAt instanceof Date ? options.publishAt : resolvePublishAt(options.publishAt, config.timezone);
  await assertSchedulable({
    queue: publishQueue(config),
    publishAt: publishAtDate,
    timeZone: config.timezone,
    candidate: { paths: absolutePaths, jobId: options.jobId, title: options.title, platforms: supported },
    allowSameDay: options.allowSameDay,
    allowDuplicate: options.allowDuplicate
  });

  const { title, caption, hashtags } = await completePostMetadata(
    options,
    options.metadataSource ?? { streamTitle: path.basename(absolutePaths[0]) }
  );

  const id = crypto.randomUUID().slice(0, 8);
  const relativePaths = absolutePaths.map((absolute) => path.relative(process.cwd(), absolute));

  const visibility: Visibility = options.visibility ?? config.defaultVisibility;
  const item: QueueItem = {
    id,
    mediaKind: "image",
    imagePaths: relativePaths,
    // The first picture also fills clipPath, so the pipeline's "already
    // scheduled" check and the calendar keep seeing this post (see images.ts).
    clipPath: relativePaths[0],
    title,
    caption,
    hashtags,
    publishAt: publishAtDate.toISOString(),
    visibility,
    createdAt: new Date().toISOString(),
    jobId: options.jobId,
    ...(options.runId ? { runId: options.runId } : {}),
    ...(accountId ? { accountId } : {}),
    platforms: Object.fromEntries(
      supported.map((p) => [
        p,
        platformState(p, configured.has(p), visibility, (platform) => manualImagePlatformState(platform, relativePaths.length))
      ])
    )
  };

  if (needsHosting && hostingConfigured(config)) {
    item.imageKeys = await hostImages(absolutePaths, id);
    item.mediaKey = item.imageKeys[0];
  }

  await saveBooking({
    queue: publishQueue(config), publishAt: publishAtDate, timeZone: config.timezone,
    candidate: { paths: absolutePaths, jobId: options.jobId, title: options.title, platforms: supported },
    allowSameDay: options.allowSameDay, allowDuplicate: options.allowDuplicate,
    item, writer: options.by ?? "enqueue-image"
  });
  return item;
}

/**
 * Opt-in hook called by the clip export pipeline when an export finishes.
 * Requires both publishing flags and a known job eligible for automatic booking.
 * A publishing hiccup must never fail the export.
 *
 * It used to schedule the post PUBLISH_AUTO_ENQUEUE_DELAY_MINUTES from now,
 * which is the same day — so every export of a batch queued itself for this
 * afternoon. It takes the first bookable slot instead, on the first day that
 * still has room under the shorts-per-day limit (free or not: `enqueue`
 * refuses the duplicate, not the collision, and the Uploading Center is where
 * a slot clash is resolved).
 */
export async function maybeAutoEnqueueExport(input: {
  jobId: string;
  exportPath: string;
  spokenText?: string;
}): Promise<QueueItem | null> {
  const config = publisherConfig();
  if (!config.enabled || !config.autoEnqueue) return null;
  try {
    const job = await getJob(input.jobId);
    if (!job || job.reviewOnly) return null;
    const slots = generateSlots({ timeZone: config.timezone, days: config.bookingHorizonDays })
      .filter((slot) => slot.bookable)
      .map((slot) => slot.utc);
    const publishAt =
      firstSlotWithShortsRoom(
        slots,
        await publishQueue(config).list(),
        config.timezone,
        shortsLimit(config),
        path.relative(process.cwd(), path.isAbsolute(input.exportPath) ? input.exportPath : path.join(process.cwd(), input.exportPath))
      ) ??
      nextBookableSlot({ timeZone: config.timezone }).utc;
    const item = await enqueue({
      clipPath: input.exportPath,
      publishAt: new Date(publishAt),
      jobId: input.jobId,
      platforms: configuredPlatforms(config),
      metadataSource: {
        streamTitle: job.fileName,
        topic: job.topic,
        spokenText: input.spokenText
      }
    });
    console.log(`[publisher] auto-enqueued export ${path.basename(input.exportPath)} as item ${item.id}`);
    return item;
  } catch (error) {
    console.warn(
      `[publisher] auto-enqueue skipped for ${path.basename(input.exportPath)}: ${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
}
