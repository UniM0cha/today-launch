import puppeteer, { Browser } from "puppeteer";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { CrawlResult } from "./types";
import { extractMenuText } from "./menu-text";

/**
 * Crawls the Naver blog for a menu image or, when absent, the text menu.
 */
export async function crawlMenuImages(blogUrl: string, headless: boolean = true): Promise<CrawlResult> {
  let browser: Browser | null = null;

  try {
    // Launch browser
    browser = await puppeteer.launch({
      headless,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });

    const page = await browser.newPage();

    // Set user agent to desktop browser to ensure we get the desktop version
    await page.setUserAgent({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      platform: "MacIntel",
    });

    // Navigate to blog
    console.log(`Navigating to ${blogUrl}...`);
    await page.goto(blogUrl, { waitUntil: "networkidle2", timeout: 30000 });

    // Wait for iframe to load (Naver blog uses iframe for content)
    await page.waitForSelector("iframe#mainFrame", { timeout: 10000 });
    console.log("Found mainFrame iframe");

    // Get the iframe content
    const frameHandle = await page.$("iframe#mainFrame");
    if (!frameHandle) {
      throw new Error("mainFrame iframe not found");
    }

    const frame = await frameHandle.contentFrame();
    if (!frame) {
      throw new Error("Could not access iframe content");
    }

    console.log("Switched to iframe context");

    // Wait for blog posts to load inside the iframe
    await frame.waitForSelector("#postListBody", { timeout: 10000 });
    console.log("Found #postListBody inside iframe");

    // Get today's date in Korean format
    const today = new Date();
    const month = format(today, "M", { locale: ko }); // "10"
    const day = format(today, "d", { locale: ko }); // "14"
    const dayOfWeek = format(today, "EEEE", { locale: ko }); // "화요일"
    console.log(`Looking for post with date ${month}월 ${day}일 in its title`);

    const menu = await findTodaysPostAndExtractMenu(frame, month, day);

    if (!menu) {
      return {
        success: false,
        date: `${month}월 ${day}일`,
        dayOfWeek,
        error: "Today's menu post not found",
        postNotFound: true,
      };
    }

    if (!menu.menuImageUrls?.length && !menu.menuText) {
      return {
        success: false,
        date: `${month}월 ${day}일`,
        dayOfWeek,
        error: "Today's post contains neither a menu image nor a text menu",
      };
    }

    return {
      success: true,
      date: `${month}월 ${day}일`,
      dayOfWeek,
      ...menu,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    console.error("Crawling error:", errorMessage);

    return {
      success: false,
      date: format(new Date(), "M월 d일", { locale: ko }),
      dayOfWeek: format(new Date(), "EEEE", { locale: ko }),
      error: errorMessage,
    };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

/** Most photos one message carries; a menu post has had at most two so far. */
export const MAX_MENU_IMAGES = 4;

/**
 * Whether a post title names the given month and day.
 *
 * The blog sometimes omits the weekday ("12월 8일 메뉴") or the space
 * ("12월7일 메뉴"), so only the month and day are required. Digit boundaries
 * keep "12월 1일" from matching "12월 18일" or "2월 1일" from matching "12월 1일".
 */
export function isTitleForDate(title: string, month: string, day: string): boolean {
  return new RegExp(`(?<!\\d)${month}\\s*월\\s*${day}\\s*일`).test(title);
}

/**
 * Finds today's post. Images retain priority over the text fallback.
 */
export async function findTodaysPostAndExtractMenu(
  frame: import("puppeteer").Frame,
  month: string,
  day: string,
): Promise<Pick<CrawlResult, "menuImageUrls" | "menuText"> | null> {
  try {
    // Get all post elements
    const posts = await frame.$$(".post._post_wrap");
    console.log(`Found ${posts.length} posts on the page`);

    // Search through each post
    for (const post of posts) {
      try {
        // Extract title from the post
        const titleElement = await post.$(".se-title-text .se-text-paragraph");
        if (!titleElement) continue;

        const title = await frame.evaluate((el: Element) => el.textContent || "", titleElement);
        console.log(`Checking post title: ${title.trim()}`);

        // Check if this is today's menu post
        if (isTitleForDate(title, month, day)) {
          console.log("Found matching post! Extracting menu...");

          // Extract images from this post
          const imageElements = await post.$$(".se-image-resource");
          const imageUrls: string[] = [];

          for (const imgElement of imageElements) {
            // Try to get original image URL from data-linkdata
            const linkElement = await imgElement.evaluateHandle((el: Element) => el.closest("a.se-module-image-link"));

            let imageUrl: string | null = null;

            // Try to get original image URL from data-linkdata and add size parameter
            if (linkElement) {
              imageUrl = await frame.evaluate((link: Element | null) => {
                const linkData = (link as HTMLAnchorElement)?.getAttribute("data-linkdata");
                if (linkData) {
                  try {
                    const data = JSON.parse(linkData);
                    if (data.src) {
                      // Add w773 parameter for larger image size
                      return data.src + "?type=w773";
                    }
                  } catch {
                    return null;
                  }
                }
                return null;
              }, linkElement);
            }

            // Fallback: Use img src attribute directly
            if (!imageUrl) {
              imageUrl = await frame.evaluate((img: Element) => {
                return (img as HTMLImageElement).src;
              }, imgElement);
            }

            if (imageUrl && imageUrl.startsWith("http") && !imageUrls.includes(imageUrl)) {
              imageUrls.push(imageUrl);
            }
          }

          console.log(`Extracted ${imageUrls.length} images from today's post`);
          // Send every photo: lunch and dinner may be separate photos. The cap keeps
          // Discord within its 10-embed limit next to the header embed.
          if (imageUrls.length > 0) return { menuImageUrls: imageUrls.slice(0, MAX_MENU_IMAGES) };

          // Read only body text paragraphs in this post, preserving <br> breaks.
          const paragraphs = await post.$$eval(".se-component.se-text .se-text-paragraph", (elements) =>
            elements.map((element) => (element as HTMLElement).innerText),
          );
          const menuText = extractMenuText(paragraphs);
          console.log(menuText ? "Extracted text menu from today's post" : "No text menu found in today's post");
          return menuText ? { menuText } : {};
        }
      } catch (postError) {
        console.error("Error processing post:", postError);
      }
    }

    console.log("Today's menu post not found");
    return null;
  } catch (error) {
    console.error("Error finding today's post:", error);
    return null;
  }
}
