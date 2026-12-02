import { SOURCE_LABELS, type ListeningResult } from "@/lib/listening/model";
import { matchesPhrase } from "@/lib/prospecting/scoring";
import type { Agent, ProspectInput } from "@/lib/prospecting/model";

export const LISTENING_PULL_CAP = 200;

/** Listening hits that match an agent's competitors or topics, as prospects. Read-only on Listening; skips urls already filed. */
export function prospectsFromListening(hits: readonly ListeningResult[], agent: Agent, knownUrls: ReadonlySet<string>, limit = LISTENING_PULL_CAP): { inputs: ProspectInput[]; capped: boolean } {
  const inputs: ProspectInput[] = [];
  const seen = new Set(knownUrls);
  let capped = false;
  for (const hit of hits) {
    if (hit.status === "dismissed" || hit.category === "noise" || seen.has(hit.url)) continue;
    const haystack = [hit.title, hit.excerpt, hit.matchedTerms.join(" ")].join(" \n ");
    const competitor = agent.competitors.find((name) => matchesPhrase(haystack, name));
    const topic = competitor ? undefined : agent.topicKeywords.find((keyword) => matchesPhrase(haystack, keyword));
    if (!competitor && !topic) continue;
    if (inputs.length >= limit) {
      capped = true;
      break;
    }
    seen.add(hit.url);
    const label = SOURCE_LABELS[hit.source];
    const title = hit.title.replace(/^Comment on: /, "");
    inputs.push({
      facts: {
        name: hit.author ? `${hit.author} (${label})` : `${label} post: ${title.slice(0, 50)}`,
        title: "",
        company: "",
        companySize: "",
        industry: "",
        location: "",
        linkedinUrl: "",
        email: "",
        website: "",
        about: [title, hit.excerpt].filter(Boolean).join(" - ").slice(0, 600)
      },
      signal: {
        type: competitor ? "competitor-engagement" : "topic-engagement",
        note: competitor ? `Mentioned ${competitor} on ${label}` : `Posted about ${topic} on ${label}`,
        at: hit.createdAt.slice(0, 10),
        url: hit.url
      }
    });
  }
  return { inputs, capped };
}

export function knownSignalUrls(prospects: readonly { agentId: string; signals: readonly { url?: string }[] }[], agentId: string): Set<string> {
  const urls = new Set<string>();
  for (const prospect of prospects) {
    if (prospect.agentId !== agentId) continue;
    for (const signal of prospect.signals) if (signal.url) urls.add(signal.url);
  }
  return urls;
}
