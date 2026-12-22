// What the extension's modules look up when they are loaded outside a browser.
globalThis.chrome = {
  runtime: { getURL: (path) => `chrome-extension://test/${path}` },
  storage: { sync: {} },
};
