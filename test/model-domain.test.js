const { test } = require('node:test');
const assert = require('node:assert/strict');

const { domainFromDiffusers } = require('../modelIndexer');

test('full Diffusers image pipelines are classified as image instead of vae', () => {
  const sdxl = {
    _class_name: 'StableDiffusionXLPipeline',
    unet: ['diffusers', 'UNet2DConditionModel'],
    scheduler: ['diffusers', 'EulerDiscreteScheduler'],
    vae: ['diffusers', 'AutoencoderKL'],
    text_encoder: ['transformers', 'CLIPTextModel']
  };
  assert.equal(domainFromDiffusers(sdxl, '/models/stable-diffusion-xl'), 'image');

  const flux = {
    _class_name: 'FluxPipeline',
    transformer: ['diffusers', 'FluxTransformer2DModel'],
    scheduler: ['diffusers', 'FlowMatchEulerDiscreteScheduler'],
    vae: ['diffusers', 'AutoencoderKL']
  };
  assert.equal(domainFromDiffusers(flux, '/models/FLUX.1-dev'), 'image');

  const classOnly = {
    _class_name: 'StableDiffusionPipeline',
    vae: ['diffusers', 'AutoencoderKL']
  };
  assert.equal(domainFromDiffusers(classOnly, '/models/custom-folder'), 'image');
});

test('full Diffusers video pipelines remain video', () => {
  const wan = {
    _class_name: 'WanPipeline',
    transformer: ['diffusers', 'WanTransformer3DModel'],
    scheduler: ['diffusers', 'FlowMatchEulerDiscreteScheduler'],
    vae: ['diffusers', 'AutoencoderKLWan']
  };
  assert.equal(domainFromDiffusers(wan, '/models/Wan2.1-T2V'), 'video');
});

test('standalone vae, lora, and controlnet folders keep their specific domains', () => {
  assert.equal(
    domainFromDiffusers({ _class_name: 'AutoencoderKL', vae: ['diffusers', 'AutoencoderKL'] }, '/models/my-vae'),
    'vae'
  );
  assert.equal(
    domainFromDiffusers({ _class_name: 'LoraConfig', lora: ['x', 'y'] }, '/models/my-lora'),
    'lora'
  );
  assert.equal(
    domainFromDiffusers({ _class_name: 'ControlNetModel', controlnet: ['x', 'y'] }, '/models/my-controlnet'),
    'controlnet'
  );
});
