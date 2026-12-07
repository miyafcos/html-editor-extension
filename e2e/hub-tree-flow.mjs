import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { HUB_TAGS_URL } from "../src/newtab/hubtags.ts";
import { S } from "../src/newtab/strings.ts";

export const treeFixture = {
  category: "サンプル",
  sourceA: "FB_担当ごと",
  sourceB: "サンプル数学_第2回の制作",
  tagA: "校正",
  tagB: "数I",
  titleA: "第2回のフィードバック",
  titleB: "第2回 スライド確認",
  titleC: "台割 第2回",
  a: "303030303030",
  b: "303030303031",
  c: "303030303032",
  version: "303030303033"
};

export function hubTagMockScript(rows = []) {
  return `(() => {
    const tags = new Map(${JSON.stringify(rows.map(({ i, g }) => [i, g]))});
    const network = globalThis.fetch.bind(globalThis);
    const apply = (change) => change.ids.map((i) => {
      const g = [...new Set([...(tags.get(i) ?? []), ...change.add])]
        .filter((tag) => !change.remove.includes(tag));
      tags.set(i, g);
      return { i, g };
    });
    const mock = { online: tags.size > 0, pending: null, requests: [], queue: [] };
    mock.flush = () => mock.queue.splice(0).forEach(apply);
    globalThis.__treeTagMock = mock;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url !== ${JSON.stringify(HUB_TAGS_URL)}) return network(input, init);
      if (!mock.online) throw new TypeError("fixture server is offline");
      if (init?.method !== "POST") return Response.json({ writable: true, pending: mock.queue.length > 0 });
      const change = JSON.parse(init.body);
      mock.requests.push(change);
      return new Promise((resolve) => {
        mock.pending = (status) => {
          mock.pending = null;
          if (status === 202) {
            mock.queue.push(change);
            return resolve(Response.json({ queued: true, add: change.add }, { status }));
          }
          if (status !== 200) return resolve(new Response("", { status }));
          mock.flush();
          resolve(Response.json(apply(change)));
        };
      });
    };
  })();`;
}

