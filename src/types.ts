/**
 * Result of crawling the blog
 */
export interface CrawlResult {
  success: boolean;
  date: string; // "10월 14일"
  dayOfWeek: string; // "월요일"
  // Menu photos in post order; since 2026-12-07 the blog posts lunch and dinner as separate photos
  menuImageUrls?: string[];
  menuText?: string; // Text-only menu when no usable image is present
  error?: string;
  // True only when the page loaded but no post is titled with today's date yet.
  // The post may simply not be published yet, so the bot waits and rechecks.
  postNotFound?: boolean;
}

/**
 * Configuration for the bot
 */
export interface BotConfig {
  slackWebhookUrl: string;
  // Optional: Discord notifications are turned off. Setting DISCORD_WEBHOOK_URL
  // re-enables them alongside Slack; leaving it unset skips Discord entirely.
  discordWebhookUrl?: string;
  blogUrl: string;
  headless: boolean;
}

import { EmbedBuilder } from "discord.js";

/**
 * Discord message payload
 * Compatible with Discord.js WebhookMessageCreateOptions
 */
export interface DiscordMessage {
  content?: string;
  allowedMentions?: { parse: [] };
  embeds?: EmbedBuilder[];
  files?: Array<{
    attachment: Buffer;
    name: string;
  }>;
}
