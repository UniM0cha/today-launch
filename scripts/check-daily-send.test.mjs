import assert from "node:assert/strict";
import test from "node:test";

import { decideDailySend, findSuccessfulRunForDate, getDateKey } from "./check-daily-send.mjs";

test("getDateKey uses the Korean calendar day", () => {
  assert.equal(getDateKey(new Date("2026-08-30T14:59:59Z")), "2026-08-30");
  assert.equal(getDateKey(new Date("2026-08-30T15:00:00Z")), "2026-08-31");
});

test("findSuccessfulRunForDate ignores the current and failed runs", () => {
  const matched = findSuccessfulRunForDate(
    [
      { id: 10, conclusion: "success", created_at: "2026-08-30T23:45:00Z" },
      { id: 11, conclusion: "failure", created_at: "2026-08-30T23:50:00Z" },
      { id: 12, conclusion: "success", created_at: "2026-08-29T23:45:00Z" },
    ],
    { currentRunId: "10", dateKey: "2026-08-31" },
  );

  assert.equal(matched, undefined);
});

test("decideDailySend suppresses a second successful run on the same day", async () => {
  const decision = await decideDailySend({
    token: "fixture-token",
    repository: "owner/repository",
    workflowFile: "daily-menu.yml",
    currentRunId: "20",
    now: new Date("2026-08-31T00:00:00Z"),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          workflow_runs: [{ id: 19, conclusion: "success", created_at: "2026-08-30T23:45:00Z" }],
        }),
        { status: 200 },
      ),
  });

  assert.equal(decision.shouldSend, false);
  assert.equal(decision.matchedRun.id, 19);
});

test("decideDailySend permits the first run of the day", async () => {
  const decision = await decideDailySend({
    token: "fixture-token",
    repository: "owner/repository",
    workflowFile: "daily-menu.yml",
    currentRunId: "20",
    now: new Date("2026-08-31T00:00:00Z"),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          workflow_runs: [{ id: 18, conclusion: "success", created_at: "2026-08-29T23:45:00Z" }],
        }),
        { status: 200 },
      ),
  });

  assert.equal(decision.shouldSend, true);
  assert.equal(decision.matchedRun, undefined);
});

test("forceSend bypasses the API check", async () => {
  const decision = await decideDailySend({
    forceSend: true,
    now: new Date("2026-08-31T00:00:00Z"),
    fetchImpl: async () => {
      throw new Error("fetch should not be called");
    },
  });

  assert.equal(decision.shouldSend, true);
});

test("decideDailySend fails closed when run history cannot be read", async () => {
  await assert.rejects(
    decideDailySend({
      token: "fixture-token",
      repository: "owner/repository",
      workflowFile: "daily-menu.yml",
      currentRunId: "20",
      now: new Date("2026-08-31T00:00:00Z"),
      fetchImpl: async () => new Response("unavailable", { status: 503 }),
    }),
    /HTTP 503/,
  );
});

for (const timestamp of ["2026-09-15T05:00:00Z", "2026-09-15T14:59:59Z"]) {
  test(`cutoff skips without reading history at ${timestamp}`, async () => {
    const decision = await decideDailySend({
      now: new Date(timestamp),
      fetchImpl: async () => {
        throw new Error("fetch should not be called");
      },
    });
    assert.equal(decision.shouldSend, false);
    assert.equal(decision.reason, "cutoff");
    assert.equal(decision.dateKey, "2026-09-15");
  });
}

for (const timestamp of ["2026-09-15T04:59:59.999Z", "2026-09-15T15:00:00Z"]) {
  test(`an unsent date is allowed before cutoff at ${timestamp}`, async () => {
    let reads = 0;
    const decision = await decideDailySend({
      token: "fixture-token",
      repository: "owner/repository",
      workflowFile: "daily-menu.yml",
      currentRunId: "20",
      now: new Date(timestamp),
      fetchImpl: async () => {
        reads++;
        return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      },
    });
    assert.equal(decision.shouldSend, true);
    assert.equal(reads, 1);
  });
}

test("explicit forceSend bypasses the afternoon cutoff", async () => {
  const decision = await decideDailySend({
    forceSend: true,
    now: new Date("2026-09-15T05:00:00Z"),
    fetchImpl: async () => {
      throw new Error("fetch should not be called");
    },
  });
  assert.equal(decision.shouldSend, true);
});
