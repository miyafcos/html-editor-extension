const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const api: typeof import("./hubindex") = await import(new URL("./hubindex.ts", import.meta.url).href);
const tree: typeof import("./hubtree") = await import(new URL("./hubtree.ts", import.meta.url).href);
const tags: typeof import("./hubtags") = await import(new URL("./hubtags.ts", import.meta.url).href);
type HubIndexRow = import("./hubindex").HubIndexRow;

function row(id: number, patch: Partial<HubIndexRow> = {}): HubIndexRow {
  const i = id.toString(16).padStart(12, "0");
  return { i, t: "第2回の資料", d: "", c: "教材制作", g: [], m: "2026-12-07T00:00:00+09:00",
    p: "docs/教材__" + i + ".html", s: "第2回の制作", ...patch };
}

function browse(rows: HubIndexRow[], includeExcluded = false) {
  const matches = api.groupHubIndexMatches(rows, api.recentHubIndexRows(rows, includeExcluded), includeExcluded)
    .map((match) => ({ ...match, month: tree.hubMonth(match.row), identity: match.row.i, url: match.row.p }));
  return tree.buildHubBrowseIndex(matches, rows, includeExcluded);
}

test("tree counts and latest dates reflect the exclusion and search scope", () => {
  const newRow = row(1, { g: ["校正", "校正"] });
  const oct = row(2, { s: "別の制作", t: "下書き", m: "2026-10-01T12:00:00+09:00", g: ["校正"] });
  const nov = row(3, { c: "開発", m: "2026-11-05T00:00:00+09:00", g: ["開発"] });
  const disposable = row(4, { r: "disposable", s: "別の制作", m: "2026-12-08T00:00:00+09:00" });
  const converted = row(5, { k: "converted", c: "変換", s: "変換元", m: "2026-12-09T00:00:00+09:00" });
  const rows = [oct, disposable, nov, newRow, converted];
  const index = browse(rows);
  const { categories, tags } = tree.readHubTree(index, null);
  assert.deepEqual(categories.map(({ value, count, latest }) => [value, count, latest]), [
    ["教材制作", 2, newRow.m], ["開発", 1, nov.m]
  ]);
  assert.deepEqual(categories[0].sources.map(({ value, count, latest }) => [value, count, latest]), [
    ["第2回の制作", 1, newRow.m], ["別の制作", 1, oct.m]
  ]);
  assert.deepEqual(tags, [{ value: "校正", count: 2 }, { value: "開発", count: 1 }]);
  const included = tree.readHubTree(browse(rows, true), null);
  assert.equal(included.categories[0].value, "変換");
  assert.equal(included.categories[1].sources[0].latest, disposable.m);
  const ids = new Set(api.searchHubIndex(rows, "第２回　校正").map(({ row }) => row.i));
  const scope = new Set(tree.scopeHubBrowse(index, ids, new Set()));
  const filtered = tree.readHubTree(index, scope);
  assert.deepEqual(filtered.categories.map(({ value, count }) => [value, count]), [["教材制作", 1]]);
  assert.equal(filtered.categories[0].sources[0].value, "第2回の制作");
  assert.deepEqual(filtered.tags, [{ value: "校正", count: 1 }]);
});

test("search finds earlier copies under the latest kept copy and preserves ledger dedup", () => {
  const hidden = row(1, { gk: "group", r: "disposable", m: "2026-12-08T12:00:00+09:00" });
  const kept = row(2, { gk: "group", gl: false });
  const older = row(3, { gk: "group", gl: false, m: "2026-11-30T12:00:00+09:00", d: "赤入れ控え" });
  const index = browse([hidden, kept, older]);
  assert.deepEqual(tree.scopeHubBrowse(index, null, new Set([kept.i])), []);
  const matches = tree.scopeHubBrowse(index, new Set([older.i]), new Set([kept.i]));
  assert.equal(matches[0].row.i, kept.i);
  assert.deepEqual(matches[0].olderRows?.map(({ i }) => i), [older.i]);
});

