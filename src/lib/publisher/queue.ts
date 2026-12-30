import { createHash } from "node:crypto";
import { DEFAULT_REVIEW_POLICY, legAwaitingApproval, legHoldable, type HeldSince, type ReviewPolicy } from "@/lib/publisher/approval";
import { readReviewPolicy } from "@/lib/publisher/approvalStore";
import { recordQueueMutations, type QueueWriter } from "@/lib/publisher/audit";
import { publisherConfig, type PublisherConfig } from "@/lib/publisher/config";
import { mediaHost } from "@/lib/publisher/hosting";
import { preSchedulesItem } from "@/lib/publisher/nativeScheduling";
import { youtubeHoldsForReview } from "@/lib/publisher/reviewHold";
import { mergeById, snapshotById } from "@/lib/publisher/queueMerge";
import { rearmItem, type RearmScope } from "@/lib/publisher/rearm";
import { ReleaseUnplacedError, planRelease, type ReleaseMove, type ReleaseTarget } from "@/lib/publisher/release";
import { shortsLimit } from "@/lib/publisher/shortsCap";
import { REARM_MAX_SLOT_AGE_MS } from "@/lib/publisher/slotAge";
import { generateSlots, slotGrid } from "@/lib/publisher/slots";
import { FileQueueStore, R2QueueStore, type QueueStore } from "@/lib/publisher/store";
import type { BufferState, PlatformId, PlatformState, PostResult, QueueItem } from "@/lib/publisher/types";
import { preserveManagedRows } from "@/lib/integrations/marketing/ledger";

/**
 * The publish queue and its per-platform state machine.
 *
 *   pending → uploaded → published
 *   pending → scheduled → published (YouTube native publishAt; once the slot
 *             time passes the runner verifies the video went public and
 *             forces it public if YouTube did not flip it)
 *   pending/uploaded → failed (permanent, with reason)
 *
 * Idempotency: `published` and `failed` are terminal, and `scheduled` only
 * ever finalizes (verify/flip visibility, never a re-upload), so re-runs of
 * the runner can never double-post. Transient errors keep the platform in
 * its current state and only bump attempts/nextAttemptAt.
 *
 * Every mutation of WHAT is on the queue — an item arriving, leaving, or being
 * moved to another slot — is also written to `data/publish-queue.log` with the
 * process and the entry point that did it (`audit.ts`). The per-platform state
 * machine below is not: a claim, an attempt count and a retry backoff are the
 * runner talking to itself, and logging them would bury the writes a person
 * actually needs to find. Each of these methods takes the caller's label; a
 * write that does not pass one is logged as `unattributed`, which is a finding
 * in itself rather than a silent gap.
 */

export class PublishQueue {
  private items = new Map<string, QueueItem>();
  private synced = new Map<string, string>();
  private syncedHash: string | null = null;
  private loaded = false;
  private version: string | null = null;
  private loading: Promise<void> | null = null;
  private saves = Promise.resolve();

  constructor(
    private readonly store: QueueStore,
    private readonly config: PublisherConfig = publisherConfig()
  ) {}

  describe(): string {
    return this.store.describe();
  }

  async load(): Promise<void> {
    if (this.loading) return this.loading;
    const pending = this.loadSnapshot();
    this.loading = pending;
    try {
      await pending;
    } finally {
      this.loading = null;
    }
  }

  private async loadSnapshot(): Promise<void> {
    // A poll must not reload the file halfway through this process's own save.
    await this.saves;
    if (this.loaded) {
      if (!this.store.version || (await this.store.version()) === this.version) return;
    }
    const version = (await this.store.version?.()) ?? null;
    const raw = await this.store.load();
    // A failed read/parse leaves the previous snapshot intact and retryable.
    this.adopt(raw);
    this.version = version;
  }

  private adopt(raw: string | null, base: ReadonlyMap<string, string> = this.synced): void {
    const hash = hashText(raw);
    if (this.loaded && hash === this.syncedHash && this.items.size === base.size &&
      [...this.items].every(([id, item]) => JSON.stringify(item) === base.get(id))) return;
    const stored = new Map<string, QueueItem>();
    if (raw !== null) {
      for (const item of JSON.parse(raw) as QueueItem[]) stored.set(item.id, item);
    }
    const merged = preserveManagedRows(mergeById(base, this.items, stored), stored, base);
    for (const [id, item] of merged) {
      const held = this.items.get(id);
      if (!held) this.items.set(id, item);
      else if (held !== item) replaceInPlace(held as unknown as Fields, item as unknown as Fields, "item");
    }
    for (const id of [...this.items.keys()]) {
      if (!merged.has(id)) this.items.delete(id);
    }
    this.synced = snapshotById(stored.values());
    this.syncedHash = hash;
    this.loaded = true;
  }

