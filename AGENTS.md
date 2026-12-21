# AGENTS.md

This file is the single source of guidance for coding agents working in this repository.
`CLAUDE.md` only points here — keep every rule in this file so the two cannot drift apart.

## Project Overview

**Today Launch** is an automated bot that scrapes the daily cafeteria menu from a Naver blog (세교푸드) and posts it to Slack every weekday morning at 08:30 KST. `samton-windows` starts the GitHub Actions workflow through Windows Task Scheduler; the bot uses Puppeteer for web scraping and a Slack Incoming Webhook for messaging.

Discord notifications are **turned off**: `src/discord.ts` and the `discord.js` dependency are intentionally kept, but the Discord send only runs when `DISCORD_WEBHOOK_URL` is present, and neither the workflow nor `.env.example` supplies it. Setting that variable re-enables Discord alongside Slack — do not delete the Discord code as "unused".

## Common Commands

### Development

```bash
npm install          # Install dependencies
npm run dev          # Run in development mode with tsx (hot reload)
npm run build        # Compile TypeScript to JavaScript
npm start            # Run compiled JavaScript from dist/
npm run lint         # Run ESLint on TypeScript files
npm test             # Build, then run duplicate guard, browser DOM and channel payload tests
```

### Environment Setup

Copy `.env.example` to `.env` and configure:

```
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/YOUR/WEBHOOK/URL  # Required
BLOG_URL=https://blog.naver.com/sekyofood  # Optional, defaults to sekyofood
HEADLESS=true                                # Optional, defaults to true
# DISCORD_WEBHOOK_URL=...                    # Optional, off by default; set to also post to Discord
```

The `SLACK_WEBHOOK_URL` line above is a placeholder — validation rejects it as-is, so copying
the template without pasting a real webhook URL fails immediately rather than after a crawl.

### Testing Locally

```bash
npm run dev          # Executes immediately, simulating scheduled run
```

## Architecture

### Module Structure

The application follows a simple layered architecture — an entry point, a crawler, and one module per notification channel:

1. **Entry Point** (`src/main.ts`)
   - Loads configuration from environment variables via `loadConfig()`
   - Validates required `SLACK_WEBHOOK_URL` — present *and* a well-formed
     `https://hooks.slack.com/services/...` Incoming Webhook URL (`assertSlackWebhookUrl()`),
     so a misconfigured deployment fails immediately instead of after a full crawl
   - Reads optional `DISCORD_WEBHOOK_URL` (absent → Discord is skipped)
   - Configurable blog URL (defaults to `https://blog.naver.com/sekyofood`)
   - Configurable headless mode (defaults to `true`)
   - Orchestrates the crawl → send workflow
   - Fans out to every configured channel via `sendToAllChannels()`; each channel's
     failure is isolated in `sendChannel()` so one channel never aborts another
   - Redacts webhook URLs from any logged error (`redactSecrets()`) — the URLs carry secret tokens
   - Catches a crawler crash and still notifies the channels (exiting non-zero).
     Note `main()` is called without `.catch()`: a `loadConfig()` failure — a missing or
     malformed `SLACK_WEBHOOK_URL` — exits as an unhandled rejection with **no** channel
     notification. That is deliberate; the channel it would notify is the one misconfigured,
     so the CI log and the non-zero exit are the signal

2. **Crawler Layer** (`src/crawler.ts`)
   - Uses Puppeteer with configurable headless mode
   - Sets desktop user agent to ensure proper page rendering
   - Navigates to Naver blog and waits for `iframe#mainFrame` to load
   - Switches context to iframe to access blog content
   - Searches for posts whose title names today's month and day (`isTitleForDate`): `{M}월 {d}일`, spaces optional, weekday not required
   - Extracts every usable menu image from the matching post, in order (one combined photo, or separate lunch and dinner photos)
   - If no usable image exists, reads only `.se-component.se-text .se-text-paragraph` within that post
   - `src/menu-text.ts` normalizes editor spacers and requires a meal heading followed by content;
     greetings, disclaimers and empty headings alone are not a text menu
   - Returns `CrawlResult` with an image URL, fallback menu text, or an error message
   - Key selectors:
     - Main iframe: `iframe#mainFrame`
     - Post list container: `#postListBody`
     - Individual posts: `.post._post_wrap`
     - Post titles: `.se-title-text .se-text-paragraph`
     - Images: `.se-image-resource`
   - Image extraction strategy:
     1. First tries to get original URL from `data-linkdata` JSON attribute and adds `?type=w773` parameter for optimal display size
     2. Falls back to `img.src` directly (which may include lazy-loading parameters)

