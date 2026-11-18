import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneFieldEvidence } from '../acceptance/harness/phone-field-evidence.mjs';

const observation = (...pairs) => ({
  name: 'mobile_list_elements_on_screen',
  status: 'completed',
  summary: pairs
    .flatMap(([title, value], index) => [
      `@k1_${index * 2} TextView text=${JSON.stringify(title)} id="android:id/title"`,
      `@k1_${index * 2 + 1} TextView text=${JSON.stringify(value)} id="android:id/summary"`,
    ])
    .join('\n'),
});

test('phone acceptance distinguishes complete OS security patch values from other update dates or release months', () => {
  const standard = phoneFieldEvidence([
    observation(['Android 版本', '17'], ['Android 安全补丁级别', '2026年10月5日']),
  ]);
  assert.deepEqual(
    standard.map(({ field, value }) => ({ field, value })),
    [
      { field: 'androidVersion', value: '17' },
      { field: 'securityPatch', value: '2026-10-05' },
    ],
  );
  const alternate = phoneFieldEvidence([
    observation(
      ['安全更新', '上次更新日期：2026年10月5日'],
      ['Google Play 系统更新', '上次更新日期：2026年9月1日'],
    ),
  ]);
  assert.equal(alternate[0].value, '2026-10-05');
  for (const pair of [
    ['Google Play 系统更新', '2026年10月5日'],
    ['安全软件版本', 'SMR Oct-2026 Release 1'],
    ['安全更新', '2026年10月'],
    ['安全更新', '2026年2月30日'],
  ])
    assert.deepEqual(phoneFieldEvidence([observation(pair)]), []);
});