  async save(): Promise<void> {
    await this.commit();
  }

  /** Existing owning-process queue transaction. Managed commands require a real cross-process store lock. */
  async managedTransaction<T>(work: (rows: Map<string, QueueItem>) => { value: T; changed: boolean }): Promise<T> {
    if (!this.store.withStrictLock) throw new Error("Managed commands require a locking queue store with strict live-holder protection.");
    await this.load();
    return this.writeLocked(async () => {
      const raw = await this.store.load();
      const before = snapshotById(this.items.values());
      const local = new Map([...this.items].map(([id, item]) => [id, structuredClone(item)]));
      const stored = parseStored(raw);
      const staged = preserveManagedRows(mergeById(this.synced, local, stored), stored, this.synced);
      const { value, changed } = work(staged);
      if (changed) {
        const text = JSON.stringify(sortedByPublishAt(staged.values()), null, 2);
        // Do not expose a result or mutate caller-held references until the atomic save succeeds.
        await this.store.save(text);
        this.adopt(text, before);
        this.version = null;
      } else this.adopt(raw);
      return value;
    }, true);
  }

  private commit(gate?: SaveGate): Promise<boolean> {
    const changedAt = new Date().toISOString();
    return this.writeLocked(() => this.persist(changedAt, gate));
  }

  private writeLocked<T>(work: () => Promise<T>, strict = false): Promise<T> {
    const pending = this.saves.then(() => {
      if (strict) return this.store.withStrictLock!(work);
      return this.store.withLock ? this.store.withLock(work) : work();
    });
    this.saves = pending.then(
      () => undefined,
      () => undefined
    );
    return pending;
  }

  private async persist(changedAt: string, gate?: SaveGate): Promise<boolean> {
    const raw = await this.store.load();
    if (gate && !gate.allow(parseStored(raw))) {
      gate.reject();
      this.adopt(raw);
      return false;
    }
    for (const item of this.items.values()) {
      if (JSON.stringify(item) !== this.synced.get(item.id)) item.updatedAt = changedAt;
    }
    this.adopt(raw);
    const text = JSON.stringify(sortedByPublishAt(this.items.values()), null, 2);
    await this.store.save(text);
    this.synced = snapshotById(this.items.values());
    this.syncedHash = hashText(text);
    this.version = (await this.store.version?.()) ?? null;
    return true;
  }

  async list(): Promise<QueueItem[]> {
    await this.load();
    return sortedByPublishAt(this.items.values());
  }

  async get(id: string): Promise<QueueItem | undefined> {
    await this.load();
    return this.items.get(id);
  }

  async add(item: QueueItem, writer: QueueWriter = "unattributed"): Promise<void> {
    await this.load();
    this.items.set(item.id, item);
    await this.save();
    await recordQueueMutations([
      { action: "add", writer, id: item.id, clipPath: item.clipPath, publishAt: item.publishAt }
    ]);
  }

  async applyPublishTimes(
    updates: Array<{ id: string; publishAt: string }>,
    writer: QueueWriter = "unattributed"
  ): Promise<number> {
    await this.load();
    const moved: QueueItem[] = [];
    for (const update of updates) {
      const item = this.items.get(update.id);
      if (!item || item.publishAt === update.publishAt) continue;
      item.publishAt = update.publishAt;
      moved.push(item);
    }
    if (moved.length > 0) {
      await this.save();
      await recordQueueMutations(
        moved.map((item) => ({
          action: "publish-time" as const,
          writer,
          id: item.id,
          clipPath: item.clipPath,
          publishAt: item.publishAt
        }))
      );
    }
    return moved.length;
  }

  async remove(id: string, writer: QueueWriter = "unattributed"): Promise<boolean> {
    await this.load();
    const item = this.items.get(id);
    const existed = this.items.delete(id);
    if (existed) {
      await this.save();
      await recordQueueMutations([
        { action: "remove", writer, id, clipPath: item?.clipPath, publishAt: item?.publishAt }
      ]);
    }
    return existed;
  }

