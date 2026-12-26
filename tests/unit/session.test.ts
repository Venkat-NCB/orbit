import { describe, expect, test } from 'vitest';
import { STARTING } from '../../src/engine/engine.ts';
import { unitPosition } from '../../src/engine/dots.ts';
import { parseRaw } from '../../src/lab/csv.ts';
import { replay } from '../../src/lab/replay.ts';
import { createSession, type Session, type SessionDeps } from '../../src/page/session.ts';
import type { ModelStatus } from '../../src/sources/eyeModel.ts';
import type { CameraProblem } from '../../src/sources/camera.ts';
import type { FacePoints } from '../../src/sources/eyeSignal.ts';

const WINDOW = { width: 1366, height: 768 };
const FRAME_MS = 33;

/** A face whose eyes read as (x, y), in eye widths. */
function face(x: number, y: number): FacePoints {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  const put = (i: number, px: number, py: number) => (points[i] = { x: px / 640, y: py / 480 });
  for (const [left, right, iris, top, bottom, from] of [[33, 133, 468, 159, 145, 200], [362, 263, 473, 386, 374, 380]]) {
    put(left, from, 200);
    put(right, from + 60, 200);
    put(iris, from + 60 * (0.5 - x), 200 + 60 * y);
    put(top, from + 30, 190);
    put(bottom, from + 30, 210);
  }
  return { points, look: {}, matrix: [] };
}

/** A session with a hand-driven clock, camera and eye model. The engine, tasks and signal code are the real ones. */
function setUp(over: Partial<SessionDeps> = {}) {
  let now = 1000;
  let hidden = false;
  const timers = new Set<{ ms: number; next: number; call: () => void }>();
  const cam = {
    onFrame: null as ((video: HTMLVideoElement, t: number) => unknown) | null,
    onProblem: null as ((p: CameraProblem) => void) | null,
    pictures: true,
    stops: 0,
    opened: 0,
    refuse: null as CameraProblem | null,
  };
  const eyes = {
    onStatus: null as ((s: ModelStatus) => void) | null,
    /** What the model sees at a time. */
    look: (_t: number): FacePoints[] | null => [face(0, 0)],
    stops: 0,
    starts: 0,
    moved: 0,
  };
  const session = createSession({
    input: 'camera',
    fast: false,
    window: WINDOW,
    build: 'test',
    browser: 'a test',
    now: () => now,
    every(ms, call) {
      const timer = { ms, next: now + ms, call };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    hidden: () => hidden,
    async openCamera(onFrame, onProblem, signal) {
      if (cam.refuse) {
        onProblem(cam.refuse);
        return null;
      }
      cam.opened += 1;
      cam.onFrame = onFrame;
      cam.onProblem = onProblem;
      let stopped = false;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        cam.stops += 1;
        cam.onFrame = null;
      };
      signal?.addEventListener('abort', stop);
      return { video: {} as HTMLVideoElement, stop };
    },
    startEyeModel(onStatus) {
      eyes.starts += 1;
      eyes.onStatus = onStatus;
      onStatus({ kind: 'loading', share: 0 });
      return {
        read: async (_picture, t) => eyes.look(t),
        moveToMainPage: () => (eyes.moved += 1),
        stop: () => (eyes.stops += 1),
        bytesDownloaded: () => ({ transferred: 1, stored: 2 }),
      };
    },
    takeFrame: async () => ({ width: 640, height: 480, close() {} }) as ImageBitmap,
    seed: () => 7,
    runId: (n) => `run-${n}`,
    ...over,
  });
  session.open();

  /** Lets time pass, one camera picture at a time. */
  async function pass(ms: number, until: () => boolean = () => false) {
    for (const end = now + ms; now < end && !until(); ) {
      now += FRAME_MS;
      for (const timer of [...timers]) {
        while (timers.has(timer) && timer.next <= now) {
          timer.next += timer.ms;
          timer.call();
        }
      }
      if (cam.pictures && !hidden) await cam.onFrame?.({} as HTMLVideoElement, now);
    }
  }

  return {
    session,
    cam,
    eyes,
    pass,
    now: () => now,
    jump: (ms: number) => (now += ms),
    hide(next: boolean) {
      hidden = next;
      if (next) session.tabHidden();
      else session.tabShown();
    },
  };
}

