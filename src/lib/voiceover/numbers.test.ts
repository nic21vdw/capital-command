import { describe, expect, it } from "vitest";
import { integerToWords, spellOutNumbers } from "./numbers";

describe("integerToWords", () => {
  it("spells whole numbers", () => {
    expect(integerToWords(0)).toBe("zero");
    expect(integerToWords(21)).toBe("twenty one");
    expect(integerToWords(1200)).toBe("one thousand two hundred");
    expect(integerToWords(1_000_005)).toBe("one million five");
  });
  it("refuses what it cannot spell", () => {
    expect(integerToWords(-1)).toBeNull();
    expect(integerToWords(1.5)).toBeNull();
  });
});

describe("spellOutNumbers", () => {
  it("spells decimals digit by digit after the point", () => {
    expect(spellOutNumbers("Claude 4.7 is out")).toBe("Claude four point seven is out");
    expect(spellOutNumbers("about 0.25 of it")).toBe("about zero point two five of it");
    expect(spellOutNumbers("it hit 4.7.")).toBe("it hit four point seven.");
  });
  it("spells version numbers", () => {
    expect(spellOutNumbers("GPT 6.3 beat it")).toBe("GPT six point three beat it");
    expect(spellOutNumbers("node 20.11.1")).toBe("node twenty point one one point one");
  });
  it("spells percentages", () => {
    expect(spellOutNumbers("up 4.7% and 50%")).toBe("up four point seven percent and fifty percent");
  });
  it("spells dollar amounts", () => {
    expect(spellOutNumbers("costs $5")).toBe("costs five dollars");
    expect(spellOutNumbers("costs $1")).toBe("costs one dollar");
    expect(spellOutNumbers("costs $4.50")).toBe("costs four dollars and fifty cents");
    expect(spellOutNumbers("costs $4.00")).toBe("costs four dollars");
    expect(spellOutNumbers("$1,200 a month")).toBe("one thousand two hundred dollars a month");
    expect(spellOutNumbers("raised $2.5M")).toBe("raised two point five million dollars");
    expect(spellOutNumbers("$5k")).toBe("five thousand dollars");
  });
  it("spells years only when a word marks them as years", () => {
    expect(spellOutNumbers("back in 1999")).toBe("back in nineteen ninety nine");
    expect(spellOutNumbers("since 2026")).toBe("since twenty twenty six");
    expect(spellOutNumbers("by 2005")).toBe("by two thousand five");
    expect(spellOutNumbers("in 2000")).toBe("in two thousand");
    expect(spellOutNumbers("in 1905")).toBe("in nineteen oh five");
    expect(spellOutNumbers("2026 was wild")).toBe("2026 was wild");
    expect(spellOutNumbers("we got 2026 views")).toBe("we got 2026 views");
  });
  it("leaves anything uncertain alone", () => {
    const untouched = [
      "call 12 people",
      "at 10:30",
      "on 2026-12-15",
      "v2.5 model",
      "gpt-4.7-turbo",
      "192.168.0.1",
      "12.05.2026",
      "see colateralai.com/4.7/x",
      "5k views",
      "item1.5",
      "1,200 views"
    ];
    for (const text of untouched) expect(spellOutNumbers(text)).toBe(text);
  });
  it("leaves plain text alone", () => {
    expect(spellOutNumbers("No numbers here.")).toBe("No numbers here.");
  });
});