  /** Removes several posts with one save. Returns the posts that were on the queue. */
  async removeMany(ids: string[], writer: QueueWriter = "unattributed"): Promise<QueueItem[]> {
    await this.load();
    const removed: QueueItem[] = [];
    for (const id of ids) {
      const item = this.items.get(id);
      if (item && this.items.delete(id)) removed.push(item);
    }
    if (removed.length > 0) {
      await this.save();
      await recordQueueMutations(
        removed.map((item) => ({ action: "remove" as const, writer, id: item.id, clipPath: item.clipPath, publishAt: item.publishAt }))
      );
    }
    return removed;
  }

  /** Adds several posts with one save, skipping any id already on the queue. Returns the posts added. */
  async addMany(items: QueueItem[], writer: QueueWriter = "unattributed"): Promise<QueueItem[]> {
    await this.load();
    const added = items.filter((item) => !this.items.has(item.id));
    for (const item of added) this.items.set(item.id, item);
    if (added.length > 0) {
      await this.save();
      await recordQueueMutations(
        added.map((item) => ({ action: "add" as const, writer, id: item.id, clipPath: item.clipPath, publishAt: item.publishAt }))
      );
    }
    return added;
  }

  /**
   * Stamps the moment a fully-failed post was first shown. The board calls
   * this on every read, so `failedSeenAt` is the proof that the failure has
   * been on screen — which is what the retention sweep below waits for.
   * Returns the items newly stamped; saves once when anything changed.
   */
  async markFailedSeen(now: Date): Promise<QueueItem[]> {
    await this.load();
    const stamped: QueueItem[] = [];
    for (const item of this.items.values()) {
      if (isItemFullyFailed(item)) {
        if (!item.failedSeenAt) {
          item.failedSeenAt = now.toISOString();
          stamped.push(item);
        }
      } else if (item.failedSeenAt) {
        // Retried back to life — the next failure gets its own clock.
        item.failedSeenAt = undefined;
        stamped.push(item);
      }
    }
    if (stamped.length > 0) await this.save();
    return stamped;
  }

  /**
   * Sweeps fully-failed posts that have been on the board, unretried, for
   * longer than the retention window. Failures stay visible until then: the
   * board is where a permanent failure is discovered, and a post that vanished
   * on the next poll left nothing behind but a console line and a clip quietly
   * back in Draft. Saves once when anything changed; returns what it removed.
   */
  async purgeFailed(
    now: Date,
    retentionDays = FAILED_RETENTION_DAYS,
    writer: QueueWriter = "api-publish-purge"
  ): Promise<QueueItem[]> {
    await this.load();
    const removed: QueueItem[] = [];
    for (const [id, item] of this.items) {
      if (isFailedLongEnoughToPurge(item, now, retentionDays)) {
        this.items.delete(id);
        removed.push(item);
      }
    }
    if (removed.length > 0) {
      await this.save();
      await recordQueueMutations(
        removed.map((item) => ({
          action: "purge" as const,
          writer,
          id: item.id,
          clipPath: item.clipPath,
          publishAt: item.publishAt
        }))
      );
    }
    return removed;
  }

  /**
   * Puts blocked platforms of an item back to pending so the runner will act
   * on them again — the Retry button, and the re-arm a reconnect triggers.
   * Returns the platforms it revived; saves once when anything changed.
   */
  async rearm(item: QueueItem, scope: RearmScope = {}): Promise<PlatformId[]> {
    await this.load();
    if (item.marketing) return [];
    const policy = readReviewPolicy();
    const revived = rearmItem(item, { keepReleased: (platform) => policy[platform] === "hold", ...scope });
    if (revived.length > 0) await this.save();
    return revived;
  }

