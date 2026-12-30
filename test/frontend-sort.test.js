const { test } = require('node:test');
const assert = require('node:assert/strict');

const { isMissingValue, compareValues, sortedModels } = require('../public/sort');

test('identifies null, undefined, and empty strings as missing values', () => {
  assert.equal(isMissingValue(null), true);
  assert.equal(isMissingValue(undefined), true);
  assert.equal(isMissingValue(''), true);
  assert.equal(isMissingValue('   '), true);
  assert.equal(isMissingValue(0), false);
  assert.equal(isMissingValue('0'), false);
  assert.equal(isMissingValue('value'), false);
});

test('compareValues orders missing values last and numbers numerically', () => {
  assert.equal(compareValues(null, ''), 0);
  assert.equal(compareValues(null, 5), 1);
  assert.equal(compareValues(5, null), -1);
  assert.equal(compareValues(2, 10) < 0, true);
  assert.equal(compareValues('beta', 'alpha') > 0, true);
});

test('numeric columns keep missing values at the bottom in both directions', () => {
  const models = [
    { id: 1, size_bytes: 20 },
    { id: 2, size_bytes: null },
    { id: 3, size_bytes: 5 },
    { id: 4, size_bytes: '' },
    { id: 5, size_bytes: 0 }
  ];

  assert.deepEqual(
    sortedModels(models, { key: 'size_bytes', direction: 'asc' }).map((model) => model.id),
    [5, 3, 1, 2, 4]
  );
  assert.deepEqual(
    sortedModels(models, { key: 'size_bytes', direction: 'desc' }).map((model) => model.id),
    [1, 3, 5, 2, 4]
  );
});

test('text columns keep missing values at the bottom in both directions', () => {
  const models = [
    { id: 1, creator: null },
    { id: 2, creator: '' },
    { id: 3, creator: '   ' },
    { id: 4, creator: 'alpha' },
    { id: 5, creator: 'beta' }
  ];

  assert.deepEqual(
    sortedModels(models, { key: 'creator', direction: 'asc' }).map((model) => model.id),
    [4, 5, 1, 2, 3]
  );
  assert.deepEqual(
    sortedModels(models, { key: 'creator', direction: 'desc' }).map((model) => model.id),
    [5, 4, 1, 2, 3]
  );
});
