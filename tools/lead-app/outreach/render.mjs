export const MODES = {
  architect: { label: "Architect", title: (d) => `Selected Work for ${d.inputs?.sector || "[Sector]"}` },
  gc: { label: "General contractor", title: () => "One Opportunity + Bid Readiness Brief" }
};

export const EXPORT_BLOCK = /VB&S|\bvbs\b|clause\s*3\.2|\bNic\b|\bEIT\b|P\.?\s?Eng\b|Engineer-in-Training|\blawyer\b|internal only|fit note/i;
export const QUIET_LINE = {
  architect: "Prepared by CoLateral from public sources. A free walkthrough of how these picks and this sheet are made is available at colateralai.com.",
  gc: "Prepared by CoLateral from public sources and the official posting. A free walkthrough of how these picks and this brief are made is available at colateralai.com."
};

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const str = (v) => String(v ?? "").trim();
export const httpsUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(str(u)) ? str(u) : "");
const list = (v) => (Array.isArray(v) ? v : []);
const MISSING = { architect: "Not stated in the public record", gc: "Not stated in the posting" };
let missingText = MISSING.architect;

export function parseRows(text, keys) {
  return String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const cells = line.split("|").map((c) => c.trim());
    return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? ""]));
  });
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
function isoFrom(text) {
  const m = str(text).match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})/i);
  return m ? `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
}

function prettyDate(iso) {
  const m = str(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return str(iso);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function validateDoc(doc) {
  const problems = [];
  const mode = doc?.mode;
  if (!MODES[mode]) return ["Pick a mode: architect or gc."];
  const i = doc.inputs || {};
  if (!str(i.firmName)) problems.push("Add the firm's name.");
  if (str(i.firmUrl) && !httpsUrl(i.firmUrl)) problems.push("The firm URL must start with https://.");
  if (!str(i.sector)) problems.push(mode === "architect" ? "Add the sector the sheet is for." : "Add the firm's trade or sector.");
  if (mode === "architect") {
    const projects = list(doc.projects);
    if (projects.length !== 3) problems.push("Use exactly three completed projects.");
    projects.forEach((p, n) => {
      const at = `Project ${n + 1}`;
      if (!str(p.name)) problems.push(`${at}: add the project name.`);
      if (!str(p.role)) problems.push(`${at}: add the firm's role.`);
      if (!str(p.proof)) problems.push(`${at}: add one concrete proof point.`);
      const cites = list(p.citations).filter((c) => httpsUrl(c.url));
      if (!cites.length) problems.push(`${at}: add at least one https citation.`);
      if (list(p.citations).some((c) => str(c.url) && !httpsUrl(c.url))) problems.push(`${at}: every citation must be an https link.`);
      if (str(p.client) && !httpsUrl(p.clientSource)) problems.push(`${at}: a client name needs the public page that names it.`);
      if (str(p.image?.url) && !(p.image.permission === true && httpsUrl(p.image.url))) problems.push(`${at}: use a placeholder unless the image is permission-cleared with an https link.`);
    });
    if (str(doc.focus?.url) && !httpsUrl(doc.focus.url)) problems.push("The focus link must be an https link.");
  } else {
    const o = doc.opportunity || {};
    if (!str(o.title)) problems.push("Add the opportunity title.");
    if (!httpsUrl(o.sourceUrl)) problems.push("Add the official source link (https).");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(o.checked))) problems.push("Add the date the posting was checked (YYYY-MM-DD).");
    if (!list(doc.addenda).length && !str(doc.addendaNote)) problems.push("Check 1: list the drawings and addenda, or say none were issued.");
    if (!list(doc.gates).length) problems.push("Check 2: list the gates (site visit, prequalification, bonding).");
    if (!list(doc.confirm).length) problems.push("Check 3: list what to confirm before deciding to bid.");
    if (doc.reference?.include && !str(doc.reference.reason)) problems.push("Only add a reference if the package asks for it or it clearly helps: say why.");
    if (doc.reference?.include && str(doc.reference.url) && !httpsUrl(doc.reference.url)) problems.push("The reference source must be an https link.");
    if (doc.reference?.include && httpsUrl(doc.reference.url) && !/^\d{4}-\d{2}-\d{2}$/.test(str(doc.reference.checked))) problems.push("Add the date you checked the reference source (YYYY-MM-DD).");
    for (const row of [...list(doc.addenda), ...list(doc.gates), ...list(doc.confirm)]) if (str(row.url) && !httpsUrl(row.url)) problems.push(`Every citation must be an https link: ${row.url}`);
    if (/\b(?:bid|our|tender)\s+price\b|\bpric(?:e|es|ed|ing)\b[^.]{0,40}\$\s?\d|\$\s?\d[\d,.]*\s*(?:k|m)?\s*(?:bid|price)\b/i.test(JSON.stringify([doc.fit, doc.confirm, doc.reference, doc.opportunity?.summary, doc.addenda, doc.addendaNote, doc.gates]))) problems.push("Leave bid pricing out of the brief.");
  }
  problems.push(...validateLeads(doc));
  if (doc.approved !== true) problems.push("Tick approved once every fact has been checked.");
  return problems;
}

function mark(value, status) {
  const v = str(value);
  if (!v) return `<span class="miss">${missingText}</span>`;
  return esc(v) + (status === "unverified" ? ' <span class="tbc">to confirm</span>' : "");
}
const cite = (c, n) => (httpsUrl(c.url) ? `<a href="${esc(httpsUrl(c.url))}" target="_blank" rel="noopener">[${n}]</a>` : "");

function sourcesBlock(sources) {
  if (!sources.length) return "";
  return `<section class="sources" id="sources"><h3>Sources</h3><ol>${sources.map((s) => `<li>${esc(s.label || s.url)}${s.checked ? `, checked ${esc(prettyDate(s.checked))}` : ""}. <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a></li>`).join("")}</ol></section>`;
}

function collect() {
  const sources = [];
  const add = (label, url, checked) => {
    const u = httpsUrl(url);
    if (!u) return "";
    let n = sources.findIndex((s) => s.url === u) + 1;
    if (!n) { sources.push({ label, url: u, checked }); n = sources.length; }
    return cite({ url: u }, n);
  };
  return { sources, add };
}

function architectBody(doc, c) {
  const i = doc.inputs || {};
  const { add } = c;
  const focus = str(doc.focus?.text) && httpsUrl(doc.focus?.url) ? `<p class="focus"><b>Prepared with this pursuit in mind:</b> ${esc(doc.focus.text)} ${add("Pursuit source", doc.focus.url, doc.focus.checked)}</p>` : "";
  const projects = list(doc.projects).map((p, n) => {
    const s = p.status || {};
    const marks = list(p.citations).map((c) => add(c.label || p.name, c.url, c.checked)).join(" ");
    const img = p.image?.permission === true && httpsUrl(p.image.url)
      ? `<figure><img src="${esc(httpsUrl(p.image.url))}" alt="${esc(p.name)}">${str(p.image.credit) ? `<figcaption>${esc(p.image.credit)}</figcaption>` : ""}</figure>`
      : doc.placeholders === false ? "" : `<div class="ph" role="img" aria-label="Image placeholder">Image placeholder: add a permission-cleared photo of ${esc(p.name || "this project")}</div>`;
    const clientCite = list(p.citations).find((c) => httpsUrl(c.url) && httpsUrl(c.url) === httpsUrl(p.clientSource));
    const client = str(p.client) && httpsUrl(p.clientSource) ? `${esc(p.client)} ${add(clientCite?.label || "Page naming the client", p.clientSource, clientCite?.checked)}` : "";
    return `<article class="proj${img ? "" : " noimg"}">${img}<div class="pbody"><div class="pnum">${String(n + 1).padStart(2, "0")}</div><h2>${esc(p.name)}</h2>
<p class="pmeta">${[client, esc(p.location), esc(p.year)].filter(Boolean).join(" · ")}</p>
<dl><div><dt>Firm role</dt><dd>${mark(p.role, s.role)}</dd></div><div><dt>Scope</dt><dd>${mark(p.scope, s.scope)}</dd></div><div class="proof"><dt>Proof point</dt><dd>${mark(p.proof, s.proof)}</dd></div></dl>
<p class="cites">Sources ${marks}</p></div></article>`;
  }).join("");
  return { kicker: `${esc(i.firmName)}${str(i.geography) ? ` · ${esc(i.geography)}` : ""}`, lede: `${str(doc.intro) ? `<p class="lede">${esc(doc.intro)}</p>` : ""}${focus}`, main: `<section class="projects">${projects}</section>` };
}

