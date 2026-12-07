import { Fragment, useEffect, useMemo, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import type { HubIndexRow } from "./hubindex";
import {
  EMPTY_HUB_SELECTION, relatedHubDocuments, selectHubDocument, suggestedHubTags,
  type HubBrowseIndex, type HubBrowseMatch, type HubTreeLayout
} from "./hubtree";
import {
  HUB_TAG_BATCH_LIMIT, HubTagError, preferredHubTag, readHubTagStatus, type HubTagChange, type HubTagStatus
} from "./hubtags";
import { HubTree, HubTreeToolbar } from "./HubTreeControls";
import { S } from "./strings";

const labels = S.hubIndex;
const PAGE_SIZE = 100;

interface HubBrowserProps {
  index: HubBrowseIndex;
  scope: ReadonlySet<HubBrowseMatch> | null;
  beforeMonth: HubBrowseMatch[];
  matches: HubBrowseMatch[];
  layout: HubTreeLayout;
  queryKey: string;
  includeExcluded: boolean;
  labelIcon: ReactNode;
  saving: boolean;
  pending: boolean;
  previewOpen: boolean;
  onTagStatus: (status: HubTagStatus) => Promise<void>;
  onLayout: (patch: Partial<HubTreeLayout>) => void;
  onIncludeExcluded: (value: boolean) => void;
  resolveUrl: (row: HubIndexRow) => string | null;
  onOpen: (url: string) => void;
  onTagChange: (change: HubTagChange) => Promise<void>;
}

function tagSaveMessage(error: unknown) {
  if (!(error instanceof HubTagError)) return labels.tagSaveFailed;
  if (error.status === 403) return labels.tagForbidden;
  if (error.unavailable) return labels.offline;
  if (error.status === 400 || error.status === 413) return labels.tagInvalidRequest;
  if (error.status === 404) return labels.tagMissing;
  if (error.status === 409) return labels.tagBusy;
  return labels.tagSaveFailed;
}

function HubSelectedRows({
  index, scope, layout, rows, focus, resolveUrl, onOpen, clear, onRelatedTag, save, saving, available, error, atLimit
}: {
  index: HubBrowseIndex;
  scope: ReadonlySet<HubBrowseMatch> | null;
  layout: HubTreeLayout;
  rows: HubIndexRow[];
  focus: HubIndexRow;
  resolveUrl: (row: HubIndexRow) => string | null;
  onOpen: (url: string) => void;
  clear: () => void;
  onRelatedTag: (tag: string) => void;
  save: (tag: string, remove: boolean) => Promise<boolean>;
  saving: boolean;
  available: HubTagStatus["state"] | null;
  error: string;
  atLimit: boolean;
}) {
  const [input, setInput] = useState("");
  const [validation, setValidation] = useState("");
  const disabled = available !== "ready" || saving;
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const tag of new Set(row.g)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return counts;
  }, [rows]);
  const suggestions = useMemo(() => suggestedHubTags(index, rows, input).slice(0, 8), [index, rows, input]);
  const { near, sharedTags, versions } = useMemo(() => (
    relatedHubDocuments(index, focus, rows.map((row) => row.i), scope, layout)
  ), [index, focus, rows, scope, layout]);

  const edit = async (value: string, remove = false) => {
    if (disabled) return;
    const tag = preferredHubTag(value, index.vocabulary);
    if (!tag) {
      setValidation(labels.invalidTag);
      return;
    }
    setValidation("");
    if (await save(tag, remove) && !remove) setInput("");
  };

  const docLinks = (documents: HubIndexRow[]) => documents.map((row) => {
    const url = resolveUrl(row);
    return url && (
      <button type="button" key={row.i} className="hub-related-link" title={row.t} onClick={() => onOpen(url)}>
        {row.t}
      </button>
    );
  });

  return (
    <div className="hub-selection" data-testid="hub-index-selection" aria-label={labels.selection(rows.length)} role="group">
      <div className="hub-selection-header">
        <strong>{labels.selection(rows.length)}</strong>
        <button type="button" className="hub-related-link" onClick={clear}>{labels.clearSelection}</button>
      </div>
      <div className="hub-selection-tags">
        <span className="hub-details-label">{labels.tags}</span>
        <div className="hub-selection-tag-values">
          {[...tags].map(([tag, count]) => (
            <button key={tag} type="button" className="service-chip" disabled={disabled}
              aria-label={labels.removeFromSelection(tag)} data-testid={`hub-tag-remove-${tag}`} onClick={() => void edit(tag, true)}>
              {tag}
              {count < rows.length && <span className="service-count">{count}/{rows.length}</span>}
              <span aria-hidden="true">×</span>
            </button>
          ))}
          <form className="hub-tag-form" onSubmit={(event) => {
            event.preventDefault();
            void edit(input);
          }}>
            <input
              aria-label={labels.tagInput} placeholder={labels.tagInput} data-testid="hub-tag-input"
              value={input} disabled={disabled} onChange={(event) => {
                setInput(event.currentTarget.value);
                setValidation("");
              }}
            />
            <button type="submit" className="service-chip" data-testid="hub-tag-add" disabled={disabled || !input.trim()}>
              {labels.tagAdd}
            </button>
          </form>
        </div>
      </div>
      {!disabled && suggestions.length > 0 && (
        <div className="hub-suggestions" role="group" aria-label={labels.tagSuggestions}>
          {suggestions.map((tag) => (
            <button type="button" key={tag} className="service-chip" onClick={() => void edit(tag)}>
              <span aria-hidden="true">+</span> {tag}
            </button>
          ))}
        </div>
      )}
      {(validation || error || atLimit) && (
        <p className="hub-tag-status" role="alert">{validation || error || labels.selectionLimit(HUB_TAG_BATCH_LIMIT)}</p>
      )}
      {!error && available !== "ready" && (
        <p className="hub-tag-status" role="status">
          {available === null ? labels.onlineCheck : available === "denied" ? labels.tagForbidden : labels.offline}
        </p>
      )}
      {saving && <p className="hub-tag-status" role="status">{labels.savingTags}</p>}
      {near.length > 0 && (
        <div className="hub-related" data-testid="hub-related-source">
          <span className="hub-details-label">{labels.relatedSource}</span>
          <div className="hub-related-values">{docLinks(near)}</div>
        </div>
      )}
      {sharedTags.length > 0 && (
        <div className="hub-related" data-testid="hub-related-tags">
          <span className="hub-details-label">{labels.relatedTags}</span>
          <div className="hub-related-values">
            {sharedTags.map(({ value, count }) => (
              <button type="button" key={value} className="service-chip" onClick={() => onRelatedTag(value)}>
                {value}<span className="service-count">{count}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {versions.length > 0 && (
        <div className="hub-related" data-testid="hub-related-versions">
          <span className="hub-details-label">{labels.relatedVersions}</span>
          <div className="hub-related-values">{docLinks(versions)}</div>
        </div>
      )}
    </div>
  );
}

function HubDocumentRow({
  row, url, icon, selected, select, open, children
}: {
  row: HubIndexRow;
  url: string;
  icon: ReactNode;
  selected: boolean;
  select: (event: MouseEvent<HTMLButtonElement>) => void;
  open: (url: string) => void;
  children?: ReactNode;
}) {
  const tags = row.g.slice(0, 3);
  const metadata = [
    row.m.slice(0, 10).replaceAll("-", "/"), row.c, row.s, ...tags,
    row.g.length > tags.length ? labels.moreTags(row.g.length - tags.length) : ""
  ].filter(Boolean).join(" · ");
  return (
    <div className="hub-index-version-heading" data-selected={selected}>
      <button className="hub-row-check" type="button" role="checkbox" aria-checked={selected}
        data-testid={`hub-index-select-${row.i}`} aria-label={labels.selectRow(row.t)} onClick={select}>
        <span aria-hidden="true">{selected ? "✓" : ""}</span>
      </button>
      <button
        className="bookmark-result hub-index-result" type="button" data-testid={`hub-index-${row.i}`}
        data-hub-index-id={row.i} data-category={row.c} title={`${row.t}\n${row.d}\n${url}`} onClick={() => open(url)}
      >
        {icon}
        <span className="hub-index-copy">
          <span className="hub-index-title">{row.t}</span>
          <span className="hub-index-meta" title={metadata}>{metadata}</span>
        </span>
      </button>
      {children}
    </div>
  );
}

export function HubBrowser({
  index, scope, beforeMonth, matches, layout, queryKey, includeExcluded, labelIcon, saving, pending, previewOpen,
  onTagStatus, onLayout, onIncludeExcluded, resolveUrl, onOpen, onTagChange
}: HubBrowserProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selection, setSelection] = useState(EMPTY_HUB_SELECTION);
  const [openedVersions, setOpenedVersions] = useState<Set<string>>(() => new Set());
  const [available, setAvailable] = useState<HubTagStatus["state"] | null>(null);
  const [error, setError] = useState("");
  const { category, source, tags, month } = layout;
  const hasSelection = selection.ids.length > 0;

  useEffect(() => {
    setLimit(PAGE_SIZE);
    setSelection(EMPTY_HUB_SELECTION);
    setError("");
  }, [queryKey, includeExcluded, category, source, tags, month]);

  useEffect(() => {
    const clearWithEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || previewOpen) return;
      const field = document.activeElement;
      if (field instanceof HTMLElement && (field.isContentEditable ||
          field.matches("textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit])"))) return;
      setSelection(EMPTY_HUB_SELECTION);
      setError("");
    };
    document.addEventListener("keydown", clearWithEscape);
    return () => document.removeEventListener("keydown", clearWithEscape);
  }, [previewOpen]);

  useEffect(() => {
    if (!hasSelection && !pending) {
      setAvailable(null);
      return;
    }
    let disposed = false;
    let checking = false;
    const check = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const status = await readHubTagStatus();
        if (!disposed) {
          setAvailable(status.state);
          await onTagStatus(status);
        }
      } finally {
        checking = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 30000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [hasSelection, pending, onTagStatus]);

  const visible = useMemo(() => matches.slice(0, limit), [matches, limit]);
  const order = useMemo(() => visible.flatMap(({ row, olderRows }) => (
    openedVersions.has(row.i) ? [row.i, ...olderRows?.filter(resolveUrl).map(({ i }) => i) ?? []] : [row.i]
  )), [visible, openedVersions, resolveUrl]);
  const selectedIds = useMemo(() => new Set(selection.ids), [selection.ids]);
  const selected = useMemo(() => selection.ids.flatMap((id) => index.documents.get(id) ?? []), [index, selection.ids]);
  const focus = selection.focus && index.documents.get(selection.focus);
  const clear = () => {
    setSelection(EMPTY_HUB_SELECTION);
    setError("");
  };
  const save = async (tag: string, remove: boolean) => {
    if (available !== "ready" || saving) return false;
    setError("");
    try {
      await onTagChange({ ids: selected.map((row) => row.i), add: remove ? [] : [tag], remove: remove ? [tag] : [] });
      return true;
    } catch (failure) {
      if (failure instanceof HubTagError && failure.unavailable) {
        setAvailable(failure.status === 403 ? "denied" : "offline");
      }
      setError(tagSaveMessage(failure));
      return false;
    }
  };
  const details = focus && selected.length > 0 && (
    <HubSelectedRows index={index} scope={scope} layout={layout} rows={selected} focus={focus} resolveUrl={resolveUrl} onOpen={onOpen}
      clear={clear} onRelatedTag={(tag) => onLayout({ tags: [tag] })}
      save={save} saving={saving} available={available} error={error} atLimit={selection.limited} />
  );

  const renderRow = (row: HubIndexRow, url: string, toggle?: ReactNode) => (
    <>
      <HubDocumentRow row={row} url={url} icon={labelIcon} selected={selectedIds.has(row.i)} open={onOpen}
        select={(event) => {
          setError("");
          const { ctrlKey, metaKey, shiftKey } = event;
          setSelection((current) => selectHubDocument(current, order, row.i, ctrlKey || metaKey, shiftKey, HUB_TAG_BATCH_LIMIT));
        }}>
        {toggle}
      </HubDocumentRow>
      {row.i === selection.focus && details}
    </>
  );

  return (
    <div className="hub-browser">
      <HubTreeToolbar index={index} beforeMonth={beforeMonth} layout={layout} includeExcluded={includeExcluded}
        onLayout={onLayout} onIncludeExcluded={onIncludeExcluded} />
      <div className="hub-browser-body" data-tree-collapsed={layout.treeCollapsed}>
        {!layout.treeCollapsed && <HubTree index={index} scope={scope} layout={layout} onLayout={onLayout} />}
        <div className="hub-browser-list">
          {pending && <p className="hub-tag-status" role="status" data-testid="hub-tag-pending">{labels.tagsQueued}</p>}
          {selection.focus && !order.includes(selection.focus) && details}
          {visible.length > 0 ? (
            <div className="hub-index-rows" data-testid="band-rows-hub-index">
              {visible.map(({ row, url, olderRows }) => {
                const expanded = openedVersions.has(row.i);
                const versionsId = `hub-index-versions-${row.i}`;
                const toggle = olderRows?.length ? (
                  <button type="button" className="service-chip hub-index-version-toggle"
                    data-testid={`hub-index-versions-toggle-${row.i}`} aria-expanded={expanded}
                    aria-controls={expanded ? versionsId : undefined}
                    onClick={() => setOpenedVersions((current) => {
                      const next = new Set(current);
                      if (next.has(row.i)) next.delete(row.i);
                      else next.add(row.i);
                      return next;
                    })}>
                    {labels.otherVersions(olderRows.length)}
                  </button>
                ) : undefined;
                return (
                  <div className="hub-index-group" key={row.i}>
                    {renderRow(row, url, toggle)}
                    {expanded && olderRows?.length && (
                      <div className="hub-index-versions" id={versionsId}>
                        {olderRows.map((older) => {
                          const olderUrl = resolveUrl(older);
                          return olderUrl ? <Fragment key={older.i}>{renderRow(older, olderUrl)}</Fragment> : null;
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : <p className="empty-list">{labels.noMatches}</p>}
          {matches.length > limit && (
            <button type="button" className="hub-index-more" data-testid="hub-index-show-more"
              onClick={() => setLimit((current) => current + PAGE_SIZE)}>
              {labels.showMore(matches.length - limit)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
