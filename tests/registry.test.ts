import assert from 'node:assert/strict';
import test from 'node:test';
import { inFlight } from '../src/util/registry.js';

test('registry tracks in-flight promises and resolves to their value', async () => {
  let completed = false;
  const p = inFlight.register(
    new Promise<string>((resolve) => {
      setTimeout(() => {
        completed = true;
        resolve('done');
      }, 10);
    }),
  );
  assert.equal(inFlight.size >= 1, true);
  const value = await p;
  assert.equal(value, 'done');
  assert.equal(completed, true);
});

test('drain resolves once registered tasks settle', async () => {
  let resolveFn: (v: string) => void = () => undefined;
  const p = inFlight.register(
    new Promise<string>((resolve) => {
      resolveFn = resolve;
    }),
  );
  const drainPromise = inFlight.drain(1000);
  resolveFn('ok');
  await Promise.all([p, drainPromise]);
  assert.equal(inFlight.size, 0);
});

test('drain observes tasks settled by their own cancellation callbacks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: () => void;
  const task = new Promise<void>((resolve) => {
    finish = resolve;
  });
  inFlight.register(task, finish);
  t.after(finish);
  let drained = false;
  const done = inFlight.drain(1000).then(() => {
    drained = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drained, true);
  await done;
  assert.equal(inFlight.size, 0);
});

test('a hanging cancellation neither blocks other tasks nor extends the drain deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: () => void;
  let cancel!: () => void;
  const longTask = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const other = new Promise<void>((resolve) => {
    cancel = resolve;
  });
  let attempts = 0;
  inFlight.register(longTask, () => {
    attempts++;
    return longTask;
  });
  inFlight.register(other, cancel);
  t.after(finish);
  t.after(cancel);
  let drained = false;
  const done = Promise.all([inFlight.drain(1000), inFlight.drain(1000)]).then(() => {
    drained = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 1);
  assert.equal(inFlight.size, 1);
  assert.equal(drained, false);
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drained, true);
  await done;
  finish();
  await longTask;
  assert.equal(inFlight.size, 0);
});

test('registry removes rejected promises without creating a secondary rejection', async () => {
  const rejection = inFlight.register(Promise.reject(new Error('expected failure')));
  await assert.rejects(rejection, /expected failure/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(inFlight.size, 0);
});
