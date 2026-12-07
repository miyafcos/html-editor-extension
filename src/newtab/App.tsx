import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent } from "react";
import {
  NEW_TAB_INDEX_KEY,
  NEW_TAB_INDEX_VERSION_KEY,
  SERVICE_RULES_KEY,
  ensureSchemaV3,
  getEntry,
  getNewTabIndex,
  getServiceRules,
  patchEntry,
  putEntry,
  promoteServiceRules,
  readNewTabIndex,
  rebuildNewTabIndex,
  removeEntries,
  toNewTabIndexEntry
} from "../reporthub/repo";
import {
  CLOSESET_PREFIX,
  UNDO_KEY,
  formatCloseSetTime,
  listCloseSets,
  markCloseSetUrlsReopened,
  pruneCloseSets,
  putCloseSet,
  remainingCloseSetItems,
  removeCloseSet
} from "../reporthub/tabops";
import {
  DEFAULT_SETTINGS,
  FALLBACK_GROUP,
  type CloseSet,
  type NewTabIndexEntry,
  type ReportEntry,
  type ServiceRule,
  type ServiceRulesStore,
  type Settings,
  type UndoSnapshot
} from "../reporthub/types";
import {
  entryIdFromKey,
  fileName,
  inferGroup,
  inferService,
  matchServiceRule,
  normalizeTarget,
  parentDir,
  pathToFileUrl,
  serviceHostname
} from "../reporthub/url";
import { classifyKind, parseHubGroupTitle, planCloseAll, planDuplicateClose } from "../reporthub/tabpolicy";
import { ClockIcon, CloseAllIcon, CloseIcon, DocumentIcon, FolderIcon, PinIcon } from "./icons";
import {
  LocalSearchClientError,
  fileUrlToWindowsPath,
  localResultWindowsPath,
  localSearchClient,
  normalizeLocalSearchQuery,
  openTypedPath,
  parseTypedLocalPath,
  type LocalSearchResponse,
  type LocalSearchResult,
  type LocalSearchState,
  type TypedLocalPath
} from "./localsearch";
import { getHtmlPreview, initializePreviewCache, type HtmlPreviewData } from "./preview";
import type { HubIndexRow, HubIndexSnapshot } from "./hubindex";
import { HubBrowser } from "./HubBrowser";
import { buildHubBrowseIndex, filterHubMonth, filterHubTree, hubMonth, readHubTreeLayout, scopeHubBrowse, type HubTreeLayout } from "./hubtree";
import {
  confirmHubTagChange, HubTagError, projectHubTagChanges, readHubTagQueue, rememberHubTagQueue, writeHubTags,
  type HubTagChange, type HubTagQueue, type HubTagStatus
} from "./hubtags";
import { formatPreviewSize, rowMeta, S } from "./strings";

type Kind = ReportEntry["kind"];
type KindFilter = "all" | Kind;
type Band = "open" | "recent" | "later";
type CollapsibleBand = Band | "bookmarks" | "hubIndex" | "localSearch";

interface HubEntry extends NewTabIndexEntry {
  tabId?: number;
  windowId?: number;
  chromePinned?: boolean;
}

interface ToastState {
  text: string;
  undo?: { entry: HubEntry; ts: number };
  undoCloseSet?: CloseSet;
  undoCloseAll?: { ts: number; closeSetId?: string };
  durationMs?: number;
}

interface PreviewState {
  entry: HubEntry;
  serviceRule: ServiceRule | null;
  target: HTMLElement;
  anchorTop: number;
  left: number;
  top: number;
  source: "pointer" | "keyboard";
  html?: HtmlPreviewData;
  hubRow?: HubIndexRow | null;
}

type HubIndexModule = typeof import("./hubindex");

interface HubIndexState {
  api: HubIndexModule | null;
  snapshot: HubIndexSnapshot | null;
}

interface LocalSearchView {
  query: string;
  results: LocalSearchResult[];
  total: number | null;
  nextCursor: string | null;
  pages: number;
  status: "idle" | "loading" | "ready" | "config-missing" | "error";
  errorState: string | null;
}

const KINDS: Kind[] = ["web", "html", "pdf"];
const KIND_FILTERS: KindFilter[] = ["all", ...KINDS];
const BANDS: Band[] = ["open", "recent", "later"];
const COLLAPSIBLE_BANDS: CollapsibleBand[] = ["open", "recent", "bookmarks", "hubIndex", "localSearch", "later"];
const SILENT_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const LAYOUT_STORAGE_KEY = "tabhub:layout";
const PREVIEW_WIDTH = 460;
const PREVIEW_GAP = 10;
const PREVIEW_EDGE = 8;
const PREVIEW_HOVER_DELAY_MS = 200;
const LEDGER_MAINTENANCE_DELAY_MS = 1000;
const SETTINGS_STORAGE_KEY = "settings";
const META_STORAGE_KEY = "meta";

function emptyLocalSearchView(query = ""): LocalSearchView {
  return {
    query,
    results: [],
    total: null,
    nextCursor: null,
    pages: 0,
    status: "idle",
    errorState: null
  };
}

interface LayoutState {
  kind: KindFilter;
  collapsedBands: CollapsibleBand[];
  selectedServices: string[];
  selectedCategories: string[];
  includeExcludedHubIndex: boolean;
  hubTree: HubTreeLayout;
}

interface TabstripState {
  count: number;
  canCollapse: boolean;
  canExpand: boolean;
  duplicates: number;
  closeable: number;
}

interface NewTabBootstrap {
  settings: Settings;
  kindScope: KindFilter;
  schemaVersion: number;
  serviceRules: ServiceRulesStore | null;
  index: NewTabIndexEntry[] | null;
}

async function getNewTabBootstrap(): Promise<NewTabBootstrap> {
  const got = await chrome.storage.local.get([
    SETTINGS_STORAGE_KEY,
    META_STORAGE_KEY,
    SERVICE_RULES_KEY,
    NEW_TAB_INDEX_KEY,
    NEW_TAB_INDEX_VERSION_KEY
  ]);
  const storedSettings = got[SETTINGS_STORAGE_KEY] as (Partial<Settings> & { kindScope?: unknown }) | undefined;
  const storedKindScope = storedSettings?.kindScope;
  const storedMeta = got[META_STORAGE_KEY] as { schemaVersion?: unknown } | undefined;
  return {
    settings: { ...DEFAULT_SETTINGS, ...storedSettings },
    kindScope: KIND_FILTERS.includes(storedKindScope as KindFilter) ? storedKindScope as KindFilter : "all",
    schemaVersion: typeof storedMeta?.schemaVersion === "number" ? storedMeta.schemaVersion : 1,
    serviceRules: Object.prototype.hasOwnProperty.call(got, SERVICE_RULES_KEY)
      ? got[SERVICE_RULES_KEY] as ServiceRulesStore
      : null,
    index: readNewTabIndex(got)
  };
}

function readLayoutState(): LayoutState {
  const fallback: LayoutState = {
    kind: "all",
    collapsedBands: [],
    selectedServices: [],
    selectedCategories: [],
    includeExcludedHubIndex: false,
    hubTree: readHubTreeLayout()
  };
  try {
    const stored = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "null") as Partial<LayoutState> | null;
    if (!stored || !KIND_FILTERS.includes(stored.kind as KindFilter)) return fallback;
    const collapsedBands = Array.isArray(stored.collapsedBands)
      ? stored.collapsedBands.filter((band): band is CollapsibleBand =>
          COLLAPSIBLE_BANDS.includes(band as CollapsibleBand)
        )
      : [];
    const selectedServices = Array.isArray(stored.selectedServices)
      ? [...new Set(stored.selectedServices.filter((id): id is string => typeof id === "string"))]
      : [];
    const selectedCategories = Array.isArray(stored.selectedCategories)
      ? [...new Set(stored.selectedCategories
          .filter((category): category is string => typeof category === "string")
          .map((category) => category.trim().normalize("NFC"))
          .filter(Boolean))]
      : [];
    return {
      kind: stored.kind as KindFilter,
      collapsedBands: [...new Set(collapsedBands)],
      selectedServices,
      selectedCategories,
      includeExcludedHubIndex: stored.includeExcludedHubIndex === true,
      hubTree: readHubTreeLayout(stored.hubTree)
    };
  } catch {
    return fallback;
  }
}

async function getLedgerEntriesOnly(): Promise<ReportEntry[]> {
  const keys = (await chrome.storage.local.getKeys()).filter((key) => key.startsWith("entry:"));
  if (!keys.length) return [];
  const stored = await chrome.storage.local.get(keys);
  return keys.map((key) => stored[key]).filter((value): value is ReportEntry => Boolean(value && typeof value === "object"));
}

async function readOrRebuildNewTabIndex(): Promise<NewTabIndexEntry[]> {
  const stored = await getNewTabIndex();
  return stored ?? rebuildNewTabIndex(await getLedgerEntriesOnly());
}

function searchText(entry: HubEntry): string {
  return `${entry.title}\n${entry.group}\n${entry.path}\n${entry.key}`
    .toLowerCase()
    .normalize("NFC");
}

