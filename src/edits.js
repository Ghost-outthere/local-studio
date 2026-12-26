// Working on a picture that already exists: change it, make it larger, or turn it into a clip.
// Each entry says which ComfyUI models it needs and builds the workflow. Listed best first for a card with little memory.
const enc = (text, clip) => ({ class_type: 'CLIPTextEncode', inputs: { text, clip } });
const load = (p) => ({ class_type: 'LoadImage', inputs: { image: p.image } });
const preview = (images) => ({ class_type: 'PreviewImage', inputs: { images } });
const NEG = 'blurry, distorted, deformed hands, extra fingers, jerky motion, static, low quality, text, watermark';
const clipOut = (images, fps) => ({ class_type: 'VHS_VideoCombine', inputs: { images, frame_rate: fps, loop_count: 0, filename_prefix: 'LocalStudio', format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 19, save_metadata: false, trim_to_audio: false, pingpong: false, save_output: false } });
const first = (list, re) => list.find((n) => re.test(n));
// With four steps (cfg 1) the usual negative text is never looked at. WanVideoNAG, a node of ComfyUI-KJNodes, holds the model's attention
// against it instead, for about 7 % more time: that is how what must not turn up (p.avoid, see motion.js) stays out. Its own usual values,
// but nag_alpha doubled: with 0.25 people still flashed up for a moment in sped-up clips
const heeds = (p, v) => !!(p.avoid && v.has.WanVideoNAG), nag = (model) => ({ class_type: 'WanVideoNAG', inputs: { model: [model, 0], conditioning: ['8', 0], nag_scale: 11, nag_alpha: 0.5, nag_tau: 2.5 } });
const wan = (v, noise) => first(v.gguf, new RegExp(`wan.?2\\.2.*i2v.*${noise}.*(lightx2v|4.?step)`, 'i'));

