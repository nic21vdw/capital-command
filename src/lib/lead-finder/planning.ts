/**
 * Planning and development applications (review of 2026-12-03, sin 3): the one public record that names an
 * owner or applicant and an address before a tender exists, so it is where owners and developers come from.
 *
 * NOT YET VERIFIED AGAINST A LIVE PORTAL. This sandbox cannot reach the Toronto portal, so the parser finds
 * fields by pattern, never by position, and `probePlanning` reports what a real run contains. Run
 * `npm run leads:find -- --probe-planning` on the PC once and read the result before trusting any lead from here.
 */

export type PlanningSignal = { applicant: string; agent: string; address: string; description: string; type: string; status: string; date: string; reference: string; url: string; source: string };

type Row = Record<string, unknown>;

function pick(row: Row, patterns: RegExp[]): string {
  const keys = Object.keys(row);
  for (const pattern of patterns) {
    const key = keys.find((candidate) => pattern.test(candidate.toLowerCase().replace(/[\s_#]/g, "")));
    if (key && row[key] !== null && row[key] !== undefined && String(row[key]).trim()) return String(row[key]).trim();
  }
  return "";
}

function isoDate(value: string): string {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

export function planningSignals(rows: readonly Row[], source: string, url: string, sinceDate: string): PlanningSignal[] {
  const out: PlanningSignal[] = [];
  for (const row of rows) {
    const date = isoDate(pick(row, [/^datesubmitted$/, /^applicationdate$/, /^submitted(date)?$/, /^date$/, /^datesubmitted/, /^applicationdate/]));
    if (date && date < sinceDate) continue;
    const description = pick(row, [/^description/, /^proposal/, /^projectdescription/]);
    const address = [pick(row, [/^streetnum/]), pick(row, [/^streetname/]), pick(row, [/^streettype/])].filter(Boolean).join(" ") || pick(row, [/^address/, /^location/]);
    if (!description && !address) continue;
    out.push({ applicant: pick(row, [/^applicant(name)?$/, /^owner(name)?$/, /^applicant(?!type)/, /^owner(?!type)/]), agent: pick(row, [/^agent(name)?$/, /^architect(name)?$/, /^agent(?!type)/, /^architect(?!ure)/]), address, description, type: pick(row, [/^applicationtype/, /^type$/]), status: pick(row, [/^status/]), date, reference: pick(row, [/^applicationnumber$/, /^application$/, /^reference(number)?$/, /^filenumber$/, /^applicationnumber/]), url, source });
  }
  return out;
}

export function probePlanning(rows: readonly Row[]): { fields: string[]; namesApplicant: boolean; namesAgent: boolean; rows: number } {
  const fields = Object.keys(rows[0] ?? {});
  const sample = planningSignals(rows.slice(0, 200), "probe", "", "0000-00-00");
  return { fields, namesApplicant: sample.some((signal) => signal.applicant), namesAgent: sample.some((signal) => signal.agent), rows: rows.length };
}
