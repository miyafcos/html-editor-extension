import { openDB } from "idb";

// 「表示中のタブをエディタで開く」の受け渡し。HTML 本体は拡張オリジンの IndexedDB に置き、
// chrome.storage.session (上限 10 MB・超えると set が失敗する) には小さな印だけを置く。
// 印の id でエディタ側が本体を取り出して消す。service worker とエディタは同じ拡張オリジン
// なので同じ DB を見る。

const DB_NAME = "html-editor-pending";
const STORE = "pages";

export const PENDING_MARKER_KEY = "pendingPage";

export interface PendingPageMarker {
  id: string;
  name: string;
  url: string;
  title: string;
  at: number;
}

export interface PendingKV {
  put(key: string, html: string): Promise<void>;
  get(key: string): Promise<string | undefined>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

let dbPromise: ReturnType<typeof openIdb> | null = null;

function openIdb() {
  return openDB(DB_NAME, 1, {
    upgrade(d) {
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
    }
  });
}

function idbKv(): PendingKV {
  const db = () => (dbPromise ??= openIdb());
  return {
    async put(key, html) {
      await (await db()).put(STORE, html, key);
    },
    async get(key) {
      return (await (await db()).get(STORE, key)) as string | undefined;
    },
    async delete(key) {
      await (await db()).delete(STORE, key);
    },
    async clear() {
      await (await db()).clear(STORE);
    }
  };
}

/** 本体を置き、session に入れる印を返す。置き場は 1 枠だけなので古い取り残しはここで消える。 */
export async function stashPendingPage(
  page: { html: string; name: string; url: string; title: string },
  kv: PendingKV = idbKv(),
  now: number = Date.now()
): Promise<PendingPageMarker> {
  const id = crypto.randomUUID();
  await kv.clear();
  await kv.put(id, page.html);
  return { id, name: page.name, url: page.url, title: page.title, at: now };
}

/** 本体を取り出して消す。無ければ undefined (すでに取り出し済み・消えた)。 */
export async function takePendingPage(id: string, kv: PendingKV = idbKv()): Promise<string | undefined> {
  const html = await kv.get(id);
  await kv.delete(id);
  return html;
}

/** 印を置けなかったときなど、置いた本体を捨てる。 */
export async function discardPendingPage(id: string, kv: PendingKV = idbKv()): Promise<void> {
  await kv.delete(id);
}

/**
 * 受け取られずに残った本体をすべて捨てる。ブラウザの起動時に呼ぶ。
 * 印を置く storage.session はブラウザを閉じると消えるが、IndexedDB の本体はディスクに残る
 * (エディタのタブを読む前に閉じたときなど)。起動時には待っているエディタが無いので全部消してよい。
 */
export async function clearPendingPages(kv: PendingKV = idbKv()): Promise<void> {
  await kv.clear();
}
