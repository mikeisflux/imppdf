import test from 'node:test';
import assert from 'node:assert/strict';
import { knockoutWhiteBackground, findStickers } from '../src/lib/imposition-toolkit/stickers.ts';

function sheet(w: number, h: number) {
  const rgba = new Uint8Array(w * h * 4).fill(255);     // opaque white page
  const fill = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * w + x) * 4; rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255; }
  };
  return { rgba, fill };
}

test('knockoutWhiteBackground: the white page goes, a white sticker inside a border stays, white inside a sticker stays', () => {
  const w = 200, h = 200; const { rgba, fill } = sheet(w, h);
  fill(20, 20, 80, 80, 255, 80, 30);                    // orange sticker
  fill(110, 110, 180, 180, 20, 20, 20); fill(118, 118, 172, 172, 255, 255, 255);   // white sticker with an 8 px black border
  fill(20, 120, 80, 180, 0, 180, 230); fill(40, 140, 60, 160, 255, 255, 255);      // blue sticker with a white hole inside
  const touched = knockoutWhiteBackground(rgba, w, h);
  assert.ok(touched > 0);
  const a = (x: number, y: number) => rgba[(y * w + x) * 4 + 3]!;
  assert.equal(a(5, 5), 0, 'page corner: background');
  assert.equal(a(100, 100), 0, 'between stickers: background');
  assert.equal(a(50, 50), 255, 'orange sticker keeps its coverage');
  assert.equal(a(145, 145), 255, 'the white INSIDE the bordered sticker is not background');
  assert.equal(a(114, 145), 255, 'its border');
  assert.equal(a(50, 150), 255, 'white hole inside a sticker is not reachable from the edge → kept');
});

test('knockoutWhiteBackground: the ramp keeps anti-aliased edges soft and already-transparent pixels count as background', () => {
  const w = 60, h = 20; const { rgba, fill } = sheet(w, h);
  fill(10, 5, 30, 15, 0, 0, 0);
  // Light-gray edge pixels at the sticker's right side (lum 233 = halfway up the ramp)
  fill(30, 5, 31, 15, 233, 233, 233);
  // A transparent pixel region (an export with alpha) at the far right
  for (let y = 0; y < h; y++) for (let x = 50; x < 60; x++) rgba[(y * w + x) * 4 + 3] = 0;
  knockoutWhiteBackground(rgba, w, h);
  const a = (x: number, y: number) => rgba[(y * w + x) * 4 + 3]!;
  assert.equal(a(20, 10), 255);
  assert.ok(a(30, 10) > 100 && a(30, 10) < 160, `edge pixel ramps, got ${a(30, 10)}`);
  assert.equal(a(55, 10), 0);
});

test('findStickers: counts separate blobs, ignores specks, boxes them', () => {
  const w = 400, h = 400; const { rgba, fill } = sheet(w, h);
  fill(20, 20, 120, 120, 255, 0, 0);
  fill(200, 20, 380, 100, 0, 255, 0);
  fill(20, 200, 200, 380, 0, 0, 255);
  fill(300, 300, 302, 302, 0, 0, 0);                    // a speck
  knockoutWhiteBackground(rgba, w, h);
  const st = findStickers(rgba, w, h, 0.0005, 2);
  assert.equal(st.length, 3);
  assert.deepEqual(st.map((b) => [b.x, b.y, b.w, b.h]), [[20, 20, 100, 100], [200, 20, 180, 80], [20, 200, 180, 180]]);
});