3. **Slack Layer** (`src/slack.ts`) — the active notification channel
   - Posts Block Kit messages to an Incoming Webhook with the global `fetch`
   - Exports `assertSlackWebhookUrl()`, which checks three things in order: `https:` + host
     `hooks.slack.com`; an Incoming Webhook path (`/services/T…/B…/<token>`); then the whole
     string against its canonical form `https://hooks.slack.com<pathname>`.
     Each exists because the looser version fails only at POST time, after a full crawl — the
     host alone still accepts `https://hooks.slack.com`, and a shape-only path check accepts the
     `.env.example` placeholder `/services/YOUR/WEBHOOK/URL`.
     **The final comparison is whole-string on purpose.** Per-field checks kept missing one
     forbidden form at a time, because `URL` normalizes several of them out of the parsed fields
     while the input keeps them: `user:pass@host` (which `fetch` rejects outright), a bare
     trailing `?` or `#` (leaves `search`/`hash` empty), empty userinfo `https://@host`, a
     redundant `:443`. Comparing the canonical string closes all of them at once.
     Segment lengths stay unconstrained so a Slack id/token length change cannot break a working
     deployment. `loadConfig()` calls it up front; `sendMenuToSlack()` calls it again so the
     module is safe to use on its own
   - Applies a 10s `AbortSignal.timeout` — `fetch` has no default timeout, so an
     unresponsive endpoint would otherwise hang the run
   - Success: header + description + image, or multiline `mrkdwn` sections and a blog link
   - Text menu sections must use `mrkdwn`: `plain_text` retained newlines in API read-back but
     collapsed them in the actual Slack client. Escape `&`, `<`, `>` and set `verbatim: true`
     to preserve meal headings and prevent source text from becoming mentions or links.
   - Split source sections at 600 characters before escaping, so even five-character entities
     stay within the 3,000-character limit and are never split. Cap source text at 12,000
     with an explicit truncation notice. Check the actual Slack UI before claiming layout works
   - Failure: header + section block with the error message and a link to the blog
   - Error messages deliberately omit the webhook URL (it is a secret)

4. **Discord Layer** (`src/discord.ts`) — kept, but off by default
   - Only invoked when `DISCORD_WEBHOOK_URL` is set; see Project Overview
   - Sends rich embeds via Discord webhook using `discord.js` WebhookClient
   - Success: Sends the header embed plus one embed per menu image
     - Header embed: Green color, shows date and description
     - Menu embeds: Blue color, one per menu image; only the first carries the title
   - Text-only success: header + text embeds, split at 4,000 characters and capped at 5,500
     total body characters to leave room within Discord's 6,000-character embed limit;
     explicit truncation notice and blog links are included, mentions are disabled
   - Failure: Sends warning embed with error details and manual link to blog
     - Orange/yellow color for visibility
     - Includes error message and direct blog link

### Data Flow

```
main.ts
  ├─> loadConfig() → BotConfig
  │     └─> Validates SLACK_WEBHOOK_URL (required)
  │     └─> Reads DISCORD_WEBHOOK_URL (optional; unset → Discord off)
  │     └─> Sets blogUrl (default: https://blog.naver.com/sekyofood)
  │     └─> Sets headless mode (default: true)
  │
  ├─> crawlMenuImages(blogUrl, headless) → CrawlResult
  │     └─> Puppeteer: Launch → Navigate to iframe → Find post → Image or text menu
  │
  └─> sendToAllChannels(config, result) → SendOutcome[]
        ├─> sendMenuToSlack(slackWebhookUrl, result)      // always
        │     └─> Slack: Build Block Kit → POST webhook
        └─> sendMenuToDiscord(discordWebhookUrl, result)  // only if the URL is set
              └─> Discord: Build embeds → Send webhook
```

