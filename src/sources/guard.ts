type WorkerLike = typeof globalThis & { importScripts?: (...urls: string[]) => void };

/** Makes every request function in a worker refuse addresses outside `allowedPrefix` on its own origin. */
export function installGuard(target: typeof globalThis, allowedPrefix: string): void {
  const scope: WorkerLike = target;
  const { origin, href } = scope.location;

  function check(address: string | URL): void {
    const url = new URL(address, href);
    // A blob: address has the page's origin, but its path never starts with the prefix.
    if (url.origin !== origin || !url.pathname.startsWith(allowedPrefix)) {
      throw new Error('Orbit blocked a request to another address');
    }
  }

  const { fetch, XMLHttpRequest, WebSocket, EventSource, importScripts } = scope;

  if (fetch) {
    scope.fetch = (input, init) => {
      check(input instanceof scope.Request ? input.url : input);
      return fetch.call(scope, input, init);
    };
  }
  if (XMLHttpRequest) {
    scope.XMLHttpRequest = class extends XMLHttpRequest {
      override open(method: string, url: string | URL, ...rest: unknown[]): void {
        check(url);
        Reflect.apply(super.open, this, [method, url, ...rest]);
      }
    };
  }
  if (WebSocket) {
    scope.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        check(url);
        super(url, protocols);
      }
    };
  }
  if (EventSource) {
    scope.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        check(url);
        super(url, init);
      }
    };
  }
  if (importScripts) {
    scope.importScripts = (...urls) => {
      urls.forEach(check);
      importScripts.apply(scope, urls);
    };
  }
}
