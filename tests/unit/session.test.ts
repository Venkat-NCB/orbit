import { describe, expect, test } from 'vitest';
import { STARTING } from '../../src/engine/engine.ts';
import { unitPosition } from '../../src/engine/dots.ts';
import { measure } from '../../src/engine/measure.ts';
import { parseRaw } from '../../src/lab/csv.ts';
import { replay } from '../../src/lab/replay.ts';
import { createSession, type Session, type SessionDeps } from '../../src/page/session.ts';
import { failedText, markText } from '../../src/page/words.ts';
import type { ModelStatus } from '../../src/sources/eyeModel.ts';
import type { CameraProblem } from '../../src/sources/camera.ts';
import type { FacePoints } from '../../src/sources/eyeSignal.ts';
import { liveSignal } from '../../src/sources/synthetic.ts';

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

function shutEyes(): FacePoints {
  const shut = face(0, 0);
  for (const i of [159, 145, 386, 374]) shut.points[i] = { ...shut.points[i], y: 200 / 480 };
  return shut;
}

/** A session with a hand-driven clock, camera and eye model. The engine, tasks and signal code are the real ones. */
function setUp(over: Partial<SessionDeps> = {}, syntheticMs = FRAME_MS) {
  let now = 1000;
  let hidden = false;
  const timers = new Set<{ ms: number; next: number; call: () => void }>();
  const cam = {
    onFrame: null as ((video: HTMLVideoElement, t: number, arrived?: number) => unknown) | null,
    onProblem: null as ((p: CameraProblem) => void) | null,
    pictures: true,
    stops: 0,
    opened: 0,
    refuse: null as CameraProblem | null,
  };
  /** Every picture taken, with whether it was closed again. */
  const taken: { closed: boolean }[] = [];
  const eyes = {
    onStatus: null as ((s: ModelStatus) => void) | null,
    /** What the model sees at a time. */
    look: (_t: number): FacePoints[] | null | Promise<FacePoints[] | null> => [face(0, 0)],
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
    every(asked, call) {
      const ms = asked === FRAME_MS ? syntheticMs : asked;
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
      cam.onFrame = (video, t, arrived = 1) => onFrame(video, t, arrived);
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
        async read(picture, t) {
          const answer = await eyes.look(t);
          picture.close();
          return answer;
        },
        moveToMainPage: () => (eyes.moved += 1),
        stop: () => (eyes.stops += 1),
        bytesDownloaded: () => ({ transferred: 1, stored: 2 }),
      };
    },
    async takeFrame() {
      const mine = { closed: false };
      taken.push(mine);
      return { width: 640, height: 480, close: () => (mine.closed = true) } as unknown as ImageBitmap;
    },
    seed: () => 7,
    idFor: (name) => `test ${name}`,
    ...over,
  });
  const close = session.open();

  function tick(ms: number) {
    now += ms;
    for (const timer of [...timers]) {
      while (timers.has(timer) && timer.next <= now) {
        timer.next += timer.ms;
        timer.call();
      }
    }
  }

  /** Lets time pass, one camera picture at a time. */
  async function pass(ms: number, until: () => boolean = () => false) {
    for (const end = now + ms; now < end && !until(); ) {
      tick(FRAME_MS);
      if (cam.pictures && !hidden) await cam.onFrame?.({} as HTMLVideoElement, now);
    }
  }

  return {
    session,
    cam,
    eyes,
    taken,
    close,
    tick,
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
      expect(run.info.answersPerSecond).toBeCloseTo(1000 / FRAME_MS, 0);
      if (input === 'camera') expect(run.info.picturesPerSecond).toBeCloseTo(1000 / FRAME_MS, 0);
      else expect(run.info.picturesPerSecond).toBeNull();

      const { tasks: [recording] } = parseRaw(s.session.exportRaw());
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
    const { tasks: [recording] } = parseRaw(s.session.exportRaw());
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
    ['the computer slept, and the next picture comes first', 'stood-still', async (s) => {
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

      const { tasks: [recording] } = parseRaw(s.session.exportRaw());
      const marks = recording.events.slice(-2);
      expect(marks).toEqual([{ t: marks[0].t, mark: 'interrupted' }, { t: marks[0].t, targets: [] }]);
      expect(replay(recording, recording.info.config).rows.map((row) => row.outcome)).toEqual(['correct', 'interrupted']);

      await s.pass(3000);
      expect(at(s.session).runs).toHaveLength(1);
    });
  }
});

