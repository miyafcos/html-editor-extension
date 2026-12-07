const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const strings: typeof import("./strings") = await import(new URL("./strings.ts", import.meta.url).href);
const { S, formatSeenStamp, rowMeta } = strings;

// Local-time constructors keep these cases independent of the machine's zone.
const local = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime();

test("formatSeenStamp names today and yesterday with a zero-padded clock", () => {
  const now = local(2026, 9, 7, 15, 0);
  assert.equal(formatSeenStamp(local(2026, 9, 7, 9, 5), now), S.rowMeta.today("09:05"));
  assert.equal(formatSeenStamp(local(2026, 9, 7, 0, 0), now), S.rowMeta.today("00:00"));
  assert.equal(formatSeenStamp(local(2026, 9, 6, 23, 59), now), S.rowMeta.yesterday("23:59"));
  assert.equal(formatSeenStamp(local(2026, 9, 6, 0, 0), now), S.rowMeta.yesterday("00:00"));
});

test("formatSeenStamp falls back to the calendar day, adding the year only across a year boundary", () => {
  const now = local(2026, 9, 7, 15, 0);
  assert.equal(formatSeenStamp(local(2026, 9, 5, 14, 20), now), "9/5 14:20");
  assert.equal(formatSeenStamp(local(2026, 1, 1, 8, 0), now), "1/1 08:00");
  assert.equal(formatSeenStamp(local(2025, 12, 3, 18, 40), now), "2025/12/3 18:40");
  assert.equal(formatSeenStamp(local(2026, 12, 31, 7, 30), now), "12/31 07:30");
});

test("formatSeenStamp resolves yesterday across month and year boundaries", () => {
  assert.equal(formatSeenStamp(local(2026, 9, 30, 22, 10), local(2026, 10, 1, 0, 30)), S.rowMeta.yesterday("22:10"));
  assert.equal(formatSeenStamp(local(2026, 12, 31, 20, 0), local(2027, 1, 1, 8, 0)), S.rowMeta.yesterday("20:00"));
  assert.equal(formatSeenStamp(local(2026, 12, 30, 20, 0), local(2027, 1, 1, 8, 0)), "2026/12/30 20:00");
  assert.equal(formatSeenStamp(local(2028, 2, 29, 6, 0), local(2028, 3, 1, 6, 0)), S.rowMeta.yesterday("06:00"));
});

test("formatSeenStamp returns undefined for a missing or invalid timestamp", () => {
  const now = local(2026, 9, 7, 15, 0);
  assert.equal(formatSeenStamp(0, now), undefined);
  assert.equal(formatSeenStamp(-1, now), undefined);
  assert.equal(formatSeenStamp(Number.NaN, now), undefined);
  assert.equal(formatSeenStamp(Number.POSITIVE_INFINITY, now), undefined);
  // Finite, positive, but past the Date range: must not throw from toISOString.
  assert.equal(formatSeenStamp(1e20, now), undefined);
  assert.equal(rowMeta({ lastSeenAt: 1e20, visitCount: 1 }, now), undefined);
});

test("formatSeenStamp compares calendar days, so DST transitions do not shift 「昨日」", (t: { skip: (message?: string) => void }) => {
  const proc = (globalThis as { process?: { env: Record<string, string | undefined> } }).process;
  if (!proc) return t.skip("no process.env in this runtime");
  const previous = proc.env.TZ;
  proc.env.TZ = "America/New_York";
  try {
    // 2026-03-08 is a 23-hour day and 2026-11-01 a 25-hour day in New York.
    const effective = new Date(2026, 2, 7, 12).getTimezoneOffset() === 300 && new Date(2026, 2, 8, 12).getTimezoneOffset() === 240;
    if (!effective) return t.skip("runtime TZ change is not effective on this platform");
    assert.equal(formatSeenStamp(local(2026, 3, 7, 23, 30), local(2026, 3, 8, 12, 0)), S.rowMeta.yesterday("23:30"));
    assert.equal(formatSeenStamp(local(2026, 3, 8, 0, 30), local(2026, 3, 8, 23, 0)), S.rowMeta.today("00:30"));
    assert.equal(formatSeenStamp(local(2026, 10, 31, 23, 30), local(2026, 11, 1, 12, 0)), S.rowMeta.yesterday("23:30"));
    assert.equal(formatSeenStamp(local(2026, 11, 1, 1, 30), local(2026, 11, 2, 1, 0)), S.rowMeta.yesterday("01:30"));
  } finally {
    if (previous === undefined) delete proc.env.TZ;
    else proc.env.TZ = previous;
  }
});

test("rowMeta pairs the stamp with the visit count and an ISO dateTime", () => {
  const now = local(2026, 9, 7, 15, 0);
  const at = local(2026, 9, 5, 14, 20);
  assert.deepEqual(rowMeta({ lastSeenAt: at, visitCount: 5 }, now), {
    stamp: "9/5 14:20",
    visits: S.rowMeta.visits(5),
    dateTime: new Date(at).toISOString()
  });
  assert.equal(rowMeta({ lastSeenAt: at, visitCount: 5 }, now)?.visits, "5回");
  assert.equal(rowMeta({ lastSeenAt: 0, visitCount: 5 }, now), undefined);
});

test("rowMeta label reads as a parenthesised suffix for the accessible name", () => {
  assert.equal(S.rowMeta.label(S.rowMeta.today("14:20"), S.rowMeta.visits(5)), "（今日 14:20、5回）");
  assert.equal(S.rowMeta.yesterday("09:12"), "昨日 09:12");
});
