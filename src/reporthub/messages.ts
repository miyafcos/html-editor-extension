export type Msg =
  | { type: "organize-tabs"; collapse?: boolean }
  | { type: "toggle-collapse" }
  | { type: "close-duplicate-tabs" }
  | {
      type: "close-duplicate-hub-tabs";
      windowId: number;
      hubTabId: number;
      kindScope: "all" | "web" | "html" | "pdf";
    }
  | {
      type: "close-all-hub-tabs";
      windowId: number;
      hubTabId: number;
      kindScope: "all" | "web" | "html" | "pdf";
    }
  | {
      type: "close-blank-hub-tabs";
      windowId: number;
      hubTabId: number;
    }
  | { type: "close-report-tabs" }
  | { type: "discard-report-tabs" }
  | { type: "undo-close" }
  | { type: "open-hub-dashboard" }
  | { type: "open-entries"; urls: string[] }
  | { type: "save-tabset"; name: string }
  | { type: "open-tabset"; id: string }
  | { type: "run-backfill" };

export interface MsgResponse {
  ok: boolean;
  count?: number;
  error?: string;
}

export function sendMsg(msg: Msg): Promise<MsgResponse> {
  return chrome.runtime.sendMessage(msg);
}
