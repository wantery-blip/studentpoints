import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMultiplier, toTenths, fromTenths, taiwanDateKey, parseAbsentSeats } from '../src/classScoreMath.ts';

test('倍率只接受可精確表示到十分位的非負值', () => {
  for (const [input, expected] of [['0', 0], ['0.1', 1], ['0.5', 5], ['1/2', 5], ['3/2', 15]]) {
    assert.equal(parseMultiplier(input), expected);
  }
  for (const input of ['1/3', '2/3', '0.25', '1/4', '-1', '1/0']) assert.equal(parseMultiplier(input), null);
  assert.equal(fromTenths(toTenths(0.1) + toTenths(0.2)), 0.3);
});

test('台灣日期與缺席座號解析', () => {
  assert.equal(taiwanDateKey(new Date('2026-12-17T16:00:00Z')), '2026-12-18');
  const result = parseAbsentSeats('5, 12，05、99', [{ id: 'a', studentNumber: '05' }, { id: 'b', studentNumber: '12' }], value => String(Number(value)));
  assert.deepEqual(result.ids, ['a', 'b']);
  assert.deepEqual(result.invalid, ['99']);
});
