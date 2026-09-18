const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
const originalError = console.error;
console.error = () => {};
require('../app-lifecycle.js');

test('emit respects priority and keeps handlers isolated', () => {
  const seen = [];
  PremierHooks.on('test:emit', () => seen.push('low'), {priority: 0});
  PremierHooks.on('test:emit', () => {seen.push('high'); throw new Error('expected');}, {priority: 10});
  PremierHooks.on('test:emit', () => seen.push('middle'), {priority: 5});
  PremierHooks.emit('test:emit');
  assert.deepEqual(seen, ['high', 'middle', 'low']);
});

test('once handlers run only once', () => {
  let calls = 0;
  PremierHooks.on('test:once', () => calls++, {once: true});
  PremierHooks.emit('test:once');
  PremierHooks.emit('test:once');
  assert.equal(calls, 1);
});

test('pipe transforms values in priority order', () => {
  PremierHooks.on('test:pipe', value => value + '-second', {priority: 0});
  PremierHooks.on('test:pipe', value => value + '-first', {priority: 10});
  assert.equal(PremierHooks.pipe('test:pipe', 'start'), 'start-first-second');
});

test.after(() => {
  console.error = originalError;
});