function gcBody(doc, c) {
  const i = doc.inputs || {};
  const o = doc.opportunity || {};
  const { add } = c;
  const postLabel = `Official posting${str(o.reference) ? `, ${str(o.reference)}` : ""}`;
  const label = (url, what) => (httpsUrl(url) && httpsUrl(url) === httpsUrl(o.sourceUrl) ? postLabel : `Package document: ${what}`);
  const main = add(postLabel, o.sourceUrl, o.checked);
  const fact = (label, value, status) => `<div><dt>${label}</dt><dd>${mark(value, status)}</dd></div>`;
  const s = o.status || {};
  const addenda = list(doc.addenda).length
    ? `<table><thead><tr><th>Document</th><th>Issued</th><th>What changed</th><th>Trades affected</th></tr></thead><tbody>${list(doc.addenda).map((r) => `<tr><td>${mark(r.doc)} ${add(r.doc, r.url, o.checked)}</td><td data-h="Issued">${mark(r.date)}</td><td data-h="What changed">${mark(r.change, /confirm/i.test(str(r.status)) ? "unverified" : "")}</td><td data-h="Trades">${mark(r.trades)}</td></tr>`).join("")}</tbody></table>`
    : "";
  const gateList = list(doc.gates);
  const gates = `<ul class="gates">${gateList.map((g, k) => `<li><label class="gcheck"><input type="checkbox" data-gate="${k}"><span><b>${esc(g.gate)}</b><span class="g ${/^required$/i.test(str(g.state)) ? "req" : /^not required$/i.test(str(g.state)) ? "no" : "unk"}">${esc(str(g.state) || "Unconfirmed")}</span></span></label><div>${mark(g.detail)} ${add(str(g.source) || label(g.url, g.gate), g.url, o.checked)}</div></li>`).join("")}</ul>`;
  const confirm = `<ol class="confirm">${list(doc.confirm).map((c) => `<li>${esc(c.text)} ${add(label(c.url, "confirm item"), c.url, o.checked)}</li>`).join("")}</ol>`;
  const ref = doc.reference?.include ? `<p class="refline"><b>Reference the package asks for:</b> ${esc(doc.reference.reason)} ${mark(doc.reference.text, doc.reference.status)} ${add(doc.reference.label || "Reference source", doc.reference.url, doc.reference.checked)}</p>` : "";
  const closeIso = isoFrom(o.closes);
  const nDocs = list(doc.addenda).length;
  const nConfirm = list(doc.confirm).length;
  const sec = (n, title, sum, inner, open) => `<details class="check"${open ? " open" : ""}><summary><span class="cnum">${n}</span><span class="ctext"><b>${title}</b><small>${sum}</small></span></summary><div class="cin">${inner}</div></details>`;
  return { kicker: `Prepared for ${esc(i.firmName)}${str(i.sector) ? ` · ${esc(i.sector)}` : ""}${str(i.geography) ? ` · ${esc(i.geography)}` : ""}`, lede: "", main: `<section class="opp"><h2>${esc(o.title)} ${main}</h2>${closeIso ? `<p class="countdown"><span class="pill first" data-close="${closeIso}">Closes ${esc(prettyDate(closeIso))}</span></p>` : ""}<dl class="ofacts">${fact("Owner", o.owner, s.owner)}${fact("Location", o.location, s.location)}${fact("Reference no.", o.reference, s.reference)}${fact("Closes", o.closes, s.closes)}${fact("Delivery", o.delivery, s.delivery)}${fact("Checked", prettyDate(o.checked))}</dl>${str(o.summary) ? `<p>${esc(o.summary)}</p>` : ""}<p class="fit"><b>Scope fit:</b> ${mark(doc.fit?.text, doc.fit?.status)}</p></section>
${sec(1, "Gates before you can bid", `<span data-gates>0 of ${gateList.length}</span> cleared. Tick each one as you clear it.`, gates, true)}
${sec(2, "Drawings and addenda issued", `${nDocs} ${nDocs === 1 ? "document" : "documents"} with the trades they affect`, `${addenda}${str(doc.addendaNote) ? `<p class="why">${esc(doc.addendaNote)}</p>` : ""}`, false)}
${sec(3, "Confirm before you decide to bid", `${nConfirm} ${nConfirm === 1 ? "question" : "questions"}${ref ? ", plus the reference the package asks for" : ""}`, `${confirm}${ref}`, false)}
<p class="limits">This brief does not include bid pricing, quantity takeoff, compliance certification or submission. Read the official posting and every addendum before deciding.</p>`.replace(/<table>/g, '<div class="tablewrap"><table>').replace(/<\/table>/g, "</table></div>") };
}