### Type Definitions (`src/types.ts`)

- **CrawlResult**: Interface representing crawl outcome
  - `success: boolean` - Whether crawling succeeded
  - `date: string` - Formatted date (e.g., "10월 14일")
  - `dayOfWeek: string` - Day of week in Korean (e.g., "월요일")
  - `menuImageUrls?: string[]` - Menu photo URLs in post order, at most `MAX_MENU_IMAGES` (since 2026-12-07 lunch and dinner are separate photos)
  - `menuText?: string` - Body menu text when no usable image is present (text success)
  - `error?: string` - Error message (present on failure)
- **BotConfig**: Configuration loaded from environment
  - `slackWebhookUrl: string` - Slack Incoming Webhook URL (required)
  - `discordWebhookUrl?: string` - Discord webhook URL (optional; unset → Discord send is skipped)
  - `blogUrl: string` - Naver blog URL to crawl
  - `headless: boolean` - Puppeteer headless mode setting
- **DiscordMessage**: Type for Discord webhook payloads (used only when Discord is re-enabled)
  - `content?: string` - Text content
  - `embeds?: EmbedBuilder[]` - Array of Discord embeds
  - `files?: Array<{...}>` - File attachments (currently unused)

## Important Implementation Details

### Date Formatting

- Uses `date-fns` with Korean locale to format dates matching the blog's post title pattern
- Usual title: `10월 14일 월요일 메뉴`, but the blog sometimes writes `12월 8일 메뉴` or `12월7일 메뉴`, so only the month and day are matched
- Do not assume the post exists at 08:30: from 2026-12-16 it was published between 09:02 and 09:50, so a single check reported "post not found" every day
- Do not switch to matching by publish time: about a third of menu posts are published the evening before (checked via RSS, 2026-09-28 to 2026-12-08)

### Puppeteer Configuration

- Configurable headless mode (defaults to `true`, can be set to `false` via `HEADLESS=false` for debugging)
- Uses `--no-sandbox` and `--disable-setuid-sandbox` for CI/CD compatibility (GitHub Actions)
- Sets desktop user agent with platform info to ensure desktop version of blog is loaded
- Waits for `networkidle2` to ensure content is fully loaded
- Handles Naver blog's iframe architecture:
  - Waits for `iframe#mainFrame` to load
  - Switches to iframe context to access blog posts
  - Waits for `#postListBody` within iframe

### Error Handling Strategy

- **Graceful degradation**: If crawling fails, the bot still sends a notification explaining the error
- **Channel isolation**: Each channel's send is wrapped in `sendChannel()`, so a failing channel
  neither rejects the combined `Promise.all` nor prevents the other channels from being sent
- **Secret redaction**: Send errors can echo the full webhook URL (which embeds a secret token),
  so `redactSecrets()` strips every configured webhook URL before anything is logged.
  Channel modules therefore must **not** log their own send failures — they rethrow, and
  `sendChannel()` is the single place a send error reaches the console
- **Single status-logging point**: channel modules return silently on success too. `main()`'s
  outcome loop (`✓`/`✗` per channel) is the only place a channel's result is printed, so a
  successful run reports each channel exactly once
- **Exit codes**: Process exits with code 1 on failure, 0 on success (for CI/CD monitoring)
- **Double error handling**: If sending the error notification also fails, logs to console

### Menu Image and Text Handling

The crawler prefers an image and falls back to body text from the same matching post:

- Until 2026-12-04 the blog posted one **consolidated menu image** with lunch (중식) and dinner (석식); since 2026-12-07 it posts lunch and dinner as **two separate photos**
- Extracts all images in the matching post (duplicates removed, at most `MAX_MENU_IMAGES`) and sends them all. Slack places two or more photos two per row in a `layout` block (stacked `fallback` for older clients); layout blocks are not documented for Incoming Webhooks, so if Slack rejects the message it is resent once with stacked image blocks
- If no usable image is found, meal headings and their content are detected in body text.
  Paragraph order, line breaks and the trailing food-supply disclaimer are preserved.
