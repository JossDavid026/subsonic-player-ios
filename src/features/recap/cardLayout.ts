export const cardFormats = {
  story: { label: 'Historia', width: 1080, height: 1920, layoutHeight: 640 },
  square: { label: 'Cuadrada', width: 1080, height: 1080, layoutHeight: 360 },
};
export type CardFormat = keyof typeof cardFormats;

export function cardTextLines(text: string, fontSize: number, width: number, maxLines: number) {
  const chars = Array.from(text.normalize('NFC').replace(/\s+/gu, ' ').trim());
  const widthOf = (char: string) => fontSize * (/\p{Mark}/u.test(char) ? 0
    : /[ilI1.,:;'| !]/.test(char) ? 0.36
    : /[MW@%&]/.test(char) ? 0.98
    : /[^\u0020-\u024f]/u.test(char) ? 1.1 : 0.7);
  const lines: string[] = [];
  let start = 0;
  while (start < chars.length && lines.length < maxLines) {
    let end = start;
    let used = 0;
    let space = -1;
    while (end < chars.length && used + widthOf(chars[end]) <= width) {
      if (chars[end] === ' ') space = end;
      used += widthOf(chars[end++]);
    }
    if (end === chars.length) {
      lines.push(chars.slice(start).join(''));
      break;
    }
    if (lines.length === maxLines - 1) {
      while (end > start && used + widthOf('…') > width) used -= widthOf(chars[--end]);
      lines.push(chars.slice(start, end).join('').trimEnd() + '…');
      break;
    }
    const boundary = space > start ? space : Math.max(start + 1, end);
    lines.push(chars.slice(start, boundary).join('').trimEnd());
    start = chars[boundary] === ' ' ? boundary + 1 : boundary;
  }
  return lines;
}
