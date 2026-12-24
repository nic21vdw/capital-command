import type { SiteText } from "@/lib/prospecting/learn";
import { companyKey } from "@/lib/lead-finder/names";
import type { Firm } from "@/lib/lead-finder/awards";

/**
 * The website and SEO teaser the DM promises (sin 3): three observations read from the firm's own
 * site, each with what it was based on. A teaser, never free work: no fixes, no audit.
 */

export type TeaserPoint = { label: string; text: string; basis: string };

const LEGAL_TAIL = /\b(architects?|architecture|construction|contracting|builders?|constructors?|general contractors?|design|group|studio|associates|partners|and)\b/g;

/** Domains worth trying for a firm with no known website. The result is only kept if the page names the firm. */
export function websiteGuesses(name: string): string[] {
  const words = companyKey(name).split(" ").filter(Boolean);
  if (!words.length) return [];
  const core = companyKey(name).replace(LEGAL_TAIL, " ").trim().split(/\s+/).filter(Boolean);
  const stems = new Set([words.join(""), words.join("-"), core.join(""), `${core.join("")}${words.includes("architects") ? "architects" : words.includes("construction") ? "construction" : ""}`]);
  const out: string[] = [];
  for (const stem of stems) {
    if (stem.length < 4) continue;
    for (const tld of [".ca", ".com"]) out.push(`https://www.${stem}${tld}`);
  }
  return [...new Set(out)].slice(0, 8);
}

/** A guessed site is accepted only when its title or text carries the firm's distinctive words. */
export function siteNamesFirm(site: SiteText, name: string): boolean {
  const core = companyKey(name).replace(LEGAL_TAIL, " ").trim().split(/\s+/).filter((word) => word.length >= 3);
  if (!core.length) return false;
  const haystack = companyKey(`${site.title} ${site.description} ${site.text.slice(0, 4000)}`);
  return core.every((word) => ` ${haystack} `.includes(` ${word} `));
}

const SECTORS: [string, RegExp][] = [
  ["institutional", /\b(institutional|school|education|university|college|library|municipal|government|federal|public sector|community cent(re|er)|courthouse|police|fire station|military|armou?ry)\b/gi],
  ["healthcare", /\b(health ?care|hospital|clinic|long[- ]term care|medical)\b/gi],
  ["residential", /\b(residential|homes?|custom home|condo\w*|apartment\w*|townhouse\w*|cottage\w*)\b/gi],
  ["commercial", /\b(commercial|retail|office\w*|restaurant\w*|hospitality|hotel\w*)\b/gi],
  ["industrial", /\b(industrial|warehouse\w*|manufactur\w*|plant\b|agricultur\w*)\b/gi]
];

function sectorCounts(text: string): Record<string, number> {
  return Object.fromEntries(SECTORS.map(([sector, pattern]) => [sector, (text.match(pattern) ?? []).length]));
}

function top(counts: Record<string, number>, n: number): string[] {
  return Object.entries(counts).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([sector]) => sector);
}

export function teaserPoints(site: SiteText, firm: Firm): TeaserPoint[] {
  const shown = top(sectorCounts(`${site.title} ${site.description} ${site.text}`), 2);
  const wonText = firm.awards.map((award) => `${award.title} ${award.buyer} government federal`).join(" ");
  const won = top(sectorCounts(wonText), 1);
  const example = firm.awards[0];
  const workPoint: TeaserPoint =
    shown.length && won.length && !shown.includes(won[0])
      ? { label: "Work you show vs work you win", text: `Your site mostly shows ${shown.join(" and ")} work, but your recent wins are ${won[0]} projects (for example "${example.title}"). Owners checking you out after a bid will not see that work.`, basis: `Site wording counted by sector; recent public award: ${example.title} (${example.date})` }
      : { label: "Work you show vs work you win", text: shown.length ? `Your site shows ${shown.join(" and ")} work, which matches what you win. Public owners would still want to see project size, owner type and dates on each project.` : `I could not find project types on your home page, so an owner checking you out after a bid has to dig for your experience.`, basis: `Site wording counted by sector${example ? `; recent public award: ${example.title}` : ""}` };
  const text = site.text.toLowerCase();
  const hasEmail = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(site.text);
  const hasPhone = /\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/.test(site.text);
  const hasContact = /\bcontact\b/.test(text);
  const hasRfpPath = /\b(rfp|rfq|request for proposal|prequalif\w*|bid opportunit\w*|submit a proposal|request a quote|tender)\b/.test(text);
  const contactPoint: TeaserPoint = !hasContact && !hasEmail && !hasPhone
    ? { label: "Contact path", text: "I could not find a contact page, email or phone number from your home page.", basis: "Home page and the pages it links to" }
    : hasRfpPath
      ? { label: "Contact path", text: "You have a contact path and you mention proposals or prequalification, which is good. Putting it one click from the home page would make it easier for owners.", basis: "Home page and the pages it links to" }
      : { label: "Contact path", text: `There is a way to reach you${hasEmail ? " by email" : hasPhone ? " by phone" : ""}, but nothing that invites a public owner or GC to send an RFP or prequalification request.`, basis: "Home page and the pages it links to" };
  const title = site.title.trim();
  const description = site.description.trim();
  const city = firm.place?.name ?? firm.city;
  const service = firm.role === "architect" ? /architect/i : /construct|contract|build/i;
  const titleProblems = [
    !title ? "has no title" : title.length < 15 ? `is just "${title}"` : title.length > 65 ? "is too long to show in full in search results" : "",
    title && city && !title.toLowerCase().includes(city.toLowerCase()) ? `does not mention ${city}` : "",
    title && !service.test(title) ? `does not say ${firm.role === "architect" ? "architecture" : "construction"}` : ""
  ].filter(Boolean);
  const seoPoint: TeaserPoint = {
    label: "How you show up in search",
    text: titleProblems.length || !description
      ? `Your home page title ${titleProblems.length ? titleProblems.join(" and ") : "is fine"}${description ? "" : ", and there is no meta description, so search results show whatever text Google picks"}.`
      : `Your title and description are set (title: "${title}"). The next question is whether you rank for "${firm.role === "architect" ? "architect" : "general contractor"} ${city}".`,
    basis: `Title: "${title || "none"}"; meta description: ${description ? `${description.length} characters` : "none"}`
  };
  return [workPoint, contactPoint, seoPoint];
}

