const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const {
  readGgufMetadata,
  readGgufMetadataAsync,
  readSafeTensorsHeader,
  readSafeTensorsHeaderAsync
} = require('../modelIndexer');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-gguf-'));

after(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function u64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

function i64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigInt64LE(BigInt(value));
  return buffer;
}

function f64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleLE(value);
  return buffer;
}

function ggufString(value) {
  const data = Buffer.from(String(value), 'utf8');
  return Buffer.concat([u64(data.length), data]);
}

function ggufEntry(key, type, valueBuffer) {
  return Buffer.concat([ggufString(key), u32(type), valueBuffer]);
}

function ggufHeader(metadataCount, tensorCount = 0) {
  return Buffer.concat([
    Buffer.from('GGUF'),
    u32(3),
    u64(tensorCount),
    u64(metadataCount)
  ]);
}

test('decodes uint64, int64, float64, strings, and arrays in GGUF metadata', () => {
  const filePath = path.join(workDir, 'types.gguf');
  const entries = [
    ggufEntry('general.name', 8, ggufString('Type Test')),
    ggufEntry('test.uint64', 10, u64(1234567890123)),
    ggufEntry('test.int64', 11, i64(-42)),
    ggufEntry('test.float64', 12, f64(3.5)),
    ggufEntry('test.array', 9, Buffer.concat([u32(4), u64(3), u32(1), u32(2), u32(3)]))
  ];
  fs.writeFileSync(filePath, Buffer.concat([ggufHeader(entries.length), ...entries]));

  const metadata = readGgufMetadata(filePath);
  assert.equal(metadata['general.name'], 'Type Test');
  assert.equal(metadata['test.uint64'], 1234567890123);
  assert.equal(metadata['test.int64'], -42);
  assert.equal(metadata['test.float64'], 3.5);
  assert.deepEqual(metadata['test.array'], [1, 2, 3]);
});

test('returns metadata parsed before the GGUF read buffer limit is reached', () => {
  const filePath = path.join(workDir, 'large.gguf');
  const prefix = Buffer.concat([
    ggufHeader(2),
    ggufEntry('general.name', 8, ggufString('Large Header Model')),
    ggufString('tokenizer.ggml.tokens'),
    u32(8),
    u64(20 * 1024 * 1024)
  ]);
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeSync(fd, prefix);
    fs.ftruncateSync(fd, 17 * 1024 * 1024);
  } finally {
    fs.closeSync(fd);
  }

  const metadata = readGgufMetadata(filePath);
  assert.equal(metadata.gguf_version, 3);
  assert.equal(metadata['general.name'], 'Large Header Model');
  assert.equal(metadata['tokenizer.ggml.tokens'], undefined);
});

test('async GGUF reader returns the same metadata as the sync reader', async () => {
  const filePath = path.join(workDir, 'async.gguf');
  const entries = [
    ggufEntry('general.name', 8, ggufString('Async Test')),
    ggufEntry('test.uint64', 10, u64(42))
  ];
  fs.writeFileSync(filePath, Buffer.concat([ggufHeader(entries.length), ...entries]));

  const syncResult = readGgufMetadata(filePath);
  const asyncResult = await readGgufMetadataAsync(filePath);
  assert.deepEqual(asyncResult, syncResult);
  assert.equal(asyncResult['general.name'], 'Async Test');
  assert.equal(asyncResult['test.uint64'], 42);
});

test('async SafeTensors reader parses metadata and tensors', async () => {
  const filePath = path.join(workDir, 'model.safetensors');
  const header = Buffer.from(JSON.stringify({
    __metadata__: { title: 'Test Model', format: 'pt' },
    weight: { dtype: 'F16', shape: [1], data_offsets: [0, 2] }
  }), 'utf8');
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  fs.writeFileSync(filePath, Buffer.concat([length, header, Buffer.alloc(2)]));

  const syncResult = readSafeTensorsHeader(filePath);
  const asyncResult = await readSafeTensorsHeaderAsync(filePath);
  assert.deepEqual(asyncResult, syncResult);
  assert.equal(asyncResult.metadata.title, 'Test Model');
  assert.deepEqual(asyncResult.metadata.dtypes, ['F16']);
  assert.deepEqual(asyncResult.tensors, ['weight']);
});

test('rejects oversized GGUF arrays instead of iterating without bound', () => {
  const filePath = path.join(workDir, 'huge-array.gguf');
  const count = 1000001;
  const values = Buffer.alloc(count * 4);
  const entries = [
    ggufEntry('test.huge', 9, Buffer.concat([u32(4), u64(count), values])),
    ggufEntry('test.after', 4, u32(7))
  ];
  fs.writeFileSync(filePath, Buffer.concat([ggufHeader(entries.length), ...entries]));

  const metadata = readGgufMetadata(filePath);
  assert.equal(metadata.gguf_version, 3);
  assert.equal(metadata.tensor_count, 0);
  assert.equal(metadata['test.huge'], undefined);
  assert.equal(metadata['test.after'], undefined);
});
