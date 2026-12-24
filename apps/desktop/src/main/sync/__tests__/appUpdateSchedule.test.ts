import assert from "node:assert/strict";
import test from "node:test";
import { AppUpdateSchedule } from "../../AppUpdateSchedule.ts";

const minute = 60_000;

test("app checks start after 8 seconds and repeat 30 minutes after completion", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: () => void;
  let calls = 0;
  const schedule = new AppUpdateSchedule(() => {
    calls++;
    return new Promise<void>(resolve => { finish = resolve; });
  }, assert.fail);
  schedule.setEnabled(true, true);
  t.mock.timers.tick(7_999);
  assert.equal(calls, 0);
  schedule.setEnabled(true);
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  await schedule.run(true);
  t.mock.timers.tick(31 * minute);
  assert.equal(calls, 1);
  finish();
  await Promise.resolve();
  t.mock.timers.tick(30 * minute - 1);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  schedule.setEnabled(false);
  finish();
  await Promise.resolve();
  t.mock.timers.tick(60 * minute);
  assert.equal(calls, 2);
});

test("each failure retries after 5 minutes and success restores normal timing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let errors = 0;
  const schedule = new AppUpdateSchedule(async () => {
    if (++calls <= 2) throw new Error("offline");
  }, () => { errors++; });
  schedule.setEnabled(true);
  for (let i = 1; i <= 2; i++) {
    await Promise.resolve();
    t.mock.timers.tick(5 * minute - 1);
    assert.equal(calls, i);
    t.mock.timers.tick(1);
  }
  await Promise.resolve();
  assert.equal(errors, 2);
  assert.equal(calls, 3);
  t.mock.timers.tick(30 * minute - 1);
  assert.equal(calls, 3);
  t.mock.timers.tick(1);
  assert.equal(calls, 4);
  schedule.setEnabled(false);
});

test("manual checks replace a pending timer and work while automatic checks are off", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: boolean[] = [];
  const schedule = new AppUpdateSchedule(async manual => { calls.push(manual); }, assert.fail);
  schedule.setEnabled(true, true);
  await schedule.run(true);
  t.mock.timers.tick(8_000);
  assert.deepEqual(calls, [true]);
  schedule.setEnabled(false);
  await schedule.run(true);
  t.mock.timers.tick(60 * minute);
  assert.deepEqual(calls, [true, true]);
  schedule.setEnabled(true);
  assert.deepEqual(calls, [true, true, false]);
  schedule.setEnabled(false);
});