- If neither a menu image nor a text menu is found, the bot reports an error
- Image quality optimization:
  - Extracts original URL from `data-linkdata` attribute to avoid lazy-loading blur
  - Adds `?type=w773` parameter to get optimal image size for the message (large enough to be readable, small enough to load quickly)
  - Note: Without the size parameter, Naver's CDN may serve a very small thumbnail; with it, the image renders at a good readable size

## GitHub Actions Deployment

Workflow file: `.github/workflows/daily-menu.yml`

- **Schedule authority**: Windows Task Scheduler on `samton-windows` runs `Today Launch Daily Menu Dispatch` at 08:30 KST on weekdays and calls `workflow_dispatch`
- **GitHub schedule**: intentionally absent because delayed scheduled events caused duplicate Slack deliveries
- **Manual trigger**: Available via `workflow_dispatch`; successful runs in the same KST date are suppressed unless `force_send` is selected
- **Delivery cutoff**: At or after 14:00 KST, skip delivery even without a prior success. The workflow checks before dependency installation, and the bot rechecks before crawling and immediately before channel delivery. The shared policy is `scripts/delivery-window.cjs`; explicit `force_send` / `FORCE_SEND=true` bypasses both cutoff and workflow duplicate protection. Windows still dispatches catch-up runs against `main`, so this policy requires no scheduler reinstall.
- **Waiting for a late post**: the blog often publishes the day's post after 08:30 (09:00-11:01 KST observed in December 2026). When the page loads but no post is titled with today's date (`CrawlResult.postNotFound`), the bot rechecks every 5 minutes until 11:30 KST (`isPostWaitOver` in `scripts/delivery-window.cjs`) and only then sends the failure notice. Other crawl failures, runs started after 11:30 and `force_send` runs do not wait. A run can therefore last about 3 hours (`timeout-minutes: 240`), and it holds the concurrency group meanwhile, so a manual run started during the wait queues behind it.
- **Concurrency**: all delivery attempts share `daily-menu-slack-delivery` so duplicate checks and sends are serialized
- **Required secret**: `SLACK_WEBHOOK_URL` must be set in repository secrets
- **Discord**: off — the `DISCORD_WEBHOOK_URL` env line is commented out in the workflow.
  Uncomment it (and keep the repository secret) to send to Discord again as well
- **Build process**: Compiles TypeScript → Runs `npm start` with compiled code

Windows scheduler installer: `scripts/install-windows-scheduler.ps1`. It registers the task under
the current interactive Windows account with a persistent task definition, wake/catch-up behavior,
bounded retries, and no stored account password. The user must be logged in so GitHub CLI can use
that account's Windows Keyring. Installation is not accepted until a RunNow check creates a GitHub
workflow run from the actual scheduled-task context.

## Potential Improvement Areas

If you're asked to enhance this bot, consider these common needs:

1. **Testing**: `npm test` covers duplicate delivery guards, real Puppeteer DOM fixtures, and mocked
   Slack/Discord payloads. It builds first and requires Puppeteer's Chrome installation.
   Live Naver crawling and actual channel delivery remain separate operational checks.
2. **Retry logic**: Add exponential backoff for transient network failures.
3. **Caching**: Consider caching results to avoid duplicate posts if the bot runs multiple times per day.
4. **Selector brittleness**: Naver blog DOM structure may change. Consider adding:
   - Fallback selectors for different blog layouts
   - More robust iframe detection
   - Better error messages when selectors fail
5. **Image validation**: Verify that extracted images are actually menu images (size, aspect ratio, etc.).
6. **Multi-image support**: If the cafeteria switches back to separate lunch/dinner images, the bot would need to handle multiple images again.

## Codex 코드 리뷰에서 배운 규칙

