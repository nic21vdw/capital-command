import { parseCsv } from "@/lib/prospecting/csv";
import { companyKey } from "@/lib/lead-finder/names";
import { placeForCity, type Place } from "@/lib/lead-finder/places";

/**
 * Award notices and contract history from CanadaBuys open data (Open Government Licence - Canada).
 * Every firm that won building work in Ontario becomes a lead, with what it won as the signal.
 * Columns are found by pattern because the files are bilingual and their headers change between years.
 */

export type Role = "architect" | "gc";

export type Award = {
  supplier: string;
  city: string;
  province: string;
  postal: string;
  title: string;
  topic: string;
  category: string;
  buyer: string;
  date: string;
  value: number | null;
  url: string;
  source: string;
};

type Columns = Record<keyof Omit<Award, "source">, number>;

const PATTERNS: Record<keyof Columns, RegExp[]> = {
  supplier: [/supplierlegalname/, /suppliername/, /supplier.*name/, /vendor.?name/, /nomlegalfournisseur|nomfournisseur/],
  city: [/supplier.*city/, /vendor.*city/, /ville.*fournisseur/],
  province: [/supplier.*prov/, /vendor.*prov/, /province.*fournisseur/],
  postal: [/supplier.*postal/, /vendor.*postal/],
  title: [/^title/, /^description/, /contract.?description/],
  topic: [/unspscdescription/, /gsindescription/, /commodity.*desc/],
  category: [/procurementcategory/, /^category/],
  buyer: [/contractingentityname/, /^owner.?org.?title/, /buyer.?name/, /department/, /organization/],
  date: [/contractawarddate/, /awarddate/, /^contract.?date/, /publicationdate/],
  value: [/totalcontractvalue/, /contractamount/, /contract.?value/, /^amount/],
  url: [/noticeurl/, /^url/]
};

function pick(header: string[], patterns: RegExp[]): number {
  const names = header.map((name) => name.trim().toLowerCase().replace(/[\s_]/g, ""));
  for (const pattern of patterns) {
    const hits = names.map((name, index) => ({ name, index })).filter(({ name }) => pattern.test(name));
    if (!hits.length) continue;
    const english = hits.find(({ name }) => name.endsWith("-eng")) ?? hits.find(({ name }) => !name.endsWith("-fra")) ?? hits[0];
    return english.index;
  }
  return -1;
}

export function awardColumns(header: string[]): Columns {
  const columns = Object.fromEntries(Object.entries(PATTERNS).map(([key, patterns]) => [key, pick(header, patterns)])) as Columns;
  if (columns.supplier < 0) throw new Error(`No supplier name column. Headers: ${header.slice(0, 40).join(", ")}`);
  if (columns.title < 0 && columns.topic < 0) throw new Error(`No title or description column. Headers: ${header.slice(0, 40).join(", ")}`);
  return columns;
}

function money(value: string): number | null {
  const number = Number(value.replace(/[^0-9.\-]/g, ""));
  return value.trim() && Number.isFinite(number) ? number : null;
}

export function parseAwards(csv: string, source: string): Award[] {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return [];
  const at = awardColumns(header);
  const cell = (row: string[], index: number) => (index >= 0 ? (row[index] ?? "").trim() : "");
  return rows
    .map((row) => ({
      supplier: cell(row, at.supplier),
      city: cell(row, at.city),
      province: cell(row, at.province),
      postal: cell(row, at.postal).toUpperCase(),
      title: cell(row, at.title),
      topic: cell(row, at.topic),
      category: cell(row, at.category),
      buyer: cell(row, at.buyer),
      date: cell(row, at.date).slice(0, 10),
      value: money(cell(row, at.value)),
      url: cell(row, at.url),
      source
    }))
    .filter((award) => award.supplier);
}

