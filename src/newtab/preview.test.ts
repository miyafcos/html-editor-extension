const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const preview: typeof import("./preview") = await import(new URL("./preview.ts", import.meta.url).href);
const strings: typeof import("./strings") = await import(new URL("./strings.ts", import.meta.url).href);
const { parseHtmlPreview } = preview;
const { formatPreviewSize } = strings;

interface FixtureSpec {
  tag: string;
  text?: string;
  classes?: string[];
  children?: FixtureSpec[];
}

class FixtureTextNode {
  readonly parentElement: FixtureElement;
  readonly textContent: string;

  constructor(parentElement: FixtureElement, textContent: string) {
    this.parentElement = parentElement;
    this.textContent = textContent;
  }
}

class FixtureElement {
  readonly tagName: string;
  readonly classes: Set<string>;
  readonly children: FixtureElement[];
  readonly ownText: string;
  readonly parentElement: FixtureElement | null;
  ownerDocument!: FixtureDocument;

  constructor(spec: FixtureSpec, parentElement: FixtureElement | null = null) {
    this.tagName = spec.tag.toLowerCase();
    this.classes = new Set(spec.classes ?? []);
    this.ownText = spec.text ?? "";
    this.parentElement = parentElement;
    this.children = (spec.children ?? []).map((child) => new FixtureElement(child, this));
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => {
      const normalized = part.trim().toLowerCase();
      if (!normalized) return false;
      if (!normalized.startsWith(".")) return this.tagName === normalized;
      return normalized.slice(1).split(".").every((name) => this.classes.has(name));
    });
  }

  closest(selector: string): FixtureElement | null {
    let current: FixtureElement | null = this;
    while (current) {
      if (current.matches(selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  get nextElementSibling(): FixtureElement | null {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return this.parentElement.children[index + 1] ?? null;
  }

  querySelectorAll(selector: string): FixtureElement[] {
    return this.ownerDocument.queryWithin(this, selector);
  }
}

class FixtureDocument {
  readonly body: FixtureElement;

  constructor(children: FixtureSpec[]) {
    this.body = new FixtureElement({ tag: "body", children });
    this.assignDocument(this.body);
  }

  private assignDocument(element: FixtureElement): void {
    element.ownerDocument = this;
    element.children.forEach((child) => this.assignDocument(child));
  }

  queryWithin(root: FixtureElement, selector: string): FixtureElement[] {
    const found: FixtureElement[] = [];
    const visit = (element: FixtureElement) => {
      for (const child of element.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(root);
    return found;
  }

  querySelectorAll(selector: string): FixtureElement[] {
    return this.queryWithin(this.body, selector);
  }

  createTreeWalker(root: FixtureElement): { nextNode: () => FixtureTextNode | null } {
    const nodes: FixtureTextNode[] = [];
    const visit = (element: FixtureElement) => {
      if (element.ownText) nodes.push(new FixtureTextNode(element, element.ownText));
      element.children.forEach(visit);
    };
    visit(root);
    let index = 0;
    return { nextNode: () => nodes[index++] ?? null };
  }
}

function fixtureParser(children: FixtureSpec[]): Pick<DOMParser, "parseFromString"> {
  return {
    parseFromString: () => new FixtureDocument(children) as unknown as Document
  };
}

function parse(children: FixtureSpec[]) {
  return parseHtmlPreview("fixture source", fixtureParser(children));
}

Object.defineProperty(globalThis, "NodeFilter", {
  configurable: true,
  value: { SHOW_TEXT: 4 }
});

test("parseHtmlPreview keeps 600 characters and truncates only beyond the boundary", () => {
  const exactly = "A".repeat(600);
  const over = "B".repeat(601);
  assert.equal(parse([{ tag: "div", classes: ["callout"], text: exactly }]).excerpt, exactly);
  assert.equal(parse([{ tag: "div", classes: ["callout"], text: over }]).excerpt, `${over.slice(0, 600)}…`);
});

test("parseHtmlPreview prefers the first readable callout", () => {
  const result = parse([
    { tag: "h2", text: "Summary" },
    { tag: "p", text: "Paragraph after the heading" },
    { tag: "div", classes: ["callout"], text: "Decisive callout" }
  ]);
  assert.equal(result.excerpt, "Decisive callout");
});

test("parseHtmlPreview returns only the first three h2 headings", () => {
  const longHeading = "123456789012345678901234extra";
  const result = parse([
    { tag: "h2", text: longHeading },
    { tag: "h2", text: "Second" },
    { tag: "h2", text: "Third" },
    { tag: "h2", text: "Fourth" },
    { tag: "h1", text: "Ignored h1" }
  ]);
  assert.deepEqual(result.headings, [longHeading.slice(0, 24), "Second", "Third"]);
});

test("parseHtmlPreview falls back to h1 headings when no readable h2 exists", () => {
  const result = parse([
    { tag: "h1", text: "First chapter" },
    { tag: "h1", text: "Second chapter" }
  ]);
  assert.deepEqual(result.headings, ["First chapter", "Second chapter"]);
});

test("parseHtmlPreview ignores headings inside excluded containers", () => {
  const result = parse([
    { tag: "nav", children: [{ tag: "h2", text: "Navigation heading" }] },
    { tag: "header", children: [{ tag: "h2", text: "Header heading" }] },
    { tag: "h1", text: "Readable fallback" }
  ]);
  assert.deepEqual(result.headings, ["Readable fallback"]);
});

test("formatPreviewSize rounds non-empty byte counts up to KB", () => {
  assert.equal(formatPreviewSize(1), "1KB");
  assert.equal(formatPreviewSize(1023 * 1024), "1023KB");
});

test("formatPreviewSize switches at 1024 KB and rounds MB upward to one decimal", () => {
  assert.equal(formatPreviewSize(1023 * 1024 + 1), "1.0MB");
  assert.equal(formatPreviewSize(1.25 * 1024 * 1024), "1.3MB");
});