describe('a page that stood still', () => {
  test('for three seconds has not lost its camera, whether a picture or the check comes first', async () => {
    for (const first of ['picture', 'check']) {
      const s = setUp();
      await inTask(s);
      if (first === 'picture') {
        s.jump(3000);
        await s.cam.onFrame!({} as HTMLVideoElement, s.now());
      } else {
        s.tick(3000);
      }
      await s.pass(500);
      expect(at(s.session), first).toMatchObject({ camera: 'on', step: 'running', interrupted: null });
    }
  });

  test('has still lost its camera if no picture comes for two seconds of its own time', async () => {
    const s = setUp();
    await inTask(s);
    s.cam.pictures = false;
    s.tick(3000);
    await s.pass(1500);
    expect(at(s.session).camera).toBe('on');
    await s.pass(1000);
    expect(at(s.session)).toMatchObject({ camera: 'lost', interrupted: 'camera-lost' });
  });

  test('gives a camera its full time over the first picture', async () => {
    const s = setUp();
    s.cam.pictures = false;
    await s.session.turnOn();
    await s.pass(1000);
    s.tick(9000);
    await s.pass(6000);
    expect(at(s.session).camera).toBe('on');
    await s.pass(2000);
    expect(at(s.session).camera).toBe('lost');
  });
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

describe('what a failed measurement leaves behind', () => {
  const failedOnce = async (s: Setup) => {
    s.session.startMeasure();
    await s.pass(20_000, () => !at(s.session).measuring);
    expect(at(s.session).measureFailed).not.toBeNull();
  };

  test('is its readings and its reason, which the export holds and measuring again repeats', async () => {
    const s = setUp();
    await cameraReady(s);
    await failedOnce(s);
    const follow = obedient(s);
    // The same eyes, before a camera that sends its picture mirrored.
    s.eyes.look = (t) => {
      const [{ points, ...rest }] = follow(t);
      const away = points[468].x - (points[33].x + points[133].x) / 2;
      return [{ ...rest, points: points.map((p, i) => (i === 468 || i === 473 ? { ...p, x: p.x - 2 * away } : p)) }];
    };
    await failedOnce(s);
    s.eyes.look = () => [];
    await failedOnce(s);

    const { tasks, failedMeasurements } = parseRaw(s.session.exportRaw());
    expect(tasks).toEqual([]);
    expect(failedMeasurements).toEqual(at(s.session).failedMeasurements);
    expect(failedMeasurements.map(({ failed }) => failed)).toEqual(['eyes-not-travelling', 'mirrored-picture', 'too-few-readings']);
    for (const { info, path, rest, follow, failed, ratio, agreement } of failedMeasurements) {
      expect(info).toMatchObject({ source: 'eyes', path: 'worker', lapMs: 3000, radiusPx: 120 });
      expect(info.picturesPerSecond).toBeCloseTo(1000 / FRAME_MS, 0);
      expect(path.lapMs).toBe(3000);
      expect([rest.length, follow.length]).toEqual([expect.closeTo(61, -1), expect.closeTo(182, -1)]);
      expect(measure(rest, follow, path, STARTING.smoothing)).toEqual({ failed, ratio, agreement });
    }
    expect(new Set(failedMeasurements.map(({ info }) => info.runId)).size).toBe(3);
  });

  test('is asked about before the page is left, until the raw numbers are exported', async () => {
    const s = setUp();
    await cameraReady(s);
    expect(s.session.hasUnexported()).toBe(false);
    await failedOnce(s);
    expect(s.session.hasUnexported()).toBe(true);
    s.eyes.look = obedient(s);
    s.session.startMeasure();
    await s.pass(20_000, () => !at(s.session).measuring);
    expect(at(s.session).measured).not.toBeNull();
    s.session.startTask();
    await s.pass(3000);
    s.session.pause();
    // The CSV has no place for a failed measurement, and the raw numbers do not stand in for the CSV.
    s.session.exportCsv();
    expect(s.session.hasUnexported()).toBe(true);
    const { tasks, failedMeasurements } = parseRaw(s.session.exportRaw());
    expect([tasks.length, failedMeasurements.length]).toEqual([1, 1]);
    expect(s.session.hasUnexported()).toBe(false);
  });

  test('is nothing if it was stopped before its end', async () => {
    const s = setUp();
    await cameraReady(s);
    s.session.startMeasure();
    await s.pass(4000);
    s.session.pause();
    expect(at(s.session)).toMatchObject({ measureFailed: 'stopped', failedMeasurements: [] });
    expect(s.session.hasUnexported()).toBe(false);
  });

  test('says nothing of light when the page stood still while the eyes rested', async () => {
    const s = setUp();
    await cameraReady(s);
    s.eyes.look = obedient(s);
    s.session.startMeasure();
    await s.pass(1700);
    s.jump(1800);
    await s.pass(20_000, () => !at(s.session).measuring);
    const { failedMeasurements: [{ failed, info }] } = at(s.session);
    expect(failed).toBe('too-few-readings');
    expect(info.picturesPerSecond).toBeGreaterThan(25);
    expect(failedText(failed, info)).not.toMatch(/light|computer/);
  });

  test('does not name the light alone when the model on the page itself held up the pictures', async () => {
    const s = setUp();
    await s.session.turnOn();
    s.eyes.onStatus!({ kind: 'ready', path: 'main page' });
    s.eyes.look = obedient(s);
    let pictures = 0;
    const deliver = s.cam.onFrame!;
    s.cam.onFrame = (video, t) => (pictures++ % 5 ? undefined : deliver(video, t));
    await s.pass(1500);
    await failedOnce(s);
    const { failedMeasurements: [{ failed, info }] } = at(s.session);
    expect(info).toMatchObject({ path: 'main page' });
    expect(failedText(failed, info)).toMatch(/or closing other programs/);
  });

  test('says synthetic when the eyes were made up', async () => {
    // Made-up eyes that give two readings a second.
    const s = setUp({ input: 'synthetic' }, 500);
    await s.session.turnOn();
    await failedOnce(s);
    const { failedMeasurements: [failed] } = parseRaw(s.session.exportRaw());
    expect(failed).toMatchObject({ failed: 'too-few-readings', info: { source: 'synthetic', path: 'none', picturesPerSecond: null } });
  });
});

describe('eyes that arrive late', () => {
  /** Made-up eyes that rest on the page's buttons until something else is wanted, and come to it `lateMs` later. */
  function comeLate(s: Setup, lateMs: number) {
    const signal = liveSignal({ delayMs: 120, noise: 0.05, seed: 5, lateMs });
    s.eyes.look = (t) => {
      const { measuring, task } = at(s.session);
      const named = task?.targets.find(({ id }) => id === task.view.named);
      const { x, y } = signal(t, measuring ? measuring.target : (named ?? 'away'));
      return [face(0.05 * x, 0.05 * y)];
    };
  }

  test('a second after each thing appears are measured as well as prompt ones, and press the right dots', async () => {
    const ratios: number[] = [];
    for (const lateMs of [0, 1000]) {
      const s = setUp();
      comeLate(s, lateMs);
      await cameraReady(s);
      s.session.startMeasure();
      await s.pass(20_000, () => !at(s.session).measuring);
      expect(at(s.session).measureFailed).toBeNull();
      ratios.push(at(s.session).measured!.result.ratio);
      s.session.startTask();
      await s.pass(130_000, done(s));
      expect(at(s.session).runs[0].summary).toMatchObject({ correct: 10, wrong: 0, missed: 0 });
    }
    expect(Math.abs(ratios[1] / ratios[0] - 1)).toBeLessThan(0.2);
  });

  test('the way to the mark is timed from the click, also when the first picture is older than that', async () => {
    const s = setUp();
    await cameraReady(s);
    s.cam.pictures = false;
    await s.pass(1500);
    s.eyes.look = obedient(s);
    const clicked = s.now();
    s.session.startMeasure();
    await s.cam.onFrame!({} as HTMLVideoElement, clicked - 1000);
    s.cam.pictures = true;
    await s.pass(20_000, () => !at(s.session).measuring);
    expect(at(s.session).measured!.rest[0].t).toBeGreaterThanOrEqual(clicked + 1500);
  });

  test('neither the way to the mark nor the wait on the still dot is recorded', async () => {
    const s = setUp();
    await cameraReady(s);
    const clicked = s.now();
    s.session.startMeasure();
    await s.pass(20_000, () => at(s.session).measuring?.phase === 'settle');
    const settling = s.now();
    await s.pass(20_000, () => !at(s.session).measuring);
    // These eyes never moved, so the measurement fails: they follow now.
    comeLate(s, 0);
    s.session.startMeasure();
    const again = s.now();
    await s.pass(20_000, () => !at(s.session).measuring);
    const { rest, follow, path } = at(s.session).measured!;
    expect(rest[0].t - again).toBeGreaterThanOrEqual(1500);
    expect(rest[0].t - again).toBeLessThan(1600);
    expect(rest.at(-1)!.t - rest[0].t).toBeGreaterThan(1900);
    expect(rest.at(-1)!.t - rest[0].t).toBeLessThanOrEqual(2000);
    expect(settling - clicked).toBeGreaterThanOrEqual(3500);
    expect(path.startTime - rest.at(-1)!.t).toBeGreaterThanOrEqual(1500);
    expect(follow[0].t).toBeGreaterThanOrEqual(path.startTime);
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
  expect(s.session.live.get()).toMatchObject({ still: true, status: 'I can’t see your face. Paused.' });
  s.eyes.look = obedient(s);
  await s.pass(100);
  expect(s.session.live.get().still).toBe(false);
  expect(at(s.session).task!.targets).toBe(targets);
});

test('when readings stall, the rings empty until they return', async () => {
  const s = setUp();
  await inTask(s);
  s.eyes.look = () => null;
  await s.pass(1500);
  expect(s.session.live.get()).toMatchObject({ still: true, evidence: {}, status: 'Getting the eye reader ready.' });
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
  expect(at(s.session)).toMatchObject({ picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 30, faces: 1 });
  s.eyes.look = () => [];
  await s.pass(3000);
  expect(at(s.session)).toMatchObject({ picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 0, faces: 0 });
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

describe('camera pictures', () => {
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  /** A camera and a model that each keep their own time. Answers come `takesMs` after the picture is handed over. */
  async function run(s: Setup, ms: number, { everyMs = 33, takesMs = 40, arrived = 1 } = {}) {
    const asked: number[] = [];
    const answers: { at: number; give(): void }[] = [];
    s.eyes.look = (t) => {
      asked.push(t);
      return new Promise((resolve) => answers.push({ at: s.now() + takesMs, give: () => resolve([face(0, 0)]) }));
    };
    for (let i = 1; i <= ms; i++) {
      s.tick(1);
      if (answers[0]?.at <= s.now()) answers.shift()!.give();
      if (i % everyMs === 0) void s.cam.onFrame?.({} as HTMLVideoElement, s.now(), arrived);
      await settled();
    }
    return asked;
  }

  test('a model a little slower than the camera reads without waiting for the next picture', async () => {
    const s = setUp();
    await cameraReady(s);
    const asked = await run(s, 4000);
    expect(at(s.session).picturesPerSecond).toBeGreaterThanOrEqual(29);
    expect(at(s.session).readingsPerSecond).toBeGreaterThanOrEqual(24);
    for (const [i, t] of asked.entries()) if (i) expect(t).toBeGreaterThan(asked[i - 1]);
    // No more than one with the model and one waiting.
    expect(s.taken.filter(({ closed }) => !closed).length).toBeLessThanOrEqual(2);
  });

  test('pictures the page was too busy to look at still count as pictures', async () => {
    const s = setUp();
    await cameraReady(s);
    await run(s, 4000, { everyMs: 100, takesMs: 1, arrived: 3 });
    expect(at(s.session).picturesPerSecond).toBeGreaterThanOrEqual(28);
    expect(at(s.session).answersPerSecond).toBeLessThan(12);
  });

  const ends: [string, (s: Setup) => unknown][] = [
    ['the camera is stopped', (s) => s.session.stopCamera()],
    ['the camera ends', (s) => s.cam.onProblem!('ended')],
    ['the visitor pauses', (s) => s.session.pause()],
    ['a task is interrupted', (s) => s.session.resized({ width: 1200, height: 768 })],
    ['the tab is hidden', (s) => s.hide(true)],
    ['the eye reader restarts itself', (s) => s.eyes.onStatus!({ kind: 'restarting' })],
    ['the eye reader is started again', (s) => s.session.restartModel()],
    ['the page closes', (s) => s.close()],
  ];
  for (const [when, end] of ends) {
    test(`none is left open, or read, once ${when}`, async () => {
      let hold = false;
      let hand = () => {};
      const ready = setUp({
        async takeFrame() {
          const mine = { closed: false };
          ready.taken.push(mine);
          if (hold) await new Promise<void>((resolve) => (hand = resolve));
          return { width: 640, height: 480, close: () => (mine.closed = true) } as unknown as ImageBitmap;
        },
      });
      await inTask(ready);
      const asked: number[] = [];
      let answer = () => {};
      ready.eyes.look = (t) => {
        asked.push(t);
        return new Promise((resolve) => (answer = () => resolve([face(0, 0)])));
      };
      const picture = async () => {
        ready.tick(FRAME_MS);
        void ready.cam.onFrame!({} as HTMLVideoElement, ready.now());
        await settled();
      };
      await picture();
      await picture();
      await picture();
      hold = true;
      await picture();
      // With the model, replaced, waiting, and still being taken.
      expect(ready.taken.slice(-4).map(({ closed }) => closed)).toEqual([false, true, false, false]);
      end(ready);
      expect(ready.taken.slice(-4).map(({ closed }) => closed)).toEqual([false, true, true, false]);
      hand();
      answer();
      await settled();
      expect(ready.taken.every(({ closed }) => closed)).toBe(true);
      expect(asked).toHaveLength(1);
    });
  }

  test('one that is ready only after a newer one is closed, not read', async () => {
    const hands: (() => void)[] = [];
    let slow = false;
    const s = setUp({
      async takeFrame() {
        const mine = { closed: false };
        s.taken.push(mine);
        if (slow) await new Promise<void>((resolve) => hands.push(resolve));
        return { width: 640, height: 480, close: () => (mine.closed = true) } as unknown as ImageBitmap;
      },
    });
    await cameraReady(s);
    slow = true;
    const asked: number[] = [];
    s.eyes.look = (t) => (asked.push(t), [face(0, 0)]);
    const [first, second] = [s.now() + 10, s.now() + 20];
    void s.cam.onFrame!({} as HTMLVideoElement, first);
    void s.cam.onFrame!({} as HTMLVideoElement, second);
    hands[1]();
    await settled();
    hands[0]();
    await settled();
    expect(asked).toEqual([second]);
    expect(s.taken.every(({ closed }) => closed)).toBe(true);
  });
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
  expect(parseRaw(s.session.exportRaw()).tasks[0].info).toMatchObject({ comfort: 4, note: 'glasses, "thin"' });
  expect(at(s.session).unexported).toBe(true);
  expect(s.session.exportCsv()).toContain('"glasses, ""thin"""');
  expect(at(s.session).unexported).toBe(false);
  s.session.rate(0, 5);
  expect(at(s.session).unexported).toBe(true);
});

describe('how long the eyes were seen', () => {
  /** The export's own numbers, checked against a replay of it. */
  function seenIn(s: Setup) {
    const [run] = at(s.session).runs;
    const { tasks: [recording] } = parseRaw(s.session.exportRaw());
    const again = replay(recording, recording.info.config);
    expect(again.seen).toEqual({ share: run.info.eyesSeen, lostPrompts: run.info.faceLostPrompts, readEnough: run.summary.readEnough });
    return run;
  }

  for (const kind of ['press', 'read'] as const) {
    test(`a ${kind} task with no face at all cannot be judged`, async () => {
      const s = setUp();
      await measured(s);
      s.eyes.look = () => [];
      s.session.choose({ kind });
      s.session.startTask();
      await s.pass(130_000, done(s));
      const run = seenIn(s);
      expect(run.info).toMatchObject({ eyesSeen: 0, readingsPerSecond: 0 });
      expect(run.info.faceLostPrompts).toEqual(kind === 'press' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [0]);
      expect(run.summary).toMatchObject({ passes: null, seenEnough: false });
    });

    test(`a ${kind} task with a face for part of the time gives that part`, async () => {
      const s = setUp();
      await measured(s);
      let liveMs = 0;
      const follow = obedient(s);
      s.eyes.look = (t) => {
        const task = at(s.session).task;
        if (!task) return [face(0, 0)];
        const into = t - task.targets[0].startTime;
        liveMs = into;
        if (kind === 'read') return into > 60_000 ? [] : [face(0, 0)];
        // In the third prompt the face comes back after 4 seconds.
        return task.view.prompt === 3 && into > 0 && into < 4000 ? [] : follow(t);
      };
      s.session.choose({ kind });
      s.session.startTask();
      await s.pass(130_000, done(s));
      expect(liveMs).toBeGreaterThan(0);
      const run = seenIn(s);
      if (kind === 'read') {
        expect(run.info.eyesSeen).toBeCloseTo(0.5, 2);
        expect(run.info.faceLostPrompts).toEqual([0]);
      } else {
        const times = run.rows.map((row) => row.timeMs!);
        const total = times.reduce((sum, t) => sum + t, 0);
        expect(run.info.eyesSeen).toBeCloseTo((total - 4000) / total, 1);
        expect(run.info.faceLostPrompts).toEqual([3]);
      }
      expect(run.summary.passes).toBe(run.info.eyesSeen! >= 0.8 ? true : null);
    });
  }

  test('readings that stall do not count as sight, however good the ones that came', async () => {
    const s = setUp();
    await measured(s);
    s.session.choose({ kind: 'look' });
    // Readings come for one second in every two.
    s.eyes.look = (t) => (t % 2000 < 1000 ? [face(0, 0)] : null);
    s.session.startTask();
    await s.pass(70_000, done(s));
    // After each gap, one reading speaks for a quarter of a second.
    expect(seenIn(s).info.eyesSeen).toBeCloseTo(0.62, 1);
  });

  test('a computer too slow for any press is named, and the run is not held to the mark, live or replayed', async () => {
    const s = setUp();
    await measured(s);
    // The camera keeps its pace, and the model answers every fifth picture: about 6 a second.
    let pictures = 0;
    const follow = obedient(s);
    s.eyes.look = (t) => (pictures++ % 5 ? null : follow(t));
    const said = new Set<string>();
    s.session.live.subscribe(() => said.add(s.session.live.get().status));
    s.session.startTask();
    await s.pass(130_000, done(s));
    const run = seenIn(s);
    expect(run.info.eyesSeen).toBeGreaterThan(0.95);
    expect(run.summary).toMatchObject({ correct: 0, missed: 10, readEnough: false, passes: null });
    expect([...said].filter((line) => /light/.test(line))).toEqual([]);
    expect([...said]).toContain(
      'I can’t read your eyes often enough. This computer is busy. Closing other programs and plugging the laptop in may help.',
    );
    expect(markText(run)).toMatch(/cannot be judged\. This computer is busy/);
  });

  test('shut eyes are not seen', async () => {
    const s = setUp();
    await measured(s);
    s.session.choose({ kind: 'look' });
    s.eyes.look = () => [shutEyes()];
    s.session.startTask();
    await s.pass(70_000, done(s));
    expect(seenIn(s).info.eyesSeen).toBe(0);
  });
});

test('a stall that empties the live rings empties them in a replay too', async () => {
  const s = setUp();
  await measured(s);
  s.session.startTask();
  await s.pass(20_000, () => Object.values(s.session.live.get().evidence).some((level) => level > 0.6));
  // One picture is taken now, and its answer comes back 1.3 seconds later.
  const answer = obedient(s)(s.now() + 1);
  let answerIt = () => {};
  const usual = s.eyes.look;
  s.eyes.look = () => new Promise((resolve) => (answerIt = () => resolve(answer)));
  s.jump(1);
  const late = s.cam.onFrame!({} as HTMLVideoElement, s.now());
  await Promise.resolve();
  await s.pass(1300);
  expect(s.session.live.get()).toMatchObject({ evidence: {}, still: true });
  s.eyes.look = usual;
  answerIt();
  await late;
  await s.pass(130_000, done(s));
  const { tasks: [recording] } = parseRaw(s.session.exportRaw());
  expect(replay(recording, recording.info.config).rows).toEqual(at(s.session).runs[0].rows);
});

test('says that a button is on only when its press was counted', async () => {
  let missed = 0;
  // Following begins late, and a blink puts the press off: for one of these it comes just after the prompt has run out.
  for (let blinkMs = 0; blinkMs < 400; blinkMs += FRAME_MS) {
    const s = setUp();
    await measured(s);
    const follow = obedient(s);
    s.eyes.look = (t) => {
      const into = t - (at(s.session).task?.targets[0].startTime ?? Infinity);
      if (into < 7700) return [face(0, 0)];
      return into > 9300 && into <= 9300 + blinkMs ? [shutEyes()] : follow(t);
    };
    s.session.startTask();
    let on = false;
    s.session.live.subscribe(() => {
      const { pressed, status } = s.session.live.get();
      on ||= pressed !== null || / on\.$/.test(status);
    });
    await s.pass(20_000, () => at(s.session).task?.view.prompt === 2);
    await s.pass(1500);
    const [row] = at(s.session).task!.rows;
    if (row.outcome === 'missed') missed += 1;
    expect(on, `a blink of ${blinkMs} ms: ${row.outcome}`).toBe(row.outcome === 'correct');
  }
  expect(missed).toBeGreaterThan(0);
});

test('stopping while the permission question is open leaves Start working', async () => {
  const s = setUp({ openCamera: (_f, _p, signal) => new Promise((resolve) => signal!.addEventListener('abort', () => resolve(null))) });
  const asking = s.session.turnOn();
  expect(at(s.session).camera).toBe('asking');
  s.session.stopCamera();
  await asking;
  expect(at(s.session)).toMatchObject({ step: 'start', camera: 'off', model: null });
  void s.session.turnOn();
  expect(at(s.session).camera).toBe('asking');
});
