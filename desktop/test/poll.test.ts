import assert from "node:assert/strict";
import { test } from "node:test";

import { poll } from "../src/lib/poll.ts";

const flush = () => new Promise((r) => setImmediate(r));

test("calls on each tick until stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  const stop = poll(() => calls++, 1000);
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(calls, 3);
  stop();
  t.mock.timers.tick(3000);
  assert.equal(calls, 3);
});

test("immediate calls once right away", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  const stop = poll(() => calls++, 1000, { immediate: true });
  await flush();
  assert.equal(calls, 1);
  stop();
});

test("returning false stops it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  poll(async () => ++calls < 2, 1000);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(calls, 2);
});

test("a slow call isn't overlapped, and a failed one doesn't stop it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  let finish: () => void = () => {};
  const stop = poll(() => {
    calls++;
    if (calls === 1) return new Promise<void>((r) => (finish = r));
    if (calls === 2) throw new Error("busy");
  }, 1000);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 1);
  finish();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 3);
  stop();
});
