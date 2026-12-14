import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCost, textCost } from '../src/ai/cost.js';

test('官方模型預估分開計快取與一般輸入，合計只納入可估算項目', () => {
  assert.equal(textCost('gpt-5.4-mini-2026-03-17', 1000, 200, 100), 0.001065);
  assert.equal(textCost('gpt-4o-mini', 1000, 200, 100), 0.000195);
  assert.equal(textCost('unknown', 1000, 0, 5), undefined);
  assert.equal(textCost('gpt-4o-mini', 1, 5, 0), undefined);
  assert.match(formatCost(0.0006), /合計 US\$0.00060000/);
  assert.match(formatCost(), /略過/);
  assert.match(formatCost(0.001065), /合計 US\$0.00166500/);
});