export const EXPORT_CSS = `
:root{color-scheme:dark;--bg:#0a1628;--glass:rgba(255,255,255,.06);--glass2:rgba(255,255,255,.035);--gl:rgba(255,255,255,.14);--ink:#f1f7ff;--ink2:#d3e3f2;--muted:#9fb6cc;--line:rgba(255,255,255,.12);--blue:#9fd0ff;--blue-hi:#4da6ff;--blue-soft:rgba(77,166,255,.16);--blue-edge:rgba(159,208,255,.35);--gold-ink:#152942;--gold-soft:rgba(255,180,94,.14);--gold-line:rgba(255,196,90,.42);--gold-text:#ffc95c;--note-text:#cdbfff;--note-soft:rgba(170,150,255,.13);--note-line:rgba(170,150,255,.38);--ok:#7ff0a8;--ok-soft:rgba(40,200,110,.14);--hot:#ff9a8a;--hot-soft:rgba(255,120,100,.16);--sans:"Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--head:"Outfit","Inter",ui-sans-serif,system-ui,sans-serif;--r:18px;--shadow:inset 0 1px 0 rgba(255,255,255,.16),0 24px 60px -30px rgba(0,0,0,.7)}
body{margin:0;background:radial-gradient(1100px 640px at 50% -10%,rgba(56,140,255,.16),transparent 64%) no-repeat,var(--bg);color:var(--ink);font:15px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
.bar{border-bottom:1px solid var(--line);background:rgba(12,24,44,.6)}
.bar-in,.sheet{max-width:1180px;margin:0 auto;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));box-sizing:border-box}
.bar-in{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-block:14px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:11px}.brand img{width:34px;height:34px;border-radius:9px;display:block}
.wm{font:800 21px/1 var(--sans);letter-spacing:-.035em;color:#f4f8ff}.wm span{color:var(--blue-hi)}
.by{font-size:12.5px;font-weight:600;color:var(--muted);margin-top:3px}
.for{font-size:12.5px;font-weight:600;color:var(--blue);background:var(--blue-soft);border:1px solid var(--blue-edge);border-radius:999px;padding:5px 12px;min-width:0;overflow-wrap:anywhere}
.sheet{padding-block:30px 44px}
h1,h2,h3{font-family:var(--head);font-weight:700;letter-spacing:-.02em;line-height:1.12;margin:0;text-wrap:balance}
h1{font-size:clamp(32px,5vw,52px)}
.kicker{font-size:13px;font-weight:700;color:var(--blue);margin:0 0 8px}
.lede{color:var(--ink2);max-width:62ch;margin:12px 0 0;font-size:16.5px}
.top{margin-bottom:8px}
.sample{display:inline-block;font-size:12px;font-weight:700;color:var(--note-text);background:var(--note-soft);border:1px solid var(--note-line);border-radius:999px;padding:4px 12px;margin-bottom:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:12px;margin:22px 0 16px}
.tile{background:var(--glass);border:1px solid var(--gl);border-radius:16px;padding:14px 16px;box-shadow:var(--shadow);min-width:0}
.tile b{display:block;font:700 30px/1.05 var(--head);color:#fff;font-variant-numeric:tabular-nums}
.tile span{font-size:12.5px;color:var(--muted);font-weight:600}
.nav{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 20px}
.nav a{font-size:13px;font-weight:600;color:var(--ink2);text-decoration:none;border:1px solid var(--gl);background:var(--glass2);border-radius:999px;padding:6px 13px}
.nav a:first-child{background:var(--blue-soft);border-color:var(--blue-edge);color:var(--blue)}
.leads{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:14px;align-items:start}
.lead{display:flex;flex-direction:column;gap:10px;background:var(--glass);border:1px solid var(--gl);border-radius:var(--r);padding:18px;box-shadow:var(--shadow);min-width:0}
.lead.best{border-color:var(--note-line)}
.lhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lnum{width:30px;height:30px;border-radius:10px;background:var(--blue-soft);border:1px solid var(--blue-edge);color:var(--blue);display:grid;place-items:center;font:700 14px/1 var(--head);flex:none}
.pill{font-size:11.5px;font-weight:700;border-radius:999px;padding:3px 10px;border:1px solid var(--blue-edge);background:var(--blue-soft);color:var(--blue);white-space:nowrap}
.pill.money{border-color:rgba(127,240,168,.3);background:var(--ok-soft);color:var(--ok)}
.pill.first{border-color:var(--note-line);background:var(--note-soft);color:var(--note-text)}
.lead h3{font-size:20px;line-height:1.2}
.pmeta{color:var(--muted);font-size:13.5px;margin:0}
.lead dl{display:grid;gap:8px;margin:0}
.lead dl>div{background:var(--glass2);border:1px solid var(--line);border-radius:12px;padding:10px 12px}
dl{margin:0}dt{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:700}dd{margin:3px 0 0;color:var(--ink2)}dd b{color:#fff}
.mail summary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:center;gap:8px;font-weight:700;font-size:14px;border-radius:12px;padding:11px 14px;border:1px solid var(--blue-edge);background:var(--blue-soft);color:var(--blue)}
.mail summary::-webkit-details-marker{display:none}
.mail summary::after{content:"";width:7px;height:7px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg) translateY(-2px)}
.mail[open] summary::after{transform:rotate(-135deg) translateY(-1px)}
.mail[open] summary{border-bottom-left-radius:0;border-bottom-right-radius:0}
.mailbox{background:rgba(5,12,24,.55);border:1px solid var(--line);border-top:0;border-radius:0 0 12px 12px;padding:14px;font-size:14px;color:var(--ink2)}
.subj{font-weight:700;color:#fff;margin-bottom:8px}.mbody{white-space:pre-wrap;overflow-wrap:anywhere}
a{color:var(--blue)}
.miss{color:var(--muted);font-style:italic}
.tbc{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--note-text);background:var(--note-soft);border:1px solid var(--note-line);border-radius:999px;padding:1px 7px;white-space:nowrap}
.part{margin-top:30px;background:var(--glass2);border:1px solid var(--gl);border-radius:22px;padding:22px;box-shadow:var(--shadow)}
.ptitle{font-size:clamp(24px,3.2vw,32px);margin-bottom:4px}
.focus,.fit{background:var(--blue-soft);border:1px solid var(--blue-edge);border-radius:12px;padding:10px 14px;margin:14px 0 0;color:var(--ink2)}
.focus b,.fit b{color:#fff}
.projects{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:14px;margin-top:16px}
.proj{display:flex;flex-direction:column;gap:12px;background:var(--glass);border:1px solid var(--gl);border-radius:var(--r);padding:14px;min-width:0}
.ph{aspect-ratio:16/9;max-width:100%;border:1.5px dashed rgba(159,208,255,.3);border-radius:12px;display:grid;place-items:center;text-align:center;padding:12px;color:var(--muted);font-size:12.5px;background:repeating-linear-gradient(135deg,rgba(159,208,255,.06) 0 10px,transparent 10px 20px)}
figure{margin:0}figure img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px}figcaption{font-size:11.5px;color:var(--muted);margin-top:4px}
.pbody{min-width:0}.pnum{font:700 12px/1 var(--head);color:var(--blue);letter-spacing:.1em}
.proj h2{font-size:19px;margin-top:4px}.proj .pmeta{margin:4px 0 10px}
.proj dl{display:grid;gap:8px}
.proof dd{color:#fff;font-weight:600}
.cites{font-size:12.5px;color:var(--muted);margin:10px 0 0}
.opp{margin-top:6px}.opp h2{font-size:24px}.ofacts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:10px;margin:14px 0}
.ofacts>div{background:var(--glass);border:1px solid var(--line);border-radius:12px;padding:10px 12px;min-width:0}
.opp>p{color:var(--ink2)}
.check{margin-top:16px;background:var(--glass);border:1px solid var(--gl);border-radius:var(--r);padding:16px;min-width:0}
.check h2{font-size:18px;display:flex;align-items:center;gap:10px;margin-bottom:12px}
.check h2 span{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:9px;background:var(--blue-soft);border:1px solid var(--blue-edge);color:var(--blue);font-size:13px;flex:none}
.why{color:var(--ink2);font-size:14px}
.tablewrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{text-align:left;vertical-align:top;padding:9px 8px;border-bottom:1px solid var(--line);color:var(--ink2)}th{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
@media (max-width:640px){.tablewrap thead{display:none}.tablewrap table,.tablewrap tbody,.tablewrap tr,.tablewrap td{display:block;width:100%}.tablewrap tr{border-bottom:1px solid var(--line);padding:8px 0}.tablewrap td{border:0;padding:2px 0}.tablewrap td[data-h]::before{content:attr(data-h) ": ";font-weight:700;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em}}
.gates{list-style:none;margin:0;padding:0;display:grid;gap:10px}.gates li{background:var(--glass2);border:1px solid var(--line);border-radius:12px;padding:10px 12px}
.gates b{margin-right:8px;color:#fff}.g{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;border-radius:999px;padding:2px 8px}
.g.req{background:var(--hot-soft);color:var(--hot)}.g.no{background:var(--ok-soft);color:var(--ok)}.g.unk{background:var(--note-soft);color:var(--note-text)}
.gates div{margin-top:4px;color:var(--ink2);font-size:14px}
.confirm{padding-left:20px;margin:0;color:var(--ink2)}.confirm li{margin-top:6px}
.limits{margin-top:18px;font-size:12.5px;color:var(--muted)}
.next{margin-top:30px;background:var(--glass);border:1px solid var(--note-line);border-radius:22px;padding:20px 22px;box-shadow:var(--shadow)}.next h2{font-size:22px}
.next ol{list-style:none;counter-reset:s;margin:14px 0 0;padding:0;display:grid;gap:12px}
.next li{counter-increment:s;display:grid;grid-template-columns:30px minmax(0,1fr);gap:12px;align-items:center;color:var(--ink2)}
.next li::before{content:counter(s);width:30px;height:30px;border-radius:10px;display:grid;place-items:center;font:700 14px/1 var(--head);background:var(--blue-soft);border:1px solid var(--blue-edge);color:var(--blue)}
.next li:first-child{color:#fff;font-weight:600}
.sources{margin-top:26px;font-size:12px;color:var(--muted)}.sources h3{font-size:14px;color:var(--ink2);margin-bottom:6px}.sources ol{padding-left:18px;margin:0}.sources li{margin-top:3px;overflow-wrap:anywhere}
.foot{margin-top:16px;font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:4px}
@media (max-width:760px){.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.part{padding:16px}.next{padding:16px}}
.lm [hidden]{display:none!important}
.todo li{display:block;color:inherit;font-weight:400}.todo li::before{content:none!important;display:none!important}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:700 13.5px/1 var(--sans);border-radius:12px;padding:10px 14px;border:1px solid var(--gl);background:var(--glass2);color:var(--ink2);cursor:pointer;text-decoration:none;white-space:nowrap}
.btn.blue{border-color:var(--blue-edge);background:var(--blue-soft);color:var(--blue)}
.btn.gold{background:linear-gradient(180deg,#ffd28f,#ffb45e 55%,#f6a448);color:var(--gold-ink);border-color:#f0a040;box-shadow:0 8px 24px -10px rgba(255,170,80,.6)}
.btn[aria-pressed="true"][data-act="pursue"]{border-color:rgba(127,240,168,.45);background:var(--ok-soft);color:var(--ok)}
.btn:focus-visible,.tabs button:focus-visible,.tile.go:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.acts{display:flex;flex-wrap:wrap;gap:8px}
.acts .btn{flex:1 1 auto}
.hook{margin:0;color:#fff;font-weight:600;font-size:15.5px}
.pill.soft{border-color:var(--gl);background:var(--glass2);color:var(--ink2)}
.pill.warn{border-color:var(--note-line);background:transparent;color:var(--note-text)}
.lead[data-pick="y"]{border-color:rgba(127,240,168,.45)}
.lead[data-pick="n"]{opacity:.55}
.lead[data-pick="n"] .hook,.lead[data-pick="n"] .more,.lead[data-pick="n"] .mailpanel,.lead[data-pick="n"] [data-act="pursue"],.lead[data-pick="n"] [data-act="mail"],.lead[data-pick="n"] .pill:not(.first){display:none}
.more summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--muted)}
.more[open] summary{margin-bottom:8px}
.mailpanel{border:1px solid var(--blue-edge);border-radius:14px;background:rgba(5,12,24,.55);padding:14px;display:flex;flex-direction:column;gap:10px}
.mlabel{margin:0;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:700}
.mailpanel .subj{margin:0}
[data-ph]{background:var(--blue-soft);border-radius:4px;padding:0 3px;color:#fff}
[data-ph].empty{background:var(--note-soft);color:var(--note-text)}
.me{background:var(--glass);border:1px solid var(--gl);border-radius:16px;padding:14px 16px;margin:0 0 12px}
.me:not(.inmail){display:none}
.me.inmail{margin:0;padding:12px;background:var(--glass2)}
.me p{margin:0 0 10px;color:var(--ink2);font-size:14px}.me b{color:#fff}
.mefields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:10px}
.mefields label{display:flex;flex-direction:column;gap:5px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:700;min-width:0}
.mefields input{font:500 15px/1.3 var(--sans);color:#fff;background:rgba(5,12,24,.55);border:1px solid var(--gl);border-radius:10px;padding:9px 11px;min-width:0;text-transform:none;letter-spacing:0}
.mefields input:focus{outline:2px solid var(--blue-edge);outline-offset:1px}
.picked{margin:4px 0 12px;color:var(--muted);font-size:14px}.picked b{color:#fff;font-family:var(--head);font-size:18px}
.tabs{display:flex;gap:6px;margin:4px 0 18px;padding:5px;background:var(--glass2);border:1px solid var(--gl);border-radius:14px;width:max-content;max-width:100%;overflow-x:auto;scroll-margin-top:12px}
.tabs button{font:700 14px/1 var(--sans);color:var(--ink2);background:transparent;border:0;border-radius:10px;padding:10px 16px;cursor:pointer;white-space:nowrap}
.tabs button[aria-selected="true"]{background:var(--blue-soft);color:var(--blue);box-shadow:inset 0 0 0 1px var(--blue-edge)}
.count{display:inline-grid;place-items:center;min-width:18px;height:18px;border-radius:999px;background:var(--note-soft);color:var(--note-text);font-size:11px;margin-left:4px;padding:0 5px}
.count:empty{display:none}
.tile.go{text-align:left;cursor:pointer;font:inherit;color:inherit;border-color:var(--blue-edge)}
.tile.go span{color:var(--blue)}
.aftercopy{margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;background:var(--glass);border:1px solid var(--note-line);border-radius:18px;padding:16px 18px}
.aftercopy b{display:block;color:#fff;font-family:var(--head);font-size:18px}.aftercopy span{color:var(--ink2);font-size:14px}
.ctabar{display:none}
.progress{height:8px;border-radius:999px;background:var(--glass2);border:1px solid var(--line);overflow:hidden;margin:14px 0 6px}
.progress i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--blue-hi),var(--ok))}
.prog{margin:0;font-size:13px;font-weight:600;color:var(--ink2)}
.hint{margin:6px 0 0;font-size:13px;color:var(--muted)}
.todo{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:8px}
.todo label{display:flex;gap:12px;align-items:flex-start;background:var(--glass2);border:1px solid var(--line);border-radius:12px;padding:11px 13px;cursor:pointer;color:var(--ink2)}
.todo input,.gcheck input{width:18px;height:18px;margin:1px 0 0;accent-color:#4da6ff;flex:none}
.todo input:checked+span{text-decoration:line-through;color:var(--muted)}
details.check{padding:0}
details.check>summary{list-style:none;cursor:pointer;display:flex;gap:12px;align-items:center;padding:14px 16px}
details.check>summary::-webkit-details-marker{display:none}
.cnum{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:9px;background:var(--blue-soft);border:1px solid var(--blue-edge);color:var(--blue);font:700 13px/1 var(--head);flex:none}
.ctext{display:flex;flex-direction:column;min-width:0}.ctext b{font-family:var(--head);font-size:17px;color:#fff}.ctext small{color:var(--muted);font-size:13px}
.cin{padding:0 16px 16px}
.gcheck{display:flex;gap:10px;align-items:flex-start;cursor:pointer}
.countdown{margin:10px 0 0}
.refline{margin:12px 0 0;color:var(--ink2);font-size:14px}.refline b{color:#fff}
.attach{margin:16px 0 0;color:var(--muted);font-size:14px}
details.sources summary{cursor:pointer;list-style:none}details.sources summary h3{display:inline}
details.sources[open] summary{margin-bottom:6px}
@media (max-width:760px){.tiles{gap:8px;margin:16px 0 12px}.tile{padding:10px 12px}.tile b{font-size:22px}.tiles>.tile:first-child,.tiles>div.tile:nth-child(4){display:none}.lede{font-size:15px}.sample{font-size:11px}.lm{padding-bottom:calc(76px + env(safe-area-inset-bottom,0px))}.ctabar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:5;align-items:center;justify-content:space-between;gap:10px;padding:10px max(16px,env(safe-area-inset-right,0px)) calc(10px + env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px));background:rgba(10,22,40,.94);border-top:1px solid var(--line)}.ctabar span{color:var(--ink2);font-size:13px;font-weight:600}.bar-in .btn.gold{display:none}.tabs{width:100%}.tabs button{flex:1 1 auto;padding:10px 8px}}
.hero2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,330px);gap:24px;align-items:center;margin-bottom:18px}
.upd{display:inline-flex;align-items:center;gap:8px;margin:0 0 12px;font-size:12.5px;font-weight:600;color:var(--ok);background:var(--ok-soft);border:1px solid rgba(127,240,168,.28);border-radius:999px;padding:4px 11px}
.upd i{width:7px;height:7px;border-radius:50%;background:#4ade80;box-shadow:0 0 0 3px rgba(74,222,128,.18)}
.map{margin:0;background:var(--glass);border:1px solid var(--gl);border-radius:18px;padding:10px 12px 8px;box-shadow:var(--shadow)}
.map svg{display:block;width:100%;height:auto;background-image:radial-gradient(rgba(159,208,255,.12) 1px,transparent 1.2px);background-size:14px 14px;border-radius:10px}
.map .ref{fill:rgba(159,208,255,.45)}.map .reft{fill:var(--muted);font:600 9.5px var(--sans)}
.map .pin circle{fill:var(--blue-hi);stroke:#0a1628;stroke-width:2}.map .pin .halo{fill:rgba(77,166,255,.22);stroke:none}
.map .pin text{fill:#fff;font:800 9.5px var(--sans);text-anchor:middle}
.map figcaption{font-size:11.5px;color:var(--muted);font-weight:600;margin-top:4px;text-align:center}
.rail{display:flex;align-items:stretch;gap:6px;margin:4px 0 18px}
.stage{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center;background:var(--glass);border:1px solid var(--gl);border-radius:16px;padding:9px 6px;box-shadow:var(--shadow);color:var(--muted);font:inherit;cursor:pointer}
@media (min-width:761px){.stage{flex-direction:row;justify-content:center;gap:10px;padding:10px 8px}}
.lb .back{order:20}
.stage[aria-pressed="true"]{background:var(--blue-soft);border-color:var(--blue-hi);color:#fff}
.stage .ico{width:22px;height:22px}
.stage b{font:700 24px/1 var(--head);color:#fff;font-variant-numeric:tabular-nums}
.stage span{font-size:12px;font-weight:700}
.stage.has{border-color:var(--blue-edge);color:var(--blue)}
.stage.s3.has{border-color:rgba(127,240,168,.45);color:var(--ok)}
.arrow{align-self:center;width:10px;height:10px;border-top:2px solid var(--gl);border-right:2px solid var(--gl);transform:rotate(45deg);flex:none}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px;align-items:start}
.lc{background:var(--glass);border:1px solid var(--gl);border-radius:20px;box-shadow:var(--shadow);overflow:hidden;min-width:0}
.lc.best{border-color:var(--blue-edge)}
.lc[data-stage="3"]{border-color:rgba(127,240,168,.5)}
.lc[data-stage="skip"]{opacity:.5}
.lc[data-stage="skip"] .hook,.lc[data-stage="skip"] .tl,.lc[data-stage="skip"] .steps,.lc[data-stage="skip"] .more,.lc[data-stage="skip"] .mailpanel{display:none}
.art{position:relative;height:118px;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,rgba(77,166,255,.35),transparent 60%),linear-gradient(135deg,#123a6b,#0d2342)}
.k-health .art{background:radial-gradient(circle at 30% 20%,rgba(64,220,190,.32),transparent 60%),linear-gradient(135deg,#0f4a52,#0b2a36)}
.k-building .art{background:radial-gradient(circle at 30% 20%,rgba(150,130,255,.32),transparent 60%),linear-gradient(135deg,#2a2a6b,#141a3e)}
.ico{width:18px;height:18px;flex:none}
.ico.big{width:56px;height:56px;color:#fff;opacity:.92;filter:drop-shadow(0 6px 16px rgba(0,0,0,.35))}
.num{position:absolute;left:12px;top:12px;width:28px;height:28px;border-radius:9px;display:grid;place-items:center;font:700 14px/1 var(--head);background:rgba(5,12,24,.45);border:1px solid rgba(255,255,255,.2);color:#fff}
.new{position:absolute;left:46px;top:14px;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#0a1628;background:var(--ok);border-radius:999px;padding:3px 9px}
.bestt{position:absolute;right:12px;top:14px;font-size:11px;font-weight:700;color:#fff;background:rgba(5,12,24,.45);border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:3px 9px}
.amt{position:absolute;right:14px;bottom:10px;font:700 26px/1 var(--head);color:#fff;text-shadow:0 2px 12px rgba(0,0,0,.4)}
.amt.none{font:600 12.5px/1.2 var(--sans);opacity:.85}
.stg{position:absolute;left:12px;bottom:10px;font-size:11.5px;font-weight:700;color:#fff;background:rgba(5,12,24,.5);border:1px solid rgba(255,255,255,.2);border-radius:999px;padding:3px 10px}
.lc[data-stage="3"] .stg{background:var(--ok);color:#0a1628;border-color:transparent}
.me .opt summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--blue);margin-top:8px}
.lb{padding:16px;display:flex;flex-direction:column;gap:10px}
.lb h3{font-size:19px;line-height:1.2}
.lb .hook{margin:0;color:#fff;font-weight:600;font-size:15px}
.tl{margin:2px 0 4px}
.tlbar{position:relative;height:8px;border-radius:999px;background:rgba(255,255,255,.08)}
.tlbar .win{position:absolute;left:0;top:0;bottom:0;width:22%;border-radius:999px;background:linear-gradient(90deg,var(--ok),rgba(127,240,168,.25))}
.tlbar .dot{position:absolute;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:var(--blue-hi);border:2px solid #0a1628;box-shadow:0 0 0 3px rgba(77,166,255,.25)}
.tlx{position:relative;height:18px;margin-top:5px;font-size:11.5px;font-weight:700}
.tlx .act{position:absolute;left:0;color:var(--ok)}
.tlx .act b{color:var(--blue)}
.tlx .ms{position:absolute;transform:translateX(-50%);color:var(--blue);white-space:nowrap}
.tlx .ms.end{transform:translateX(-100%)}
.steps{list-style:none;margin:2px 0 0;padding:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
.steps li{display:flex;flex-direction:column;gap:5px;font-size:11px;font-weight:700;color:var(--muted);min-width:0}
.steps li i{height:5px;border-radius:999px;background:rgba(255,255,255,.1)}
.steps li.on i{background:var(--blue-hi)}
.steps li.cur span{color:#fff}
.lc[data-stage="3"] .steps li.on i{background:var(--ok)}
.btn.big{flex:2 1 auto;padding:12px 16px;font-size:14.5px}
.btn .ico{width:17px;height:17px}
.won{display:inline-flex;align-items:center;gap:8px;font-weight:700;color:var(--ok);flex:2 1 auto}
.back{align-self:flex-start;background:none;border:0;padding:0;color:var(--muted);font:600 12.5px var(--sans);cursor:pointer;text-decoration:underline}
.mini{background:transparent;border:1px solid var(--gl);color:var(--ink2);border-radius:8px;font:600 11.5px var(--sans);padding:3px 8px;cursor:pointer;margin-left:6px;vertical-align:middle}
.mailpanel{position:relative}
.mailpanel .close{display:block;margin:0 0 8px auto}
.mail{display:flex;flex-direction:column;gap:8px}
.due{flex-basis:100%;margin:0;font-size:13px;font-weight:700;color:var(--blue)}.due.now{color:var(--ok)}
.sig summary{cursor:pointer;color:var(--ink2);font-size:14px;font-weight:600}.sig[open] summary{margin-bottom:10px}
.filtnote{margin:-8px 0 12px;font-size:12.5px;color:var(--muted)}.filtnote button{background:none;border:0;color:var(--blue);font:600 12.5px var(--sans);cursor:pointer;text-decoration:underline;padding:0}
@media (max-width:760px){.hero2{grid-template-columns:1fr;gap:12px}.map{display:none}.rail{gap:4px}.stage{padding:9px 2px;border-radius:12px}.stage b{font-size:22px}.stage span{font-size:10.5px}.stage .ico{width:18px;height:18px}.arrow{display:none}.art{height:76px}.ico.big{width:38px;height:38px}.lb{padding:14px;gap:9px}.lb h3{font-size:17px}.lm.mailopen .ctabar{display:none}.hero2 h1{font-size:30px}.hero2 .lede{font-size:14px;margin-top:6px}.upd{margin-bottom:8px}.rail{margin:0 0 12px}.stage .ico{display:none}.tabs{margin-bottom:12px}}
@media print{body{background:#0a1628;-webkit-print-color-adjust:exact;print-color-adjust:exact}.mailbox{display:block}}
`;

