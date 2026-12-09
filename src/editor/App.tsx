import { useCallback, useEffect, useRef, useState } from "react";
import { FileBar } from "./components/FileBar";
import { EditorFrame } from "./components/EditorFrame";
import { Ribbon } from "./components/Ribbon";
import { OutlinePane } from "./components/OutlinePane";
import { SearchBar } from "./components/SearchBar";
import { FloatingToolbar } from "./components/FloatingToolbar";
import { CellMenu } from "./components/CellMenu";
import { useEditorStore } from "./store/editorStore";
import {
  openHtmlFile,
  saveHtmlFile,
  saveAsHtmlFile,
  pickAssetsDirectory
} from "./core/fileIO";
import { decodeHtml, splitHtml, assembleHtml } from "./core/htmlSplitter";
import { rearmScripts } from "./core/sanitize";
import {
  saveHandle,
  listRecent,
  touchHandle,
  removeHandle,
  verifyPermission,
  type StoredHandle
} from "./core/handleStore";
import {
  PENDING_MARKER_KEY,
  takePendingPage,
  type PendingPageMarker
} from "./core/pendingHtml";
import type { AttachedFrame } from "./core/frameBridge";
import type { TemplateDef } from "./templates";
import styles from "./styles/ui.module.css";

export function App() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [permissionPrompt, setPermissionPrompt] = useState<{ id: string; name: string } | null>(null);
  const opsRef = useRef<AttachedFrame | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const setFile = useEditorStore((s) => s.setFile);
  const setFileFromText = useEditorStore((s) => s.setFileFromText);
  const replaceHandle = useEditorStore((s) => s.replaceHandle);
  const setAssetsDir = useEditorStore((s) => s.setAssetsDir);
  const markClean = useEditorStore((s) => s.markClean);
  const setRecent = useEditorStore((s) => s.setRecent);
  const setSearchOpen = useEditorStore((s) => s.setSearchOpen);
  const hasFile = useEditorStore((s) => s.split !== null);

  const refreshRecent = useCallback(async () => {
    try {
      const list = await listRecent(10);
      setRecent(
        list.map((h) => ({
          id: h.id,
          name: h.name,
          lastOpened: h.lastOpened,
          sourceUrl: h.sourceUrl
        }))
      );
    } catch (e) {
      console.warn("listRecent failed", e);
    }
  }, [setRecent]);

  // interactive=false は押されたボタンの直後ではない経路 (サイドパネルから開いた直後など)。
  // requestPermission はユーザー操作が要るので呼ばず、granted でなければ needs-permission を返す。
  const loadHandle = useCallback(
    async (
      handle: FileSystemFileHandle,
      name: string,
      interactive = true
    ): Promise<"opened" | "needs-permission" | "denied"> => {
      const ok = await verifyPermission(handle, true, interactive);
      if (!ok) {
        if (!interactive) return "needs-permission";
        setStatus("ファイルアクセスが許可されませんでした");
        return "denied";
      }
      const file = await handle.getFile();
      const buffer = await file.arrayBuffer();
      const { text, bom, newline } = decodeHtml(buffer);
      const split = splitHtml(text, bom, newline);
      setFile({ handle, name, split });
      await saveHandle({ name, handle });
      await refreshRecent();
      setStatus(`${name} を開きました`);
      return "opened";
    },
    [setFile, refreshRecent]
  );

  const handleOpen = useCallback(async () => {
    setBusy(true);
    try {
      const result = await openHtmlFile();
      if (!result) return;
      await loadHandle(result.handle, result.name);
      // 別の文書に切り替えたので、前の「許可して開く」ボタンは外す (押すと今の文書を差し替えるため)
      setPermissionPrompt(null);
    } catch (e) {
      setStatus(`開けませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [loadHandle]);

  const openRecent = useCallback(
    async (id: string, interactive: boolean) => {
      setBusy(true);
      try {
        const list = await listRecent(50);
        const item = list.find((h) => h.id === id);
        if (!item) {
          setStatus("該当の最近ファイルが見つかりません");
          return;
        }
        const result = await loadHandle(item.handle, item.name, interactive);
        if (result === "needs-permission") {
          setPermissionPrompt({ id: item.id, name: item.name });
          setStatus(`${item.name} を開くには、ファイルへのアクセス許可が必要です`);
          return;
        }
        setPermissionPrompt(null);
        if (result === "opened") await touchHandle(item.id);
      } catch (e) {
        const msg = (e as Error).message;
        // 消えたファイルは例外名で判定する (message の文言は Chrome の版で変わる)
        if ((e as DOMException).name === "NotFoundError" || msg.includes("NotFoundError") || msg.includes("not found")) {
          await removeHandle(id);
          await refreshRecent();
          setPermissionPrompt(null);
        }
        setStatus(`開けませんでした: ${msg}`);
      } finally {
        setBusy(false);
      }
    },
    [loadHandle, refreshRecent]
  );

  // エディタ内の「最近」からの操作 = クリック直後なので、そのまま許可を求めてよい
  const handleOpenRecent = useCallback((id: string) => openRecent(id, true), [openRecent]);

  const handleNewFromTemplate = useCallback(
    (tpl: TemplateDef) => {
      try {
        const buffer = new TextEncoder().encode(tpl.html).buffer as ArrayBuffer;
        const { text, bom, newline } = decodeHtml(buffer);
        const split = splitHtml(text, bom, newline);
        setFileFromText({ name: `${tpl.label}.html`, split });
        setPermissionPrompt(null);
        setStatus(`テンプレ「${tpl.label}」から新規作成しました`);
      } catch (e) {
        setStatus(`テンプレ読込失敗: ${(e as Error).message}`);
      }
    },
    [setFileFromText]
  );

  const buildBytes = useCallback((): Uint8Array | null => {
    const { split } = useEditorStore.getState();
    const ops = opsRef.current;
    if (!split || !ops) return null;
    const editedBody = ops.getBodyInnerForSave();
    const restored = rearmScripts(editedBody);
    return assembleHtml(split, restored);
  }, []);

  const handleSave = useCallback(async () => {
    const state = useEditorStore.getState();
    setBusy(true);
    try {
      const bytes = buildBytes();
      if (!bytes) return;
      if (state.fileHandle) {
        await saveHtmlFile(state.fileHandle, bytes);
        markClean();
        if (state.fileName) {
          await saveHandle({ name: state.fileName, handle: state.fileHandle });
          await refreshRecent();
        }
        setStatus(`保存しました: ${state.fileName ?? ""}`);
        return;
      }
      const handle = await saveAsHtmlFile(bytes, state.fileName ?? "untitled.html");
      if (!handle) return;
      const file = await handle.getFile();
      replaceHandle(handle, file.name);
      await saveHandle({ name: file.name, handle });
      await refreshRecent();
      markClean();
      setStatus(`保存しました: ${file.name}`);
    } catch (e) {
      setStatus(`保存できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [buildBytes, markClean, replaceHandle, refreshRecent]);

  const handleSaveAs = useCallback(async () => {
    const state = useEditorStore.getState();
    setBusy(true);
    try {
      const bytes = buildBytes();
      if (!bytes) return;
      const handle = await saveAsHtmlFile(bytes, state.fileName ?? "untitled.html");
      if (!handle) return;
      const file = await handle.getFile();
      replaceHandle(handle, file.name);
      await saveHandle({ name: file.name, handle });
      await refreshRecent();
      markClean();
      setStatus(`別名で保存しました: ${file.name}`);
    } catch (e) {
      setStatus(`保存できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [buildBytes, markClean, replaceHandle, refreshRecent]);

  const handlePickAssets = useCallback(async () => {
    setBusy(true);
    try {
      const dir = await pickAssetsDirectory();
      if (!dir) return;
      setAssetsDir(dir);
      setStatus(`画像フォルダを設定しました: ${dir.name}`);
    } catch (e) {
      setStatus(`フォルダを指定できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [setAssetsDir]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        if (e.shiftKey) void handleSaveAs();
        else void handleSave();
        return;
      }
      if (mod && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        setSearchOpen(true, false);
        return;
      }
      if (mod && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        setSearchOpen(true, true);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSave, handleSaveAs, setSearchOpen]);

  const handleAttached = useCallback((ops: AttachedFrame | null) => {
    opsRef.current = ops;
  }, []);

  useEffect(() => {
    void refreshRecent();
  }, [refreshRecent]);

  useEffect(() => {
    (async () => {
      try {
        const recentData = await chrome.storage.session.get(["pendingRecentId"]);
        const recentId = recentData.pendingRecentId as string | undefined;
        if (recentId) {
          await chrome.storage.session.remove(["pendingRecentId"]);
          // タブを開いた直後でクリックの後ではない → 許可ダイアログは出さず、必要ならボタンを出す
          await openRecent(recentId, false);
          return;
        }
      } catch (e) {
        console.warn("pending recent load failed", e);
      }
      try {
        // HTML 本体は IndexedDB、session には印だけ (service-worker.ts の openEditorForTab)。
        const data = await chrome.storage.session.get([PENDING_MARKER_KEY]);
        const marker = data[PENDING_MARKER_KEY] as PendingPageMarker | undefined;
        if (!marker) return;
        await chrome.storage.session.remove([PENDING_MARKER_KEY]);
        const rawHtml = await takePendingPage(marker.id);
        if (!rawHtml) {
          setStatus("表示中のページを受け取れませんでした。元のタブでもう一度「エディタで開く」を押してください");
          return;
        }
        const buffer = new TextEncoder().encode(rawHtml).buffer as ArrayBuffer;
        const { text, bom, newline } = decodeHtml(buffer);
        const split = splitHtml(text, bom, newline);
        setFileFromText({
          name: marker.name || "page.html",
          split,
          sourceUrl: marker.url
        });
        setPermissionPrompt(null);
        setStatus(`表示中のページを読み込みました: ${marker.name || "page.html"}`);
      } catch (e) {
        console.warn("pending session load failed", e);
      }
    })();
  }, [setFileFromText, openRecent]);

  return (
    <div className={styles.app}>
      <div className={styles.fileBarArea}>
        <FileBar
          onOpen={handleOpen}
          onSave={handleSave}
          onSaveAs={handleSaveAs}
          onPickAssets={handlePickAssets}
          onNewFromTemplate={handleNewFromTemplate}
          onOpenRecent={handleOpenRecent}
          busy={busy}
        />
      </div>
      <div className={styles.ribbonArea}>
        <Ribbon
          iframeRef={iframeRef}
          disabled={!hasFile || busy}
          onOpenSearch={() => setSearchOpen(true, false)}
          onPickAssets={handlePickAssets}
        />
      </div>
      <div className={styles.searchArea}>
        <SearchBar iframeRef={iframeRef} />
      </div>
      <div className={styles.outlineArea}>
        <OutlinePane iframeRef={iframeRef} attached={hasFile} />
      </div>
      <div className={styles.mainArea}>
        <EditorFrame onAttached={handleAttached} iframeRef={iframeRef} />
        <FloatingToolbar iframeRef={iframeRef} active={hasFile} />
        <CellMenu iframeRef={iframeRef} active={hasFile} />
      </div>
      <footer className={`${styles.status} ${styles.statusArea}`}>
        {status || "Ctrl+S 保存 / Ctrl+F 検索 / Tab でセル移動"}
        {permissionPrompt && (
          <button
            type="button"
            className={styles.statusAction}
            disabled={busy}
            onClick={() => void handleOpenRecent(permissionPrompt.id)}
          >
            許可して開く: {permissionPrompt.name}
          </button>
        )}
      </footer>
    </div>
  );
}

// satisfy unused vars
void ([] as StoredHandle[]);
