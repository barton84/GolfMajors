// The geometry behind the photo cropper. The circle must always be covered, the picture must
// never pull away from an edge, and what is on screen has to be what gets saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CROP_MAX_ZOOM, cropFit, cropStart, cropClamp, cropRect } from '../public/crop.mjs';

const BOX = 300;

test('the starting scale is the smallest that still fills the frame', () => {
  assert.equal(cropFit(1200, 1200, 300), 0.25);   // square: the whole picture
  assert.equal(cropFit(900, 1200, 300), 1 / 3);   // portrait: driven by the narrow side
  assert.equal(cropFit(1600, 900, 300), 1 / 3);   // landscape: same
  assert.equal(cropFit(0, 0, 300), 1);            // nothing to measure
});

test('a tall photo opens a little above centre, a square one dead centre', () => {
  const tall = cropStart(900, 1200, BOX);
  assert.ok(tall.y > 0, 'shifted down, which shows more of the top');
  const slack = (1200 * cropFit(900, 1200, BOX) - BOX) / 2;
  assert.equal(tall.y, Math.round(slack * 0.35));
  assert.equal(cropStart(1200, 1200, BOX).y, 0);
  assert.equal(cropStart(1600, 900, BOX).y, 0, 'a landscape photo has no vertical slack to use');
  assert.equal(cropStart(1600, 900, BOX).x, 0);
});

test('you cannot zoom out past the frame or in past the limit', () => {
  const fit = cropFit(900, 1200, BOX);
  assert.equal(cropClamp({ scale: 0.0001, x: 0, y: 0 }, 900, 1200, BOX).scale, fit);
  assert.equal(cropClamp({ scale: 99, x: 0, y: 0 }, 900, 1200, BOX).scale, fit * CROP_MAX_ZOOM);
});

test('the picture cannot be dragged away from an edge', () => {
  const fit = cropFit(900, 1200, BOX);
  const slack = (1200 * fit - BOX) / 2;
  // Dragged far past the bottom, it stops exactly at the edge.
  assert.equal(cropClamp({ scale: fit, x: 0, y: 9999 }, 900, 1200, BOX).y, slack);
  assert.equal(cropClamp({ scale: fit, x: 0, y: -9999 }, 900, 1200, BOX).y, -slack);
  // At the fitting scale a portrait has no sideways room at all.
  assert.equal(cropClamp({ scale: fit, x: 9999, y: 0 }, 900, 1200, BOX).x, 0);
  // Zoom in and sideways room appears.
  assert.ok(cropClamp({ scale: fit * 2, x: 9999, y: 0 }, 900, 1200, BOX).x > 0);
});

test('the saved rectangle is square, inside the picture, and matches the frame', () => {
  for (const [w, h] of [[900, 1200], [1600, 900], [1200, 1200], [400, 4000]]) {
    for (const zoom of [1, 1.7, CROP_MAX_ZOOM]) {
      for (const [x, y] of [[0, 0], [500, -500], [-9999, 9999]]) {
        const fit = cropFit(w, h, BOX);
        const r = cropRect({ scale: fit * zoom, x, y }, w, h, BOX);
        assert.ok(r.side > 0);
        assert.ok(r.sx >= -0.001 && r.sy >= -0.001, `${w}x${h} zoom ${zoom}: starts inside`);
        assert.ok(r.sx + r.side <= w + 0.001, `${w}x${h} zoom ${zoom}: ends inside horizontally`);
        assert.ok(r.sy + r.side <= h + 0.001, `${w}x${h} zoom ${zoom}: ends inside vertically`);
      }
    }
  }
});

test('at the fitting scale a square photo is copied whole', () => {
  const r = cropRect({ scale: cropFit(1200, 1200, BOX), x: 0, y: 0 }, 1200, 1200, BOX);
  assert.equal(Math.round(r.sx), 0);
  assert.equal(Math.round(r.sy), 0);
  assert.equal(Math.round(r.side), 1200);
});

test('a portrait at the fitting scale takes a square the width of the photo', () => {
  const r = cropRect({ scale: cropFit(900, 1200, BOX), x: 0, y: 0 }, 900, 1200, BOX);
  assert.equal(Math.round(r.side), 900);
  assert.equal(Math.round(r.sx), 0);
  assert.equal(Math.round(r.sy), 150, 'centred top to bottom');
});

test('dragging down moves the copied square up the picture', () => {
  const fit = cropFit(900, 1200, BOX);
  const still = cropRect({ scale: fit, x: 0, y: 0 }, 900, 1200, BOX);
  const moved = cropRect({ scale: fit, x: 0, y: 30 }, 900, 1200, BOX);
  assert.ok(moved.sy < still.sy, 'showing more of the top');
  assert.equal(Math.round(still.sy - moved.sy), Math.round(30 / fit));
});

test('zooming in halves the copied square without moving its centre', () => {
  const fit = cropFit(1200, 1200, BOX);
  const wide = cropRect({ scale: fit, x: 0, y: 0 }, 1200, 1200, BOX);
  const close = cropRect({ scale: fit * 2, x: 0, y: 0 }, 1200, 1200, BOX);
  assert.equal(Math.round(close.side), Math.round(wide.side / 2));
  assert.equal(Math.round(close.sx + close.side / 2), Math.round(wide.sx + wide.side / 2));
  assert.equal(Math.round(close.sy + close.side / 2), Math.round(wide.sy + wide.side / 2));
});

test('a very long photo still produces a usable square', () => {
  const r = cropRect({ scale: cropFit(400, 4000, BOX), x: 0, y: 0 }, 400, 4000, BOX);
  assert.equal(Math.round(r.side), 400);
  assert.ok(r.sy > 1700 && r.sy < 1900, 'taken from the middle of the strip');
});
