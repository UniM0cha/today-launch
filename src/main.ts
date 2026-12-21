import dotenv from "dotenv";
import { isDeliveryWindowClosed, isPostWaitOver } from "../scripts/delivery-window.cjs";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { crawlMenuImages } from "./crawler";
import { sendMenuToDiscord } from "./discord";
import { assertSlackWebhookUrl, sendMenuToSlack } from "./slack";
import { BotConfig, CrawlResult } from "./types";

// Load environment variables
dotenv.config();

/**
 * Load and validate bot configuration from environment variables
 */
function loadConfig(): BotConfig {
  const slackWebhookUrl = process.env.SLACK_WEBHOOK_URL;

  if (!slackWebhookUrl) {
    throw new Error("SLACK_WEBHOOK_URL is not set");
  }
  // Fail fast on a malformed URL. Without this the run would crawl the blog first
  // and only surface the bad configuration minutes later, at send time.
  assertSlackWebhookUrl(slackWebhookUrl);

  return {
    slackWebhookUrl,
    // Discord is off: no DISCORD_WEBHOOK_URL is supplied by the workflow, so the
    // Discord send is skipped. Set the variable to send to Discord again as well.
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL,
    blogUrl: process.env.BLOG_URL || "https://blog.naver.com/sekyofood",
    headless: process.env.HEADLESS !== "false", // Default: true (headless mode)
  };
}

/**
 * Outcome of sending to a single channel.
 */
interface SendOutcome {
  channel: string;
  ok: boolean;
  error?: string;
}

/**
 * Removes webhook URLs (which embed secret tokens) from a message before it is
 * logged. fetch/URL errors can echo the full URL, which would leak the token.
 */
function redactSecrets(message: string, secrets: Array<string | undefined>): string {
  let result = message;
  for (const secret of secrets) {
    if (secret) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}

/**
 * Sends to a single channel, isolating and sanitizing any failure so one
 * channel's error never rejects the combined Promise.all or leaks a token.
 */
async function sendChannel(
  channel: string,
  send: () => Promise<void>,
  secrets: Array<string | undefined>,
): Promise<SendOutcome> {
  try {
    await send();
    return { channel, ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return { channel, ok: false, error: redactSecrets(message, secrets) };
  }
}

/**
 * Sends the crawl result to every configured channel independently.
 * One channel failing never prevents the others from being sent.
 */
async function sendToAllChannels(config: BotConfig, result: CrawlResult): Promise<SendOutcome[]> {
  const secrets = [config.slackWebhookUrl, config.discordWebhookUrl];

  const tasks: Array<Promise<SendOutcome>> = [
    sendChannel("Slack", () => sendMenuToSlack(config.slackWebhookUrl, result), secrets),
  ];

  if (config.discordWebhookUrl) {
    const discordWebhookUrl = config.discordWebhookUrl;
    tasks.push(sendChannel("Discord", () => sendMenuToDiscord(discordWebhookUrl, result), secrets));
  }

  // Each task swallows its own error above, so Promise.all never rejects here.
  return Promise.all(tasks);
}

/** How long to wait before looking for today's post again. */
const POST_RECHECK_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Crawls once. crawlMenuImages handles its own errors and returns success=false,
 * but its Puppeteer cleanup path could still throw. A genuine crash is an
 * infrastructure failure: we still notify, but must exit non-zero.
 */
async function crawlOnce(config: BotConfig): Promise<{ result: CrawlResult; crawlCrashed: boolean }> {
  try {
    return { result: await crawlMenuImages(config.blogUrl, config.headless), crawlCrashed: false };
  } catch (error) {
    const errorMessage = redactSecrets(error instanceof Error ? error.message : "Unknown error", [
      config.slackWebhookUrl,
      config.discordWebhookUrl,
    ]);
    console.error("Unexpected crawling error:", errorMessage);
    return {
      result: {
        success: false,
        date: format(new Date(), "M월 d일", { locale: ko }),
        dayOfWeek: format(new Date(), "EEEE", { locale: ko }),
        error: errorMessage,
      },
      crawlCrashed: true,
    };
  }
}

async function main() {
  console.log("=== Daily Menu Bot Started ===");
  console.log(`Time: ${new Date().toISOString()}`);

  const forceSend = process.env.FORCE_SEND === "true";
  if (isDeliveryWindowClosed(new Date(), forceSend)) {
    console.log("Delivery window closed: at or after 14:00 KST; skipping crawl and send.");
    return;
  }

  // Load configuration
  const config = loadConfig();
  console.log(`Blog URL: ${config.blogUrl}`);
  console.log(`Headless mode: ${config.headless}`);
  console.log(`Discord enabled: ${Boolean(config.discordWebhookUrl)}`);

  // Step 1: Crawl the blog. The blog often publishes the day's post after the
  // 08:30 run, so while the post is simply not there yet, wait and recheck
  // instead of reporting a failure. Any other failure is reported right away.
  console.log("Step 1: Crawling blog...");
  let { result, crawlCrashed } = await crawlOnce(config);
  while (result.postNotFound && !crawlCrashed && !isPostWaitOver(new Date(), forceSend)) {
    console.log(`Today's post is not published yet; rechecking in ${POST_RECHECK_INTERVAL_MS / 60000} minutes.`);
    await new Promise((resolve) => setTimeout(resolve, POST_RECHECK_INTERVAL_MS));
    ({ result, crawlCrashed } = await crawlOnce(config));
  }

  console.log("Crawl result:", JSON.stringify(result, null, 2));

  // Setup or crawling may have crossed the cutoff since the workflow check.
  if (isDeliveryWindowClosed(new Date(), forceSend)) {
    console.log("Delivery window closed: at or after 14:00 KST; skipping channel delivery.");
    if (crawlCrashed) process.exitCode = 1;
    return;
  }

  // Step 2: Send to all configured channels (Slack + optional Discord)
  console.log("Step 2: Sending to channels...");
  const outcomes = await sendToAllChannels(config, result);

  for (const outcome of outcomes) {
    if (outcome.ok) {
      console.log(`✓ ${outcome.channel}: sent`);
    } else {
      console.error(`✗ ${outcome.channel}: ${outcome.error}`);
    }
  }

  const failedChannels = outcomes.filter((o) => !o.ok).map((o) => o.channel);
  if (crawlCrashed || failedChannels.length > 0) {
    if (crawlCrashed) {
      console.error("=== Bot Failed: crawler crashed unexpectedly ===");
    }
    if (failedChannels.length > 0) {
      console.error(`=== Bot Failed: ${failedChannels.join(", ")} send failed ===`);
    }
    process.exit(1);
  }

  console.log("=== Bot Completed Successfully ===");
  process.exit(0);
}

// Run the bot
main();
