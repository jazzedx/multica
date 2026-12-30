export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Camera = Point & { scale: number };
export type ViewBounds = { left: number; top: number; right: number; bottom: number };
export const minZoom = 0.35;
export const maxZoom = 2.5;

export function limit(value: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(value, hi));
}
function offset(value: number, world: number, frame: number) {
  // Avoid losing the scene even after large drags on a trackpad.
  return world <= frame ? (frame - world) / 2 : limit(value, frame - world - 24, 24);
}
export function constrain(camera: Camera, scene: Size, box: Size, min = minZoom, max = maxZoom): Camera {
  const scale = limit(camera.scale, min, max);
  return {
    scale,
    x: offset(camera.x, scene.width * scale, box.width),
    y: offset(camera.y, scene.height * scale, box.height),
  };
}
export function fitCamera(
  scene: Size,
  box: Size,
  minimum = 0.67,
  maximum = 1.18,
  min = minZoom,
  max = maxZoom,
): Camera {
  const scale = limit(Math.min(box.width / scene.width, box.height / scene.height), minimum, maximum);
  return constrain({ x: 0, y: 0, scale }, scene, box, min, max);
}
export function zoomCamera(
  camera: Camera,
  next: number,
  center: Point,
  scene: Size,
  box: Size,
  min = minZoom,
  max = maxZoom,
): Camera {
  const scale = limit(next, min, max);
  const factor = scale / camera.scale;
  return constrain(
    { scale, x: center.x - (center.x - camera.x) * factor, y: center.y - (center.y - camera.y) * factor },
    scene,
    box,
    min,
    max,
  );
}
export function visit(
  camera: Camera,
  target: Point,
  scene: Size,
  box: Size,
  minimum = 0,
  min = minZoom,
  max = maxZoom,
): Camera {
  const scale = Math.max(camera.scale, minimum);
  return constrain(
    { x: box.width / 2 - target.x * scale, y: box.height / 2 - target.y * scale, scale },
    scene,
    box,
    min,
    max,
  );
}
export function cameraBounds(camera: Camera, box: Size): ViewBounds {
  return {
    left: -camera.x / camera.scale,
    top: -camera.y / camera.scale,
    right: (box.width - camera.x) / camera.scale,
    bottom: (box.height - camera.y) / camera.scale,
  };
}