async function chromePostOrigin(evaluate) {
  const server = createServer((request, response) => {
    const origin = request.headers.origin ?? null;
    if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "POST");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
      response.writeHead(204).end();
    } else {
      response.setHeader("Content-Type", "application/json");
      request.resume();
      response.end(JSON.stringify(origin));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/test-origin`;
    return await evaluate(`fetch(${JSON.stringify(url)}, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    }).then(response => response.json())`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

export async function verifyHubTreeFlow({
  cdp, hub: initialHub, evalIn, waitFor, check, setSearchQuery, hoverEntry, leaveHubRows, reopen, extensionId, profile
}) {
  let hub = initialHub;
  const evaluate = (code) => evalIn(cdp, hub.sessionId, code, 1);
  const element = (id) => `document.querySelector(${JSON.stringify(`[data-testid="${id}"]`)})`;
  const click = (id) => evaluate(`${element(id)}.click()`);
  const select = (id, modifiers = {}) => evaluate(
    `${element(`hub-index-select-${id}`)}.dispatchEvent(new MouseEvent("click", { bubbles: true, ${Object.entries(modifiers).map(([key, value]) => `${key}: ${value}`).join(", ")} }))`
  );
  const total = (n) => `${element("band-count-hub-index")}?.textContent === '${n}'`;
  const pressed = (id) => `${element(id)}?.getAttribute("aria-pressed") === "true"`;
  const checked = (id) => `${element(`hub-index-select-${id}`)}?.getAttribute("aria-checked") === "true"`;
  const rowContains = (id, text) => `${element(`hub-index-${id}`)}?.querySelector(".hub-index-meta")?.textContent.includes(${JSON.stringify(text)})`;
  const escape = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" }, hub.sessionId);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" }, hub.sessionId);
  };
  const wait = (condition) => waitFor(() => evaluate(condition));
  const output = join(profile, "hub-tree");
  mkdirSync(output, { recursive: true });
  const capture = async (name) => {
    await evaluate(`window.scrollTo(0, 0)`);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, hub.sessionId);
    const path = join(output, name + ".png");
    writeFileSync(path, Buffer.from(data, "base64"));
    console.log(`ARTIFACT ${path}`);
  };

  const { category, sourceA, sourceB, tagA, tagB, b, c } = treeFixture;
  const categoryId = `hub-index-category-${category}`;
  const sourceAId = `hub-index-source-${sourceA}`;
  const sourceBId = `hub-index-source-${sourceB}`;
  const tagAId = `hub-index-tag-${tagA}`;
  const tagBId = `hub-index-tag-${tagB}`;
  const december = "hub-index-month-2026-12";
  const input = "hub-tag-input";
  const selection = "hub-index-selection";
  const draft = "検収";

  const origin = await chromePostOrigin(evaluate);
  check("tree. Chrome sends the extension origin on JSON POST", origin === `chrome-extension://${extensionId}`, origin);

  await setSearchQuery(cdp, hub.sessionId, "サンプル 第2回");
  const base = await wait(total(3));
  await click(categoryId);
  await click("hub-index-tags-toggle");
  const facets = await wait(`${element(tagAId)}?.querySelector(".service-count")?.textContent === "3"
    && ${element(tagBId)}?.querySelector(".service-count")?.textContent === "2"
    && ${element(sourceBId)}?.querySelector("time")?.dateTime === "2026-12-07T13:00:00+09:00"`);
  await click(tagAId);
  await click(tagBId);
  const tagAnd = await wait(total(2));
  await click(sourceAId);
  const branchA = await wait(`${total(1)} && ${pressed(sourceAId)}`);
  await click(sourceBId);
  const branchB = await wait(`${total(1)} && ${pressed(sourceBId)} && !(${pressed(sourceAId)})`);
  await click(tagBId);
  const tree = await wait(`${total(2)} && ${element("hub-index-breadcrumb")}?.textContent.includes(${JSON.stringify(sourceB)})`);
  check("tree. search, category, source and tags layer together", Boolean(base && facets && tagAnd && branchA && branchB && tree));
  if (tree) await capture("01-tree");

  await click(december);
  const month = await wait(`${total(1)} && ${pressed(december)} && Boolean(${element(`hub-index-${b}`)})`);
  if (month) await capture("02-month");
  await select(b);
  const relatedButton = `${element("hub-related-tags")}?.querySelector("button")`;
  const displayedCount = await wait(`${relatedButton}?.querySelector(".service-count")?.textContent === "1"`);
  await evaluate(`${relatedButton}.click()`);
  const relatedCountMatches = await wait(`${total(1)} && !${element(selection)} && ${pressed(december)}`);
  check("tree. related-tag count equals the results in the current month and source", Boolean(displayedCount && relatedCountMatches));
  await click(december);
  const monthCleared = await wait(`${total(2)} && !(${pressed(december)})`);
  check("tree. selecting the same month again clears the month filter", Boolean(month && monthCleared));

  await select(b);
  const related = await wait(`${element("hub-related-source")}?.textContent.includes(${JSON.stringify(treeFixture.titleC)})
    && ${element("hub-related-tags")}?.textContent.includes(${JSON.stringify(tagA)})
    && ${element("hub-related-versions")}?.textContent.includes("旧版")`);
  const editable = await wait(`${element(input)}?.disabled === false`);
  const inputFocused = await evaluate(`(() => {
    const input = ${element(input)};
    input.focus();
    return document.activeElement === input;
  })()`);
  await escape();
  const afterEscape = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await afterEscape();
  const inputKept = await evaluate(checked(b));
  await evaluate(`${element(input)}.blur()`);
  await hoverEntry(cdp, hub.sessionId, "hub-ledger-tree-preview");
  const previewSelector = "document.querySelector('[data-preview-entry-id=hub-ledger-tree-preview]')";
  const previewOpened = await wait(`Boolean(${previewSelector})`);
  await escape();
  await afterEscape();
  const previewKept = await evaluate(checked(b));
  await leaveHubRows(cdp, hub.sessionId);
  check("tree. Escape keeps selection while typing and while the preview is open",
    Boolean(inputFocused && inputKept && previewOpened && previewKept),
    JSON.stringify({ inputFocused, inputKept, previewOpened, previewKept }));
  await select(c, { ctrlKey: true });
  const multi = await wait(`${checked(b)} && ${checked(c)}`);
  check("tree. row details and Ctrl selection", Boolean(related && editable && multi));

  await evaluate(`${element(input)}.focus()`);
  await cdp.send("Input.insertText", { text: draft }, hub.sessionId);
  await click("hub-tag-add");
  const optimisticAdd = await wait(`${rowContains(b, draft)} && ${rowContains(c, draft)}
    && typeof globalThis.__treeTagMock.pending === "function"`);
  const sent = await evaluate("globalThis.__treeTagMock.requests[0]");
  await evaluate("globalThis.__treeTagMock.pending(200)");
  const add = await wait(`${rowContains(b, draft)} && ${rowContains(c, draft)} && ${element(input)}?.disabled === false`);
  check("tree. two rows add the same tag immediately and keep the server response",
    Boolean(optimisticAdd && add && sent?.ids?.join() === [b, c].join() && sent.add?.[0] === draft));
  if (add) await capture("03-tags-added");

  const removeId = `hub-tag-remove-${draft}`;
  await click(removeId);
  const optimisticRemove = await wait(`!(${rowContains(b, draft)}) && !(${rowContains(c, draft)})
    && typeof globalThis.__treeTagMock.pending === "function"`);
  await evaluate("globalThis.__treeTagMock.pending(409)");
  const restored = await wait(`${rowContains(b, draft)} && ${rowContains(c, draft)}
    && ${element(selection)}?.querySelector('[role="alert"]')?.textContent === ${JSON.stringify(S.hubIndex.tagBusy)}`);
  await click(removeId);
  await wait(`typeof globalThis.__treeTagMock.pending === "function"`);
  await evaluate("globalThis.__treeTagMock.pending(200)");
  const removed = await wait(`!(${rowContains(b, draft)}) && !(${rowContains(c, draft)})
    && ${element(input)}?.disabled === false`);
  check("tree. failed removal restores both rows and a successful removal is confirmed", Boolean(optimisticRemove && restored && removed));
  if (removed) await capture("04-tags-removed");

  const legacy = "情報Ⅰ";
  const waitingStatus = "hub-tag-pending";
  await evaluate(`${element(input)}.focus()`);
  await cdp.send("Input.insertText", { text: "情報I" }, hub.sessionId);
  await click("hub-tag-add");
  await wait(`typeof globalThis.__treeTagMock.pending === "function"`);
  const canonicalRequest = await evaluate("globalThis.__treeTagMock.requests.at(-1).add[0]");
  await evaluate("globalThis.__treeTagMock.pending(202)");
  const queuedAdd = await wait(`${rowContains(b, legacy)} && ${rowContains(c, legacy)}
    && ${element(waitingStatus)}?.textContent === ${JSON.stringify(S.hubIndex.tagsQueued)}
    && ${element(input)}?.disabled === false`);
  if (queuedAdd) await capture("05-tags-pending");
  await click(`hub-tag-remove-${legacy}`);
  await wait(`typeof globalThis.__treeTagMock.pending === "function"`);
  await evaluate("globalThis.__treeTagMock.pending(202)");
  const queuedRemoval = await wait(`!(${rowContains(b, legacy)}) && !(${rowContains(c, legacy)})
    && Boolean(${element(waitingStatus)}) && ${element(input)}?.disabled === false`);
  await evaluate('globalThis.__treeTagMock.flush(); window.dispatchEvent(new Event("focus"))');
  const reconciled = await wait(`!${element(waitingStatus)} && !(${rowContains(b, legacy)}) && !(${rowContains(c, legacy)})`);
  check("tree. queued edits keep the known spelling and stay visible until the queue drains",
    Boolean(queuedAdd && queuedRemoval && reconciled && canonicalRequest === legacy));

  await evaluate(`${element(input)}.focus()`);
  await cdp.send("Input.insertText", { text: "SaitamaV" }, hub.sessionId);
  await click("hub-tag-add");
  await wait(`typeof globalThis.__treeTagMock.pending === "function"`);
  await evaluate("globalThis.__treeTagMock.pending(403)");
  const denied = await wait(`${element(selection)}?.querySelector('[role="alert"]')?.textContent === ${JSON.stringify(S.hubIndex.tagForbidden)}
    && ${element(input)}?.disabled === true && !(${rowContains(b, "SaitamaⅤ")})`);
  check("tree. HTTP 403 explains the permission failure and rolls tags back", Boolean(denied));

  await evaluate("document.activeElement?.blur()");
  await escape();
  const cleared = await wait(`!${element(selection)}`);
  await select(b);
  await select(c, { shiftKey: true });
  const range = await wait(`${checked(b)} && ${checked(c)}`);
  check("tree. Shift selects a range and Escape clears selection", Boolean(cleared && range));

  await evaluate('globalThis.__treeTagMock.online = false; window.dispatchEvent(new Event("focus"))');
  const offline = await wait(`${element(input)}?.disabled === true && ${total(2)}
    && ${element("hub-related-source")}?.querySelector("button")?.disabled === false`);
  await click(december);
  const offlineMonth = await wait(`${total(1)} && ${pressed(december)}`);
  check("tree. offline disables editing while browsing and related links stay available", Boolean(offline && offlineMonth));

  await click("hub-index-tree-toggle");
  hub = await reopen();
  await setSearchQuery(cdp, hub.sessionId, "サンプル 第2回");
  const restoredLayout = await wait(`${total(1)} && ${pressed(december)} && !${element("hub-index-tree")}
    && ${element("hub-index-breadcrumb")}?.textContent.includes(${JSON.stringify(sourceB)})`);
  await click("hub-index-tree-toggle");
  const restoredTags = await wait(pressed(tagAId));
  check("tree. category, source, month, tag and tree layout survive reload", Boolean(restoredLayout && restoredTags));
  await click(december);
  await click(tagAId);
  await evaluate(`${element("hub-index-breadcrumb")}.querySelector("button").click()`);
  return hub;
}
