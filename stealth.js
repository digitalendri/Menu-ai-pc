// Preload untuk view akun & popup login. Jalan di main world (contextIsolation: false),
// sebelum script halaman, supaya navigator terlihat seperti Chrome biasa.
(() => {
  try {
    const v = process.versions.chrome.split(".")[0];
    const brands = [
      { brand: "Chromium", version: v },
      { brand: "Google Chrome", version: v },
      { brand: "Not-A.Brand", version: "99" },
    ];
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: () => ({
        brands,
        mobile: false,
        platform: "Windows",
        getHighEntropyValues: async () => ({
          brands, platform: "Windows", platformVersion: "10.0.0",
          architecture: "x86", bitness: "64", model: "", wow64: false,
        }),
        toJSON() { return { brands, mobile: false, platform: "Windows" }; },
      }),
    });
    if (!window.chrome) window.chrome = { runtime: {} };
  } catch (e) {}
})();
