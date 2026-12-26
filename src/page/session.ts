import { layout } from '../engine/dots.ts';
import { createEngine, scaledForLap, STARTING } from '../engine/engine.ts';
import { measure, type MeasureFailure } from '../engine/measure.ts';
import type { EngineConfig, EngineOutput, Measurement, Path, Reading, Target } from '../engine/types.ts';
import {
  rawExport, resultsCsv,
  type FailedMeasurement, type Origin, type Rates, type Recording, type RunInfo,
} from '../lab/csv.ts';
import { eyesSeen } from '../lab/seen.ts';
import {
  ANSWER_MS, createTaskRun, LABELS, planTask, STILL_MS, summarise,
  type TaskKind, type TaskPlan, type TaskView, type TrialRow,
} from '../lab/trials.ts';
import type { Camera, CameraProblem, openCamera } from '../sources/camera.ts';
import type { EyeModel, ModelStatus, startEyeModel } from '../sources/eyeModel.ts';
import { toReading } from '../sources/eyeSignal.ts';
import { liveSignal, type Gaze } from '../sources/synthetic.ts';
import { fits, frame, placeDots, RADIUS, SIZES, type Box, type DotCount, type Size } from './geometry.ts';
import { createMeter, createRollingRate } from './rates.ts';
import {
  closest, createStatusHold, engineLine, frameLine, GETTING_READY, interruptedLine, pressedLine,
  type InterruptReason,
} from './statusLine.ts';
import { createStore } from './store.ts';

export interface SessionDeps {
  input: 'camera' | 'synthetic';
  /** Shorter steps, for synthetic input only. */
  fast: boolean;
  window: Box;
  build: string;
  browser: string;
  now(): number;
  every(ms: number, call: () => void): () => void;
  hidden(): boolean;
  openCamera: typeof openCamera;
  startEyeModel: typeof startEyeModel;
  takeFrame(video: HTMLVideoElement): Promise<ImageBitmap>;
  seed(): number;
  /** Makes a name for a recording, such as `run 1`, that no other page's recording has. */
  idFor(name: string): string;
}

export type Step = 'start' | 'position' | 'measure' | 'tasks' | 'running' | 'results';

export interface Settings {
  kind: TaskKind;
  dots: DotCount;
  lapMs: number;
  size: Size;
  ring: 'orbit' | 'label';
  light: 'good' | 'poor';
  halfLap: boolean;
}

export interface Measured {
  result: Measurement;
  rates: Rates;
  radius: number;
  path: Path;
  rest: Reading[];
  follow: Reading[];
}

export interface Run {
  info: RunInfo;
  plan: TaskPlan;
  rows: TrialRow[];
  summary: ReturnType<typeof summarise>;
  interrupted: InterruptReason | null;
  recording: Omit<Recording, 'info'>;
}

export interface TaskShown {
  plan: TaskPlan;
  radius: number;
  ring: 'orbit' | 'label';
  view: Pick<TaskView, 'phase' | 'named' | 'prompt'>;
  targets: Target[];
  rows: TrialRow[];
  /** The visitor pressed a dot by hand, which is not counted. */
  byHand: boolean;
}

export interface SessionState {
  step: Step;
  window: Box;
  camera: 'off' | 'asking' | 'on' | 'lost';
  problem: CameraProblem | null;
  /** The browser's camera question has gone unanswered for a while. */
  slowAnswer: boolean;
  video: HTMLVideoElement | null;
  model: ModelStatus | null;
  downloaded: { transferred: number; stored: number } | null;
  paused: boolean;
  picturesPerSecond: number | null;
  answersPerSecond: number | null;
  readingsPerSecond: number | null;
  faces: number | null;
  settings: Settings;
  measuring: { phase: 'still' | 'settle' | 'follow'; target: Target | null } | null;
  measured: Measured | null;
  measureFailed: MeasureFailure | 'stopped' | null;
  /** Every measurement that ran to its end and failed. */
  failedMeasurements: FailedMeasurement[];
  task: TaskShown | null;
  runs: Run[];
  /** Some run is not in a CSV, or has changed since. */
  unexported: boolean;
  /** Some failed measurement is not in a raw export, the only place for it. */
  failedUnexported: boolean;
  interrupted: InterruptReason | null;
}