const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCA0MCIgd2lkdGg9IjQwIiBoZWlnaHQ9IjQwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIHJ4PSI5IiBmaWxsPSIjZWFmNGZkIi8+PGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMjAgMjApIHNjYWxlKDEuNjUpIHRyYW5zbGF0ZSgtMTYgLTE3KSIgc2hhcGUtcmVuZGVyaW5nPSJjcmlzcEVkZ2VzIj48cGF0aCBmaWxsPSIjNWViMmYyIiBkPSJNOCAxOGgydjFoLTJ6Ii8+PHBhdGggZmlsbD0iIzAwNzhkNCIgZD0iTTYgMTloM3YyaC0zeiIvPjxwYXRoIGZpbGw9IiM1ZWIyZjIiIGQ9Ik02IDE5aDN2MWgtM3oiLz48cGF0aCBmaWxsPSIjMDA3OGQ0IiBkPSJNMjIgMThoMnYxaC0yek0yMyAxOWgzdjJoLTN6Ii8+PHBhdGggZmlsbD0iIzAwNWE5ZSIgZD0iTTIzIDIwaDN2MWgtM3oiLz48cGF0aCBmaWxsPSIjMDA3OGQ0IiBkPSJNNiAxMmgyMHYzaC0yMHpNMTAgMTVoMTJ2OWgtMTJ6TTYgMjRoMjB2MmgtMjB6Ii8+PHBhdGggZmlsbD0iIzVlYjJmMiIgZD0iTTYgMTJoMjB2MWgtMjB6TTEwIDE1aDF2OWgtMXpNNiAyNGgyMHYxaC0yMHoiLz48cGF0aCBmaWxsPSIjMDA1YTllIiBkPSJNMjEgMTVoMXY5aC0xek0yNSAxMmgxdjNoLTF6TTYgMjVoMjB2MWgtMjB6TTExIDI2aDN2MWgtM3pNMTAgMjdoM3YxaC0zek0xOCAyNmgzdjFoLTN6TTE5IDI3aDN2MWgtM3oiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNMTMgNmg2djFoLTZ6TTEyIDdoOHYxaC04ek0xMSA4aDEwdjFoLTEwek0xMSA5aDEwdjFoLTEwek0xMSAxMGgxMHYxaC0xMHoiLz48cGF0aCBmaWxsPSIjYThjNGRlIiBkPSJNMTggNmgxdjFoLTF6TTE5IDdoMXYxaC0xek0yMCA4aDF2M2gtMXoiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNOSAxMWgxNHYxaC0xNHoiLz48cGF0aCBmaWxsPSIjYThjNGRlIiBkPSJNOSAxMmgxNHYxaC0xNHoiLz48cGF0aCBmaWxsPSIjMTAyYTQzIiBkPSJNMTMgMTdoMnYyaC0yek0xNyAxN2gydjJoLTJ6TTEzIDIwaDF2MWgtMXpNMTggMjBoMXYxaC0xek0xNCAyMWg0djFoLTR6Ii8+PC9nPjwvc3ZnPg==";
export const FONT_LINK = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Outfit:wght@600;700&display=swap">';
export const CTA_URL = "https://cal.com/colateral/free-discovery-audit";
export const PROSPECT_JS = "(() => {\n  const root = document.querySelector(\".lm\");\n  if (!root) return;\n  const all = (q, r) => Array.from((r || root).querySelectorAll(q));\n  const key = \"lead-magnet:\" + (root.dataset.key || \"\");\n  let st = {};\n  try { st = JSON.parse(localStorage.getItem(key) || \"{}\") || {}; } catch (e) { st = {}; }\n  [\"me\", \"stage\", \"skip\", \"gate\", \"sent\"].forEach((k) => { if (!st[k] || typeof st[k] !== \"object\") st[k] = {}; });\n  const save = () => { try { localStorage.setItem(key, JSON.stringify(st)); } catch (e) {} };\n  const show = (id) => {\n    all(\"[role=tab]\").forEach((t) => t.setAttribute(\"aria-selected\", String(t.dataset.tab === id)));\n    all(\"[role=tabpanel]\").forEach((p) => { p.hidden = p.id !== \"tab-\" + id; });\n  };\n  all(\"[data-tab]\").forEach((b) => b.addEventListener(\"click\", () => show(b.dataset.tab)));\n  all(\"[data-go]\").forEach((b) => b.addEventListener(\"click\", () => { show(b.dataset.go); const t = root.querySelector(\".tabs\"); if (t) t.scrollIntoView({ behavior: \"smooth\", block: \"start\" }); }));\n  const fill = () => {\n    all(\"[data-ph]\").forEach((s) => { const v = String(st.me[s.dataset.ph] || \"\").trim(); s.textContent = v || s.dataset.def; s.classList.toggle(\"empty\", !v); });\n    const nm = String(st.me.name || \"\").trim(); const tt = String(st.me.title || \"\").trim();\n    all(\"[data-sig]\").forEach((x) => { x.textContent = nm ? \"Signed as \" + nm + (tt ? \", \" + tt : \"\") + \". Edit\" : \"Sign your emails once. Every email fills in.\"; });\n  };\n  let filter = null;\n  const DAY = 864e5;\n  const fmt = (t) => new Date(t).toLocaleDateString(\"en-CA\", { month: \"short\", day: \"numeric\" });\n  all(\"input[data-me]\").forEach((i) => { i.value = st.me[i.dataset.me] || \"\"; i.addEventListener(\"input\", () => { st.me[i.dataset.me] = i.value; save(); fill(); }); });\n  const render = () => {\n    const counts = [0, 0, 0, 0];\n    all(\".lc\").forEach((c) => {\n      const i = c.dataset.i;\n      const skip = !!st.skip[i];\n      const s = Math.max(0, Math.min(3, Number(st.stage[i]) || 0));\n      const tag = skip ? \"skip\" : String(s);\n      c.dataset.stage = tag;\n      if (!skip) counts[s] += 1;\n      all(\"[data-s]\", c).forEach((a) => { a.hidden = a.dataset.s !== tag; });\n      const stg = c.querySelector(\"[data-stg]\");\n      if (stg) stg.textContent = skip ? \"Skipped\" : [\"To pick\", \"To email\", \"Follow up\", \"In talks\"][s];\n      c.hidden = filter !== null && (skip || s !== filter);\n      const due = c.querySelector(\"[data-due]\");\n      if (due) {\n        const sent = Number(st.sent[i]) || 0;\n        const when = sent + 7 * DAY;\n        const now = sent && Date.now() >= when;\n        due.textContent = !sent ? \"Follow up in a week if you have not heard back.\" : now ? \"Follow-up is due. Send it today.\" : \"Follow up on \" + fmt(when) + \" if you have not heard back.\";\n        due.classList.toggle(\"now\", !!now);\n        const fu = c.querySelector(\"[data-do=copyfu]\"); const rp = c.querySelector(\"[data-do=replied]\");\n        if (fu && rp) { fu.className = now ? \"btn blue big\" : \"btn ghost\"; rp.className = now ? \"btn ghost\" : \"btn blue big\"; }\n      }\n      const back = c.querySelector(\"[data-do=back]\");\n      if (back) back.hidden = skip || s === 0;\n    });\n    all(\"[data-count]\").forEach((b) => { b.textContent = String(counts[Number(b.dataset.count)]); });\n    all(\".stage\").forEach((el, k) => { el.classList.toggle(\"has\", counts[k] > 0); el.setAttribute(\"aria-pressed\", String(filter === k)); });\n    const fn = root.querySelector(\"[data-filtnote]\"); if (fn) fn.hidden = filter === null;\n    const after = root.querySelector(\".aftercopy\");\n    if (after) after.hidden = counts[2] + counts[3] === 0;\n  };\n  const flash = (b, t) => { const o = b.innerHTML; b.textContent = t; setTimeout(() => { b.innerHTML = o; }, 2200); };\n  const copyNode = (node, b, ok) => {\n    const text = node.textContent;\n    const done = (good) => {\n      if (!good) { const r = document.createRange(); r.selectNodeContents(node); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }\n      flash(b, good ? \"Copied\" : \"Selected, press Ctrl+C\");\n      if (good && ok) ok();\n    };\n    try { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); } catch (e) { done(false); }\n  };\n  const openMail = (c, which) => {\n    const p = c.querySelector(\".mailpanel\");\n    const me = root.querySelector(\"[data-me-box]\");\n    if (me) { p.insertBefore(me, p.children[1] || null); me.classList.add(\"inmail\"); const sg = me.querySelector(\".sig\"); if (sg) sg.open = !String(st.me.name || \"\").trim(); }\n    p.hidden = false;\n    all(\".mail\", p).forEach((m) => { m.hidden = m.dataset.m !== which; });\n  };\n  all(\".lc\").forEach((c) => {\n    const i = c.dataset.i;\n    const set = (s) => { st.stage[i] = s; save(); render(); };\n    c.addEventListener(\"click\", (e) => {\n      const b = e.target.closest(\"[data-do]\");\n      if (!b || !c.contains(b)) return;\n      const d = b.dataset.do;\n      const s = Number(st.stage[i]) || 0;\n      const panel = c.querySelector(\".mailpanel\");\n      if (d === \"pursue\") set(1);\n      else if (d === \"skip\") { st.skip[i] = true; save(); render(); }\n      else if (d === \"unskip\") { st.skip[i] = false; save(); render(); }\n      else if (d === \"back\") set(Math.max(0, s - 1));\n      else if (d === \"view\") { if (!panel.hidden) panel.hidden = true; else openMail(c, \"first\"); }\n      else if (d === \"copy\") { openMail(c, \"first\"); copyNode(c.querySelector(\".mail[data-m=first] .mbody\"), b); }\n      else if (d === \"sent\") { st.sent[i] = Date.now(); panel.hidden = true; set(2); }\n      else if (d === \"copyfu\") { openMail(c, \"follow\"); copyNode(c.querySelector(\".mail[data-m=follow] .mbody\"), b); }\n      else if (d === \"replied\") { panel.hidden = true; set(3); }\n      else if (d === \"copysubj\") copyNode(b.closest(\".mail\").querySelector(\".subjtext\"), b);\n      else if (d === \"close\") panel.hidden = true;\n      root.classList.toggle(\"mailopen\", all(\".mailpanel\").some((x) => !x.hidden));\n    });\n  });\n  all(\"[data-f]\").forEach((b) => b.addEventListener(\"click\", () => { const f = b.dataset.f === \"all\" ? null : Number(b.dataset.f); filter = filter === f ? null : f; render(); }));\n  const gates = () => { const g = all(\"input[data-gate]\"); const n = g.filter((x) => x.checked).length; all(\"[data-gates]\").forEach((o) => { o.textContent = n + \" of \" + g.length; }); };\n  all(\"input[data-gate]\").forEach((x) => { x.checked = !!st.gate[x.dataset.gate]; x.addEventListener(\"change\", () => { st.gate[x.dataset.gate] = x.checked; save(); gates(); }); });\n  const cd = root.querySelector(\"[data-close]\");\n  if (cd) { const d = Math.ceil((new Date(cd.dataset.close + \"T12:00:00\") - new Date()) / 864e5); cd.textContent = d > 1 ? d + \" days to close\" : d === 1 ? \"Closes tomorrow\" : \"Closed\"; }\n  show(\"board\"); fill(); gates(); render();\n})();";
export const LEAD_LIMIT = 3;
const leadsOf = (doc) => list(doc?.leads).slice(0, LEAD_LIMIT);
export function draftEmail(doc, lead) {
  const arch = doc?.mode === "architect";
  const firm = str(doc?.inputs?.firmName).replace(/\s*\(fictional\)\s*$/i, "") || "[Your firm]";
  const route = str(lead?.route) || "owner";
  const title = str(lead?.title) || "[project]";
  const town = str(lead?.place).split(",")[0].trim();
  const where = town && !/^(ontario|various)$/i.test(town) ? ` in ${town}` : "";
  const named = /\bproject$/i.test(title) ? `the ${title}` : `the ${title} project`;
  const money = str(lead?.budget) && !/under|-/i.test(str(lead.budget)) ? `, with a budget of about ${str(lead.budget)}` : "";
  const board = /school/i.test(str(lead?.kind));
  const team = str(lead?.contactTeam);
  let subject, ask, close;
  if (route === "io-active") {
    subject = `Subcontract pricing for ${title}`;
    ask = `I understand the shortlisted teams are pricing ${title} now. We would like to price a scope as a subcontractor or local partner.`;
    close = "Who on your team should receive our package?";
  } else if (route === "io-pre" && arch) {
    subject = `Design partner for ${title}`;
    ask = `Infrastructure Ontario's plan shows the request for qualifications for ${title} coming up. If your team is pursuing it, we would like to talk about joining as a design partner.`;
    close = "Could we find 20 minutes in the next few weeks?";
  } else if (route === "io-pre") {
    subject = `Industry sessions for ${title}`;
    ask = `Infrastructure Ontario's plan shows the request for qualifications for ${title} coming up. We plan to respond. Will there be an industry information session we can join?`;
    close = "Thank you for any direction.";
  } else if (arch) {
    subject = `Design services for ${title}`;
    ask = `I noticed ${named}${where} in Ontario's published capital plan${money}. We would like to be considered when ${board ? "the board selects" : "you select"} the design team for it.\n\nDo you pick through a prequalified roster or an open request for proposals, and is a design team already in place?`;
    close = "I can send a one-page sheet of our most relevant work whenever it helps.";
  } else {
    subject = `Prequalification for ${title}`;
    ask = `I noticed ${named}${where} in Ontario's published capital plan${money}. We would like to bid when it goes to tender.\n\nCould you tell me whether ${board ? "the board" : "you"} will prequalify general contractors for it, and how we get on that list?`;
    close = "I can send our prequalification package (references, safety record and bonding letter) whenever it is useful.";
  }
  const hello = route === "io-active" || (route === "io-pre" && arch) ? "Hello [name]," : `Hello${team ? ` ${team} team` : ""},`;
  const body = [hello, `My name is [Your name] from ${firm}.`, ask, close, `Thank you,\n[Your name]\n[Your title], ${firm}\n[Phone]`, `${firm}, [Mailing address]. If you would rather not hear from us, reply "unsubscribe".`].join("\n\n");
  return { subject, body };
}

