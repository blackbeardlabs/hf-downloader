const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-model-scan-'));
const modelsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-model-scan-root-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { scanModelRoots, getScanStatus } = require('../modelIndexer');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(modelsRoot, { recursive: true, force: true });
});

function writeSafeTensors(filePath, metadata, tensors = {}) {
  const header = Buffer.from(JSON.stringify({
    __metadata__: metadata,
    ...tensors
  }), 'utf8');
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.concat([length, header, Buffer.alloc(2)]));
}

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

function ggufString(value) {
  const data = Buffer.from(String(value), 'utf8');
  return Buffer.concat([u64(data.length), data]);
}

function writeGguf(filePath, name) {
  const entries = [
    Buffer.concat([ggufString('general.name'), u32(8), ggufString(name)]),
    Buffer.concat([ggufString('general.architecture'), u32(8), ggufString('llama')])
  ];
  const header = Buffer.concat([
    Buffer.from('GGUF'),
    u32(3),
    u64(0),
    u64(entries.length),
    ...entries
  ]);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, header);
}

function waitForScan(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      const status = getScanStatus();
      if (!status.running) {
        if (status.error) reject(new Error(status.error));
        else resolve(status);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('Timed out waiting for model scan'));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

async function scan() {
  await scanModelRoots([modelsRoot]);
  return waitForScan();
}

function rowFor(modelPath) {
  return db.prepare('SELECT * FROM model_index WHERE path = ?').get(modelPath);
}

test('scans GGUF, SafeTensors, sharded, and Diffusers models', async () => {
  const ggufPath = path.join(modelsRoot, 'owner', 'gguf', 'llama-model.gguf');
  writeGguf(ggufPath, 'Scanned Llama');

  const safePath = path.join(modelsRoot, 'owner', 'safetensors', 'weights.safetensors');
  writeSafeTensors(safePath, { title: 'Safe Model' });

  const shardDir = path.join(modelsRoot, 'owner', 'shards');
  const shardOne = path.join(shardDir, 'shard-00001-of-00002.safetensors');
  const shardTwo = path.join(shardDir, 'shard-00002-of-00002.safetensors');
  writeSafeTensors(shardOne, { name: 'Shard Model' });
  writeSafeTensors(shardTwo, { name: 'Shard Model' });
  const shardKey = path.join(shardDir, 'shard.safetensors');

  const diffusersDir = path.join(modelsRoot, 'owner', 'pipeline');
  fs.mkdirSync(diffusersDir, { recursive: true });
  fs.writeFileSync(path.join(diffusersDir, 'model_index.json'), JSON.stringify({
    _class_name: 'StableDiffusionPipeline',
    _name_or_path: 'pipeline-name',
    unet: ['diffusers', 'UNet2DConditionModel'],
    scheduler: ['diffusers', 'DDIMScheduler'],
    vae: ['diffusers', 'AutoencoderKL'],
    text_encoder: ['transformers', 'CLIPTextModel']
  }));
  fs.writeFileSync(path.join(diffusersDir, 'weights.bin'), Buffer.alloc(10));

  const status = await scan();
  assert.equal(status.error, null);

  const gguf = rowFor(ggufPath);
  assert.ok(gguf);
  assert.equal(gguf.format, 'gguf');
  assert.equal(gguf.name, 'Scanned Llama');
  assert.equal(gguf.domain, 'llm');
  assert.equal(JSON.parse(gguf.metadata_json)['general.architecture'], 'llama');

  const safe = rowFor(safePath);
  assert.ok(safe);
  assert.equal(safe.format, 'safetensors');
  assert.equal(safe.name, 'Safe Model');
  assert.equal(JSON.parse(safe.metadata_json).title, 'Safe Model');

  const sharded = rowFor(shardKey);
  assert.ok(sharded);
  assert.equal(sharded.format, 'safetensors');
  const shardMetadata = JSON.parse(sharded.metadata_json);
  assert.equal(shardMetadata.shard_count, 2);
  assert.deepEqual(shardMetadata.shard_files, [
    'shard-00001-of-00002.safetensors',
    'shard-00002-of-00002.safetensors'
  ]);
  assert.equal(
    sharded.size_bytes,
    fs.statSync(shardOne).size + fs.statSync(shardTwo).size
  );

  const diffusers = rowFor(diffusersDir);
  assert.ok(diffusers);
  assert.equal(diffusers.format, 'diffusers');
  assert.equal(diffusers.domain, 'image');
  const diffusersMetadata = JSON.parse(diffusers.metadata_json);
  assert.equal(diffusersMetadata.class_name, 'StableDiffusionPipeline');
  assert.deepEqual(diffusersMetadata.components.sort(), [
    'scheduler',
    'text_encoder',
    'unet',
    'vae'
  ]);
});