function faviconUrl(url: string): string {
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`);
}

function CollapseTabsIcon() {
  return (
    <svg className="tabstrip-action-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3" y="3" width="10" height="7" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6" y="10" width="11" height="7" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 13.5h3.8m0 0-1.5-1.5m1.5 1.5-1.5 1.5M16 6.5h-3.8m0 0 1.5-1.5m-1.5 1.5 1.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ExpandTabsIcon() {
  return (
    <svg className="tabstrip-action-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3" y="3" width="10" height="7" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6" y="10" width="11" height="7" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9.3 9.4 5 5.1m0 0v2.3m0-2.3h2.3M10.7 10.6 15 14.9m0 0v-2.3m0 2.3h-2.3" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CloseDuplicatesIcon() {
  return (
    <svg className="tabstrip-action-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3" y="3" width="10" height="9" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6" y="7" width="11" height="10" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m11.5 11.5 3 3m0-3-3 3" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// The SVG hex values below are the approved artwork from spec v0.15.1 and are
// the explicit exception to the rule that raw colors live only in :root.
function PdfTypeIcon() {
  return (
    <svg className="type-icon" data-type-icon="pdf" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 1h5.4L13 5.4v9.1a.9.9 0 0 1-.9.9H3.2a.9.9 0 0 1-.9-.9V1.9a.9.9 0 0 1 .9-.9z" fill="#d93025" />
      <path d="M8.6 1v3.5a.9.9 0 0 0 .9.9H13z" fill="#f6aea9" />
      <text x="7.7" y="12.6" fontSize="5.2" fontWeight="700" fill="#fff" textAnchor="middle"
        fontFamily="Segoe UI, Arial, sans-serif" letterSpacing="-.2">PDF</text>
    </svg>
  );
}

function HtmlTypeIcon() {
  return (
    <svg className="type-icon" data-type-icon="html" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 1h5.4L13 5.4v9.1a.9.9 0 0 1-.9.9H3.2a.9.9 0 0 1-.9-.9V1.9a.9.9 0 0 1 .9-.9z" fill="#12b5cb" />
      <path d="M8.6 1v3.5a.9.9 0 0 0 .9.9H13z" fill="#a1e4ed" />
      <path d="M6.1 8.3 4.7 10l1.4 1.7M9.5 8.3 10.9 10l-1.4 1.7"
        stroke="#fff" strokeWidth="1.15" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WebFallbackIcon() {
  return (
    <svg className="type-icon" data-type-icon="web-fallback" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.6" fill="none" stroke="#5f6368" strokeWidth="1.2" />
      <ellipse cx="8" cy="8" rx="2.9" ry="6.6" fill="none" stroke="#5f6368" strokeWidth="1.2" />
      <path d="M1.7 6h12.6M1.7 10h12.6" stroke="#5f6368" strokeWidth="1.2" />
    </svg>
  );
}

function ruleColorStyle(rule: ServiceRule | null): React.CSSProperties {
  return { backgroundColor: `var(${rule?.color ?? "--svc-other"})` };
}

function RemoteFavicon({ url }: { url: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (failedUrl === url) {
    return <WebFallbackIcon />;
  }
  return <img className="favicon" data-type-icon="web-favicon" src={faviconUrl(url)} alt="" onError={() => setFailedUrl(url)} />;
}

function Favicon({ url, rule, kind }: { url: string; rule: ServiceRule | null; kind?: Kind }) {
  if (kind === "pdf") return <PdfTypeIcon />;
  if (kind === "html") return <HtmlTypeIcon />;
  if (url.startsWith("file:")) {
    return <span className="favicon favicon-fallback" style={ruleColorStyle(rule)} aria-hidden="true" />;
  }
  return <RemoteFavicon url={url} />;
}

function rowExtension(entry: HubEntry): string | null {
  if (entry.kind !== "html" && entry.kind !== "pdf") return null;
  return entry.path.match(/\.(?:html?|pdf)$/i)?.[0].toLowerCase() ?? null;
}

function bookmarkBarChildren(tree: chrome.bookmarks.BookmarkTreeNode[]): chrome.bookmarks.BookmarkTreeNode[] {
  const rootChildren = tree[0]?.children ?? [];
  const bookmarkBar = rootChildren.find((node) => node.id === "1") ?? rootChildren.find((node) => !node.url);
  return bookmarkBar?.children ?? [];
}

function flattenBookmarks(nodes: chrome.bookmarks.BookmarkTreeNode[]): chrome.bookmarks.BookmarkTreeNode[] {
  return nodes.flatMap((node) => (node.url ? [node] : flattenBookmarks(node.children ?? [])));
}

function bookmarkSearchText(node: chrome.bookmarks.BookmarkTreeNode): string {
  return `${node.title}\n${node.url ?? ""}`.toLowerCase().normalize("NFC");
}

function BookmarkStrip({
  nodes,
  onOpen,
  getRule
}: {
  nodes: chrome.bookmarks.BookmarkTreeNode[];
  onOpen: (url: string) => void;
  getRule: (url: string) => ServiceRule | null;
}) {
  const [openPath, setOpenPath] = useState<chrome.bookmarks.BookmarkTreeNode[]>([]);
  const [menuLeft, setMenuLeft] = useState(0);
  const stripRef = useRef<HTMLElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const openTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusDropdownRef = useRef(false);
  const currentFolder = openPath.at(-1);

  useEffect(() => {
    if (!currentFolder) return;
    const closeOutside = (event: PointerEvent) => {
      if (!stripRef.current?.contains(event.target as Node)) setOpenPath([]);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        openTriggerRef.current?.focus();
        setOpenPath([]);
      }
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [currentFolder]);

  useEffect(() => {
    if (!currentFolder || !focusDropdownRef.current) return;
    focusDropdownRef.current = false;
    dropdownRef.current?.querySelector("button")?.focus();
  }, [currentFolder]);

  const toggleFolder = (node: chrome.bookmarks.BookmarkTreeNode, button: HTMLButtonElement) => {
    if (openPath[0]?.id === node.id) {
      setOpenPath([]);
      return;
    }
    const stripBox = stripRef.current?.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    if (stripBox) setMenuLeft(Math.max(0, Math.min(buttonBox.left - stripBox.left, stripBox.width - 280)));
    openTriggerRef.current = button;
    setOpenPath([node]);
  };

  return (
    <section className="bookmark-strip" data-testid="bookmark-strip" ref={stripRef}>
      <h2 aria-label={S.bookmarks.lead} title={S.bookmarks.lead}><span aria-hidden="true">⭐</span></h2>
      <div className="bookmark-chips" data-testid="bookmark-chips">
        {nodes.length ? (
          nodes.map((node) =>
            node.url ? (
              <button
                key={node.id}
                type="button"
                className="bookmark-chip bookmark-direct"
                data-testid={`bookmark-direct-${node.id}`}
                data-bookmark-id={node.id}
                title={node.title || node.url}
                onClick={() => onOpen(node.url!)}
              >
                <Favicon url={node.url} rule={getRule(node.url)} />
                <span>{node.title || node.url}</span>
              </button>
            ) : (
              <button
                key={node.id}
                type="button"
                className="bookmark-chip bookmark-folder"
                data-testid={`bookmark-folder-${node.id}`}
                data-bookmark-id={node.id}
                title={S.bookmarks.folderHint(node.title, node.children?.length ?? 0)}
                aria-expanded={openPath[0]?.id === node.id}
                aria-controls={openPath[0]?.id === node.id ? "bookmark-dropdown" : undefined}
                onClick={(event) => toggleFolder(node, event.currentTarget)}
              >
                <span>{node.title}</span>
                <span className="bookmark-caret" aria-hidden="true">▾</span>
              </button>
            )
          )
        ) : (
          <p>{S.bookmarks.empty}</p>
        )}
      </div>

      {currentFolder && (
        <div
          className="bookmark-dropdown"
          id="bookmark-dropdown"
          data-testid="bookmark-dropdown"
          role="region"
          aria-label={currentFolder.title}
          ref={dropdownRef}
          style={{ left: menuLeft }}
        >
          {openPath.length > 1 && (
            <button
              type="button"
              className="bookmark-dropdown-back"
              data-testid="bookmark-back"
              onClick={() => {
                focusDropdownRef.current = true;
                setOpenPath((current) => current.slice(0, -1));
              }}
            >
              <span aria-hidden="true">‹</span>
              <span>{S.bookmarks.back}</span>
            </button>
          )}
          {(currentFolder.children ?? []).map((node) =>
            node.url ? (
              <button
                key={node.id}
                type="button"
                className="bookmark-dropdown-link"
                data-testid={`bookmark-item-link-${node.id}`}
                onClick={() => {
                  setOpenPath([]);
                  onOpen(node.url!);
                }}
              >
                <Favicon url={node.url} rule={getRule(node.url)} />
                <span>{node.title || node.url}</span>
              </button>
            ) : (
              <button
                key={node.id}
                type="button"
                data-testid={`bookmark-item-folder-${node.id}`}
                onClick={() => {
                  focusDropdownRef.current = true;
                  setOpenPath((current) => [...current, node]);
                }}
              >
                <FolderIcon className="bookmark-dropdown-icon" />
                <span>{node.title}</span>
              </button>
            )
          )}
          {(currentFolder.children?.length ?? 0) === 0 && <p>{S.bookmarks.empty}</p>}
        </div>
      )}
    </section>
  );
}

function BookmarkResult({
  node,
  onOpen,
  getRule
}: {
  node: chrome.bookmarks.BookmarkTreeNode;
  onOpen: (url: string) => void;
  getRule: (url: string) => ServiceRule | null;
}) {
  const url = node.url!;
  return (
    <button
      type="button"
      className="bookmark-result"
      data-testid={`bookmark-search-${node.id}`}
      data-bookmark-id={node.id}
      title={`${node.title || url}\n${url}`}
      onClick={() => onOpen(url)}
    >
      <span className="bookmark-result-mark" aria-hidden="true">⭐</span>
      <Favicon url={url} rule={getRule(url)} />
      <span className="bookmark-result-copy">{node.title || url}</span>
    </button>
  );
}

function localResultExtension(name: string, kind?: LocalSearchResult["kind"]): string | null {
  if (kind === "directory") return null;
  return name.match(/\.[^.\\/]+$/)?.[0] ?? null;
}

function isCancelledLocalSearch(state: string | undefined): boolean {
  return state === "cancelled";
}

function localResultOpenable(result: LocalSearchResult): boolean {
  return result.kind === "file" && /\.(?:html?|pdf)$/i.test(result.name);
}

function localResultIcon(result: LocalSearchResult) {
  if (result.kind === "directory") return <FolderIcon className="type-icon" />;
  if (/\.html?$/i.test(result.name)) return <HtmlTypeIcon />;
  if (/\.pdf$/i.test(result.name)) return <PdfTypeIcon />;
  return <DocumentIcon className="type-icon" />;
}

function formatLocalModified(modified: string | null): string | null {
  if (!modified) return null;
  const value = new Date(modified);
  if (Number.isNaN(value.getTime())) return null;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/** Local calendar day as a sortable number, e.g. 20260907. */
function localDayKey(ms: number): number {
  const date = new Date(ms);
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

function localTypedPathOpenable(path: string): boolean {
  return /\.(?:html?|pdf)$/i.test(path);
}

function LocalPathRow({
  typed,
  error,
  onOpenFolder,
  onReveal,
  onOpenFile
}: {
  typed: TypedLocalPath;
  error: string | null;
  onOpenFolder: () => void;
  onReveal: () => void;
  onOpenFile: () => void;
}) {
  const openable = typed.kind === "file" && localTypedPathOpenable(typed.path);
  return (
    <>
      <article
        className="hub-row local-search-row local-path-row"
        data-testid="local-path-row"
        data-path-kind={typed.kind}
      >
        <FolderIcon className="type-icon" />
        {typed.kind === "directory" ? (
          <button
            type="button"
            className="local-path-action"
            data-testid="local-path-open"
            onClick={onOpenFolder}
          >
            <span className="local-search-name">
              <span className="row-title">{S.localSearch.openFolder(typed.path)}</span>
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="local-path-action"
              data-testid="local-path-reveal"
              onClick={onReveal}
            >
              <span className="local-search-name">
                <span className="row-title">{S.localSearch.revealPath(typed.path)}</span>
              </span>
            </button>
            {openable && (
              <button
                type="button"
                className="local-path-open-file"
                data-testid="local-path-open-file"
                onClick={onOpenFile}
              >
                {S.localSearch.openFile}
              </button>
            )}
          </>
        )}
      </article>
      {error && (
        <p className="local-path-error" data-testid="local-path-error">{error}</p>
      )}
    </>
  );
}

function LocalSearchRow({
  result,
  onOpen,
  onReveal
}: {
  result: LocalSearchResult;
  onOpen: (result: LocalSearchResult) => void;
  onReveal: (result: LocalSearchResult) => void;
}) {
  const extension = localResultExtension(result.name, result.kind);
  const stem = extension ? result.name.slice(0, -extension.length) : result.name;
  const metadata = [
    result.displayParent,
    formatLocalModified(result.modified),
    result.kind === "directory" || result.size == null ? null : formatPreviewSize(result.size)
  ].filter((value): value is string => Boolean(value)).join(" · ");
  const activate = () => onOpen(result);
  return (
    <article
      className="hub-row local-search-row"
      data-testid={`local-row-${result.resultId}`}
      data-local-result-id={result.resultId}
      role="button"
      tabIndex={0}
      title={`${result.name}\n${metadata}`}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      }}
    >
      {localResultIcon(result)}
      <span className="local-search-copy">
        <span className="local-search-name">
          <span className="row-title">{stem}</span>
          {extension && <span className="row-ext">{extension}</span>}
        </span>
        <span className="local-search-meta">{metadata}</span>
      </span>
      <span className="row-actions">
        <button
          type="button"
          data-testid={`local-reveal-${result.resultId}`}
          title={S.action.reveal}
          aria-label={S.action.reveal}
          onClick={(event) => {
            event.stopPropagation();
            onReveal(result);
          }}
        >
          <FolderIcon className="row-action-icon" />
        </button>
      </span>
    </article>
  );
}

function AppRow({
  entry,
  band,
  serviceRule,
  controlsReady,
  previewDescriptionId,
  actions = "full",
  onOpen,
  onLater,
  onPin,
  onReveal,
  onClose
}: {
  entry: HubEntry;
  band: Band;
  serviceRule: ServiceRule | null;
  controlsReady: boolean;
  previewDescriptionId?: string;
  actions?: "full" | "close-set";
  onOpen: (entry: HubEntry, band: Band) => void;
  onLater?: (entry: HubEntry, band: Band) => void;
  onPin?: (entry: HubEntry) => void;
  onReveal: (entry: HubEntry) => void;
  onClose: (entry: HubEntry, band: Band) => void;
}) {
  const openLabel = band === "open" ? S.action.switchTo : S.action.openNew;
  const extension = rowExtension(entry);
  const laterLabel = band === "later" ? S.action.laterUndo : S.action.later;
  const pinLabel = entry.pinned ? S.action.unpin : S.action.pin;
  // 「最近」 rows carry their last-open stamp and visit count inline. Close-set
  // rows are left out: their timestamp is the close moment, not a visit.
  const meta = band === "recent" && actions === "full" ? rowMeta(entry) : undefined;
  const rowLabel = `${openLabel}: ${entry.title}${meta ? S.rowMeta.label(meta.stamp, meta.visits) : ""}`;
  return (
    <article
      className={meta ? "hub-row has-meta" : "hub-row"}
      data-testid={`row-${band}-${entry.id}`}
      data-entry-id={entry.id}
      data-kind={entry.kind}
      data-service-id={serviceRule?.id ?? "other"}
      role="button"
      tabIndex={0}
      aria-label={rowLabel}
      aria-describedby={previewDescriptionId}
      onClick={() => onOpen(entry, band)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const rows = [...document.querySelectorAll<HTMLElement>(".hub-row")];
          const index = rows.indexOf(event.currentTarget);
          const target = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
          if (target) {
            event.preventDefault();
            target.focus();
          }
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(entry, band);
        }
      }}
    >
      <Favicon url={entry.url} rule={serviceRule} kind={entry.kind} />
      <span className="row-body">
        <span className="row-title">{entry.title || fileName(entry.path)}</span>
        {extension && <span className="row-ext">{extension}</span>}
      </span>
      {meta && (
        <span className="row-meta" data-testid={`meta-${entry.id}`}>
          <time className="row-meta-stamp" dateTime={meta.dateTime}>{meta.stamp}</time>
          <span className="row-meta-sep" aria-hidden="true">·</span>
          <span className="row-meta-visits">{meta.visits}</span>
        </span>
      )}
      {controlsReady && <span className="row-actions">
        {actions !== "close-set" && onLater && (
        <button
          type="button"
          data-testid={`later-${entry.id}`}
          data-state={band === "later" || entry.later ? "on" : "idle"}
          title={laterLabel}
          aria-label={laterLabel}
          onClick={(event) => {
            event.stopPropagation();
            onLater(entry, band);
          }}
        >
          <ClockIcon className="row-action-icon" />
        </button>
        )}
        {actions !== "close-set" && onPin && (
        <button
          type="button"
          className={`pin-action${entry.pinned ? " is-active" : ""}`}
          data-testid={`pin-${entry.id}`}
          data-state={entry.pinned ? "on" : "idle"}
          title={pinLabel}
          aria-label={pinLabel}
          aria-pressed={entry.pinned}
          onClick={(event) => {
            event.stopPropagation();
            onPin(entry);
          }}
        >
          <PinIcon className="row-action-icon" filled={entry.pinned} />
        </button>
        )}
        {(entry.kind === "html" || entry.kind === "pdf") && entry.url.startsWith("file:") && (
          <button
            type="button"
            data-testid={`reveal-${entry.id}`}
            title={S.action.reveal}
            aria-label={S.action.reveal}
            onClick={(event) => {
              event.stopPropagation();
              onReveal(entry);
            }}
          >
            <FolderIcon className="row-action-icon" />
          </button>
        )}
        <button
          type="button"
          className="icon-danger"
          data-testid={`remove-${entry.id}`}
          data-state="idle"
          title={S.action.remove}
          aria-label={S.action.remove}
          onClick={(event) => {
            event.stopPropagation();
            onClose(entry, band);
          }}
        >
          <CloseIcon className="row-action-icon" />
        </button>
      </span>}
    </article>
  );
}

interface HubGroup {
  key: string;
  name: string;
  kind: Kind;
  entries: HubEntry[];
}

function ledgerColumnCount(width = window.innerWidth): number {
  if (width <= 1050) return 2;
  if (width <= 1400) return 3;
  return 4;
}

function splitGroupColumns(groups: HubGroup[], columnCount: number, isCollapsed: (group: HubGroup) => boolean): HubGroup[][] {
  if (!groups.length) return [];
  const count = Math.min(columnCount, groups.length);
  const weights = groups.map((group) => 36 + (isCollapsed(group) ? 0 : group.entries.length * 24));
  const columns: HubGroup[][] = [];
  let index = 0;
  let remainingWeight = weights.reduce((sum, weight) => sum + weight, 0);
  for (let column = 0; column < count; column += 1) {
    if (column === count - 1) {
      columns.push(groups.slice(index));
      break;
    }
    const target = remainingWeight / (count - column);
    const start = index;
    let weight = 0;
    while (index < groups.length - (count - column - 1)) {
      const nextWeight = weights[index];
      if (index > start && Math.abs(target - weight) <= Math.abs(target - weight - nextWeight)) break;
      weight += nextWeight;
      index += 1;
    }
    columns.push(groups.slice(start, index));
    remainingWeight -= weight;
  }
  return columns;
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [index, setIndex] = useState<NewTabIndexEntry[]>([]);
  const [hubTagDraft, setHubTagDraft] = useState<HubTagChange | null>(null);
  const [hubTagQueue, setHubTagQueue] = useState(readHubTagQueue);
  const hubTagQueueRef = useRef(hubTagQueue);
  const tagRefreshRef = useRef<HubTagQueue | null>(null);
  const tagWriteRef = useRef(false);
  const [openTabs, setOpenTabs] = useState<HubEntry[]>([]);
  const [fullEntries, setFullEntries] = useState<NewTabIndexEntry[] | null>(null);
  const [bookmarkNodes, setBookmarkNodes] = useState<chrome.bookmarks.BookmarkTreeNode[]>([]);
  const [serviceRules, setServiceRules] = useState<ServiceRulesStore | null>(null);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<ToastState | null>(null);
  const [layout, setLayout] = useState<LayoutState>(readLayoutState);
  const { includeExcludedHubIndex, hubTree } = layout;
  // Hub rows are listed without a query in the default "all" view (no service filter) and in the HTML view.
  const hubBrowseKind = layout.kind === "html" || (layout.kind === "all" && layout.selectedServices.length === 0);
  const [kindScope, setKindScope] = useState<KindFilter>("all");
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [tabstripBusy, setTabstripBusy] = useState(false);
  const [tabstripState, setTabstripState] = useState<TabstripState>({
    count: 0,
    canCollapse: false,
    canExpand: false,
    duplicates: 0,
    closeable: 0
  });
  const [closeSets, setCloseSets] = useState<CloseSet[]>([]);
  // 「今日 / 昨日」 stamps on 「最近」 rows are computed at render time. Force a
  // render when the local calendar day changes (next midnight, or on returning
  // to a tab left open overnight) so the wording does not go stale.
  const [, setDayTick] = useState(0);
  const dayKeyRef = useRef(localDayKey(Date.now()));
  useEffect(() => {
    let timer: number | undefined;
    const refreshDay = () => {
      const key = localDayKey(Date.now());
      if (key === dayKeyRef.current) return;
      dayKeyRef.current = key;
      setDayTick((tick) => tick + 1);
    };
    const armMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
      timer = window.setTimeout(() => {
        refreshDay();
        armMidnight();
      }, nextMidnight - now.getTime() + 1000);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshDay();
    };
    armMidnight();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const [expandedCloseSetIds, setExpandedCloseSetIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [hubIndexState, setHubIndexState] = useState<HubIndexState | null>(null);
  const hubIndexPreviewRef = useRef<HubIndexSnapshot | null>(null);
  const [localHostState, setLocalHostState] = useState<LocalSearchState>(() => localSearchClient.getState());
  const [localSearchView, setLocalSearchView] = useState<LocalSearchView>(emptyLocalSearchView);
  const [localPathError, setLocalPathError] = useState<string | null>(null);
  const [ledgerPaths, setLedgerPaths] = useState<string[]>([]);
  const [columnCount, setColumnCount] = useState(ledgerColumnCount);
  const [controlsReady, setControlsReady] = useState(false);
  const fullLoadRef = useRef<Promise<NewTabIndexEntry[]> | null>(null);
  const hubIndexLoadRef = useRef<Promise<HubIndexState> | null>(null);
  const localSearchSequenceRef = useRef(0);
  const localMoreInFlightRef = useRef(false);
  const previewCardRef = useRef<HTMLElement>(null);
  const previewTimerRef = useRef<{ id: number; entryId: string } | null>(null);
  const previewEntriesRef = useRef<HubEntry[]>([]);

  const clearPreviewTimer = useCallback((entryId?: string) => {
    if (previewTimerRef.current == null) return;
    if (entryId && previewTimerRef.current.entryId !== entryId) return;
    window.clearTimeout(previewTimerRef.current.id);
    previewTimerRef.current = null;
  }, []);

  const showPreview = useCallback((
    entry: HubEntry,
    serviceRule: ServiceRule | null,
    target: HTMLElement,
    source: "pointer" | "keyboard"
  ) => {
    clearPreviewTimer();
    if (!target.isConnected) return;
    const rect = target.getBoundingClientRect();
    const preferredLeft = rect.right + PREVIEW_GAP + PREVIEW_WIDTH <= window.innerWidth - PREVIEW_EDGE
      ? rect.right + PREVIEW_GAP
      : rect.left - PREVIEW_GAP - PREVIEW_WIDTH;
    const left = Math.min(
      Math.max(PREVIEW_EDGE, preferredLeft),
      Math.max(PREVIEW_EDGE, window.innerWidth - PREVIEW_WIDTH - PREVIEW_EDGE)
    );
    setPreview({
      entry,
      serviceRule,
      target,
      anchorTop: rect.top,
      left,
      top: Math.max(PREVIEW_EDGE, rect.top),
      source
    });
    if (entry.kind === "html") {
      void getHtmlPreview(entry.id, entry.url)
        .then((html) => {
          setPreview((current) => current?.entry.id === entry.id ? { ...current, html } : current);
        });
      const hubIndexId = fileName(entry.path).match(/__([0-9a-f]{12})\.html$/i)?.[1];
      if (hubIndexId) {
        void import("./hubindex")
          .then(async (api) => {
            const stored = await chrome.storage.local.get([api.HUB_INDEX_CACHE_KEY, api.HUB_INDEX_SETTINGS_KEY]);
            return api.findHubIndexRowById(
              stored[api.HUB_INDEX_CACHE_KEY],
              hubIndexId,
              stored[api.HUB_INDEX_SETTINGS_KEY]
            ) ?? api.findHubIndexRowById(hubIndexPreviewRef.current, hubIndexId, stored[api.HUB_INDEX_SETTINGS_KEY]);
          })
          .catch(() => null)
          .then((hubRow) => {
            setPreview((current) => current?.entry.id === entry.id ? { ...current, hubRow } : current);
          });
      }
    }
  }, [clearPreviewTimer]);

  const schedulePreview = useCallback((entry: HubEntry, serviceRule: ServiceRule | null, target: HTMLElement) => {
    clearPreviewTimer();
    const id = window.setTimeout(() => {
      previewTimerRef.current = null;
      if (!target.isConnected || !target.matches(":hover")) return;
      showPreview(entry, serviceRule, target, "pointer");
    }, PREVIEW_HOVER_DELAY_MS);
    previewTimerRef.current = { id, entryId: entry.id };
  }, [clearPreviewTimer, showPreview]);

  const hidePreview = useCallback((entryId: string, keepVisible: boolean) => {
    clearPreviewTimer(entryId);
    if (keepVisible) return;
    setPreview((current) => current?.entry.id === entryId ? null : current);
  }, [clearPreviewTimer]);

  useLayoutEffect(() => {
    if (!preview || !previewCardRef.current) return;
    const card = previewCardRef.current;
    card.classList.toggle("is-overflowing", card.scrollHeight > card.clientHeight);
    const height = card.getBoundingClientRect().height;
    const maxTop = Math.max(PREVIEW_EDGE, window.innerHeight - height - PREVIEW_EDGE);
    const top = Math.min(Math.max(PREVIEW_EDGE, preview.anchorTop), maxTop);
    if (top === preview.top) return;
    setPreview((current) => current?.entry.id === preview.entry.id ? { ...current, top } : current);
  }, [preview]);

  const previewEntryId = preview?.entry.id;
  const previewTarget = preview?.target;
  useEffect(() => {
    if (!previewEntryId || !previewTarget) return;
    const hide = () => setPreview((current) => current?.entry.id === previewEntryId ? null : current);
    const hideOnScroll = () => hide();
    const hideIfDetached = () => {
      if (!previewTarget.isConnected) hide();
    };
    const observer = new MutationObserver(hideIfDetached);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", hide);
    window.addEventListener("scroll", hideOnScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", hide);
      window.removeEventListener("scroll", hideOnScroll, true);
    };
  }, [previewEntryId, previewTarget]);

  useEffect(() => () => {
    clearPreviewTimer();
  }, [clearPreviewTimer]);

  useEffect(() => {
    void initializePreviewCache();
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setControlsReady(true), 500);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    const update = () => setColumnCount((current) => {
      const next = ledgerColumnCount();
      return current === next ? current : next;
    });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const loadFullEntries = useCallback(async (): Promise<NewTabIndexEntry[]> => {
    if (fullLoadRef.current) return fullLoadRef.current;
    fullLoadRef.current = getLedgerEntriesOnly()
      .then((entries) => {
        setLedgerPaths(entries.map((entry) => entry.path));
        return entries.filter((entry) => !entry.archived).map(toNewTabIndexEntry);
      })
      .then((entries) => {
        setFullEntries(entries);
        return entries;
      })
      .finally(() => {
        fullLoadRef.current = null;
      });
    return fullLoadRef.current;
  }, []);

  const ensureHubIndex = useCallback(async (): Promise<HubIndexState> => {
    if (hubIndexState?.api && hubIndexState.snapshot && hubIndexState.api.isHubIndexSnapshotFresh(hubIndexState.snapshot)) {
      return hubIndexState;
    }
    if (hubIndexState && (!hubIndexState.api || !hubIndexState.snapshot)) return hubIndexState;
    if (hubIndexLoadRef.current) return hubIndexLoadRef.current;
    const request = import("./hubindex")
      .then(async (api): Promise<HubIndexState> => ({ api, snapshot: await api.loadHubIndex() }))
      .catch((): HubIndexState => ({ api: null, snapshot: null }))
      .then((state) => {
        setHubIndexState(state);
        return state;
      })
      .finally(() => {
        hubIndexLoadRef.current = null;
      });
    hubIndexLoadRef.current = request;
    return request;
  }, [hubIndexState]);

  const readBookmarks = useCallback(async () => {
    const tree = await chrome.bookmarks.getTree();
    return bookmarkBarChildren(tree);
  }, []);
  const loadBookmarks = useCallback(async () => setBookmarkNodes(await readBookmarks()), [readBookmarks]);

  const readTabs = useCallback(async (currentSettings: Settings, rules: ServiceRule[]) => {
    const tabs = await chrome.tabs.query({});
    return (await Promise.all(tabs.map(async (tab): Promise<HubEntry | null> => {
      const norm = normalizeTarget(tab.url, currentSettings);
      if (!norm || tab.id == null) return null;
      const id = await entryIdFromKey(norm.key);
      return {
        id,
        url: norm.url,
        path: norm.path,
        key: norm.key,
        title: tab.title || fileName(norm.path),
        group: inferGroup(norm.path, currentSettings.groupRules),
        lastSeenAt: tab.lastAccessed ?? Date.now(),
        visitCount: 0,
        pinned: false,
        archived: false,
        kind: norm.kind,
        service: inferService(norm.url, norm.kind, rules),
        later: false,
        laterAt: null,
        tabId: tab.id,
        windowId: tab.windowId,
        chromePinned: tab.pinned
      };
    }))).filter((entry): entry is HubEntry => entry !== null);
  }, []);
  const loadTabs = useCallback(
    async (currentSettings: Settings, rules: ServiceRule[]) => setOpenTabs(await readTabs(currentSettings, rules)),
    [readTabs]
  );

  const refreshTabstripState = useCallback(async () => {
    const hubTab = await chrome.tabs.getCurrent();
    if (hubTab?.id == null || hubTab.windowId == null) return;
    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({ windowId: hubTab.windowId }),
      chrome.tabGroups.query({ windowId: hubTab.windowId })
    ]);
    const groupsById = new Map(groups.map((group) => [group.id, group]));
    const ownedGroupIds = new Set(
      groups.filter((group) => parseHubGroupTitle(group.title) != null).map((group) => group.id)
    );
    const duplicatePlan = planDuplicateClose(
      tabs.flatMap((tab) =>
        tab.id == null || !tab.url
          ? []
          : [{
              id: tab.id,
              url: tab.url,
              pendingUrl: tab.pendingUrl,
              active: tab.active,
              pinned: tab.pinned,
              audible: tab.audible,
              windowId: tab.windowId,
              groupId: tab.groupId,
              lastAccessed: tab.lastAccessed
            }]
      ),
      { hubTabId: hubTab.id, ownedGroupIds, editingByTabId: new Map(), kindScope }
    );
    const duplicateCandidateIds = new Set<number>();
    for (const group of duplicatePlan) {
      for (const tab of group.close) duplicateCandidateIds.add(tab.id);
      const hasKnownProtection = group.protectedTabs.some(({ reason }) => reason !== "editing-unknown");
      for (const { tab, reason } of group.protectedTabs) {
        if (reason === "editing-unknown" && (hasKnownProtection || tab.id !== group.keep.id)) {
          duplicateCandidateIds.add(tab.id);
        }
      }
    }
    const scopedTabs = tabs.filter((tab) => {
      const kind = classifyKind(tab.url);
      return tab.id !== hubTab.id && !tab.pinned && kind != null && (kindScope === "all" || kind === kindScope);
    });
    const canExpand = groups.some((group) => {
      const kind = parseHubGroupTitle(group.title);
      return group.collapsed && kind != null && (kindScope === "all" || kind === kindScope);
    });
    const closeAllPlan = planCloseAll(
      tabs.flatMap((tab) =>
        tab.id == null || !tab.url
          ? []
          : [{
              id: tab.id,
              url: tab.url,
              pendingUrl: tab.pendingUrl,
              active: tab.active,
              pinned: tab.pinned,
              audible: tab.audible,
              windowId: tab.windowId,
              groupId: tab.groupId,
              lastAccessed: tab.lastAccessed
            }]
      ),
      { hubTabId: hubTab.id, ownedGroupIds, editingByTabId: new Map(), kindScope }
    );
    const closeable = closeAllPlan.close.length
      + closeAllPlan.protectedTabs.filter(({ reason }) => reason === "editing-unknown").length;
    setTabstripState({
      count: scopedTabs.length,
      canCollapse: scopedTabs.some((tab) => !groupsById.get(tab.groupId)?.collapsed),
      canExpand,
      duplicates: duplicateCandidateIds.size,
      closeable
    });
  }, [kindScope]);

  useEffect(() => {
    document.title = S.documentTitle;
    let cancelled = false;
    void (async () => {
      const bookmarksPromise = readBookmarks();
      const bootstrap = await getNewTabBootstrap();
      const needsMigration = bootstrap.schemaVersion !== 3 || !bootstrap.serviceRules;
      const schemaPromise = needsMigration ? ensureSchemaV3() : Promise.resolve();
      const currentRules: ServiceRulesStore = bootstrap.serviceRules ?? await schemaPromise.then(() => getServiceRules());
      await schemaPromise;
      if (cancelled) return;
      const [initialTabs, initialBookmarks, initialIndex] = await Promise.all([
        readTabs(bootstrap.settings, currentRules.rules),
        bookmarksPromise,
        !needsMigration && bootstrap.index ? bootstrap.index : readOrRebuildNewTabIndex()
      ]);
      if (cancelled) return;
      setSettings(bootstrap.settings);
      setKindScope(bootstrap.kindScope);
      setServiceRules(currentRules);
      setIndex(initialIndex);
      setOpenTabs(initialTabs);
      setBookmarkNodes(initialBookmarks);
      await pruneCloseSets();
      if (!cancelled) setCloseSets(await listCloseSets());
      await new Promise<void>((resolve) => window.setTimeout(resolve, LEDGER_MAINTENANCE_DELAY_MS));
      if (cancelled) return;
      const entries = await getLedgerEntriesOnly();
      const promotedRules = await promoteServiceRules(entries);
      if (!cancelled && promotedRules.rules.length !== currentRules.rules.length) setServiceRules(promotedRules);
    })();
    return () => {
      cancelled = true;
    };
  }, [readBookmarks, readTabs]);

  useEffect(() => {
    if (!settings) return;
    const storageHandler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[NEW_TAB_INDEX_KEY]) {
        setFullEntries(null);
        void readOrRebuildNewTabIndex().then(setIndex);
      }
      if (area === "local" && changes[SERVICE_RULES_KEY]?.newValue) {
        setServiceRules(changes[SERVICE_RULES_KEY].newValue as ServiceRulesStore);
      }
      if (area === "local" && changes[SETTINGS_STORAGE_KEY]?.newValue) {
        const next = changes[SETTINGS_STORAGE_KEY].newValue as { kindScope?: unknown };
        setKindScope(KIND_FILTERS.includes(next.kindScope as KindFilter) ? next.kindScope as KindFilter : "all");
      }
      if (area === "local" && Object.keys(changes).some((key) => key.startsWith(CLOSESET_PREFIX))) {
        void listCloseSets().then(setCloseSets);
      }
    };
    let tabstripRefreshTimer: number | null = null;
    const scheduleTabstripRefresh = () => {
      if (tabstripRefreshTimer != null) window.clearTimeout(tabstripRefreshTimer);
      tabstripRefreshTimer = window.setTimeout(() => {
        tabstripRefreshTimer = null;
        void refreshTabstripState();
      }, 200);
    };
    const tabHandler = () => {
      if (serviceRules) void loadTabs(settings, serviceRules.rules);
      scheduleTabstripRefresh();
    };
    void refreshTabstripState();
    chrome.storage.onChanged.addListener(storageHandler);
    chrome.tabs.onCreated.addListener(tabHandler);
    chrome.tabs.onRemoved.addListener(tabHandler);
    chrome.tabs.onUpdated.addListener(tabHandler);
    chrome.tabs.onAttached.addListener(tabHandler);
    chrome.tabs.onDetached.addListener(tabHandler);
    return () => {
      if (tabstripRefreshTimer != null) window.clearTimeout(tabstripRefreshTimer);
      chrome.storage.onChanged.removeListener(storageHandler);
      chrome.tabs.onCreated.removeListener(tabHandler);
      chrome.tabs.onRemoved.removeListener(tabHandler);
      chrome.tabs.onUpdated.removeListener(tabHandler);
      chrome.tabs.onAttached.removeListener(tabHandler);
      chrome.tabs.onDetached.removeListener(tabHandler);
    };
  }, [loadTabs, refreshTabstripState, serviceRules, settings]);

  useEffect(() => {
    const refreshBookmarks = () => void loadBookmarks();
    chrome.bookmarks.onCreated.addListener(refreshBookmarks);
    chrome.bookmarks.onChanged.addListener(refreshBookmarks);
    chrome.bookmarks.onRemoved.addListener(refreshBookmarks);
    chrome.bookmarks.onMoved.addListener(refreshBookmarks);
    return () => {
      chrome.bookmarks.onCreated.removeListener(refreshBookmarks);
      chrome.bookmarks.onChanged.removeListener(refreshBookmarks);
      chrome.bookmarks.onRemoved.removeListener(refreshBookmarks);
      chrome.bookmarks.onMoved.removeListener(refreshBookmarks);
    };
  }, [loadBookmarks]);

  useEffect(() => localSearchClient.onStateChange(setLocalHostState), []);

  useEffect(() => {
    if (!toast?.durationMs) return;
    const timer = window.setTimeout(() => setToast(null), toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Browsing the HTML view lists hub rows without a query, so it needs the same data as a search.
  useEffect(() => {
    if ((!query.trim() && !hubBrowseKind) || fullEntries) return;
    void loadFullEntries();
  }, [fullEntries, hubBrowseKind, loadFullEntries, query]);

  useEffect(() => {
    if (!query.trim() && !hubBrowseKind) return;
    void ensureHubIndex();
  }, [ensureHubIndex, hubBrowseKind, query]);

  useEffect(() => {
    setLocalPathError(null);
  }, [query]);

  useEffect(() => {
    const normalized = normalizeLocalSearchQuery(query);
    const sequence = ++localSearchSequenceRef.current;
    if (!normalized) {
      localSearchClient.cancelInflight();
      localMoreInFlightRef.current = false;
      setLocalSearchView(emptyLocalSearchView());
      return;
    }
    localMoreInFlightRef.current = false;

    setLocalSearchView({
      ...emptyLocalSearchView(normalized),
      status: "loading"
    });
    let launched = false;
    const timer = window.setTimeout(() => {
      launched = true;
      void Promise.allSettled([
        localSearchClient.search(normalized, 20),
        localSearchClient.count(normalized)
      ]).then(([searchOutcome, countOutcome]) => {
        if (localSearchSequenceRef.current !== sequence) return;
        if (searchOutcome.status === "rejected") {
          const failureState = searchOutcome.reason instanceof LocalSearchClientError
            ? searchOutcome.reason.state
            : localSearchClient.getState();
          if (isCancelledLocalSearch(failureState)) return;
          setLocalSearchView({
            ...emptyLocalSearchView(normalized),
            status: failureState === "config-missing" ? "config-missing" : "error",
            errorState: failureState
          });
          return;
        }

        const searchResponse = searchOutcome.value;
        if (!searchResponse.ok) {
          const failureState = searchResponse.state ?? "error";
          if (isCancelledLocalSearch(failureState)) return;
          setLocalSearchView({
            ...emptyLocalSearchView(normalized),
            status: failureState === "config-missing" ? "config-missing" : "error",
            errorState: failureState
          });
          return;
        }

        if (countOutcome.status === "rejected") {
          const failureState = countOutcome.reason instanceof LocalSearchClientError
            ? countOutcome.reason.state
            : localSearchClient.getState();
          if (isCancelledLocalSearch(failureState)) return;
          const results = searchResponse.results ?? [];
          setLocalSearchView({
            query: normalized,
            results,
            total: null,
            nextCursor: searchResponse.nextCursor ?? null,
            pages: 1,
            status: "ready",
            errorState: null
          });
          return;
        }
        const countResponse = countOutcome.value;
        if (!countResponse.ok) {
          const failureState = countResponse.state ?? "error";
          if (isCancelledLocalSearch(failureState)) return;
          const results = searchResponse.results ?? [];
          setLocalSearchView({
            query: normalized,
            results,
            total: null,
            nextCursor: searchResponse.nextCursor ?? null,
            pages: 1,
            status: "ready",
            errorState: null
          });
          return;
        }
        const total = countResponse.total?.kind === "exact"
          && typeof countResponse.total.value === "number"
          ? countResponse.total.value
          : null;
        setLocalSearchView({
          query: normalized,
          results: searchResponse.results ?? [],
          total,
          nextCursor: searchResponse.nextCursor ?? null,
          pages: 1,
          status: "ready",
          errorState: null
        });
      });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      if (!launched) return;
      localSearchClient.cancelInflight();
    };
  }, [query]);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Keep the in-memory layout usable when local storage is unavailable.
    }
  }, [layout]);

  useEffect(() => {
    hubIndexPreviewRef.current = hubIndexState?.snapshot ?? null;
  }, [hubIndexState]);

  const merged = useMemo(() => {
    const base = query.trim() && fullEntries ? fullEntries : index;
    const byKey = new Map<string, HubEntry>(base.map((entry) => [entry.key, entry]));
    for (const tab of openTabs) {
      const stored = byKey.get(tab.key);
      byKey.set(
        tab.key,
        stored
          ? {
              ...stored,
              url: tab.url,
              title: tab.title || stored.title,
              tabId: tab.tabId,
              windowId: tab.windowId,
              chromePinned: tab.chromePinned
            }
          : tab
      );
    }
    const needle = query.trim().toLowerCase().normalize("NFC");
    return [...byKey.values()].filter((entry) => !needle || searchText(entry).includes(needle));
  }, [fullEntries, index, openTabs, query]);

  const bookmarkEntries = useMemo(() => flattenBookmarks(bookmarkNodes), [bookmarkNodes]);
  const bookmarkMatches = useMemo(() => {
    const needle = query.trim().toLowerCase().normalize("NFC");
    return needle ? bookmarkEntries.filter((node) => bookmarkSearchText(node).includes(needle)) : [];
  }, [bookmarkEntries, query]);

  const openKeys = useMemo(() => new Set(openTabs.map((entry) => entry.key)), [openTabs]);
  const visibleByBand = useCallback(
    (entry: HubEntry, band: Band) => {
      if (band === "open") return entry.tabId != null;
      if (band === "later") return entry.later;
      if (entry.later || openKeys.has(entry.key)) return false;
      if (query.trim()) return true;
      return entry.pinned || Date.now() - entry.lastSeenAt < SILENT_AFTER_MS;
    },
    [openKeys, query]
  );

  const visibleEntries = useMemo(
    () => merged.filter((entry) => BANDS.some((band) => visibleByBand(entry, band))),
    [merged, visibleByBand]
  );
  previewEntriesRef.current = visibleEntries;

  const kindCounts = useMemo(() => {
    const counts = { all: visibleEntries.length, web: 0, html: 0, pdf: 0 };
    for (const entry of visibleEntries) counts[entry.kind] += 1;
    return counts;
  }, [visibleEntries]);

  const fallbackServiceRule = useMemo(
    () => serviceRules?.rules.find((rule) => rule.id === "other") ?? null,
    [serviceRules]
  );
  const getRuleForUrl = useCallback(
    (url: string) => matchServiceRule(url, serviceRules?.rules ?? []) ?? fallbackServiceRule,
    [fallbackServiceRule, serviceRules]
  );
  const getRuleForEntry = useCallback(
    (entry: HubEntry) => entry.kind === "web" ? getRuleForUrl(entry.url) : fallbackServiceRule,
    [fallbackServiceRule, getRuleForUrl]
  );
  const getPreviewRule = useCallback(
    (entry: HubEntry) => /^https?:\/\//i.test(entry.url) ? getRuleForUrl(entry.url) : getRuleForEntry(entry),
    [getRuleForEntry, getRuleForUrl]
  );
  const previewRow = useCallback((target: EventTarget | null) => {
    return target instanceof Element ? target.closest<HTMLElement>(".hub-row[data-entry-id]") : null;
  }, []);
  const previewEntryForRow = useCallback((row: HTMLElement) => {
    const entryId = row.dataset.entryId;
    return entryId ? previewEntriesRef.current.find((entry) => entry.id === entryId) ?? null : null;
  }, []);
  const handlePreviewMouseOver = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const row = previewRow(event.target);
    if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
    const entry = previewEntryForRow(row);
    if (entry) schedulePreview(entry, getPreviewRule(entry), row);
  }, [getPreviewRule, previewEntryForRow, previewRow, schedulePreview]);
  const handlePreviewMouseOut = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const row = previewRow(event.target);
    if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
    const entryId = row.dataset.entryId ?? "";
    const keepKeyboard = preview?.source === "keyboard" && preview.entry.id === entryId;
    hidePreview(entryId, keepKeyboard);
  }, [hidePreview, preview, previewRow]);
  const handlePreviewFocus = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const row = previewRow(event.target);
    if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
    const entry = previewEntryForRow(row);
    if (entry) showPreview(entry, getPreviewRule(entry), row, "keyboard");
  }, [getPreviewRule, previewEntryForRow, previewRow, showPreview]);
  const handlePreviewBlur = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const row = previewRow(event.target);
    if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
    hidePreview(row.dataset.entryId ?? "", row.matches(":hover"));
  }, [hidePreview, previewRow]);

  const kindFilteredEntries = useMemo(
    () =>
      layout.kind === "all"
        ? visibleEntries
        : visibleEntries.filter((entry) => entry.kind === layout.kind),
    [layout.kind, visibleEntries]
  );

  const serviceChips = useMemo(() => {
    if (!serviceRules) return [];
    const counts = new Map<string, number>();
    for (const entry of kindFilteredEntries) {
      if (entry.kind !== "web") continue;
      const id = getRuleForEntry(entry)?.id ?? "other";
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const order = new Map(serviceRules.rules.map((rule, index) => [rule.id, index]));
    return serviceRules.rules
      .filter((rule) => (counts.get(rule.id) ?? 0) > 0)
      .map((rule) => ({ rule, count: counts.get(rule.id) ?? 0 }))
      .sort((left, right) => right.count - left.count || (order.get(left.rule.id) ?? 0) - (order.get(right.rule.id) ?? 0));
  }, [getRuleForEntry, kindFilteredEntries, serviceRules]);

  const serviceFilteredEntries = useMemo(() => {
    const selected = new Set(layout.selectedServices);
    if (!selected.size || layout.kind === "html" || layout.kind === "pdf") return kindFilteredEntries;
    return kindFilteredEntries.filter(
      (entry) => entry.kind === "web" && selected.has(getRuleForEntry(entry)?.id ?? "other")
    );
  }, [getRuleForEntry, kindFilteredEntries, layout.kind, layout.selectedServices]);

  const hubIndexApi = hubIndexState?.api;
  const hubIndexSnapshot = hubIndexState?.snapshot;
  const hubIndexSourceUrl = hubIndexSnapshot?.sourceUrl;
  const resolveHubIndexUrl = useCallback((row: HubIndexRow) => {
    return hubIndexApi && hubIndexSourceUrl ? hubIndexApi.hubIndexRowUrl(row, hubIndexSourceUrl) : null;
  }, [hubIndexApi, hubIndexSourceUrl]);
  const hubLedgerIdentities = useMemo(() => {
    const identities = new Set<string>();
    if (!hubIndexApi) return identities;
    for (const path of [...ledgerPaths, ...openTabs.map((entry) => entry.path)]) {
      const identity = hubIndexApi.hubIndexIdentityFromPath(path);
      if (identity) identities.add(identity);
    }
    return identities;
  }, [hubIndexApi, ledgerPaths, openTabs]);

  const snapshotRows = hubIndexSnapshot?.rows;
  const pendingForCatalog = hubTagQueue?.sourceUrl === hubIndexSourceUrl ? hubTagQueue : null;
  const hubRows = useMemo(() => {
    if (!snapshotRows) return undefined;
    const changes = pendingForCatalog?.changes ?? [];
    return projectHubTagChanges(snapshotRows, hubTagDraft ? [...changes, hubTagDraft] : changes);
  }, [snapshotRows, pendingForCatalog, hubTagDraft]);
  const hubBrowseReady = hubBrowseKind && fullEntries !== null;
  const hubIndexCatalog = useMemo(() => {
    if (!hubBrowseReady || !hubIndexApi || !hubRows?.length) return null;
    const recent = hubIndexApi.recentHubIndexRows(hubRows, includeExcludedHubIndex);
    const matches = hubIndexApi.groupHubIndexMatches(hubRows, recent, includeExcludedHubIndex).flatMap((match) => {
      const url = resolveHubIndexUrl(match.row);
      if (!url) return [];
      return [{ ...match, url, month: hubMonth(match.row), identity: hubIndexApi.hubIndexIdentityFromPath(match.row.p) }];
    });
    return buildHubBrowseIndex(matches, hubRows, includeExcludedHubIndex);
  }, [hubBrowseReady, hubIndexApi, hubRows, includeExcludedHubIndex, resolveHubIndexUrl]);

  const hubSearchIds = useMemo(() => {
    if (!query.trim() || !hubIndexCatalog || !hubIndexApi || !hubRows) return null;
    return new Set(hubIndexApi.searchHubIndex(hubRows, query, includeExcludedHubIndex).map(({ row }) => row.i));
  }, [hubIndexApi, hubIndexCatalog, hubRows, query, includeExcludedHubIndex]);

  const hubIndexMatches = useMemo(() =>
    hubIndexCatalog ? scopeHubBrowse(hubIndexCatalog, hubSearchIds, hubLedgerIdentities) : [],
    [hubIndexCatalog, hubSearchIds, hubLedgerIdentities]);

  const categoryChips = useMemo(() => {
    if (!query.trim() && layout.selectedCategories.length === 0 && !hubBrowseKind) return [];
    const counts = new Map<string, number>();
    if (layout.kind !== "web") {
      for (const entry of serviceFilteredEntries) {
        if (entry.kind === "web") continue;
        const category = entry.group.trim().normalize("NFC");
        if (category) counts.set(category, (counts.get(category) ?? 0) + 1);
      }
      for (const match of hubIndexMatches) {
        const category = match.row.c;
        if (category) counts.set(category, (counts.get(category) ?? 0) + 1);
      }
      for (const category of layout.selectedCategories) {
        if (!counts.has(category)) counts.set(category, 0);
      }
    }
    return [...counts]
      .map(([category, count]) => ({ category, count }))
      .sort((left, right) => right.count - left.count || left.category.localeCompare(right.category));
  }, [hubBrowseKind, hubIndexMatches, layout.kind, layout.selectedCategories, query, serviceFilteredEntries]);

  const filteredEntries = useMemo(() => {
    if (layout.kind === "web" || layout.selectedCategories.length === 0) return serviceFilteredEntries;
    const selected = new Set(layout.selectedCategories);
    return serviceFilteredEntries.filter((entry) => selected.has(entry.group.trim().normalize("NFC")));
  }, [layout.kind, layout.selectedCategories, serviceFilteredEntries]);

  const hubTreeScope = useMemo(() => {
    if (!hubIndexCatalog) return null;
    const selected = new Set(layout.selectedCategories);
    const candidates = selected.size ? hubIndexMatches.filter(({ row }) => selected.has(row.c)) : hubIndexMatches;
    return candidates.length === hubIndexCatalog.matches.length ? null : new Set(candidates);
  }, [hubIndexCatalog, hubIndexMatches, layout.selectedCategories]);
  const { category: treeCategory, source: treeSource, tags: treeTags, month: treeMonth } = hubTree;
  const hubIndexBeforeMonth = useMemo(() => hubIndexCatalog
    ? filterHubTree(hubIndexCatalog, hubTreeScope, { category: treeCategory, source: treeSource, tags: treeTags })
    : [], [hubIndexCatalog, hubTreeScope, treeCategory, treeSource, treeTags]);
  const filteredHubIndexMatches = useMemo(() => filterHubMonth(hubIndexBeforeMonth, treeMonth),
    [hubIndexBeforeMonth, treeMonth]);
  const showHubIndexBand = hubIndexCatalog !== null;

  const rowsByBand = useMemo(
    () => ({
      open: filteredEntries.filter((entry) => visibleByBand(entry, "open")),
      recent: filteredEntries.filter((entry) => visibleByBand(entry, "recent")),
      later: filteredEntries.filter((entry) => visibleByBand(entry, "later"))
    }),
    [filteredEntries, visibleByBand]
  );

  const ensureStored = useCallback(
    async (entry: HubEntry): Promise<ReportEntry> => {
      const existing = await getEntry(entry.id);
      if (existing) return existing;
      if (!settings) throw new Error("settings unavailable");
      const now = Date.now();
      const created: ReportEntry = {
        ...entry,
        firstSeenAt: now,
        lastSeenAt: now,
        visitCount: Math.max(1, entry.visitCount),
        pinned: false,
        archived: false,
        missing: false,
        missingCheckedAt: now,
        source: "live",
        later: false,
        laterAt: null
      };
      await putEntry(created);
      return created;
    },
    [settings]
  );

  const openEntry = useCallback(async (entry: HubEntry, band: Band) => {
    if (band === "open" && entry.tabId != null && entry.windowId != null) {
      await chrome.tabs.update(entry.tabId, { active: true });
      await chrome.windows.update(entry.windowId, { focused: true });
      return;
    }
    await chrome.tabs.create({ url: entry.url });
    if (entry.later) await patchEntry(entry.id, { later: false, laterAt: null });
  }, []);

  const moveLater = useCallback(
    async (entry: HubEntry, band: Band) => {
      const ts = Date.now();
      if (band === "recent") {
        await patchEntry(entry.id, { later: true, laterAt: ts });
        return;
      }
      if (band === "later") {
        await patchEntry(entry.id, {
          later: false,
          laterAt: null,
          lastSeenAt: ts,
          visitCount: Math.max(2, entry.visitCount)
        });
        return;
      }
      if (entry.tabId == null) return;
      await ensureStored(entry);
      await patchEntry(entry.id, { later: true, laterAt: ts });
      const snapshot: UndoSnapshot = { urls: [entry.url], label: S.band.later, ts };
      await chrome.storage.local.set({ [UNDO_KEY]: snapshot });
      await chrome.tabs.remove(entry.tabId);
      setToast({ text: S.toast.closedOne(entry.title), undo: { entry, ts } });
    },
    [ensureStored]
  );

  const togglePinned = useCallback(
    async (entry: HubEntry) => {
      await ensureStored(entry);
      await patchEntry(entry.id, { pinned: !entry.pinned });
    },
    [ensureStored]
  );

  const removeEntry = useCallback(async (entry: HubEntry) => {
    await removeEntries([entry.id]);
    setToast({ text: S.toast.removedOne(entry.title) });
  }, []);

  const closeEntry = useCallback(async (entry: HubEntry, band: Band) => {
    if (band !== "open") {
      await removeEntry(entry);
      return;
    }
    const targets = openTabs.filter((tab) => tab.key === entry.key && tab.tabId != null);
    if (!targets.length) return;
    const ts = Date.now();
    const snapshot: UndoSnapshot = { urls: targets.map((tab) => tab.url), label: entry.title, ts };
    await chrome.storage.local.set({ [UNDO_KEY]: snapshot });
    await chrome.tabs.remove(targets.map((tab) => tab.tabId!));
    setToast({ text: S.group.closedToast(entry.title, targets.length) });
  }, [openTabs, removeEntry]);

  const handleRowOpen = useCallback((entry: HubEntry, band: Band) => {
    hidePreview(entry.id, false);
    void openEntry(entry, band);
  }, [hidePreview, openEntry]);

  const handleRowLater = useCallback((entry: HubEntry, band: Band) => {
    hidePreview(entry.id, false);
    void moveLater(entry, band);
  }, [hidePreview, moveLater]);

  const handleRowPin = useCallback((entry: HubEntry) => {
    hidePreview(entry.id, false);
    void togglePinned(entry);
  }, [hidePreview, togglePinned]);

  const showRevealResponse = useCallback((response: LocalSearchResponse, name: string) => {
    if (response.ok && response.state === "revealed") {
      setToast({ text: S.toast.revealed(name) });
      return;
    }
    if (response.ok && response.state === "opened") {
      setToast({ text: S.toast.opened(name) });
      return;
    }
    if (response.state === "denied") {
      setToast({ text: S.toast.revealDenied });
      return;
    }
    if (response.state === "not-found") {
      setToast({ text: S.toast.revealMissing });
      return;
    }
    if (response.state === "invalid-request") {
      setToast({ text: S.toast.pathUnopenable });
      return;
    }
    setToast({ text: S.toast.revealFailed(response.state ?? "error") });
  }, []);

  const revealTarget = useCallback(async (
    target: { path: string } | { resultId: string },
    name: string
  ) => {
    try {
      showRevealResponse(await localSearchClient.reveal(target), name);
    } catch (error) {
      const failureState = error instanceof LocalSearchClientError ? error.state : localSearchClient.getState();
      setToast({
        text: failureState === "unavailable"
          ? S.toast.revealUnavailable
          : S.toast.revealFailed(failureState)
      });
    }
  }, [showRevealResponse]);

  const handleRowReveal = useCallback((entry: HubEntry) => {
    hidePreview(entry.id, false);
    const path = fileUrlToWindowsPath(entry.url);
    if (!path) {
      setToast({ text: S.toast.revealFailed("invalid-path") });
      return;
    }
    void revealTarget({ path }, entry.title || fileName(entry.path));
  }, [hidePreview, revealTarget]);

  const revealLocalResult = useCallback(async (result: LocalSearchResult) => {
    try {
      const response = await localSearchClient.reveal({ resultId: result.resultId });
      if (response.state === "unknown-result") {
        showRevealResponse(
          await localSearchClient.reveal({ path: localResultWindowsPath(result) }),
          result.name
        );
        return;
      }
      showRevealResponse(response, result.name);
    } catch (error) {
      const failureState = error instanceof LocalSearchClientError ? error.state : localSearchClient.getState();
      setToast({
        text: failureState === "unavailable"
          ? S.toast.revealUnavailable
          : S.toast.revealFailed(failureState)
      });
    }
  }, [showRevealResponse]);

  const openLocalResult = useCallback(async (result: LocalSearchResult) => {
    try {
      const response = await localSearchClient.open({ resultId: result.resultId });
      if (response.state === "unknown-result") {
        showRevealResponse(
          await localSearchClient.open({ path: localResultWindowsPath(result) }),
          result.name
        );
        return;
      }
      showRevealResponse(response, result.name);
    } catch (error) {
      const failureState = error instanceof LocalSearchClientError ? error.state : localSearchClient.getState();
      setToast({
        text: failureState === "unavailable"
          ? S.toast.revealUnavailable
          : S.toast.revealFailed(failureState)
      });
    }
  }, [showRevealResponse]);

  const applyTypedPathResponse = useCallback((response: LocalSearchResponse, name: string) => {
    if (response.state === "not-found") {
      setLocalPathError(S.localSearch.pathNotFound);
      return;
    }
    if (response.state === "denied") {
      setLocalPathError(S.localSearch.pathDenied);
      return;
    }
    setLocalPathError(null);
    showRevealResponse(response, name);
  }, [showRevealResponse]);

  const handleTypedPathFailure = useCallback((error: unknown) => {
    const failureState = error instanceof LocalSearchClientError ? error.state : localSearchClient.getState();
    if (failureState === "unavailable") {
      setToast({ text: S.toast.revealUnavailable });
      return;
    }
    if (failureState === "invalid-request") {
      setToast({ text: S.toast.pathUnopenable });
      return;
    }
    setToast({ text: S.toast.revealFailed(failureState) });
  }, []);

  const handleTypedPathOpenFolder = useCallback(async (typed: TypedLocalPath) => {
    try {
      applyTypedPathResponse(await openTypedPath(localSearchClient, typed.path), typed.path);
    } catch (error) {
      handleTypedPathFailure(error);
    }
  }, [applyTypedPathResponse, handleTypedPathFailure]);

  const handleTypedPathReveal = useCallback(async (typed: TypedLocalPath) => {
    try {
      applyTypedPathResponse(await localSearchClient.reveal({ path: typed.path }), typed.path);
    } catch (error) {
      handleTypedPathFailure(error);
    }
  }, [applyTypedPathResponse, handleTypedPathFailure]);

  const handleTypedPathOpenFile = useCallback((typed: TypedLocalPath) => {
    const path = typed.path.replace(/\\/g, "/");
    void chrome.tabs.create({ url: pathToFileUrl(path), active: true });
  }, []);

  const handleLocalReveal = useCallback((result: LocalSearchResult) => {
    void revealLocalResult(result);
  }, [revealLocalResult]);

  const handleLocalOpen = useCallback((result: LocalSearchResult) => {
    if (result.kind === "directory" && result.allowedActions.includes("open")) {
      void openLocalResult(result);
      return;
    }
    if (!localResultOpenable(result)) {
      void revealLocalResult(result);
      return;
    }
    const path = localResultWindowsPath(result).replace(/\\/g, "/");
    void chrome.tabs.create({ url: pathToFileUrl(path), active: true });
  }, [openLocalResult, revealLocalResult]);

  const loadMoreLocalResults = useCallback(async () => {
    if (localMoreInFlightRef.current) return;
    const sequence = localSearchSequenceRef.current;
    const { nextCursor, pages, query: localQuery } = localSearchView;
    if (!nextCursor || pages >= 5) return;
    localMoreInFlightRef.current = true;
    setLocalSearchView((current) => (
      current.query === localQuery ? { ...current, status: "loading" } : current
    ));
    try {
      const response = await localSearchClient.search(localQuery, 20, nextCursor);
      if (localSearchSequenceRef.current !== sequence) return;
      if (!response.ok) {
        if (isCancelledLocalSearch(response.state)) return;
        setLocalSearchView((current) => {
          if (current.query !== localQuery) return current;
          return {
            ...current,
            status: response.state === "config-missing" ? "config-missing" : "error",
            errorState: response.state ?? "error"
          };
        });
        return;
      }
      setLocalSearchView((current) => {
        if (current.query !== localQuery) return current;
        const byId = new Map(current.results.map((result) => [result.resultId, result]));
        for (const result of response.results ?? []) byId.set(result.resultId, result);
        return {
          ...current,
          results: [...byId.values()].slice(0, 100),
          nextCursor: response.nextCursor ?? null,
          pages: current.pages + 1,
          status: "ready",
          errorState: null
        };
      });
    } catch (error) {
      const failureState = error instanceof LocalSearchClientError ? error.state : localSearchClient.getState();
      if (isCancelledLocalSearch(failureState) || localSearchSequenceRef.current !== sequence) return;
      setLocalSearchView((current) => {
        if (current.query !== localQuery) return current;
        return {
          ...current,
          status: failureState === "config-missing" ? "config-missing" : "error",
          errorState: failureState
        };
      });
    } finally {
      if (localSearchSequenceRef.current === sequence) localMoreInFlightRef.current = false;
    }
  }, [localSearchView]);

  const handleRowClose = useCallback((entry: HubEntry, band: Band) => {
    hidePreview(entry.id, false);
    void closeEntry(entry, band);
  }, [closeEntry, hidePreview]);

  const undoLater = useCallback(async () => {
    if (toast?.undoCloseSet) {
      await putCloseSet(toast.undoCloseSet);
      setCloseSets(await listCloseSets());
      setToast(null);
      return;
    }
    if (toast?.undoCloseAll) {
      await chrome.runtime.sendMessage({ type: "undo-close" });
      if (toast.undoCloseAll.closeSetId) await removeCloseSet(toast.undoCloseAll.closeSetId);
      setCloseSets(await listCloseSets());
      setToast(null);
      return;
    }
    if (!toast?.undo) return;
    const { entry, ts } = toast.undo;
    await chrome.tabs.create({ url: entry.url });
    await patchEntry(entry.id, { later: false, laterAt: null });
    const got = await chrome.storage.local.get(UNDO_KEY);
    const current = got[UNDO_KEY] as UndoSnapshot | undefined;
    if (current?.ts === ts) await chrome.storage.local.remove(UNDO_KEY);
    setToast(null);
  }, [toast]);

  const onSearchKeyDown = useCallback(
    async (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter") return;
      const text = query.trim();
      if (!text) return;
      let hasMatch = merged.length > 0
        || bookmarkMatches.length > 0
        || localSearchView.results.length > 0
        || localSearchView.status === "loading";
      if (!fullEntries) {
        const needle = text.toLowerCase().normalize("NFC");
        const full = await loadFullEntries();
        hasMatch = hasMatch || [...full, ...openTabs].some((entry) => searchText(entry).includes(needle));
      }
      const currentHubIndex = await ensureHubIndex();
      if (currentHubIndex.api && currentHubIndex.snapshot) {
        const { api, snapshot } = currentHubIndex;
        if (!hasMatch) {
          const matches = api.searchHubIndex(snapshot.rows, text, includeExcludedHubIndex);
          hasMatch = api.groupHubIndexMatches(snapshot.rows, matches, includeExcludedHubIndex).length > 0;
        }
      }
      if (!hasMatch) {
        await chrome.search.query({ text, disposition: "CURRENT_TAB" });
      }
    },
    [bookmarkMatches.length, ensureHubIndex, fullEntries, includeExcludedHubIndex, loadFullEntries, localSearchView.results.length, localSearchView.status, merged.length, openTabs, query]
  );

  const selectKind = useCallback((kind: KindFilter) => {
    setLayout((current) => ({ ...current, kind }));
  }, []);

  const selectKindScope = useCallback((nextKindScope: KindFilter) => {
    setKindScope(nextKindScope);
    void chrome.storage.local.get(SETTINGS_STORAGE_KEY).then((stored) => {
      const current = stored[SETTINGS_STORAGE_KEY] as Record<string, unknown> | undefined;
      return chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: { ...current, kindScope: nextKindScope } });
    });
  }, []);

  const toggleService = useCallback((id: string) => {
    setLayout((current) => {
      const selected = new Set(current.selectedServices);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      return { ...current, selectedServices: [...selected] };
    });
  }, []);

  const toggleCategory = useCallback((category: string) => {
    setLayout((current) => {
      const selected = new Set(current.selectedCategories);
      if (selected.has(category)) selected.delete(category);
      else selected.add(category);
      return { ...current, selectedCategories: [...selected] };
    });
  }, []);

  const changeHubTree = useCallback((patch: Partial<HubTreeLayout>) => {
    setLayout((current) => ({ ...current, hubTree: { ...current.hubTree, ...patch } }));
  }, []);

  const toggleHubExcluded = useCallback((value: boolean) => {
    setLayout((current) => ({ ...current, includeExcludedHubIndex: value }));
  }, []);

  const updateHubTagQueue = useCallback((queue: HubTagQueue | null) => {
    hubTagQueueRef.current = queue;
    setHubTagQueue(queue);
    rememberHubTagQueue(queue);
  }, []);

  const reconcileHubTagQueue = useCallback(async (status: HubTagStatus) => {
    if (status.state !== "ready" || status.pending || !pendingForCatalog ||
        hubTagQueueRef.current !== pendingForCatalog || tagRefreshRef.current || tagWriteRef.current ||
        !hubIndexApi || !hubIndexSourceUrl) return;
    tagRefreshRef.current = pendingForCatalog;
    try {
      const snapshot = await hubIndexApi.refreshHubIndex(hubIndexSourceUrl);
      if (!snapshot || hubTagQueueRef.current !== pendingForCatalog || tagWriteRef.current) return;
      setHubIndexState((current) => current?.snapshot?.sourceUrl === snapshot.sourceUrl
        ? { ...current, snapshot } : current);
      updateHubTagQueue(null);
    } finally {
      tagRefreshRef.current = null;
    }
  }, [hubIndexApi, hubIndexSourceUrl, pendingForCatalog, updateHubTagQueue]);

  const saveHubTags = useCallback(async (change: HubTagChange) => {
    if (tagWriteRef.current) throw new HubTagError(409);
    if (!hubIndexApi || !hubIndexSourceUrl) throw new HubTagError(503);
    tagWriteRef.current = true;
    setHubTagDraft(change);
    try {
      const response = await writeHubTags(change);
      const persisted = hubTagQueueRef.current;
      const queued = persisted?.sourceUrl === hubIndexSourceUrl ? persisted.changes : [];
      if (response.status === 202) {
        updateHubTagQueue({ sourceUrl: hubIndexSourceUrl, changes: [...queued, { ...change, add: response.add }] });
        return;
      }
      setHubIndexState((current) => {
        if (current?.snapshot?.sourceUrl !== hubIndexSourceUrl) return current;
        const snapshot = { ...current.snapshot, rows: confirmHubTagChange(current.snapshot.rows, response.rows) };
        return { ...current, snapshot };
      });
      if (queued.length) {
        const confirmed = new Set(response.rows.map(({ i }) => i));
        const rest = queued.map((edit) => ({ ...edit, ids: edit.ids.filter((id) => !confirmed.has(id)) }))
          .filter(({ ids }) => ids.length > 0);
        updateHubTagQueue(rest.length ? { sourceUrl: hubIndexSourceUrl, changes: rest } : null);
      }
      await hubIndexApi.invalidateHubIndexCache(hubIndexSourceUrl);
    } finally {
      setHubTagDraft(null);
      tagWriteRef.current = false;
    }
  }, [hubIndexApi, hubIndexSourceUrl, updateHubTagQueue]);

  const toggleBand = useCallback((band: CollapsibleBand) => {
    setLayout((current) => {
      const collapsed = new Set(current.collapsedBands);
      if (collapsed.has(band)) collapsed.delete(band);
      else collapsed.add(band);
      return { ...current, collapsedBands: COLLAPSIBLE_BANDS.filter((item) => collapsed.has(item)) };
    });
  }, []);

  const openBookmark = useCallback(async (url: string) => {
    await chrome.tabs.create({ url, active: true });
  }, []);

  const openHubIndexEntry = useCallback(async (url: string) => {
    await chrome.tabs.create({ url, active: true });
  }, []);

  const runTabstripAction = useCallback(async (
    action: "collapse-hub-tabs" | "expand-hub-tabs" | "close-duplicate-hub-tabs" | "close-all-hub-tabs"
  ) => {
    setTabstripBusy(true);
    try {
      const hubTab = await chrome.tabs.getCurrent();
      if (hubTab?.id == null) throw new Error("Hub tab is unavailable");
      const result = (await chrome.runtime.sendMessage({
        type: action,
        windowId: hubTab.windowId,
        hubTabId: hubTab.id,
        kindScope
      })) as {
        changed: number;
        skipped: { reason: string; count: number }[];
        failed: { tabId: number; reason: string }[];
        closeSetId?: string;
        blankClosed?: number;
      } | {
        ok: false;
        error?: string;
      };
      if ("ok" in result) throw new Error(result.error ?? action);
      if (action === "close-all-hub-tabs" && result.failed.some((item) => item.reason === "closeset-persist-failed")) {
        setToast({ text: S.tabstrip.closeAllNotSaved });
        return;
      }
      const kindLabel = S.kind[kindScope];
      const skipped = result.skipped.reduce((sum, item) => sum + item.count, 0);
      const failed = result.failed.length;
      const primary = action === "collapse-hub-tabs"
        ? result.changed > 0
          ? S.tabstrip.collapsedToast(kindLabel, result.changed)
          : S.tabstrip.nothingToCollapse(kindLabel)
        : action === "expand-hub-tabs"
          ? result.changed > 0
            ? S.tabstrip.expandedToast(kindLabel, result.changed)
            : S.tabstrip.nothingToExpand(kindLabel)
          : action === "close-all-hub-tabs"
            ? result.changed > 0
              ? S.tabstrip.closedAllToast(kindLabel, result.changed)
              : S.tabstrip.nothingToCloseAll(kindLabel)
            : result.changed > 0
              ? S.tabstrip.closedDuplicatesToast(kindLabel, result.changed)
              : S.tabstrip.nothingToCloseDuplicates(kindLabel);
      const blankNote = result.blankClosed ? S.tabstrip.closedBlankHubs(result.blankClosed) : null;
      const outcomeNote = skipped > 0 && failed > 0
        ? S.tabstrip.partialWithFailures(result.changed, skipped, failed)
        : skipped > 0
          ? S.tabstrip.partialToast(result.changed, skipped)
          : failed > 0
            ? S.tabstrip.failedNote(failed)
            : null;
      setToast({
        text: [primary, blankNote, outcomeNote].filter((item): item is string => Boolean(item)).join(" / "),
        durationMs: action === "close-all-hub-tabs" ? 8000 : undefined,
        undoCloseAll: action === "close-all-hub-tabs" && result.changed > 0
          ? { ts: Date.now(), closeSetId: result.closeSetId }
          : undefined
      });
      if (action === "close-all-hub-tabs") void pruneCloseSets().then(() => listCloseSets()).then(setCloseSets);
    } catch (error) {
      console.error("Tab strip action failed", error);
    } finally {
      setTabstripBusy(false);
      void refreshTabstripState();
    }
  }, [kindScope, refreshTabstripState]);

  const tabstripScopeLabel = S.kind[kindScope];
  const tabstripScopeMismatch = layout.kind !== kindScope;
  const collapseDisabled = tabstripBusy || !tabstripState.canCollapse;
  const expandDisabled = tabstripBusy || !tabstripState.canExpand;
  const closeDuplicatesDisabled = tabstripBusy || tabstripState.duplicates === 0;
  const closeAllDisabled = tabstripBusy || tabstripState.closeable === 0;
  const collapseTitle = !tabstripState.canCollapse
    ? S.tabstrip.nothingToCollapse(tabstripScopeLabel)
    : S.tabstrip.collapseHint(tabstripScopeLabel, tabstripState.count);
  const expandTitle = !tabstripState.canExpand
    ? S.tabstrip.nothingToExpand(tabstripScopeLabel)
    : S.tabstrip.expandHint(tabstripScopeLabel);
  const closeDuplicatesTitle = S.tabstrip.closeDuplicatesHint(tabstripScopeLabel, tabstripState.duplicates);
  const closeAllTitle = closeAllDisabled
    ? S.tabstrip.nothingToCloseAll(tabstripScopeLabel)
    : S.tabstrip.closeAllHint(tabstripScopeLabel, tabstripState.closeable);

  const pinned = merged.filter((entry) => entry.pinned || entry.chromePinned);
  const ledgerCount = (query.trim() && fullEntries ? fullEntries : index).length;
  const normalizedLocalQuery = normalizeLocalSearchQuery(query);
  const typedLocalPath = useMemo(() => parseTypedLocalPath(query), [query]);
  const showLocalSearchBand = normalizedLocalQuery !== null && localHostState !== "unavailable";
  const remainingLocalResults = localSearchView.total == null
    ? (localSearchView.nextCursor ? 1 : 0)
    : Math.max(0, localSearchView.total - localSearchView.results.length);
  const localSearchTooMany = localSearchView.pages >= 5
    && localSearchView.nextCursor !== null
    && remainingLocalResults > 0;
  const extensionVersion = chrome.runtime.getManifest().version;

  const groupRows = useCallback((rows: HubEntry[]): HubGroup[] => {
    const staged = new Map<string, HubGroup>();
    for (const entry of rows) {
      let key: string;
      let name: string;
      if (entry.kind === "web") {
        const rule = getRuleForEntry(entry);
        key = `web:service:${rule?.id ?? "other"}`;
        name = rule?.label ?? S.service.other;
      } else {
        name = entry.group === FALLBACK_GROUP ? S.group.misc : entry.group;
        key = `${entry.kind}:${name}`;
      }
      const group = staged.get(key);
      if (group) group.entries.push(entry);
      else staged.set(key, { key, name, kind: entry.kind, entries: [entry] });
    }

    return [...staged.values()].flatMap((group) => {
      if (group.kind !== "web") return [group];

      const hostCounts = new Map<string, number>();
      for (const entry of group.entries) {
        const host = serviceHostname(entry.url);
        if (host) hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
      }
      const splitHosts = new Set(
        [...hostCounts].filter(([, count]) => count >= 3).map(([host]) => host)
      );
      if (!splitHosts.size) return [group];

      const hostGroups = new Map<string, HubGroup>();
      const serviceEntries: HubEntry[] = [];
      for (const entry of group.entries) {
        const host = serviceHostname(entry.url);
        if (!host || !splitHosts.has(host)) {
          serviceEntries.push(entry);
          continue;
        }
        const key = `${group.key}:host:${host}`;
        const hostGroup = hostGroups.get(key);
        if (hostGroup) hostGroup.entries.push(entry);
        else hostGroups.set(key, { key, name: host, kind: entry.kind, entries: [entry] });
      }

      const groups = [...hostGroups.values()];
      if (serviceEntries.length) groups.push({ ...group, entries: serviceEntries });
      return groups;
    });
  }, [getRuleForEntry]);

  const groupsByBand = useMemo(
    () => ({
      open: groupRows(rowsByBand.open),
      recent: groupRows(rowsByBand.recent),
      later: groupRows(rowsByBand.later)
    }),
    [groupRows, rowsByBand]
  );

  const toggleGroup = useCallback((key: string) => {
    setCollapsedGroups((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }, []);

  const visibleCloseSets = useMemo(() => {
    const needle = query.trim().toLowerCase().normalize("NFC");
    return closeSets.flatMap((set) => {
      const remaining = remainingCloseSetItems(set);
      const items = needle
        ? remaining.filter((item) => `${item.title}\n${item.url}\n${item.group}`.toLowerCase().normalize("NFC").includes(needle))
        : remaining;
      return items.length ? [{ set, items }] : [];
    });
  }, [closeSets, query]);

  const hubEntryFromCloseItem = useCallback((set: CloseSet, item: CloseSet["items"][number], index: number): HubEntry => ({
    id: `cs${set.id}${index}`,
    url: item.url,
    path: item.url,
    key: item.url.toLowerCase(),
    title: item.title,
    group: item.group,
    lastSeenAt: set.at,
    visitCount: 1,
    pinned: false,
    archived: false,
    kind: item.kind,
    service: "other",
    later: false,
    laterAt: null
  }), []);

  const refreshCloseSets = useCallback(async () => {
    setCloseSets(await listCloseSets());
  }, []);

  const openCloseSetItem = useCallback(async (set: CloseSet, item: CloseSet["items"][number]) => {
    await chrome.tabs.create({ url: item.url });
    await markCloseSetUrlsReopened(set.id, [item.url]);
    await refreshCloseSets();
  }, [refreshCloseSets]);

  const openAllCloseSet = useCallback(async (set: CloseSet) => {
    const items = remainingCloseSetItems(set);
    for (const item of items) await chrome.tabs.create({ url: item.url, active: false });
    await removeCloseSet(set.id);
    await refreshCloseSets();
  }, [refreshCloseSets]);

  const dismissCloseSet = useCallback(async (set: CloseSet) => {
    setToast({ text: S.toast.closeSetDismissed, undoCloseSet: set });
    await removeCloseSet(set.id);
    await refreshCloseSets();
  }, [refreshCloseSets]);

  const closeGroup = useCallback(async (group: HubGroup) => {
    const keys = new Set(group.entries.map((entry) => entry.key));
    const targets = openTabs.filter((entry) => keys.has(entry.key) && entry.tabId != null);
    if (!targets.length) return;
    const ts = Date.now();
    const snapshot: UndoSnapshot = { urls: targets.map((entry) => entry.url), label: group.name, ts };
    await chrome.storage.local.set({ [UNDO_KEY]: snapshot });
    await chrome.tabs.remove(targets.map((entry) => entry.tabId!));
    const hubTab = await chrome.tabs.getCurrent();
    let blankClosed = 0;
    if (hubTab?.id != null) {
      const blank = await chrome.runtime.sendMessage({
        type: "close-blank-hub-tabs",
        windowId: hubTab.windowId,
        hubTabId: hubTab.id
      }) as { changed?: number } | { ok: false };
      if ("changed" in blank && typeof blank.changed === "number") blankClosed = blank.changed;
    }
    setToast({
      text: [S.group.closedToast(group.name, targets.length), blankClosed ? S.tabstrip.closedBlankHubs(blankClosed) : null]
        .filter((item): item is string => Boolean(item))
        .join(" / ")
    });
  }, [openTabs]);

  const renderLedgerBand = (band: Band) => {
    const rows = rowsByBand[band];
    const groups = groupsByBand[band];
    const collapsed = layout.collapsedBands.includes(band);
    const groupColumns = splitGroupColumns(
      groups,
      columnCount,
      (group) => collapsedGroups.includes(`${band}:${group.key}`)
    );
    const showCloseSets = band === "recent" && visibleCloseSets.length > 0;
    const searching = Boolean(query.trim());
    return (
      <section
        className="band"
        key={band}
        data-testid={`band-${band}`}
        data-collapsed={collapsed ? "true" : "false"}
      >
        <h3>
          <button
            type="button"
            data-testid={`band-toggle-${band}`}
            title={collapsed ? S.band.expand : S.band.collapse}
            aria-expanded={!collapsed}
            onClick={() => toggleBand(band)}
          >
            <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
            <span>{S.band[band]}</span>
            <span className="band-count" data-testid={`band-count-${band}`}>{rows.length}</span>
            <span className="band-line" aria-hidden="true" />
          </button>
        </h3>
        {!collapsed && showCloseSets && (
          <div className="close-set-list" data-testid="close-set-list">
            {visibleCloseSets.map(({ set, items }) => {
              const expanded = searching || expandedCloseSetIds.includes(set.id);
              const time = formatCloseSetTime(set.at);
              return (
                <section
                  className="close-set-block"
                  key={set.id}
                  data-testid={`closeset-${set.id}`}
                  data-close-set-id={set.id}
                  data-expanded={expanded ? "true" : "false"}
                >
                  <div className="close-set-header">
                    <button
                      type="button"
                      className="close-set-toggle"
                      data-testid={`closeset-toggle-${set.id}`}
                      title={expanded ? S.band.collapse : S.band.expand}
                      aria-expanded={expanded}
                      onClick={() => setExpandedCloseSetIds((current) => (
                        current.includes(set.id) ? current.filter((id) => id !== set.id) : [...current, set.id]
                      ))}
                    >
                      <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                      <span className="close-set-title">
                        <span aria-hidden="true">🗂</span> {S.closeSet.heading(time, items.length)}
                      </span>
                    </button>
                    <span className="close-set-actions">
                      <button
                        type="button"
                        data-testid={`closeset-open-all-${set.id}`}
                        onClick={() => void openAllCloseSet(set)}
                      >
                        {S.closeSet.openAll}
                      </button>
                      <button
                        type="button"
                        className="icon-danger"
                        data-testid={`closeset-dismiss-${set.id}`}
                        onClick={() => void dismissCloseSet(set)}
                      >
                        {S.closeSet.dismiss}
                      </button>
                    </span>
                  </div>
                  {expanded && items.map((item, index) => {
                    const entry = hubEntryFromCloseItem(set, item, index);
                    return (
                      <AppRow
                        key={`${set.id}-${item.url}-${index}`}
                        entry={entry}
                        band="recent"
                        serviceRule={getRuleForEntry(entry)}
                        controlsReady={controlsReady}
                        actions="close-set"
                        onOpen={() => void openCloseSetItem(set, item)}
                        onReveal={handleRowReveal}
                        onClose={() => void markCloseSetUrlsReopened(set.id, [item.url]).then(refreshCloseSets)}
                      />
                    );
                  })}
                </section>
              );
            })}
          </div>
        )}
        {!collapsed && rows.length > 0 && (
          <div
            className="band-rows ledger-band-rows"
            data-testid={`band-rows-${band}`}
            style={{ gridTemplateColumns: `repeat(${groupColumns.length}, minmax(0, 1fr))` }}
          >
            {groupColumns.map((column, columnIndex) => (
              <div className="ledger-band-column" key={`${band}:column:${columnIndex}`}>
                {column.map((group) => {
                  const collapseKey = `${band}:${group.key}`;
                  const groupCollapsed = collapsedGroups.includes(collapseKey);
                  return (
                    <section className="hub-group" data-group-key={group.key} key={collapseKey}>
                  <div className="group-header">
                    <span className={`group-dot group-dot-${group.kind}`} aria-hidden="true" />
                    <span className="group-title">{group.name}</span>
                    <span className="group-count">{group.entries.length}</span>
                    {controlsReady && <span className="group-actions">
                      <button
                        type="button"
                        className="group-collapse-action"
                        data-testid={`group-toggle-${collapseKey}`}
                        title={groupCollapsed ? S.group.expand : S.group.collapse}
                        aria-label={groupCollapsed ? S.group.expand : S.group.collapse}
                        aria-expanded={!groupCollapsed}
                        onClick={() => toggleGroup(collapseKey)}
                      >
                        {groupCollapsed ? "▸" : "▾"}
                      </button>
                      {band === "open" && (
                        <button
                          type="button"
                          className="group-close-action icon-danger"
                          data-testid={`group-close-${collapseKey}`}
                          data-state="idle"
                          title={S.group.closeAll}
                          aria-label={S.group.closeAll}
                          onClick={() => void closeGroup(group)}
                        >
                          <CloseIcon className="row-action-icon" />
                        </button>
                      )}
                    </span>}
                  </div>
                  {!groupCollapsed && group.entries.map((entry) => (
                    <AppRow
                      key={`${band}-${entry.id}`}
                      entry={entry}
                      band={band}
                      serviceRule={getRuleForEntry(entry)}
                      controlsReady={controlsReady}
                      previewDescriptionId={preview?.entry.id === entry.id ? `preview-card-${entry.id}` : undefined}
                      onOpen={handleRowOpen}
                      onLater={handleRowLater}
                      onPin={handleRowPin}
                      onReveal={handleRowReveal}
                      onClose={handleRowClose}
                    />
                  ))}
                    </section>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  };

  const previewShapeParts: string[] = [];
  const previewShape = preview?.html?.shape;
  if (previewShape?.headings) previewShapeParts.push(S.preview.shapeHeadings(previewShape.headings));
  if (previewShape?.tables) previewShapeParts.push(S.preview.shapeTables(previewShape.tables, previewShape.maxTableRows));
  if (previewShape && (previewShape.ok || previewShape.warn || previewShape.ng)) {
    previewShapeParts.push(S.preview.shapeChips(previewShape.ok, previewShape.warn, previewShape.ng));
  }
  if (previewShape?.figures) previewShapeParts.push(S.preview.shapeFigures(previewShape.figures));

  const previewDays = preview ? Math.max(0, Math.floor((Date.now() - preview.entry.lastSeenAt) / (24 * 60 * 60 * 1000))) : 0;
  const previewStatuses = preview
    ? [
        S.preview.ago(previewDays),
        S.preview.visits(preview.entry.visitCount),
        preview.entry.pinned || preview.entry.chromePinned ? `📌 ${S.preview.pinned}` : null,
        preview.entry.later ? `🕐 ${S.preview.later}` : null
      ].filter((value): value is string => value !== null)
    : [];
  const previewIsRemote = preview ? /^https?:\/\//i.test(preview.entry.url) : false;
  const previewExtension = preview ? rowExtension(preview.entry) : null;
  const previewSize = preview?.entry.kind === "html" && preview.html?.bytes !== undefined
    ? formatPreviewSize(preview.html.bytes)
    : undefined;
  const previewHubTags = preview?.entry.kind === "html" ? preview.hubRow?.g.slice(0, 5) ?? [] : [];
  const previewRemainingHubTags = preview?.entry.kind === "html"
    ? Math.max(0, (preview.hubRow?.g.length ?? 0) - previewHubTags.length)
    : 0;

  return (
    <main
      className="hub-shell"
      data-testid="hub-shell"
      data-ready={settings && serviceRules ? "true" : "false"}
      onMouseOver={handlePreviewMouseOver}
      onMouseOut={handlePreviewMouseOut}
      onFocus={handlePreviewFocus}
      onBlur={handlePreviewBlur}
    >
      <header className="hub-header">
        <div className="hub-top">
          <label className="search-box">
            <span aria-hidden="true">⌕</span>
            <input
              autoFocus
              data-testid="hub-search"
              value={query}
              placeholder={S.search.placeholder}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => void onSearchKeyDown(event)}
            />
            {query && (
              <button
                type="button"
                title={S.search.clear}
                aria-label={S.search.clear}
                onClick={() => setQuery("")}
              >
                ×
              </button>
            )}
          </label>
          <div className="kind-tabs" data-testid="kind-tabs" role="tablist" aria-label={S.tabs.label}>
            {KIND_FILTERS.map((kind) => {
              const label = S.kind[kind];
              const count = kindCounts[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  className={`kind-tab kind-tab-${kind}`}
                  data-testid={`kind-tab-${kind}`}
                  role="tab"
                  aria-selected={layout.kind === kind}
                  title={kind === "all" ? S.tabs.allHint(count) : S.tabs.hint(label, count)}
                  onClick={() => selectKind(kind)}
                >
                  <span>{label}</span>
                  <span className="kind-count">{count}</span>
                </button>
              );
            })}
          </div>
          <div className="tabstrip-actions">
            <button
              type="button"
              data-testid="tabstrip-collapse"
              data-state={collapseDisabled ? "disabled" : "idle"}
              title={collapseTitle}
              aria-label={collapseTitle}
              disabled={collapseDisabled}
              onClick={() => void runTabstripAction("collapse-hub-tabs")}
            >
              <CollapseTabsIcon />
            </button>
            <button
              type="button"
              className="tabstrip-expand"
              data-testid="tabstrip-expand"
              data-state={expandDisabled ? "disabled" : "idle"}
              title={expandTitle}
              aria-label={expandTitle}
              disabled={expandDisabled}
              onClick={() => void runTabstripAction("expand-hub-tabs")}
            >
              <ExpandTabsIcon />
            </button>
            <button
              type="button"
              className="icon-danger"
              data-testid="tabstrip-close-duplicates"
              data-state={closeDuplicatesDisabled ? "disabled" : "idle"}
              title={closeDuplicatesTitle}
              aria-label={closeDuplicatesTitle}
              disabled={closeDuplicatesDisabled}
              onClick={() => void runTabstripAction("close-duplicate-hub-tabs")}
            >
              <CloseDuplicatesIcon />
            </button>
            <button
              type="button"
              className="icon-danger"
              data-testid="tabstrip-close-all"
              data-state={closeAllDisabled ? "disabled" : "idle"}
              title={closeAllTitle}
              aria-label={closeAllTitle}
              disabled={closeAllDisabled}
              onClick={() => void runTabstripAction("close-all-hub-tabs")}
            >
              <CloseAllIcon className="tabstrip-action-icon" />
            </button>
            <div className={`tabstrip-scope${tabstripScopeMismatch ? " is-mismatch" : ""}`}>
              <label className="tabstrip-scope-control">
                <span>{S.tabstrip.scopeLabel}</span>
                <select
                  data-testid="tabstrip-scope"
                  value={kindScope}
                  disabled={tabstripBusy}
                  title={tabstripScopeMismatch ? S.tabstrip.scopeMismatchHint : undefined}
                  onChange={(event) => selectKindScope(event.target.value as KindFilter)}
                >
                  {KIND_FILTERS.map((kind) => <option key={kind} value={kind}>{S.kind[kind]}</option>)}
                </select>
              </label>
              <span className="tabstrip-scope-count" data-testid="tabstrip-scope-count">
                {S.tabstrip.scopeCount(tabstripScopeLabel, tabstripState.count)}
              </span>
              {tabstripScopeMismatch && (
                <span className="tabstrip-scope-mismatch" title={S.tabstrip.scopeMismatchHint}>
                  {S.tabstrip.scopeMismatch(S.kind[layout.kind], tabstripScopeLabel)}
                </span>
              )}
            </div>
          </div>
        </div>
        {query.trim()
          && hubIndexState
          && merged.length === 0
          && bookmarkMatches.length === 0
          && hubIndexMatches.length === 0
          && localSearchView.results.length === 0
          && localSearchView.status !== "loading" && (
          <p className="search-hint">{S.search.fallbackHint}</p>
        )}
        {(layout.kind === "all" || layout.kind === "web") && serviceChips.length > 0 && (
          <div className="service-chips" data-testid="service-chips">
            {serviceChips.map(({ rule, count }) => {
              const selected = layout.selectedServices.includes(rule.id);
              return (
                <button
                  key={rule.id}
                  type="button"
                  className="service-chip"
                  data-testid={`service-chip-${rule.id}`}
                  data-service-id={rule.id}
                  data-count={count}
                  aria-pressed={selected}
                  onClick={() => toggleService(rule.id)}
                >
                  <span className="service-dot" style={ruleColorStyle(rule)} aria-hidden="true" />
                  <span>{rule.label}</span>
                  <span className="service-count">{count}</span>
                </button>
              );
            })}
          </div>
        )}
        {categoryChips.length > 0 && (
          <div className="service-chips category-chips" data-testid="category-chips" aria-label={S.category.label}>
            <span className="category-chips-label">{S.category.label}</span>
            {categoryChips.map(({ category, count }) => {
              const selected = layout.selectedCategories.includes(category);
              return (
                <button
                  key={category}
                  type="button"
                  className="service-chip category-chip"
                  data-testid={`category-chip-${category}`}
                  data-category={category}
                  data-count={count}
                  aria-pressed={selected}
                  onClick={() => toggleCategory(category)}
                >
                  <span>{category}</span>
                  <span className="service-count">{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      {(bookmarkNodes.length > 0 || pinned.length > 0) && (
        <div className="shortcut-strip" data-testid="shortcut-strip">
          {bookmarkNodes.length > 0 && (
            <BookmarkStrip nodes={bookmarkNodes} onOpen={(url) => void openBookmark(url)} getRule={getRuleForUrl} />
          )}
          {pinned.length > 0 && (
            <section className="pinned-strip" data-testid="pinned-strip">
              <h1 aria-label={S.pinned.heading} title={S.pinned.heading}><span aria-hidden="true">📌</span></h1>
              <div className="pinned-list">
                {pinned.map((entry) => {
                  const canReveal = (entry.kind === "html" || entry.kind === "pdf") && entry.url.startsWith("file:");
                  return (
                    <div className="pinned-item" key={entry.id}>
                      <button
                        className="pinned-open"
                        type="button"
                        data-pinned-entry-id={entry.id}
                        onClick={() => void openEntry(entry, entry.tabId != null ? "open" : "recent")}
                      >
                        <Favicon url={entry.url} rule={getRuleForEntry(entry)} kind={entry.kind} />
                        <span>{entry.title}</span>
                      </button>
                      {canReveal && (
                        <button
                          className="pinned-reveal"
                          type="button"
                          data-testid={`pinned-reveal-${entry.id}`}
                          title={S.action.reveal}
                          aria-label={S.action.reveal}
                          onClick={() => handleRowReveal(entry)}
                        >
                          <FolderIcon className="row-action-icon" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {index.length === 0 && openTabs.length === 0 && !query.trim() && visibleCloseSets.length === 0 ? (
        <section className="first-run">
          <span aria-hidden="true">⌁</span>
          <h2>{S.firstRun.heading}</h2>
          <p>{S.firstRun.body}</p>
        </section>
      ) : (
        <section className="hub-list" data-testid="hub-list">
          <div className="band-list">
            {(["open", "recent"] as Band[]).map(renderLedgerBand)}
            {query.trim() && bookmarkMatches.length > 0 && (
              <section
                className="band bookmark-search-band"
                data-testid="band-bookmarks"
                data-collapsed={layout.collapsedBands.includes("bookmarks") ? "true" : "false"}
              >
                <h3>
                  <button
                    type="button"
                    data-testid="band-toggle-bookmarks"
                    title={layout.collapsedBands.includes("bookmarks") ? S.band.expand : S.band.collapse}
                    aria-expanded={!layout.collapsedBands.includes("bookmarks")}
                    onClick={() => toggleBand("bookmarks")}
                  >
                    <span aria-hidden="true">{layout.collapsedBands.includes("bookmarks") ? "▸" : "▾"}</span>
                     <span><span aria-hidden="true">⭐</span> {S.bookmarks.band}</span>
                     <span className="band-count" data-testid="band-count-bookmarks">{bookmarkMatches.length}</span>
                     <span className="band-line" aria-hidden="true" />
                  </button>
                </h3>
                {!layout.collapsedBands.includes("bookmarks") && (
                  <div className="band-rows" data-testid="band-rows-bookmarks">
                    {bookmarkMatches.map((node) => (
                      <BookmarkResult key={node.id} node={node} onOpen={(url) => void openBookmark(url)} getRule={getRuleForUrl} />
                    ))}
                  </div>
                )}
              </section>
            )}
            {showHubIndexBand && (
              <section
                className="band hub-index-band"
                data-testid="band-hub-index"
                data-collapsed={layout.collapsedBands.includes("hubIndex") ? "true" : "false"}
              >
                <h3>
                  <button
                    type="button"
                    data-testid="band-toggle-hub-index"
                    title={layout.collapsedBands.includes("hubIndex") ? S.band.expand : S.band.collapse}
                    aria-expanded={!layout.collapsedBands.includes("hubIndex")}
                    onClick={() => toggleBand("hubIndex")}
                  >
                    <span aria-hidden="true">{layout.collapsedBands.includes("hubIndex") ? "▸" : "▾"}</span>
                    <span><span aria-hidden="true">📚</span> {query.trim() ? S.hubIndex.band : S.hubIndex.recentBand}</span>
                    <span className="band-count" data-testid="band-count-hub-index">{filteredHubIndexMatches.length}</span>
                    <span className="band-line" aria-hidden="true" />
                  </button>
                </h3>
                {!layout.collapsedBands.includes("hubIndex") && (
                  <HubBrowser
                    index={hubIndexCatalog}
                    scope={hubTreeScope}
                    beforeMonth={hubIndexBeforeMonth}
                    matches={filteredHubIndexMatches}
                    layout={hubTree}
                    queryKey={JSON.stringify([query, layout.selectedCategories])}
                    includeExcluded={includeExcludedHubIndex}
                    labelIcon={<HtmlTypeIcon />}
                    saving={hubTagDraft !== null}
                    pending={Boolean(pendingForCatalog?.changes.length)}
                    previewOpen={preview !== null}
                    onTagStatus={reconcileHubTagQueue}
                    onLayout={changeHubTree}
                    onIncludeExcluded={toggleHubExcluded}
                    resolveUrl={resolveHubIndexUrl}
                    onOpen={openHubIndexEntry}
                    onTagChange={saveHubTags}
                  />
                )}
              </section>
            )}
            {showLocalSearchBand && (
              <section
                className="band local-search-band"
                data-testid="band-local-search"
                data-collapsed={layout.collapsedBands.includes("localSearch") ? "true" : "false"}
              >
                <h3>
                  <button
                    type="button"
                    data-testid="band-toggle-local-search"
                    title={layout.collapsedBands.includes("localSearch") ? S.band.expand : S.band.collapse}
                    aria-expanded={!layout.collapsedBands.includes("localSearch")}
                    onClick={() => toggleBand("localSearch")}
                  >
                    <span aria-hidden="true">{layout.collapsedBands.includes("localSearch") ? "▸" : "▾"}</span>
                    <span
                      className="band-heading"
                      title={S.localSearch.scopeHint}
                      data-testid="local-search-scope-hint"
                    >
                      <FolderIcon className="band-icon" />
                      {S.localSearch.band}
                    </span>
                    <span className="band-count" data-testid="band-count-local-search">
                      {localSearchView.total ?? "…"}
                    </span>
                    <span className="band-line" aria-hidden="true" />
                  </button>
                </h3>
                {!layout.collapsedBands.includes("localSearch") && (
                  <div className="band-rows" data-testid="band-rows-local-search">
                    {typedLocalPath && (
                      <LocalPathRow
                        typed={typedLocalPath}
                        error={localPathError}
                        onOpenFolder={() => void handleTypedPathOpenFolder(typedLocalPath)}
                        onReveal={() => void handleTypedPathReveal(typedLocalPath)}
                        onOpenFile={() => handleTypedPathOpenFile(typedLocalPath)}
                      />
                    )}
                    {localSearchView.status === "loading" && localSearchView.results.length === 0 && (
                      <p className="empty-list">{S.localSearch.loading}</p>
                    )}
                    {localSearchView.status === "config-missing" && (
                      <p className="empty-list">{S.localSearch.needsConfig}</p>
                    )}
                    {localSearchView.status === "error" && (
                      <p className="empty-list">{S.localSearch.error(localSearchView.errorState ?? "error")}</p>
                    )}
                    {localSearchView.results.map((result) => (
                      <LocalSearchRow
                        key={result.resultId}
                        result={result}
                        onOpen={handleLocalOpen}
                        onReveal={handleLocalReveal}
                      />
                    ))}
                    {localSearchView.status === "ready" && localSearchView.results.length === 0 && (
                      <p className="empty-list">{S.localSearch.none}</p>
                    )}
                    {(localSearchView.status === "ready"
                      || (localSearchView.status === "loading" && localSearchView.results.length > 0))
                      && !localSearchTooMany
                      && localSearchView.nextCursor
                      && remainingLocalResults > 0 && (
                      <button
                        type="button"
                        className="local-search-more"
                        data-testid="local-more"
                        disabled={localSearchView.status === "loading"}
                        onClick={() => void loadMoreLocalResults()}
                      >
                        {S.localSearch.more(remainingLocalResults)}
                      </button>
                    )}
                    {localSearchTooMany && <p className="empty-list">{S.localSearch.tooMany}</p>}
                  </div>
                )}
              </section>
            )}
            {renderLedgerBand("later")}
            {filteredEntries.length === 0
              && bookmarkMatches.length === 0
              && !showHubIndexBand && (
              <p className="empty-list" data-testid="empty-filtered">
                {S.empty.filtered(S.kind[layout.kind])}
              </p>
            )}
          </div>
        </section>
      )}

      <footer>
        <span>{S.footer.counts(openTabs.length, ledgerCount)}</span>
        <span className="footer-actions">
          <button
            type="button"
            onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL("src/dashboard/dashboard.html") })}
          >
            {S.footer.settings}
          </button>
          {localHostState === "unavailable" && (
            <span data-testid="local-search-offline">{S.localSearch.offline}</span>
          )}
          <span data-testid="footer-version">v{extensionVersion}</span>
        </span>
      </footer>

      {preview && (
        <aside
          id={`preview-card-${preview.entry.id}`}
          ref={previewCardRef}
          className="preview-card"
          data-testid="preview-card"
          data-preview-entry-id={preview.entry.id}
          role="tooltip"
          style={{ left: preview.left, top: preview.top }}
        >
          <div className="preview-title-row">
            <h2 data-testid="preview-title">{preview.entry.title || fileName(preview.entry.path)}</h2>
            {previewExtension && (
              <span className="preview-kind" data-testid="preview-kind">{previewExtension}</span>
            )}
          </div>
          <div className="preview-meta preview-source" data-testid="preview-source">
            {previewIsRemote ? (
              <>
                <span className="preview-badge">
                  <span className="preview-badge-dot" style={ruleColorStyle(preview.serviceRule)} aria-hidden="true" />
                  {preview.serviceRule?.label ?? S.service.other}
                </span>
                <span className="preview-source-location">{serviceHostname(preview.entry.url) ?? preview.entry.path}</span>
              </>
            ) : (
              <>
                <span className="preview-badge">{preview.entry.group}</span>
                <span className="preview-source-location">{parentDir(preview.entry.path)}</span>
                {previewSize && <span className="preview-size" data-testid="preview-size">{previewSize}</span>}
              </>
            )}
          </div>
          <div className="preview-meta" data-testid="preview-activity">{previewStatuses.join(" · ")}</div>
          {preview.entry.kind === "html" && preview.hubRow?.d && (
            <p className="preview-hubdesc" data-testid="preview-hubdesc">{preview.hubRow.d}</p>
          )}
          {preview.entry.kind === "html" && previewHubTags.length > 0 && (
            <div className="preview-hubtags" data-testid="preview-hub-tags">
              {previewHubTags.map((tag, index) => (
                <span key={`${tag}-${index}`} className="preview-badge preview-hubtag">{tag}</span>
              ))}
              {previewRemainingHubTags > 0 && (
                <span className="preview-badge preview-hubtag">{S.hubIndex.moreTags(previewRemainingHubTags)}</span>
              )}
            </div>
          )}
          {preview.entry.kind === "html" && preview.html?.excerpt && (
            <p className="preview-excerpt" data-testid="preview-excerpt">{preview.html.excerpt}</p>
          )}
          {preview.entry.kind === "html" && preview.html?.headings?.length && (
            <div className="preview-toc" data-testid="preview-toc">
              {S.preview.headingsLead} {preview.html.headings.join(" / ")}
            </div>
          )}
          {preview.entry.kind === "html" && previewShapeParts.length > 0 && (
            <div className="preview-shape" data-testid="preview-shape">{previewShapeParts.join(" · ")}</div>
          )}
          {preview.entry.kind === "pdf" && (
            <p className="preview-pdf-note" data-testid="preview-pdf-note">{S.preview.pdfNote}</p>
          )}
        </aside>
      )}

      {toast && (
        <aside className="toast" role="status">
          <span>{toast.text}</span>
          {(toast.undo || toast.undoCloseSet || toast.undoCloseAll) && (
            <button type="button" data-testid="toast-undo" onClick={() => void undoLater()}>{S.toast.undo}</button>
          )}
        </aside>
      )}
    </main>
  );
}