export function validateLeads(doc) {
  const problems = [];
  const leads = list(doc?.leads);
  if (!leads.length) problems.push("Add at least one project worth their time (three is best).");
  if (leads.length > LEAD_LIMIT) problems.push(`Keep it to ${LEAD_LIMIT} projects.`);
  leads.slice(0, LEAD_LIMIT).forEach((l, n) => {
    const at = `Lead ${n + 1}`;
    if (!str(l.title)) problems.push(`${at}: add the project title.`);
    if (!httpsUrl(l.sourceUrl)) problems.push(`${at}: add the public source link (https).`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(l.checked))) problems.push(`${at}: add the date you checked the source (YYYY-MM-DD).`);
    if (!str(l.whyNow)) problems.push(`${at}: say why now.`);
    if (!str(l.fit)) problems.push(`${at}: say why it fits this firm.`);
    if (!str(l.contactOrg)) problems.push(`${at}: name who to contact.`);
    if (str(l.contactPage) && !httpsUrl(l.contactPage)) problems.push(`${at}: the contact page must be an https link.`);
    if (!str(l.emailSubject) || !str(l.emailBody)) problems.push(`${at}: add the first email.`);
    else if (!/unsubscribe/i.test(l.emailBody)) problems.push(`${at}: keep the unsubscribe line in the email.`);
  });
  return problems;
}

