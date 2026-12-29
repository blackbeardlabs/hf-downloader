const { test } = require('node:test');
const assert = require('node:assert/strict');

const { isValidRepoId, assertValidRepoId, fetchRepoFiles, shouldInclude } = require('../hf');

test('validates Hugging Face repo IDs strictly', () => {
  const valid = [
    'owner/repo',
    'meta-llama/Llama-3.1-8B',
    'org-name/model.v1'
  ];
  for (const repoId of valid) {
    assert.equal(isValidRepoId(repoId), true, repoId);
    assert.doesNotThrow(() => assertValidRepoId(repoId), repoId);
  }

  const invalid = [
    'owner',
    'owner/repo/extra',
    'owner/repo?x=1',
    'owner/repo#fragment',
    'owner /repo',
    'owner/repo with space',
    '../repo',
    'owner/..',
    'owner/../repo',
    'owner\\repo/name',
    'owner/.',
    'owner/repo\n'
  ];
  for (const repoId of invalid) {
    assert.equal(isValidRepoId(repoId), false, repoId);
    assert.throws(() => assertValidRepoId(repoId), /owner\/repo-name/, repoId);
  }
});

test('shouldInclude matches globs against full paths and basenames', () => {
  assert.equal(shouldInclude('model.gguf', ['*.gguf'], []), true);
  assert.equal(shouldInclude('sub/model.gguf', ['*.gguf'], []), true);
  assert.equal(shouldInclude('model.safetensors', ['*.gguf'], []), false);
  assert.equal(shouldInclude('README.md', [], ['README.md']), false);
  assert.equal(shouldInclude('config.json', ['*.json'], ['config.json']), false);
});

test('fetchRepoFiles rejects invalid repo IDs before making a request', async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    throw new Error('should not fetch');
  };
  try {
    await assert.rejects(
      () => fetchRepoFiles({ repoId: 'owner/repo/extra' }),
      /owner\/repo-name/
    );
    assert.equal(calls, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test('fetchRepoFiles requests a valid repo and builds download URLs', async () => {
  const originalFetch = global.fetch;
  let requestedUrl = null;
  global.fetch = async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      json: async () => [{ type: 'file', path: 'model.gguf', size: 123 }]
    };
  };
  try {
    const files = await fetchRepoFiles({ repoId: 'org/model', revision: 'main' });
    assert.equal(requestedUrl, 'https://huggingface.co/api/models/org/model/tree/main?recursive=true');
    assert.deepEqual(files, [{
      relativePath: 'model.gguf',
      size: 123,
      url: 'https://huggingface.co/org/model/resolve/main/model.gguf'
    }]);
  } finally {
    global.fetch = originalFetch;
  }
});
