import { createHash } from "node:crypto";
import { chainNote } from "@/lib/prospecting/chain";
import type { Prospect } from "@/lib/prospecting/model";

/**
 * Push a lead to HubSpot or Pipedrive on an explicit click. Request builders
 * are pure; the pusher takes an injectable fetch. Tokens come from the server's
 * environment only and never appear in a URL, a log line or a response.
 */

export type CrmTarget = "hubspot" | "pipedrive";
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const HUBSPOT_BATCH_MAX = 100;
const HUBSPOT_BASE = "https://api.hubapi.com";
const PIPEDRIVE_V1 = "https://api.pipedrive.com/v1";
const PIPEDRIVE_V2 = "https://api.pipedrive.com/api/v2";

export class CrmError extends Error {}

export function crmTokens(env: NodeJS.ProcessEnv = process.env): { hubspot: string; pipedrive: string } {
  return { hubspot: (env.HUBSPOT_PRIVATE_APP_TOKEN ?? "").trim(), pipedrive: (env.PIPEDRIVE_API_TOKEN ?? "").trim() };
}

export function crmStatus(env: NodeJS.ProcessEnv = process.env): { hubspot: boolean; pipedrive: boolean } {
  const tokens = crmTokens(env);
  return { hubspot: tokens.hubspot !== "", pipedrive: tokens.pipedrive !== "" };
}

function splitName(name: string): { first: string; last: string } {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return { first, last: rest.join(" ") };
}

export function hubspotProperties(prospect: Prospect): Record<string, string> {
  const { first, last } = splitName(prospect.facts.name);
  const all: Record<string, string> = {
    email: prospect.facts.email.trim().toLowerCase(),
    firstname: first,
    lastname: last,
    jobtitle: prospect.facts.title,
    company: prospect.facts.company,
    website: prospect.facts.website
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value.trim() !== ""));
}

export function noteHashOf(prospect: Prospect): string {
  return createHash("sha256").update(noteText(prospect)).digest("hex").slice(0, 16);
}

export const CRM_PUSHABLE: ReadonlySet<string> = new Set(["approved", "won"]);

export function noteText(prospect: Prospect): string {
  const signals = prospect.signals.map((signal) => `${signal.type}${signal.note ? `: ${signal.note}` : ""}${signal.at ? ` (${signal.at.slice(0, 10)})` : ""}`);
  return [
    `Client Discovery score ${prospect.score.total} (${prospect.score.tier}), fit ${prospect.score.fit}, intent ${prospect.score.intent}.`,
    signals.length ? `Signals: ${signals.join("; ")}` : "Signals: none recorded.",
    chainNote(prospect.problemChain),
    prospect.facts.linkedinUrl ? `LinkedIn: ${prospect.facts.linkedinUrl}` : ""
  ]
    .filter(Boolean)
    .join("\n");
}

export function hubspotUpsertRequest(prospects: readonly Prospect[], token: string): { url: string; init: RequestInit } {
  return {
    url: `${HUBSPOT_BASE}/crm/v3/objects/contacts/batch/upsert`,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        inputs: prospects.map((prospect) => ({ idProperty: "email", id: prospect.facts.email.trim().toLowerCase(), properties: hubspotProperties(prospect) }))
      })
    }
  };
}

export function hubspotNoteRequest(contactId: string, prospect: Prospect, token: string, now = new Date()): { url: string; init: RequestInit } {
  return {
    url: `${HUBSPOT_BASE}/crm/v3/objects/notes`,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: { hs_timestamp: now.toISOString(), hs_note_body: noteText(prospect) },
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }]
      })
    }
  };
}

function pipedriveHeaders(token: string): Record<string, string> {
  return { "x-api-token": token, "Content-Type": "application/json", Accept: "application/json" };
}

export function pipedriveSearchRequest(email: string, token: string): { url: string; init: RequestInit } {
  const query = new URLSearchParams({ term: email, fields: "email", exact_match: "true" });
  return { url: `${PIPEDRIVE_V1}/persons/search?${query.toString()}`, init: { method: "GET", headers: pipedriveHeaders(token) } };
}

export function pipedriveCreateRequest(prospect: Prospect, token: string): { url: string; init: RequestInit } {
  return {
    url: `${PIPEDRIVE_V2}/persons`,
    init: {
      method: "POST",
      headers: pipedriveHeaders(token),
      body: JSON.stringify({ name: prospect.facts.name, emails: [{ value: prospect.facts.email.trim().toLowerCase(), primary: true, label: "work" }] })
    }
  };
}

export function pipedriveNoteRequest(personId: string | number, prospect: Prospect, token: string): { url: string; init: RequestInit } {
  return {
    url: `${PIPEDRIVE_V1}/notes`,
    init: { method: "POST", headers: pipedriveHeaders(token), body: JSON.stringify({ content: noteText(prospect), person_id: Number(personId) }) }
  };
}

async function call(label: string, fetchImpl: FetchLike, request: { url: string; init: RequestInit }): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(request.url, { ...request.init, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new CrmError(`${label} could not be reached.`);
  }
  if (response.status === 401) throw new CrmError(`${label} token rejected.`);
  if (response.status === 403) throw new CrmError(`${label} token is missing a required scope.`);
  if (!response.ok) throw new CrmError(`${label} answered HTTP ${response.status}.`);
  return response.json().catch(() => ({}));
}

