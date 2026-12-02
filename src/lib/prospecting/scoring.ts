import { daysBetween, todayLocal } from "@/lib/execution/dates";
import { isBlocklisted, type Agent, type Facts, type Score, type Signal, type SignalType, type Tier } from "@/lib/prospecting/model";

/**
 * Scoring. Gojiberry publishes no numeric scale, so this one is ours:
 *
 *   fit    0-100  role 35, industry 25, company size 20, location 10, mandatory keywords 10.
 *                 A criterion the agent leaves empty scores in full.
 *   intent 0-100  sum of signal weight x 0.5^(ageDays/30), capped at 100; a lookalike adds 15 once.
 *   score         round(0.6 x fit + 0.4 x intent). hot >= 70, warm >= 45, else cold.
 *
 * Strictness: High Precision keeps fit >= 70 with every mandatory keyword,
 * Broader keeps fit >= 40, Skip keeps everyone. Hard filters (blocklist,
 * excluded keywords, service providers) run first; the blocklist also runs
 * under Skip, because it is a do-not-contact list and not an ICP rule.
 */

export const FIT_WEIGHTS = { role: 35, industry: 25, size: 20, location: 10, mandatory: 10 } as const;

export const SIGNAL_WEIGHTS: Record<SignalType, number> = {
  "buying-event": 40,
  "competitor-engagement": 35,
  "engaging-with-you": 35,
  "website-visitor": 30,
  "tender-or-rfp": 40,
  "permit-filing": 35,
  "project-announcement": 30,
  "topic-engagement": 25,
  "tech-stack": 15,
  import: 10,
  lookalike: 0
};

export const LOOKALIKE_BONUS = 15;
export const HALF_LIFE_DAYS = 30;
export const FIT_WEIGHT = 0.6;
export const INTENT_WEIGHT = 0.4;
export const HOT_AT = 70;
export const WARM_AT = 45;
export const HIGH_PRECISION_MIN_FIT = 70;
export const BROADER_MIN_FIT = 40;

const SERVICE_PROVIDER = /\b(agency|freelanc\w*|consultant|consultants|consulting|consultancy)\b/i;

export function matchesPhrase(haystack: string, phrase: string): boolean {
  const needle = phrase.trim();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(haystack);
}

function anyPhrase(haystack: string, phrases: readonly string[]): string | null {
  return phrases.find((phrase) => matchesPhrase(haystack, phrase)) ?? null;
}

export function parseSizeBand(value: string): [number, number] | null {
  const cleaned = value.replace(/,/g, "").toLowerCase();
  const range = cleaned.match(/(\d+)\s*(?:-|to|–)\s*(\d+)/);
  if (range) return [Number(range[1]), Number(range[2])];
  const open = cleaned.match(/(\d+)\s*\+/);
  if (open) return [Number(open[1]), Number.POSITIVE_INFINITY];
  const single = cleaned.match(/\d+/);
  if (single) return [Number(single[0]), Number(single[0])];
  return null;
}

export function sizesOverlap(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase() && a.trim() !== "") return true;
  const left = parseSizeBand(a);
  const right = parseSizeBand(b);
  if (!left || !right) return false;
  return left[0] <= right[1] && right[0] <= left[1];
}

function haystackOf(facts: Facts): string {
  return [facts.title, facts.about, facts.company, facts.industry].join(" \n ");
}

function missingMandatory(facts: Facts, agent: Agent): string[] {
  const haystack = haystackOf(facts);
  return agent.icp.mandatoryKeywords.filter((keyword) => !matchesPhrase(haystack, keyword));
}

