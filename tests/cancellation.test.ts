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

  const stopPropagationOnAbort = () => {
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) =>
      event.stopImmediatePropagation()
    );
    return controller;
  };

  // Node's timers/promises resists stopImmediatePropagation only on some
  // runtimes (e.g. 18.19, 20.11, 22; not 18.13 or 20.3). Probe the runtime and
  // require the scraper to cancel at least as promptly as the platform allows.
  const runtimeResists = async () => {
    const { setTimeout: sleep } = jest.requireActual('node:timers/promises');
    const controller = stopPropagationOnAbort();
    const started = Date.now();
    setTimeout(() => controller.abort(), 10);
    await sleep(300, undefined, { signal: controller.signal }).catch(() => {});
    return Date.now() - started < 200;
  };

  it('cancels promptly even when an earlier abort listener stops propagation', async () => {
    const resists = await runtimeResists();
    const controller = stopPropagationOnAbort();
    const scraper = new InstagramScraper({
      minDelay: 300,
      maxDelay: 300,
      fetch: fetchFn,
    });
    const started = Date.now();
    const pending = scraper.getProfile('testuser', {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    expect(await pending).toMatchObject({ success: false, code: 'ABORTED' });
    expect(fetchFn).not.toHaveBeenCalled();
    if (resists) {
      expect(Date.now() - started).toBeLessThan(200);
    }
  });
});
