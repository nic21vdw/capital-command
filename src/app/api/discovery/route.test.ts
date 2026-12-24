import { rm } from "node:fs/promises";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dataPath } from "@/lib/paths";

vi.mock("@/lib/ai/provider", () => ({ runAi: vi.fn(async () => null) }));

import { POST as saveAgent, PATCH as patchAgent } from "./agents/route";
import { POST as learn } from "./agents/learn/route";
import { GET as crmStatus, POST as crmPush } from "./crm/route";
import { POST as proposeChain } from "./chain/route";
import { POST as draft } from "./draft/route";
import { POST as importCsv } from "./import/route";
import { POST as markSent } from "./mark-sent/route";
import { PATCH as patchProspect, POST as addProspect } from "./prospects/route";
import { POST as reply } from "./reply/route";
import { POST as buildSample } from "./sample/route";
import { BUILDING_DESIGN_PRESET } from "@/lib/prospecting/model";
import { GET, PATCH } from "./route";

function request(method: string, path: string, body?: unknown, origin = "http://localhost:3000") {
  return new NextRequest(`http://localhost:3000/api/discovery${path}`, {
    method,
    headers: { "Content-Type": "application/json", host: "localhost:3000", origin },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

const SENDER = { name: "Nic V", business: "CoLateral", mailingAddress: "1 Main St, Toronto ON", email: "nic@example.com" };

async function agentId(patch: object = {}) {
  const saved = await (await saveAgent(request("POST", "/agents", { agent: { name: "CoLateral", reviewMode: true, ...patch } }))).json();
  return saved.agentId as string;
}

async function approvedLead(id: string, facts: object = {}) {
  const added = await (await addProspect(request("POST", "/prospects", { agentId: id, prospect: { facts: { name: "Jane Doe", email: "jane@northwind.com", ...facts }, signal: { type: "buying-event", note: "hiring", at: "2026-12-01" } } }))).json();
  const prospectId = added.prospects[0].id as string;
  await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "approve" }));
  return prospectId;
}

beforeEach(async () => {
  await rm(dataPath("prospecting.json"), { force: true });
  await rm(dataPath("prospecting", "canadabuys-open-tenders.csv"), { force: true });
  vi.unstubAllGlobals();
});

