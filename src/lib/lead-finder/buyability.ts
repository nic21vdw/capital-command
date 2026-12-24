import type { SiteText } from "@/lib/prospecting/learn";
import type { Firm } from "@/lib/lead-finder/awards";

/**
 * Size says who can afford a retainer, not who will buy one (review of 2026-12-03, sin 5). The first real list
 * ranked a holding company and a one-win numbered company at 79 while the firms that run fee tracking by hand,
 * 10 to 60 people with a growing office, scored lower. Buyability reads what the firm's own site says about
 * its shape. Anything it cannot read stays neutral at 40 and says so, never a guess presented as a fact.
 */

export type Buyability = { score: number; known: boolean; staffHint: number | null; reasons: string[] };

const NEUTRAL = 40;
export const FIT_WEIGHT = 0.65;

/** "1872087 Ontario Inc" and the like name a holding entity, not a firm anyone can write to. An "o/a" trade name is not enough: the source truncates it. */
export function isNumberedCompany(name: string): boolean {
  const trimmed = name.trim();
  return /^\d{5,}\b/.test(trimmed);
}

function staffHint(text: string): number | null {
  const match = text.match(/(?<![\d,.])\b(\d{1,4})\+?(?![\d,])\s+(?:employees|staff|team members|professionals|people|designers|architects)\b/i);
  const count = match ? Number(match[1]) : null;
  const isYear = count !== null && !match![0].includes("+") && count >= 1900 && count <= 2100;
  return isYear ? null : count;
}

export function buyability(_firm: Firm, site: SiteText | null): Buyability {
  if (!site) return { score: NEUTRAL, known: false, staffHint: null, reasons: ["Website not read, so size of team and hiring are unknown"] };
  const text = `${site.title} ${site.description} ${site.text}`;
  const reasons: string[] = [];
  let score = NEUTRAL;
  const staff = staffHint(text);
  if (staff !== null) {
    if (staff < 5) { score -= 15; reasons.push(`States a team of ${staff}, probably too small to carry a retainer`); }
    else if (staff <= 60) { score += 30; reasons.push(`States a team of ${staff}, the size that tracks fees by hand`); }
    else if (staff <= 150) { score += 15; reasons.push(`States a team of ${staff}`); }
    else { score -= 25; reasons.push(`States a team of ${staff}, likely has its own systems`); }
  }
  const hiring = /\b(we(?:'|’)re hiring|join our team|current openings|job openings|open positions|careers)\b/i.test(text);
  const adminRole = /\b(we(?:'|’)re hiring|join our team|current openings|job openings|open positions|now hiring|apply now)\b[^.]{0,80}\b(project coordinator|office manager|administrator|project manager|estimator|intermediate architect|junior architect)\b|\b(project coordinator|office manager|administrator|project manager|estimator|intermediate architect|junior architect)\b[^.]{0,80}\b(we(?:'|’)re hiring|now hiring|apply now|open position|job opening)\b/i.test(text);
  if (hiring) { score += 10; reasons.push("Site has a careers or hiring page"); }
  if (hiring && adminRole) { score += 10; reasons.push("Hiring for coordination, estimating or project management"); }
  if (/\b(family[- ]owned|owner[- ]operated|founded in|established in)\b/i.test(text)) { score += 10; reasons.push("Owner-operated or long-established, so one person decides"); }
  return { score: Math.max(0, Math.min(100, score)), known: true, staffHint: staff, reasons };
}

export const blendScore = (fit: number, buy: number): number => Math.round(FIT_WEIGHT * fit + (1 - FIT_WEIGHT) * buy);
