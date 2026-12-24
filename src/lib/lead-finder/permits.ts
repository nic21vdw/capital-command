import type { Permit } from "@/lib/lead-finder/sample";
import { placeForCity } from "@/lib/lead-finder/places";

/**
 * The non-federal source (sin 2): City of Toronto building permits, Open Government Licence - Toronto,
 * which allows commercial reuse with attribution. Only new buildings and additions worth $1M or more.
 * Toronto is the one Ontario municipality with a verified open permit feed so far; firms elsewhere
 * get federal tenders plus any local items Nic adds by hand.
 */

export const TORONTO_CKAN = "https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action";
export const TORONTO_PERMITS_PACKAGE = "building-permits-active-permits";
export const TORONTO_LICENCE = "https://open.toronto.ca/open-data-license/";
const MIN_VALUE = 1_000_000;

type Row = Record<string, unknown>;

function field(row: Row, ...names: string[]): string {
  const keys = Object.keys(row);
  for (const name of names) {
    const key = keys.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    if (key && row[key] !== null && row[key] !== undefined) return String(row[key]).trim();
  }
  return "";
}

export function torontoPermits(rows: readonly Row[], sinceDate: string): Permit[] {
  const toronto = placeForCity("Toronto");
  const out: Permit[] = [];
  for (const row of rows) {
    const work = `${field(row, "WORK")} ${field(row, "PERMIT_TYPE")}`;
    if (!/new building|addition|new house|new construction/i.test(work)) continue;
    if (/^new house/i.test(field(row, "PERMIT_TYPE"))) continue;
    const value = Number(field(row, "EST_CONST_COST").replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(value) || value < MIN_VALUE) continue;
    const date = (field(row, "ISSUED_DATE") || field(row, "APPLICATION_DATE")).slice(0, 10);
    if (date && date < sinceDate) continue;
    const address = [field(row, "STREET_NUM"), field(row, "STREET_NAME"), field(row, "STREET_TYPE"), field(row, "STREET_DIRECTION")].filter(Boolean).join(" ");
    const use = field(row, "PROPOSED_USE") || field(row, "STRUCTURE_TYPE");
    const description = field(row, "DESCRIPTION");
    const title = [field(row, "WORK") || "New building", use ? `(${use.toLowerCase()})` : "", description ? `- ${description.slice(0, 120)}` : ""].filter(Boolean).join(" ");
    out.push({ title, address, place: toronto, value, date, url: "https://open.toronto.ca/dataset/building-permits-active-permits/", source: "City of Toronto building permits (open data)", reference: field(row, "PERMIT_NUM") });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 60);
}
