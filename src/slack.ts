import { CrawlResult } from "./types";
import { splitMenuText } from "./menu-text";

const BLOG_URL = "https://blog.naver.com/sekyofood";
const SLACK_WEBHOOK_HOST = "hooks.slack.com";
// Incoming Webhook path: /services/<team>/<webhook>/<token>. Slack prefixes its
// ids (T = team, B = webhook), and requiring those also rejects the placeholder
// from .env.example (/services/YOUR/WEBHOOK/URL) — copying the template without
// filling it in is the most likely misconfiguration, and it would otherwise pass
// here and fail only at POST time. Segment lengths stay unconstrained so a future
// change to Slack's id or token length cannot break a working deployment.
const SLACK_WEBHOOK_PATH = /^\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+$/;
const SLACK_TIMEOUT_MS = 10_000;
// Escaping one source character can use up to five characters ("&" -> "&amp;").
// Split the source first so no HTML entity is ever cut across Slack sections.
const MENU_SECTION_SOURCE_LIMIT = 3000 / "&amp;".length;

/**
 * A single Slack Block Kit block.
 * Loosely typed because we only build a handful of fixed block shapes below.
 */
interface SlackBlock {
  type: string;
  [key: string]: unknown;
}

/**
 * Slack Incoming Webhook payload (Block Kit)
 */
interface SlackMessage {
  blocks: SlackBlock[];
}

/**
 * Throws unless the URL is a plausible Slack Incoming Webhook.
 *
 * SLACK_WEBHOOK_URL is operator-set, but a typo (or a non-Slack URL) would
 * otherwise send the menu payload to an arbitrary host. HTTPS is required as
 * well as the host: the URL carries a secret token, so posting it over plaintext
 * http:// would leak it on the wire. Error messages deliberately omit the URL.
 */
export function assertSlackWebhookUrl(webhookUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(webhookUrl);
  } catch {
    throw new Error("SLACK_WEBHOOK_URL is not a valid URL");
  }
  if (parsed.protocol !== "https:" || parsed.host !== SLACK_WEBHOOK_HOST) {
    throw new Error(`SLACK_WEBHOOK_URL must be https://${SLACK_WEBHOOK_HOST}`);
  }
  // Stopping at the host would still accept https://hooks.slack.com itself, which
  // only fails once the menu is POSTed — after a full crawl has already run.
  if (!SLACK_WEBHOOK_PATH.test(parsed.pathname)) {
    throw new Error("SLACK_WEBHOOK_URL must be an Incoming Webhook URL (/services/<team>/<webhook>/<token>)");
  }
  // The two checks above pin down every part a webhook URL may have, so its
  // canonical form is fully determined — and anything left over is something the
  // operator added. Compare the whole string rather than inspecting fields one at
  // a time: the URL parser normalizes several forbidden forms out of the parsed
  // fields while keeping them in the input (credentials, a bare trailing "?" or
  // "#", empty userinfo as in https://@host, a redundant :443), so per-field
  // checks let them through. fetch rejects a URL carrying credentials outright,
  // and the rest signal a mistyped or hand-edited value.
  if (webhookUrl !== `https://${SLACK_WEBHOOK_HOST}${parsed.pathname}`) {
    throw new Error("SLACK_WEBHOOK_URL must be the webhook URL exactly as Slack issued it, with nothing added");
  }
}

/**
 * Sends menu images or text to Slack via an Incoming Webhook.
 */
export async function sendMenuToSlack(webhookUrl: string, result: CrawlResult): Promise<void> {
  // Revalidate here as well: this module must stay safe to call on its own, even
  // though loadConfig() already rejects a malformed URL before any crawling runs.
  assertSlackWebhookUrl(webhookUrl);

  const isSuccess = Boolean(result.success && (result.menuImageUrls?.length || result.menuText?.trim()));
  const message = isSuccess ? buildSuccessMessage(result, true) : buildErrorMessage(result);

  let response = await postToSlack(webhookUrl, message);

  // The layout block (Oct 2026) is not documented for Incoming Webhooks. If
  // Slack rejects it, resend the same photos stacked so the menu still arrives.
  if (!response.ok && isSuccess && (result.menuImageUrls?.length ?? 0) > 1) {
    const body = await response.text();
    console.warn(`Slack rejected side-by-side photos (${response.status}: ${body}); resending stacked`);
    response = await postToSlack(webhookUrl, buildSuccessMessage(result, false));
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Slack webhook responded with ${response.status}: ${body}`);
  }
  // Returning silently on success is deliberate: main()'s outcome loop is the one
  // place a channel's status is logged, matching how failures are reported.
}

function postToSlack(webhookUrl: string, message: SlackMessage): Promise<Response> {
  // Node's global fetch has no default timeout; without this an unresponsive
  // endpoint would keep the promise pending and hang the whole run (Promise.all).
  return fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
}

/**
 * Image blocks for the menu photos. With sideBySide, two or more photos are
 * placed two per row in a layout block (lunch left, dinner right); clients
 * without layout support render the stacked fallback instead.
 */
function buildImageBlocks(urls: string[], sideBySide: boolean): SlackBlock[] {
  const images = urls.map((url) => ({ type: "image", image_url: url, alt_text: "오늘의 중식 & 석식 메뉴" }));
  if (!sideBySide || images.length < 2) return images;
  const rows = [];
  for (let i = 0; i < images.length; i += 2) {
    rows.push({ items: images.slice(i, i + 2).map((block) => ({ block })) });
  }
  return [{ type: "layout", label: "오늘의 중식 & 석식 메뉴", rows, fallback: images }];
}

/**
 * Builds a success message with menu photos or a menu with visible line breaks.
 */
function buildSuccessMessage(result: CrawlResult, sideBySide: boolean): SlackMessage {
  return {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `🍴 오늘의 세교푸드 메뉴 (${result.date} ${result.dayOfWeek})`,
          emoji: true,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "오늘의 중식 & 석식 메뉴입니다.",
        },
      },
      ...(result.menuImageUrls?.length
        ? buildImageBlocks(result.menuImageUrls, sideBySide)
        : [
            ...splitMenuText(result.menuText!, MENU_SECTION_SOURCE_LIMIT, 12_000).map((text) => ({
              type: "section",
              // The observed Slack client collapses newlines in plain_text sections.
              // mrkdwn keeps them; escape manual mention/link syntax and disable
              // automatic parsing while preserving literal meal headings and '&'.
              text: {
                type: "mrkdwn",
                text: text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
                verbatim: true,
              },
            })),
            {
              type: "section",
              text: { type: "mrkdwn", text: `<${BLOG_URL}|블로그에서 직접 확인하기>` },
            },
          ]),
    ],
  };
}

/**
 * Builds error notification message.
 */
function buildErrorMessage(result: CrawlResult): SlackMessage {
  return {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "⚠️ 메뉴를 찾을 수 없습니다",
          emoji: true,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `오늘(${result.date} ${result.dayOfWeek}) 세교푸드 메뉴를 찾을 수 없습니다.\n\n` +
            `*오류 메시지:* ${result.error}\n\n` +
            `<${BLOG_URL}|블로그에서 직접 확인하기>`,
        },
      },
    ],
  };
}
