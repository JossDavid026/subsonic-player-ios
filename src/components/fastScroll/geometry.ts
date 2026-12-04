export const HANDLE_HEIGHT = 48;
export const EDGE_INSET = 6;

export function isLongList(content: number, viewport: number) {
  return viewport > 0 && content >= 3 * viewport;
}

export function fraction(value: number, range: number) {
  return range > 0 ? Math.max(0, Math.min(1, value / range)) : 0;
}

export function handleTravel(viewport: number, obscured = 0) {
  return Math.max(0, viewport - obscured - HANDLE_HEIGHT - 2 * EDGE_INSET);
}

/** VirtualizedList caps its tail at the last measured cell without getItemLayout.
 * Use measured row heights and an estimate for rows that have yet to mount. */
export class RowGeometry {
  private heights = new Map<number, number>();
  private offsets: number[] = [0];
  private estimate = 74;
  header = 0;

  measure(index: number, height: number) {
    if (index < 0 || height <= 0 || this.heights.get(index) === height) return false;
    if (!this.heights.size) {
      this.estimate = height;
      this.offsets.length = 1;
    } else {
      this.offsets.length = Math.min(this.offsets.length, index + 1);
    }
    this.heights.set(index, height);
    return true;
  }

  readonly getItemLayout = (_: unknown, index: number) => {
    while (this.offsets.length <= index) {
      const previous = this.offsets.length - 1;
      this.offsets.push(this.offsets[previous] + (this.heights.get(previous) ?? this.estimate));
    }
    return { index, length: this.heights.get(index) ?? this.estimate, offset: this.header + this.offsets[index] };
  };
}