  /**
   * Platforms of an item that the runner should act on at `now`:
   *  - never terminal states (published / failed / scheduled);
   *  - YouTube is due as soon as it is pending — the upload happens right
   *    away and YouTube itself publishes at publishAt, so a downtime-proof
   *    schedule exists even if the runner sleeps through the publish time;
   *  - Instagram/TikTok are due once publishAt <= now (no native scheduling);
   *  - "scheduled" posts come due again once publishAt <= now, so the runner
   *    can verify the platform really made them public (and force it if not);
   *  - a scheduled long-form YouTube upload is due immediately, so the runner
   *    can clear its go-live time and leave it private;
   *  - respects retry backoff (nextAttemptAt) and soft claims;
   *  - leaves a leg alone while its channel is set to hold and nobody has
   *    approved it (approval.ts).
   */
  duePlatforms(item: QueueItem, now: Date, policy: ReviewPolicy = readReviewPolicy()): PlatformId[] {
    if (item.marketing) return [];
    const due: PlatformId[] = [];
    for (const [platform, state] of Object.entries(item.platforms) as [PlatformId, PlatformState][]) {
      if (legAwaitingApproval(state, platform, policy)) continue;
      const heldReview =
        platform === "youtube" && state.status === "scheduled" && youtubeHoldsForReview(item);
      const awaitingFlip = state.status === "scheduled" && !heldReview;
      if (isTerminalStatus(state.status) && !awaitingFlip && !heldReview) continue;
      const timeDue = heldReview
        ? true
        : awaitingFlip
          ? new Date(item.publishAt).getTime() <= now.getTime()
          : preSchedulesItem(platform, item, now) || new Date(item.publishAt).getTime() <= now.getTime();
      if (!timeDue) continue;
      if (state.nextAttemptAt && new Date(state.nextAttemptAt).getTime() > now.getTime()) continue;
      if (state.claimedAt) {
        const claimAge = now.getTime() - new Date(state.claimedAt).getTime();
        if (claimAge < this.config.claimTimeoutMinutes * 60_000) continue;
      }
      due.push(platform);
    }
    return due;
  }

  async dueItems(now: Date): Promise<Array<{ item: QueueItem; platforms: PlatformId[] }>> {
    await this.load();
    const policy = readReviewPolicy();
    const due: Array<{ item: QueueItem; platforms: PlatformId[] }> = [];
    for (const item of this.items.values()) {
      const platforms = this.duePlatforms(item, now, policy);
      if (platforms.length > 0) due.push({ item, platforms });
    }
    return due.sort((a, b) => a.item.publishAt.localeCompare(b.item.publishAt));
  }

  async heldForApproval(now: Date): Promise<number> {
    await this.load();
    const policy = readReviewPolicy();
    let held = 0;
    for (const item of this.items.values()) {
      held += this.duePlatforms(item, now, DEFAULT_REVIEW_POLICY).length - this.duePlatforms(item, now, policy).length;
    }
    return held;
  }

  async awaitingApproval(policy: ReviewPolicy = readReviewPolicy()): Promise<Array<{ item: QueueItem; platform: PlatformId }>> {
    await this.load();
    const waiting: Array<{ item: QueueItem; platform: PlatformId }> = [];
    for (const item of sortedByPublishAt(this.items.values())) {
      for (const [platform, leg] of Object.entries(item.platforms) as [PlatformId, PlatformState][]) {
        if (legAwaitingApproval(leg, platform, policy)) waiting.push({ item, platform });
      }
    }
    return waiting;
  }

  async releaseLegs(
    targets: ReleaseTarget[],
    now: Date
  ): Promise<{ approved: number; moves: ReleaseMove[]; skipped: ReleaseTarget[] }> {
    return this.releaseTransaction(() => targets, now);
  }

  /** Auto authorizes these legs through the saved policy, not permanent approval stamps. */
  async releaseForPolicyChange(
    channels: PlatformId[],
    before: ReviewPolicy,
    heldSince: HeldSince,
    now: Date,
    commitPolicy: () => Promise<ReviewPolicy>
  ): Promise<{ policy: ReviewPolicy; approved: number; moves: ReleaseMove[]; skipped: ReleaseTarget[] }> {
    let policy = before;
    const result = await this.releaseTransaction((items) => items.flatMap((item) => channels.flatMap((platform) => {
      const leg = item.platforms[platform];
      const since = heldSince[platform] === undefined ? Number.NEGATIVE_INFINITY : Date.parse(heldSince[platform]!);
      return leg && legAwaitingApproval(leg, platform, before) && Date.parse(item.publishAt) >= since
        ? [{ id: item.id, platform }] : [];
    })), now, { approve: false, requireAll: true, commit: async () => { policy = await commitPolicy(); } });
    return { ...result, policy };
  }

  async holdLeg(item: QueueItem, platform: PlatformId): Promise<boolean> {
    const leg = item.platforms[platform];
    if (!leg || item.marketing || !legHoldable(leg)) return false;
    const previous = { ...leg };
    const restore = () => {
      Object.assign(leg, previous);
    };
    Object.assign(leg, {
      attempts: 0,
      error: undefined,
      lastFailedAt: undefined,
      nextAttemptAt: undefined,
      approvedAt: undefined
    });
    try {
      return await this.commit({
        allow: (stored) => {
          const current = stored.get(item.id)?.platforms[platform];
          return current !== undefined && legHoldable(current);
        },
        reject: restore
      });
    } catch (error) {
      restore();
      throw error;
    }
  }

