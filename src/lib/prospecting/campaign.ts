import { addDays, todayLocal } from "@/lib/execution/dates";
import {
  blocklistEntriesFor,
  isBlocklisted,
  normalizeBlocklistEntry,
  startCampaign,
  type Agent,
  type DiscoveryStore,
  type Prospect,
  type ReplyClass,
  type ReplyRecord,
  type StepDraft
} from "@/lib/prospecting/model";

export const CONTACT_REFUSED = "This person asked not to be contacted.";

/** Only a pending or discarded lead is approved. An approved lead is returned as it is, so its history is kept. */
export function approveProspect(prospect: Prospect, agent: Agent, now = new Date().toISOString(), today = todayLocal()): Prospect {
  if (prospect.status !== "pending-review" && prospect.status !== "discarded") return prospect;
  return { ...prospect, status: "approved", discardReason: undefined, reviewNote: undefined, campaign: startCampaign(agent, today), updatedAt: now };
}

export function discardProspect(prospect: Prospect, reason: string, now = new Date().toISOString()): Prospect {
  return { ...prospect, status: "discarded", discardReason: reason || "discarded by hand", updatedAt: now };
}

export function recordDraft(prospect: Prospect, agent: Agent, stepIndex: number, draft: StepDraft, now = new Date().toISOString()): Prospect {
  const step = agent.campaign[stepIndex];
  if (!step) return prospect;
  const entry = { stepId: step.id, kind: step.kind, draft, draftedAt: now };
  const exists = prospect.campaign.history.some((item) => item.stepId === step.id);
  const history = exists ? prospect.campaign.history.map((item) => (item.stepId === step.id ? { ...item, ...entry } : item)) : [...prospect.campaign.history, entry];
  return { ...prospect, campaign: { ...prospect.campaign, history }, updatedAt: now };
}

/** Mark the current step sent by hand: advance, and book the next one `delayDays` after today. */
export function markStepSent(prospect: Prospect, agent: Agent, now = new Date().toISOString(), today = todayLocal()): Prospect {
  const index = prospect.campaign.currentStep;
  const step = agent.campaign[index];
  if (!step || prospect.campaign.completed) return prospect;
  const exists = prospect.campaign.history.some((item) => item.stepId === step.id);
  const history = exists
    ? prospect.campaign.history.map((item) => (item.stepId === step.id ? { ...item, markedSentAt: now } : item))
    : [...prospect.campaign.history, { stepId: step.id, kind: step.kind, markedSentAt: now }];
  const next = agent.campaign[index + 1];
  return {
    ...prospect,
    campaign: {
      currentStep: index + 1,
      history,
      completed: !next,
      nextDueAt: next ? addDays(today, next.delayDays) : undefined
    },
    updatedAt: now
  };
}

export function dueToday(prospects: readonly Prospect[], today = todayLocal(), blocklist: readonly string[] = []): Prospect[] {
  return prospects.filter((prospect) => prospect.status === "approved" && !isBlocklisted(prospect.facts, blocklist) && !prospect.campaign.completed && prospect.campaign.nextDueAt !== undefined && prospect.campaign.nextDueAt <= today);
}

export function stopsCampaign(kind: ReplyClass): boolean {
  return kind === "unsubscribe" || kind === "not-interested";
}

/**
 * File a reply. not-interested and unsubscribe stop the campaign. unsubscribe also blocklists the person
 * and stops every prospect, under any agent, who shares an email or LinkedIn URL with them.
 */
export function applyReply(store: DiscoveryStore, prospectId: string, record: ReplyRecord, now = new Date().toISOString()): DiscoveryStore {
  const source = store.prospects.find((prospect) => prospect.id === prospectId);
  let blocklist = store.blocklist;
  if (source && record.class === "unsubscribe") {
    const known = new Set(blocklist.map(normalizeBlocklistEntry));
    blocklist = [...blocklist, ...blocklistEntriesFor(source.facts).filter((entry) => !known.has(entry))];
  }
  const prospects = store.prospects.map((prospect) => {
    if (prospect.id === prospectId) {
      return { ...prospect, replies: [...prospect.replies, record], status: stopsCampaign(record.class) ? ("stopped" as const) : prospect.status, updatedAt: now };
    }
    const sameIdentity = record.class === "unsubscribe" && blocklistEntriesFor(prospect.facts).some((entry) => blocklistEntriesFor(source?.facts ?? prospect.facts).includes(entry));
    if (sameIdentity && prospect.status !== "discarded") return { ...prospect, status: "stopped" as const, updatedAt: now };
    return prospect;
  });
  return { ...store, prospects, blocklist };
}
