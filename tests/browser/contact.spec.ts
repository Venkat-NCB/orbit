// The running site contacts only its own address: every request Chromium makes goes through a proxy that writes it
// down and refuses all but Orbit's. WebRTC and name look-ups pass no proxy; the source scan covers those.
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { withFaceCamera } from './support.ts';

const SITE_PORT = 4175;
const SITE = `http://localhost:${SITE_PORT}/orbit/`;
const SESSION_MS = 62_000;

const listen = (server: Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
const close = (server: Server) => {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
};

/** A proxy that logs every request and passes on only those for the built site. */
async function recorder() {
  const log: string[] = [];
  const settings = { stripPolicy: false };
  const server = createServer((incoming, answer) => {
    const url = incoming.url!;
    log.push(`${incoming.method} ${url}`);
    if (!url.startsWith(SITE)) return void answer.writeHead(403).end();
    const { pathname, search } = new URL(url);
    const headers = { ...incoming.headers, ...(settings.stripPolicy && { 'accept-encoding': 'identity' }) };
    if (settings.stripPolicy) delete headers['if-none-match'];
    const onward = request({ port: SITE_PORT, method: incoming.method, path: pathname + search, headers }, (reply) => {
      if (!settings.stripPolicy || !reply.headers['content-type']?.startsWith('text/html')) {
        answer.writeHead(reply.statusCode!, reply.headers);
        return void reply.pipe(answer);
      }
      let html = '';
      reply.setEncoding('utf8').on('data', (part) => (html += part));
      reply.on('end', () => {
        const { 'content-length': _, ...rest } = reply.headers;
        answer.writeHead(reply.statusCode!, rest).end(html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
      });
    });
    onward.on('error', () => answer.destroy());
    incoming.pipe(onward);
  });
  const refuse = (kind: string) => (incoming: { url?: string }, socket: Socket | NodeJS.ReadWriteStream) => {
    log.push(`${kind} ${incoming.url}`);
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  };
  server.on('connect', refuse('CONNECT'));
  server.on('upgrade', refuse('UPGRADE'));
  const port = await listen(server);
  return { log, settings, port, close: () => close(server) };
}

/** Chromium with its own background traffic off, and nothing, not even localhost, going round the proxy. */
const launch = (proxyPort: number): Promise<Browser> =>
  chromium.launch({
    executablePath: process.env.ORBIT_CHROMIUM,
    args: [
      `--proxy-server=http://127.0.0.1:${proxyPort}`,
      '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-default-apps',
      '--no-first-run',
    ],
  });

/** What the worker's guard writes for each request it refuses. The library may swallow the error itself. */
const REFUSAL = 'Orbit blocked a request to another address';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function syntheticSession(page: Page) {
  await page.goto(`${SITE}?input=synthetic`);
  await button(page, 'Start with the synthetic signal').click();
  await button(page, 'Go on to measuring').click();
  await button(page, 'Start measuring').click();
  await button(page, 'Go on to the tasks').click({ timeout: 30_000 });
  await button(page, 'Start the task').click();
  await expect(page.getByRole('heading', { name: /correct/ })).toBeVisible({ timeout: 90_000 });
  await button(page, '4').click();
  for (const name of ['Export CSV', 'Export raw eye numbers']) {
    await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  }
  await page.getByRole('link', { name: 'Privacy' }).first().click();
  await page.getByRole('link', { name: 'Credits' }).first().click();
  const links = await page.locator('a[href*="/licences/"]').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
  expect(links).toHaveLength(4);
  await page.evaluate((links) => Promise.all(links.map(async (l) => (await fetch(l)).text())), links);
}

async function photoSession(page: Page, started: number) {
  await withFaceCamera(page, 'follower');
  await page.goto(SITE);
  await button(page, 'Start with my camera').click();
  await button(page, 'Go on to measuring').click({ timeout: 30_000 });
  await button(page, 'Start measuring').click();
  await button(page, 'Go on to the tasks').click({ timeout: 30_000 });
  await button(page, 'Start the task').click();
  await expect(page.getByText('Now press:')).toBeVisible();
  // One worker, here and at the end: the app has not fallen back to reading the eyes on the page.
  expect(page.workers()).toHaveLength(1);
  // The task must run to its end, which it does in this time only while the face is read.
  await expect(page.getByRole('heading', { name: /correct/ })).toBeVisible({ timeout: 90_000 });
  await page.waitForTimeout(Math.max(0, started + SESSION_MS - Date.now()));
  await expect(page.locator('.indicator')).toHaveText('Camera on');
  expect(page.workers()).toHaveLength(1);
  await button(page, 'Stop camera').click();
  await expect(page.locator('.indicator')).toHaveText('Camera off');
}

test.skip(({ browserName }) => browserName !== 'chromium', 'the recorder is verified in Chromium only');

test('synthetic signal and face photo: more than a minute of use contacts only Orbit', async () => {
  test.setTimeout(150_000);
  const proxy = await recorder();
  const browser = await launch(proxy.port);
  try {
    const violations: string[] = [];
    const seen: string[] = [];
    const open = async () => {
      const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      // The second record: what the test tool itself sees.
      context.on('request', (r) => seen.push(r.url()));
      const page = await context.newPage();
      page.on('websocket', (socket) => seen.push(socket.url()));
      page.on('pageerror', (error) => violations.push(String(error)));
      page.on('console', (m) => {
        if (/Content.Security.Policy/i.test(m.text()) || m.text().includes(REFUSAL)) violations.push(m.text());
      });
      return page;
    };
    const started = Date.now();
    await Promise.all([
      open().then(async (page) => {
        await syntheticSession(page);
        await page.waitForTimeout(Math.max(0, started + SESSION_MS - Date.now()));
      }),
      open().then((page) => photoSession(page, started)),
    ]);
    expect(Date.now() - started).toBeGreaterThan(60_000);
    expect(violations).toEqual([]);
    expect(proxy.log.filter((line) => !line.startsWith(`GET ${SITE}`))).toEqual([]);
    expect(seen.filter((url) => !url.startsWith(SITE) && !url.startsWith(`blob:${new URL(SITE).origin}`))).toEqual([]);
    // The log really does see localhost: the site's own requests are all in it, the worker's too.
    for (const part of [/\/orbit\/$/, /eyeWorker-.*\.js$/, /\.wasm$/, /face_landmarker\.task$/, /vision_wasm_module_internal\.js$/]) {
      expect(proxy.log.some((line) => part.test(line)), String(part)).toBe(true);
    }
  } finally {
    await browser.close();
    await proxy.close();
  }
});

test('the recorder sees an outside request from the page and from the worker, and nothing arrives', async () => {
  const arrived: string[] = [];
  const other = createServer((incoming, answer) => {
    arrived.push(incoming.url!);
    answer.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' }).end();
  });
  const otherHost = `127.0.0.1:${await listen(other)}`;
  const proxy = await recorder();
  const browser = await launch(proxy.port);
  const outside = () => proxy.log.filter((line) => !line.startsWith(`GET ${SITE}`));
  const tryFetch = (page: Page, url: string) =>
    page.evaluate((url) => fetch(url).then(() => 'answered', () => 'refused'), url);
  try {
    const page = await browser.newPage();
    // An empty page: whatever the browser asks for by itself would show here.
    await page.goto('about:blank');
    await page.waitForTimeout(1000);
    expect(proxy.log).toEqual([]);

    await withFaceCamera(page);
    await page.goto(SITE);
    await button(page, 'Start with my camera').click();
    await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
    const [worker] = page.workers();
    const said: string[] = [];
    page.on('console', (m) => said.push(m.text()));

    // With the policy and the guard in place, the requests never leave.
    expect(await tryFetch(page, `http://${otherHost}/from-page`)).toBe('refused');
    // The guard throws at once rather than returning a refused promise.
    const fromWorker = await worker.evaluate(async (url) => {
      try {
        await fetch(url);
        return 'sent';
      } catch (error) {
        return String(error);
      }
    }, `http://${otherHost}/from-worker`);
    expect(fromWorker).toContain(REFUSAL);
    // The session test hears a worker's refusals this way.
    await expect.poll(() => said).toContain(`${REFUSAL}: http://${otherHost}/from-worker`);
    expect(outside()).toEqual([]);

    // import() is beyond the guard, so it shows that the worker's requests reach the recorder.
    const imported = await worker.evaluate(
      (url) => import(url).then(() => 'loaded', () => 'refused'),
      `http://${otherHost}/from-worker.js`,
    );
    expect(imported).toBe('refused');
    expect(outside()).toEqual([`GET http://${otherHost}/from-worker.js`]);

    proxy.settings.stripPolicy = true;
    const bare = await browser.newPage();
    await bare.goto(`${SITE}?input=synthetic`);
    await expect(bare.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(0);
    expect(await tryFetch(bare, `http://${otherHost}/from-page`)).toBe('refused');
    expect(await tryFetch(bare, 'http://outside.invalid/from-page')).toBe('refused');
    await bare.evaluate(
      (url) => new Promise((resolve) => (new WebSocket(url).onerror = resolve)),
      `ws://${otherHost}/socket`,
    );
    expect(outside()).toEqual([
      `GET http://${otherHost}/from-worker.js`,
      `GET http://${otherHost}/from-page`,
      'GET http://outside.invalid/from-page',
      `CONNECT ${otherHost}`,
    ]);

    // Chromium opens a WebSocket with CONNECT. A client that sends the upgrade itself is logged too.
    await new Promise((resolve) => {
      const headers = { connection: 'Upgrade', upgrade: 'websocket' };
      request({ port: proxy.port, path: `http://${otherHost}/upgrade`, headers }).on('response', resolve).end();
    });
    expect(proxy.log.at(-1)).toBe(`UPGRADE http://${otherHost}/upgrade`);

    // Nothing arrived, though the second server was there to be reached.
    expect(arrived).toEqual([]);
    await fetch(`http://${otherHost}/direct`);
    expect(arrived).toEqual(['/direct']);
  } finally {
    await browser.close();
    await proxy.close();
    await close(other);
  }
});