  private async releaseTransaction(
    targets: (items: QueueItem[]) => ReleaseTarget[],
    now: Date,
    options: { approve?: boolean; requireAll?: boolean; commit?: () => Promise<void> } = {}
  ): Promise<{ approved: number; moves: ReleaseMove[]; skipped: ReleaseTarget[] }> {
    await this.load();
    const { result, mutations } = await this.writeLocked(async () => {
      // Eligibility, slot reservations and splits use the latest locked file.
      // Work on copies: a failed atomic write must leave no live approval behind.
      const raw = await this.store.load();
      const before = snapshotById(this.items.values());
      const changedAt = new Date().toISOString();
      const local = new Map([...this.items].map(([id, item]) => [id, structuredClone(item)]));
      for (const item of local.values()) {
        if (JSON.stringify(item) !== this.synced.get(item.id)) item.updatedAt = changedAt;
      }
      const stored = parseStored(raw);
      const staged = preserveManagedRows(mergeById(this.synced, local, stored), stored, this.synced);
      const config = this.config;
      const slots = generateSlots({
        timeZone: config.timezone,
        days: config.bookingHorizonDays,
        now,
        ...slotGrid(config)
      })
        .filter((slot) => slot.bookable)
        .map((slot) => slot.utc);
      const cap = shortsLimit(config);
      const rows = [...staged.values()];
      const requested = targets(rows);
      const blocked = requested.filter((target) => staged.get(target.id)?.marketing);
      const plan = planRelease(rows, requested.filter((target) => !staged.get(target.id)?.marketing), {
        now,
        timeZone: config.timezone,
        slots,
        dailyCap: (platform) => (platform === "youtube" ? Math.min(cap, config.youtube.dailyUploadBudget) : cap),
        maxSlotAgeMs: REARM_MAX_SLOT_AGE_MS
      });
      plan.skipped.push(...blocked);
      // A multi-channel policy change must place everything before writing anything.
      if (options.requireAll && plan.skipped.length > 0) throw new ReleaseUnplacedError(plan.skipped);
      const mutations: Array<Parameters<typeof recordQueueMutations>[0][number]> = [];
      if (plan.release.length === 0) {
        this.adopt(raw);
        this.version = null;
        await options.commit?.();
        return { result: { approved: 0, moves: [], skipped: plan.skipped }, mutations };
      }

      const stamp = now.toISOString();
      const moveFor = new Map(plan.moves.map((move) => [`${move.id}:${move.platform}`, move]));
      for (const target of plan.release) {
        const item = staged.get(target.id)!;
        const leg = item.platforms[target.platform]!;
        if (options.approve !== false) {
          leg.approvedAt = stamp;
          item.updatedAt = changedAt;
        }
        const move = moveFor.get(`${target.id}:${target.platform}`);
        if (!move) continue;
        item.updatedAt = changedAt;
        if (Object.keys(item.platforms).length === 1) {
          item.publishAt = move.publishAt;
          mutations.push({ action: "publish-time", writer: "api-review-approve", id: item.id, clipPath: item.clipPath, publishAt: item.publishAt });
          continue;
        }
        const { platforms: _platforms, buffer: _buffer, failedSeenAt: _failedSeenAt, updatedAt: _updatedAt, ...rest } = structuredClone(item);
        void [_platforms, _buffer, _failedSeenAt, _updatedAt];
        const detached: QueueItem = {
          ...rest,
          id: crypto.randomUUID().slice(0, 8),
          publishAt: move.publishAt,
          createdAt: stamp,
          updatedAt: changedAt,
          platforms: { [target.platform]: leg }
        };
        delete item.platforms[target.platform];
        staged.set(detached.id, detached);
        mutations.push({ action: "add", writer: "api-review-approve", id: detached.id, clipPath: detached.clipPath, publishAt: detached.publishAt });
      }
      const text = JSON.stringify(sortedByPublishAt(staged.values()), null, 2);
      await this.store.save(text);
      // Preserve caller-held references and edits made while the save awaited.
      // Refresh metadata on the next load instead of failing after a durable save.
      this.adopt(text, before);
      this.version = null;
      if (options.commit) {
        // Queue preparation is durable even if the policy write fails. Audit it,
        // keep its legs unstamped, and retain the queue lock through that write.
        await recordQueueMutations(mutations);
        mutations.length = 0;
        await options.commit();
      }
      return { result: { approved: plan.release.length, moves: plan.moves, skipped: plan.skipped }, mutations };
    });
    await recordQueueMutations(mutations);
    return result;
  }

