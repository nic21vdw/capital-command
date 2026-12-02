import type { Agent, CampaignStep, LeadSample, Prospect } from "@/lib/prospecting/model";

/** The lead sample rules the page and the server both read. No node imports: the client bundle imports this file. */

/** An agent whose offer is a free lead sample promises one in every step after the invite. */
export function promisesSample(agent: Agent): boolean {
  return /\bsample\b/i.test(`${agent.offer} ${agent.pitch.valueProp}`);
}

/** Why this step may not go out yet, or null. A DM that promises a sample cannot be sent before the lead has one. */
export function sampleProblem(prospect: Prospect, agent: Agent, step: CampaignStep | undefined): string | null {
  if (!step || step.kind === "linkedin-invite" || !promisesSample(agent)) return null;
  if (prospect.leadSample?.items.length) return null;
  return "This message promises a free lead sample and this lead has none yet. Build the lead sample first (add their city and province, or record permit and announcement signals in their area).";
}

export function samplePromptLine(sample: LeadSample | undefined): string {
  if (!sample?.items.length) return "Lead sample for this lead: not built yet. Do not describe what is in it.";
  const kinds = [...new Set(sample.items.map((item) => item.kind))].join(", ");
  return `Lead sample ready for this lead: ${sample.items.length} public project leads (${kinds}) for ${sample.area}. You may say the sample is ready to show on the call. Do not list the items.`;
}

export function sampleText(sample: LeadSample, prospect: Prospect): string {
  const lines = sample.items.map((item, index) => {
    const label = item.kind === "tender" ? "Tender" : item.kind === "permit" ? "Permit" : "Announcement";
    const details = [item.buyer, item.closesAt ? `closes ${item.closesAt.slice(0, 10)}` : item.publishedAt ? `recorded ${item.publishedAt}` : "", item.reference].filter(Boolean).join(", ");
    return `${index + 1}. [${label}] ${item.title}${details ? ` (${details})` : ""}${item.url ? `\n   ${item.url}` : ""}`;
  });
  return [`Project leads for ${prospect.facts.company || prospect.facts.name}, ${sample.area}. Pulled ${sample.builtAt.slice(0, 10)} from public records.`, "", ...lines].join("\n");
}