/** What changes with the readings, kept apart so that the page itself does not redraw with them. */
export interface LiveState {
  status: string;
  evidence: Record<string, number>;
  pressed: string | null;
  closeCall: string[];
  /** The engine is not listening, so the dots are drawn standing still. */
  still: boolean;
  scores: ScoresShown | null;
}

export type ScoresShown = Pick<EngineOutput, 'state' | 'leader' | 'lead' | 'scores' | 'evidence' | 'readingsPerSecond'>;

/** `lead` is the time the eyes have to reach the still mark before anything is recorded. */
const FULL_LENGTH = { lead: 1500, rest: 2000, settle: 1500, follow: 6000, still: STILL_MS, idle: null };
const FAST = { lead: 500, rest: 1000, settle: 300, follow: 3500, still: 300, idle: 4000 };

const CHECK_MS = 250;
const SYNTHETIC_MS = 33;
/** No picture for this long means that the camera is lost. */
const PICTURE_MS = 2000;
/** A camera may take longer than that over its first picture. */
const FIRST_PICTURE_MS = 8000;
/** A page that stood still this long, as when the computer sleeps, has cost a prompt all of its answer time. */
const STOOD_STILL_MS = ANSWER_MS;
const SLOW_ANSWER_MS = 5000;
const STALLED_MS = 1000;
const NO_FACE_MS = 8000;
const SCORES_MS = 250;
/** Far enough off that a dot with this start time stands still. The browser needs a finite time. */
const NOT_YET_MS = 1e8;

const NO_LEVELS: Record<string, number> = {};
const NO_CLOSE_CALL: string[] = [];

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const sameLevels = (a: Record<string, number>, b: Record<string, number>) =>
  sameList(Object.keys(a), Object.keys(b)) && Object.keys(a).every((id) => a[id] === b[id]);

function ratesOf(readings: Reading[], pictures: Pictures, path: Rates['path']): Rates {
  const seconds = readings.length < 2 ? Infinity : (readings[readings.length - 1].t - readings[0].t) / 1000;
  const perSecond = (count: number) => Math.max(0, count - 1) / seconds;
  return {
    picturesPerSecond: pictures.rate(),
    answersPerSecond: perSecond(readings.length),
    readingsPerSecond: perSecond(readings.filter((r) => r.usable).length),
    path,
  };
}

type Pictures = ReturnType<typeof createMeter>;

/** A camera picture and when it was taken. */
interface Picture {
  bitmap: ImageBitmap;
  t: number;
}

interface Job {
  plan: TaskPlan;
  places: ReturnType<typeof placeDots> & object;
  measured: Measured;
  config: EngineConfig;
  engine: ReturnType<typeof createEngine>;
  ring: 'orbit' | 'label';
  light: 'good' | 'poor';
  /** Begins with the first reading after the task was chosen. */
  run: ReturnType<typeof createTaskRun> | null;
  readings: Reading[];
  pictures: Pictures;
  events: Recording['events'];
  targets: Target[];
  lastFollowed: string | null;
  /** Whether the still period follows a press, whose line then stays. */
  afterPress: boolean;
  stalled: boolean;
  scoresAt: number;
}

interface Measuring {
  target: Target;
  startedAt: number;
  /** When the recording of the resting eyes begins. */
  from: number | null;
  rest: Reading[];
  follow: Reading[];
  /** Those that came in the follow part. */
  pictures: Pictures;
}

