import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

test('the worker closes every picture, also one that arrives early or cannot be read', async () => {
  const said: { kind: string }[] = [];
  const scope = {
    location: { origin: 'http://localhost', href: 'http://localhost/orbit/worker.js' },
    postMessage: (message: { kind: string }) => said.push(message),
    onmessage: async (_event: { data: object }) => {},
  };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('OffscreenCanvas', class { getContext = () => ({ getExtension: () => null }); });
  let broken = false;
  vi.doMock('../../src/sources/faceModel.ts', () => ({
    createFaceModel: async () => ({
      detect() {
        if (broken) throw new Error('stand-in failure');
        return [];
      },
      close() {},
    }),
  }));
  await import('../../src/sources/eyeWorker.ts');
  let closed = 0;
  const frame = async (t: number) => scope.onmessage({ data: { kind: 'frame', frame: { close: () => (closed += 1) }, t } });
  await frame(1);
  await scope.onmessage({ data: { kind: 'load' } });
  await frame(2);
  broken = true;
  await frame(3);
  expect(said.map(({ kind }) => kind)).toEqual(['error', 'loaded', 'faces', 'error']);
  expect(closed).toBe(3);
});

test('a worker without WebGL 2 says so before it loads anything', async () => {
  const said: { kind: string }[] = [];
  const scope = {
    location: { origin: 'http://localhost', href: 'http://localhost/orbit/worker.js' },
    postMessage: (message: { kind: string }) => said.push(message),
    onmessage: async (_event: { data: object }) => {},
  };
  vi.resetModules();
  vi.stubGlobal('self', scope);
  let loaded = 0;
  vi.doMock('../../src/sources/faceModel.ts', () => ({ createFaceModel: async () => (loaded += 1) }));
  await import('../../src/sources/eyeWorker.ts');
  for (const canvas of [undefined, class { getContext = () => null; }]) {
    vi.stubGlobal('OffscreenCanvas', canvas);
    await scope.onmessage({ data: { kind: 'load' } });
  }
  expect(said).toEqual([{ kind: 'no-webgl2' }, { kind: 'no-webgl2' }]);
  expect(loaded).toBe(0);
});
