import assert from "node:assert/strict";
import test from "node:test";
import puppeteer from "puppeteer";
import { WebhookClient } from "discord.js";
import { findTodaysPostAndExtractMenu, isTitleForDate } from "../dist/crawler.js";
import { extractMenuText, splitMenuText } from "../dist/menu-text.js";
import { sendMenuToSlack } from "../dist/slack.js";
import { sendMenuToDiscord } from "../dist/discord.js";

// Text observed in the 2026-09-14 post, with editor spacer paragraphs.
const paragraphs = [
  "<중식>",
  "백미밥",
  "김치어묵탕",
  "닭볶음탕",
  "바삭맛살링튀김&소스",
  "굴소스우동볶음",
  "멸치볶음",
  "야채겉절이",
  "김치",
  "\u200B",
  "<석식>",
  "백미밥",
  "순두부찌개",
  "대패삼겹야채볶음",
  "고기산적구이&케찹",
  "햄브로콜리볶음",
  "느타리버섯볶음",
  "고추지무침",
  "김치",
  "\u200B",
  "\u200B",
  "감사합니다^^",
  "※ 상기식단은 식자재 수급상황에 따라 변경 될 수 있습니다.",
];
const expectedMenu = paragraphs
  .map((line) => line.replace(/\u200B/g, ""))
  .join("\n")
  .replace(/\n{3,}/g, "\n\n");
const result = { success: true, date: "9월 14일", dayOfWeek: "월요일", menuText: expectedMenu };
const slackUrl = "https://hooks.slack.com/services/TTEST/BTEST/testtoken";
const discordUrl = `https://discord.com/api/webhooks/123456789012345678/${"a".repeat(68)}`;
const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const bodyHtml = (lines) =>
  `<div class="se-component se-text"><div class="se-module-text">${lines.map((line) => `<p class="se-text-paragraph"><span>${escapeHtml(line)}</span></p>`).join("")}</div></div>`;
const postHtml = (title, content) =>
  `<article class="post _post_wrap"><div class="se-title-text"><p class="se-text-paragraph">${title}</p></div><div class="author">작성자 정보</div>${content}<div class="comments"><p class="se-text-paragraph">댓글 메뉴가 섞이면 안 됩니다</p></div></article>`;

test("text menu preserves both meals, ampersands, blank separators and the disclaimer", () => {
  assert.equal(extractMenuText(paragraphs), expectedMenu);
  assert.equal(extractMenuText(["소개", "\uFEFF<중식>", "\u00A0백미밥\u00A0"]), "<중식>\n백미밥");
});

test("empty bodies, greetings, disclaimers and headings alone are not menus", () => {
  for (const lines of [
    [],
    ["\u200B", "\u00A0"],
    ["감사합니다^^", "※ 식단 변경 안내"],
    ["<중식>", "", "<석식>"],
    ["<중식>", "감사합니다^^", "※ 안내"],
  ]) {
    assert.equal(extractMenuText(lines), undefined);
  }
});

// Titles observed on the blog between 2026-09-28 and 2026-12-08.
test("post titles match on month and day regardless of weekday or spacing", () => {
  assert.ok(isTitleForDate("12월 4일 금요일 메뉴", "12", "4"));
  assert.ok(isTitleForDate("12월 8일 메뉴", "12", "8"));
  assert.ok(isTitleForDate("12월7일 메뉴", "12", "7"));
  assert.ok(!isTitleForDate("12월 18일 금요일 메뉴", "12", "1"));
  assert.ok(!isTitleForDate("12월 1일 화요일 메뉴", "2", "1"));
  assert.ok(!isTitleForDate("12월 1일 화요일 메뉴", "12", "11"));
  assert.ok(!isTitleForDate("11월 30일 월요일 메뉴", "12", "1"));
});

