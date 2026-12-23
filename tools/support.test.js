// The message shown when the renderer cannot start names the actual cause.
import fs from 'node:fs';
import { explainUnsupported } from '../src/support.js';

let passed = 0, failed = 0;
function ok(c, label) { if (c) { passed++; console.log(`  ok   ${label}`); } else { failed++; console.error(`  FAIL ${label}`); } }

const linux = { secure: true, platform: 'Linux', chromium: true };
const windows = { secure: true, platform: 'Windows', chromium: true };
const NONE = 'navigator.gpu is unavailable (WebGPU not supported)';
const NO_ADAPTER = 'requestAdapter() returned null';
const flags = (r) => r.steps.some((s) => s.includes('chrome://flags'));

ok(flags(explainUnsupported(NONE, { ...linux, hasGpu: false })), 'Linux Chrome without WebGPU is told about the flags');
ok(flags(explainUnsupported(NO_ADAPTER, { ...linux, hasGpu: true })), 'and so is Linux Chrome without an adapter');
ok(!flags(explainUnsupported(NONE, { ...windows, hasGpu: false })), 'other systems are not');
ok(!flags(explainUnsupported(NO_ADAPTER, { ...linux, platform: 'Linux; Android 15', hasGpu: true })), 'nor is Android, whose user agent also says Linux');
ok(/secure/.test(explainUnsupported(NONE, { ...linux, hasGpu: false, secure: false }).title), 'an insecure address is named first, since it hides WebGPU everywhere');
ok(/resetting/.test(explainUnsupported('WebGPU device lost 3 times in quick succession', { ...windows, hasGpu: true }).title), 'repeated device loss is not called missing WebGPU');
const fault = explainUnsupported('pipeline is broken', { ...windows, hasGpu: true });
ok(/fault in this page/.test(fault.steps[0]) && fault.reason === 'pipeline is broken', 'a fault of ours says so and quotes the error');
const renderer = fs.readFileSync(new URL('../src/fractal-bg.js', import.meta.url), 'utf8');
ok(renderer.includes(`'${NONE}'`) && renderer.includes(`'${NO_ADAPTER}'`) && renderer.includes('WebGPU device lost ${'), 'the phrases it recognises are the ones the renderer sends');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
