import { describe, expect, it } from "vitest";
import { csvRecords, parseCsv } from "@/lib/prospecting/csv";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, embedded commas and newlines, and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"line\nbreak",z\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
      ["line\nbreak", "z"]
    ]);
  });
  it("drops blank lines and a BOM", () => {
    expect(parseCsv("﻿a,b\n\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("keys records by lower-cased header", () => {
    expect(csvRecords("Name,LinkedinUrl\nJo,x")).toEqual([{ name: "Jo", linkedinurl: "x" }]);
  });
});
