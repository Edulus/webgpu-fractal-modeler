// support.js — what to tell someone when the renderer cannot start.
//
// "WebGPU unavailable" used to cover five different situations, including faults
// of this program, and hid which. Pure, so tools/support.test.js covers it.

// reason: the renderer's own words. env: { hasGpu, secure, platform, chromium }.
// Returns { title, steps: [string], reason }.
export function explainUnsupported(reason, env = {}) {
  const text = String(reason || 'no reason given');
  const linux = /linux|x11/i.test(env.platform || '') && !/android/i.test(env.platform || '');
  // Shown for both "no WebGPU" and "no adapter": on Linux either can be the block.
  const linuxSteps = env.chromium && linux ? [
    'Chrome on Linux only allows WebGPU on some graphics cards by default. To allow yours: open chrome://flags, enable “Unsafe WebGPU Support” and “Vulkan”, then press Relaunch.',
    'Check that “Use graphics acceleration when available” is on in Chrome’s system settings.',
    'Still nothing? chrome://gpu lists what is blocking WebGPU. Up-to-date graphics drivers with Vulkan support are needed.',
  ] : null;

  if (env.secure === false) {
    return { title: 'This page needs a secure address.', steps: ['Browsers only allow WebGPU on https:// or http://localhost.'], reason: text };
  }
  if (env.hasGpu === false) {
    return {
      title: 'This browser has WebGPU switched off or missing.',
      steps: linuxSteps ?? ['Use a recent Chrome or Edge, Safari 26 or later, or a recent Firefox on Windows or Mac.'],
      reason: text,
    };
  }
  if (/requestAdapter/.test(text)) {
    return {
      title: 'The browser found no graphics card it can use.',
      steps: linuxSteps ?? [
        'Turn on “Use graphics acceleration when available” in the browser’s system settings, then relaunch it.',
        'Update the graphics driver. In Chrome or Edge, chrome://gpu lists what is blocked.',
      ],
      reason: text,
    };
  }
  if (/device lost/.test(text)) {
    return {
      title: 'The graphics driver kept resetting.',
      steps: ['Reload the page and choose a lower quality.', 'If it returns, update the graphics driver.'],
      reason: text,
    };
  }
  return {
    title: 'The renderer failed to start.',
    steps: ['WebGPU itself is available, so this is probably a fault in this page. Please report the line below.'],
    reason: text,
  };
}
