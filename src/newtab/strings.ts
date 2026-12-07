/**
 * All user-facing Japanese strings for the new tab hub.
 *
 * Authored by the parent session (not by the delegated implementer) because
 * writing large amounts of Japanese literals through the delegation path has a
 * history of mojibake. Implementers must import from here instead of embedding
 * Japanese literals in components.
 */

export const S = {
  /** Browser tab title. Also asserted by e2e/newtab.e2e.mjs. */
  documentTitle: "タブハブ",

  search: {
    placeholder: "検索 — 開いたものを探す / そのまま調べる",
    /** Shown under the box when the query matches nothing in the ledger. */
    fallbackHint: "Enter でウェブ検索",
    clear: "検索を消す"
  },

  pinned: {
    heading: "常設",
    /** Shown when nothing is pinned yet. */
    empty: "ピン留めしたタブと、📌 を付けたページがここに並ぶ"
  },

  /** Kind names. Used by the kind filter tabs and by row badges. */
  kind: {
    all: "すべて",
    web: "Web",
    html: "HTML",
    pdf: "PDF"
  },

  /**
   * Service sub-classification of web targets. These are the seed labels only —
   * rules live in chrome.storage.local under `serviceRules` and grow over time,
   * so auto-promoted services derive their label from the host instead.
   */
  service: {
    sheet: "表計算",
    doc: "文書",
    drive: "ドライブ",
    ai: "AI",
    dev: "開発",
    comm: "連絡",
    internal: "社内",
    search: "検索",
    study: "学習",
    media: "メディア",
    shop: "買い物",
    gov: "官庁",
    other: "その他"
  },

  /** Group-level controls that appear on hover in the dense layout. */
  group: {
    collapse: "このまとまりを畳む",
    expand: "このまとまりを開く",
    closeAll: "このまとまりを全部閉じる",
    closedToast: (name: string, n: number) => `「${name}」の ${n} 件を閉じた`,
    /** Bucket that single-entry groups get folded into. */
    misc: "その他"
  },

  /** Hover preview card. Excerpts are only available for local .html targets. */
  preview: {
    /** Relative time, e.g. 「3日前」. Called with whole days; 0 means today. */
    ago: (days: number) => (days <= 0 ? "さっき" : days === 1 ? "昨日" : `${days}日前`),
    visits: (n: number) => `${n}回`,
    pinned: "常設",
    later: "あとで",
    pdfNote: "PDF は中身を読めない。開いて確認",
    headingsLead: "見出し",
    sizeKb: (kb: number) => `${kb}KB`,
    sizeMb: (mb: number) => `${mb.toFixed(1)}MB`,
    /** Separator-led line summarising document shape, e.g. 見出し8 · 表3 (最大44行) */
    shapeHeadings: (n: number) => `見出し${n}`,
    shapeTables: (n: number, maxRows: number) => `表${n}（最大${maxRows}行）`,
    shapeChips: (ok: number, warn: number, ng: number) => `✓${ok} ⚠${warn} ✕${ng}`,
    shapeFigures: (n: number) => `図${n}`
  },

  /**
   * Inline activity on 「最近」 rows: when the page was last opened and how many
   * times. Visible at rest; hover or focus swaps it for the action buttons.
   */
  rowMeta: {
    today: (time: string) => `今日 ${time}`,
    yesterday: (time: string) => `昨日 ${time}`,
    visits: (n: number) => `${n}回`,
    /** Appended to the row's accessible name, e.g. 「（今日 14:20、5回）」. A comma, not the decorative 「·」, so it reads as a pause. */
    label: (stamp: string, visits: string) => `（${stamp}、${visits}）`
  },

  /** Browse and tag documents from the local HTML hub index. */
  hubIndex: {
    band: "ハブ資料",
    recentBand: "ハブ資料（新しい順）",
    includeExcluded: "使い捨て・変換物も含める",
    tagFilter: "タグでしぼる",
    tree: "分類とタグ",
    classification: "分類",
    tags: "タグ",
    noSource: "出どころなし",
    tagKinds: (n: number) => `${n} 種`,
    disclosure: (name: string, open: boolean) => `${name}を${open ? "折りたたむ" : "展開"}`,
    lastUpdated: (date: string) => `最終更新 ${date}`,
    path: "選んでいる分類",
    all: "すべて",
    dateFilter: "年月でしぼる",
    yearFilter: "年",
    monthFilter: "月",
    year: (year: string) => `${year}年`,
    month: (month: number) => `${month}月`,
    activeFilters: "適用中の絞り込み",
    selectRow: (title: string) => `${title}を選択`,
    selection: (n: number) => `${n} 件を選択中`,
    clearSelection: "選択を解除",
    selectionLimit: (n: number) => `一度に選べるのは ${n} 件までです`,
    tagInput: "タグを入力",
    tagAdd: "追加",
    tagSuggestions: "タグの候補",
    removeFromSelection: (tag: string) => `選んだ資料から「${tag}」を外す`,
    onlineCheck: "タグの編集先を確認中",
    offline: "タグの編集先につながりません",
    tagForbidden: "この拡張からのタグの書き込みは許可されていません",
    tagsQueued: "タグの変更はあとで反映します",
    savingTags: "タグを保存中",
    invalidTag: "タグは制御文字を含まない 1〜24 字で入力してください",
    tagInvalidRequest: "タグの入力内容を確認してください",
    tagMissing: "目録にない資料が含まれています",
    tagBusy: "目録を更新中です。少し待ってからもう一度お試しください",
    tagSaveFailed: "タグを保存できませんでした",
    relatedSource: "同じ案件の近い資料",
    relatedTags: "同じタグの資料",
    relatedVersions: "ほかの版",
    noMatches: "条件に合うハブ資料はありません",
    otherVersions: (n: number) => `ほか ${n} 版`,
    showMore: (n: number) => `さらに表示（残り ${n} 件）`,
    /** Extra tags beyond the first three. */
    moreTags: (n: number) => `+${n}`
  },

  /** Case-category chips, merged from the ledger group and the hub index category. */
  category: {
    label: "案件でしぼる"
  },

  /** Bookmark strip (bookmark_bar children) and the search-only bookmark band. */
  bookmarks: {
    lead: "ブックマーク",
    /** title attribute on a folder chip. */
    folderHint: (name: string, count: number) => `${name}（${count}件）`,
    /** Band heading shown only while a search query is active. */
    band: "ブックマーク",
    empty: "ブックマークバーは空",
    /** Breadcrumb back-link inside a nested folder dropdown. */
    back: "戻る"
  },

  /** Tab bar controls above the list. */
  tabs: {
    /** Screen-reader label for the kind filter tab strip. */
    label: "種別でしぼる",
    /** title attribute on each tab: e.g. 「Web だけ表示 (18件)」 */
    hint: (kind: string, count: number) => `${kind} だけ表示（${count}件）`,
    allHint: (count: number) => `すべて表示（${count}件）`
  },

  /** Collapse / expand the real Chrome tab strip. */
  tabstrip: {
    closeDuplicates: "かぶりを閉じる",

    /**
     * Tooltips name the target, not just the action: the operation scope can
     * differ from the kind filter the list is showing, and the button is where
     * that difference has to be visible.
     */
    collapseHint: (kind: string, n: number) => `このウィンドウの ${kind} を畳む（${n}件）`,
    expandHint: (kind: string) => `畳んである ${kind} のまとまりを開く`,
    closeDuplicatesHint: (kind: string, n: number) =>
      `このウィンドウの ${kind} で、同じページが重なって開いているタブを閉じる（${n}件）`,
    closeAllHint: (kind: string, n: number) => `このウィンドウの ${kind} を全部閉じる（${n}件）`,

    /** Toasts say what was acted on, not only how many. */
    collapsedToast: (kind: string, n: number) => `${kind} のタブ ${n}件を畳んだ`,
    expandedToast: (kind: string, n: number) => `${kind} のタブ ${n}件を展開した`,
    closedDuplicatesToast: (kind: string, n: number) => `${kind} のかぶり ${n}件を閉じた`,
    closedAllToast: (kind: string, n: number) => `${kind} のタブ ${n}件を閉じた`,
    closedBlankHubs: (n: number) => `新しいタブ ${n} 枚も閉じた`,
    closeAllNotSaved: "保存できなかったので閉じていない",
    nothingToCollapse: (kind: string) => `畳める ${kind} のタブがない`,
    nothingToExpand: (kind: string) => `畳んである ${kind} のまとまりがない`,
    nothingToCloseDuplicates: (kind: string) => `${kind} にかぶりはない`,
    nothingToCloseAll: (kind: string) => `閉じられる ${kind} のタブがない`,

    /**
     * Partial results are normal once three kinds are in play, so the toast
     * has to distinguish "left alone on purpose" from "tried and failed".
     * Reporting only the changed count would be a lie in both cases.
     */
    partialToast: (changed: number, skipped: number) =>
      `${changed}件を処理・${skipped}件はそのまま`,
    /** Something was attempted and did not work. Never fold this into skipped. */
    failedNote: (n: number) => `${n}件は失敗`,
    /** Both kinds of leftover in one line. */
    partialWithFailures: (changed: number, skipped: number, failed: number) =>
      `${changed}件を処理・${skipped}件はそのまま・${failed}件は失敗`,

    /** The operation-scope selector that sits next to the buttons. */
    scopeLabel: "対象",
    scopeAll: "すべて",
    /** Read-only count shown beside the selector, e.g. 「PDF 12件」 */
    scopeCount: (kind: string, n: number) => `${kind} ${n}件`,
    /**
     * Shown only while the list filter and the operation scope disagree.
     * Staying silent when they match is the point — a warning that is always
     * on stops being read.
     */
    scopeMismatch: (shown: string, target: string) => `表示 ${shown} / 対象 ${target}`,
    scopeMismatchHint:
      "一覧に出している種別と、ボタンが効く種別が違う。ボタンは「対象」の方に効く"
  },

  /** Band headings (revisit-frequency axis). */
  band: {
    open: "いま開いてる",
    recent: "最近",
    later: "あとで",
    /** title attribute on the ▾/▸ toggle. */
    collapse: "この帯を畳む",
    expand: "この帯を開く"
  },

  /** Empty-state text per band. Never render a bare zero. */
  empty: {
    open: "開いているタブはない",
    recent: "開いたHTML・PDFや、2回以上開いたウェブページがここに並ぶ",
    later: "🕐 で閉じたページがここで待つ",
    /** Shown when a kind filter yields nothing at all. */
    filtered: (kind: string) => `${kind} はまだ何もない`
  },

  /** Row action buttons (used as title/aria-label). */
  action: {
    later: "あとで見る（閉じて、ここに残す）",
    laterUndo: "閉じるのをやめる",
    pin: "常設にする",
    unpin: "常設をやめる",
    remove: "一覧から消す",
    switchTo: "このタブに切り替える",
    openNew: "新しいタブで開く",
    reveal: "エクスプローラーで場所を開く"
  },

  /** Transient toast after a destructive-ish action. */
  toast: {
    closedOne: (title: string) => `「${title}」を「あとで」に入れた`,
    removedOne: (title: string) => `「${title}」を一覧から消した`,
    undo: "元に戻す",
    closeSetDismissed: "全閉じの記録を消した",
    revealed: (name: string) => `「${name}」の場所を開いた`,
    opened: (name: string) => `「${name}」を開いた`,
    revealDenied: "この場所は開けない設定（allowedRoots の外）",
    revealMissing: "ファイルが見つからない",
    revealUnavailable: "ローカル検索ホストが未登録。native-host の README を見る",
    pathUnopenable: "開けないパス",
    revealFailed: (state: string) => `場所を開けなかった（${state}）`
  },

  closeSet: {
    name: (time: string) => `全閉じ ${time}`,
    heading: (time: string, n: number) => `全閉じ ${time} · ${n}件`,
    openAll: "全部開く",
    dismiss: "消す"
  },

  localSearch: {
    band: "ローカルファイル",
    /** Title on the band heading: what the local search actually covers. */
    scopeHint: "ホスト設定の許可フォルダー内を Everything の索引で検索（ファイル名一致・20 件ずつ）",
    more: (n: number) => `もっと見る（残り ${n} 件）`,
    tooMany: "多すぎる。検索語を絞る",
    none: "一致するローカルファイルはない",
    needsConfig: "ホスト設定が無い（%APPDATA%\\TabHubLocalSearch\\config.json）",
    offline: "ローカル検索: 未接続",
    error: (state: string) => `ローカル検索に失敗（${state}）`,
    loading: "検索中…",
    openFolder: (path: string) => `このフォルダーを開く: ${path}`,
    revealPath: (path: string) => `場所を開く: ${path}`,
    openFile: "開く",
    pathNotFound: "見つからない",
    pathDenied: "許可フォルダーの外"
  },

  /** Footer / diagnostics. */
  footer: {
    counts: (open: number, ledger: number) => `開いてる ${open} 件 / 台帳 ${ledger} 件`,
    settings: "設定"
  },

  /** Shown when the ledger has not collected anything yet (first run). */
  firstRun: {
    heading: "まだ何も溜まっていない",
    body: "同じページを2回開くと、ここに自動で載る。1回だけ見たページは残らない。"
  }
} as const;