describe("/api/discovery", () => {
  it("refuses a write from another origin", async () => {
    expect((await PATCH(request("PATCH", "", { sender: SENDER }, "https://evil.example"))).status).toBe(403);
    expect((await saveAgent(request("POST", "/agents", { agent: { name: "x" } }, "https://evil.example"))).status).toBe(403);
    expect((await crmPush(request("POST", "/crm", { target: "hubspot", all: true, confirm: true }, "https://evil.example"))).status).toBe(403);
  });

  it("saves the sender and normalises the blocklist", async () => {
    await PATCH(request("PATCH", "", { sender: SENDER }));
    const store = await (await PATCH(request("PATCH", "", { add: ["Jane@X.com", "https://www.linkedin.com/in/jane/?a=1", "jane@x.com"] }))).json();
    expect(store.sender.email).toBe("nic@example.com");
    expect(store.blocklist).toEqual(["jane@x.com", "linkedin.com/in/jane"]);
    const merged = await (await PATCH(request("PATCH", "", { add: ["bob@y.com"], remove: ["JANE@x.com"] }))).json();
    expect(merged.blocklist).toEqual(["linkedin.com/in/jane", "bob@y.com"]);
    expect((await (await GET()).json()).sender.business).toBe("CoLateral");
  });

  it("saves an agent with the default campaign and re-scores on an ICP edit", async () => {
    const id = await agentId({ icp: { roles: ["Operations Manager"] } });
    const prospectId = await approvedLead(id, { title: "Operations Manager" });
    const before = (await (await GET()).json()).prospects.find((entry: { id: string }) => entry.id === prospectId);
    expect(before.score.fit).toBe(100);
    const store = await (await patchAgent(request("PATCH", "/agents", { id, patch: { icp: { roles: ["CFO"] } } }))).json();
    expect(store.agents[0].campaign).toHaveLength(4);
    expect(store.prospects[0].score.fit).toBe(65);
    expect(store.prospects[0].status).toBe("approved");
    expect((await patchAgent(request("PATCH", "/agents", { id: "nope", patch: {} }))).status).toBe(404);
  });

  it("refuses an agent whose copy calls Nic an engineer, on save and on edit", async () => {
    const refused = await saveAgent(request("POST", "/agents", { agent: { name: "Bad", oneLiner: "I'm a licensed structural engineer in Ontario." } }));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/EIT/);
    const id = await agentId({});
    const edit = await patchAgent(request("PATCH", "/agents", { id, patch: { pitch: { valueProp: "We can stamp your drawings.", proofPoints: [], callToAction: "" } } }));
    expect(edit.status).toBe(400);
    expect((await (await GET()).json()).agents[0].pitch.valueProp).not.toMatch(/stamp/);
  });

  it("refuses to learn from a local address, without any network", async () => {
    const response = await learn(request("POST", "/agents/learn", { url: "http://localhost:3000" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/private|local/i);
  });

  it("holds new prospects for review, then approves and drafts the invite", async () => {
    const id = await agentId();
    const added = await (await addProspect(request("POST", "/prospects", { agentId: id, prospect: { facts: { name: "Ada" } } }))).json();
    expect(added.prospects[0].status).toBe("pending-review");
    expect((await draft(request("POST", "/draft", { prospectId: added.prospects[0].id }))).status).toBe(409);
    await patchProspect(request("PATCH", "/prospects", { id: added.prospects[0].id, action: "approve" }));
    const drafted = await (await draft(request("POST", "/draft", { prospectId: added.prospects[0].id }))).json();
    expect(drafted.draft.draftedBy).toBe("template");
    expect(drafted.draft.body.length).toBeLessThanOrEqual(300);
  });

  it("refuses an email draft until the sender and consent basis are set, then drafts with the footer", async () => {
    const id = await agentId({ campaign: [{ id: "e", kind: "email", delayDays: 0, prompt: "" }] });
    const prospectId = await approvedLead(id);
    const noSender = await draft(request("POST", "/draft", { prospectId }));
    expect(noSender.status).toBe(400);
    expect((await noSender.json()).error).toMatch(/sender identity/);
    await PATCH(request("PATCH", "", { sender: SENDER }));
    const noConsent = await draft(request("POST", "/draft", { prospectId }));
    expect((await noConsent.json()).error).toMatch(/consent basis/);
    await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "edit", patch: { consentBasis: { kind: "express" } } }));
    const ok = await (await draft(request("POST", "/draft", { prospectId }))).json();
    expect(ok.draft.body).toContain("Reply 'unsubscribe'");
  });

  it("marks a step sent and books the next", async () => {
    const id = await agentId();
    const prospectId = await approvedLead(id);
    expect((await markSent(request("POST", "/mark-sent", { prospectId }))).status).toBe(400);
    const store = await (await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 0 }))).json();
    expect(store.prospects[0].campaign.currentStep).toBe(1);
    expect(store.prospects[0].campaign.history[0].markedSentAt).toBeTruthy();
    const double = await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 0 }));
    expect(double.status).toBe(409);
    expect((await (await GET()).json()).prospects[0].campaign.currentStep).toBe(1);
  });

  it("approving twice keeps history, and a stopped or blocklisted lead is not approved", async () => {
    const id = await agentId();
    const prospectId = await approvedLead(id);
    await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 0 }));
    const again = await (await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "approve" }))).json();
    expect(again.prospects[0].campaign.history).toHaveLength(1);
    await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "stop" }));
    const refused = await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "approve" }));
    expect(refused.status).toBe(409);
    await PATCH(request("PATCH", "", { add: ["jane@northwind.com"] }));
    const blocked = await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "approve" }));
    expect((await blocked.json()).error).toMatch(/asked not to be contacted/);
    expect((await draft(request("POST", "/draft", { prospectId }))).status).toBe(409);
  });

  it("imports CSV, reports skipped rows and dedupes on a second import", async () => {
    const id = await agentId();
    const csv = "name,email,signalType,signalNote\nAda,ada@x.com,buying-event,raised\n,bad@x.com,,\n";
    const first = await (await importCsv(request("POST", "/import", { agentId: id, csv }))).json();
    expect(first).toMatchObject({ added: 1, merged: 0, capped: 0 });
    expect(first.skipped).toHaveLength(1);
    const second = await (await importCsv(request("POST", "/import", { agentId: id, csv }))).json();
    expect(second).toMatchObject({ added: 0, merged: 1 });
    expect(second.prospects).toHaveLength(1);
  });

  it("stops the campaign and blocklists on an unsubscribe reply", async () => {
    const id = await agentId();
    const prospectId = await approvedLead(id);
    const result = await (await reply(request("POST", "/reply", { prospectId, text: "Please unsubscribe me" }))).json();
    expect(result.reply.class).toBe("unsubscribe");
    expect(result.prospects[0].status).toBe("stopped");
    expect(result.blocklist).toContain("jane@northwind.com");
  });

  it("exposes only booleans for CRM status and refuses push-all without confirm", async () => {
    expect(Object.values(await (await crmStatus()).json()).every((value) => typeof value === "boolean")).toBe(true);
    expect((await crmPush(request("POST", "/crm", { target: "hubspot", all: true }))).status).toBe(400);
    expect((await crmPush(request("POST", "/crm", { target: "salesforce" }))).status).toBe(400);
  });

  it("pushes only approved or won leads, never returns the token and records a note hash", async () => {
    const TOKEN = "super-secret-hubspot-token";
    vi.stubEnv("HUBSPOT_PRIVATE_APP_TOKEN", TOKEN);
    const fetchMock = vi.fn(async (url: string) =>
      new Response(JSON.stringify(String(url).endsWith("/upsert") ? { results: [{ id: "77", properties: { email: "jane@northwind.com" } }] } : { id: "n" }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const id = await agentId();
      const prospectId = await approvedLead(id);
      const pending = await addProspect(request("POST", "/prospects", { agentId: id, prospect: { facts: { name: "Pending", email: "p@x.com" } } }));
      const pendingId = (await pending.json()).prospects.find((entry: { facts: { name: string } }) => entry.facts.name === "Pending").id;
      expect((await crmPush(request("POST", "/crm", { target: "hubspot", prospectIds: [pendingId] }))).status).toBe(400);
      const response = await crmPush(request("POST", "/crm", { target: "hubspot", prospectIds: [prospectId] }));
      const text = await response.text();
      expect(response.status).toBe(200);
      expect(text).not.toContain(TOKEN);
      const body = JSON.parse(text);
      expect(body.prospects.find((entry: { id: string }) => entry.id === prospectId).crm.hubspot).toMatchObject({ id: "77" });
      const calls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(calls[0]).toBe("https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert");
      expect(calls.some((url) => url.endsWith("/notes"))).toBe(true);
      const before = fetchMock.mock.calls.length;
      await crmPush(request("POST", "/crm", { target: "hubspot", prospectIds: [prospectId] }));
      expect(fetchMock.mock.calls.slice(before).filter(([url]) => String(url).endsWith("/notes"))).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("refuses an import row with a malformed signal date", async () => {
    const id = await agentId();
    const result = await (await importCsv(request("POST", "/import", { agentId: id, csv: "name,signalType,signalAt\nAda,buying-event,soon" }))).json();
    expect(result.skipped).toHaveLength(1);
    expect(result.added).toBe(0);
  });

  it("gives every drafted lead its own problem chain, and keeps a hand edit", async () => {
    const id = await agentId();
    const prospectId = await approvedLead(id);
    const drafted = await (await draft(request("POST", "/draft", { prospectId }))).json();
    const lead = drafted.prospects.find((entry: { id: string }) => entry.id === prospectId);
    expect(lead.problemChain.links.length).toBeGreaterThanOrEqual(2);
    const links = [{ problem: "Bids missed", fix: "Tender sample" }, { problem: "Fees in spreadsheets", fix: "Dashboard" }];
    const edited = await (await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "edit", patch: { problemChain: { links } } }))).json();
    expect(edited.prospects.find((entry: { id: string }) => entry.id === prospectId).problemChain).toMatchObject({ links, source: "manual" });
    await draft(request("POST", "/draft", { prospectId }));
    const after = (await (await GET()).json()).prospects.find((entry: { id: string }) => entry.id === prospectId);
    expect(after.problemChain.source).toBe("manual");
    const proposed = await (await proposeChain(request("POST", "/chain", { prospectId }))).json();
    expect(proposed.problemChain.source).toBe("template");
    expect((await proposeChain(request("POST", "/chain", { prospectId: "nope" }))).status).toBe(404);
  });

  it("holds a message that promises the lead sample until the lead has one, then builds it from public tenders", async () => {
    const tendersCsv = "title-titre-eng,tenderClosingDate-appelOffresDateCloture,tenderStatus-appelOffresStatut-eng,regionsOfOpportunity-regionAppelOffres-eng,procurementCategory-categorieApprovisionnement\nRoof replacement,2099-01-01,Open,Ontario,*CNST";
    const fetchMock = vi.fn(async () => new Response(tendersCsv, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const id = await agentId({ offer: BUILDING_DESIGN_PRESET.offer, pitch: BUILDING_DESIGN_PRESET.pitch, campaign: BUILDING_DESIGN_PRESET.campaign });
    const prospectId = await approvedLead(id, { location: "" });
    expect((await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 0 }))).status).toBe(200);
    const refused = await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 1 }));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/lead sample/);
    const empty = await (await buildSample(request("POST", "/sample", { prospectId }))).json();
    expect(empty.leadSample.items).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    await patchProspect(request("PATCH", "/prospects", { id: prospectId, action: "edit", patch: { facts: { location: "London, Ontario" } } }));
    const built = await (await buildSample(request("POST", "/sample", { prospectId }))).json();
    expect(built.leadSample.items.map((item: { title: string }) => item.title)).toEqual(["Roof replacement"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await markSent(request("POST", "/mark-sent", { prospectId, expectedStep: 1 }))).status).toBe(200);
    expect((await buildSample(request("POST", "/sample", { prospectId: "nope" }))).status).toBe(404);
  });
});
