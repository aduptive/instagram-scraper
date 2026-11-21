import { createServer, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { InstagramScraper } from '../src';
import type { FetchFunction } from '../src';

const nativeFetch = globalThis.fetch;

// Exercise native fetch streams through the public transport extension point.
describe('Native HTTP transport', () => {
  let server: Server;
  let endpoint: string;
  let response: ServerResponse | undefined;
  let receivedHeaders: boolean;

  beforeEach(async () => {
    receivedHeaders = false;
    response = undefined;
    server = createServer((_request, outgoing) => {
      response = outgoing;
      outgoing.writeHead(200, { 'Content-Type': 'application/json' });
      outgoing.write('{"data":');
      // Keep the JSON body open until the client times out or disconnects.
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    response?.destroy();
    server.closeAllConnections?.();
    if (!server.listening) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  function scraper(afterHeaders?: () => void) {
    const transport: FetchFunction = async (_input, init) => {
      const result = await nativeFetch(endpoint, init);
      receivedHeaders = true;
      afterHeaders?.();
      return result;
    };
    return new InstagramScraper({
      fetch: transport,
      minDelay: 0,
      maxDelay: 0,
      maxRetries: 1,
      timeout: 1000,
    });
  }

  it('times out while reading an unfinished native response body', async () => {
    const result = await scraper().getProfile('example');
    expect(receivedHeaders).toBe(true);
    expect(result).toMatchObject({ success: false, code: 'TIMEOUT' });
  });

  it('classifies a disconnected native response body as a network error', async () => {
    const result = await scraper(() => {
      setImmediate(() => response?.destroy());
    }).getProfile('example');
    expect(receivedHeaders).toBe(true);
    expect(result).toMatchObject({ success: false, code: 'NETWORK_ERROR' });
  });

  it('propagates caller cancellation to a native response body', async () => {
    const controller = new AbortController();
    const result = await scraper(() => {
      setImmediate(() => controller.abort());
    }).getProfile('example', { signal: controller.signal });
    expect(receivedHeaders).toBe(true);
    expect(result).toMatchObject({ success: false, code: 'ABORTED' });
  });
});
