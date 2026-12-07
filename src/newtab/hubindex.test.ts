const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const api: typeof import("./hubindex") = await import(new URL("./hubindex.ts", import.meta.url).href);
type HubIndexRow = import("./hubindex").HubIndexRow;
type HubIndexMatch = import("./hubindex").HubIndexMatch;

function row(id: number, fields: Partial<HubIndexRow> = {}): HubIndexRow {
  const i = id.toString(16).padStart(12, "0");
  return { i, t: "資料", d: "", c: "案件", g: [], m: "2026-12-07T00:00:00Z", p: `docs/report__${i}.html`, ...fields };
}

function ids(matches: HubIndexMatch[]): string[] {
  return matches.map(({ row }) => row.i);
}

test("all query terms match across fields after case and width normalization", () => {
  const title = row(1, { t: "サンプル ＡＢＣ 第２回" });
  const tag = row(2, { t: "サンプル abc", g: ["第2回"] });
  const description = row(3, { t: "サンプル abc", d: "第２回" });
  const category = row(4, { t: "サンプル abc", c: "第2回" });
  const source = row(5, { t: "サンプル abc", s: "第２回" });
  const incomplete = row(6, { t: "サンプル ABC" });
  const rows = [incomplete, description, source, tag, title, category];
  const expected = [title.i, tag.i, description.i, source.i, category.i];
  assert.deepEqual(ids(api.searchHubIndex(rows, "　第2回  サンプル　AbC ")), expected);
  assert.deepEqual(ids(api.searchHubIndex(rows, "サンプル ＡＢＣ 第２回")), expected);
  assert.deepEqual(api.searchHubIndex(rows, " 　"), []);
  assert.deepEqual(api.searchHubIndex(rows, "サンプル 第3回"), []);
});

test("search and browse exclude both disposable and converted rows by default", () => {
  const kept = row(1, { r: "log" });
  const disposable = row(2, { r: "disposable" });
  const converted = row(3, { k: "converted" });
  const legacy = row(4);
  const rows = [kept, disposable, converted, legacy];
  for (const lookup of [
    (include?: boolean) => api.searchHubIndex(rows, "資料", include),
    (include?: boolean) => api.recentHubIndexRows(rows, include)
  ]) {
    assert.deepEqual(ids(lookup()), [kept.i, legacy.i]);
    assert.deepEqual(ids(lookup(true)), rows.map(({ i }) => i));
  }
});

test("version groups show the latest row and expand older rows newest first", () => {
  const latest = row(1, { gk: "report", gn: 4, m: "2026-12-07T00:00:00Z" });
  const oldest = row(2, { gk: "report", gl: false, m: "2026-12-01T00:00:00Z", d: "初版のメモ" });
  const middle = row(3, { gk: "report", gl: false, m: "2026-12-04T00:00:00Z" });
  const converted = row(4, { gk: "report", gl: false, k: "converted", m: "2026-12-05T00:00:00Z" });
  const standalone = row(5, { t: "資料" });
  const rows = [oldest, latest, standalone, converted, middle];
  const browse = api.groupHubIndexMatches(rows, api.recentHubIndexRows(rows));
  assert.deepEqual(ids(browse), [latest.i, standalone.i]);
  assert.deepEqual(browse[0]?.olderRows?.map(({ i }) => i), [middle.i, oldest.i]);
  const search = api.groupHubIndexMatches(rows, api.searchHubIndex(rows, "初版 メモ"));
  assert.deepEqual(ids(search), [latest.i]);
  assert.equal(search[0]?.score, 4);
  assert.equal(search[0]?.olderRows?.length, 2);
  assert.deepEqual(ids(api.groupHubIndexMatches(rows, api.searchHubIndex(rows, "資料"))), [latest.i, standalone.i]);
  const all = api.groupHubIndexMatches(rows, api.recentHubIndexRows(rows, true), true);
  assert.deepEqual(all[0]?.olderRows?.map(({ i }) => i), [converted.i, middle.i, oldest.i]);
  const hiddenLatest = [{ ...latest, r: "disposable" } as const, oldest];
  // An excluded latest version must not hide the group: the newest kept version stands in for it.
  const fallback = api.groupHubIndexMatches(hiddenLatest, api.recentHubIndexRows(hiddenLatest));
  assert.deepEqual(ids(fallback), [oldest.i]);
  assert.deepEqual(fallback[0]?.olderRows, []);
  assert.deepEqual(ids(api.groupHubIndexMatches(hiddenLatest, api.searchHubIndex(hiddenLatest, "初版 メモ"))), [oldest.i]);
});

