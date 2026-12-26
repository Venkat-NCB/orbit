import { describe, expect, test } from 'vitest';
import type { EngineOutput, State } from '../../src/engine/types.ts';
import type { Known } from '../../src/page/rates.ts';
import { createStatusHold, engineLine, frameLine, interruptedLine, pressedLine, spokenLine } from '../../src/page/statusLine.ts';

const out = (state: State, over: Partial<EngineOutput> = {}): EngineOutput => ({
  t: 0,
  state,
  leader: null,
  lead: 0,
  locked: null,
  evidence: {},
  scores: {},
  press: null,
  lostAt: null,
  readingsPerSecond: 30,
  ...over,
});

const FAST = { picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 30, path: 'worker' as const };

const line = (o: EngineOutput, over: { lastFollowed?: string | null; faces?: number; rates?: Known } = {}) =>
  engineLine(o, { lastFollowed: null, faces: 1, rates: FAST, ...over });

describe('what the engine says, in the words of the spec', () => {
  test('listening', () => {
    expect(line(out('listening'))).toBe('Ready. Follow a dot to press its button.');
  });

  test('following names the leader and its fill, in whole tens and never full before the press', () => {
    const following = (level: number) => line(out('following', { leader: 'Lights', evidence: { Lights: level, Music: 0.9 } }));
    expect(following(0.6)).toBe('Following Lights. Ring 60% full.');
    expect(following(0.6 - 1e-12)).toBe('Following Lights. Ring 60% full.');
    expect(following(0.69)).toBe('Following Lights. Ring 60% full.');
    expect(following(0.999)).toBe('Following Lights. Ring 90% full.');
  });

  test('a close call names the two best dots, the better one first', () => {
    const scores = { Music: 0.1, Lights: 0.9, Notes: 0.8, Door: null };
    expect(line(out('close-call', { leader: 'Lights', scores }))).toBe('Lights or Notes? Too close to call.');
  });

  test('a moving head and a lost face', () => {
    expect(line(out('head-moving'))).toBe('Your head is moving. Try keeping it still.');
    expect(line(out('face-lost'))).toBe('I can’t see your face. Paused.');
  });

  test('a weak signal is put down to its cause, and never to the light when the computer is slow', () => {
    const weak = (over: Partial<typeof FAST>) => line(out('weak-signal'), { rates: { ...FAST, ...over } });
    expect(weak({ picturesPerSecond: 7, answersPerSecond: 7, readingsPerSecond: 7 })).toBe(
      'I can’t see your eyes clearly. More light on your face may help.',
    );
    expect(line(out('weak-signal'), { rates: { ...FAST, picturesPerSecond: 7, path: 'main page' } })).toBe(
      'I can’t read your eyes often enough. More light on your face, or closing other programs, may help.',
    );
    expect(weak({ answersPerSecond: 7, readingsPerSecond: 7 })).toBe(
      'I can’t read your eyes often enough. This computer is busy. Closing other programs and plugging the laptop in may help.',
    );
    for (const over of [{ readingsPerSecond: 7 }, {}]) {
      expect(weak(over)).toBe('I can’t see your eyes clearly. More light, and keeping your whole face in view, may help.');
    }
  });

  test('a lost match names the dot last followed, not the present leader', () => {
    const lost = out('lost-match', { leader: 'Music', lostAt: 0.63 });
    expect(line(lost, { lastFollowed: 'Lights' })).toBe('Lights reached 60%, then I lost the match.');
  });

  test('a blink changes nothing', () => {
    expect(line(out('blink'))).toBeNull();
  });

  test('two faces are mentioned only when there is nothing more pressing to say', () => {
    const two = 'I can see two faces. I am following the nearer one.';
    expect(line(out('listening'), { faces: 2 })).toBe(two);
    expect(line(out('following', { leader: 'Door', evidence: { Door: 0.1 } }), { faces: 2 })).toMatch(/^Following Door/);
  });
});

test('a press names its button, and does not offer an Undo that is not there', () => {
  expect(pressedLine('Lights')).toBe('Lights on.');
});

test('the lines outside a task', () => {
  const on = { camera: 'on', paused: false, model: 'ready' } as const;
  expect(frameLine(on)).toBe('');
  expect(frameLine({ ...on, model: 'loading' })).toBe('Getting the eye reader ready.');
  expect(frameLine({ ...on, model: 'restarting' })).toBe('Restarting the eye reader.');
  expect(frameLine({ ...on, paused: true })).toBe('Paused. The camera is on but I am not reading it.');
  expect(frameLine({ ...on, camera: 'lost' })).toBe('The camera stopped. Turn it on again to use your eyes.');
  expect(frameLine({ ...on, camera: 'off' })).toBe('Camera off.');
});

test('an interruption says so and gives the reason', () => {
  expect(interruptedLine('hidden')).toBe('Task interrupted: the tab was hidden.');
  expect(interruptedLine('camera-lost')).toBe('Task interrupted: the camera stopped.');
  expect(interruptedLine('resized')).toBe('Task interrupted: the window changed size.');
});

test('what is read out: a press by hand never hides that the face is lost', () => {
  const lost = 'I can’t see your face. Paused.';
  expect(spokenLine(lost, true)).toBe(lost);
  expect(spokenLine(lost, false)).toBe(lost);
  expect(spokenLine('Following Lights. Ring 40% full.', true)).toBe('Pressed by hand, so not counted.');
  expect(spokenLine('Following Lights. Ring 40% full.', false)).toBe('');
  expect(spokenLine('Lights on.', false)).toBe('Lights on.');
  expect(spokenLine('Camera off.', false)).toBe('Camera off.');
});

describe('holding a message', () => {
  test('for at least a second, then showing the newest one waiting', () => {
    const hold = createStatusHold();
    expect(hold.say('one', 0)).toBe('one');
    expect(hold.say('two', 400)).toBe('one');
    expect(hold.say('three', 900)).toBe('one');
    expect(hold.say(null, 1000)).toBe('three');
    expect(hold.say(null, 5000)).toBe('three');
  });

  test('a message that returns while it is still held drops the one waiting', () => {
    const hold = createStatusHold();
    hold.say('one', 0);
    hold.say('two', 400);
    expect(hold.say('one', 500)).toBe('one');
    expect(hold.say(null, 1500)).toBe('one');
  });

  test('a new number in the same message shows at once and does not hold it longer', () => {
    const hold = createStatusHold();
    hold.say('Following Lights. Ring 0% full.', 0);
    expect(hold.say('Following Lights. Ring 10% full.', 100)).toBe('Following Lights. Ring 10% full.');
    expect(hold.say('Lights on.', 1000)).toBe('Lights on.');
  });

  test('an empty line gives way at once', () => {
    const hold = createStatusHold();
    hold.say('', 0);
    expect(hold.say('one', 10)).toBe('one');
  });

  test('starting afresh does not wait', () => {
    const hold = createStatusHold();
    hold.say('one', 0);
    hold.say('two', 100);
    expect(hold.reset('Camera off.', 200)).toBe('Camera off.');
    expect(hold.say(null, 1300)).toBe('Camera off.');
  });
});