export type PrincipalHint = { name: string; title: string };

const LEAD_TITLE = "(Principal|President|Founder|Co-Founder|Owner|Managing Partner|Managing Principal|Chief Executive Officer|CEO)";
const NAME_WORD = "[A-Z][a-z'\\u00C0-\\u017F-]+(?:[A-Z][a-z'\\u00C0-\\u017F-]+)?";
const PERSON = `(${NAME_WORD}(?: [A-Z]\\.)?(?: ${NAME_WORD}){1,2})`;
const NOT_A_NAME = /\b(Our|The|About|Contact|Meet|Team|Home|Services|Projects|Read|More|Ontario|Canada|Architects?|Architecture|Construction|Contracting|Builders?|Design|Group|Inc|Ltd|Leadership|Engineering|Systems?|Control|Management|Executive|Vice|Senior|Office|Company)\b/;
const NAME_THEN_TITLE = new RegExp(`${PERSON}\\s*(?:,|\\||-|\u2013)?\\s*${LEAD_TITLE}\\b`, "g");
const TITLE_THEN_NAME = new RegExp(`\\b${LEAD_TITLE}\\s*(?:,|:|\\||-|\u2013)?\\s*${PERSON}`, "g");

const SINGLE_SEAT = /^(president|ceo|chief executive|founder|owner)\b/i;
const QUOTE_CONTEXT = /["“”]|\b(testimonials?|said|says|reviews?|recommend\w*|thank(s| you)|client(s)? say|featured|keynote|speaker|award(ed)? to)\b/i;

/**
 * Who to ask for (the principal, Nic 2026-12-03): names the firm's own pages put next to a principal-level title.
 * A hint to check, never a fact: the first real run read three different "President" names on one site and a
 * quoted executive from another company, so hints inside quotes or testimonials, titles followed by another
 * organization, and a President, CEO, Founder or Owner title that three or more names share are dropped.
 */
export function principalHints(site: SiteText, firmName = ""): PrincipalHint[] {
  const text = site.text.replace(/\s+/g, " ");
  const core = firmName ? companyKey(firmName).replace(LEGAL_TAIL, " ").split(/\s+/).filter((word) => word.length >= 3) : [];
  const found = new Map<string, PrincipalHint>();
  const add = (name: string, title: string, start: number, end: number) => {
    const from = Math.max(text.lastIndexOf(". ", start) + 1, start - 140, 0);
    const stop = text.indexOf(". ", end);
    const around = text.slice(from, stop === -1 ? end + 140 : Math.min(stop + 1, end + 140));
    if (QUOTE_CONTEXT.test(around)) return;
    const after = text.slice(end, end + 60);
    if (/^\s*(of|at)\s+[A-Z]/.test(after) && !(core.length && core.some((word) => after.toLowerCase().includes(word)))) return;
    const words = name.trim().split(" ");
    while (words.length && NOT_A_NAME.test(words[0])) words.shift();
    const clean = words.join(" ");
    if (words.length >= 2 && !NOT_A_NAME.test(clean) && !found.has(clean)) found.set(clean, { name: clean, title });
  };
  for (const match of text.matchAll(NAME_THEN_TITLE)) add(match[1], match[2], match.index ?? 0, (match.index ?? 0) + match[0].length);
  for (const match of text.matchAll(TITLE_THEN_NAME)) add(match[2], match[1], match.index ?? 0, (match.index ?? 0) + match[0].length);
  const byTitle = new Map<string, number>();
  for (const hint of found.values()) byTitle.set(hint.title, (byTitle.get(hint.title) ?? 0) + 1);
  return [...found.values()].filter((hint) => !SINGLE_SEAT.test(hint.title) || (byTitle.get(hint.title) ?? 0) < 3).slice(0, 3);
}
