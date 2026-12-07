export const LOCAL_SEARCH_HOST_NAME = "com.miyafcos.tabhub_localsearch";
export const LOCAL_SEARCH_PROTOCOL_VERSION = 1;

export type LocalSearchState =
  | "idle"
  | "connecting"
  | "ready"
  | "config-missing"
  | "unavailable"
  | "error";

export interface LocalSearchResult {
  resultId: string;
  name: string;
  displayParent: string;
  kind: "file" | "directory";
  size: number | null;
  modified: string | null;
  allowedActions: string[];
}

export interface LocalSearchResponse {
  requestId: string;
  ok: boolean;
  op?: "hello" | "search" | "count" | "act" | "cancel";
  protocol?: number;
  state?: string;
  engine?: { state?: string };
  results?: LocalSearchResult[];
  nextCursor?: string | null;
  total?: { kind?: string; value?: number };
  cancelled?: boolean;
}

type LocalSearchRequestBody =
  | { op: "hello" }
  | { op: "search"; query: string; limit: number; cursor?: string }
  | { op: "count"; query: string }
  | ({ op: "act"; action: "reveal" | "open" } & ({ path: string } | { resultId: string }))
  | { op: "cancel"; targetRequestId: string };

export type LocalSearchRequest = LocalSearchRequestBody & {
  version: 1;
  requestId: string;
};

interface NativeEvent<T> {
  addListener(listener: (value: T) => void): void;
  removeListener?(listener: (value: T) => void): void;
}

export interface LocalNativePort {
  postMessage(message: LocalSearchRequest): void;
  disconnect(): void;
  onMessage: NativeEvent<unknown>;
  onDisconnect: NativeEvent<LocalNativePort>;
}

