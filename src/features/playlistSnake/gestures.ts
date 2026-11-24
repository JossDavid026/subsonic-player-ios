import type { Direction } from './engine';

/** Lee tramos cortos del movimiento, también al doblar sin levantar el dedo. */
export class SnakeSwipe {
  private anchorX = 0;
  private anchorY = 0;

  reset(x = 0, y = 0) {
    this.anchorX = x;
    this.anchorY = y;
  }

  move(x: number, y: number): Direction | null {
    const dx = x - this.anchorX;
    const dy = y - this.anchorY;
    const horizontal = Math.abs(dx);
    const vertical = Math.abs(dy);
    if (Math.max(horizontal, vertical) < 12) return null;
    // Una diagonal ambigua espera hasta que el dedo marque un eje claramente.
    if (Math.max(horizontal, vertical) < Math.min(horizontal, vertical) * 1.2) return null;
    this.reset(x, y);
    return horizontal > vertical ? dx > 0 ? 'right' : 'left' : dy > 0 ? 'down' : 'up';
  }
}