test("loads old rows, validates each optional field, and refreshes a pre-metadata cache", async () => {
  const legacy = row(1);
  const malformed = row(2);
  const latest = row(3, { r: "knowledge", s: " 出どころ ", k: "converted", gk: "key", gn: 2 });
  const older = row(4, { gk: "key", gl: false });
  const sourceUrl = "file:///C:/fixture/metadata/mobile/search.json";
  const store: Record<string, unknown> = {
    [api.HUB_INDEX_SETTINGS_KEY]: { sourceUrl },
    [api.HUB_INDEX_CACHE_KEY]: { sourceUrl, fetchedAt: Date.now(), rows: [legacy] }
  };
  const originalFetch = globalThis.fetch;
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let fetches = 0;
  try {
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: { storage: { local: {
        get: async () => store,
        set: async (record: Record<string, unknown>) => { Object.assign(store, record); }
      } } }
    });
    globalThis.fetch = async (url) => {
      assert.equal(url, sourceUrl);
      fetches += 1;
      return new Response(JSON.stringify([
        legacy,
        { ...malformed, r: "invalid", s: [], k: "other", gk: 123, gn: 1.5, gl: "false" },
        latest,
        older
      ]));
    };
    const snapshot = await api.loadHubIndex();
    assert.equal(fetches, 1);
    assert.deepEqual(snapshot?.rows, [legacy, malformed, { ...latest, s: "出どころ" }, older]);
    const cached = store[api.HUB_INDEX_CACHE_KEY];
    const settings = store[api.HUB_INDEX_SETTINGS_KEY];
    assert.deepEqual(api.findHubIndexRowById(cached, older.i, settings), older);
    assert.deepEqual(api.findHubIndexRowById(cached, legacy.i, settings), legacy);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalChrome) Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  }
});

test("has no built-in index path and carries over the source an older install already used", async () => {
  const originalFetch = globalThis.fetch;
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const sourceUrl = "file:///C:/fixture/carry-over/mobile/search.json";
  const fetched: string[] = [];
  const stub = (store: Record<string, unknown>) => Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: { storage: { local: {
      get: async () => store,
      set: async (record: Record<string, unknown>) => { Object.assign(store, record); }
    } } }
  });
  try {
    globalThis.fetch = async (url) => { fetched.push(String(url)); return new Response(JSON.stringify([row(1)])); };
    stub({});
    assert.equal(await api.loadHubIndex(), null);
    assert.deepEqual(fetched, []);

    const store: Record<string, unknown> = {
      [api.HUB_INDEX_CACHE_KEY]: { version: 2, sourceUrl, fetchedAt: Date.now() - 7 * 60 * 60 * 1000, rows: [] }
    };
    stub(store);
    const snapshot = await api.loadHubIndex();
    assert.equal(snapshot?.sourceUrl, sourceUrl);
    assert.deepEqual(fetched, [sourceUrl]);
    assert.deepEqual(store[api.HUB_INDEX_SETTINGS_KEY], { sourceUrl });

    stub({ [api.HUB_INDEX_CACHE_KEY]: { version: 2, sourceUrl: "https://example.com/search.json", fetchedAt: Date.now(), rows: [] } });
    assert.equal(await api.loadHubIndex(), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalChrome) Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  }
});
