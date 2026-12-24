// gpu.js — everything that belongs to one GPUDevice: layouts, pipelines,
// buffers and render targets.
//
// The renderer (fractal-bg.js) decides WHAT each frame does; this module owns
// the objects it does it with. A lost device is recovered by building a new
// GpuResources, so nothing from the old device can survive into the new one.

import { UNIFORM_BYTES } from './uniforms.js';
import { SHAPES } from './shapes.js';
import { ATTRACTORS, ATTRACTOR_FOR_SHAPE, buildTrajectory, trajectoryPoints } from './attractors.js';
import { buildMesh, meshKey, VERTEX_FLOATS } from './meshes.js';
import { meshWGSL, SHADOW_SIZE } from './shaders/mesh.wgsl.js';
import { raymarchWGSL } from './shaders/material.wgsl.js';
import { COMPOSITE_WGSL, BLOOM_LEVELS } from './shaders/composite.wgsl.js';
import { TEMPORAL_WGSL } from './shaders/temporal.wgsl.js';
import { ATTRACTOR_WGSL } from './shaders/attractor.wgsl.js';

const HDR_FORMAT = 'rgba16float';
// Ray distance per pixel, for temporal reprojection. Half float is ample: an
// error in it matters only in proportion to how far the camera moved in a frame.
const DEPTH_FORMAT = 'r16float';

// Hidden-surface removal for meshes. The stencil makes certain of one write a pixel.
const Z_FORMAT = 'depth24plus-stencil8';
const SHADOW_FORMAT = 'depth32float';

const blend = (srcFactor, dstFactor) => {
  const component = { srcFactor, dstFactor, operation: 'add' };
  return { color: component, alpha: component };
};
// Progressive accumulation is fixed-function blending in place: with a blend
// constant of 1/(n+1), the target holds the running mean of n+1 samples.
const RUNNING_MEAN = blend('constant', 'one-minus-constant');
const WEIGHTED_ADD = blend('constant', 'one');
const ADD = blend('one', 'one');

