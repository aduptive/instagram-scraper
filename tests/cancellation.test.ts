import { InstagramScraper } from '../src';

// Uses the real node:timers/promises (no fake-sleep mock) on purpose.
describe('cancellation with real timers', () => {
  const fetchFn = jest.fn();
  const slow = () =>
    new InstagramScraper({ minDelay: 60000, maxDelay: 60000, fetch: fetchFn });

  beforeEach(() => fetchFn.mockReset());

  it.each(['profile', 'post', 'posts'])(
    'cancels the initial %s delay',
    async (method) => {
      const scraper = slow();
      const controller = new AbortController();
      const options = { signal: controller.signal };
      const pending =
        method === 'profile'
          ? scraper.getProfile('testuser', options)
          : method === 'post'
            ? scraper.getPost('ABC123', options)
            : scraper.getPosts('testuser', 20, options);
      controller.abort();
      expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
      expect(fetchFn).not.toHaveBeenCalled();
    }
  );

  it('cancels even when an earlier abort listener stops propagation', async () => {
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) =>
      event.stopImmediatePropagation()
    );
    const pending = slow().getProfile('testuser', {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
