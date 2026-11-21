# instagram-scraper

Fetch public Instagram profiles, posts and media without supplying login credentials. TypeScript, zero dependencies (native fetch), built-in retries and rate limiting. Instagram may still reject requests or require authentication.

Requires Node 18 or newer.

## Install

```bash
npm install @aduptive/instagram-scraper
```

## Usage

### Recent posts of a profile

```typescript
import { InstagramScraper } from '@aduptive/instagram-scraper';

const scraper = new InstagramScraper();
const results = await scraper.getPosts('instagram', 12);

if (results.success && results.posts) {
  console.log(`got ${results.posts.length} posts`);
  await scraper.saveToJson(results, 'posts.json');
} else {
  console.error(results.error);
}
```

Each post comes with id, shortcode, caption, like/comment counts, timestamp, post URL and the media items (images, videos and carousel children, with dimensions).

### Profile info

```typescript
const result = await scraper.getProfile('instagram');

if (result.success && result.profile) {
  const p = result.profile;
  console.log(p.full_name, p.followers, p.following, p.posts_count);
  console.log(p.biography, p.is_verified, p.profile_pic_url);
}
```

### A single post or reel by URL

```typescript
const result = await scraper.getPost('https://www.instagram.com/reel/CxSEjxfyJtN');
// also accepts /p/ and /tv/ URLs, or a bare shortcode

if (result.success && result.post) {
  console.log(result.post.media_type, result.post.media_items);
}
```

### Progress and cancellation

`getPosts` uses the configured delay between posts, so longer runs take a while. You can watch progress and cancel mid-run:

```typescript
const controller = new AbortController();

const results = await scraper.getPosts('instagram', 12, {
  signal: controller.signal,
  onProgress: ({ fetched, total, currentPost }) => {
    console.log(`${fetched}/${total} ${currentPost.shortcode}`);
  },
});
```

On failure or cancellation, `results.posts` still contains whatever was collected before it stopped (with `success: false` and `code: 'ABORTED'` when cancelled).

Cancellation also interrupts delay and rate-limit waits. A custom transport must honor the supplied `AbortSignal`.

### Control media detail requests

By default, each post is enriched with an additional media request. To use only the data already returned in the profile feed:

```typescript
const result = await scraper.getPosts('instagram', 12, {
  includeMediaDetails: false,
});
```

This reduces requests and returns the media URLs available in the feed. Some video URLs or other media details may be unavailable.

When enrichment encounters a recoverable failure, the available feed data is returned with a warning in `result.warnings`. Each warning identifies the post and includes `code`, `message`, and an HTTP status when available. Authentication requirements, access denial, rate limiting, and cancellation stop the collection and return a failure with any posts already collected.

`success: true` means the requested operation completed with validated data. Check `warnings` for unavailable enrichment details. Profile follower, following, and post counts and post like/comment counts must be present and numeric. Missing or malformed counts produce `PARSE_ERROR`; observed zeroes remain zero. An HTML 404 page from a JSON endpoint reports `HTTP_ERROR`, because it cannot establish that a particular profile or post is missing.

### Custom HTTP transport

Pass a fetch-compatible function to configure HTTP behavior for an individual scraper. The default uses Node's native `fetch`.

```typescript
import { InstagramScraper, type FetchFunction } from '@aduptive/instagram-scraper';

const applicationFetch: FetchFunction = (input, init) => fetch(input, init);
const scraper = new InstagramScraper({ fetch: applicationFetch });
```

Applications can wrap this function to add request metrics or connect an external HTTP client. An adapter must return a standard `Response`, forward request headers, and respect `init.signal` for timeout and cancellation. Rate limiting and retries remain managed by the scraper. Configure any retries in the external client accordingly to avoid multiplying attempts.

## Config

All optional:

```typescript
const scraper = new InstagramScraper({
  maxRetries: 3,           // retries for network/timeout/5xx errors
  minDelay: 1000,          // random pause between requests, in ms
  maxDelay: 3000,
  timeout: 10000,          // per-request timeout in ms
  rateLimitPerMinute: 30,  // hard cap on requests per minute
});
```

Notes on how these behave:

- `maxRetries` is the number of total attempts. Network, timeout, and server errors are retried. Authentication, access, rate-limit, and other non-transient HTTP errors fail immediately. Malformed JSON and unexpected response structures report `PARSE_ERROR`.
- Getting rate limited (429) or blocked (403) mid-collection stops the run: `getPosts` returns `success: false` with the reason and whatever posts were collected so far. It never keeps hammering a blocked IP.
- The rate limit is a sliding one-minute window over every request the scraper makes (profile + media), on top of the random min/max delay.

## Error handling

Methods don't throw for scraping failures. Check `success`:

```typescript
const results = await scraper.getPosts('someuser');
if (!results.success) {
  // results.error is a message, results.code is one of:
  // RATE_LIMITED, PROFILE_NOT_FOUND, POST_NOT_FOUND, ACCESS_DENIED,
  // AUTH_REQUIRED, HTTP_ERROR, PARSE_ERROR, INVALID_CONFIG,
  // TIMEOUT, ABORTED, NETWORK_ERROR, SERVER_ERROR, UNKNOWN_ERROR
  console.error(results.code, results.error);
}
```

## Limitations

- Public profiles only.
- Without login Instagram only serves the ~12 most recent posts of a profile, so a higher `limit` won't get you more than that.
- This relies on Instagram's web API, which they can change whenever they feel like it. If something breaks, [open an issue](https://github.com/aduptive/instagram-scraper/issues).

## Scraping multiple profiles

Do it sequentially, and give it some breathing room between accounts. A shared scraper instance keeps the rate-limit window across profiles:

```typescript
const scraper = new InstagramScraper();

for (const username of ['nasa', 'natgeo']) {
  const results = await scraper.getPosts(username, 12);
  console.log(username, results.success ? results.posts?.length : results.error);
  await new Promise((r) => setTimeout(r, 60_000));
}
```

Running scrapes in parallel against Instagram is the fastest way to get rate limited. Don't.

## Changed in 2.1

- Media details are now fetched with the post's numeric media id (the correct
  identifier for that endpoint), with a one-time shortcode fallback.
- A 429/403 during media enrichment now stops the run and reports it, instead
  of silently returning media-less posts as success.
- Carousels are classified from the post's structural fields, and when the
  media-info call fails the media already present in the profile response is
  used as a fallback.
- An already-aborted `AbortSignal` is respected before any request is made.
- Invalid JSON responses report `PARSE_ERROR` (no retry) instead of
  `NETWORK_ERROR` with retries.
- The constructor validates its config (`INVALID_CONFIG` error on nonsense
  like `rateLimitPerMinute: 0`), and `getPosts` rejects a non-positive limit.

## Migrating from 1.x

- Node 18+ is now required (axios was replaced by native fetch).
- `getPosts` on failure now also returns the partially collected `posts` (before, `posts` was absent on failure).
- Everything else is backwards compatible; `getProfile`, `getPost`, `signal` and `onProgress` are new.

## Development checks

Run `npm run lint`, `npm test -- --runInBand`, and `npm run test:package` after installing dependencies. The package check validates the installed archive and its TypeScript declarations. See the [validation record](docs/validation.md) for live observations and pending compatibility checks.

## License

MIT. Use it responsibly and check Instagram's terms of service. This is for collecting public data, not for abuse.