const MON = { january: "Jan", february: "Feb", march: "Mar", april: "Apr", may: "May", june: "Jun", july: "Jul", august: "Aug", september: "Sep", october: "Oct", november: "Nov", december: "Dec" };
function timingLabel(l) {
  if (str(l.timing)) return str(l.timing);
  const m = str(l.whyNow).match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\s+(opening|finish|completion)/i);
  return m ? `${/opening/i.test(m[3]) ? "Building opens" : "Built by"} ${MON[m[1].toLowerCase()]} ${m[2]}` : "";
}

const ICONS = {
  school: '<path d="M3 10l9-5 9 5-9 5-9-5z"/><path d="M7 12.2V16c0 1.4 2.3 3 5 3s5-1.6 5-3v-3.8"/>',
  health: '<path d="M4 20V9h16v11M2.5 20h19M9 9V5h6v4"/><path d="M12 11.5v5M9.5 14h5"/>',
  building: '<path d="M4 20V7l8-3 8 3v13"/><path d="M9 20v-5h6v5M8 9h2M14 9h2M8 12.5h2M14 12.5h2"/>',
  pick: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/>',
  email: '<rect x="3.5" y="6" width="17" height="12" rx="2"/><path d="M4 7.5l8 5.5 8-5.5"/>',
  follow: '<path d="M5 12a7 7 0 1 0 2.2-5.1"/><path d="M5 4.5V8h3.5"/>',
  talks: '<path d="M4.5 6h15v9.5H9.5L5.5 19v-3.5h-1z"/>'
};
const icon = (k, cls = "") => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;
const kindOf = (l) => (/school|école|ecole|secondary|elementary|college/i.test(`${str(l.kind)} ${str(l.title)}`) ? "school" : /hospital|health|clinic|care|dialysis|renal|medical/i.test(`${str(l.kind)} ${str(l.title)} ${str(l.owner)}`) ? "health" : "building");
const CITY = { toronto: [43.65, -79.38], ottawa: [45.42, -75.7], london: [42.98, -81.25], kingston: [44.23, -76.48], hamilton: [43.26, -79.87], barrie: [44.39, -79.69], brampton: [43.73, -79.76], mississauga: [43.59, -79.64], orangeville: [43.92, -80.1], "carleton place": [45.14, -76.14], brockville: [44.59, -75.68], cornwall: [45.02, -74.73], oakville: [43.47, -79.69], milton: [43.52, -79.88], kemptville: [45.02, -75.65], collingwood: [44.5, -80.22], windsor: [42.31, -83.04], sudbury: [46.49, -80.99], peterborough: [44.3, -78.32], kitchener: [43.45, -80.49], waterloo: [43.47, -80.52], guelph: [43.55, -80.25], "niagara falls": [43.09, -79.08], "st. catharines": [43.16, -79.24], belleville: [44.16, -77.38], caledon: [43.87, -79.86], kanata: [45.31, -75.91], oshawa: [43.9, -78.86], whitby: [43.88, -78.94], markham: [43.86, -79.34], vaughan: [43.84, -79.5], newmarket: [44.06, -79.46], brantford: [43.14, -80.26], sarnia: [42.97, -82.4], "owen sound": [44.57, -80.94], "north bay": [46.31, -79.46], pembroke: [45.83, -77.11], hawkesbury: [45.61, -74.61], "smiths falls": [44.9, -76.02], perth: [44.9, -76.25], cobourg: [43.96, -78.17], woodstock: [43.13, -80.75], stratford: [43.37, -80.98], chatham: [42.4, -82.19], orillia: [44.61, -79.42], lindsay: [44.36, -78.74] };
const xy = ([lat, lon]) => [10 + ((lon + 83.4) / 9.2) * 300, 10 + ((46.8 - lat) / 5) * 180];

