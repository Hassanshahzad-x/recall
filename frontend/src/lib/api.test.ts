import { describe, expect, it } from "vitest";
import { createSseParser } from "./api";

describe("createSseParser", () => {
  it("assembles events split across network chunks", () => {
    const parse = createSseParser();
    expect(parse('event: sources\ndata: [{"n":1')).toEqual([]);
    expect(parse('}]\n\nevent: delta\ndata: {"text":"Hel"}\n\nevent: del')).toEqual([
      { event: "sources", data: [{ n: 1 }] },
      { event: "delta", data: { text: "Hel" } },
    ]);
    expect(parse('ta\ndata: {"text":"lo"}\n\n')).toEqual([{ event: "delta", data: { text: "lo" } }]);
  });

  it("handles CRLF line endings and skips malformed payloads", () => {
    const parse = createSseParser();
    expect(parse('event: error\r\ndata: {"message":"x"}\r\n\r\nevent: delta\ndata: not json\n\n')).toEqual([
      { event: "error", data: { message: "x" } },
    ]);
  });
});
