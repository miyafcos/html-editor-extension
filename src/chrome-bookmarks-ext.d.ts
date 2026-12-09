// @types/chrome 0.0.287 predates the Chrome 134 bookmarks fields. Declare only what the
// new tab uses; remove this file when @types/chrome is bumped to a version that has them.
declare namespace chrome.bookmarks {
  interface BookmarkTreeNode {
    /** Chrome 134+. Set on the root's built-in folders. There can be several nodes of one type. */
    folderType?: "bookmarks-bar" | "other" | "mobile" | "managed" | undefined;
    /** Chrome 134+. true for the account-synced copy of a folder, false for the local-only one. */
    syncing?: boolean | undefined;
  }
}