function mapBlock(leads) {
  const pins = leads.map((l, n) => ({ n, c: CITY[str(l.place).split(",")[0].trim().toLowerCase()] })).filter((p) => p.c);
  if (!pins.length) return "";
  const placed = [];
  const dots = pins.map(({ n, c }) => { let [x, y] = xy(c);
    for (let k = 0; k < 6 && placed.some(([a, b]) => Math.hypot(a - x, b - y) < 17); k += 1) { x += 13; y -= 9; }
    placed.push([x, y]); return `<g class="pin"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="11" class="halo"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8"/><text x="${x.toFixed(1)}" y="${(y + 3.6).toFixed(1)}">${n + 1}</text></g>`; }).join("");
  const refs = ["Toronto", "Ottawa", "London", "Kingston", "Windsor", "Sudbury"].map((name) => { const [x, y] = xy(CITY[name.toLowerCase()]); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" class="ref"/>${placed.some(([a, b]) => Math.hypot(a - x - 18, b - y) < 22) ? "" : `<text x="${(x + 5).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" class="reft">${name}</text>`}`; }).join("");
  return `<figure class="map"><svg viewBox="0 0 320 200" role="img" aria-label="Where the projects are in Ontario">${refs}${dots}</svg><figcaption>Where they are</figcaption></figure>`;
}

function updatedOf(doc, leads) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(str(doc.updated))) return str(doc.updated);
  return leads.map((l) => str(l.checked)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop() || "";
}

function timelineBlock(l, updated) {
  const t = timingLabel(l);
  const m = t.match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})$/);
  const u = updated.match(/^(\d{4})-(\d{2})/);
  if (!m || !u) return "";
  const at = +m[2] + Object.values(MON).indexOf(m[1]) / 12;
  const now = +u[1] + (+u[2] - 1) / 12;
  const pos = Math.max(4, Math.min(96, ((at - now) / 5) * 100));
  const labels = pos < 56 ? `<span class="act">Get on the list now · <b>${esc(t)}</b></span>` : `<span class="act">Get on the list now</span><span class="ms${pos > 70 ? " end" : ""}" style="left:${pos.toFixed(1)}%">${esc(t)}</span>`;
  return `<div class="tl" aria-label="${esc(t)}"><div class="tlbar"><i class="win"></i><i class="dot" style="left:${pos.toFixed(1)}%"></i></div><div class="tlx">${labels}</div></div>`;
}

export function draftFollowUp(doc, lead) {
  const arch = doc?.mode === "architect";
  const firm = str(doc?.inputs?.firmName).replace(/\s*\(fictional\)\s*$/i, "") || "[Your firm]";
  const route = str(lead?.route) || "owner";
  const title = str(lead?.title) || "[project]";
  const team = str(lead?.contactTeam);
  const named = /\bproject$/i.test(title) ? `the ${title}` : `the ${title} project`;
  const hello = route === "io-active" || (route === "io-pre" && arch) ? "Hello [name]," : `Hello${team ? ` ${team} team` : ""},`;
  const ask = arch ? "Is the design team selection still ahead, and is there a roster or request for proposals we should watch for?" : "Is there a prequalification or bidders list we should be on, and when do you expect to tender?";
  const offer = arch ? "Happy to send a one-page sheet of our most relevant work if it helps." : "Happy to send our prequalification package if it helps.";
  return { subject: `Following up: ${title}`, body: [hello, `Following up on my note last week about ${named}. ${ask}`, offer, `Thank you,\n[Your name]\n[Your title], ${firm}\n[Phone]`, `${firm}, [Mailing address]. If you would rather not hear from us, reply "unsubscribe".`].join("\n\n") };
}

function personal(text) {
  const key = { "Your name": "name", "Your title": "title", Phone: "phone", "Mailing address": "addr" };
  return esc(text).replace(/\[(Your name|Your title|Phone|Mailing address)\]/g, (all, k) => `<span data-ph="${key[k]}" data-def="${all}">${all}</span>`);
}

function hookLine(l) {
  if (str(l.hook)) return str(l.hook);
  const parts = str(l.whyNow).split(/(?<=\.)\s+/);
  return parts[parts.length - 1] || "";
}