export type PushOutcome = { prospectId: string; id?: string; error?: string; noteHash?: string };

type BatchError = { message?: string; context?: { ids?: string[] } };

export async function pushToHubspot(prospects: readonly Prospect[], token: string, fetchImpl: FetchLike = fetch, now = new Date(), lastHashes: Readonly<Record<string, string | undefined>> = {}): Promise<PushOutcome[]> {
  const outcomes = new Map<string, PushOutcome>();
  const byEmail = new Map<string, Prospect[]>();
  for (const prospect of prospects) {
    const email = prospect.facts.email.trim().toLowerCase();
    if (!email) outcomes.set(prospect.id, { prospectId: prospect.id, error: "HubSpot needs an email address for this lead." });
    else byEmail.set(email, [...(byEmail.get(email) ?? []), prospect]);
  }
  const unique = [...byEmail.values()].map((group) => group[0]);
  const settle = (email: string, outcome: Omit<PushOutcome, "prospectId">) => {
    for (const prospect of byEmail.get(email) ?? []) outcomes.set(prospect.id, { prospectId: prospect.id, ...outcome });
  };
  for (let start = 0; start < unique.length; start += HUBSPOT_BATCH_MAX) {
    const chunk = unique.slice(start, start + HUBSPOT_BATCH_MAX);
    try {
      const json = (await call("HubSpot", fetchImpl, hubspotUpsertRequest(chunk, token))) as { results?: { id?: string; properties?: { email?: string } }[]; errors?: BatchError[] };
      const results = json.results ?? [];
      const errors = json.errors ?? [];
      for (const prospect of chunk) {
        const email = prospect.facts.email.trim().toLowerCase();
        const match = results.find((result) => result.properties?.email?.toLowerCase() === email);
        if (!match?.id) {
          const own = errors.find((error) => error.context?.ids?.some((id) => id.toLowerCase() === email)) ?? errors[0];
          settle(email, { error: own?.message ? `HubSpot: ${own.message}` : "HubSpot did not return a contact for this email." });
          continue;
        }
        const hash = noteHashOf(prospect);
        if (lastHashes[prospect.id] === hash) {
          settle(email, { id: match.id, noteHash: hash });
          continue;
        }
        try {
          await call("HubSpot", fetchImpl, hubspotNoteRequest(match.id, prospect, token, now));
          settle(email, { id: match.id, noteHash: hash });
        } catch (error) {
          settle(email, { id: match.id, error: `Contact saved, note failed: ${error instanceof Error ? error.message : "unknown error"}` });
        }
      }
    } catch (error) {
      for (const prospect of chunk) settle(prospect.facts.email.trim().toLowerCase(), { error: error instanceof Error ? error.message : "HubSpot push failed." });
    }
  }
  return prospects.map((prospect) => outcomes.get(prospect.id) ?? { prospectId: prospect.id, error: "Not pushed." });
}

export async function pushToPipedrive(prospect: Prospect, token: string, fetchImpl: FetchLike = fetch, lastHash?: string): Promise<PushOutcome> {
  const email = prospect.facts.email.trim().toLowerCase();
  if (!email) return { prospectId: prospect.id, error: "Pipedrive needs an email address for this lead." };
  try {
    const found = (await call("Pipedrive", fetchImpl, pipedriveSearchRequest(email, token))) as { data?: { items?: { item?: { id?: number | string } }[] } };
    let personId = found.data?.items?.[0]?.item?.id;
    if (personId === undefined) {
      const created = (await call("Pipedrive", fetchImpl, pipedriveCreateRequest(prospect, token))) as { data?: { id?: number | string } };
      personId = created.data?.id;
    }
    if (personId === undefined) return { prospectId: prospect.id, error: "Pipedrive did not return a person id." };
    const hash = noteHashOf(prospect);
    if (lastHash === hash) return { prospectId: prospect.id, id: String(personId), noteHash: hash };
    try {
      await call("Pipedrive", fetchImpl, pipedriveNoteRequest(personId, prospect, token));
      return { prospectId: prospect.id, id: String(personId), noteHash: hash };
    } catch (error) {
      return { prospectId: prospect.id, id: String(personId), error: `Person saved, note failed: ${error instanceof Error ? error.message : "unknown error"}` };
    }
  } catch (error) {
    return { prospectId: prospect.id, error: error instanceof Error ? error.message : "Pipedrive push failed." };
  }
}

export async function pushToCrm(target: CrmTarget, prospects: readonly Prospect[], tokens: { hubspot: string; pipedrive: string }, fetchImpl: FetchLike = fetch): Promise<PushOutcome[]> {
  const lastHashes = Object.fromEntries(prospects.map((prospect) => [prospect.id, prospect.crm[target]?.noteHash]));
  if (target === "hubspot") {
    if (!tokens.hubspot) return prospects.map((prospect) => ({ prospectId: prospect.id, error: "HubSpot is not configured." }));
    return pushToHubspot(prospects, tokens.hubspot, fetchImpl, new Date(), lastHashes);
  }
  if (!tokens.pipedrive) return prospects.map((prospect) => ({ prospectId: prospect.id, error: "Pipedrive is not configured." }));
  const outcomes: PushOutcome[] = [];
  for (const prospect of prospects) outcomes.push(await pushToPipedrive(prospect, tokens.pipedrive, fetchImpl, lastHashes[prospect.id]));
  return outcomes;
}
