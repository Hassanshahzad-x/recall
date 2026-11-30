import { describe, expect, it } from "vitest";
import { validateFiles } from "./Library";

const file = (name: string, size: number) => new File([new Uint8Array(size)], name);

describe("validateFiles", () => {
  it("accepts supported types within the size limit and explains rejections", () => {
    const { ok, rejected } = validateFiles(
      [file("a.pdf", 10), file("Notes.MD", 10), file("run.exe", 10), file("empty.txt", 0), file("big.docx", 2 * 1024 * 1024)],
      1,
    );
    expect(ok.map((f) => f.name)).toEqual(["a.pdf", "Notes.MD"]);
    expect(rejected).toEqual([
      { name: "run.exe", reason: "Unsupported file type" },
      { name: "empty.txt", reason: "File is empty" },
      { name: "big.docx", reason: "Larger than 1 MB" },
    ]);
  });
});