function boardBlock(doc, add, updated) {
  const leads = leadsOf(doc);
  const arch = doc.mode === "architect";
  const freshCount = leads.filter((l) => updated && str(l.checked) === updated).length;
  return `<section class="board">${leads.map((l, n) => {
    const src = add(str(l.sourceLabel) || "Public listing", l.sourceUrl, l.checked);
    const page = httpsUrl(l.contactPage) ? ` ${add(str(l.contactLabel) || `${str(l.contactOrg)} contact page`, l.contactPage, l.contactChecked || l.checked)}` : l.contactStatus === "verified" ? ` ${src}` : "";
    const city = str(l.place).split(",")[0].trim();
    const k = kindOf(l);
    const fresh = freshCount > 0 && freshCount < leads.length && str(l.checked) === updated;
    const fu = draftFollowUp(doc, l);
    const mail = (m, label, subj, body) => `<div class="mail" data-m="${m}"${m === "first" ? "" : " hidden"}><p class="mlabel">${label}</p><div class="subj">Subject: <span class="subjtext">${esc(subj)}</span> <button type="button" class="mini" data-do="copysubj">Copy subject</button></div><div class="mbody">${personal(body)}</div></div>`;
    return `<article class="lc k-${k}${n === 0 ? " best" : ""}" data-i="${n}" data-stage="0">
<div class="art">${icon(k, "big")}<span class="num">${n + 1}</span>${fresh ? '<span class="new">New</span>' : ""}${n === 0 ? '<span class="bestt">Best first move</span>' : ""}${str(l.budget) ? `<b class="amt">${esc(l.budget)}</b>` : '<b class="amt none">Budget not published</b>'}<span class="stg" data-stg>To pick</span></div>
<div class="lb"><h3>${esc(l.title)}</h3>
<p class="pmeta">${[esc(str(l.owner).replace(/\s*\(.*\)\s*$/, "")), esc(city)].filter(Boolean).join(" · ")}${l.contactStatus === "unverified" ? ' <span class="tbc">owner to confirm</span>' : ""}</p>
<p class="hook">${esc(hookLine(l))}</p>
${timelineBlock(l, updated)}
<div class="acts" data-s="0"><button type="button" class="btn blue big" data-do="pursue">Pursue this</button><button type="button" class="btn ghost" data-do="skip">Skip</button></div>
<div class="acts" data-s="1" hidden><button type="button" class="btn blue big" data-do="copy">${icon("email")}Copy the email</button><button type="button" class="btn ghost" data-do="sent">I sent it</button></div>
<div class="acts" data-s="2" hidden><p class="due" data-due></p><button type="button" class="btn blue big" data-do="replied">They replied</button><button type="button" class="btn ghost" data-do="copyfu">Copy follow-up</button></div>
<div class="acts" data-s="3" hidden><span class="won">${icon("talks")}In talks. Nice work.</span>${arch ? '<button type="button" class="btn ghost" data-go="sheet">Send your sheet</button>' : ""}</div>
<div class="acts" data-s="skip" hidden><button type="button" class="btn ghost" data-do="unskip">Skipped. Undo</button></div>
<button type="button" class="back" data-do="back" hidden>Back a step</button>
<details class="more"><summary>Why it fits and who to contact</summary><dl><div><dt>Why now</dt><dd>${mark(l.whyNow, l.whyStatus)} ${src}</dd></div><div><dt>Why it fits you</dt><dd>${mark(l.fit, l.fitStatus)}</dd></div>
<div><dt>Who to contact</dt><dd><b>${esc(l.contactOrg)}</b>${str(l.contactTeam) ? `. Ask for the ${esc(str(l.contactTeam).toLowerCase())} team` : ""}${str(l.contactNote) ? `. ${esc(l.contactNote)}` : ""}${l.contactStatus === "unverified" ? ' <span class="tbc">to confirm</span>' : ""}${page}</dd></div></dl></details>
<div class="mailpanel" hidden><button type="button" class="mini close" data-do="close">Close</button>${mail("first", "First email, ready to adapt", l.emailSubject, l.emailBody)}${mail("follow", "Follow-up, a week later", fu.subject, fu.body)}</div></div></article>`;
  }).join("")}</section>`;
}

function railBlock(leads) {
  const st = [["pick", "To pick"], ["email", "To email"], ["follow", "Follow up"], ["talks", "In talks"]];
  return `<div class="rail">${st.map(([k, t], n) => `<button type="button" class="stage s${n}" data-f="${n}" aria-pressed="false">${icon(k)}<b data-count="${n}">${n === 0 ? leads.length : 0}</b><span>${t}</span></button>`).join('<span class="arrow" aria-hidden="true"></span>')}</div>`;
}

export function renderExport(doc) {
  const mode = MODES[doc?.mode] ? doc.mode : "architect";
  missingText = MISSING[mode];
  const c = collect();
  const leads = leadsOf(doc);
  const merged = leads.length > 0;
  const firm = str(doc?.inputs?.firmName) || "Firm";
  const updated = merged ? updatedOf(doc, leads) : "";
  const boardHtml = merged ? boardBlock(doc, c.add, updated) : "";
  const part = mode === "architect" ? architectBody(doc, c) : gcBody(doc, c);
  const partTitle = MODES[mode].title(doc);
  const title = merged ? `Lead Magnet for ${firm}` : `${partTitle}, ${firm}`;
  const geo = str(doc?.inputs?.geography);
  let body;
  const cta = doc?.cta !== false;
  if (merged) {
    const arch = mode === "architect";
    const firmShort = firm.replace(/\s*\(fictional\)\s*$/i, "");
    const lede = str(doc.leadIntro) || `${leads.length} Ontario ${leads.length === 1 ? "project" : "projects"} picked for ${firmShort}. Move each one along until you are in talks.`;
    body = `<header class="hero2"><div class="htext"><p class="upd"><i></i>Updated by Claude${updated ? ` · ${esc(prettyDate(updated))}` : ""}</p><h1>Your lead board</h1><p class="lede">${esc(lede)}</p></div>${mapBlock(leads)}</header>
${railBlock(leads)}
<p class="filtnote" data-filtnote hidden>Showing one stage. <button type="button" data-f="all">Show all</button></p>
<div class="tabs" role="tablist"><button type="button" role="tab" data-tab="board" aria-selected="true">Lead board</button><button type="button" role="tab" data-tab="sheet" aria-selected="false">${arch ? "Qualifications sheet" : "Bid brief"}</button></div>
<section role="tabpanel" id="tab-board"><div class="me" data-me-box><details class="sig" open><summary data-sig>Sign your emails once. Every email fills in.</summary><div class="mefields"><label>Your name<input data-me="name" autocomplete="name"></label><label>Your title<input data-me="title" autocomplete="organization-title"></label></div><details class="opt"><summary>Add phone and mailing address</summary><div class="mefields"><label>Phone<input data-me="phone" type="tel" autocomplete="tel"></label><label>Mailing address<input data-me="addr" autocomplete="street-address"></label></div></details></details></div>
${boardHtml}
${cta ? `<div class="aftercopy" hidden><div><b>Want a fresh board every month?</b><span>A free 15-minute call to see what else we can take off your plate.</span></div><a class="btn gold" href="${CTA_URL}" target="_blank" rel="noopener">Book a free audit</a></div>` : ""}</section>
<section role="tabpanel" id="tab-sheet" class="part">${arch ? `<p class="kicker">Your qualifications sheet</p><h2 class="ptitle">${esc(partTitle)}</h2>` : `<p class="kicker">Bid Readiness Brief</p>`}${part.lede}${part.main}${arch ? '<p class="attach">Attach this sheet when an owner replies to your email.</p>' : ""}</section>`;
  } else {
    body = `<header class="top"><div><p class="kicker">${part.kicker}</p><h1>${esc(partTitle)}</h1>${part.lede}</div></header>${part.main}`;
  }
  body += merged ? sourcesBlock(c.sources).replace('<section class="sources" id="sources"><h3>Sources</h3>', '<details class="sources" id="sources"><summary><h3>Sources</h3></summary>').replace(/<\/section>$/, "</details>") : sourcesBlock(c.sources);
  const foot = [
    merged ? `Projects come from public plans and are not a guarantee of work, so check each source before acting.${mode === "architect" ? " The qualifications sheet is a draft for your review, not signed off for submission." : ""}` : mode === "architect" ? "The qualifications sheet is a draft for the firm to review before use in a proposal. Not signed off for submission." : "",
    doc?.quietLine === false ? "" : QUIET_LINE[mode]
  ].filter(Boolean).map((t) => `<div>${esc(t)}</div>`).join("");
  const sample = doc?.fictional ? `<div class="sample">${merged ? "Sample for a fictional firm. The firm, its past projects and its bid package are made up. The Ontario projects are real public listings." : "Fictional sample. Names, projects and sources are made up."}</div>` : "";
  const ctaBtn = cta && merged ? `<a class="btn gold" href="${CTA_URL}" target="_blank" rel="noopener">Book a free audit</a>` : "";
  const bar = `<div class="bar"><div class="bar-in"><div class="brand"><img src="${LOGO}" alt="" width="34" height="34"><div><div class="wm">Co<span>Lateral</span></div><div class="by">${merged ? `Lead Magnet for ${esc(firm)}` : "Prepared from public sources"}</div></div></div>${ctaBtn || `<span class="for">For ${esc(firm)}</span>`}</div></div>`;
  const ctabar = ctaBtn ? `<div class="ctabar"><span>Free 15-minute call</span>${ctaBtn}</div>` : "";
  const script = merged ? `<script>${PROSPECT_JS}<\/script>` : "";
  return { title, css: EXPORT_CSS, body: `<div class="lm" data-key="${esc(firm)}">${bar}<main class="sheet">${sample}${body}<footer class="foot">${foot}</footer></main>${ctabar}</div>${script}` };
}

export function exportProblems(doc, html) {
  const problems = [];
  const hit = html.replace(/data:[^"')\s]+/g, "").match(EXPORT_BLOCK);
  if (hit) problems.push(`Owner-only wording would ship: ${hit[0]}`);
  const internal = [str(doc?.internal?.fitNotes), ...list(doc?.internal?.sourceChecks).map((c) => str(c.note))].filter((t) => t.length >= 12);
  for (const t of internal) if (html.includes(esc(t))) problems.push("Internal notes would ship in the export.");
  if (/<(?:textarea|select|form)\b/i.test(html)) problems.push("Owner controls would ship in the export.");
  const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
  if (scripts.some((t) => t !== `<script>${PROSPECT_JS}<\/script>`)) problems.push("An unknown script would ship in the export.");
  return problems;
}

export function exportHtml(doc) {
  const { title, css, body } = renderExport(doc);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title>${FONT_LINK}<style>${css}</style></head><body>${body}</body></html>`;
  const problems = [...validateDoc(doc), ...exportProblems(doc, html)];
  return { html, problems };
}