  async releaseAwaiting(
    now: Date,
    platform?: PlatformId,
    policy: ReviewPolicy = readReviewPolicy(),
    heldSince?: string
  ): Promise<{ approved: number; moves: ReleaseMove[]; skipped: ReleaseTarget[] }> {
    const waiting = await this.awaitingApproval(policy);
    const since = heldSince === undefined ? Number.NEGATIVE_INFINITY : Date.parse(heldSince);
    return this.releaseLegs(
      waiting
        .filter((entry) => (!platform || entry.platform === platform) && Date.parse(entry.item.publishAt) >= since)
        .map((entry) => ({ id: entry.item.id, platform: entry.platform })),
      now
    );
  }

  /** Marks a platform as being processed right now (soft lease). */
  async claim(item: QueueItem, platform: PlatformId, now: Date, options: { force?: boolean } = {}): Promise<boolean> {
    if (item.marketing) return false;
    const state = item.platforms[platform];
    if (!state) return false;
    if (state.claimedAt && now.getTime() - new Date(state.claimedAt).getTime() < this.config.claimTimeoutMinutes * 60_000) {
      return false;
    }
    // Check and set before the first await: manual and scheduled runs can overlap.
    const previous = state.claimedAt;
    state.claimedAt = now.toISOString();
    return this.commit({
      allow: (stored) => {
        const current = stored.get(item.id);
        return current !== undefined && this.claimable(current, platform, now, options.force === true);
      },
      reject: () => {
        state.claimedAt = previous;
      }
    });
  }

  private claimable(item: QueueItem, platform: PlatformId, now: Date, force: boolean): boolean {
    if (item.marketing) return false;
    if (!force) return this.duePlatforms(item, now).includes(platform);
    const leg = item.platforms[platform];
    if (!leg) return false;
    if (isTerminalStatus(leg.status) && leg.status !== "scheduled") return false;
    return !(leg.claimedAt && now.getTime() - new Date(leg.claimedAt).getTime() < this.config.claimTimeoutMinutes * 60_000);
  }