type Setup = ReturnType<typeof setUp>;
const at = (session: Session) => session.state.get();

/** Eyes that follow whatever dot the page wants followed, unless told to do otherwise. */
const obedient = ({ session }: Setup) => (t: number) => {
  const { measuring, task } = at(session);
  const target = measuring?.phase !== 'still' && measuring?.target
    ? measuring.target
    : task?.targets.find(({ id }) => id === task.view.named);
  const wobble = 0.002 * Math.sin(t * 12.9898);
  if (!target) return [face(wobble, wobble)];
  const dot = unitPosition(target, t - 120);
  return [face(0.05 * dot.x + wobble, 0.05 * dot.y - wobble)];
};

async function cameraReady(s: Setup) {
  await s.session.turnOn();
  s.eyes.onStatus!({ kind: 'ready', path: 'worker' });
  await s.pass(1500);
}

async function measured(s: Setup) {
  await cameraReady(s);
  s.eyes.look = obedient(s);
  s.session.startMeasure();
  await s.pass(12_000, () => !at(s.session).measuring);
  expect(at(s.session).measureFailed).toBeNull();
  expect(at(s.session).measured).not.toBeNull();
}

/** Runs into the middle of the second prompt. */
async function inTask(s: Setup) {
  await measured(s);
  s.session.startTask();
  await s.pass(20_000, () => at(s.session).task?.view.prompt === 2);
  await s.pass(2500);
  expect(at(s.session).step).toBe('running');
}

const done = (s: Setup) => () => at(s.session).step === 'results';

describe('a whole run', () => {
  for (const input of ['synthetic', 'camera'] as const) {
    test(`with ${input} input gives ten correct prompts that a replay of the export repeats`, async () => {
      const s = setUp({ input });
      if (input === 'camera') await measured(s);
      else {
        await s.session.turnOn();
        s.session.startMeasure();
        await s.pass(12_000, () => !at(s.session).measuring);
      }
      s.session.choose({ lapMs: 3000 });
      s.session.startTask();
      await s.pass(130_000, done(s));

      const [run] = at(s.session).runs;
      expect(run.summary).toMatchObject({ correct: 10, wrong: 0, missed: 0, interrupted: false, passes: true });
      expect(run.info).toMatchObject({
        source: input === 'camera' ? 'eyes' : 'synthetic',
        path: input === 'camera' ? 'worker' : 'none',
        lapMs: 3000,
        radiusPx: 120,
        dots: 4,
      });
      expect(run.info.readingsPerSecond).toBeCloseTo(1000 / FRAME_MS, 0);

      const [recording] = parseRaw(s.session.exportRaw());
      const again = replay(recording, recording.info.config);
      expect(again.cutShort).toEqual([]);
      expect(again.rows).toEqual(run.rows);
      expect(recording.events.at(-1)).toEqual({ t: recording.readings.at(-1)!.t, targets: [] });
      expect(recording.events.filter((e) => 'targets' in e)).toHaveLength(11);
    });
  }

  test('counts wrong and missed prompts as a replay does', async () => {
    const s = setUp();
    await measured(s);
    const follow = obedient(s);
    s.eyes.look = (t) => {
      const task = at(s.session).task;
      if (task?.view.prompt === 1) return [face(0, 0)];
      if (task?.view.prompt !== 2) return follow(t);
      const dot = unitPosition(task.targets.find(({ id }) => id !== task.view.named)!, t - 120);
      return [face(0.05 * dot.x, 0.05 * dot.y)];
    };
    s.session.startTask();
    await s.pass(130_000, done(s));
    const [run] = at(s.session).runs;
    expect(run.summary).toMatchObject({ correct: 8, wrong: 1, missed: 1, passes: false });
    const [recording] = parseRaw(s.session.exportRaw());
    expect(replay(recording, recording.info.config).rows).toEqual(run.rows);
  });

  test('scales the fill and drain times to the lap before the engine and the record get them', async () => {
    const s = setUp({ input: 'synthetic' });
    await s.session.turnOn();
    s.session.choose({ lapMs: 6000, dots: 6 });
    s.session.startMeasure();
    await s.pass(12_000, () => !at(s.session).measuring);
    s.session.startTask();
    await s.pass(130_000, done(s));
    const [{ info, summary }] = at(s.session).runs;
    expect(info.config).toEqual({ ...STARTING, windowShareOfLap: 1 / 2, fillMs: 2000, drainMs: 2000 });
    expect(summary.correct).toBe(10);
  });

  test('says who it is following, and that a button is on', async () => {
    const s = setUp({ input: 'synthetic' });
    await s.session.turnOn();
    s.session.startMeasure();
    await s.pass(12_000, () => !at(s.session).measuring);
    const said: string[] = [];
    s.session.live.subscribe(() => {
      const { status } = s.session.live.get();
      if (status && status !== said.at(-1)) said.push(status);
    });
    s.session.startTask();
    await s.pass(8000, () => at(s.session).task?.view.prompt === 2);
    const name = at(s.session).task!.plan.prompts[0];
    expect(said[0]).toBe('Ready. Follow a dot to press its button.');
    expect(said).toContain(`Following ${name}. Ring 50% full.`);
    // The message before it may still be in its first second.
    await s.pass(1000);
    expect(said.at(-1)).toBe(`${name} on.`);
    await s.pass(500);
    expect(s.session.live.get().status).toBe(`${name} on.`);
  });
});

