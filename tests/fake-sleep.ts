// Jest fake timers do not patch node:timers/promises, so route the scraper's
// abortable sleep through the global (fakeable) setTimeout in tests.
export const fakeSleep = (
  ms: number,
  value?: unknown,
  options: { signal?: AbortSignal } = {}
) =>
  new Promise((resolve, reject) => {
    const { signal } = options;
    const abort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve(value);
    }, ms);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
  });
