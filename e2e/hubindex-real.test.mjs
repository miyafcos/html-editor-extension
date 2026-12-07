import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  groupHubIndexMatches,
  hubIndexIdentityFromPath,
  hubIndexRowUrl,
  loadHubIndex,
  recentHubIndexRows,
  searchHubIndex
} from "../src/newtab/hubindex.ts";
import { buildHubBrowseIndex, filterHubTree, hubMonth, readHubTree, scopeHubBrowse } from "../src/newtab/hubtree.ts";

test("reads the real local hub index and applies the default browse and search rules", async () => {
  const source = pathToFileURL(join(process.env.LOCALAPPDATA ?? "", "AIHtmlHubMirror", "mobile", "search.json"));
  const bytes = await readFile(source);
  const raw = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  const originalFetch = globalThis.fetch;
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");

  try {
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: { storage: { local: { get: async () => ({ "hubIndex:settings": { sourceUrl: source.href } }), set: async () => {} } } }
    });
    globalThis.fetch = async (url) => {
      assert.equal(url, source.href);
      return new Response(bytes);
    };
    const snapshot = await loadHubIndex();
    assert.equal(snapshot?.sourceUrl, source.href);
    assert.equal(snapshot.rows.length, raw.length);
    const disposable = raw.filter((row) => row.r === "disposable").length;
    const converted = raw.filter((row) => row.k === "converted").length;
    const expected = raw.filter((row) => row.r !== "disposable" && row.k !== "converted").length;
    const visible = recentHubIndexRows(snapshot.rows);
    assert.ok(disposable > 0);
    assert.equal(visible.length, expected);
    assert.ok(visible.every(({ row }) => row.r !== "disposable" && row.k !== "converted"));
    assert.equal(recentHubIndexRows(snapshot.rows, true).length, raw.length);
    assert.ok(visible.every(({ row }, index) => index === 0 || Date.parse(visible[index - 1].row.m) >= Date.parse(row.m)));

    const query = "スライド 第2回";
    const results = searchHubIndex(snapshot.rows, query);
    assert.ok(results.length > 0);
    assert.deepEqual(results, searchHubIndex(snapshot.rows, "第２回　スライド"));
    assert.ok(results.every(({ row }) => row.r !== "disposable" && row.k !== "converted"));

    const browseGroups = groupHubIndexMatches(snapshot.rows, visible);
    const searchGroups = groupHubIndexMatches(snapshot.rows, results);
    for (const groups of [browseGroups, searchGroups]) {
      // The shown row is a kept version and nothing kept in its group is newer.
      assert.ok(groups.every(({ row }) => row.r !== "disposable" && row.k !== "converted"));
      assert.ok(groups.every(({ row, olderRows = [] }) => olderRows.every((older) => Date.parse(older.m) <= Date.parse(row.m))));
      const keys = groups.map(({ row }) => row.gk).filter(Boolean);
      assert.equal(keys.length, new Set(keys).size);
    }
    assert.ok(searchGroups.length > 0);
    const started = performance.now();
    const index = buildHubBrowseIndex(browseGroups.map((match) => ({
      ...match, month: hubMonth(match.row),
      url: hubIndexRowUrl(match.row, snapshot.sourceUrl),
      identity: hubIndexIdentityFromPath(match.row.p)
    })), snapshot.rows, false);
    assert.ok(index.matches.every(({ url }) => url !== null));
    const prepMs = performance.now() - started;
    const navigation = readHubTree(index, null);
    const sources = navigation.categories.flatMap(({ value, sources }) =>
      sources.map((source) => ({ category: value, source: source.value, count: source.count })));
    const byCount = (left, right) => right.count - left.count;
    assert.equal(navigation.categories.reduce((count, category) => count + category.count, 0), browseGroups.length);
    assert.equal(sources.reduce((count, source) => count + source.count, 0), browseGroups.length);
    const queryTimings = [];
    for (const text of ["ス", "スラ", "スライド", "スライド 第", query]) {
      const begin = performance.now();
      const ids = new Set(searchHubIndex(snapshot.rows, text).map(({ row }) => row.i));
      const scoped = scopeHubBrowse(index, ids, new Set());
      readHubTree(index, new Set(scoped));
      queryTimings.push(Math.round((performance.now() - begin) * 10) / 10);
      if (text === query) assert.equal(scoped.length, searchGroups.length);
    }
    const treeTimings = [];
    for (const { category, source, count } of sources.sort(byCount).slice(0, 5)) {
      const begin = performance.now();
      const filtered = filterHubTree(index, null, { category, source, tags: [] });
      assert.equal(filtered.length, count);
      treeTimings.push(Math.round((performance.now() - begin) * 10) / 10);
    }
    console.log(JSON.stringify({
      rows: snapshot.rows.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      disposable, converted, visible: visible.length, query, matches: results.length,
      groupedRows: snapshot.rows.filter((row) => row.gk).length,
      browseGroups: browseGroups.length, searchGroups: searchGroups.length,
      standInGroups: browseGroups.filter(({ row }) => row.gl === false).length,
      categories: navigation.categories.length, sourceNodes: sources.length,
      tagKinds: navigation.tags.length, vocabulary: index.vocabulary.size,
      topCategories: navigation.categories.sort(byCount).slice(0, 5).map(({ value, count }) => ({ value, count })),
      topSources: sources.slice(0, 5), prepMs: Math.round(prepMs), queryTimings, treeTimings
    }));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalChrome) Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  }
});