  /**
   * Stores a mid-flight handle the instant an adapter has one, without
   * touching status or attempt counts. Called before bytes are sent, so a run
   * that dies mid-upload still leaves the handle behind for the next one.
   */
  async recordHandle(item: QueueItem, platform: PlatformId, handle: string): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.containerId = handle;
    await this.save();
  }

  async clearDeadUpload(item: QueueItem, platform: PlatformId): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.containerId = undefined;
    state.childContainerIds = undefined;
    state.uploadedAt = undefined;
    await this.save();
  }

  async recordSuccess(item: QueueItem, platform: PlatformId, result: PostResult, now: Date): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.status = result.status;
    if (result.postId) state.postId = result.postId;
    if (result.containerId) state.containerId = result.containerId;
    if (result.childContainerIds?.length) state.childContainerIds = result.childContainerIds;
    if (result.status === "published") state.publishedAt = now.toISOString();
    // Any success means the platform accepted the bytes; the first stamp wins
    // so the quota meter counts each upload once.
    state.uploadedAt ??= now.toISOString();
    state.error = undefined;
    state.claimedAt = undefined;
    state.nextAttemptAt = undefined;
    await this.save();
  }

  /**
   * Puts a platform back to sleep without counting the try. A rate limit or an
   * upload backlog is not the item's fault and is not fixed by attempting it
   * two more times an hour apart — that only spends the attempts that a real
   * failure would need. The item keeps its status and its attempts and comes
   * back once the window has moved.
   */
  async deferAttempt(
    item: QueueItem,
    platform: PlatformId,
    message: string,
    retryAfterMinutes: number,
    now: Date
  ): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.error = message;
    state.claimedAt = undefined;
    state.nextAttemptAt = new Date(now.getTime() + retryAfterMinutes * 60_000).toISOString();
    await this.save();
  }

  async releaseForAuth(item: QueueItem, platform: PlatformId, message: string): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.error = message;
    state.claimedAt = undefined;
    await this.save();
  }

  /**
   * Records a failure. Transient errors schedule a retry with exponential
   * backoff until maxAttempts, then become permanent. Permanent errors mark
   * the platform failed immediately with the reason.
   */
  async recordFailure(
    item: QueueItem,
    platform: PlatformId,
    error: { message: string; transient: boolean },
    now: Date
  ): Promise<void> {
    const state = item.platforms[platform];
    if (!state) return;
    state.attempts += 1;
    state.error = error.message;
    state.lastFailedAt = now.toISOString();
    state.claimedAt = undefined;
    if (!error.transient || state.attempts >= this.config.maxAttempts) {
      state.status = "failed";
      state.nextAttemptAt = undefined;
    } else {
      const delayMinutes = Math.min(
        this.config.backoffBaseMinutes * 2 ** (state.attempts - 1),
        this.config.backoffCapMinutes
      );
      state.nextAttemptAt = new Date(now.getTime() + delayMinutes * 60_000).toISOString();
    }
    await this.save();
  }

  /**
   * Buffer state transitions, mirroring the per-platform trio above so the
   * Buffer delivery layer gets the same claim/backoff/idempotency guarantees.
   * The item's `buffer` field is seeded here when absent.
   */
  async claimBuffer(item: QueueItem, now: Date, allow: (current: QueueItem) => boolean = () => true): Promise<boolean> {
    if (item.marketing) return false;
    const active = (current: QueueItem) => Boolean(current.buffer?.claimedAt &&
      now.getTime() - new Date(current.buffer.claimedAt).getTime() < this.config.claimTimeoutMinutes * 60_000);
    if (active(item)) return false;
    const previous = item.buffer;
    const previousClaim = previous?.claimedAt;
    item.buffer ??= newBufferState();
    item.buffer.claimedAt = now.toISOString();
    return this.commit({
      allow: (stored) => {
        const current = stored.get(item.id);
        return current !== undefined && !current.marketing && !active(current) && allow(current);
      },
      reject: () => {
        if (previous) previous.claimedAt = previousClaim;
        else item.buffer = undefined;
      }
    });
  }

  /** An authorization stop is not a failed delivery; only release our own lease. */
  async releaseBufferClaim(item: QueueItem, claimedAt: string): Promise<void> {
    const state = item.buffer;
    if (!state || state.claimedAt !== claimedAt) return;
    state.claimedAt = undefined;
    try {
      await this.commit({
        allow: (stored) => stored.get(item.id)?.buffer?.claimedAt === claimedAt,
        reject: () => { state.claimedAt = claimedAt; }
      });
    } catch (error) {
      state.claimedAt = claimedAt;
      throw error;
    }
  }

  async recordBufferSuccess(
    item: QueueItem,
    result: { status: Extract<BufferState["status"], "scheduled" | "published">; updateIds?: string[]; note?: string },
    now: Date
  ): Promise<void> {
    const state = (item.buffer ??= newBufferState());
    state.status = result.status;
    if (result.updateIds?.length) state.updateIds = result.updateIds;
    if (result.note !== undefined) state.note = result.note;
    if (result.status === "scheduled") state.scheduledAt ??= now.toISOString();
    if (result.status === "published") state.publishedAt = now.toISOString();
    state.error = undefined;
    state.claimedAt = undefined;
    state.nextAttemptAt = undefined;
    await this.save();
  }

  async recordBufferFailure(item: QueueItem, error: { message: string; transient: boolean }, now: Date): Promise<void> {
    const state = (item.buffer ??= newBufferState());
    state.attempts += 1;
    state.error = error.message;
    state.claimedAt = undefined;
    if (!error.transient || state.attempts >= this.config.maxAttempts) {
      state.status = "failed";
      state.nextAttemptAt = undefined;
    } else {
      const delayMinutes = Math.min(
        this.config.backoffBaseMinutes * 2 ** (state.attempts - 1),
        this.config.backoffCapMinutes
      );
      state.nextAttemptAt = new Date(now.getTime() + delayMinutes * 60_000).toISOString();
    }
    await this.save();
  }

  /** Marks Buffer as a non-publishing reminder (Buffer not configured). */
  async recordBufferManual(item: QueueItem, note: string): Promise<void> {
    const state = (item.buffer ??= newBufferState());
    state.status = "manual";
    state.note = note;
    state.claimedAt = undefined;
    await this.save();
  }
}

