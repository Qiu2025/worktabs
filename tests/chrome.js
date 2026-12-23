// The parts of the Chrome API that modules access when they are loaded outside a
// browser.
globalThis.chrome = {
  runtime: { getURL: (path) => `chrome-extension://test/${path}` },
  storage: { sync: {} },
};
