import { PlaywrightCrawler, Configuration } from 'crawlee';
import { chromium, type Route } from 'playwright-core';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import TurndownService from 'turndown';
import { z } from 'zod';
import { validatePublicWebPageUrl } from '../../main/url-validation';

const MAX_SCRAPE_PAGES = 5;
const MAX_MARKDOWN_CHARACTERS = 20_000;

export const scrapeWebToolInputSchema = z.object({
  url: z.string().trim().url().max(2048),
  max_pages: z.number().int().min(1).max(MAX_SCRAPE_PAGES).default(1),
  exclude_paths: z.array(z.string().min(1).max(512)).max(50).default([]),
});

export const scrapeWebToolOutputSchema = z.object({
  pages: z
    .array(
      z.object({
        url: z.string().max(2048),
        title: z.string().max(500),
        markdown: z.string().max(MAX_MARKDOWN_CHARACTERS),
      }),
    )
    .max(MAX_SCRAPE_PAGES),
  truncated: z.boolean(),
});

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

/**
 * Finds an installed system Chromium-based browser channel ('chrome' or 'msedge').
 */
async function getAvailableBrowserChannel(): Promise<'chrome' | 'msedge'> {
  const channels: Array<'chrome' | 'msedge'> = ['chrome', 'msedge'];

  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ channel, headless: true });
      await browser.close();
      return channel;
    } catch {
      // Browser channel not installed on this machine; try next
    }
  }

  throw new Error(
    'Neither Google Chrome nor Microsoft Edge was found on this system.',
  );
}

export async function crawlToMarkdown(
  startUrl: string,
  {
    maxPages = 1,
    excludePaths = [],
    signal,
  }: { maxPages?: number; excludePaths?: string[]; signal?: AbortSignal } = {},
) {
  const input = scrapeWebToolInputSchema.parse({
    url: startUrl,
    max_pages: maxPages,
    exclude_paths: excludePaths,
  });
  if (signal?.aborted) throw new Error('Website scraping was cancelled.');
  const allowedStartUrl = validatePublicWebPageUrl(input.url);

  const results: Array<{ url: string; title: string; markdown: string }> = [];
  let markdownCharacters = 0;
  let truncated = false;
  let blockedPrivateNetwork = false;
  const channel = await getAvailableBrowserChannel();
  if (signal?.aborted) throw new Error('Website scraping was cancelled.');

  const config = new Configuration({ persistStorage: false });

  let stopCrawler = (_reason?: string) => {};
  const crawler = new PlaywrightCrawler({
    configuration: config,
    maxRequestsPerCrawl: input.max_pages,
    maxConcurrency: 1,
    launchContext: {
      // Tell Crawlee to use playwright-core instead of looking for 'playwright'
      launcher: chromium,
      launchOptions: {
        channel,
        headless: true,
      },
    },
    preNavigationHooks: [
      async ({ page }) => {
        await page.route('**/*', async (route: Route) => {
          try {
            validatePublicWebPageUrl(route.request().url());
          } catch {
            blockedPrivateNetwork = true;
            await route.abort();
            return;
          }
          await route.continue();
        });
      },
    ],
    async requestHandler({ request, page, enqueueLinks, log }) {
      if (signal?.aborted) throw new Error('Website scraping was cancelled.');
      log.info(`Scraping (${channel}): ${request.url}`);
      await page.waitForLoadState('networkidle');
      if (signal?.aborted) throw new Error('Website scraping was cancelled.');

      const html = await page.content();
      const doc = new JSDOM(html, { url: request.url });
      const article = new Readability(doc.window.document).parse();

      const cleanHtml = article?.content || doc.window.document.body.innerHTML;
      const title = (article?.title || (await page.title()))
        .trim()
        .slice(0, 500);
      const markdown = turndown.turndown(cleanHtml);
      const remainingCharacters = Math.max(
        MAX_MARKDOWN_CHARACTERS - markdownCharacters,
        0,
      );
      const boundedMarkdown = markdown.slice(0, remainingCharacters);
      if (boundedMarkdown.length < markdown.length) truncated = true;
      markdownCharacters += boundedMarkdown.length;

      results.push({
        url: request.url,
        title,
        markdown: boundedMarkdown,
      });

      if (markdownCharacters >= MAX_MARKDOWN_CHARACTERS) {
        stopCrawler('Scraped Markdown reached the output limit.');
        return;
      }

      await enqueueLinks({
        strategy: 'same-domain',
        transformRequestFunction(req) {
          if (
            req.url.length > 2048 ||
            input.exclude_paths.some((path) => req.url.includes(path)) ||
            isBlockedWebPageUrl(req.url)
          ) {
            return false;
          }
          return req;
        },
      });
    },
  });
  stopCrawler = (reason) => crawler.stop(reason);

  const stopOnAbort = () => stopCrawler('Website scraping was cancelled.');
  signal?.addEventListener('abort', stopOnAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error('Website scraping was cancelled.');
    await crawler.run([allowedStartUrl]);
    if (signal?.aborted) throw new Error('Website scraping was cancelled.');
    if (blockedPrivateNetwork && results.length === 0) {
      throw new Error(
        'The webpage redirected to or requested a local network URL.',
      );
    }
    if (results.length === 0) {
      throw new Error('The scraper could not extract any pages from the URL.');
    }
    return scrapeWebToolOutputSchema.parse({ pages: results, truncated });
  } finally {
    signal?.removeEventListener('abort', stopOnAbort);
  }
}

function isBlockedWebPageUrl(rawUrl: string) {
  try {
    validatePublicWebPageUrl(rawUrl);
    return false;
  } catch {
    return true;
  }
}
