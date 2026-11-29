/**
 * How much a terminal screen must shrink to fit a box, never above 1: a view following a larger
 * session shows all of it, smaller (SDD-028 follow sizing).
 */
export function followScale(
  content: { width: number; height: number },
  box: { width: number; height: number },
): number {
  if (content.width <= 0 || content.height <= 0 || box.width <= 0 || box.height <= 0) return 1;
  return Math.min(1, box.width / content.width, box.height / content.height);
}