test("real browser DOM extraction is restricted to the matching post body", async (t) => {
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  // No public network is needed for these DOM fixtures, including image URLs.
  await page.setRequestInterception(true);
  page.on("request", (request) => request.abort());
  async function extract(html) {
    await page.setContent(
      `<iframe id="mainFrame" srcdoc="${escapeHtml(`<div id='postListBody'>${html}</div>`).replaceAll('"', "&quot;")}"></iframe>`,
    );
    const frame = await (await page.$("#mainFrame")).contentFrame();
    await frame.waitForSelector("#postListBody");
    return findTodaysPostAndExtractMenu(frame, "9", "14");
  }

  await t.test("text-only post succeeds and does not copy a neighboring date", async () => {
    const actual = await extract(
      postHtml("9월 11일 금요일 메뉴", bodyHtml(["<중식>", "어제 메뉴"])) +
        postHtml("9월 14일 월요일 메뉴", bodyHtml(paragraphs)),
    );
    assert.deepEqual(actual, { menuText: expectedMenu });
  });
  await t.test("original image retains priority over text", async () => {
    const image = `<a class="se-module-image-link" data-linkdata='{"src":"https://example.com/original.jpg"}'><img class="se-image-resource" src="https://example.com/thumb.jpg"></a>`;
    assert.deepEqual(await extract(postHtml("9월 14일 월요일 메뉴", image + bodyHtml(paragraphs))), {
      menuImageUrls: ["https://example.com/original.jpg?type=w773"],
    });
  });
  await t.test("invalid image metadata still falls back to img.src", async () => {
    const image = `<a class="se-module-image-link" data-linkdata='invalid'><img class="se-image-resource" src="https://example.com/menu.jpg"></a>`;
    assert.deepEqual(await extract(postHtml("9월 14일 월요일 메뉴", image)), {
      menuImageUrls: ["https://example.com/menu.jpg"],
    });
  });
  await t.test("lunch and dinner photos are both kept in post order", async () => {
    const photo = (name) =>
      `<a class="se-module-image-link" data-linkdata='{"src":"https://example.com/${name}.jpg"}'><img class="se-image-resource" src="https://example.com/thumb.jpg"></a>`;
    assert.deepEqual(await extract(postHtml("9월 14일 메뉴", photo("lunch") + photo("dinner") + photo("lunch"))), {
      menuImageUrls: ["https://example.com/lunch.jpg?type=w773", "https://example.com/dinner.jpg?type=w773"],
    });
  });
  await t.test("unusable image permits text fallback, including br and multiple components", async () => {
    const content =
      `<img class="se-image-resource" src="data:,">` +
      bodyHtml(["<중식>", "백미밥\n김치"]).replace("백미밥\n김치", "백미밥<br>김치") +
      bodyHtml(["<석식>", "순두부찌개"]);
    assert.deepEqual(await extract(postHtml("9월 14일 월요일 메뉴", content)), {
      menuText: "<중식>\n백미밥\n김치\n<석식>\n순두부찌개",
    });
  });
  await t.test("a post without a menu does not use surrounding UI text", async () => {
    assert.deepEqual(await extract(postHtml("9월 14일 월요일 메뉴", bodyHtml(["\u200B", "감사합니다^^"]))), {});
  });
  await t.test("a title without the weekday still matches", async () => {
    assert.deepEqual(await extract(postHtml("9월 14일 메뉴", bodyHtml(paragraphs))), { menuText: expectedMenu });
  });
  await t.test("missing today's post remains a failure", async () => {
    assert.equal(await extract(postHtml("9월 11일 금요일 메뉴", bodyHtml(paragraphs))), null);
  });
});

test("Slack uses multiline mrkdwn and escapes menu headings and manual mentions", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  await sendMenuToSlack(slackUrl, { ...result, menuText: `${expectedMenu}\n<!channel> & <@U123>` });
  const payload = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
  assert.match(payload.blocks[0].text.text, /오늘의 세교푸드 메뉴/);
  assert.equal(
    payload.blocks.some((block) => block.type === "image"),
    false,
  );
  assert.deepEqual(payload.blocks[2].text, {
    type: "mrkdwn",
    text: `${expectedMenu}\n<!channel> & <@U123>`
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;"),
    verbatim: true,
  });
  assert.match(payload.blocks[2].text.text, /&lt;중식&gt;\n백미밥\n김치어묵탕/);
  assert.match(payload.blocks[2].text.text, /김치\n\n&lt;석식&gt;\n백미밥\n순두부찌개/);
  assert.equal(payload.blocks[2].text.text.includes("\\n"), false);
  assert.match(payload.blocks.at(-1).text.text, /블로그에서 직접 확인하기/);
});

test("Slack escaped text stays within block limits without cutting entities", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  for (const menuText of [
    "밥".repeat(2998) + "&",
    "밥".repeat(2997) + "<",
    "<&>🍚".repeat(2200),
    "&lt;중식&gt;\n국&밥",
  ]) {
    await sendMenuToSlack(slackUrl, { ...result, menuText });
    const payload = JSON.parse(fetchMock.mock.calls.at(-1).arguments[1].body);
    const chunks = payload.blocks.slice(2, -1).map((block) => block.text.text);
    assert.ok(payload.blocks.length <= 50);
    assert.ok(chunks.every((chunk) => chunk.length <= 3000));
    const decoded = chunks.map((chunk) =>
      chunk.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
    );
    assert.equal(decoded.join(""), menuText);
    assert.ok(chunks.every((chunk) => !/&(?!(?:amp|lt|gt);)/.test(chunk)));
  }
});

test("Slack preserves image priority and the failure path", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  await sendMenuToSlack(slackUrl, { ...result, menuImageUrls: ["https://example.com/menu.jpg"] });
  const singlePayload = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
  assert.equal(singlePayload.blocks.length, 3);
  assert.equal(singlePayload.blocks[2].image_url, "https://example.com/menu.jpg");
  for (const errorResult of [
    { ...result, success: false, error: "missing" },
    { ...result, menuText: " " },
  ]) {
    await sendMenuToSlack(slackUrl, errorResult);
    const payload = JSON.parse(fetchMock.mock.calls.at(-1).arguments[1].body);
    assert.match(payload.blocks[0].text.text, /메뉴를 찾을 수 없습니다/);
  }
});