/** Everything behind the page: the camera, the eye model, the engine, the tasks and the recordings. */
export function createSession(deps: SessionDeps) {
  const synthetic = deps.input === 'synthetic';
  const lengths = synthetic && deps.fast ? FAST : FULL_LENGTH;

  const state = createStore<SessionState>({
    step: 'start',
    window: deps.window,
    camera: 'off',
    problem: null,
    slowAnswer: false,
    video: null,
    model: null,
    downloaded: null,
    paused: false,
    picturesPerSecond: null,
    answersPerSecond: null,
    readingsPerSecond: null,
    faces: null,
    settings: fitted(
      { kind: 'press', dots: 4, lapMs: 3000, size: 'large', ring: 'orbit', light: 'good', halfLap: false },
      deps.window,
    ),
    measuring: null,
    measured: null,
    measureFailed: null,
    failedMeasurements: [],
    task: null,
    runs: [],
    unexported: false,
    failedUnexported: false,
    interrupted: null,
  });
  const live = createStore<LiveState>({
    status: '',
    evidence: NO_LEVELS,
    pressed: null,
    closeCall: NO_CLOSE_CALL,
    still: false,
    scores: null,
  });
  const hold = createStatusHold();

  /** Changes with every opening and closing of the camera, so that late answers can be told apart. */
  let opening = 0;
  let giveUp: AbortController | null = null;
  let askedAt = 0;
  let camera: Camera | null = null;
  let model: EyeModel | null = null;
  let modelMoved = false;
  let modelPath: RunInfo['path'] = 'none';
  let reading = false;
  /** The newest picture, taken while the model still had another one. */
  let waiting: Picture | null = null;
  let newest = -Infinity;
  /** Changes when the pictures so far are no longer wanted, so that one still being taken can be told. */
  let batch = 0;
  let lastPicture: number | null = null;
  /** When the regular check should next run. */
  let checkDue = Infinity;
  let lastReading = 0;
  let noFaceSince: number | null = null;
  const rolling = { pictures: createRollingRate(), answers: createRollingRate(), readings: createRollingRate() };
  let job: Job | null = null;
  let measuring: Measuring | null = null;
  let scoresWanted = false;
  let stopSynthetic: (() => void) | null = null;

  /** Takes a size that fits the window, keeping the chosen one if it does. */
  function fitted(settings: Settings, win: Box): Settings {
    const { kind, dots, size } = settings;
    if (fits(kind, dots, size, win)) return settings;
    const other = SIZES.find((s) => fits(kind, dots, s, win));
    return other ? { ...settings, size: other } : settings;
  }

  function resetRate() {
    for (const rate of Object.values(rolling)) rate.reset();
    noFaceSince = null;
    state.set({ picturesPerSecond: null, answersPerSecond: null, readingsPerSecond: null, faces: null });
  }

  // The status line

  function outsideLine(): string {
    const { camera, paused, model, interrupted } = state.get();
    const now = synthetic ? (paused ? 'Paused.' : '') : frameLine({ camera, paused, model: model?.kind ?? null });
    if (!interrupted) return now;
    return now ? `Task interrupted. ${now}` : interruptedLine(interrupted);
  }

  const say = (text: string | null) => live.set({ status: hold.say(text, deps.now()) });
  /** After something the visitor did, the line answers at once. */
  const sayNow = () => live.set({ status: hold.reset(outsideLine(), deps.now()) });

  function clearLive() {
    live.set({ evidence: NO_LEVELS, pressed: null, closeCall: NO_CLOSE_CALL, still: false, scores: null });
  }

  // The camera and the eye model

  const isReady = () => {
    const { step, camera, model } = state.get();
    return synthetic ? step !== 'start' : camera === 'on' && model?.kind === 'ready';
  };

  function startModel() {
    letPicturesGo();
    modelMoved = false;
    model = deps.startEyeModel((status) => {
      state.set({ model: status });
      if (status.kind === 'ready') {
        modelPath = status.path;
        resetRate();
        lastReading = deps.now();
        state.set({ downloaded: model!.bytesDownloaded() });
      } else if (status.kind !== 'loading') {
        interruptAny('eye-reader');
      }
      if (!job) say(outsideLine());
    });
  }

  function closeCamera(next: 'off' | 'lost') {
    opening += 1;
    letPicturesGo();
    giveUp?.abort();
    camera?.stop();
    model?.stop();
    giveUp = null;
    camera = null;
    model = null;
    reading = false;
    lastPicture = null;
    resetRate();
    state.set({ camera: next, video: null, model: null, slowAnswer: false, paused: false });
    sayNow();
  }

  function cameraLost() {
    interruptAny('camera-lost');
    closeCamera('lost');
  }

  async function turnOn() {
    if (synthetic) {
      state.set({ step: 'position' });
      const signal = liveSignal({ delayMs: 150, noise: 0.05, seed: deps.seed() });
      stopSynthetic ??= deps.every(SYNTHETIC_MS, () => {
        if (!deps.hidden() && !state.get().paused) onReading(signal(deps.now(), wantedGaze()));
      });
      return;
    }
    if (state.get().camera === 'asking') return;
    opening += 1;
    const mine = opening;
    askedAt = deps.now();
    giveUp = new AbortController();
    state.set({ camera: 'asking', problem: null, slowAnswer: false, interrupted: null });
    sayNow();
    const onProblem = (problem: CameraProblem) => {
      if (mine !== opening) return;
      if (problem === 'ended') return cameraLost();
      state.set({ camera: 'off', problem, slowAnswer: false });
      sayNow();
    };
    const opened = await deps.openCamera(onFrame, onProblem, giveUp.signal);
    if (!opened || mine !== opening) return opened?.stop();
    camera = opened;
    lastPicture = null;
    askedAt = deps.now();
    const { step } = state.get();
    state.set({ camera: 'on', slowAnswer: false, video: opened.video, step: step === 'start' ? 'position' : step });
    startModel();
  }

  /** Leaves `next` as the one picture that waits. */
  function keepWaiting(next: Picture | null) {
    waiting?.bitmap.close();
    waiting = next;
  }

  function letPicturesGo() {
    batch += 1;
    keepWaiting(null);
  }

  async function onFrame(video: HTMLVideoElement, t: number, arrived: number) {
    checkPictures();
    lastPicture = deps.now();
    const eyes = model;
    rolling.pictures.add(deps.now(), arrived);
    if (job) job.pictures.add(t, arrived);
    else if (state.get().measuring?.phase === 'follow') measuring!.pictures.add(t, arrived);
    if (!eyes || deps.hidden()) return;
    // A model that is still testing itself needs pictures even during a pause. Its answers are not used.
    if (state.get().paused && isReady()) return;
    const mine = batch;
    let bitmap: ImageBitmap;
    try {
      bitmap = await deps.takeFrame(video);
    } catch {
      // The picture went away with its camera, which the checks below notice.
      return;
    }
    if (mine !== batch || t <= newest) return bitmap.close();
    newest = t;
    if (reading) keepWaiting({ bitmap, t });
    else await readPictures(eyes, { bitmap, t });
  }

  /** Reads a picture, and then whichever one came last while the model had its hands full. The model closes them. */
  async function readPictures(eyes: EyeModel, first: Picture) {
    reading = true;
    try {
      for (let next: Picture | null = first; next; ) {
        const { bitmap, t } = next;
        const size = { width: bitmap.width, height: bitmap.height };
        const faces = await eyes.read(bitmap, t);
        if (eyes !== model) return;
        if (faces && isReady()) onReading(toReading(faces, t, size, state.get().measured?.result.openLevel ?? null));
        next = waiting;
        waiting = null;
      }
    } finally {
      if (eyes === model) reading = false;
    }
  }

  /** The synthetic eyes follow the measured dot and the named dot, rest in a measurement or task, and are otherwise on the page. */
  function wantedGaze(): Gaze {
    if (!measuring && !job) return 'away';
    if (measuring) return state.get().measuring?.phase === 'still' ? null : measuring.target;
    if (job?.plan.kind !== 'press') return null;
    const { named } = state.get().task!.view;
    return job.targets.find(({ id }) => id === named) ?? null;
  }

  // Readings

  function onReading(r: Reading) {
    const now = deps.now();
    if (deps.hidden() || state.get().paused) return;
    lastReading = now;
    rolling.answers.add(now);
    rolling.readings.add(now, r.usable ? 1 : 0);
    if (r.faces > 0) noFaceSince = null;
    else noFaceSince ??= now;
    if (job) return readTask(job, r);
    if (measuring) return readMeasure(measuring, r);
    state.set({ faces: r.faces });
  }

  // The measurement step

  function startMeasure() {
    if (!isReady() || job || measuring) return;
    const { settings, window: win } = state.get();
    const radius = RADIUS[settings.size];
    const place = placeDots(1, radius, frame(win).stage);
    if (!place) return;
    const [{ startAngle, direction }] = layout(1);
    measuring = {
      target: { id: 'measure', ...place[0], radius, startAngle, direction, lapMs: settings.lapMs, startTime: 0 },
      startedAt: deps.now(),
      from: null,
      rest: [],
      follow: [],
      pictures: createMeter(),
    };
    state.set({
      step: 'measure',
      paused: false,
      measuring: { phase: 'still', target: null },
      measured: null,
      measureFailed: null,
      interrupted: null,
    });
    sayNow();
  }

  function readMeasure(m: Measuring, r: Reading) {
    const { phase } = state.get().measuring!;
    if (m.from === null) {
      // The first picture may have been taken before the click.
      m.from = Math.max(r.t, m.startedAt) + lengths.lead;
      m.target = { ...m.target, startTime: m.from + lengths.rest + lengths.settle };
    }
    if (r.t < m.from + lengths.rest) {
      if (r.t >= m.from) m.rest.push(r);
    } else if (r.t < m.target.startTime) {
      if (phase === 'still') state.set({ measuring: { phase: 'settle', target: m.target } });
    } else if (r.t < m.target.startTime + lengths.follow) {
      m.follow.push(r);
      if (phase !== 'follow') state.set({ measuring: { phase: 'follow', target: m.target } });
    } else {
      endMeasure(m);
    }
  }

  function originOf(name: string, rates: Rates, { lapMs }: Path, radiusPx: number): Origin {
    return {
      runId: deps.idFor(name),
      build: deps.build,
      source: synthetic ? 'synthetic' : 'eyes',
      browser: deps.browser,
      ...rates,
      lapMs,
      radiusPx,
    };
  }

  function endMeasure({ target, rest, follow, pictures }: Measuring) {
    const { startAngle, direction, lapMs, startTime, radius } = target;
    const path = { startAngle, direction, lapMs, startTime };
    const result = measure(rest, follow, path, STARTING.smoothing);
    const rates = ratesOf(follow, pictures, modelPath);
    measuring = null;
    if ('failed' in result) {
      const { failedMeasurements } = state.get();
      const info = originOf(`failed measurement ${failedMeasurements.length + 1}`, rates, path, radius);
      return state.set({
        measuring: null,
        measureFailed: result.failed,
        failedMeasurements: [...failedMeasurements, { version: 2, kind: 'failed measurement', info, ...result, path, rest, follow }],
        failedUnexported: true,
      });
    }
    state.set({ measuring: null, measured: { result, rates, radius, path, rest, follow } });
  }

  // The tasks

  /** The engine's four numbers belong to one lap time and one orbit size. */
  function needsMeasure(): boolean {
    const { measured, settings } = state.get();
    return !measured || measured.path.lapMs !== settings.lapMs || measured.radius !== RADIUS[settings.size];
  }

  function canStart(): boolean {
    const { settings, window: win, step } = state.get();
    return isReady() && !needsMeasure() && fits(settings.kind, settings.dots, settings.size, win)
      && step !== 'running' && !measuring;
  }

  function startTask() {
    if (!canStart()) return;
    const { settings, measured, window: win } = state.get();
    const radius = RADIUS[settings.size];
    const planned = planTask(settings.kind, settings.dots, deps.seed());
    const plan = settings.kind !== 'press' && lengths.idle ? { ...planned, lengthMs: lengths.idle } : planned;
    const windowShareOfLap = settings.halfLap ? 1 / 2 : STARTING.windowShareOfLap;
    const config = scaledForLap({ ...STARTING, windowShareOfLap }, settings.lapMs);
    job = {
      plan,
      places: placeDots(settings.dots, radius, frame(win).stage)!,
      measured: measured!,
      config,
      engine: createEngine(config, measured!.result),
      ring: settings.ring,
      light: settings.light,
      run: null,
      readings: [],
      pictures: createMeter(),
      events: [],
      targets: [],
      lastFollowed: null,
      afterPress: false,
      stalled: false,
      scoresAt: -Infinity,
    };
    job.targets = targetsFrom(job, deps.now() + NOT_YET_MS);
    lastReading = deps.now();
    clearLive();
    state.set({
      step: 'running',
      paused: false,
      interrupted: null,
      task: {
        plan,
        radius,
        ring: settings.ring,
        view: { phase: 'still', named: plan.prompts[0] ?? null, prompt: settings.kind === 'press' ? 1 : 0 },
        targets: job.targets,
        rows: [],
        byHand: false,
      },
    });
    sayNow();
  }

  function targetsFrom({ plan, places, measured }: Job, startTime: number): Target[] {
    const { radius, path } = measured;
    return layout(plan.dots).map((dot, i) => ({ id: LABELS[i], ...places[i], radius, ...dot, lapMs: path.lapMs, startTime }));
  }

  /** New targets and the name that goes with them, at one moment. */
  function issue(j: Job, view: TaskView, t: number) {
    j.targets = targetsFrom(j, t + lengths.still);
    j.engine.setTargets(j.targets);
    j.events.push({ t, targets: j.targets }, { t, named: view.named });
    showTask(j, view);
  }

  function showTask(j: Job, { phase, named, prompt }: TaskView) {
    state.set({
      task: { ...state.get().task!, view: { phase, named, prompt }, targets: j.targets, rows: j.run!.rows(), byHand: false },
    });
  }

  function readTask(j: Job, r: Reading) {
    if (!j.run) {
      j.run = createTaskRun(j.plan, r.t, lengths.still);
      return issue(j, j.run.tick(r.t), r.t);
    }
    if (j.stalled) {
      j.stalled = false;
      j.engine.setPaused(false);
    }
    j.readings.push(r);
    const promptBefore = state.get().task!.view.prompt;
    const rowsBefore = j.run.rows().length;
    const out = j.engine.read(r);
    const view = out.press === null ? j.run.tick(r.t) : j.run.press(out.press, r.t);
    // A press that comes as its prompt runs out is not counted: the prompt was missed.
    const rows = j.run.rows();
    const counted = rows.length > rowsBefore && rows[rows.length - 1].pressed !== null ? out.press : null;
    if (out.state === 'following') j.lastFollowed = out.leader;

    if (view.phase === 'done') return finish(j, r.t, null);
    if (j.plan.kind === 'press' && view.prompt !== promptBefore) {
      j.afterPress = counted !== null;
      issue(j, view, r.t);
    } else if (view.changed || out.press !== null) {
      showTask(j, view);
    }
    showLive(j, view, out, counted, r.faces);
  }

  function showLive(j: Job, view: TaskView, out: EngineOutput, counted: string | null, faces: number) {
    const before = live.get();
    const close = out.state === 'close-call' ? closest(out) : NO_CLOSE_CALL;
    live.set({
      evidence: sameLevels(before.evidence, out.evidence) ? before.evidence : out.evidence,
      pressed: counted,
      closeCall: sameList(before.closeCall, close) ? before.closeCall : close,
      still: out.state === 'face-lost',
    });
    if (scoresWanted && out.t - j.scoresAt >= SCORES_MS) {
      j.scoresAt = out.t;
      const { state, leader, lead, scores, evidence, readingsPerSecond } = out;
      live.set({ scores: { state, leader, lead, scores, evidence, readingsPerSecond } });
    }
    if (counted !== null) return say(pressedLine(counted));
    if (view.phase === 'still' && out.state !== 'face-lost') return say(j.afterPress ? null : '');
    say(engineLine(out, { lastFollowed: j.lastFollowed, faces, rates: ratesNow(deps.now()) }));
  }

  /** Ends the task. An interrupted one has already recorded its mark. */
  function finish(j: Job, t: number, interrupted: InterruptReason | null) {
    j.events.push({ t, targets: [] });
    job = null;
    const rows = j.run!.rows();
    const seen = eyesSeen(j.readings, j.events, j.plan.kind === 'press', j.config.windowShareOfLap);
    const { runs } = state.get();
    const { path, rest, follow, result, radius } = j.measured;
    const run: Run = {
      info: {
        ...originOf(`run ${runs.length + 1}`, ratesOf(j.readings, j.pictures, modelPath), path, radius),
        task: j.plan.kind,
        dots: j.plan.dots,
        eyesSeen: seen.share,
        faceLostPrompts: seen.lostPrompts,
        ring: j.ring,
        config: j.config,
        measurement: result,
        comfort: null,
        light: j.light,
        note: '',
      },
      plan: j.plan,
      rows,
      summary: summarise(rows, j.plan, seen),
      interrupted,
      recording: { version: 2, kind: 'task', path, rest, follow, readings: j.readings, events: j.events },
    };
    clearLive();
    state.set({ step: 'results', task: null, runs: [...runs, run], unexported: true, interrupted });
    sayNow();
  }

  /** Ends whatever is under way, before anything could count the lost time against the visitor. */
  function interruptAny(reason: InterruptReason) {
    letPicturesGo();
    if (measuring) {
      measuring = null;
      state.set({ measuring: null, measureFailed: 'stopped' });
    }
    if (!job) return;
    const j = job;
    if (!j.run) {
      job = null;
      clearLive();
      state.set({ step: 'tasks', task: null });
      return sayNow();
    }
    const t = Math.max(deps.now(), j.readings.at(-1)?.t ?? 0, j.events.at(-1)!.t);
    j.run.interrupt(t);
    j.events.push({ t, mark: 'interrupted' });
    finish(j, t, reason);
  }

  // The checks that must not wait for a reading

  /** Time in which the page itself stood still, and so ran its check late, is not time without pictures. */
  function allowForLateness() {
    const now = deps.now();
    const late = now - checkDue;
    if (late <= 0 || deps.hidden()) return;
    checkDue = now;
    if (lastPicture !== null) lastPicture += late;
    askedAt += late;
    if (late >= STOOD_STILL_MS) interruptAny('stood-still');
  }

  function checkPictures() {
    allowForLateness();
    if (state.get().camera !== 'on' || deps.hidden()) return;
    const gone = lastPicture === null ? deps.now() - askedAt > FIRST_PICTURE_MS : deps.now() - lastPicture > PICTURE_MS;
    if (gone) cameraLost();
  }

  function check() {
    const now = deps.now();
    if (state.get().camera === 'asking' && now - askedAt >= SLOW_ANSWER_MS) state.set({ slowAnswer: true });
    checkPictures();
    checkDue = now + CHECK_MS;
    if (deps.hidden()) return;
    if (job?.run && !job.stalled && now - lastReading > STALLED_MS) {
      job.stalled = true;
      job.engine.setPaused(true);
      // At the last reading's own time, because the next one may have been taken before now.
      job.events.push({ t: Math.max(job.readings.at(-1)?.t ?? 0, job.events.at(-1)!.t), mark: 'stalled' });
      clearLive();
      live.set({ still: true });
      say(GETTING_READY);
    }
    checkFace(now);
    if (!job) {
      showRate(now);
      say(outsideLine());
    }
  }

  /** If the picture shows and the model finds no face in it, the worker may be at fault: once, the page tries itself. */
  function checkFace(now: number) {
    const { step, model: status, paused } = state.get();
    const inWorker = status?.kind === 'ready' && status.path === 'worker';
    if (step !== 'position' || !inWorker || paused || modelMoved || noFaceSince === null) return;
    if (now - noFaceSince < NO_FACE_MS) return;
    modelMoved = true;
    model!.moveToMainPage();
  }

  const ratesNow = (now: number) => ({
    picturesPerSecond: rolling.pictures.rate(now),
    answersPerSecond: rolling.answers.rate(now),
    readingsPerSecond: rolling.readings.rate(now),
    path: modelPath,
  });

  function showRate(now: number) {
    if (state.get().paused) return;
    const whole = (rate: number | null) => rate && Math.round(rate);
    const { picturesPerSecond, answersPerSecond, readingsPerSecond } = ratesNow(now);
    state.set({
      picturesPerSecond: whole(picturesPerSecond),
      answersPerSecond: whole(answersPerSecond),
      readingsPerSecond: whole(readingsPerSecond),
    });
  }

  const editRun = (index: number, change: Partial<Pick<RunInfo, 'comfort' | 'note'>>) => {
    const runs = state.get().runs.map((run, i) => (i === index ? { ...run, info: { ...run.info, ...change } } : run));
    state.set({ runs, unexported: true });
  };

  return {
    state,
    live,
    synthetic,
    /** Starts the regular checks. Returns a function that ends them, the camera and the model. */
    open(): () => void {
      checkDue = deps.now() + CHECK_MS;
      const stopChecks = deps.every(CHECK_MS, check);
      return () => {
        stopChecks();
        stopSynthetic?.();
        stopSynthetic = null;
        if (state.get().camera !== 'off') closeCamera('off');
      };
    },
    turnOn,
    stopCamera() {
      interruptAny('camera-off');
      closeCamera('off');
    },
    restartModel() {
      if (state.get().camera !== 'on') return;
      model?.stop();
      reading = false;
      startModel();
    },
    pause() {
      if (state.get().paused || (synthetic ? state.get().step === 'start' : state.get().camera !== 'on')) return;
      interruptAny('paused');
      resetRate();
      state.set({ paused: true });
      sayNow();
    },
    resume() {
      lastReading = deps.now();
      state.set({ paused: false, interrupted: null });
      sayNow();
    },
    tabHidden() {
      interruptAny('hidden');
      resetRate();
    },
    tabShown() {
      checkDue = deps.now() + CHECK_MS;
      if (lastPicture !== null) lastPicture = deps.now();
      else askedAt = deps.now();
      lastReading = deps.now();
    },
    resized(win: Box) {
      const old = state.get().window;
      if (win.width === old.width && win.height === old.height) return;
      interruptAny('resized');
      state.set({ window: win, settings: fitted(state.get().settings, win) });
    },
    /** The visitor opened Credits or the privacy note. */
    leave: () => interruptAny('left'),
    goTo(step: Exclude<Step, 'start' | 'running'>) {
      if (job || measuring) return;
      state.set({ step, interrupted: null });
      sayNow();
    },
    choose(change: Partial<Settings>) {
      const { settings, window: win } = state.get();
      const next = { ...settings, ...change };
      if (next.kind === 'read') next.dots = 4;
      if (next.dots === 6) next.halfLap = true;
      else if (settings.dots === 6) next.halfLap = false;
      state.set({ settings: fitted(next, win) });
    },
    startMeasure,
    needsMeasure,
    canStart,
    isReady,
    startTask,
    wantScores(wanted: boolean) {
      scoresWanted = wanted;
      if (!wanted) live.set({ scores: null });
    },
    pressedByHand() {
      const { task } = state.get();
      if (task) state.set({ task: { ...task, byHand: true } });
    },
    rate: (index: number, comfort: number) => editRun(index, { comfort }),
    note: (index: number, note: string) => editRun(index, { note }),
    exportCsv(): string {
      const text = resultsCsv(state.get().runs.map((run) => ({ info: run.info, rows: run.rows })));
      state.set({ unexported: false });
      return text;
    },
    exportRaw(): string {
      const { runs, failedMeasurements } = state.get();
      const text = rawExport({ tasks: runs.map((run) => ({ ...run.recording, info: run.info })), failedMeasurements });
      state.set({ failedUnexported: false });
      return text;
    },
    /** Whether leaving would lose something, so that the browser should ask first. */
    hasUnexported: () => state.get().unexported || state.get().failedUnexported,
  };
}

export type Session = ReturnType<typeof createSession>;