<!-- feature:codex-review-learnings:start -->
- **`src/discord.ts`**: 채널 전송 모듈은 웹훅 URL이 섞일 수 있는 오류를 자체 로깅하지 말고 그대로 throw해, 호출부의 redaction 경로가 유일한 로깅 지점이 되게 한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:channel-module-logs-error-before-redaction;kind:rule;rule:f6e44c2a1f0401e00751f9d91fb60838c7b3638d2329ec3bcac4384f7965e949;anchor:- -->
- **`src/main.ts`**: 필수 환경 설정은 비용이 큰 작업(크롤링·외부 호출) 이전 loadConfig 단계에서 도메인 조건까지 검증해 fail-fast 한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:required-config-url-validated-after-expensive-work;kind:rule;rule:4b0c420baa51788ba3205f021e57cf5a7ecbc5cc3cdfcee56a1e0d03451686a8;anchor:- -->
- **`src/slack.ts`**: 웹훅 URL 검증은 scheme·host에서 멈추지 말고 그 서비스가 요구하는 경로 형식(Slack Incoming Webhook은 /services/<id>/<id>/<token>)까지 확인한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:webhook-url-validated-by-host-only-not-path;kind:rule;rule:c1fcc5135790d18347849b5cb288a36e02a4e1e7a90d31aa3e4350803359fac7;anchor:- -->
- **`src/slack.ts`**: 설정값 검증은 문서·템플릿의 플레이스홀더가 통과하지 못하게 만든다. 서비스가 정하는 식별자 접두(Slack 은 T=team, B=webhook)처럼 안정적인 규약을 이용하면 정상값은 통과하고 플레이스홀더만 걸러낼 수 있다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:config-template-placeholder-passes-validation;kind:rule;rule:c33d4f285d45c7c8f21863edd17a913e6a94989b9ea786015216529a73e4cbef;anchor:- -->
- **`src/slack.ts`**: URL 검증에서 host 만 비교하면 userinfo(user:pass@)가 숨는다. 런타임이 거부하는 URL 구성요소(credentials 등)는 검증 단계에서 함께 거부한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:url-userinfo-bypasses-host-validation;kind:rule;rule:d8dc5e646bf8059050c6c832661dff91a97360f9d8a659ca17ca10c4005d3bb6;anchor:- -->
- **`src/slack.ts`**: URL 검증은 pathname 만 보지 말고 그 서비스가 쓰지 않는 구성요소(userinfo·query·fragment)를 모두 거부해, 오설정이 검증 단계를 빠져나가지 못하게 한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:url-query-fragment-bypass-path-validation;kind:rule;rule:50fed0549dbd1b44b186243146f252351e4f9020586f5df457b7e3df25f23c04;anchor:- -->
- **`src/slack.ts`**: URL 구성요소를 금지할 때 파싱 결과의 빈 문자열 비교에 의존하지 말 것. 빈 구분자(?, #)는 파싱 결과에서 사라지므로 원본 문자열에서 구분자 자체를 검사한다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:empty-url-delimiter-evades-component-check;kind:rule;rule:7e74d8e49d920f57bc789d02e7e097679515997e0ae44910f92cc4d188dd14ea;anchor:- -->
- **`src/slack.ts`**: 전송 모듈은 성공도 조용히 반환하고, 오케스트레이터의 결과 루프를 상태 로깅의 단일 지점으로 둔다. 실패 로깅을 한 곳으로 모은 것과 같은 원칙이다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:duplicate-success-logging-across-layers;kind:rule;rule:53c8bd11de0527be0429a4dbb01406e6c1fe48054f618d6e8c6ba5f987489ecc;anchor:- -->
- **`src/slack.ts`**: URL 에서 금지할 구성요소가 여럿이면 파싱 필드를 하나씩 비교하지 말 것. 파서가 정규화로 지우는 요소는 필드에 남지 않는다. 허용 형태가 완전히 정해지면 정규 형태 문자열과 원본을 통째로 비교해 한 번에 막는다. (Codex 리뷰 2026-07-31, 해결됨) <!-- feature:codex-review-id:url-normalization-hides-forbidden-components;kind:rule;rule:fae25fc1d22a44db204ec73174fee11edb4ff7c60098224d7cc78b4a827f4d90;anchor:- -->
<!-- feature:codex-review-learnings:end -->
