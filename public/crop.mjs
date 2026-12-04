// Where the picture sits behind the circle: a scale and an offset, kept so the circle is always
// covered. Pure arithmetic in a file of its own, so the geometry can be checked on its own.
export const CROP_MAX_ZOOM = 4;
export function cropFit(imgW, imgH, box) {
  // The smallest scale that still fills the frame. Below this you would see empty corners.
  return imgW && imgH ? box / Math.min(imgW, imgH) : 1;
}
// Faces sit above the middle of a portrait far more often than not, so a tall photo opens a
// little high rather than framed on somebody's chin.
export function cropStart(imgW, imgH, box) {
  const scale = cropFit(imgW, imgH, box);
  const slack = Math.max(0, (imgH * scale - box) / 2);
  return { scale, x: 0, y: imgH > imgW * 1.1 ? Math.round(slack * 0.35) : 0 };
}
export function cropClamp(view, imgW, imgH, box) {
  const min = cropFit(imgW, imgH, box);
  const scale = Math.min(Math.max(view.scale, min), min * CROP_MAX_ZOOM);
  const w = imgW * scale;
  const h = imgH * scale;
  // The image can never pull away from an edge of the frame.
  const maxX = Math.max(0, (w - box) / 2);
  const maxY = Math.max(0, (h - box) / 2);
  return {
    scale,
    x: Math.min(Math.max(view.x, -maxX), maxX),
    y: Math.min(Math.max(view.y, -maxY), maxY),
  };
}
// Turn the on-screen view into the source rectangle to copy out of the original.
export function cropRect(view, imgW, imgH, box) {
  const v = cropClamp(view, imgW, imgH, box);
  const side = box / v.scale;
  return {
    sx: (imgW - side) / 2 - v.x / v.scale,
    sy: (imgH - side) / 2 - v.y / v.scale,
    side,
  };
}
