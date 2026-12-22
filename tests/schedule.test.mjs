import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasSchedule, mentionsCron } from '../src/schedule.mjs';

const scheduled = {
  plain: "name: x\non:\n  schedule:\n    - cron: '0 3 * * *'\njobs:\n",
  'windows line ends and BOM': "\uFEFFname: x\r\non:\r\n  schedule:\r\n    - cron: '0 3 * * *'\r\n",
  'quoted key': '"on":\n  push:\n  schedule:\n    - cron: "0 3 * * *"\n',
  'list at the same indent as its key': "on:\n  schedule:\n  - cron: '0 3 * * *'\n  push:\n",
  'comments and blank lines': "on: # triggers\n\n# note\n  push:\n    branches: [main]\n\n  schedule: # daily\n    # at 3\n    - cron: '0 3 * * *' # UTC\n",
  'timezone first': "on:\n  schedule:\n    - timezone: Asia/Tokyo\n      cron: '0 3 * * *'\n",
  'flow list': "on:\n  schedule: [{cron: '0 3 * * *'}]\n",
  'flow map': "on: {push: {branches: [main]}, schedule: [{cron: '0 3 * * *'}]}\n",
  'flow map over lines': "on: {\n  push: {},\n  schedule: [\n    {cron: '0 3 * * *'}\n  ]\n}\n",
};
for (const [name, text] of Object.entries(scheduled)) {
  test(`finds a schedule: ${name}`, () => assert.equal(hasSchedule(text), true));
}

const notScheduled = {
  'push only': 'on: push\njobs:\n',
  list: 'on: [push, pull_request]\n',
  'commented out': "on:\n  push:\n  # schedule:\n  #   - cron: '0 3 * * *'\n",
  'an input named schedule': "on:\n  workflow_dispatch:\n    inputs:\n      schedule:\n        default: 'cron: 0 3 * * *'\n",
  'an input named schedule in a flow map': "on: {workflow_dispatch: {inputs: {schedule: {cron: 'x'}}}}\n",
  'schedule outside on': "on: push\nenv:\n  schedule:\n    - cron: '0 3 * * *'\n",
  'schedule with no cron': 'on:\n  schedule:\n  push:\n',
  empty: '',
};
for (const [name, text] of Object.entries(notScheduled)) {
  test(`finds no schedule: ${name}`, () => assert.equal(hasSchedule(text), false));
}

test('mentionsCron ignores comments', () => {
  assert.equal(mentionsCron("on: push\n# - cron: '0 3 * * *'\n"), false);
  assert.equal(mentionsCron("x: &s\n  - cron: '0 3 * * *'\non:\n  schedule: *s\n"), true);
});
