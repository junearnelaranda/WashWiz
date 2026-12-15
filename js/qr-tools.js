"use strict";

// Reading a QR code from a picture and drawing a clean one. The readers and the maker load from the CDN the first time
// they are needed: browsers that read QR codes themselves (BarcodeDetector) skip jsQR.
window.WashWizQR = (() => {
  const loaded = {};
  function load(src, name) {
    loaded[src] ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = () => resolve(window[name]);
      script.onerror = () => { delete loaded[src]; reject(new Error("The QR tools could not load. Check your connection.")); };
      document.head.append(script);
    });
    return loaded[src];
  }

  // The text in the first QR code found in the picture, or null.
  async function read(file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    if ("BarcodeDetector" in window) {
      try {
        const found = await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(canvas);
        if (found.length) return found[0].rawValue;
      } catch { /* fall back to jsQR */ }
    }
    const jsQR = await load("https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js", "jsQR");
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: "attemptBoth" })?.data || null;
  }

  // A square PNG of a QR code holding text, with a white border: { blob, url }.
  async function png(text) {
    const qrcode = await load("https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js", "qrcode");
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const cell = 8;
    const border = cell * 4;
    const size = qr.getModuleCount() * cell + border * 2;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size, size);
    context.fillStyle = "#000";
    for (let row = 0; row < qr.getModuleCount(); row++) {
      for (let col = 0; col < qr.getModuleCount(); col++) {
        if (qr.isDark(row, col)) context.fillRect(border + col * cell, border + row * cell, cell, cell);
      }
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    return { blob, url: canvas.toDataURL("image/png") };
  }

  return { read, png };
})();
