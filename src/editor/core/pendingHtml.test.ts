const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const api: typeof import("./pendingHtml") = await import(new URL("./pendingHtml.ts", import.meta.url).href);

function memoryKv(): import("./pendingHtml").PendingKV & { size(): number } {
  const m = new Map<string, string>();
  return {
    async put(k, v) {
      m.set(k, v);
    },
    async get(k) {
      return m.get(k);
    },
    async delete(k) {
      m.delete(k);
    },
    async clear() {
      m.clear();
    },
    size: () => m.size
  };
}

test("the marker is small and holds no HTML body", async () => {
  const kv = memoryKv();
  const html = "<!DOCTYPE html>\n<html>" + "x".repeat(12 * 1024 * 1024) + "</html>";
  const marker = await api.stashPendingPage(
    { html, name: "page.html", url: "https://example.com/page.html", title: "題" },
    kv,
    1234
  );
  assert.deepEqual(Object.keys(marker).sort(), ["at", "id", "name", "title", "url"]);
  assert.equal(marker.at, 1234);
  assert.ok(JSON.stringify(marker).length < 500);
});

test("take returns the body once and removes it", async () => {
  const kv = memoryKv();
  const marker = await api.stashPendingPage({ html: "<p>a</p>", name: "a.html", url: "u", title: "t" }, kv);
  assert.equal(await api.takePendingPage(marker.id, kv), "<p>a</p>");
  assert.equal(kv.size(), 0);
  assert.equal(await api.takePendingPage(marker.id, kv), undefined);
});

test("stash keeps a single slot: an older leftover is cleared", async () => {
  const kv = memoryKv();
  const first = await api.stashPendingPage({ html: "1", name: "1.html", url: "u1", title: "t1" }, kv);
  const second = await api.stashPendingPage({ html: "2", name: "2.html", url: "u2", title: "t2" }, kv);
  assert.notEqual(first.id, second.id);
  assert.equal(await api.takePendingPage(first.id, kv), undefined);
  assert.equal(await api.takePendingPage(second.id, kv), "2");
});

test("clear on startup drops every leftover body", async () => {
  const kv = memoryKv();
  await kv.put("left-1", "<p>1</p>");
  await kv.put("left-2", "<p>2</p>");
  await api.clearPendingPages(kv);
  assert.equal(kv.size(), 0);
});

test("discard drops a stashed body", async () => {
  const kv = memoryKv();
  const marker = await api.stashPendingPage({ html: "z", name: "z.html", url: "u", title: "t" }, kv);
  await api.discardPendingPage(marker.id, kv);
  assert.equal(kv.size(), 0);
});
