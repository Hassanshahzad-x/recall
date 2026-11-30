import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Markdown, parseBlocks } from "./markdown";

describe("parseBlocks", () => {
  it("splits headings, lists and paragraphs", () => {
    const blocks = parseBlocks("## Summary\nFirst line\nsame paragraph.\n\n- one [1]\n- two\n\n1. a\n2. b\n### Gaps\nNone.");
    expect(blocks.map((b) => b.type)).toEqual(["h", "p", "ul", "ol", "h", "p"]);
    expect(blocks[1]).toEqual({ type: "p", text: "First line same paragraph." });
    expect(blocks[2]).toEqual({ type: "ul", items: ["one [1]", "two"] });
  });
});

describe("Markdown", () => {
  it("renders citations as buttons and reports clicks", () => {
    const onCite = vi.fn();
    render(<Markdown text="Notice is 90 days [1][2]. Fees rise 7% [3]." onCite={onCite} valid={new Set([1, 3])} />);
    const chips = screen.getAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual(["1", "3"]); // [2] is not a known source, so it's dropped
    fireEvent.click(screen.getByRole("button", { name: "Show source 3" }));
    expect(onCite).toHaveBeenCalledWith(3);
  });

  it("never interprets model output as HTML", () => {
    const { container } = render(<Markdown text={'<img src=x onerror="alert(1)"> **bold**'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.querySelector("strong")?.textContent).toBe("bold");
  });
});
