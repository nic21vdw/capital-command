import type { Tender } from "@/lib/prospecting/sample";
import type { Firm, Role } from "@/lib/lead-finder/awards";
import { distanceKm, placeInText, type Place } from "@/lib/lead-finder/places";

/**
 * The free lead sample for one firm (sin 2 of the review): open Ontario work of the kind THAT firm
 * bids on. Architects get design-service RFPs, GCs get construction tenders, trade-only work is
 * dropped. The search is Ontario-wide (Nic, 2026-12-03: the building code is provincial), nearest
 * to the firm first, and a sample needs 5 items. How many are within LOCAL_KM is shown, not required.
 */

export const LOCAL_KM = 150;
export const MIN_ITEMS = 5;
export const MAX_ITEMS = 10;

export type SampleItem = {
  kind: "tender" | "permit";
  title: string;
  buyer: string;
  place: string;
  km: number | null;
  closesAt: string;
  date: string;
  value: number | null;
  url: string;
  reference: string;
  source: string;
};

export type Permit = { title: string; address: string; place: Place | null; value: number | null; date: string; url: string; source: string; reference: string };

const DESIGN_WORK = /\b(architect\w*|a\s?&\s?e|a-e|design services|design consult\w*|prime consultant|feasibility|functional program|heritage|space planning|interior design|master plan|building condition assessment)\b/i;
const BUILD_WORK = /\b(construct\w*|renovat\w*|retrofit|rehabilitat\w*|fit[- ]?up|addition|new building|design[- ]build|general contract\w*|building envelope|recapitali[sz]ation|moderni[sz]ation|repair[s]? to (the )?building|interior alterations?)\b/i;
const TRADE_ONLY = /\b(roof(ing)? replacement|hvac|boiler|chiller|electrical|lighting|paving|asphalt|painting|flooring|carpet|plumbing|elevator|fencing|landscap\w*|snow|janitorial|cleaning|security guard|fire alarm|sprinkler|generator|window replacement|door replacement|furniture|supply and deliver\w*)\b/i;

const NOT_BUILDING = /\b(software|cryptograph\w*|hardware|ups|gis|cloud|network|cyber\w*|information technology|system architect|technical architect|solutions? architect|enterprise architect|technology architect\w*|tbips|data)\b/i;
const OTHER_PROVINCE = /alberta|british columbia|manitoba|saskatchewan|quebec|qu\u00e9bec|nova scotia|new brunswick|newfoundland|prince edward|yukon|nunavut|northwest territories|\*world/i;

export function tenderFitsRole(tender: Tender, role: Role): boolean {
  const text = `${tender.title} ${tender.topic}`;
  if (NOT_BUILDING.test(text)) return false;
  if (/\bGD\b/.test(tender.categories) && !/\b(SRV|CNST)/.test(tender.categories)) return false;
  if (role === "architect") return DESIGN_WORK.test(text) && !/\bCNST\b/.test(tender.categories);
  if (TRADE_ONLY.test(text) && !BUILD_WORK.test(text)) return false;
  return /\bCNST\b/.test(tender.categories) || BUILD_WORK.test(text);
}

function ontarioRelevant(tender: Tender): boolean {
  if (OTHER_PROVINCE.test(tender.regions) && !/ontario|national capital region|\bncr\b/i.test(tender.regions)) return false;
  return /ontario|national capital region|\bncr\b|canada/i.test(tender.regions) || placeInText(`${tender.title} ${tender.regions}`) !== null;
}

export function tenderItems(tenders: readonly Tender[], firm: Firm, today: string): SampleItem[] {
  return tenders
    .filter((tender) => (!tender.status || /open/i.test(tender.status)) && tender.closesAt.slice(0, 10) >= today)
    .filter((tender) => tenderFitsRole(tender, firm.role) && ontarioRelevant(tender))
    .map((tender) => {
      const place = placeInText(`${tender.title} ${tender.regions}`) ?? (/national capital region|\bncr\b/i.test(tender.regions) ? placeInText("Ottawa") : null);
      return {
        kind: "tender" as const,
        title: tender.title,
        buyer: tender.buyer,
        place: place?.name ?? (tender.regions || "Location not stated"),
        km: place && firm.place ? distanceKm(place, firm.place) : null,
        closesAt: tender.closesAt.slice(0, 10),
        date: tender.publishedAt,
        value: null,
        url: tender.url,
        reference: tender.reference,
        source: "CanadaBuys open tenders"
      };
    });
}

export function permitItems(permits: readonly Permit[], firm: Firm): SampleItem[] {
  return permits
    .filter((permit) => permit.place)
    .map((permit) => ({
      kind: "permit" as const,
      title: permit.title,
      buyer: "",
      place: permit.address ? `${permit.address}, ${permit.place!.name}` : permit.place!.name,
      km: firm.place ? distanceKm(permit.place!, firm.place) : null,
      closesAt: "",
      date: permit.date,
      value: permit.value,
      url: permit.url,
      reference: permit.reference,
      source: permit.source
    }));
}

const nearest = (a: SampleItem, b: SampleItem) => (a.km ?? 1e9) - (b.km ?? 1e9) || (a.closesAt || "9").localeCompare(b.closesAt || "9");

/** Nearest first; items with no known place go last and never count as local. Permits take at most half the sample when there are enough tenders, so a Toronto firm still sees tenders. */
export function buildSample(items: SampleItem[]): { items: SampleItem[]; local: number } {
  const ranked = [...items].sort(nearest);
  const tenders = ranked.filter((item) => item.kind === "tender");
  const permits = ranked.filter((item) => item.kind === "permit");
  const permitCount = Math.min(permits.length, Math.max(MAX_ITEMS / 2, MAX_ITEMS - tenders.length));
  const chosen = [...tenders.slice(0, MAX_ITEMS - permitCount), ...permits.slice(0, permitCount)].sort(nearest);
  return { items: chosen, local: chosen.filter((item) => item.km !== null && item.km <= LOCAL_KM).length };
}