test('imageDpi / imageToPdfAtSize: a PNG with pHYs lands at its own size, one without at 300 dpi', async () => {
  const { createCanvas } = await import('@napi-rs/canvas');
  const { PDFDocument } = await import('pdf-lib');
  const { imageDpi, imageToPdfAtSize } = await import('../src/lib/imposition-toolkit/impose.ts');
  const c = createCanvas(600, 300); c.getContext('2d').fillRect(0, 0, 10, 10);
  const plain = new Uint8Array(c.toBuffer('image/png'));
  assert.equal(imageDpi(plain), null);
  const size = (await PDFDocument.load(await imageToPdfAtSize(plain, 'image/png'))).getPage(0).getSize();
  assert.ok(Math.abs(size.width - 600 / 300 * 72) < 0.01 && Math.abs(size.height - 300 / 300 * 72) < 0.01, 'no pHYs → 300 dpi');
  // Splice a pHYs chunk (150 dpi = 5906 px/m) after IHDR.
  const ppm = Math.round(150 / 0.0254);
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  // CRC over type+data
  let crc = 0xffffffff; for (let i = 4; i < 17; i++) { crc ^= chunk[i]!; for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
  dv.setUint32(17, (crc ^ 0xffffffff) >>> 0);
  const withPhys = new Uint8Array(plain.length + chunk.length);
  withPhys.set(plain.subarray(0, 33), 0); withPhys.set(chunk, 33); withPhys.set(plain.subarray(33), 33 + chunk.length);
  assert.ok(Math.abs(imageDpi(withPhys)! - 150) < 0.1);
  const s2 = (await PDFDocument.load(await imageToPdfAtSize(withPhys, 'image/png'))).getPage(0).getSize();
  assert.ok(Math.abs(s2.width - 600 / 150 * 72) < 0.05, `pHYs 150 dpi → 4 in wide, got ${s2.width / 72}`);
});

test('mirrorRgba: left-to-right, every channel, odd and even widths', async () => {
  const { mirrorRgba } = await import('../src/lib/imposition-toolkit/stickers.ts');
  for (const w of [4, 5]) {
    const rgba = new Uint8Array(w * 2 * 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; rgba[i] = x; rgba[i + 1] = 100 + x; rgba[i + 2] = y; rgba[i + 3] = 200 + x; }
    mirrorRgba(rgba, w, 2);
    for (let y = 0; y < 2; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, sx = w - 1 - x;
      assert.deepEqual(Array.from(rgba.subarray(i, i + 4)), [sx, 100 + sx, y, 200 + sx], `w=${w} x=${x}`);
    }
  }
});

test('stickerLayerPlanes: three spot-channel files, ink only in its own layer, never color in a mask file', async () => {
  const { stickerLayerPlanes } = await import('../src/lib/imposition-toolkit/stickers.ts');
  const w = 40, h = 20;
  const rgba = new Uint8Array(w * h * 4);           // transparent sheet
  for (let y = 5; y < 15; y++) for (let x = 10; x <= 30; x++) { const i = (y * w + x) * 4; rgba[i] = 255; rgba[i + 1] = 79; rgba[i + 2] = 31; rgba[i + 3] = x === 30 ? 128 : 255; }
  const L = stickerLayerPlanes(rgba, w, h, { chokePx: 2 });
  assert.equal(L.spp, 6);
  const at = (p: Uint8Array, x: number, y: number) => Array.from(p.subarray((y * w + x) * 6, (y * w + x) * 6 + 6));
  // Color file: the art and its coverage, no spots anywhere.
  assert.deepEqual(at(L.color, 20, 10), [255, 79, 31, 255, 255, 255]);
  assert.deepEqual(at(L.color, 2, 2), [255, 255, 255, 0, 255, 255]);
  // White file: white RGB everywhere (no CMYK), W1 full ink inside, choked 2 px at the edge, V1 never.
  assert.deepEqual(at(L.white, 20, 10), [255, 255, 255, 255, 0, 255]);
  assert.deepEqual(at(L.white, 10, 10), [255, 255, 255, 0, 255, 255], 'edge pixel choked: no white, no coverage');
  assert.deepEqual(at(L.white, 2, 2), [255, 255, 255, 0, 255, 255]);
  // Varnish file: white RGB, V1 full inside and unchoked at the edge, soft edge kept, W1 never.
  assert.deepEqual(at(L.varnish, 20, 10), [255, 255, 255, 255, 255, 0]);
  assert.deepEqual(at(L.varnish, 10, 10), [255, 255, 255, 255, 255, 0], 'unchoked at the edge');
  assert.deepEqual(at(L.varnish, 30, 10), [255, 255, 255, 128, 255, 127], 'soft edge kept');
  assert.deepEqual(at(L.varnish, 2, 2), [255, 255, 255, 0, 255, 255]);
  // Nothing but white RGB in the two mask files, anywhere.
  for (const p of [L.white, L.varnish]) for (let i = 0; i < w * h; i++) assert.ok(p[i * 6] === 255 && p[i * 6 + 1] === 255 && p[i * 6 + 2] === 255);
});
