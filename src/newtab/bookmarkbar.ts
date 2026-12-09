type BookmarkNode = chrome.bookmarks.BookmarkTreeNode;

/**
 * 新しいタブの帯に出すブックマークバーの中身。
 * Chrome 134+ は `folderType: "bookmarks-bar"` のノードがルート直下に複数ありうる
 * (アカウント保存と端末のみで別々)。すべて集めて children をつなぐ。
 * folderType の無い古い Chrome では、id "1" (なければ最初のフォルダ) を使う。
 */
export function bookmarkBarChildren(tree: BookmarkNode[]): BookmarkNode[] {
  const rootChildren = tree[0]?.children ?? [];
  const bars = rootChildren.filter((node) => node.folderType === "bookmarks-bar");
  if (bars.length > 0) return bars.flatMap((bar) => bar.children ?? []);
  const legacy = rootChildren.find((node) => node.id === "1") ?? rootChildren.find((node) => !node.url);
  return legacy?.children ?? [];
}
