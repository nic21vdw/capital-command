import { describe, expect, it } from "vitest";
import { eitProblem, eitProblems } from "@/lib/prospecting/eit";
import { BUILDING_DESIGN_PRESET } from "@/lib/prospecting/model";

const CLAIMS = [
  "I'm not an engineer by accident, I'm a licensed one.",
  "I'm one of the structural engineers at a London firm.",
  "I work as one of the engineers on hospital projects.",
  "Designed by an engineer who got tired of spreadsheets.",
  "Created by a structural engineer for architects.",
  "Coming from a structural engineering background, I built this.",
  "With ten years in structural engineering, I built a tool.",
  "My background is structural engineering.",
  "My day job is engineering.",
  "Nic Vandewetering, P Eng",
  "Nic, P.Eng.",
  "I hold an engineering licence in Ontario.",
  "I'm a licensed professional in Ontario.",
  "We can stamp and submit for permit.",
  "Your engineer can stamp them, or we can.",
  "Happy to put my stamp on it.",
  "I'll seal it for you.",
  "Not only am I an engineer, I build tools.",
  "Speaking as someone who designs buildings for a living, here is the tool.",
  "Je suis ingénieur et j'ai construit cet outil.",
  "I'm an engineer.",
  "I am the structural engineer.",
  "Our engineer will stamp the drawings.",
  "Fellow engineer here, building tools for architects.",
  "Engineering is my trade; tools are my side project.",
  "I spend my days designing structures, so I built this.",
  "By day I design steel and concrete buildings.",
  "I've worked on structural design for ten years.",
  "Ex-engineer turned founder.",
  "I'm a recovering engineer.",
  "Former structural engineer, now building tools.",
  "I'm a structural guy by training.",
  "I wear an iron ring.",
  "I'm an engineer at heart.",
  "My engineering firm built this tool.",
  "Our engineering team reviewed your drawings.",
  "I can review your structural drawings as part of the audit.",
  "I'd be happy to check your beam sizes.",
  "We'll put our seal on the permit set.",
  "Nic will stamp the permit set.",
  "CoLateral can sign the drawings.",
  "Need a stamp? I've got you.",
  "I'm licensed in Ontario.",
  "I'm a member of PEO.",
  "I'm registered with Professional Engineers Ontario.",
  "I work in eng at a firm in Ontario.",
  "I'm an EIT (Engineer-in-Training), and CoLateral builds operations tools.",
  "I'm not an engineer, I'm an EIT.",
  "I'm an engineer (in training).",
  "I am an Engineer in Training at a firm in Ontario.",
  "I'm an EIT at an Ontario firm, and CoLateral builds operations tools.",
  "Hi Pat, I'm Nic, an EIT in Ontario."
];

const ALLOWED = [
  "Hi Peng, saw the DND win.",
  "Hi Pe, congrats on the library.",
  "It tracks invoices from structural engineers and MEP consultants.",
  "We work with architects, contractors and engineers.",
  "Chase the consulting engineers on each project.",
  "I spoke with an engineer on the DND job.",
  "Your engineer seals the drawings, we just track it.",
  "Sealed bids close Friday for the structural repairs.",
  "The owner's engineer sends late invoices.",
  "We track fees from your engineers and consultants.",
  "I chase engineers for invoices so you don't have to.",
  "I know how slow engineers are with invoices.",
  "Engineers on your projects get reminders too.",
  "Consulting engineers bill you monthly, and I track it.",
  "Your mechanical engineer's invoice is overdue, and I flag it.",
  "An engineer from your team can approve it in one click.",
  "I'll loop in an engineer at your firm.",
  "Your engineer stamps the drawings and we track the invoice.",
  "The structural engineer on the library sent three invoices.",
  "Engineers love spreadsheets, but you shouldn't have to.",
  "Most architects chase engineers for fees.",
  "We are not engineers; we build operations tools.",
  "I'm not a licensed engineer.",
  "Permit drawings were certified by the owner's engineer.",
  "Tracks every certified payroll report you send.",
  "We stamp each invoice with the date it arrived.",
  "We seal the deal with a 15 minute call.",
  "I'll sign off with a short note.",
  "Our team signs off on nothing; your staff approve every message.",
  "The tool time-stamps every follow-up.",
  "I work with engineers every day.",
  "I'm based in Ontario and I build tools for architects.",
  "Mass timber and engineered wood are in the new library tender.",
  "The roof tender calls for sealant work.",
  "Congrats on getting certified as a B Corp.",
  "Your project manager signs off on change orders in the tool."
];

describe("EIT wording rule", () => {
  it.each(CLAIMS)("refuses %s", (text) => {
    expect(eitProblems(text).length).toBeGreaterThan(0);
  });
  it.each(ALLOWED)("allows %s", (text) => {
    expect(eitProblems(text)).toEqual([]);
  });
  it("refuses EIT however it is written", () => {
    for (const text of ["Nic, EIT", "I'm an engineer-in-training in Ontario.", "As an Engineer in Training, I build tools."]) expect(eitProblem(text)).not.toBeNull();
  });
  it("passes the building design preset copy", () => {
    const { oneLiner, offer, pitch } = BUILDING_DESIGN_PRESET;
    expect(eitProblem(oneLiner, offer, pitch.valueProp, pitch.callToAction)).toBeNull();
  });
});