describe('a task that is interrupted', () => {
  const cuts: [string, string, (s: Setup) => void | Promise<void>][] = [
    ['the tab is hidden', 'hidden', async (s) => {
      s.hide(true);
      s.jump(60_000);
      s.hide(false);
      await s.pass(500);
    }],
    ['the camera ends', 'camera-lost', (s) => s.cam.onProblem!('ended')],
    ['pictures stop arriving', 'camera-lost', async (s) => {
      s.cam.pictures = false;
      await s.pass(2500);
    }],
    ['the computer slept, and the next picture comes first', 'camera-lost', async (s) => {
      s.jump(60_000);
      await s.cam.onFrame!({} as HTMLVideoElement, s.now());
    }],
    ['the camera is stopped', 'camera-off', (s) => s.session.stopCamera()],
    ['the visitor pauses', 'paused', (s) => s.session.pause()],
    ['the window changes size', 'resized', (s) => s.session.resized({ width: 1200, height: 768 })],
    ['the eye reader restarts', 'eye-reader', (s) => s.eyes.onStatus!({ kind: 'restarting' })],
    ['the visitor opens Credits', 'left', (s) => s.session.leave()],
  ];
  for (const [when, reason, cut] of cuts) {
    test(`because ${when} is kept as interrupted, never as missed`, async () => {
      const s = setUp();
      await inTask(s);
      await cut(s);
      const { step, runs, interrupted, task } = at(s.session);
      expect(step).toBe('results');
      expect(task).toBeNull();
      expect(interrupted).toBe(reason);
      expect(runs).toHaveLength(1);
      expect(runs[0].rows.map((row) => row.outcome)).toEqual(['correct', 'interrupted']);
      expect(runs[0].summary).toMatchObject({ missed: 0, interrupted: true, passes: null });
      expect(s.session.live.get().status).toMatch(/^Task interrupted/);

      const [recording] = parseRaw(s.session.exportRaw());
      const marks = recording.events.slice(-2);
      expect(marks).toEqual([{ t: marks[0].t, mark: 'interrupted' }, { t: marks[0].t, targets: [] }]);
      expect(replay(recording, recording.info.config).rows.map((row) => row.outcome)).toEqual(['correct', 'interrupted']);

      await s.pass(3000);
      expect(at(s.session).runs).toHaveLength(1);
    });
  }
});

test('stopping the camera ends camera and model, and keeps the measurement for the next start', async () => {
  const s = setUp();
  await measured(s);
  s.session.stopCamera();
  expect([s.cam.stops, s.eyes.stops]).toEqual([1, 1]);
  expect(at(s.session)).toMatchObject({ camera: 'off', video: null, model: null });
  expect(s.session.live.get().status).toBe('Camera off.');
  expect(s.session.canStart()).toBe(false);
  await cameraReady(s);
  expect(s.eyes.starts).toBe(2);
  expect(s.session.canStart()).toBe(true);
});

