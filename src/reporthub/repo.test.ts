const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");
const { registerHooks } = await import("node:" + "module");

registerHooks({
  resolve(specifier: string, context: unknown, nextResolve: (specifier: string, context: unknown) => unknown) {
    if (specifier.startsWith(".") && !/\.[a-z0-9]+$/i.test(specifier)) return nextResolve(specifier + ".ts", context);
    return nextResolve(specifier, context);
  }
});

const repo: typeof import("./repo") = await import(new URL("./repo.ts", import.meta.url).href);
type ReportEntry = import("./types").ReportEntry;

function entry(id: string, kind: ReportEntry["kind"], visitCount: number, extra: Partial<ReportEntry> = {}): ReportEntry {
  const url = kind === "web" ? "https://example.com/" + id : "file:///C:/reports/" + id + "." + kind;
  return {
    id,
    url,
    path: url,
    key: url,
    title: id,
    group: "Fixture",
    firstSeenAt: 1,
    lastSeenAt: 1,
    visitCount,
    kind,
    pinned: false,
    archived: false,
    missing: null,
    missingCheckedAt: null,
    source: "live",
    service: "other",
    later: false,
    laterAt: null,
    ...extra
  };
}

type TestContext = { after: (callback: () => void) => void };

function mockStorage(t: TestContext, initial: Record<string, unknown> = {}) {
  const store = { ...initial };
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: { storage: { local: {
      get: async (keys: string | string[] | null) => {
        if (keys === null) return { ...store };
        const requested = typeof keys === "string" ? [keys] : keys;
        return Object.fromEntries(requested.filter((key) => key in store).map((key) => [key, store[key]]));
      },
      set: async (record: Record<string, unknown>) => { Object.assign(store, record); }
    } } }
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
}

test("a legacy new-tab index rebuild includes earlier single HTML and PDF visits", async (t: TestContext) => {
  const ledger = [
    entry("html-one", "html", 1),
    entry("pdf-one", "pdf", 1),
    entry("web-one", "web", 1),
    entry("web-two", "web", 2),
    entry("web-pinned", "web", 1, { pinned: true }),
    entry("html-archived", "html", 1, { archived: true }),
    entry("pdf-zero", "pdf", 0),
    entry("html-later", "html", 0, { later: true })
  ];
  mockStorage(t, {
    ...Object.fromEntries(ledger.map((row) => [repo.entryStorageKey(row.id), row])),
    [repo.NEW_TAB_INDEX_KEY]: [ledger[3]]
  });
  assert.equal(await repo.getNewTabIndex(), null);
  await repo.rebuildNewTabIndex();
  assert.deepEqual((await repo.getNewTabIndex())?.map((row) => row.id), [
    "html-one", "pdf-one", "web-two", "web-pinned", "html-later"
  ]);
});

test("single visit writes add HTML and PDF to the new-tab index and leave the web threshold intact", async (t: TestContext) => {
  mockStorage(t);
  const html = entry("html-one", "html", 1);
  const pdf = entry("pdf-one", "pdf", 1);
  const web = entry("web-one", "web", 1);
  for (const row of [html, pdf, web]) await repo.putEntry(row);
  assert.deepEqual((await repo.getNewTabIndex())?.map((row) => row.id), [html.id, pdf.id]);
  await repo.putEntry({ ...web, visitCount: 2, lastSeenAt: 2 });
  assert.deepEqual((await repo.getNewTabIndex())?.map((row) => row.id), [web.id, html.id, pdf.id]);
});