const ENGINEERING = /\b(engineer|engineers|engineering|structural|mechanical|electrical|mep|geotechnical|geotech|surveying|surveyors|environmental consult|ingenierie|ingénierie|genie|génie)\b/i;
const TRADE_NAME = /\b(roofing|roofers|electric|electrical|plumbing|heating|hvac|refrigeration|paving|asphalt|landscap\w*|painting|painters|flooring|fence|fencing|elevator|glass|glazing|drywall|masonry|concrete|excavat\w*|demolition|sprinkler|fire protection|insulation|doors|windows|janitorial|cleaning|security|signs?|furniture)\b/i;
const ARCHITECT = /\b(architect\w*|a\s?&\s?e services|a-e services|interior design|heritage conservation|design consultant|prime consultant)\b/i;
const GENERAL = /\b(general contract\w*|construct\w*|renovat\w*|retrofit|rehabilitat\w*|fit[- ]?up|addition|new building|design[- ]build|building envelope|recapitali[sz]ation|modernization|modernisation)\b/i;
const TRADE_WORK = /\b(roof(ing)? replacement|hvac|boiler|chiller|electrical|lighting|paving|asphalt|painting|flooring|carpet|plumbing|elevator|fencing|landscap\w*|snow|janitorial|cleaning|security guard|fire alarm|sprinkler|generator|window replacement|door replacement)\b/i;
const GOODS_ONLY = /\bGD\b/;

/** The service-firm types CoLateral sells to. Engineering, MEP and trade firms are never leads, whatever they won (owner rule, 2026-12-02). */
export function roleFor(award: Award): Role | null {
  const name = award.supplier;
  if (ENGINEERING.test(name) || TRADE_NAME.test(name)) return null;
  const text = `${award.title} ${award.topic}`;
  if (GOODS_ONLY.test(award.category) && !/\b(SRV|CNST)/.test(award.category)) return null;
  if (ARCHITECT.test(name) || ARCHITECT.test(text)) return "architect";
  if (/\bCNST\b/.test(award.category) || GENERAL.test(text) || /\b(contracting|construction|builders?|constructors?|general contractors?)\b/i.test(name)) {
    if (TRADE_WORK.test(text) && !GENERAL.test(text)) return null;
    return "gc";
  }
  return null;
}

export function isOntario(award: Award): boolean {
  const province = award.province.trim().toLowerCase();
  if (province) return /^(on|ont|ontario)\b/.test(province);
  return /^[KLMNP]\d[A-Z]/.test(award.postal.replace(/\s/g, ""));
}

export type Firm = {
  id: string;
  name: string;
  role: Role;
  city: string;
  place: Place | null;
  awards: Award[];
  lastWon: string;
  awardCount: number;
  totalValue: number;
  largestValue: number;
};

/** One lead per firm: awards grouped by the firm's identifying name words, newest first, role by majority, with what it won in total. */
export function firmsFromAwards(awards: readonly Award[], sinceDate: string): Firm[] {
  const groups = new Map<string, { award: Award; role: Role }[]>();
  for (const award of awards) {
    if (!isOntario(award)) continue;
    if (award.date && award.date < sinceDate) continue;
    const role = roleFor(award);
    if (!role) continue;
    const key = companyKey(award.supplier);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), { award, role }]);
  }
  const firms: Firm[] = [];
  for (const [key, entries] of groups) {
    const sorted = [...entries].sort((a, b) => b.award.date.localeCompare(a.award.date));
    const architects = entries.filter((entry) => entry.role === "architect").length;
    const role: Role = architects * 2 >= entries.length ? "architect" : "gc";
    const located = sorted.find((entry) => placeForCity(entry.award.city));
    const city = located?.award.city ?? sorted[0].award.city;
    const seen = new Set<string>();
    const unique = sorted.filter(({ award }) => {
      const id = `${award.title.toLowerCase()}|${award.date}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    firms.push({
      id: key.replace(/\s+/g, "-").slice(0, 80),
      name: sorted[0].award.supplier,
      role,
      city,
      place: placeForCity(city),
      awards: unique.slice(0, 5).map((entry) => entry.award),
      lastWon: sorted[0].award.date,
      awardCount: unique.length,
      totalValue: unique.reduce((sum, { award }) => sum + (award.value && award.value > 0 ? award.value : 0), 0),
      largestValue: unique.reduce((max, { award }) => Math.max(max, award.value ?? 0), 0)
    });
  }
  return firms.sort((a, b) => b.lastWon.localeCompare(a.lastWon));
}
