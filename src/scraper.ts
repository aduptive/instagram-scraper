import { promises as fs } from 'fs';
import { DEFAULT_CONFIG, MOBILE_USER_AGENTS } from './constants';
import { ScrapeError } from './errors';
import type {
  GetPostsOptions,
  InstagramPost,
  InstagramProfile,
  MediaItem,
  PostResponse,
  ProfileResponse,
  ScraperConfig,
  ScraperResponse,
  ScrapeWarning,
} from './types';

const RETRIABLE = ['NETWORK_ERROR', 'TIMEOUT', 'SERVER_ERROR'];

function extractShortcode(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.includes('/')) {
    return /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(trimmed)?.[1] ?? null;
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : null;
}

const SHORTCODE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// The /api/v1/media/{id}/info/ endpoint takes the numeric media id, not the
// shortcode. A shortcode is that id in base64url (at most 11 chars — anything
// longer is not a media shortcode, so don't silently truncate it).
function shortcodeToMediaId(shortcode: string): string | null {
  if (shortcode.length > 11) {
    return null;
  }
  let id = 0n;
  for (const char of shortcode) {
    const index = SHORTCODE_ALPHABET.indexOf(char);
    if (index === -1) return null;
    id = id * 64n + BigInt(index);
  }
  return id.toString();
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function normalizedId(value: unknown): string {
  if (nonEmptyString(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  throw ScrapeError.parseError('invalid or missing id');
}

function validateMedia(media: MediaItem): void {
  if (
    !nonEmptyString(media.url) ||
    (media.width != null && !validNumber(media.width)) ||
    (media.height != null && !validNumber(media.height))
  ) {
    throw ScrapeError.parseError('invalid media fields');
  }
}

export class InstagramScraper {
  private readonly config: Required<Omit<ScraperConfig, 'fetch'>> &
    Pick<ScraperConfig, 'fetch'>;
  private requestTimes: number[] = [];

  constructor(config: Partial<ScraperConfig> = {}) {
    const cleaned = Object.fromEntries(
      Object.entries(config).filter(([, value]) => value !== undefined)
    ) as Partial<ScraperConfig>;
    this.config = { ...DEFAULT_CONFIG, ...cleaned };

    if (
      this.config.fetch !== undefined &&
      typeof this.config.fetch !== 'function'
    ) {
      throw ScrapeError.invalidConfig('fetch must be a function');
    }

    const { maxRetries, minDelay, maxDelay, timeout, rateLimitPerMinute } =
      this.config;
    if (
      !Number.isInteger(maxRetries) ||
      maxRetries < 1 ||
      !Number.isFinite(minDelay) ||
      minDelay < 0 ||
      !Number.isFinite(maxDelay) ||
      maxDelay < minDelay ||
      !Number.isFinite(timeout) ||
      timeout <= 0 ||
      !Number.isInteger(rateLimitPerMinute) ||
      rateLimitPerMinute < 1
    ) {
      throw ScrapeError.invalidConfig(
        'expected maxRetries >= 1, 0 <= minDelay <= maxDelay, timeout > 0, rateLimitPerMinute >= 1'
      );
    }
  }

  private getRandomHeaders(): Record<string, string> {
    const userAgent =
      MOBILE_USER_AGENTS[Math.floor(Math.random() * MOBILE_USER_AGENTS.length)];

    return {
      'User-Agent': userAgent,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      Connection: 'keep-alive',
      'X-IG-App-ID': '936619743392459',
      'X-ASBD-ID': '198387',
      'X-IG-WWW-Claim': '0',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: 'https://www.instagram.com/',
      Origin: 'https://www.instagram.com',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
    };
  }

  private delay(
    signal?: AbortSignal,
    min: number = this.config.minDelay,
    max: number = this.config.maxDelay
  ): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(new ScrapeError('Request aborted', 'ABORTED'));
    }
    const time = Math.floor(Math.random() * (max - min + 1) + min);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new ScrapeError('Request aborted', 'ABORTED'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, time);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async throttle(signal?: AbortSignal): Promise<void> {
    const windowMs = 60000;
    // Recheck the window after waking so concurrent callers share the cap.
    for (;;) {
      if (signal?.aborted) {
        throw new ScrapeError('Request aborted', 'ABORTED');
      }
      const now = Date.now();
      this.requestTimes = this.requestTimes.filter((t) => now - t < windowMs);
      if (this.requestTimes.length < this.config.rateLimitPerMinute) {
        this.requestTimes.push(now);
        return;
      }
      const waitMs = windowMs - (now - this.requestTimes[0]);
      await this.delay(signal, waitMs, waitMs);
    }
  }

  private statusToError(
    status: number,
    notFound: () => ScrapeError
  ): ScrapeError {
    switch (status) {
      case 429:
        return ScrapeError.rateLimited();
      case 404:
        return notFound();
      case 401:
        return ScrapeError.authRequired(status);
      case 403:
        return ScrapeError.accessDenied();
      default:
        if (status >= 500) {
          return ScrapeError.serverError(status);
        }
        return new ScrapeError(`HTTP Error ${status}`, 'HTTP_ERROR', status);
    }
  }

  private validateResponse(data: unknown): void {
    if (!isRecord(data)) {
      throw ScrapeError.parseError('expected a JSON object');
    }
    const message =
      typeof data.message === 'string' ? data.message.toLowerCase() : '';
    if (data.require_login === true || message.includes('login_required')) {
      throw ScrapeError.authRequired();
    }
    if (
      data.challenge ||
      data.checkpoint_url ||
      /challenge_required|checkpoint_required/.test(message)
    ) {
      throw new ScrapeError('Instagram requires a challenge', 'ACCESS_DENIED');
    }
    if (
      /rate_limit|too many requests|please wait a few minutes/.test(message)
    ) {
      throw new ScrapeError('Instagram rate limit exceeded', 'RATE_LIMITED');
    }
    if (data.status === 'fail' || data.status === 'error') {
      throw ScrapeError.parseError(
        'Instagram returned an unsuccessful response'
      );
    }
  }

  private async request(
    url: string,
    signal: AbortSignal | undefined,
    notFound: () => ScrapeError
  ): Promise<any> {
    // An already-aborted signal never fires its 'abort' listener, so check
    // explicitly both before and after the throttle wait.
    if (signal?.aborted) {
      throw new ScrapeError('Request aborted', 'ABORTED');
    }
    await this.throttle(signal);
    if (signal?.aborted) {
      throw new ScrapeError('Request aborted', 'ABORTED');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeout);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const fetchRequest = this.config.fetch ?? globalThis.fetch;
      const response = await fetchRequest(url, {
        headers: this.getRandomHeaders(),
        signal: controller.signal,
      });

      if (!response.ok) {
        const contentType = response.headers?.get('content-type') ?? '';
        const error =
          response.status === 404 && contentType.includes('text/html')
            ? new ScrapeError(
                'Instagram returned an HTML page for a JSON endpoint',
                'HTTP_ERROR',
                response.status
              )
            : this.statusToError(response.status, notFound);
        // Release the connection before a retry or returning an HTTP error.
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }

      try {
        const data: unknown = await response.json();
        if (signal?.aborted) {
          throw new ScrapeError('Request aborted', 'ABORTED');
        }
        if (controller.signal.aborted) {
          throw ScrapeError.timeout();
        }
        this.validateResponse(data);
        return data;
      } catch (error) {
        // Only a syntax error is a parse problem (HTML page, login wall,
        // format change) — not worth retrying. Aborts, timeouts and broken
        // streams during body reading keep their own classification below.
        if (error instanceof SyntaxError) {
          throw ScrapeError.parseError();
        }
        throw error;
      }
    } catch (error) {
      if (signal?.aborted) {
        throw new ScrapeError('Request aborted', 'ABORTED');
      }
      if (controller.signal.aborted) {
        throw ScrapeError.timeout();
      }
      if (error instanceof ScrapeError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        if (signal?.aborted) {
          throw new ScrapeError('Request aborted', 'ABORTED');
        }
        throw ScrapeError.timeout();
      }
      throw ScrapeError.networkError(
        error instanceof Error ? error.message : 'Unknown error'
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async requestWithRetry(
    url: string,
    signal: AbortSignal | undefined,
    notFound: () => ScrapeError
  ): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.request(url, signal, notFound);
      } catch (error) {
        const code = error instanceof ScrapeError ? error.code : undefined;
        if (
          attempt >= this.config.maxRetries ||
          !RETRIABLE.includes(code ?? '')
        ) {
          throw error;
        }
        await this.delay(signal);
      }
    }
  }

  private extractMedia(item: any): MediaItem[] {
    if (!isRecord(item)) {
      throw ScrapeError.parseError('invalid media object');
    }
    if (item.video_versions != null && !Array.isArray(item.video_versions)) {
      throw ScrapeError.parseError('invalid video versions');
    }
    const candidates = item.image_versions2?.candidates;
    if (candidates != null && !Array.isArray(candidates)) {
      throw ScrapeError.parseError('invalid image candidates');
    }
    const mediaItems: MediaItem[] = [];
    const video = item.video_versions?.[0];
    const image = candidates?.[0];
    if (video) {
      mediaItems.push({ ...video, type: 'video' });
    }
    if (image) {
      mediaItems.push({ ...image, type: video ? 'thumbnail' : 'image' });
    }
    for (const media of mediaItems) {
      validateMedia(media);
    }
    // Preserve only the documented fields from Instagram's media objects.
    return mediaItems.map(({ url, type, width, height }) => ({
      url,
      type,
      width: width ?? undefined,
      height: height ?? undefined,
    }));
  }

  private extractItemMedia(item: any): MediaItem[] {
    if (!isRecord(item)) {
      throw ScrapeError.parseError('invalid media object');
    }
    let mediaItems: MediaItem[];
    if (item.carousel_media != null) {
      if (
        !Array.isArray(item.carousel_media) ||
        item.carousel_media.length === 0
      ) {
        throw ScrapeError.parseError('invalid carousel media');
      }
      mediaItems = item.carousel_media.flatMap((media: unknown) => {
        const items = this.extractMedia(media);
        if (items.length === 0)
          throw ScrapeError.parseError('missing carousel media');
        return items;
      });
    } else {
      mediaItems = this.extractMedia(item);
    }
    if (
      mediaItems.length === 0 &&
      !nonEmptyString(item.display_url) &&
      !nonEmptyString(item.video_url)
    ) {
      throw ScrapeError.parseError('missing media');
    }
    return mediaItems;
  }

  private async fetchPostItem(
    mediaId: string,
    signal?: AbortSignal
  ): Promise<any> {
    const data = await this.requestWithRetry(
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      signal,
      () =>
        new ScrapeError(`Post '${mediaId}' not found`, 'POST_NOT_FOUND', 404)
    );
    if (!Array.isArray(data.items)) {
      throw ScrapeError.parseError('expected a media items array');
    }
    const item = data.items[0];
    if (item === undefined) return null;
    if (!isRecord(item)) {
      throw ScrapeError.parseError('expected a media object');
    }
    return item;
  }

  // Try the numeric media id first,
  // fall back to the shortcode once — drop the fallback after a live check
  // confirms which identifier Instagram actually accepts here.
  private async fetchPostItemWithFallback(
    mediaId: string,
    fallback: string | null,
    signal?: AbortSignal
  ): Promise<any> {
    try {
      return await this.fetchPostItem(mediaId, signal);
    } catch (error) {
      if (
        fallback &&
        fallback !== mediaId &&
        ScrapeError.isScrapeError(error) &&
        error.code === 'POST_NOT_FOUND'
      ) {
        return this.fetchPostItem(fallback, signal);
      }
      throw error;
    }
  }

  private buildPost(post: any, mediaItems: MediaItem[]): InstagramPost {
    if (!isRecord(post)) {
      throw ScrapeError.parseError('expected a post object');
    }
    if (post.is_video != null && typeof post.is_video !== 'boolean') {
      throw ScrapeError.parseError('invalid video flag');
    }
    if (post.video_versions != null && !Array.isArray(post.video_versions)) {
      throw ScrapeError.parseError('invalid video versions');
    }
    const isVideo =
      post.is_video === true || (post.video_versions?.length ?? 0) > 0;
    const shortcode = post.code || post.shortcode;
    const sidecarChildren = post.edge_sidecar_to_children?.edges;
    if (sidecarChildren != null && !Array.isArray(sidecarChildren)) {
      throw ScrapeError.parseError('invalid carousel entries');
    }

    // Classify from the post's structural fields, not from how many media
    // items enrichment happened to return.
    let mediaType: 'image' | 'video' | 'carousel' = 'image';
    if (isVideo) {
      mediaType = 'video';
    } else if (
      post.__typename === 'GraphSidecar' ||
      sidecarChildren?.length ||
      post.carousel_media ||
      mediaItems.length > 1
    ) {
      mediaType = 'carousel';
    }

    // Enrichment failed or was skipped: fall back to the media the profile
    // feed response already carries.
    if (mediaItems.length === 0) {
      // 'video' only when there is an actual video URL — a video post whose
      // feed data carries just display_url gets its cover as a thumbnail,
      // never a fake video_url.
      const feedItem = (node: any): MediaItem => {
        if (node.is_video != null && typeof node.is_video !== 'boolean') {
          throw ScrapeError.parseError('invalid video flag');
        }
        return {
          url: node.video_url || node.display_url,
          type: node.video_url
            ? 'video'
            : node.is_video === true
              ? 'thumbnail'
              : 'image',
          width: node.dimensions?.width ?? undefined,
          height: node.dimensions?.height ?? undefined,
        };
      };

      if (sidecarChildren?.length) {
        mediaItems = sidecarChildren.map((edge: any) => {
          if (!isRecord(edge) || !isRecord(edge.node)) {
            throw ScrapeError.parseError('invalid carousel entry');
          }
          return feedItem(edge.node);
        });
      } else if (post.video_url || post.display_url) {
        mediaItems = [feedItem(post)];
      }
    }

    const processedPost: InstagramPost = {
      id: normalizedId(post.id),
      shortcode,
      timestamp: post.taken_at_timestamp ?? post.taken_at,
      display_url:
        post.display_url || post.image_versions2?.candidates?.[0]?.url,
      caption:
        post.edge_media_to_caption?.edges?.[0]?.node?.text ||
        post.caption?.text ||
        '',
      likes: post.edge_liked_by?.count ?? post.like_count,
      comments: post.edge_media_to_comment?.count ?? post.comment_count,
      is_video: isVideo,
      url: `https://www.instagram.com/p/${shortcode}/`,
      media_type: mediaType,
      media_items: mediaItems,
    };

    if (mediaType === 'video' && mediaItems.length > 0) {
      const videoItem = mediaItems.find((item) => item.type === 'video');
      const thumbnailItem = mediaItems.find(
        (item) => item.type === 'thumbnail'
      );

      if (videoItem) {
        processedPost.video_url = videoItem.url;
      }
      if (thumbnailItem) {
        processedPost.thumbnail_url = thumbnailItem.url;
      }
    }

    if (
      !nonEmptyString(processedPost.shortcode) ||
      !/^[A-Za-z0-9_-]+$/.test(processedPost.shortcode) ||
      !nonEmptyString(processedPost.display_url) ||
      !validNumber(processedPost.timestamp) ||
      !validNumber(processedPost.likes) ||
      !validNumber(processedPost.comments) ||
      typeof processedPost.caption !== 'string'
    ) {
      throw ScrapeError.parseError('invalid post fields');
    }
    for (const media of processedPost.media_items) validateMedia(media);
    return processedPost;
  }

  private async processPost(
    post: any,
    signal: AbortSignal | undefined,
    warnings: ScrapeWarning[]
  ): Promise<InstagramPost> {
    let mediaItems: MediaItem[] = [];
    try {
      const item = await this.fetchPostItemWithFallback(
        post.id || post.code || post.shortcode,
        post.code || post.shortcode || null,
        signal
      );
      if (!item) {
        throw new ScrapeError('Post media not found', 'POST_NOT_FOUND', 404);
      }
      mediaItems = this.extractItemMedia(item);
    } catch (error) {
      if (
        ScrapeError.isScrapeError(error) &&
        ['ABORTED', 'RATE_LIMITED', 'ACCESS_DENIED', 'AUTH_REQUIRED'].includes(
          error.code ?? ''
        )
      ) {
        // Being blocked mid-run must stop the collection, not be hidden.
        throw error;
      }
      const failure = this.failure(error);
      warnings.push({
        postId: normalizedId(post.id),
        shortcode: post.code || post.shortcode,
        code: failure.code ?? 'UNKNOWN_ERROR',
        message: failure.error,
        statusCode: failure.statusCode,
      });
    }
    return this.buildPost(post, mediaItems);
  }

  private failure(error: unknown): BaseFailure {
    if (error instanceof ScrapeError) {
      return {
        success: false,
        error: error.message,
        code: error.code,
        statusCode: error.statusCode,
      };
    }
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
      code: 'UNKNOWN_ERROR',
    };
  }

  private async fetchProfileData(
    username: string,
    signal?: AbortSignal
  ): Promise<any> {
    const data = await this.requestWithRetry(
      `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
      signal,
      () => ScrapeError.profileNotFound(username)
    );

    if (!isRecord(data.data)) {
      throw ScrapeError.parseError('expected profile data');
    }
    if (data.data.user === null) {
      throw ScrapeError.profileNotFound(username);
    }
    if (!isRecord(data.data.user) || !nonEmptyString(data.data.user.username)) {
      throw ScrapeError.parseError('expected a profile with username and id');
    }
    const user = data.data.user;
    normalizedId(user.id);
    for (const key of [
      'full_name',
      'biography',
      'external_url',
      'profile_pic_url_hd',
      'profile_pic_url',
      'category_name',
    ]) {
      if (user[key] != null && typeof user[key] !== 'string') {
        throw ScrapeError.parseError(`invalid profile field ${key}`);
      }
    }
    for (const key of ['is_private', 'is_verified', 'is_business_account']) {
      if (user[key] != null && typeof user[key] !== 'boolean') {
        throw ScrapeError.parseError(`invalid profile field ${key}`);
      }
    }
    return user;
  }

  public async getProfile(
    username: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<ProfileResponse> {
    try {
      if (!username) {
        return { success: false, error: 'Username is required' };
      }

      await this.delay(options.signal);
      const user = await this.fetchProfileData(username, options.signal);

      if (
        !validNumber(user.edge_followed_by?.count) ||
        !validNumber(user.edge_follow?.count) ||
        !validNumber(user.edge_owner_to_timeline_media?.count)
      ) {
        throw ScrapeError.parseError('missing or invalid profile counters');
      }
      const profile: InstagramProfile = {
        id: normalizedId(user.id),
        username: user.username,
        full_name: user.full_name || '',
        biography: user.biography || '',
        external_url: user.external_url || null,
        profile_pic_url: user.profile_pic_url_hd || user.profile_pic_url || '',
        followers: user.edge_followed_by?.count ?? 0,
        following: user.edge_follow?.count ?? 0,
        posts_count: user.edge_owner_to_timeline_media?.count ?? 0,
        is_private: Boolean(user.is_private),
        is_verified: Boolean(user.is_verified),
        is_business_account: Boolean(user.is_business_account),
        category: user.category_name || null,
      };

      return {
        success: true,
        profile,
        scraped_at: new Date().toISOString(),
      };
    } catch (error) {
      return this.failure(error);
    }
  }

  public async getPost(
    postUrlOrShortcode: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<PostResponse> {
    try {
      const shortcode = extractShortcode(postUrlOrShortcode);
      if (!shortcode) {
        return { success: false, error: 'Post URL or shortcode is required' };
      }

      await this.delay(options.signal);
      const item = await this.fetchPostItemWithFallback(
        shortcodeToMediaId(shortcode) ?? shortcode,
        shortcode,
        options.signal
      );
      if (!item) {
        throw new ScrapeError(
          `Post '${shortcode}' not found`,
          'POST_NOT_FOUND',
          404
        );
      }

      return {
        success: true,
        post: this.buildPost(item, this.extractItemMedia(item)),
        scraped_at: new Date().toISOString(),
      };
    } catch (error) {
      return this.failure(error);
    }
  }

  public async getPosts(
    username: string,
    limit: number = 20,
    options: GetPostsOptions = {}
  ): Promise<ScraperResponse> {
    const processedPosts: InstagramPost[] = [];
    const warnings: ScrapeWarning[] = [];

    try {
      if (!username) {
        return { success: false, error: 'Username is required' };
      }
      if (!Number.isInteger(limit) || limit < 1) {
        return { success: false, error: 'limit must be a positive integer' };
      }

      await this.delay(options.signal);
      const user = await this.fetchProfileData(username, options.signal);

      const edges = user.edge_owner_to_timeline_media?.edges;
      if (!Array.isArray(edges)) {
        throw ScrapeError.parseError('expected a profile feed');
      }
      const selected = edges.slice(0, limit);

      for (const edge of selected) {
        if (!isRecord(edge) || !isRecord(edge.node)) {
          throw ScrapeError.parseError('invalid feed entry');
        }
        const post = edge.node;
        if (options.signal?.aborted) {
          throw new ScrapeError('Request aborted', 'ABORTED');
        }
        // Validate the feed post before requesting optional details.
        const feedPost = this.buildPost(post, []);
        let processedPost = feedPost;
        if (options.includeMediaDetails !== false) {
          await this.delay(options.signal);
          processedPost = await this.processPost(
            post,
            options.signal,
            warnings
          );
        }
        processedPosts.push(processedPost);
        options.onProgress?.({
          fetched: processedPosts.length,
          total: selected.length,
          currentPost: processedPost,
        });
      }

      // A caller aborting inside the last onProgress still gets ABORTED.
      if (options.signal?.aborted) {
        throw new ScrapeError('Request aborted', 'ABORTED');
      }

      return {
        success: true,
        username,
        posts: processedPosts,
        ...(warnings.length ? { warnings } : {}),
        scraped_at: new Date().toISOString(),
      };
    } catch (error) {
      // Return whatever was collected before the failure alongside the error.
      return {
        ...this.failure(error),
        username,
        posts: processedPosts,
        ...(warnings.length ? { warnings } : {}),
      };
    }
  }

  public async saveToJson(
    data: ScraperResponse | ProfileResponse | PostResponse,
    filename: string = 'posts.json'
  ): Promise<boolean> {
    try {
      await fs.writeFile(filename, JSON.stringify(data, null, 2), 'utf-8');
      return true;
    } catch (error) {
      console.error('Error saving JSON:', error);
      return false;
    }
  }
}

interface BaseFailure {
  success: false;
  error: string;
  code?: string;
  statusCode?: number;
}