export function dateOf(value: string): string | null {
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function decayedWeight(signal: Signal, today = todayLocal()): number {
  const day = dateOf(signal.at);
  const age = day ? Math.max(0, daysBetween(day, today)) : 0;
  return SIGNAL_WEIGHTS[signal.type] * Math.pow(0.5, age / HALF_LIFE_DAYS);
}

export function strongestSignal(signals: readonly Signal[], today = todayLocal()): Signal | null {
  let best: Signal | null = null;
  let bestWeight = -1;
  for (const signal of signals) {
    const weight = decayedWeight(signal, today);
    if (weight > bestWeight) {
      best = signal;
      bestWeight = weight;
    }
  }
  return best;
}

export function isLookalike(facts: Facts, agent: Agent): boolean {
  return agent.bestCustomers.some((customer) => {
    if (!customer.industry.trim() || !customer.title.trim() || !customer.companySize.trim()) return false;
    return (
      matchesPhrase(facts.industry, customer.industry) &&
      sizesOverlap(facts.companySize, customer.companySize) &&
      (matchesPhrase(facts.title, customer.title) || matchesPhrase(customer.title, facts.title))
    );
  });
}

function tierOf(total: number): Tier {
  return total >= HOT_AT ? "hot" : total >= WARM_AT ? "warm" : "cold";
}

export type FitResult = { fit: number; reasons: string[]; allMandatory: boolean };

export function scoreFit(facts: Facts, agent: Agent): FitResult {
  const { icp } = agent;
  const reasons: string[] = [];
  let fit = 0;

  if (icp.roles.length === 0) fit += FIT_WEIGHTS.role;
  else {
    const hit = anyPhrase(facts.title, icp.roles);
    if (hit) {
      fit += FIT_WEIGHTS.role;
      reasons.push(`Role matches "${hit}" (+${FIT_WEIGHTS.role})`);
    } else reasons.push(`Title "${facts.title || "none"}" is not one of the target roles (+0)`);
  }

  if (icp.industries.length === 0) fit += FIT_WEIGHTS.industry;
  else {
    const hit = anyPhrase(`${facts.industry} ${facts.about}`, icp.industries);
    if (hit) {
      fit += FIT_WEIGHTS.industry;
      reasons.push(`Industry matches "${hit}" (+${FIT_WEIGHTS.industry})`);
    } else reasons.push("Industry is not a target industry (+0)");
  }

  if (icp.companySizes.length === 0) fit += FIT_WEIGHTS.size;
  else {
    const hit = icp.companySizes.find((size) => sizesOverlap(facts.companySize, size));
    if (hit) {
      fit += FIT_WEIGHTS.size;
      reasons.push(`Company size fits "${hit}" (+${FIT_WEIGHTS.size})`);
    } else reasons.push(`Company size "${facts.companySize || "unknown"}" is outside the target sizes (+0)`);
  }

  if (icp.locations.length === 0) fit += FIT_WEIGHTS.location;
  else {
    const hit = anyPhrase(facts.location, icp.locations);
    if (hit) {
      fit += FIT_WEIGHTS.location;
      reasons.push(`Location matches "${hit}" (+${FIT_WEIGHTS.location})`);
    } else reasons.push("Location is not a target location (+0)");
  }

  const missing = missingMandatory(facts, agent);
  const total = icp.mandatoryKeywords.length;
  if (total === 0) fit += FIT_WEIGHTS.mandatory;
  else {
    const points = Math.round((FIT_WEIGHTS.mandatory * (total - missing.length)) / total);
    fit += points;
    reasons.push(missing.length === 0 ? `All mandatory keywords present (+${points})` : `Missing mandatory keywords: ${missing.join(", ")} (+${points})`);
  }

  return { fit, reasons, allMandatory: missing.length === 0 };
}

export function scoreIntent(signals: readonly Signal[], lookalike: boolean, today = todayLocal()): { intent: number; reasons: string[] } {
  const reasons: string[] = [];
  let sum = 0;
  for (const signal of signals) {
    const weight = decayedWeight(signal, today);
    sum += weight;
    reasons.push(`${signal.type}${signal.note ? ` (${signal.note})` : ""}: +${Math.round(weight)}`);
  }
  if (lookalike) {
    sum += LOOKALIKE_BONUS;
    reasons.push(`Looks like a best customer: +${LOOKALIKE_BONUS}`);
  }
  if (signals.length === 0 && !lookalike) reasons.push("No buying signal yet");
  return { intent: Math.min(100, Math.round(sum)), reasons };
}

export type ScoreOutcome = { score: Score; isLead: boolean; discardReason?: string; thin?: boolean };

export const THIN_FACTS_NOTE = "Not enough facts to judge fit; add title and company.";

export function hasThinFacts(facts: Facts): boolean {
  return !facts.title.trim() && !facts.industry.trim();
}

export function discardReasonFor(facts: Facts, agent: Agent, blocklist: readonly string[]): string | null {
  if (isBlocklisted(facts, blocklist)) return "blocklisted";
  if (agent.strictness === "skip") return null;
  const haystack = haystackOf(facts);
  const excluded = anyPhrase(haystack, agent.icp.excludedKeywords);
  if (excluded) return `excluded keyword "${excluded}"`;
  if (agent.icp.excludeServiceProviders && SERVICE_PROVIDER.test(haystack)) return "agency, freelancer or consultant";
  return null;
}

export function scoreProspect(facts: Facts, signals: readonly Signal[], agent: Agent, blocklist: readonly string[], today = todayLocal()): ScoreOutcome {
  const lookalike = isLookalike(facts, agent);
  const { fit, reasons: fitReasons, allMandatory } = scoreFit(facts, agent);
  const { intent, reasons: intentReasons } = scoreIntent(signals, lookalike, today);
  const total = Math.round(FIT_WEIGHT * fit + INTENT_WEIGHT * intent);
  const score: Score = { fit, intent, total, tier: tierOf(total), lookalike, reasons: [...fitReasons, ...intentReasons] };

  const hard = discardReasonFor(facts, agent, blocklist);
  if (hard) return { score: { ...score, reasons: [`Discarded: ${hard}`, ...score.reasons] }, isLead: false, discardReason: hard };

  if (agent.strictness !== "skip" && hasThinFacts(facts)) return { score, isLead: true, thin: true };

  if (agent.strictness === "high-precision") {
    if (fit < HIGH_PRECISION_MIN_FIT) return { score, isLead: false, discardReason: `fit ${fit} is under ${HIGH_PRECISION_MIN_FIT} (High Precision)` };
    if (!allMandatory) return { score, isLead: false, discardReason: "a mandatory keyword is missing (High Precision)" };
  } else if (agent.strictness === "broader" && fit < BROADER_MIN_FIT) {
    return { score, isLead: false, discardReason: `fit ${fit} is under ${BROADER_MIN_FIT} (Broader)` };
  }
  return { score, isLead: true };
}