interface PendingRequest {
  op: LocalSearchRequestBody["op"];
  resolve: (response: LocalSearchResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface LocalSearchClientOptions {
  connect?: () => LocalNativePort;
  timeoutMs?: number;
  unavailableRetryMs?: number;
  now?: () => number;
  readLastError?: () => string | undefined;
}

export interface LocalSearchClient {
  getState(): LocalSearchState;
  search(query: string, limit: number, cursor?: string): Promise<LocalSearchResponse>;
  count(query: string): Promise<LocalSearchResponse>;
  reveal(target: { path: string } | { resultId: string }): Promise<LocalSearchResponse>;
  open(target: { path: string } | { resultId: string }): Promise<LocalSearchResponse>;
  cancel(requestId: string): Promise<LocalSearchResponse>;
  cancelInflight(): void;
  onStateChange(listener: (state: LocalSearchState) => void): () => void;
}

export class LocalSearchClientError extends Error {
  readonly state: string;

  constructor(state: string, message: string = state) {
    super(message);
    this.name = "LocalSearchClientError";
    this.state = state;
  }
}

export function frameLocalSearchRequest(requestId: string, body: LocalSearchRequestBody): LocalSearchRequest {
  return { version: LOCAL_SEARCH_PROTOCOL_VERSION, requestId, ...body };
}

export function normalizeLocalSearchQuery(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const characters = Array.from(trimmed);
  if (characters.length >= 2) return trimmed;
  return /[\u3005\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\u{20000}-\u{2fa1f}]/u.test(trimmed)
    ? trimmed
    : null;
}

export function fileUrlToWindowsPath(url: string): string | null {
  const scheme = url.match(/^file:/i);
  if (!scheme) return null;
  const afterScheme = url.slice(scheme[0].length);
  const hashIndex = afterScheme.indexOf("#");
  const withoutFragment = hashIndex < 0 ? afterScheme : afterScheme.slice(0, hashIndex);
  if (!withoutFragment) return null;

  let rest: string;
  let isUnc = false;
  if (withoutFragment.startsWith("///")) {
    rest = withoutFragment.slice(3);
  } else if (withoutFragment.startsWith("//")) {
    const afterAuthority = withoutFragment.slice(2);
    const slash = afterAuthority.search(/[/\\]/);
    const host = (slash < 0 ? afterAuthority : afterAuthority.slice(0, slash)).toLowerCase();
    if (host === "localhost" || host === "") {
      rest = slash < 0 ? "" : afterAuthority.slice(slash + 1);
    } else {
      isUnc = true;
      rest = afterAuthority;
    }
  } else {
    rest = withoutFragment.replace(/^\/+/, "");
  }
  if (!rest) return null;
  const decoded: string[] = [];
  for (const segment of rest.split("/")) {
    try {
      decoded.push(decodeURIComponent(segment));
    } catch {
      return null;
    }
  }
  const path = `${isUnc ? "\\\\" : ""}${decoded.join("\\")}`;
  return path ? path.normalize("NFC") : null;
}

export function localResultWindowsPath(result: Pick<LocalSearchResult, "displayParent" | "name">): string {
  const parent = result.displayParent.replace(/[\\/]+$/, "");
  return `${parent}\\${result.name}`.replace(/\//g, "\\").normalize("NFC");
}

export interface TypedLocalPath {
  path: string;
  kind: "file" | "directory";
}

function collapseWindowsSlashes(path: string): string {
  if (path.startsWith("\\\\")) return `\\\\${path.slice(2).replace(/\\+/g, "\\")}`;
  return path.replace(/\\+/g, "\\");
}

function stripTrailingWindowsSlash(path: string): string {
  if (/^[a-zA-Z]:\\$/.test(path)) return path;
  return path.replace(/\\+$/, "");
}

function isWindowsAbsolutePath(path: string): boolean {
  return /^[a-zA-Z]:\\/.test(path) || /^\\\\[^\\]+\\/.test(path);
}

function typedPathKind(path: string, hadTrailingSlash: boolean): "file" | "directory" {
  if (hadTrailingSlash && !/^[a-zA-Z]:\\$/.test(path)) return "directory";
  const last = path.split("\\").pop() ?? "";
  return /\.(?:html?|pdf)$/i.test(last) ? "file" : "directory";
}

export function parseTypedLocalPath(query: string): TypedLocalPath | null {
  let trimmed = query.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return null;

  let raw: string | null = null;
  if (/^file:/i.test(trimmed)) {
    const converted = fileUrlToWindowsPath(trimmed);
    raw = converted ? collapseWindowsSlashes(converted) : null;
  } else {
    const windows = trimmed.replace(/\//g, "\\");
    if (isWindowsAbsolutePath(windows)) {
      raw = collapseWindowsSlashes(windows).normalize("NFC");
    }
  }
  if (!raw) return null;
  const hadTrailingSlash = /\\$/.test(raw) && !/^[a-zA-Z]:\\$/.test(raw);
  const path = stripTrailingWindowsSlash(raw);
  if (!path || !isWindowsAbsolutePath(path)) return null;
  return { path, kind: typedPathKind(path, hadTrailingSlash) };
}

export async function openTypedPath(
  client: Pick<LocalSearchClient, "open" | "reveal">,
  path: string
): Promise<LocalSearchResponse> {
  const opened = await client.open({ path });
  if (opened.state === "invalid-request") return client.reveal({ path });
  return opened;
}

function isResponse(value: unknown): value is LocalSearchResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LocalSearchResponse>;
  return typeof candidate.requestId === "string" && typeof candidate.ok === "boolean";
}

function defaultConnect(): LocalNativePort {
  return chrome.runtime.connectNative(LOCAL_SEARCH_HOST_NAME) as unknown as LocalNativePort;
}

function defaultReadLastError(): string | undefined {
  return typeof chrome === "undefined" ? undefined : chrome.runtime.lastError?.message;
}

function isHostMissingMessage(message: string): boolean {
  return /native messaging host.*not found|specified native messaging host not found|native host has exited|access to the specified native messaging host is forbidden/i.test(
    message
  );
}

export function createLocalSearchClient(options: LocalSearchClientOptions = {}): LocalSearchClient {
  const connect = options.connect ?? defaultConnect;
  const timeoutMs = options.timeoutMs ?? 5000;
  const unavailableRetryMs = options.unavailableRetryMs ?? 30_000;
  const now = options.now ?? Date.now;
  const readLastError = options.readLastError ?? defaultReadLastError;
  const listeners = new Set<(state: LocalSearchState) => void>();
  const pending = new Map<string, PendingRequest>();

  let state: LocalSearchState = "idle";
  let port: LocalNativePort | null = null;
  let connectionPromise: Promise<LocalSearchState> | null = null;
  let nextRequestNumber = 1;
  let unavailableUntil = 0;
  let errorRetryUntil = 0;
  let lastEngineState: string | null = null;
  let helloSucceeded = false;
  let searchGeneration = 0;
  let countGeneration = 0;
  let activeSearchToken = 0;
  let activeCountToken = 0;
  let activeSearchRequestId: string | null = null;
  let activeCountRequestId: string | null = null;
  let consecutiveTimeouts = 0;

  const setState = (next: LocalSearchState) => {
    if (state === next) return;
    state = next;
    for (const listener of listeners) listener(state);
  };

  const nextRequestId = () => `r${nextRequestNumber++}`;

  const failureState = (): string => {
    if (state === "unavailable") return "unavailable";
    if (state === "config-missing") return "config-missing";
    if (lastEngineState && lastEngineState !== "ready") return lastEngineState;
    return "error";
  };

  const retire = (requestId: string, response?: LocalSearchResponse) => {
    const item = pending.get(requestId);
    if (!item) return false;
    pending.delete(requestId);
    clearTimeout(item.timer);
    if (response) item.resolve(response);
    return true;
  };

  const rejectAll = (error: Error) => {
    for (const [requestId, item] of pending) {
      pending.delete(requestId);
      clearTimeout(item.timer);
      item.reject(error);
    }
    activeSearchRequestId = null;
    activeCountRequestId = null;
  };

  const handleMessage = (message: unknown) => {
    if (!isResponse(message)) return;
    const item = pending.get(message.requestId);
    if (!item) return;
    retire(message.requestId, message);
  };

  const teardown = () => {
    const current = port;
    if (!current) return;
    port = null;
    current.onMessage.removeListener?.(handleMessage);
    current.onDisconnect.removeListener?.(handleDisconnect);
    try {
      current.disconnect();
    } catch {
      // The port may already be dead; listeners are already detached.
    }
  };

  const handleDisconnect = (disconnected?: LocalNativePort) => {
    if (disconnected ? disconnected !== port : !port) return;
    const message = readLastError() ?? "";
    const beforeHello = !helloSucceeded || state === "connecting";
    const dying = port;
    port = null;
    helloSucceeded = false;
    dying?.onMessage.removeListener?.(handleMessage);
    dying?.onDisconnect.removeListener?.(handleDisconnect);
    connectionPromise = null;
    if (beforeHello || isHostMissingMessage(message)) {
      unavailableUntil = now() + unavailableRetryMs;
      setState("unavailable");
      rejectAll(new LocalSearchClientError("unavailable", message || "native host unavailable"));
      return;
    }
    errorRetryUntil = now() + unavailableRetryMs;
    setState("error");
    rejectAll(new LocalSearchClientError(failureState(), message || "native host disconnected"));
  };

  const failOpenPort = (error: LocalSearchClientError, next: LocalSearchState, backoff = true) => {
    teardown();
    helloSucceeded = false;
    if (next === "unavailable") unavailableUntil = now() + unavailableRetryMs;
    else errorRetryUntil = backoff ? now() + unavailableRetryMs : 0;
    setState(next);
    rejectAll(error);
  };

  const applyHelloResponse = (response: LocalSearchResponse): LocalSearchState => {
    if (!response.ok) {
      lastEngineState = response.state ?? "error";
      errorRetryUntil = now() + unavailableRetryMs;
      setState("error");
      return state;
    }
    if (typeof response.protocol === "number" && response.protocol !== LOCAL_SEARCH_PROTOCOL_VERSION) {
      lastEngineState = "protocol-mismatch";
      errorRetryUntil = now() + unavailableRetryMs;
      setState("error");
      return state;
    }
    const engineState = response.engine?.state;
    lastEngineState = engineState ?? "ready";
    helloSucceeded = true;
    if (engineState === "ready" || engineState === "config-missing") {
      errorRetryUntil = 0;
      setState(engineState);
    } else {
      errorRetryUntil = now() + unavailableRetryMs;
      setState("error");
    }
    return state;
  };

  const dispatch = (body: LocalSearchRequestBody): { requestId: string; response: Promise<LocalSearchResponse> } => {
    if (!port) throw new LocalSearchClientError(state === "unavailable" ? "unavailable" : failureState());
    const requestId = nextRequestId();
    const request = frameLocalSearchRequest(requestId, body);
    const response = new Promise<LocalSearchResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.has(requestId)) return;
        consecutiveTimeouts += 1;
        failOpenPort(
          new LocalSearchClientError("error", `native host request timed out: ${body.op}`),
          "error",
          consecutiveTimeouts >= 2
        );
      }, timeoutMs);
      pending.set(requestId, { op: body.op, resolve, reject, timer });
      try {
        port!.postMessage(request);
      } catch (error) {
        failOpenPort(
          error instanceof LocalSearchClientError
            ? error
            : new LocalSearchClientError("error", error instanceof Error ? error.message : String(error)),
          "error"
        );
      }
    });
    return { requestId, response };
  };

  const runHelloAttempt = async (reusePort: boolean): Promise<LocalSearchState> => {
    setState("connecting");
    helloSucceeded = false;
    try {
      if (!reusePort) {
        teardown();
        port = connect();
        port.onMessage.addListener(handleMessage);
        port.onDisconnect.addListener(handleDisconnect);
      }
      const hello = dispatch({ op: "hello" });
      return applyHelloResponse(await hello.response);
    } catch (error) {
      if (state !== "unavailable") setState("error");
      throw error;
    }
  };

  const ensureConnected = async (): Promise<LocalSearchState> => {
    if (connectionPromise) return connectionPromise;
    if (port && (state === "ready" || state === "config-missing")) return state;
    if (port) {
      if (now() < errorRetryUntil) throw new LocalSearchClientError(failureState());
      const attempt = runHelloAttempt(true);
      connectionPromise = attempt;
      try {
        return await attempt;
      } finally {
        if (connectionPromise === attempt) connectionPromise = null;
      }
    }
    if (state === "unavailable" && now() < unavailableUntil) throw new LocalSearchClientError("unavailable");
    if (state === "error" && now() < errorRetryUntil) throw new LocalSearchClientError(failureState());
    const attempt = runHelloAttempt(false);
    connectionPromise = attempt;
    try {
      return await attempt;
    } finally {
      if (connectionPromise === attempt) connectionPromise = null;
    }
  };

  const cancel = async (requestId: string): Promise<LocalSearchResponse> => {
    const item = pending.get(requestId);
    const retired = retire(requestId, {
      requestId,
      ok: false,
      op: item?.op,
      state: "cancelled"
    });
    if (activeSearchRequestId === requestId) activeSearchRequestId = null;
    if (activeCountRequestId === requestId) activeCountRequestId = null;
    if (!retired) return { requestId, ok: true, op: "cancel", cancelled: false };
    if (port) {
      try {
        port.postMessage(frameLocalSearchRequest(nextRequestId(), { op: "cancel", targetRequestId: requestId }));
      } catch {
        // Best-effort: the target request is already retired locally.
      }
    }
    return { requestId, ok: true, op: "cancel", cancelled: true };
  };

  const cancelInflight = () => {
    searchGeneration += 1;
    countGeneration += 1;
    activeSearchToken = 0;
    activeCountToken = 0;
    const searchId = activeSearchRequestId;
    const countId = activeCountRequestId;
    activeSearchRequestId = null;
    activeCountRequestId = null;
    if (searchId) void cancel(searchId);
    if (countId) void cancel(countId);
  };

  const requireReady = async () => {
    const current = await ensureConnected();
    if (current !== "ready") throw new LocalSearchClientError(failureState());
  };

  const runExclusive = async (
    kind: "search" | "count",
    query: string,
    send: () => { requestId: string; response: Promise<LocalSearchResponse> }
  ): Promise<LocalSearchResponse> => {
    const token = kind === "search" ? ++searchGeneration : ++countGeneration;
    if (kind === "search") {
      const previousId = activeSearchRequestId;
      activeSearchToken = token;
      if (previousId) void cancel(previousId);
    } else {
      const previousId = activeCountRequestId;
      activeCountToken = token;
      if (previousId) void cancel(previousId);
    }

    const normalized = normalizeLocalSearchQuery(query);
    if (!normalized) {
      if (kind === "search" && activeSearchToken === token) activeSearchToken = 0;
      if (kind === "count" && activeCountToken === token) activeCountToken = 0;
      throw new LocalSearchClientError("query-too-short");
    }

    try {
      await requireReady();
      const stillOwner = kind === "search" ? activeSearchToken === token : activeCountToken === token;
      if (!stillOwner) throw new LocalSearchClientError("cancelled");
      const request = send();
      const stillOwnerAfterDispatch = kind === "search" ? activeSearchToken === token : activeCountToken === token;
      if (!stillOwnerAfterDispatch) {
        void cancel(request.requestId);
        throw new LocalSearchClientError("cancelled");
      }
      if (kind === "search") activeSearchRequestId = request.requestId;
      else activeCountRequestId = request.requestId;
      try {
        const response = await request.response;
        consecutiveTimeouts = 0;
        return response;
      } finally {
        if (kind === "search" && activeSearchRequestId === request.requestId) activeSearchRequestId = null;
        if (kind === "count" && activeCountRequestId === request.requestId) activeCountRequestId = null;
      }
    } finally {
      if (kind === "search" && activeSearchToken === token) activeSearchToken = 0;
      if (kind === "count" && activeCountToken === token) activeCountToken = 0;
    }
  };

  return {
    getState: () => state,
    async search(query, limit, cursor) {
      return runExclusive("search", query, () => dispatch({
        op: "search",
        query: normalizeLocalSearchQuery(query) as string,
        limit: Math.max(1, Math.min(50, Math.trunc(limit))),
        ...(cursor ? { cursor } : {})
      }));
    },
    async count(query) {
      return runExclusive("count", query, () => dispatch({
        op: "count",
        query: normalizeLocalSearchQuery(query) as string
      }));
    },
    async reveal(target) {
      await ensureConnected();
      const request = dispatch({ op: "act", action: "reveal", ...target });
      const response = await request.response;
      consecutiveTimeouts = 0;
      return response;
    },
    async open(target) {
      await ensureConnected();
      const request = dispatch({ op: "act", action: "open", ...target });
      const response = await request.response;
      consecutiveTimeouts = 0;
      return response;
    },
    cancel,
    cancelInflight,
    onStateChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

export const localSearchClient = createLocalSearchClient();