function sortedByPublishAt(items: Iterable<QueueItem>): QueueItem[] {
  return [...items].sort((a, b) => a.publishAt.localeCompare(b.publishAt));
}

type Fields = Record<string, unknown>;

type SaveGate = { allow(stored: Map<string, QueueItem>): boolean; reject(): void };

const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

function parseStored(raw: string | null): Map<string, QueueItem> {
  const stored = new Map<string, QueueItem>();
  if (raw !== null) {
    for (const item of JSON.parse(raw) as QueueItem[]) stored.set(item.id, item);
  }
  return stored;
}

function replaceInPlace(held: Fields, next: Fields, level: "item" | "legs" | "flat"): void {
  const entries = Object.entries(next).map(([key, value]): [string, unknown] => {
    const current = held[key];
    if (!isRecord(current) || !isRecord(value)) return [key, value];
    if (level === "item" && key === "platforms") {
      replaceInPlace(current, value, "legs");
      return [key, current];
    }
    if ((level === "item" && key === "buffer") || level === "legs") {
      replaceInPlace(current, value, "flat");
      return [key, current];
    }
    return [key, value];
  });
  for (const key of Object.keys(held)) delete held[key];
  for (const [key, value] of entries) held[key] = value;
}

function hashText(text: string | null): string | null {
  return text === null ? null : createHash("sha1").update(text).digest("hex");
}

/**
 * States the runner never publishes again (manual posts are reminders, not
 * jobs). "scheduled" is terminal for uploads but still comes due once its
 * publishAt passes, for the verify-went-public finalize step.
 */
export function isTerminalStatus(status: PlatformState["status"]): boolean {
  return status === "published" || status === "failed" || status === "scheduled" || status === "manual";
}

/**
 * True when the item has platforms and every one of them permanently failed —
 * i.e. nothing published, and nothing is still pending/scheduled/manual that
 * could yet succeed. A live Buffer route (anything but failed) also keeps the
 * item, so purging a fully-failed direct post never discards a Buffer post
 * that is still scheduled or already sent. Such an item is safe to drop.
 */
export function isItemFullyFailed(item: QueueItem): boolean {
  const states = Object.values(item.platforms);
  if (states.length === 0 || !states.every((state) => state?.status === "failed")) return false;
  return !item.buffer || item.buffer.status === "failed";
}

/** How long a seen, fully-failed post stays on the board before it is swept. */
export const FAILED_RETENTION_DAYS = 30;

/**
 * True when a fully-failed post is safe to sweep: it has been shown on the
 * board (`failedSeenAt`), and both that moment and its own slot are further
 * back than the retention window. An unseen failure is never swept, whatever
 * its age — that is the whole point of the stamp.
 */
export function isFailedLongEnoughToPurge(item: QueueItem, now: Date, retentionDays = FAILED_RETENTION_DAYS): boolean {
  if (item.marketing) return false;
  if (!isItemFullyFailed(item) || !item.failedSeenAt) return false;
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  const seen = new Date(item.failedSeenAt).getTime();
  const slot = new Date(item.publishAt).getTime();
  if (!Number.isFinite(seen) || !Number.isFinite(slot)) return false;
  return seen < cutoff && slot < cutoff;
}

export function newPlatformState(): PlatformState {
  return { status: "pending", attempts: 0 };
}

/** A platform leg added by the mirror: pending, and marked as following `lead`. */
export function mirroredPlatformState(lead: PlatformId): PlatformState {
  return { status: "pending", attempts: 0, mirroredFrom: lead };
}

export function newBufferState(): BufferState {
  return { status: "pending", attempts: 0 };
}

let cachedQueue: PublishQueue | null = null;

/**
 * The process-wide queue over the configured backend. The R2 backend keeps
 * queue state in the bucket so the GitHub Actions cron and the local app see
 * the same queue.
 */
export function publishQueue(config = publisherConfig()): PublishQueue {
  if (cachedQueue) return cachedQueue;
  let store: QueueStore;
  if (config.queueBackend === "r2") {
    const host = mediaHost(config);
    if (!host) {
      throw new Error("PUBLISH_QUEUE_BACKEND=r2 requires the S3_* variables to be configured.");
    }
    store = new R2QueueStore(host);
  } else {
    store = new FileQueueStore();
  }
  cachedQueue = new PublishQueue(store, config);
  return cachedQueue;
}