test("Slack puts lunch and dinner photos side by side, stacked as fallback", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const photos = ["https://example.com/lunch.jpg", "https://example.com/dinner.jpg"];
  await sendMenuToSlack(slackUrl, { ...result, menuImageUrls: photos });
  const payload = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
  assert.equal(payload.blocks.length, 3);
  const layout = payload.blocks[2];
  assert.equal(layout.type, "layout");
  assert.ok(layout.label);
  assert.equal(layout.rows.length, 1);
  assert.deepEqual(
    layout.rows[0].items.map((item) => item.block.image_url),
    photos,
  );
  assert.deepEqual(
    layout.fallback.map((block) => block.image_url),
    photos,
  );
});

test("Slack resends stacked photos when the layout block is rejected", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  fetchMock.mock.mockImplementationOnce(async () => new Response("invalid_blocks", { status: 400 }), 0);
  t.mock.method(console, "warn", () => {});
  const photos = ["https://example.com/lunch.jpg", "https://example.com/dinner.jpg"];
  await sendMenuToSlack(slackUrl, { ...result, menuImageUrls: photos });
  assert.equal(fetchMock.mock.callCount(), 2);
  const retry = JSON.parse(fetchMock.mock.calls[1].arguments[1].body);
  assert.deepEqual(
    retry.blocks.slice(2).map((block) => block.image_url),
    photos,
  );
});

test("Slack bounds long text and retains all ordinary multi-block menu text", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const menuText = Array.from({ length: 650 }, (_, i) => `메뉴 ${i}`).join("\n");
  await sendMenuToSlack(slackUrl, { ...result, menuText });
  let payload = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
  assert.equal(
    payload.blocks
      .slice(2, -1)
      .map((block) => block.text.text)
      .join("\n"),
    menuText,
  );
  await sendMenuToSlack(slackUrl, { ...result, menuText: "밥".repeat(15000) });
  payload = JSON.parse(fetchMock.mock.calls[1].arguments[1].body);
  assert.ok(payload.blocks.length <= 50);
  assert.ok(payload.blocks.slice(2, -1).every((block) => block.text.text.length <= 3000));
  assert.match(payload.blocks.at(-2).text.text, /일부만 표시/);
});

test("text chunks do not split emoji surrogate pairs", () => {
  const chunks = splitMenuText("밥".repeat(2999) + "🍚김치", 3000, 12000);
  assert.equal(chunks.join(""), "밥".repeat(2999) + "🍚김치");
  assert.equal(chunks[1], "🍚김치");
});

test("total text limits do not leave half an emoji before the truncation notice", () => {
  for (const limit of [12000, 5500]) {
    const chunks = splitMenuText("밥".repeat(limit - 43) + "🍚" + "밥".repeat(100), 3000, limit);
    assert.doesNotMatch(chunks.join(""), /\p{Surrogate}/u);
    assert.match(chunks.at(-1), /일부만 표시/);
    assert.ok(chunks.join("").length <= limit);
  }
});

test("optional Discord sends text, keeps image priority and always destroys the client", async (t) => {
  const sendMock = t.mock.method(WebhookClient.prototype, "send", async () => ({}));
  const destroyMock = t.mock.method(WebhookClient.prototype, "destroy", () => {});
  await sendMenuToDiscord(discordUrl, result);
  const payload = sendMock.mock.calls[0].arguments[0];
  assert.equal(payload.embeds[1].toJSON().description, expectedMenu);
  assert.equal(payload.embeds[1].toJSON().image, undefined);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  await sendMenuToDiscord(discordUrl, { ...result, menuImageUrls: ["https://example.com/menu.jpg"] });
  assert.equal(sendMock.mock.calls[1].arguments[0].embeds[1].toJSON().image.url, "https://example.com/menu.jpg");
  await sendMenuToDiscord(discordUrl, { ...result, success: false, error: "missing" });
  assert.match(sendMock.mock.calls[2].arguments[0].embeds[0].toJSON().title, /메뉴를 찾을 수 없습니다/);
  sendMock.mock.mockImplementation(async () => {
    throw new Error("send failed");
  });
  await assert.rejects(sendMenuToDiscord(discordUrl, result), /send failed/);
  assert.equal(destroyMock.mock.callCount(), 4);
});

test("Discord long text stays within individual and combined embed limits", async (t) => {
  const sendMock = t.mock.method(WebhookClient.prototype, "send", async () => ({}));
  t.mock.method(WebhookClient.prototype, "destroy", () => {});
  await sendMenuToDiscord(discordUrl, { ...result, menuText: "밥".repeat(10000) });
  const embeds = sendMock.mock.calls[0].arguments[0].embeds.map((embed) => embed.toJSON());
  assert.ok(embeds.length <= 10);
  assert.deepEqual(
    embeds.filter((embed) => embed.url).map((embed) => embed.url),
    ["https://blog.naver.com/sekyofood"],
  );
  assert.ok(embeds.every((embed) => (embed.description?.length ?? 0) <= 4096));
  assert.ok(
    embeds.reduce(
      (total, embed) =>
        total + (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.footer?.text.length ?? 0),
      0,
    ) <= 6000,
  );
  assert.match(embeds.at(-1).description, /일부만 표시/);
});
