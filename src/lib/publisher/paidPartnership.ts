import type { PlatformId, QueueItem } from "@/lib/publisher/types";

/**
 * A sponsored post carries the platform's own paid label. Only YouTube and
 * Instagram let this app set it, so a sponsored post goes nowhere else from
 * here: an unlabelled copy is refused rather than posted.
 */
const LABELLED_PLATFORMS: PlatformId[] = ["youtube", "instagram"];

const NAMES: Record<PlatformId, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  linkedin: "LinkedIn"
};

export function canCarryPaidLabel(platform: PlatformId): boolean {
  return LABELLED_PLATFORMS.includes(platform);
}

export function paidLabelProblem(paidPartnership: boolean | undefined, platforms: PlatformId[]): string | null {
  if (!paidPartnership) return null;
  const refused = platforms.filter((platform) => !canCarryPaidLabel(platform));
  if (refused.length === 0) return null;
  return `The paid partnership label can't be set on ${refused.map((platform) => NAMES[platform]).join(" or ")} from here. Post it there by hand with the label on.`;
}

export function skipsPlatform(item: Pick<QueueItem, "paidPartnership">, platform: PlatformId): boolean {
  return Boolean(item.paidPartnership) && !canCarryPaidLabel(platform);
}