export class GpuResources {
  constructor(device, format) {
    this.device = device;
    this.format = format;
    this.targets = null;
    this.uniformBuffer = device.createBuffer({
      label: 'uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#createLayouts();
    this.#createProbe();
    this.uniformGroup = this.#group(this.layouts.uniforms);
    this.shapes = new Map();       // shape id -> { ready, raymarch, probe }
    this.trajectory = null;        // { variant, buffer, count }
    this.mesh = null;              // { key, vertices, indices, count }
    this.shadow = null;            // { view, group, drawn }: made with the first mesh
    this.z = null;                 // hidden-surface target, likewise
  }

  // Binding 0 is always the uniform block, 1 the sampler, 2+ textures.
  #createLayouts() {
    const { device } = this;
    const { VERTEX, FRAGMENT, COMPUTE } = GPUShaderStage;
    const image = (textures) => device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: FRAGMENT, buffer: {} },
        { binding: 1, visibility: FRAGMENT, sampler: {} },
        ...Array.from({ length: textures }, (_, i) => ({ binding: 2 + i, visibility: FRAGMENT, texture: {} })),
      ],
    });
    this.layouts = {
      uniforms: device.createBindGroupLayout({
        entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: {} }],
      }),
      probe: device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: COMPUTE, buffer: {} },
          { binding: 1, visibility: COMPUTE, buffer: { type: 'storage' } },
        ],
      }),
      bloom: image(1),        // one bloom level
      prefilter: image(3),    // material, aux, depth
      composite: image(4),    // material, aux, depth, bloom
      temporal: image(5),     // material, aux, depth, history material, history aux
    };
  }

  #group(layout, ...views) {
    return this.device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        ...(views.length ? [{ binding: 1, resource: this.sampler }] : []),
        ...views.map((resource, i) => ({ binding: 2 + i, resource })),
      ],
    });
  }

  // The clearance probe's two eight-byte buffers. Made once per device and never
  // on resize: replacing them would strand a readback in flight (see probe.js).
  #createProbe() {
    const { device } = this;
    const buffer = device.createBuffer({
      label: 'clearance-probe-storage',
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const staging = device.createBuffer({
      label: 'clearance-probe-staging',
      size: 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.probe = {
      buffer,
      staging,
      busy: false,
      bindGroup: device.createBindGroup({
        layout: this.layouts.probe,
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: { buffer } },
        ],
      }),
    };
  }

  #renderPipeline(layout, module, entryPoint, targets, vertex = {}, topology = 'triangle-list', depthStencil) {
    return this.device.createRenderPipelineAsync({
      label: entryPoint,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout].flat() }),
      depthStencil,
      vertex: { module, entryPoint: 'vs_main', ...vertex },
      fragment: { module, entryPoint, targets },
      primitive: { topology },
    });
  }

  // The passes every shape shares. Compiled together, off the main thread.
  async createSharedPipelines() {
    const { device, layouts } = this;
    const composite = device.createShaderModule({ label: 'composite', code: COMPOSITE_WGSL });
    const temporal = device.createShaderModule({ label: 'temporal', code: TEMPORAL_WGSL });
    const hdr = { format: HDR_FORMAT };
    const jobs = {
      temporal: this.#renderPipeline(layouts.temporal, temporal, 'fs_temporal', [hdr, hdr]),
      bloomPrefilter: this.#renderPipeline(layouts.prefilter, composite, 'fs_bloom_prefilter', [hdr]),
      bloomDown: this.#renderPipeline(layouts.bloom, composite, 'fs_bloom_down', [hdr]),
      bloomUp: this.#renderPipeline(layouts.bloom, composite, 'fs_bloom_up', [{ ...hdr, blend: ADD }]),
      composite: this.#renderPipeline(layouts.composite, composite, 'fs_composite', [{ format: this.format }]),
    };
    const names = Object.keys(jobs);
    const built = await Promise.all(Object.values(jobs));
    this.pipelines = Object.fromEntries(names.map((name, i) => [name, built[i]]));
  }

  // Pipelines for one shape, compiled on first use and kept. Returns the entry
  // at once; `ready` settles when it can be drawn, or rejects if it never will.
  shape(id) {
    let entry = this.shapes.get(id);
    if (!entry) {
      entry = { raymarch: null, probe: null, line: null, mesh: null, ready: null };
      entry.ready = this.#compileShape(id, entry);
      this.shapes.set(id, entry);
    }
    return entry;
  }

  async #compileShape(id, entry) {
    const { device, layouts } = this;
    const { name, kind } = SHAPES[id];
    if (kind === 'mesh') { Object.assign(entry, await this.#meshPipelines(id)); return; }
    const module = device.createShaderModule({ label: `raymarch:${name}`, code: raymarchWGSL(id) });
    const material = { format: HDR_FORMAT, blend: RUNNING_MEAN };
    const [raymarch, probe, line] = await Promise.all([
      // Ray distance is overwritten each frame, never averaged.
      this.#renderPipeline(layouts.uniforms, module, 'fs_material', [material, material, { format: DEPTH_FORMAT }]),
      kind === 'surface' ? device.createComputePipelineAsync({
        label: `probe:${name}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.probe] }),
        compute: { module, entryPoint: 'cs_probe' },
      }) : null,
      kind === 'line' ? this.#linePipeline() : null,
    ]);
    Object.assign(entry, { probe, line, raymarch });
  }

  // A mesh's passes, in drawing order: shadow map, nearest depth, shading, backdrop.
  // `raymarch` is the backdrop, so a mesh is ready under the same name as the rest.
  async #meshPipelines(id) {
    const { device } = this;
    const { name } = SHAPES[id];
    const module = device.createShaderModule({ label: `mesh:${name}`, code: meshWGSL(name) });
    const backdrop = device.createShaderModule({ label: 'mesh-backdrop', code: raymarchWGSL(id) });
    this.layouts.shadow ??= device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    const { uniforms, shadow } = this.layouts;
    const four = (shaderLocation, slot) => ({ shaderLocation, offset: slot * 4, format: 'float32x4' });
    const vertex = (entryPoint) => ({
      entryPoint,
      buffers: [{
        arrayStride: VERTEX_FLOATS * 4,
        attributes: [four(0, 0), four(1, 4), four(2, 8), four(3, 12),
          { shaderLocation: 4, offset: 64, format: 'float32x2' }],
      }],
    });
    const once = { compare: 'equal', passOp: 'increment-clamp' };
    const z = (depthCompare, depthWriteEnabled, stencil) => ({
      format: Z_FORMAT, depthCompare, depthWriteEnabled, stencilFront: stencil, stencilBack: stencil,
    });
    const material = { format: HDR_FORMAT, blend: RUNNING_MEAN };
    const targets = [material, material, { format: DEPTH_FORMAT }];
    const unwritten = targets.map(({ format }) => ({ format, writeMask: 0 }));
    const [cast, nearest, shade, raymarch] = await Promise.all([
      this.#renderPipeline(uniforms, module, 'fs_depth', [], vertex('vs_shadow'), undefined,
        { format: SHADOW_FORMAT, depthCompare: 'less', depthWriteEnabled: true }),
      this.#renderPipeline(uniforms, module, 'fs_depth', unwritten, vertex('vs_mesh'), undefined, z('less', true)),
      this.#renderPipeline([uniforms, shadow], module, 'fs_mesh', targets, vertex('vs_mesh'), undefined, z('equal', false, once)),
      this.#renderPipeline(uniforms, backdrop, 'fs_material', targets, {}, undefined, z('equal', false, once)),
    ]);
    return { raymarch, mesh: { cast, nearest, shade } };
  }

  // The buffers for a mesh shape with these parameter values. One mesh at a time.
  meshFor(id, values) {
    const { name } = SHAPES[id];
    const key = meshKey(name, values);
    if (this.mesh?.key !== key) {
      const built = buildMesh(name, values);
      // Moving a slider usually changes only the contents, so keep the buffers.
      const upload = (data, usage, old) => {
        const fits = old?.size === data.byteLength;
        if (!fits) old?.destroy();
        const buffer = fits ? old : this.device.createBuffer({ label: `mesh:${name}`, size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
        this.device.queue.writeBuffer(buffer, 0, data);
        return buffer;
      };
      this.mesh = {
        key,
        vertices: upload(built.vertices, GPUBufferUsage.VERTEX, this.mesh?.vertices),
        indices: upload(built.indices, GPUBufferUsage.INDEX, this.mesh?.indices),
        count: built.indices.length,
      };
    }
    return this.mesh;
  }

  // The shadow map. `drawn` says which shape and parameters it holds.
  shadowMap() {
    if (!this.shadow) {
      const view = this.device.createTexture({
        label: 'shadow', size: [SHADOW_SIZE, SHADOW_SIZE], format: SHADOW_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      }).createView();
      const sampler = this.device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
      const group = this.device.createBindGroup({
        layout: this.layouts.shadow,
        entries: [{ binding: 0, resource: view }, { binding: 1, resource: sampler }],
      });
      this.shadow = { view, group, drawn: '' };
    }
    return this.shadow;
  }

  // Hidden-surface target matching the current render size.
  zTarget() {
    const { width, height } = this.targets;
    if (this.z?.width !== width || this.z?.height !== height) {
      this.z?.texture.destroy();
      const texture = this.device.createTexture({
        label: 'z', size: [width, height], format: Z_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.z = { texture, view: texture.createView(), width, height };
    }
    return this.z.view;
  }

  // One pipeline serves every attractor; only the vertex buffer differs.
  #linePipeline() {
    this.linePipeline ??= (() => {
      const module = this.device.createShaderModule({ label: 'attractor', code: ATTRACTOR_WGSL });
      const material = { format: HDR_FORMAT, blend: WEIGHTED_ADD };
      return this.#renderPipeline(
        this.layouts.uniforms, module, 'fs_line',
        // Lines carry no depth of their own; keep the background draw's.
        [material, material, { format: DEPTH_FORMAT, writeMask: 0 }],
        {
          entryPoint: 'vs_line',
          buffers: [{
            arrayStride: 16,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32' },
            ],
          }],
        },
        'line-strip');
    })();
    return this.linePipeline;
  }

  // The vertex buffer for a line shape. Holds one attractor at a time: they are
  // up to 9.6 MB each and integrate in well under a second.
  trajectoryFor(id) {
    const variant = ATTRACTOR_FOR_SHAPE[SHAPES[id].name];
    if (this.trajectory?.variant !== variant) {
      this.trajectory?.buffer.destroy();
      const cfg = ATTRACTORS[variant];
      const count = trajectoryPoints(cfg);
      const vertices = buildTrajectory(cfg, count);
      const buffer = this.device.createBuffer({
        label: `trajectory:${variant}`,
        size: vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(buffer, 0, vertices);
      this.trajectory = { variant, buffer, count };
    }
    return this.trajectory;
  }

  // (Re)create the render targets. `keepHistory` allocates the two temporal
  // history pairs, which double the material memory. Returns false when the
  // existing targets already fit, in which case their contents are kept.
  resize(width, height, keepHistory) {
    const old = this.targets;
    if (old && old.width === width && old.height === height
        && (old.history.length > 0) === keepHistory) return false;
    this.destroyTargets();

    const { device, layouts } = this;
    const { RENDER_ATTACHMENT, TEXTURE_BINDING, COPY_SRC, COPY_DST } = GPUTextureUsage;
    const textures = [];
    const target = (w, h, format = HDR_FORMAT, usage = 0) => {
      const texture = device.createTexture({
        size: { width: w, height: h }, format, usage: RENDER_ATTACHMENT | TEXTURE_BINDING | usage,
      });
      textures.push(texture);
      return { texture, view: texture.createView() };
    };
    // Material pairs are copyable so the two averages can hand over: temporal
    // history seeds accumulation as the view comes to rest, and back again.
    const materialPair = () => ({
      material: target(width, height, HDR_FORMAT, COPY_SRC | COPY_DST),
      aux: target(width, height, HDR_FORMAT, COPY_SRC | COPY_DST),
    });

    const scene = materialPair();
    const depth = target(width, height, DEPTH_FORMAT);
    // One pair is read and the other written each moving frame.
    const history = keepHistory ? [materialPair(), materialPair()] : [];
    const bloom = Array.from({ length: BLOOM_LEVELS }, (_, i) =>
      target(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1))));

    // The post chain reads from wherever this frame's material ended up: the
    // scene pair itself, or the history pair the temporal resolve wrote.
    for (const source of [scene, ...history]) {
      source.prefilterGroup = this.#group(layouts.prefilter, source.material.view, source.aux.view, depth.view);
      source.compositeGroup = this.#group(layouts.composite, source.material.view, source.aux.view, depth.view, bloom[0].view);
    }
    for (const pair of history) {
      // Reads this pair, and is used while writing the other.
      pair.temporalGroup = this.#group(layouts.temporal, scene.material.view, scene.aux.view,
                                       depth.view, pair.material.view, pair.aux.view);
    }
    for (const level of bloom) level.group = this.#group(layouts.bloom, level.view);

    this.targets = { width, height, scene, depth, history, bloom, textures };
    return true;
  }

  destroyTargets() {
    for (const texture of this.targets?.textures ?? []) texture.destroy();
    this.targets = null;
  }

  // Destroying the device releases everything created from it.
  destroy() {
    this.device.destroy();
  }
}
