jest.mock('node:timers/promises', () => ({
  setTimeout: jest.requireActual('./fake-sleep').fakeSleep,
}));
import { InstagramScraper, VERSION } from '../src';
import type { FetchFunction } from '../src';
import { readFileSync } from 'fs';
import { join } from 'path';

const post = {
  id: '123',
  shortcode: 'ABC123',
  taken_at_timestamp: 1234567890,
  display_url: 'https://example.com/image.jpg',
  edge_liked_by: { count: 0 },
  edge_media_to_comment: { count: 0 },
};
const user = {
  id: '42',
  username: 'example',
  edge_followed_by: { count: 100 },
  edge_follow: { count: 50 },
  edge_owner_to_timeline_media: { count: 1, edges: [{ node: post }] },
};
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });

function createScraper(fetch: jest.Mock, config = {}) {
  return new InstagramScraper({
    minDelay: 0,
    maxDelay: 0,
    fetch: fetch as FetchFunction,
    ...config,
  });
}

describe('Public API reliability', () => {
  afterEach(() => jest.useRealTimers());

  it.each([{}, { data: { user: {} } }])(
    'rejects incomplete profile payload %j',
    async (payload) => {
      const fetch = jest.fn(async () => response(payload));
      const result = await createScraper(fetch).getProfile('example');
      expect(result).toMatchObject({ success: false, code: 'PARSE_ERROR' });
      expect(result.profile).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );

  it('recognizes an explicitly missing user', async () => {
    const fetch = jest.fn(async () => response({ data: { user: null } }));
    expect(await createScraper(fetch).getProfile('missing')).toMatchObject({
      success: false,
      code: 'PROFILE_NOT_FOUND',
    });
  });

  it('rejects unavailable profile counts instead of inventing zeroes', async () => {
    const fetch = jest.fn(async () =>
      response({ data: { user: { id: '42', username: 'example' } } })
    );
    expect(await createScraper(fetch).getProfile('example')).toMatchObject({
      success: false,
      code: 'PARSE_ERROR',
    });
  });

  it('distinguishes a missing feed from an empty feed', async () => {
    const fetch = jest
      .fn()
      .mockImplementationOnce(async () =>
        response({ data: { user: { id: '42', username: 'example' } } })
      )
      .mockImplementationOnce(async () =>
        response({
          data: {
            user: { ...user, edge_owner_to_timeline_media: { edges: [] } },
          },
        })
      );
    const scraper = createScraper(fetch);
    expect(await scraper.getPosts('example')).toMatchObject({
      success: false,
      code: 'PARSE_ERROR',
    });
    expect(await scraper.getPosts('example')).toMatchObject({
      success: true,
      posts: [],
    });
  });

  it('rejects incomplete individual posts', async () => {
    const fetch = jest.fn(async () => response({ items: [{}] }));
    const result = await createScraper(fetch).getPost('ABC123');
    expect(result).toMatchObject({ success: false, code: 'PARSE_ERROR' });
    expect(result.post).toBeUndefined();
  });

  it.each([
    [
      'image',
      {
        image_versions2: {
          candidates: [{ url: post.display_url, width: 1080, height: 1080 }],
        },
      },
      ['image'],
    ],
    [
      'video',
      {
        video_versions: [{ url: 'https://example.com/video.mp4' }],
        image_versions2: { candidates: [{ url: post.display_url }] },
      },
      ['video', 'thumbnail'],
    ],
    [
      'carousel',
      {
        carousel_media: [
          { image_versions2: { candidates: [{ url: post.display_url }] } },
          { video_versions: [{ url: 'https://example.com/video.mp4' }] },
        ],
      },
      ['image', 'video'],
    ],
  ])(
    'normalizes a representative %s response',
    async (mediaType, media, itemTypes) => {
      const fetch = jest.fn(async () =>
        response({
          items: [
            {
              id: 123,
              code: post.shortcode,
              taken_at: post.taken_at_timestamp,
              display_url: post.display_url,
              caption: { text: 'Example' },
              like_count: 0,
              comment_count: 0,
              ...(media as object),
            },
          ],
        })
      );
      const result = await createScraper(fetch).getPost('ABC123');
      expect(result.success).toBe(true);
      expect(result.post).toMatchObject({
        id: '123',
        media_type: mediaType,
        caption: 'Example',
      });
      expect(result.post?.media_items.map((item) => item.type)).toEqual(
        itemTypes
      );
    }
  );

  it('keeps collected posts when a later feed entry is malformed', async () => {
    const fetch = jest.fn(async () =>
      response({
        data: {
          user: {
            ...user,
            edge_owner_to_timeline_media: {
              edges: [{ node: post }, { node: {} }],
            },
          },
        },
      })
    );
    const result = await createScraper(fetch).getPosts('example', 5, {
      includeMediaDetails: false,
    });
    expect(result).toMatchObject({ success: false, code: 'PARSE_ERROR' });
    expect(result.posts).toHaveLength(1);
  });

  it('validates only requested feed entries and preserves partial results', async () => {
    const fetch = jest.fn(async () =>
      response({
        data: {
          user: {
            ...user,
            edge_owner_to_timeline_media: { edges: [{ node: post }, null] },
          },
        },
      })
    );
    const scraper = createScraper(fetch);
    const limited = await scraper.getPosts('example', 1, {
      includeMediaDetails: false,
    });
    expect(limited.success).toBe(true);
    expect(limited.posts).toHaveLength(1);
    const full = await scraper.getPosts('example', 2, {
      includeMediaDetails: false,
    });
    expect(full).toMatchObject({ success: false, code: 'PARSE_ERROR' });
    expect(full.posts).toHaveLength(1);
  });

  it('rejects a malformed video flag instead of coercing it', async () => {
    const fetch = jest.fn(async () =>
      response({ items: [{ ...post, is_video: 'false' }] })
    );
    expect(await createScraper(fetch).getPost('ABC123')).toMatchObject({
      success: false,
      code: 'PARSE_ERROR',
    });
  });

  it('normalizes unavailable media dimensions', async () => {
    const fetch = jest.fn(async () =>
      response({
        items: [
          {
            ...post,
            image_versions2: {
              candidates: [
                { url: post.display_url, width: null, height: null },
              ],
            },
          },
        ],
      })
    );
    const result = await createScraper(fetch).getPost('ABC123');
    expect(result.success).toBe(true);
    expect(result.post?.media_items[0].width).toBeUndefined();
    expect(result.post?.media_items[0].height).toBeUndefined();
  });

  it('classifies an empty video list with a valid image as an image', async () => {
    const fetch = jest.fn(async () =>
      response({
        items: [
          {
            ...post,
            video_versions: [],
            image_versions2: { candidates: [{ url: post.display_url }] },
          },
        ],
      })
    );
    const result = await createScraper(fetch).getPost('ABC123');
    expect(result.post).toMatchObject({ is_video: false, media_type: 'image' });
    expect(result.post?.media_items[0].type).toBe('image');
  });

  it('rejects malformed flags on carousel children', async () => {
    const fetch = jest.fn(async () =>
      response({
        items: [
          {
            ...post,
            __typename: 'GraphSidecar',
            edge_sidecar_to_children: {
              edges: [
                { node: { display_url: post.display_url, is_video: 'false' } },
              ],
            },
          },
        ],
      })
    );
    expect(await createScraper(fetch).getPost('ABC123')).toMatchObject({
      success: false,
      code: 'PARSE_ERROR',
    });
  });

  it.each([
    ['feed', 'edge_liked_by'],
    ['feed', 'edge_media_to_comment'],
    ['media', 'like_count'],
    ['media', 'comment_count'],
  ])('rejects missing and invalid %s counter %s', async (format, field) => {
    const valid: Record<string, unknown> =
      format === 'feed'
        ? { ...post }
        : {
            id: '123',
            code: 'ABC123',
            taken_at: post.taken_at_timestamp,
            display_url: post.display_url,
            like_count: 0,
            comment_count: 0,
          };
    for (const value of [undefined, 'unavailable', -1]) {
      const malformed = {
        ...valid,
        [field]:
          format === 'feed' && value !== undefined ? { count: value } : value,
      };
      const fetch = jest.fn(async () => response({ items: [malformed] }));
      expect(await createScraper(fetch).getPost('ABC123')).toMatchObject({
        success: false,
        code: 'PARSE_ERROR',
      });
    }
  });

  it('preserves observed zeroes when alternate counter fields exist', async () => {
    const fetch = jest.fn(async () =>
      response({ items: [{ ...post, like_count: 100, comment_count: 200 }] })
    );
    expect((await createScraper(fetch).getPost('ABC123')).post).toMatchObject({
      likes: 0,
      comments: 0,
    });
  });

  it.each([
    [401, 'AUTH_REQUIRED'],
    [400, 'HTTP_ERROR'],
    [403, 'ACCESS_DENIED'],
    [429, 'RATE_LIMITED'],
  ])('classifies HTTP %i without retrying', async (status, code) => {
    const fetch = jest.fn(async () => response({}, status as number));
    expect(await createScraper(fetch).getProfile('example')).toMatchObject({
      success: false,
      code,
      statusCode: status,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves a transient server status across retries', async () => {
    const fetch = jest.fn(async () => response({}, 503));
    expect(await createScraper(fetch).getProfile('example')).toMatchObject({
      success: false,
      code: 'SERVER_ERROR',
      statusCode: 503,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not interpret an HTML endpoint 404 as a missing profile', async () => {
    const fetch = jest.fn(
      async () =>
        new Response('<html>Page Not Found</html>', {
          status: 404,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
    );
    expect(await createScraper(fetch).getProfile('example')).toMatchObject({
      success: false,
      code: 'HTTP_ERROR',
      statusCode: 404,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry an HTML media endpoint 404 using the shortcode', async () => {
    const fetch = jest.fn(
      async () =>
        new Response('<html>Page Not Found</html>', {
          status: 404,
          headers: { 'content-type': 'text/html' },
        })
    );
    expect(await createScraper(fetch).getPost('ABC123')).toMatchObject({
      success: false,
      code: 'HTTP_ERROR',
      statusCode: 404,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['login_required', 'AUTH_REQUIRED'],
    ['challenge_required', 'ACCESS_DENIED'],
  ])('recognizes JSON %s', async (message, code) => {
    const fetch = jest.fn(async () => response({ status: 'fail', message }));
    expect(await createScraper(fetch).getProfile('example')).toMatchObject({
      success: false,
      code,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops enrichment when authentication is required', async () => {
    const fetch = jest
      .fn()
      .mockImplementationOnce(async () => response({ data: { user } }))
      .mockImplementation(async () =>
        response({ message: 'login_required', status: 'fail' })
      );
    expect(await createScraper(fetch).getPosts('example')).toMatchObject({
      success: false,
      code: 'AUTH_REQUIRED',
      posts: [],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('can return feed data without extra media requests', async () => {
    const fetch = jest.fn(async () => response({ data: { user } }));
    const result = await createScraper(fetch).getPosts('example', 5, {
      includeMediaDetails: false,
    });
    expect(result.success).toBe(true);
    expect(result.posts?.[0]).toMatchObject({
      id: '123',
      likes: 0,
      comments: 0,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toBeDefined();
  });

  it('reports a warning when enrichment falls back to feed media', async () => {
    const fetch = jest
      .fn()
      .mockImplementationOnce(async () => response({ data: { user } }))
      .mockImplementation(async () => response({}, 503));
    const result = await createScraper(fetch, { maxRetries: 1 }).getPosts(
      'example'
    );
    expect(result.success).toBe(true);
    expect(result.posts?.[0].media_items).toEqual([
      { url: post.display_url, type: 'image' },
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        postId: '123',
        shortcode: 'ABC123',
        code: 'SERVER_ERROR',
        statusCode: 503,
      }),
    ]);
  });

  it('cancels the initial delay immediately', async () => {
    jest.useFakeTimers();
    const fetch = jest.fn();
    const controller = new AbortController();
    const pending = createScraper(fetch, {
      minDelay: 30000,
      maxDelay: 30000,
    }).getProfile('example', { signal: controller.signal });
    controller.abort();
    expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
    expect(fetch).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cancels a retry delay without issuing the next attempt', async () => {
    jest.useFakeTimers();
    const fetch = jest.fn(async () => response({}, 503));
    const controller = new AbortController();
    const pending = createScraper(fetch, {
      minDelay: 1000,
      maxDelay: 1000,
    }).getProfile('example', { signal: controller.signal });
    await jest.advanceTimersByTimeAsync(1000);
    expect(fetch).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cancels between posts and preserves the completed post', async () => {
    jest.useFakeTimers();
    const second = { ...post, id: '124', shortcode: 'ABC124' };
    const fetch = jest
      .fn()
      .mockImplementationOnce(async () =>
        response({
          data: {
            user: {
              ...user,
              edge_owner_to_timeline_media: {
                count: 2,
                edges: [{ node: post }, { node: second }],
              },
            },
          },
        })
      )
      .mockImplementation(async () => response({ items: [post] }));
    const controller = new AbortController();
    const progress = jest.fn();
    const pending = createScraper(fetch, {
      minDelay: 1000,
      maxDelay: 1000,
    }).getPosts('example', 2, {
      signal: controller.signal,
      onProgress: progress,
    });
    await jest.advanceTimersByTimeAsync(2000);
    expect(progress).toHaveBeenCalledTimes(1);
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ success: false, code: 'ABORTED' });
    expect(result.posts).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cancels a rate-limit wait without waiting for the minute window', async () => {
    jest.useFakeTimers();
    const fetch = jest.fn(async () => response({ data: { user } }));
    const scraper = createScraper(fetch, { rateLimitPerMinute: 1 });
    const first = scraper.getProfile('example');
    await jest.advanceTimersByTimeAsync(0);
    expect((await first).success).toBe(true);
    const controller = new AbortController();
    const pending = scraper.getProfile('example', {
      signal: controller.signal,
    });
    await jest.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('passes cancellation to the injected transport', async () => {
    const controller = new AbortController();
    const fetch = jest.fn(async (_url, init) => {
      controller.abort();
      expect(init.signal.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    });
    expect(
      await createScraper(fetch).getProfile('example', {
        signal: controller.signal,
      })
    ).toMatchObject({ success: false, code: 'ABORTED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('exports the installed package version', () => {
    const metadata = JSON.parse(
      readFileSync(join(__dirname, '../package.json'), 'utf8')
    );
    expect(VERSION).toBe(metadata.version);
  });
});