test('a camera problem is shown on the start step, and a silent one is said to be slow', async () => {
  const s = setUp();
  s.cam.refuse = 'refused';
  await s.session.turnOn();
  expect(at(s.session)).toMatchObject({ step: 'start', camera: 'off', problem: 'refused' });

  const silent = setUp({ openCamera: () => new Promise(() => {}) });
  void silent.session.turnOn();
  await silent.pass(4000);
  expect(at(silent.session)).toMatchObject({ camera: 'asking', slowAnswer: false });
  await silent.pass(1500);
  expect(at(silent.session)).toMatchObject({ camera: 'asking', slowAnswer: true });
});

test('a new lap time or orbit size asks for a new measurement, and other choices do not', async () => {
  const s = setUp();
  await measured(s);
  s.session.choose({ dots: 2, ring: 'label', light: 'poor', halfLap: true });
  expect(s.session.canStart()).toBe(true);
  for (const change of [{ lapMs: 4500 }, { size: 'small' as const }]) {
    const before = at(s.session).settings;
    s.session.choose(change);
    expect(s.session.needsMeasure()).toBe(true);
    s.session.startTask();
    expect(at(s.session).task).toBeNull();
    s.session.choose(before);
    expect(s.session.needsMeasure()).toBe(false);
  }
});

test('six dots select the half-lap window, and going back selects a third', () => {
  const { session } = setUp();
  session.choose({ dots: 6 });
  expect(at(session).settings.halfLap).toBe(true);
  session.choose({ dots: 4 });
  expect(at(session).settings.halfLap).toBe(false);
});

describe('a measurement that fails', () => {
  test('for want of a face says so, and can be repeated', async () => {
    const s = setUp();
    await cameraReady(s);
    s.eyes.look = () => [];
    s.session.startMeasure();
    await s.pass(12_000, () => !at(s.session).measuring);
    expect(at(s.session)).toMatchObject({ measured: null, measureFailed: 'too-few-readings' });
    s.eyes.look = obedient(s);
    s.session.startMeasure();
    await s.pass(12_000, () => !at(s.session).measuring);
    expect(at(s.session).measured!.result.ratio).toBeGreaterThan(5);
  });

  test('because the eyes stay still says so', async () => {
    const s = setUp();
    await cameraReady(s);
    s.session.startMeasure();
    await s.pass(12_000, () => !at(s.session).measuring);
    expect(at(s.session)).toMatchObject({ measured: null, measureFailed: 'eyes-not-travelling' });
  });

  test('because the tab was hidden stops, with nothing left running', async () => {
    const s = setUp();
    await cameraReady(s);
    s.session.startMeasure();
    await s.pass(4000);
    s.hide(true);
    expect(at(s.session)).toMatchObject({ measuring: null, measureFailed: 'stopped', measured: null });
  });
});

describe('the tasks in which every press is accidental', () => {
  test('end by themselves with no press from resting eyes', async () => {
    const s = setUp();
    await measured(s);
    s.eyes.look = () => [face(0, 0)];
    s.session.choose({ kind: 'read' });
    s.session.startTask();
    await s.pass(130_000, done(s));
    const [run] = at(s.session).runs;
    expect(run.rows).toEqual([]);
    expect(run.summary).toMatchObject({ accidental: 0, passes: true });
    const { readings, events } = run.recording;
    expect(readings.at(-1)!.t - events[0].t).toBeGreaterThan(122_000);
  });

  test('count a press without giving the dots a new start', async () => {
    const s = setUp();
    await measured(s);
    s.session.choose({ kind: 'look' });
    s.session.startTask();
    // The obedient eyes follow the named label's dot, which is the wrong thing to do here.
    await s.pass(20_000);
    const { task } = at(s.session);
    expect(task!.rows.map((row) => row.outcome)).toContain('accidental');
    expect(task!.targets[0].startTime).toBeLessThan(s.now() - 15_000);
    await s.pass(60_000, done(s));
    const recording = at(s.session).runs[0].recording;
    expect(recording.events.filter((e) => 'targets' in e)).toHaveLength(2);
  });
});

test('dots stand still while the face is lost, and the same targets carry on', async () => {
  const s = setUp();
  await inTask(s);
  const { targets } = at(s.session).task!;
  s.eyes.look = () => [];
  await s.pass(1500);
  expect(s.session.live.get()).toMatchObject({ faceLost: true, status: 'I can’t see your face. Paused.' });
  s.eyes.look = obedient(s);
  await s.pass(100);
  expect(s.session.live.get().faceLost).toBe(false);
  expect(at(s.session).task!.targets).toBe(targets);
});

