const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const api: typeof import("./bookmarkbar") = await import(new URL("./bookmarkbar.ts", import.meta.url).href);
type Node = chrome.bookmarks.BookmarkTreeNode;

function leaf(id: string): Node {
  return { id, title: `bm-${id}`, url: `https://example.com/${id}` };
}
function folder(id: string, children: Node[], extra: Partial<Node> = {}): Node {
  return { id, title: `folder-${id}`, children, ...extra };
}
function ids(nodes: Node[]): string[] {
  return nodes.map((n) => n.id);
}

test("collects every bookmarks-bar folder under the root and joins their children", () => {
  const tree = [
    folder("0", [
      folder("1", [leaf("a"), leaf("b")], { folderType: "bookmarks-bar", syncing: false }),
      folder("2", [leaf("c")], { folderType: "other", syncing: false }),
      folder("10", [leaf("d")], { folderType: "bookmarks-bar", syncing: true }),
      folder("11", [leaf("e")], { folderType: "other", syncing: true })
    ])
  ];
  assert.deepEqual(ids(api.bookmarkBarChildren(tree)), ["a", "b", "d"]);
});

test("a single bookmarks-bar folder works even when its id is not 1", () => {
  const tree = [folder("0", [folder("7", [leaf("a")], { folderType: "bookmarks-bar" }), folder("1", [leaf("zzz")], { folderType: "other" })])];
  assert.deepEqual(ids(api.bookmarkBarChildren(tree)), ["a"]);
});

test("without folderType (older Chrome) it falls back to id 1, then the first folder", () => {
  const withId1 = [folder("0", [folder("2", [leaf("x")]), folder("1", [leaf("a")])])];
  assert.deepEqual(ids(api.bookmarkBarChildren(withId1)), ["a"]);
  const noId1 = [folder("0", [leaf("top"), folder("5", [leaf("b")])])];
  assert.deepEqual(ids(api.bookmarkBarChildren(noId1)), ["b"]);
});

test("empty or missing tree gives an empty list", () => {
  assert.deepEqual(api.bookmarkBarChildren([]), []);
  assert.deepEqual(api.bookmarkBarChildren([folder("0", [])]), []);
});
