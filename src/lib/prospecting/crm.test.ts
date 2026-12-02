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
    expect(body.inputs[0]).toMatchObject({ idProperty: "email", id: "jane@northwind.com", properties: { firstname: "Jane", lastname: "Doe", jobtitle: "Operations Manager", company: "Northwind" } });
    expect(body.inputs[0].properties).not.toHaveProperty("hs_lead_status");
    expect(body.inputs[0].properties).not.toHaveProperty("website");
  });
  it("upserts then adds an associated note, and skips a lead with no email", async () => {
    const calls: { url: string; body: { associations: unknown[]; properties: { hs_note_body: string; hs_timestamp: string } } }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return url.endsWith("/upsert") ? json({ results: [{ id: "501", properties: { email: "jane@northwind.com" } }] }) : json({ id: "n1" });
    });
    const outcomes = await pushToHubspot([lead(), lead("p2", "")], TOKEN, fetchImpl);
    expect(outcomes[0]).toMatchObject({ prospectId: "p1", id: "501" });
    expect(outcomes[0].error).toBeUndefined();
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
  it("dedupes by email, matches results by email only and reports a 207 partial response per lead", async () => {
    const upserts: { id: string }[][] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/upsert")) {
        upserts.push(JSON.parse(String(init?.body)).inputs);
        return json({ status: "COMPLETE", results: [{ id: "2", properties: { email: "b@x.com" } }], errors: [{ message: "Invalid email", context: { ids: ["a@x.com"] } }] }, 207);
      }
      return json({ id: "n" });
    });
    const outcomes = await pushToHubspot([lead("p1", "A@x.com"), lead("p2", "b@x.com"), lead("p3", "a@x.com")], TOKEN, fetchImpl);
    expect(upserts[0].map((input) => input.id)).toEqual(["a@x.com", "b@x.com"]);
    expect(outcomes[0].error).toMatch(/Invalid email/);
    expect(outcomes[2].error).toMatch(/Invalid email/);
    expect(outcomes[1]).toMatchObject({ id: "2" });
    expect(outcomes[1].error).toBeUndefined();
  });
  it("does not fall back to result order when the email is missing from the results", async () => {
    const fetchImpl = vi.fn(async () => json({ results: [{ id: "9", properties: { email: "other@x.com" } }] }));
    const [outcome] = await pushToHubspot([lead()], TOKEN, fetchImpl);
    expect(outcome.error).toMatch(/did not return a contact/);
  });
  it("does not add a second note when the same score and signals were already pushed", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      return url.endsWith("/upsert") ? json({ results: [{ id: "5", properties: { email: "jane@northwind.com" } }] }) : json({ id: "n" });
    });
    const first = await pushToHubspot([lead()], TOKEN, fetchImpl);
    expect(calls.filter((url) => url.endsWith("/notes"))).toHaveLength(1);
    const again = await pushToCrm("hubspot", [makeProspect({ id: "p1", facts: makeFacts({ email: "Jane@Northwind.com" }), crm: { hubspot: { id: "5", pushedAt: "x", noteHash: first[0].noteHash } } })], { hubspot: TOKEN, pipedrive: "" }, fetchImpl);
    expect(calls.filter((url) => url.endsWith("/notes"))).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: "5", noteHash: first[0].noteHash });
  });
  it("maps 403 to a missing scope", async () => {
    const [outcome] = await pushToHubspot([lead()], TOKEN, async () => json({}, 403));
    expect(outcome.error).toBe("HubSpot token is missing a required scope.");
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
    expect(outcome).toMatchObject({ prospectId: "p1", id: "77" });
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
