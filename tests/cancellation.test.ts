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

  // ponytail: Node's timers/promises resists stopImmediatePropagation only on
  // newer runtimes (verified on 18.19+, absent on 18.13). Older 18.x behaves
  // like the previous plain-listener delay, so the guarantee is skipped there.
  const [major, minor] = process.versions.node.split('.').map(Number);
  const resistsStopPropagation = major > 18 || (major === 18 && minor >= 19);

  (resistsStopPropagation ? it : it.skip)(
    'cancels even when an earlier abort listener stops propagation',
    async () => {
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
    }
  );
});
