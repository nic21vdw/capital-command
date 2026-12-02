import { describe, expect, it, vi } from "vitest";
import { crmStatus, hubspotUpsertRequest, pipedriveCreateRequest, pushToCrm, pushToHubspot, pushToPipedrive } from "@/lib/prospecting/crm";
import { makeFacts, makeProspect } from "@/lib/prospecting/testkit";

const lead = (id = "p1", email = "Jane@Northwind.com") => makeProspect({ id, facts: makeFacts({ email }) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const TOKEN = "secret-token-123";

describe("crmStatus", () => {
  it("exposes only booleans", () => {
    expect(crmStatus({ HUBSPOT_PRIVATE_APP_TOKEN: TOKEN } as never)).toEqual({ hubspot: true, pipedrive: false });
  });
});

describe("HubSpot", () => {
  it("builds a batch upsert keyed on email with a bearer header", () => {
    const { url, init } = hubspotUpsertRequest([lead()], TOKEN);
    expect(url).toBe("https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(String(init.body));
    expect(body.inputs[0]).toMatchObject({ idProperty: "email", id: "jane@northwind.com", properties: { firstname: "Jane", lastname: "Doe", jobtitle: "Operations Manager", hs_lead_status: "NEW" } });
  });
  it("upserts then adds an associated note, and skips a lead with no email", async () => {
    const calls: { url: string; body: { associations: unknown[]; properties: { hs_note_body: string; hs_timestamp: string } } }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return url.endsWith("/upsert") ? json({ results: [{ id: "501", properties: { email: "jane@northwind.com" } }] }) : json({ id: "n1" });
    });
    const outcomes = await pushToHubspot([lead(), lead("p2", "")], TOKEN, fetchImpl);
    expect(outcomes[0]).toEqual({ prospectId: "p1", id: "501" });
    expect(outcomes[1].error).toMatch(/email/);
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe("https://api.hubapi.com/crm/v3/objects/notes");
    expect(calls[1].body.associations[0]).toEqual({ to: { id: "501" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] });
    expect(calls[1].body.properties.hs_note_body).toContain("score");
    expect(calls[1].body.properties.hs_timestamp).toBeTruthy();
  });
  it("sends at most 100 contacts per upsert request", async () => {
    const leads = Array.from({ length: 150 }, (_, index) => lead(`p${index}`, `u${index}@x.com`));
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/upsert")) return json({ id: "n" });
      const inputs = JSON.parse(String(init?.body)).inputs as { id: string }[];
      return json({ results: inputs.map((input, index) => ({ id: String(index), properties: { email: input.id } })) });
    });
    await pushToHubspot(leads, TOKEN, fetchImpl);
    const upserts = fetchImpl.mock.calls.filter(([url]) => url.endsWith("/upsert"));
    expect(upserts).toHaveLength(2);
    expect(JSON.parse(String(upserts[0][1]?.body)).inputs).toHaveLength(100);
  });
  it("reports a 401 as a rejected token without leaking it", async () => {
    const [outcome] = await pushToHubspot([lead()], TOKEN, async () => json({}, 401));
    expect(outcome.error).toBe("HubSpot token rejected.");
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });
});

describe("Pipedrive", () => {
  it("authenticates with the x-api-token header and never puts the token in a URL", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers as Record<string, string> });
      if (url.includes("/persons/search")) return json({ data: { items: [] } });
      if (url.endsWith("/api/v2/persons")) return json({ data: { id: 77 } });
      return json({ data: { id: 1 } });
    });
    const outcome = await pushToPipedrive(lead(), TOKEN, fetchImpl);
    expect(outcome).toEqual({ prospectId: "p1", id: "77" });
    expect(seen.map((call) => call.url.split("?")[0])).toEqual([
      "https://api.pipedrive.com/v1/persons/search",
      "https://api.pipedrive.com/api/v2/persons",
      "https://api.pipedrive.com/v1/notes"
    ]);
    for (const call of seen) {
      expect(call.headers["x-api-token"]).toBe(TOKEN);
      expect(call.url).not.toContain(TOKEN);
      expect(call.url).not.toContain("api_token");
    }
  });
  it("reuses a person that already exists", async () => {
    const fetchImpl = vi.fn(async (url: string) => (url.includes("/persons/search") ? json({ data: { items: [{ item: { id: 9 } }] } }) : json({ data: { id: 1 } })));
    const outcome = await pushToPipedrive(lead(), TOKEN, fetchImpl);
    expect(outcome.id).toBe("9");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("creates a person with v2 emails", () => {
    const body = JSON.parse(String(pipedriveCreateRequest(lead(), TOKEN).init.body));
    expect(body).toEqual({ name: "Jane Doe", emails: [{ value: "jane@northwind.com", primary: true, label: "work" }] });
  });
  it("surfaces 401 as token rejected", async () => {
    const outcome = await pushToPipedrive(lead(), TOKEN, async () => json({}, 401));
    expect(outcome.error).toBe("Pipedrive token rejected.");
  });
});

describe("pushToCrm", () => {
  it("says when a CRM is not configured without calling out", async () => {
    const fetchImpl = vi.fn();
    const out = await pushToCrm("pipedrive", [lead()], { hubspot: "", pipedrive: "" }, fetchImpl);
    expect(out[0].error).toMatch(/not configured/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