// Only the painted part: work on a cut-out of the picture (more detail, less memory), keep what is outside the painting, and lay
// the new piece back with a soft edge. `latent` holds the cut-out with only the painted part free, `ref` what the model looks at.
const cutOut = (p, vae) => ({
  50: load(p), 51: { class_type: 'LoadImage', inputs: { image: p.mask } },
  52: { class_type: 'ImageCrop', inputs: { image: ['50', 0], width: p.box.w, height: p.box.h, x: p.box.x, y: p.box.y } },
  53: { class_type: 'ImageScale', inputs: { image: ['52', 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'disabled' } },
  54: { class_type: 'ImageToMask', inputs: { image: ['51', 0], channel: 'red' } },
  55: { class_type: 'GrowMask', inputs: { mask: ['54', 0], expand: p.grow, tapered_corners: true } },
  56: { class_type: 'VAEEncode', inputs: { pixels: ['53', 0], vae } },
  57: { class_type: 'SetLatentNoiseMask', inputs: { samples: ['56', 0], mask: ['55', 0] } },
  ...(p.remove ? { // the thing that has to go is covered in the model's view too, else it draws it again
    58: { class_type: 'EmptyImage', inputs: { width: p.width, height: p.height, batch_size: 1, color: 0x808080 } },
    59: { class_type: 'ImageCompositeMasked', inputs: { destination: ['53', 0], source: ['58', 0], x: 0, y: 0, resize_source: false, mask: ['55', 0] } },
    60: { class_type: 'VAEEncode', inputs: { pixels: ['59', 0], vae } },
  } : {}),
});
const seen = (p) => (p.remove ? ['60', 0] : ['56', 0]);
const layBack = (p, piece) => ({
  70: { class_type: 'ImageScale', inputs: { image: piece, upscale_method: 'lanczos', width: p.box.w, height: p.box.h, crop: 'disabled' } },
  71: { class_type: 'MaskToImage', inputs: { mask: ['55', 0] } },
  72: { class_type: 'ImageBlur', inputs: { image: ['71', 0], blur_radius: 16, sigma: 8 } },
  73: { class_type: 'ImageScale', inputs: { image: ['72', 0], upscale_method: 'bilinear', width: p.box.w, height: p.box.h, crop: 'disabled' } },
  74: { class_type: 'ImageToMask', inputs: { image: ['73', 0], channel: 'red' } },
  75: { class_type: 'ImageCompositeMasked', inputs: { destination: ['50', 0], source: ['70', 0], x: p.box.x, y: p.box.y, resize_source: false, mask: ['74', 0] } },
  76: preview(['75', 0]),
});

// a picture to go by, at about a million points whatever its shape: more takes memory and shows nothing new
const byPicture = (n, image, vae) => ({
  [n]: { class_type: 'LoadImage', inputs: { image } },
  [n + 1]: { class_type: 'ImageScaleToTotalPixels', inputs: { image: [String(n), 0], upscale_method: 'lanczos', megapixels: 1, resolution_steps: 16 } },
  [n + 2]: { class_type: 'VAEEncode', inputs: { pixels: [String(n + 1), 0], vae } },
});

const EDITS = [
  { id: 'edit-klein', op: 'edit', label: 'Flux 2 Klein (fast)',
    ok: (v) => v.has.Flux2Scheduler && v.has.ReferenceLatent && first(v.unet, /flux-?2-klein-4b/i) && first(v.clip, /qwen_3_4b/i) && v.vae.includes('flux2-vae.safetensors'),
    build: (p, v) => ({
      1: { class_type: 'UNETLoader', inputs: { unet_name: first(v.unet, /flux-?2-klein-4b/i), weight_dtype: 'default' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: first(v.clip, /qwen_3_4b.*flux2/i) || first(v.clip, /qwen_3_4b/i), type: 'flux2', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
      4: load(p),
      5: { class_type: 'ImageScale', inputs: { image: ['4', 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'center' } },
      6: { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
      7: enc(p.prompt, ['2', 0]),
      8: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['7', 0] } },
      9: { class_type: 'ReferenceLatent', inputs: { conditioning: ['7', 0], latent: ['6', 0] } },
      10: { class_type: 'ReferenceLatent', inputs: { conditioning: ['8', 0], latent: ['6', 0] } },
      11: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['9', 0], negative: ['10', 0], cfg: 1 } },
      12: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      13: { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: p.width, height: p.height } },
      14: { class_type: 'RandomNoise', inputs: { noise_seed: p.seed } },
      15: { class_type: 'EmptyFlux2LatentImage', inputs: { width: p.width, height: p.height, batch_size: 1 } },
      16: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['14', 0], guider: ['11', 0], sampler: ['12', 0], sigmas: ['13', 0], latent_image: ['15', 0] } },
      17: { class_type: 'VAEDecode', inputs: { samples: ['16', 0], vae: ['3', 0] } },
      18: preview(['17', 0]),
    }),
    // a new picture of any size, with the people or animals from other pictures in it
    most: 3, cast(p, v) {
      const { 4: _load, 5: _size, 6: _latent, 9: _a, 10: _b, ...g } = this.build(p, v); let a = ['7', 0], b = ['8', 0];
      p.images.forEach((image, i) => { const n = 20 + i * 5; Object.assign(g, byPicture(n, image, ['3', 0]), { [n + 3]: { class_type: 'ReferenceLatent', inputs: { conditioning: a, latent: [String(n + 2), 0] } }, [n + 4]: { class_type: 'ReferenceLatent', inputs: { conditioning: b, latent: [String(n + 2), 0] } } }); a = [String(n + 3), 0]; b = [String(n + 4), 0]; });
      Object.assign(g[11].inputs, { positive: a, negative: b }); return g;
    },
    paint(p, v) {
      const { 4: _load, 5: _size, 6: _latent, 15: _empty, 18: _out, ...g } = this.build(p, v);
      g[9].inputs.latent = g[10].inputs.latent = seen(p); g[16].inputs.latent_image = ['57', 0];
      return { ...g, ...cutOut(p, ['3', 0]), ...layBack(p, ['17', 0]) };
    } },
  { id: 'edit-kontext', op: 'edit', label: 'Flux Kontext (slower)',
    ok: (v) => v.has.ReferenceLatent && v.has.FluxGuidance && v.has.DualCLIPLoader && first(v.gguf, /kontext/i) && v.clip.includes('clip_l.safetensors') && first(v.clip, /t5xxl/i) && v.vae.includes('ae.safetensors'),
    build: (p, v) => ({
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: first(v.gguf, /kontext/i) } },
      2: { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: first(v.clip, /t5xxl/i), type: 'flux', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      4: load(p),
      5: { class_type: 'ImageScale', inputs: { image: ['4', 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'center' } },
      6: { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
      7: enc(p.prompt, ['2', 0]),
      8: { class_type: 'ReferenceLatent', inputs: { conditioning: ['7', 0], latent: ['6', 0] } },
      9: { class_type: 'FluxGuidance', inputs: { conditioning: ['8', 0], guidance: 2.5 } },
      10: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['7', 0] } },
      11: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['9', 0], negative: ['10', 0], latent_image: ['6', 0], seed: p.seed, steps: 20, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
      12: { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
      13: preview(['12', 0]),
    }),
    most: 1, cast(p, v) {
      const { 4: _load, 5: _size, 6: _latent, ...g } = this.build(p, v);
      Object.assign(g, byPicture(20, p.images[0], ['3', 0]), { 15: { class_type: 'EmptySD3LatentImage', inputs: { width: p.width, height: p.height, batch_size: 1 } } });
      g[8].inputs.latent = ['22', 0]; g[11].inputs.latent_image = ['15', 0]; return g;
    },
    paint(p, v) {
      const { 4: _load, 5: _size, 6: _latent, 13: _out, ...g } = this.build(p, v);
      g[8].inputs.latent = seen(p); g[11].inputs.latent_image = ['57', 0];
      return { ...g, ...cutOut(p, ['3', 0]), ...layBack(p, ['12', 0]) };
    } },
  { id: 'upscale-model', op: 'upscale', label: 'Upscale 2×',
    ok: (v) => v.has.ImageUpscaleWithModel && v.upscale.length,
    build: (p, v) => ({
      1: load(p),
      2: { class_type: 'UpscaleModelLoader', inputs: { model_name: first(v.upscale, /realesrgan_x4plus/i) || v.upscale[0] } },
      3: { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } },
      4: { class_type: 'ImageScale', inputs: { image: ['3', 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'disabled' } },
      5: preview(['4', 0]),
    }) },
  { id: 'animate-wan14b', op: 'animate', label: 'Wan 2.2 14B, 4 steps (better)', area: 480 * 480, frames: 49, fps: 16,
    ok: (v) => v.vhs && v.has.WanImageToVideo && wan(v, 'high') && wan(v, 'low') && v.vae.includes('Wan2_1_VAE_bf16.safetensors') && first(v.clip, /umt5_xxl/i),
    build: (p, v) => ({
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: wan(v, 'high') } },
      2: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: wan(v, 'low') } },
      3: { class_type: 'CLIPLoader', inputs: { clip_name: first(v.clip, /umt5_xxl_fp8/i) || first(v.clip, /umt5_xxl/i), type: 'wan', device: 'default' } },
      4: { class_type: 'VAELoader', inputs: { vae_name: 'Wan2_1_VAE_bf16.safetensors' } },
      5: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 5 } },
      6: { class_type: 'ModelSamplingSD3', inputs: { model: ['2', 0], shift: 5 } },
      7: enc(p.prompt, ['3', 0]), 8: enc(heeds(p, v) ? p.avoid : p.negative || NEG, ['3', 0]), 9: load(p),
      ...(heeds(p, v) ? { 15: nag('5'), 16: nag('6') } : {}),
      10: { class_type: 'WanImageToVideo', inputs: { positive: ['7', 0], negative: ['8', 0], vae: ['4', 0], width: p.width, height: p.height, length: p.frames, batch_size: 1, start_image: ['9', 0] } },
      11: { class_type: 'KSamplerAdvanced', inputs: { model: [heeds(p, v) ? '15' : '5', 0], add_noise: 'enable', noise_seed: p.seed, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', positive: ['10', 0], negative: ['10', 1], latent_image: ['10', 2], start_at_step: 0, end_at_step: 2, return_with_leftover_noise: 'enable' } },
      12: { class_type: 'KSamplerAdvanced', inputs: { model: [heeds(p, v) ? '16' : '6', 0], add_noise: 'disable', noise_seed: 0, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', positive: ['10', 0], negative: ['10', 1], latent_image: ['11', 0], start_at_step: 2, end_at_step: 10000, return_with_leftover_noise: 'disable' } },
      13: { class_type: 'VAEDecodeTiled', inputs: { samples: ['12', 0], vae: ['4', 0], tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 } },
      14: clipOut(['13', 0], 16),
    }) },
  { id: 'animate-wan5b', op: 'animate', label: 'Wan 2.2 5B', area: 640 * 640, frames: 49, fps: 24, step: 32,
    ok: (v) => v.vhs && v.wan22Lat && v.unet.includes('wan2.2_ti2v_5B_fp16.safetensors') && first(v.clip, /umt5_xxl/i) && v.vae.includes('wan2.2_vae.safetensors'),
    build: (p, v) => ({
      1: { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.2_ti2v_5B_fp16.safetensors', weight_dtype: 'default' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: first(v.clip, /umt5_xxl_fp8/i) || first(v.clip, /umt5_xxl/i), type: 'wan', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'wan2.2_vae.safetensors' } },
      4: load(p), 5: enc(p.prompt, ['2', 0]), 6: enc([p.negative || NEG, p.avoid].filter(Boolean).join(', '), ['2', 0]),
      7: { class_type: 'Wan22ImageToVideoLatent', inputs: { vae: ['3', 0], width: p.width, height: p.height, length: p.frames, batch_size: 1, start_image: ['4', 0] } },
      8: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8 } },
      9: { class_type: 'KSampler', inputs: { model: ['8', 0], seed: p.seed, steps: 20, cfg: 5, sampler_name: 'uni_pc', scheduler: 'simple', positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], denoise: 1 } },
      10: { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
      11: clipOut(['10', 0], 24),
    }) },
];
const NODES = ['Flux2Scheduler', 'ReferenceLatent', 'FluxGuidance', 'DualCLIPLoader', 'ImageUpscaleWithModel', 'WanImageToVideo', 'WanVideoNAG'];
const OPS = ['edit', 'upscale', 'animate'];
const CHANGES = [...OPS, 'continue']; // going on with a clip is done by the models that animate a picture
const MISSING = {
  edit: 'This ComfyUI has no model A. I. Studio can use to change a picture. It needs Flux 2 Klein 4B or Flux Kontext.',
  upscale: 'This ComfyUI has no upscale model. Put one, such as RealESRGAN_x4plus, in models/upscale_models.',
  animate: 'This ComfyUI has no model A. I. Studio can use to turn a picture into a video. It needs Wan 2.2 image-to-video (14B, 4 steps) or Wan 2.2 5B, and the VideoHelperSuite node.',
};
// the size to work at: the picture's own shape, at an amount of pixels the job can take
function fit(op, src, pr) {
  const w = src.width || 1024, h = src.height || 1024;
  if (op === 'upscale') { const k = Math.min(2, 4096 / Math.max(w, h)); return { width: Math.max(8, Math.round(w * k)), height: Math.max(8, Math.round(h * k)) }; }
  const step = pr.step || 16, k = Math.sqrt((pr.area || 1024 * 1024) / (w * h));
  const r = (n) => Math.max(256, Math.min(1536, Math.round((n * k) / step) * step));
  return { width: r(w), height: r(h) };
}
// the cut-out may be scaled up a lot when little is painted, but not so much that it turns to mush
function fitCut(box, pr) {
  const step = pr.step || 16, k = Math.min(4, Math.sqrt((pr.area || 1024 * 1024) / (box.w * box.h))), r = (n) => Math.max(256, Math.min(1536, Math.round((n * k) / step) * step));
  return { width: r(box.w), height: r(box.h) };
}
const REMOVE = 'Remove the grey area and continue the background there, with nothing in it.';
module.exports = { EDITS, NODES, OPS, CHANGES, MISSING, REMOVE, fit, fitCut };
