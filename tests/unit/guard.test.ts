import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGuard } from '../../src/sources/guard.ts';

const BLOCKED = 'Orbit blocked a request to another address';

/** A stand-in for a worker at /orbit/assets/, whose request functions only record what reached them. */
function guardedScope() {
  const reached = vi.fn();
  class FakeXhr {
    open(method: string, url: string | URL) {
      reached(method, String(url));
    }
  }
  class FakeSocket {
    constructor(url: string | URL) {
      reached(String(url));
    }
  }
  const scope = {
    location: new URL('https://orbit.test/orbit/assets/eyeWorker.js'),
    Request,
    fetch: (input: RequestInfo | URL) => reached(input),
    XMLHttpRequest: FakeXhr,
    WebSocket: FakeSocket,
    EventSource: class extends FakeSocket {},
    importScripts: (...urls: string[]) => reached(...urls),
  } as unknown as typeof globalThis & { importScripts(...urls: string[]): void };
  installGuard(scope, '/orbit/');
  return { scope, reached };
}

type Scope = ReturnType<typeof guardedScope>['scope'];
const callers: [string, (scope: Scope, url: string) => unknown][] = [
  ['fetch', (scope, url) => scope.fetch(url)],
  ['fetch with a URL object', (scope, url) => scope.fetch(new URL(url, scope.location.href))],
  ['XMLHttpRequest', (scope, url) => new scope.XMLHttpRequest().open('GET', url)],
  ['WebSocket', (scope, url) => new scope.WebSocket(url)],
  ['EventSource', (scope, url) => new scope.EventSource(url)],
  ['importScripts', (scope, url) => scope.importScripts(url)],
];

const refused = [
  'https://example.com/x',
  'https://example.com/orbit/x',
  '//example.com/x',
  'wss://example.com',
  'https://orbit.test/other/x',
  'https://orbit.test/orbit',
  'http://orbit.test/orbit/x',
  '/x',
  '../../x',
  '/orbit/../x',
  'blob:https://orbit.test/1234',
  'blob:https://example.com/1234',
  'data:text/javascript,1',
];

describe.each(callers)('the guard around %s', (_, call) => {
  // The refusals are on purpose here.
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it.each(refused)('refuses %s', (url) => {
    const { scope, reached } = guardedScope();
    expect(() => call(scope, url)).toThrow(BLOCKED);
    expect(reached).not.toHaveBeenCalled();
  });

  it.each(['https://orbit.test/orbit/x', '/orbit/x', 'x.js', '../models/x'])('lets %s through', (url) => {
    const { scope, reached } = guardedScope();
    call(scope, url);
    expect(reached).toHaveBeenCalledOnce();
  });
});

describe('the guard', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the address of a Request object', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { scope, reached } = guardedScope();
    expect(() => scope.fetch(new Request('https://example.com/x'))).toThrow(BLOCKED);
    expect(reached).not.toHaveBeenCalled();
    const own = new Request('https://orbit.test/orbit/x');
    scope.fetch(own);
    expect(reached).toHaveBeenCalledWith(own);
  });

  it('checks every address given to importScripts', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { scope, reached } = guardedScope();
    expect(() => scope.importScripts('/orbit/a.js', 'https://example.com/b.js')).toThrow(BLOCKED);
    expect(reached).not.toHaveBeenCalled();
  });

  it('names the refused address on the console, once', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { scope } = guardedScope();
    scope.fetch('/orbit/x');
    expect(said).not.toHaveBeenCalled();
    expect(() => scope.fetch('//example.com/x')).toThrow(BLOCKED);
    expect(said.mock.calls).toEqual([[`${BLOCKED}: https://example.com/x`]]);
    said.mockRestore();
  });

  it('installs where a function is missing', () => {
    const scope = { location: new URL('https://orbit.test/orbit/') } as unknown as typeof globalThis;
    expect(() => installGuard(scope, '/orbit/')).not.toThrow();
    expect(scope).not.toHaveProperty('WebSocket');
  });
});
