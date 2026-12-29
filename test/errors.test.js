const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  badRequest,
  upstreamFailure,
  serviceUnavailable,
  statusCodeFor,
  sendError
} = require('../errors');

function mockResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('error status mapping preserves explicit statuses and defaults to 500', () => {
  assert.equal(statusCodeFor(badRequest('bad input')), 400);
  assert.equal(statusCodeFor({ statusCode: 502 }), 502);
  assert.equal(statusCodeFor({ status: 413 }), 413);
  assert.equal(statusCodeFor(new Error('unexpected')), 500);
  assert.equal(statusCodeFor({ statusCode: 999 }), 500);
  assert.equal(statusCodeFor({ statusCode: '400' }), 500);
});

test('sendError writes the mapped status and JSON message', () => {
  const cases = [
    [badRequest('bad input'), 400],
    [upstreamFailure('upstream failed'), 502],
    [serviceUnavailable('dependency missing'), 503],
    [new Error('unexpected failure'), 500]
  ];
  for (const [error, expectedStatus] of cases) {
    const res = mockResponse();
    sendError(res, error);
    assert.equal(res.statusCode, expectedStatus);
    assert.deepEqual(res.body, { error: error.message });
  }

  const fallback = mockResponse();
  sendError(fallback, {});
  assert.equal(fallback.statusCode, 500);
  assert.deepEqual(fallback.body, { error: 'Unexpected server error' });
});