test("month counts and layered search, class, source and tags keep newest first", () => {
  const dec = row(1, { g: ["校正", "数学"] });
  const lateNov = row(2, { g: ["校正", "数学"], m: "2026-11-30T23:00:00+09:00" });
  const old = row(3, { g: ["校正"], m: "2026-11-18T12:00:00+09:00" });
  const otherBranch = row(4, { g: ["校正", "数学"], s: "別の制作" });
  const index = browse([old, otherBranch, lateNov, dec]);
  const allowed = new Set(tree.scopeHubBrowse(index, new Set([dec.i, lateNov.i, otherBranch.i]), new Set()));
  const layout = tree.readHubTreeLayout({ category: dec.c, source: dec.s, tags: ["校正", "数学"], month: "2026-11" });
  const beforeMonth = tree.filterHubTree(index, allowed, layout);
  assert.deepEqual(beforeMonth.map(({ row }) => row.i), [dec.i, lateNov.i]);
  assert.deepEqual(tree.readHubMonths(index, new Set(beforeMonth)), [
    { value: "2026-12", count: 1 }, { value: "2026-11", count: 1 }
  ]);
  assert.deepEqual(beforeMonth.filter(({ month }) => month === layout.month).map(({ row }) => row.i), [lateNov.i]);
  assert.deepEqual(tree.readHubTreeLayout(JSON.parse(JSON.stringify(layout))), layout);
  assert.equal(tree.readHubTreeLayout({ month: "2026-00" }).month, null);
});

test("selection supports single, Ctrl toggle, Shift range, and Escape reset", () => {
  const order = ["d", "c", "b", "a"];
  const initial = tree.EMPTY_HUB_SELECTION;
  let selection = tree.selectHubDocument(initial, order, "c", false, false, 500);
  assert.deepEqual(selection.ids, ["c"]);
  selection = tree.selectHubDocument(selection, order, "a", true, false, 500);
  assert.deepEqual(selection.ids, ["c", "a"]);
  assert.equal(selection.focus, "a");
  selection = tree.selectHubDocument(selection, order, "b", false, true, 500);
  assert.deepEqual(selection.ids, ["b", "a"]);
  assert.equal(selection.anchor, "a");
  selection = tree.selectHubDocument(selection, order, "b", true, false, 500);
  assert.deepEqual(selection.ids, ["a"]);
  assert.deepEqual(tree.selectHubDocument(initial, order, "d", true, false, 500).ids, ["d"]);
  assert.ok(tree.selectHubDocument(selection, order, "d", false, true, 2).limited);
  assert.deepEqual(initial.ids, []);
});

test("tag suggestions use the full vocabulary and rank the current source first", () => {
  const focus = row(1, { g: ["校正済"] });
  const local = row(2, { g: ["校正待ち", "校正中"] });
  const elsewhere = row(3, { g: ["校正中", "確認"], s: "ほかの制作", r: "disposable" });
  const index = browse([focus, local, elsewhere]);
  assert.deepEqual(tree.suggestedHubTags(index, [focus], " 校正 "), ["校正中", "校正待ち"]);
  assert.deepEqual(tree.suggestedHubTags(index, [focus], "確"), ["確認"]);
});

test("related documents are nearest by time, with shared tag counts and sibling versions", () => {
  const focus = row(100, { g: ["校正"], gk: "same" });
  const older = row(101, { gk: "same", m: "2026-12-06T23:30:00+09:00" });
  const otherSource = row(102, { s: "別の制作", g: ["校正"], m: "2026-12-06T23:50:00+09:00" });
  const times = Array.from({ length: 10 }, (_, index) =>
    row(200 + index, { m: "2026-12-06T" + String(index).padStart(2, "0") + ":00:00+09:00" }));
  const index = browse([focus, older, otherSource, ...times]);
  const related = tree.relatedHubDocuments(index, focus, [focus.i], null, tree.readHubTreeLayout());
  assert.deepEqual(related.near.map(({ i }) => i), [older.i, ...times.slice(3).reverse().map(({ i }) => i)]);
  assert.deepEqual(related.sharedTags, [{ value: "校正", count: 2 }]);
  assert.deepEqual(related.versions.map(({ i }) => i), [older.i]);
});

test("tag changes are optimistic and leave the confirmed rows intact on request failure", async (t: any) => {
  const original = [row(1, { g: ["数Ｉ"] }), row(2), row(3, { g: ["そのまま"] })];
  const change = { ids: [original[0].i, original[1].i], add: ["校正"], remove: ["数I"] };
  const preview = tags.projectHubTagChanges(original, [change]);
  assert.deepEqual(preview.map(({ g }) => g), [["校正"], ["校正"], ["そのまま"]]);
  assert.equal(preview[2], original[2]);
  assert.deepEqual(original[0].g, ["数Ｉ"]);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 409 }));
  await assert.rejects(tags.writeHubTags(change), (error: unknown) => error instanceof tags.HubTagError && error.status === 409);
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), change);
  assert.deepEqual(original.map(({ g }) => g), [["数Ｉ"], [], ["そのまま"]]);
  const confirmed = tags.confirmHubTagChange(original, [
    { i: original[0].i, g: ["校正", "確認済み"] }, { i: original[1].i, g: ["校正"] }
  ]);
  assert.deepEqual(confirmed.map(({ g }) => g), [["校正", "確認済み"], ["校正"], ["そのまま"]]);
  assert.equal(tags.normalizedHubTag("　数Ｉ　"), "数I");
  assert.equal(tags.normalizedHubTag("校正\n"), null);
});