export function formatPreviewSize(bytes: number): string | undefined {
  if (!Number.isFinite(bytes) || bytes < 0) return undefined;
  const kilobytes = Math.ceil(bytes / 1024);
  if (kilobytes < 1024) return S.preview.sizeKb(kilobytes);
  const megabytes = Math.ceil(bytes / 1024 / 1024 * 10) / 10;
  return S.preview.sizeMb(megabytes);
}

export interface RowMeta {
  /** 「今日 14:20」「昨日 09:12」「9/5 18:40」, or 「2025/12/3 18:40」 across a year boundary. */
  stamp: string;
  /** 「5回」 */
  visits: string;
  /** ISO 8601 form of lastSeenAt, for the <time dateTime> attribute. */
  dateTime: string;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Last-open stamp for a 「最近」 row, in local time. Today and yesterday are
 * named; older days show the calendar date, with the year only when it differs
 * from now. Undefined for a missing or invalid timestamp.
 */
export function formatSeenStamp(lastSeenAt: number, nowMs = Date.now()): string | undefined {
  if (!Number.isFinite(lastSeenAt) || lastSeenAt <= 0) return undefined;
  const at = new Date(lastSeenAt);
  // Finite but beyond the Date range (±8.64e15 ms) yields an Invalid Date.
  if (Number.isNaN(at.getTime())) return undefined;
  const now = new Date(nowMs);
  const pad = (part: number) => String(part).padStart(2, "0");
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (sameLocalDay(at, now)) return S.rowMeta.today(clock);
  if (sameLocalDay(at, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return S.rowMeta.yesterday(clock);
  const day = `${at.getMonth() + 1}/${at.getDate()}`;
  return `${at.getFullYear() === now.getFullYear() ? day : `${at.getFullYear()}/${day}`} ${clock}`;
}

/** Inline metadata for a 「最近」 row; undefined when the entry has no usable timestamp. */
export function rowMeta(entry: { lastSeenAt: number; visitCount: number }, nowMs = Date.now()): RowMeta | undefined {
  const stamp = formatSeenStamp(entry.lastSeenAt, nowMs);
  if (stamp === undefined) return undefined;
  return { stamp, visits: S.rowMeta.visits(entry.visitCount), dateTime: new Date(entry.lastSeenAt).toISOString() };
}
