import { describe, expect, it, vi } from "vitest";
import { assertPublicHttpUrl, assertResolvesPublic, extraLinks, fetchSiteText, htmlToText, isPrivateHost, learnBusiness, type SiteText } from "@/lib/prospecting/learn";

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

const PUBLIC_LOOKUP = async () => [{ address: "93.184.216.34" }];

describe("mapped and translated IPv6", () => {
  it.each(["[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:a9fe:a9fe]", "[::ffff:169.254.169.254]", "[64:ff9b::7f00:1]", "[64:ff9b::10.0.0.1]", "[::ffff:0:7f00:1]", "[::]", "[fe80::1]", "[fc00::1]", "[fd12::1]"])("refuses %s as a URL", (host) => {
    expect(() => assertPublicHttpUrl(`http://${host}/`)).toThrow();
  });
  it("allows a public mapped address", () => {
    expect(() => assertPublicHttpUrl("http://[::ffff:5db8:d822]/")).not.toThrow();
  });
  it.each(["http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/latest/meta-data"])("refuses a redirect Location of %s", async (location) => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location } }));
    await expect(fetchSiteText("https://acme.com", fetchImpl, PUBLIC_LOOKUP)).rejects.toThrow(/private/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("DNS check", () => {
  it("refuses a hostname that resolves to a private address, even among public ones", async () => {
    await expect(assertResolvesPublic("foo.127.0.0.1.nip.io", async () => [{ address: "93.184.216.34" }, { address: "127.0.0.1" }])).rejects.toThrow(/private/);
    await expect(assertResolvesPublic("x.example", async () => [{ address: "::ffff:7f00:1" }])).rejects.toThrow(/private/);
    await expect(assertResolvesPublic("x.example", PUBLIC_LOOKUP)).resolves.toBeUndefined();
  });
  it("never connects to a hostname that resolves to 127.0.0.1", async () => {
    const fetchImpl = vi.fn();
    await expect(fetchSiteText("https://evil.example", fetchImpl, async () => [{ address: "127.0.0.1" }])).rejects.toThrow(/private/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("re-resolves on a redirect hop", async () => {
    const lookup = vi.fn(async (host: string) => [{ address: host === "inner.example" ? "10.0.0.5" : "93.184.216.34" }]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://inner.example/" } }));
    await expect(fetchSiteText("https://acme.com", fetchImpl, lookup)).rejects.toThrow(/private/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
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
    const site = await fetchSiteText("https://acme.com", fetchImpl, PUBLIC_LOOKUP);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(site.title).toBe("Acme | Back office AI");
    expect(site.description).toBe("We automate.");
    expect(site.text).toContain("team of ten");
  });
  it("re-checks redirects and refuses one into a private address", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } }));
    await expect(fetchSiteText("https://acme.com", fetchImpl, PUBLIC_LOOKUP)).rejects.toThrow(/private/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("stops reading a page at 400 KB", async () => {
    const huge = `<p>${"a".repeat(600 * 1024)}</p>`;
    const site = await fetchSiteText("https://acme.com", async () => respond(huge), PUBLIC_LOOKUP);
    expect(site.text.length).toBeLessThanOrEqual(14_000);
  });
  it("reports an HTTP error", async () => {
    await expect(fetchSiteText("https://acme.com", async () => respond("no", { status: 500 }), PUBLIC_LOOKUP)).rejects.toThrow(/500/);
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
