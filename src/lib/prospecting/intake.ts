import { todayLocal } from "@/lib/execution/dates";
import { csvRecords } from "@/lib/prospecting/csv";
import {
  SIGNAL_TYPES,
  factsSchema,
  makeId,
  prospectKey,
  signalSchema,
  startCampaign,
  emptyCampaign,
  type Agent,
  type DiscoveryStore,
  type Prospect,
  type ProspectInput,
  type Signal
} from "@/lib/prospecting/model";
import { THIN_FACTS_NOTE, dateOf, scoreProspect } from "@/lib/prospecting/scoring";

export const MAX_CSV_ROWS = 500;

export type IntakeResult = {
  store: DiscoveryStore;
  added: number;
  merged: number;
  discarded: number;
  skipped: { index: number; reason: string }[];
};

function sameSignal(a: Signal, b: Signal): boolean {
  return a.type === b.type && a.note === b.note && a.at === b.at && (a.url ?? "") === (b.url ?? "");
}

/**
 * Score and file a batch of prospects for one agent. A person already known to
 * that agent (LinkedIn URL, else email, else name + company) is not duplicated:
 * the new signal is added and the score recomputed, and their status is kept.
 */
export function addProspects(
  store: DiscoveryStore,
  agent: Agent,
  inputs: readonly ProspectInput[],
  now = new Date().toISOString(),
  today = todayLocal()
): IntakeResult {
  const prospects = [...store.prospects];
  const index = new Map<string, number>();
  prospects.forEach((prospect, at) => {
    if (prospect.agentId === agent.id) index.set(prospectKey(prospect.facts), at);
  });
  let added = 0;
  let merged = 0;
  let discarded = 0;
  const skipped: IntakeResult["skipped"] = [];

  inputs.forEach((raw, position) => {
    if (raw.signal && raw.signal.at && !dateOf(raw.signal.at)) {
      skipped.push({ index: position, reason: "Signal date must be YYYY-MM-DD." });
      return;
    }
    const input = raw.signal ? { ...raw, signal: { ...raw.signal, at: raw.signal.at || today } } : raw;
    const key = prospectKey(input.facts);
    const existingIndex = index.get(key);
    if (existingIndex !== undefined) {
      const existing = prospects[existingIndex];
      const signals = input.signal && !existing.signals.some((signal) => sameSignal(signal, input.signal as Signal)) ? [...existing.signals, input.signal] : existing.signals;
      const outcome = scoreProspect(existing.facts, signals, agent, store.blocklist, today);
      prospects[existingIndex] = { ...existing, signals, score: outcome.score, updatedAt: now };
      merged += 1;
      return;
    }
    const signals = input.signal ? [input.signal] : [];
    const outcome = scoreProspect(input.facts, signals, agent, store.blocklist, today);
    const status = !outcome.isLead ? "discarded" : outcome.thin || agent.reviewMode ? "pending-review" : "approved";
    if (status === "discarded") discarded += 1;
    index.set(key, prospects.length);
    prospects.push({
      id: makeId("prospect"),
      agentId: agent.id,
      facts: input.facts,
      signals,
      consentBasis: input.consentBasis ?? { kind: "none" },
      status,
      discardReason: outcome.discardReason,
      reviewNote: outcome.thin ? THIN_FACTS_NOTE : undefined,
      score: outcome.score,
      campaign: status === "approved" ? startCampaign(agent, today) : emptyCampaign(),
      replies: [],
      crm: {},
      createdAt: now,
      updatedAt: now
    });
    added += 1;
  });

  return { store: { ...store, prospects }, added, merged, discarded, skipped };
}

export function rescoreProspect(prospect: Prospect, agent: Agent, blocklist: readonly string[], today = todayLocal()): Prospect {
  return { ...prospect, score: scoreProspect(prospect.facts, prospect.signals, agent, blocklist, today).score };
}

const SIGNAL_SET: ReadonlySet<string> = new Set(SIGNAL_TYPES);

/** CSV text to prospect inputs. Header: name,title,company,companySize,industry,location,linkedinUrl,email,website,about,signalType,signalNote,signalAt. */
export function csvToInputs(csv: string): { inputs: ProspectInput[]; skipped: { index: number; reason: string }[]; capped: number } {
  const inputs: ProspectInput[] = [];
  const skipped: { index: number; reason: string }[] = [];
  const records = csvRecords(csv);
  records.slice(0, MAX_CSV_ROWS).forEach((record, index) => {
    const facts = factsSchema.safeParse({
      name: record.name ?? "",
      title: record.title ?? "",
      company: record.company ?? "",
      companySize: record.companysize ?? "",
      industry: record.industry ?? "",
      location: record.location ?? "",
      linkedinUrl: record.linkedinurl ?? "",
      email: record.email ?? "",
      website: record.website ?? "",
      about: record.about ?? ""
    });
    if (!facts.success) {
      skipped.push({ index, reason: "A prospect needs a name." });
      return;
    }
    const type = (record.signaltype ?? "").trim().toLowerCase();
    let signal: Signal | undefined;
    if (type) {
      if (!SIGNAL_SET.has(type)) {
        skipped.push({ index, reason: `Unknown signal type "${type}".` });
        return;
      }
      const parsed = signalSchema.safeParse({ type, note: record.signalnote ?? "", at: record.signalat ?? "" });
      if (!parsed.success) {
        skipped.push({ index, reason: "Signal date must be YYYY-MM-DD." });
        return;
      }
      signal = { ...parsed.data, at: parsed.data.at || todayLocal() };
    } else signal = signalSchema.parse({ type: "import", note: "CSV import", at: todayLocal() });
    inputs.push({ facts: facts.data, signal });
  });
  return { inputs, skipped, capped: Math.max(0, records.length - MAX_CSV_ROWS) };
}
