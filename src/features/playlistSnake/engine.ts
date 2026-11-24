export type Direction = 'up' | 'down' | 'left' | 'right';
export type Cell = { x: number; y: number };
export type SnakeStatus = 'ready' | 'playing' | 'paused' | 'lost' | 'won';
export interface SnakeGame {
  size: number;
  body: Cell[];
  direction: Direction;
  queuedDirections: Direction[];
  food: Cell | null;
  eaten: number;
  total: number;
  status: SnakeStatus;
}

const offsets: Record<Direction, Cell> = {
  up: { x: 0, y: -1 }, down: { x: 0, y: 1 },
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
};
const opposite: Record<Direction, Direction> = { up: 'down', down: 'up', left: 'right', right: 'left' };
const sameCell = (first: Cell, second: Cell) => first.x === second.x && first.y === second.y;

export function placeFood(body: Cell[], size: number, random = Math.random): Cell | null {
  const free: Cell[] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const cell = { x, y };
    if (!body.some(segment => sameCell(segment, cell))) free.push(cell);
  }
  if (!free.length) return null;
  return free[Math.min(free.length - 1, Math.max(0, Math.floor(random() * free.length)))];
}

export function createGame(total: number, size = 12, random = Math.random): SnakeGame {
  const center = Math.floor(size / 2);
  const body = [0, 1, 2].map(offset => ({ x: center - offset, y: center }));
  return {
    size, body, direction: 'right', queuedDirections: [],
    food: total > 0 ? placeFood(body, size, random) : null,
    eaten: 0, total, status: total > 0 ? 'ready' : 'won',
  };
}

export function turnSnake(game: SnakeGame, direction: Direction): SnakeGame {
  // Guarda dos esquinas rápidas y ejecuta una por casilla, sin invertir la marcha.
  const lastDirection = game.queuedDirections.at(-1) || game.direction;
  if (game.status !== 'playing' || game.queuedDirections.length >= 2 || direction === lastDirection || direction === opposite[lastDirection]) return game;
  return { ...game, queuedDirections: [...game.queuedDirections, direction] };
}

export function stepSnake(game: SnakeGame, random = Math.random): SnakeGame {
  if (game.status !== 'playing') return game;
  const direction = game.queuedDirections[0] || game.direction;
  const offset = offsets[direction];
  const head = { x: game.body[0].x + offset.x, y: game.body[0].y + offset.y };
  const eating = !!game.food && sameCell(head, game.food);
  // La cola deja libre su casilla en este mismo paso, salvo al crecer.
  const occupied = eating ? game.body : game.body.slice(0, -1);
  if (head.x < 0 || head.y < 0 || head.x >= game.size || head.y >= game.size || occupied.some(cell => sameCell(cell, head))) {
    return { ...game, direction, queuedDirections: [], status: 'lost' };
  }
  const body = [head, ...game.body];
  if (!eating) body.pop();
  const eaten = game.eaten + (eating ? 1 : 0);
  // Las playlists pueden superar el número de casillas. Limitar la cola permite
  // completarlas sin declarar una victoria antes de comer todas las canciones.
  if (body.length > Math.floor(game.size * game.size * 0.6)) body.pop();
  const won = eaten >= game.total;
  return {
    ...game, body, eaten, direction, queuedDirections: won ? [] : game.queuedDirections.slice(1),
    food: won ? null : eating ? placeFood(body, game.size, random) : game.food,
    status: won ? 'won' : 'playing',
  };
}

export function stepInterval(eaten: number, relaxed = false): number {
  return Math.max(relaxed ? 210 : 125, (relaxed ? 380 : 280) - Math.floor(eaten / 3) * 12);
}
