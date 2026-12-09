const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const api: typeof import("./handleStore") = await import(new URL("./handleStore.ts", import.meta.url).href);

function fakeHandle(queried: PermissionState, requested: PermissionState) {
  const calls: string[] = [];
  const handle = {
    async queryPermission() {
      calls.push("query");
      return queried;
    },
    async requestPermission() {
      calls.push("request");
      return requested;
    }
  } as unknown as FileSystemFileHandle;
  return { handle, calls };
}

test("already granted passes without asking", async () => {
  const { handle, calls } = fakeHandle("granted", "denied");
  assert.equal(await api.verifyPermission(handle, true), true);
  assert.deepEqual(calls, ["query"]);
});

test("not granted asks by default and follows the answer", async () => {
  const yes = fakeHandle("prompt", "granted");
  assert.equal(await api.verifyPermission(yes.handle, true), true);
  assert.deepEqual(yes.calls, ["query", "request"]);
  const no = fakeHandle("prompt", "denied");
  assert.equal(await api.verifyPermission(no.handle, true), false);
});

test("request=false never calls requestPermission (no user gesture available)", async () => {
  const { handle, calls } = fakeHandle("prompt", "granted");
  assert.equal(await api.verifyPermission(handle, true, false), false);
  assert.deepEqual(calls, ["query"]);
  const granted = fakeHandle("granted", "denied");
  assert.equal(await api.verifyPermission(granted.handle, true, false), true);
});
