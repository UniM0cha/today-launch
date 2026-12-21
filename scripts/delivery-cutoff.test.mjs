import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import test from "node:test";

const require = createRequire(import.meta.url);
const mainSource = await readFile(new URL("../dist/main.js", import.meta.url), "utf8");

// Exercise the compiled entrypoint with a moving clock and inert external adapters.
async function runBot({ start, afterCrawl = start, forceSend = false, crawlCrash = false, postAppearsAtCrawl = 1 }) {
  let clock = start;
  const calls = { crawl: 0, slack: 0, discord: 0, exit: undefined, logs: [], sent: [], waits: [] };
  const fakeProcess = {
    env: {
      SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/TTEST/BTEST/fixture",
      DISCORD_WEBHOOK_URL: "fixture",
      FORCE_SEND: String(forceSend),
    },
    exit: (code) => {
      calls.exit = code;
    },
  };
  class ClockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [clock]));
    }
  }
  const adapters = {
    dotenv: { config() {} },
    "./crawler": {
      async crawlMenuImages() {
        calls.crawl++;
        clock = afterCrawl;
        if (crawlCrash) throw new Error("fixture crash");
        if (calls.crawl < postAppearsAtCrawl) {
          return { success: false, date: "9월 15일", dayOfWeek: "화요일", error: "not found", postNotFound: true };
        }
        return { success: true, date: "9월 15일", dayOfWeek: "화요일", menuText: "<중식>\n밥" };
      },
    },
    "./slack": {
      assertSlackWebhookUrl() {},
      async sendMenuToSlack(_url, result) {
        calls.slack++;
        calls.sent.push(result);
      },
    },
    "./discord": {
      async sendMenuToDiscord() {
        calls.discord++;
      },
    },
  };
  await vm.runInNewContext(mainSource, {
    exports: {},
    require: (id) => adapters[id] ?? require(id),
    process: fakeProcess,
    Date: ClockDate,
    // Waiting advances the fixture clock instead of real time.
    setTimeout: (callback, ms) => {
      calls.waits.push(ms);
      clock = new Date(new Date(clock).getTime() + ms).toISOString();
      afterCrawl = clock;
      callback();
    },
    console: {
      log: (...args) => calls.logs.push(args.join(" ")),
      error: (...args) => calls.logs.push(args.join(" ")),
    },
  });
  return { ...calls, exitCode: fakeProcess.exitCode };
}

test("bot started at 14:00 KST skips crawling and both channels", async () => {
  const result = await runBot({ start: "2026-09-15T05:00:00Z" });
  assert.equal(result.crawl, 0);
  assert.equal(result.slack, 0);
  assert.equal(result.discord, 0);
  assert.match(result.logs.join("\n"), /skipping crawl and send/);
});

test("bot may send to both channels immediately before 14:00 KST", async () => {
  const result = await runBot({ start: "2026-09-15T04:59:59.999Z" });
  assert.equal(result.crawl, 1);
  assert.equal(result.slack, 1);
  assert.equal(result.discord, 1);
  assert.equal(result.exit, 0);
});

test("crawl crossing 14:00 KST sends to neither channel", async () => {
  const result = await runBot({
    start: "2026-09-15T04:59:59Z",
    afterCrawl: "2026-09-15T05:00:00Z",
  });
  assert.equal(result.crawl, 1);
  assert.equal(result.slack, 0);
  assert.equal(result.discord, 0);
  assert.match(result.logs.join("\n"), /skipping channel delivery/);
});

test("crawler crash after cutoff stays failed without an error notification", async () => {
  const result = await runBot({
    start: "2026-09-15T04:59:59Z",
    afterCrawl: "2026-09-15T05:00:01Z",
    crawlCrash: true,
  });
  assert.equal(result.slack, 0);
  assert.equal(result.discord, 0);
  assert.equal(result.exitCode, 1);
});

test("explicit forceSend permits the bot to send after cutoff", async () => {
  const result = await runBot({ start: "2026-09-15T05:00:00Z", forceSend: true });
  assert.equal(result.crawl, 1);
  assert.equal(result.slack, 1);
  assert.equal(result.discord, 1);
  assert.equal(result.exit, 0);
});

test("post published after the first check is delivered once it appears, without a failure notice", async () => {
  // 08:30 KST start; the post shows up on the third check.
  const result = await runBot({ start: "2026-09-14T23:30:00Z", postAppearsAtCrawl: 3 });
  assert.equal(result.crawl, 3);
  assert.deepEqual(result.waits, [300000, 300000]);
  assert.equal(result.slack, 1);
  assert.equal(result.sent[0].success, true);
  assert.equal(result.exit, 0);
});

test("post still missing at 11:30 KST sends one failure notice", async () => {
  // 11:20 KST start: rechecks at 11:25 and 11:30, then gives up.
  const result = await runBot({ start: "2026-09-15T02:20:00Z", postAppearsAtCrawl: Infinity });
  assert.equal(result.crawl, 3);
  assert.equal(result.slack, 1);
  assert.equal(result.sent[0].success, false);
});

test("run started after 11:30 KST or forced does not wait for the post", async () => {
  const late = await runBot({ start: "2026-09-15T02:30:00Z", postAppearsAtCrawl: Infinity });
  assert.equal(late.crawl, 1);
  assert.deepEqual(late.waits, []);
  assert.equal(late.slack, 1);

  const forced = await runBot({ start: "2026-09-14T23:30:00Z", forceSend: true, postAppearsAtCrawl: Infinity });
  assert.equal(forced.crawl, 1);
  assert.deepEqual(forced.waits, []);
  assert.equal(forced.slack, 1);
});
