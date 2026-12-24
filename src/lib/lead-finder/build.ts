import type { Tender } from "@/lib/prospecting/sample";
import type { SiteText } from "@/lib/prospecting/learn";
import type { Firm } from "@/lib/lead-finder/awards";
import { buildSample, MIN_ITEMS, permitItems, tenderItems, type Permit, type SampleItem } from "@/lib/lead-finder/sample";
import { principalHints, teaserPoints, type PrincipalHint, type TeaserPoint } from "@/lib/lead-finder/site";
import { fitScore, sizeOf } from "@/lib/lead-finder/score";
import { blendScore, buyability, isNumberedCompany, type Buyability } from "@/lib/lead-finder/buyability";

export type CkanResource = { name?: string; url?: string; format?: string; last_modified?: string | null; created?: string | null; size?: number | null; datastore_active?: boolean; id?: string };

export const MAX_AWARD_BYTES = 300 * 1024 * 1024;

/** The award CSVs worth downloading: English or bilingual CSVs, the ones that name this or last year first, then newest. */
export function pickAwardResources(resources: readonly CkanResource[], year: number, limit = 3): CkanResource[] {
  const csv = resources.filter((resource) => /csv/i.test(resource.format ?? "") || /\.csv(\?|$)/i.test(resource.url ?? ""));
  const usable = csv.filter((resource) => !resource.size || resource.size <= MAX_AWARD_BYTES).filter((resource) => !/-fra\b|french|français/i.test(`${resource.name} ${resource.url}`));
  const recent = (resource: CkanResource) => {
    const text = `${resource.name ?? ""} ${resource.url ?? ""}`;
    if (text.includes(String(year)) || text.includes(String(year - 1))) return 0;
    if (/new|current|nouveau|courant/i.test(text)) return 1;
    if (/(19|20)\d{2}/.test(text)) return 3;
    return 2;
  };
  const stamp = (resource: CkanResource) => resource.last_modified || resource.created || "";
  return [...usable].sort((a, b) => recent(a) - recent(b) || stamp(b).localeCompare(stamp(a))).slice(0, limit);
}

export type Lead = {
  id: string;
  name: string;
  role: Firm["role"];
  city: string;
  lat: number | null;
  lon: number | null;
  score: number;
  size: { known: boolean; reason: string; totalValue: number; largestValue: number; awardCount: number };
  awards: Firm["awards"];
  lastWon: string;
  sample: { items: SampleItem[]; local: number; enough: boolean };
  website: string;
  websiteSource: "override" | "guessed" | "";
  teaser: TeaserPoint[] | null;
  principals: PrincipalHint[];
  buyability: Buyability;
};

export type SiteFind = { site: SiteText; source: "override" | "guessed" };

/** Ontario-wide, bigger-ticket firms only (Nic, 2026-12-03). Firms under the size bar are left out, and the reason is counted. */
export function bigFirms(firms: readonly Firm[]): { kept: Firm[]; dropped: Record<string, number> } {
  const kept: Firm[] = [];
  const dropped: Record<string, number> = {};
  for (const firm of firms) {
    if (isNumberedCompany(firm.name)) {
      dropped["numbered company, find the operating name"] = (dropped["numbered company, find the operating name"] ?? 0) + 1;
      continue;
    }
    const size = sizeOf(firm);
    if (size.keep) kept.push(firm);
    else {
      const key = size.reason.startsWith("national") ? "national-scale firm" : size.known ? "under the size bar" : "too few wins and no published values";
      dropped[key] = (dropped[key] ?? 0) + 1;
    }
  }
  return { kept, dropped };
}

export function buildLead(firm: Firm, tenders: readonly Tender[], permits: readonly Permit[], today: string, found: SiteFind | null): Lead {
  const sample = buildSample([...tenderItems(tenders, firm, today), ...permitItems(permits, firm)]);
  const size = sizeOf(firm);
  const buy = buyability(firm, found?.site ?? null);
  return {
    id: firm.id,
    name: firm.name,
    role: firm.role,
    city: firm.place?.name ?? firm.city,
    lat: firm.place?.lat ?? null,
    lon: firm.place?.lon ?? null,
    score: blendScore(fitScore(firm, sample.items.length), buy.score),
    size: { known: size.known, reason: size.reason, totalValue: firm.totalValue, largestValue: firm.largestValue, awardCount: firm.awardCount },
    awards: firm.awards,
    lastWon: firm.lastWon,
    sample: { ...sample, enough: sample.items.length >= MIN_ITEMS },
    website: found?.site.url ?? "",
    websiteSource: found?.source ?? "",
    teaser: found ? teaserPoints(found.site, firm) : null,
    principals: found ? principalHints(found.site, firm.name) : [],
    buyability: buy
  };
}

/** Which firms get a website read first: the biggest fit, by won value and track record. Proximity plays no part. */
export function siteOrder(firms: readonly Firm[]): Firm[] {
  return [...firms].sort((a, b) => fitScore(b, 0) - fitScore(a, 0) || b.totalValue - a.totalValue);
}
