import { describe, expect, it, vi } from "vitest";
import { assertPublicHttpUrl, extraLinks, fetchSiteText, htmlToText, isPrivateHost, learnBusiness, type SiteText } from "@/lib/prospecting/learn";

const page = (body: string, head = "<title>Acme | Back office AI</title><meta name=\"description\" content=\"We automate.\">") => `<html><head>${head}</head><body>${body}</body></html>`;
const respond = (html: string, init: ResponseInit = {}) => new Response(html, { status: 200, ...init });

describe("address guard", () => {
  it("refuses other schemes and local or private hosts", () => {
    for (const host of ["localhost", "app.local", "127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.0.1", "169.254.1.1", "::1", "[fd00::1]", "::ffff:10.0.0.1"]) expect(isPrivateHost(host)).toBe(true);
    expect(isPrivateHost("example.com")).toBe(false);
    expect(isPrivateHost("172.32.0.1")).toBe(false);
    expect(() => assertPublicHttpUrl("file:///etc/passwd")).toThrow();
    expect(() => assertPublicHttpUrl("http://localhost:3000")).toThrow();
    expect(assertPublicHttpUrl("example.com").protocol).toBe("https:");
  });
});

describe("html", () => {
  it("strips scripts, styles and tags", () => {
    expect(htmlToText("<style>x{}</style><p>Hello &amp; <b>world</b></p><script>bad()</script>")).toBe("Hello & world");
  });
  it("picks same-origin about/services/pricing links only, up to three", () => {
    const html = '<a href="/about">a</a><a href="/services">s</a><a href="https://other.com/about">o</a><a href="/blog">b</a><a href="/pricing">p</a><a href="/customers">c</a>';
    expect(extraLinks(html, new URL("https://acme.com/"))).toEqual(["https://acme.com/about", "https://acme.com/services", "https://acme.com/pricing"]);
  });
});

describe("fetchSiteText", () => {
  it("reads the homepage plus matching pages with no network", async () => {
    const fetchImpl = vi.fn(async (url: string) => respond(url.endsWith("/about") ? page("<p>We are a team of ten.</p>") : page('<h1>Welcome</h1><a href="/about">About</a>')));
    const site = await fetchSiteText("https://acme.com", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(site.title).toBe("Acme | Back office AI");
    expect(site.description).toBe("We automate.");
    expect(site.text).toContain("team of ten");
  });
  it("re-checks redirects and refuses one into a private address", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } }));
    await expect(fetchSiteText("https://acme.com", fetchImpl)).rejects.toThrow(/private/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("stops reading a page at 400 KB", async () => {
    const huge = `<p>${"a".repeat(600 * 1024)}</p>`;
    const site = await fetchSiteText("https://acme.com", async () => respond(huge));
    expect(site.text.length).toBeLessThanOrEqual(14_000);
  });
  it("reports an HTTP error", async () => {
    await expect(fetchSiteText("https://acme.com", async () => respond("no", { status: 500 }))).rejects.toThrow(/500/);
  });
});

describe("learnBusiness", () => {
  const site: SiteText = { url: "https://acme.com/", title: "Acme | Back office AI", description: "We automate.", text: "stuff" };
  it("validates the model's JSON and clips list lengths", async () => {
    const reply = JSON.stringify({ businessName: "Acme", oneLiner: "One", icp: { roles: Array.from({ length: 40 }, (_, i) => `r${i}`), excludeServiceProviders: true }, competitors: ["Zap"] });
    const learned = await learnBusiness(site, { runAi: async () => ({ text: `Here:\n${reply}`, refused: false }) });
    expect(learned.draftedBy).toBe("ai");
    expect(learned.icp.roles).toHaveLength(12);
    expect(learned.icp.excludeServiceProviders).toBe(true);
    expect(learned.competitors).toEqual(["Zap"]);
  });
  it("falls back to a heuristic draft when the model is silent or invalid", async () => {
    for (const result of [null, { text: "not json", refused: false }, { text: "{}", refused: true }]) {
      const learned = await learnBusiness(site, { runAi: async () => result });
      expect(learned).toMatchObject({ draftedBy: "heuristic", businessName: "Acme", oneLiner: "We automate." });
    }
  });
});