test("offline capability disables edits while the catalog remains browsable", async (t: any) => {
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  assert.deepEqual(await tags.readHubTagStatus(), { state: "offline" });
  const index = browse([row(1)]);
  assert.equal(tree.filterHubTree(index, null, tree.readHubTreeLayout()).length, 1);
  await assert.rejects(tags.writeHubTags({ ids: [row(1).i], add: ["校正"], remove: [] }),
    (error: unknown) => error instanceof tags.HubTagError && error.unavailable);
});

test("known NFKC spellings survive typed additions, removals and suggestions", () => {
  const original = [row(1, { g: ["情報Ⅰ", "SaitamaⅤ"] }), row(2)];
  const index = browse(original);
  const japanese = tags.preferredHubTag("　情報I　", index.vocabulary);
  const roman = tags.preferredHubTag(" SaitamaV ", index.vocabulary);
  assert.equal(japanese, "情報Ⅰ");
  assert.equal(roman, "SaitamaⅤ");
  assert.equal(tags.preferredHubTag("　新規Ａ　", index.vocabulary), "新規A");
  assert.deepEqual(tree.suggestedHubTags(index, [original[1]], "SaitamaV"), ["SaitamaⅤ"]);
  assert.deepEqual(tree.suggestedHubTags(index, [row(1, { g: ["SaitamaV"] })], "SaitamaV"), []);
  const ids = original.map(({ i }) => i);
  assert.deepEqual(tags.projectHubTagChanges(original, [
    { ids, add: [japanese!, roman!], remove: [] }
  ]).map(({ g }) => g), [["情報Ⅰ", "SaitamaⅤ"], ["情報Ⅰ", "SaitamaⅤ"]]);
  assert.deepEqual(tags.projectHubTagChanges(original, [
    { ids, add: [japanese!, roman!], remove: [] },
    { ids, add: [], remove: ["SaitamaV"] },
    { ids, add: ["新規"], remove: ["情報I"] }
  ]).map(({ g }) => g), [["新規"], ["新規"]]);
});

test("related tag count is the result count after replacing tags and keeping tree, search and month", () => {
  const focus = row(1, { g: ["校正", "数学"] });
  const same = row(2, { g: ["校正"] });
  const anotherMonth = row(3, { g: ["校正"], m: "2026-11-03T00:00:00+09:00" });
  const anotherSource = row(4, { g: ["校正"], s: "別の制作" });
  const outsideQuery = row(5, { g: ["校正"] });
  const index = browse([focus, same, anotherMonth, anotherSource, outsideQuery]);
  const scope = new Set(index.matches.filter(({ row }) => row !== outsideQuery));
  const layout = tree.readHubTreeLayout({ category: focus.c, source: focus.s, month: "2026-12", tags: ["数学"] });
  for (const { value, count } of tree.relatedHubDocuments(index, focus, [focus.i], scope, layout).sharedTags) {
    assert.equal(count, tree.filterHubMonth(tree.filterHubTree(index, scope, {
      ...layout, tags: [value]
    }), layout.month).length);
    assert.equal(count, value === "校正" ? 2 : 1);
  }
});

test("tag service distinguishes accepted, pending, confirmed and denied", async (t: any) => {
  const id = row(1).i;
  const change = { ids: [id], add: ["情報Ⅰ"], remove: [] };
  const responses = [
    Response.json({ queued: true, add: ["情報Ⅰ"] }, { status: 202 }),
    Response.json({ writable: true, pending: true }),
    Response.json({ writable: true }),
    Response.json([{ i: id, g: ["情報Ⅰ"] }]),
    new Response("", { status: 403 }),
    new Response("", { status: 403 })
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.deepEqual(await tags.writeHubTags(change), { status: 202, add: ["情報Ⅰ"] });
  assert.equal(JSON.parse(fetch.mock.calls[0].arguments[1].body).add[0], "情報Ⅰ");
  assert.deepEqual(await tags.readHubTagStatus(), { state: "ready", pending: true });
  assert.deepEqual(await tags.readHubTagStatus(), { state: "ready", pending: false });
  assert.deepEqual(await tags.writeHubTags(change), { status: 200, rows: [{ i: id, g: ["情報Ⅰ"] }] });
  assert.deepEqual(await tags.readHubTagStatus(), { state: "denied" });
  await assert.rejects(tags.writeHubTags(change), (error: unknown) => error instanceof tags.HubTagError && error.status === 403);
});
