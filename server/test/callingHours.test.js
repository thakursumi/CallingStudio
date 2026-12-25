import test from 'node:test';
import assert from 'node:assert/strict';
import { isWithinCallingHours } from '../src/utils/callingHours.js';

test('calling hours enforce the selected weekdays in the company timezone', () => {
  const mondayMorning = new Date('2026-12-21T04:30:00.000Z'); // 10:00 Monday in Kolkata
  const sundayMorning = new Date('2026-12-20T04:30:00.000Z'); // 10:00 Sunday in Kolkata
  assert.equal(isWithinCallingHours('09:30', '19:00', 'Asia/Kolkata', mondayMorning, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']), true);
  assert.equal(isWithinCallingHours('09:30', '19:00', 'Asia/Kolkata', sundayMorning, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']), false);
});

test('overnight schedules attribute the after-midnight period to the prior working day and invalid zones fail closed', () => {
  const tuesdayAtOneAm = new Date('2026-12-21T19:30:00.000Z'); // 01:00 Tuesday in Kolkata
  assert.equal(isWithinCallingHours('22:00', '02:00', 'Asia/Kolkata', tuesdayAtOneAm, ['Mon']), true);
  assert.equal(isWithinCallingHours('00:00', '23:59', 'not/a-zone', new Date(), ['Mon']), false);
});