test('when readings stall, the rings empty until they return', async () => {
  const s = setUp();
  await inTask(s);
  s.eyes.look = () => null;
  await s.pass(1500);
  expect(s.session.live.get()).toMatchObject({ evidence: {}, status: 'Getting the eye reader ready.' });
  s.eyes.look = obedient(s);
  await s.pass(130_000, done(s));
  expect(at(s.session).runs[0].summary.interrupted).toBe(false);
});

test('a press by hand is noticed and never counted', async () => {
  const s = setUp();
  await inTask(s);
  const { rows } = at(s.session).task!;
  s.session.pressedByHand();
  expect(at(s.session).task).toMatchObject({ byHand: true, rows });
  expect(at(s.session).task!.view.prompt).toBe(2);
});

describe('the watchdog', () => {
  test('moves the model once when the picture shows and no face is found for 8 seconds', async () => {
    const s = setUp();
    s.eyes.look = () => [];
    await cameraReady(s);
    await s.pass(5500);
    expect(s.eyes.moved).toBe(0);
    await s.pass(1500);
    expect(s.eyes.moved).toBe(1);
    await s.pass(20_000);
    expect(s.eyes.moved).toBe(1);
  });

  test('stays quiet when a face was seen, and outside the Position step', async () => {
    const s = setUp();
    await cameraReady(s);
    await s.pass(20_000);
    expect(s.eyes.moved).toBe(0);
    s.eyes.look = () => [];
    s.session.goTo('tasks');
    await s.pass(20_000);
    expect(s.eyes.moved).toBe(0);
  });
});

test('counts readings a second and faces, from usable readings only', async () => {
  const s = setUp();
  await cameraReady(s);
  await s.pass(3000);
  expect(at(s.session)).toMatchObject({ readingsPerSecond: 30, faces: 1 });
  s.eyes.look = () => [];
  await s.pass(3000);
  expect(at(s.session)).toMatchObject({ readingsPerSecond: 0, faces: 0 });
});

test('a pause reads nothing until it is over', async () => {
  const s = setUp();
  await cameraReady(s);
  let asked = 0;
  s.eyes.look = () => ((asked += 1), [face(0, 0)]);
  s.session.pause();
  expect(s.session.live.get().status).toBe('Paused. The camera is on but I am not reading it.');
  await s.pass(3000);
  expect(asked).toBe(0);
  expect(at(s.session).camera).toBe('on');
  s.session.resume();
  await s.pass(500);
  expect(asked).toBeGreaterThan(10);
});

test('the page is not redrawn for each reading of a task', async () => {
  const s = setUp();
  await inTask(s);
  let changes = 0;
  s.session.state.subscribe(() => (changes += 1));
  s.eyes.look = () => [face(0, 0)];
  await s.pass(3000);
  expect(changes).toBe(0);
});

test('scores are worked out for the panel only when it is wanted, four times a second at most', async () => {
  const s = setUp();
  await inTask(s);
  expect(s.session.live.get().scores).toBeNull();
  s.session.wantScores(true);
  const seen = new Set<unknown>();
  s.session.live.subscribe(() => seen.add(s.session.live.get().scores));
  await s.pass(1000);
  expect(seen.size).toBeGreaterThan(1);
  expect(seen.size).toBeLessThan(7);
});

test('comfort and note go into both exports, and only the results export settles the leaving question', async () => {
  const s = setUp();
  await inTask(s);
  s.session.stopCamera();
  s.session.rate(0, 4);
  s.session.note(0, 'glasses, "thin"');
  expect(at(s.session).unexported).toBe(true);
  expect(parseRaw(s.session.exportRaw())[0].info).toMatchObject({ comfort: 4, note: 'glasses, "thin"' });
  expect(at(s.session).unexported).toBe(true);
  expect(s.session.exportCsv()).toContain('"glasses, ""thin"""');
  expect(at(s.session).unexported).toBe(false);
  s.session.rate(0, 5);
  expect(at(s.session).unexported).toBe(true);
});
