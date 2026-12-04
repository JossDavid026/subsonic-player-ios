const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { createGame, turnSnake, stepSnake, placeFood } = createLoader()('src/features/playlistSnake/engine.ts');
const playing = (total = 5) => ({ ...createGame(total, 8, () => 0), status: 'playing' });

test('comer una portada hace crecer la cola y avanza exactamente una canción', () => {
  const game = playing();
  game.food = { x: 5, y: 4 };
  const next = stepSnake(game, () => 0);
  assert.equal(next.eaten, 1);
  assert.equal(next.body.length, 4);
  assert.equal(next.status, 'playing');
  assert.ok(!next.body.some(cell => cell.x === next.food.x && cell.y === next.food.y));
  assert.equal(game.eaten, 0);
});

test('la última canción termina la partida sin pedir otra pista', () => {
  const game = playing(1);
  game.food = { x: 5, y: 4 };
  const next = stepSnake(game);
  assert.equal(next.status, 'won');
  assert.equal(next.food, null);
  assert.equal(stepSnake(next), next);
});

test('guarda dos giros rápidos y los aplica en casillas distintas sin invertir la marcha', () => {
  const game = playing();
  assert.equal(turnSnake(game, 'left'), game);
  const up = turnSnake(game, 'up');
  assert.equal(turnSnake(up, 'down'), up);
  const corner = turnSnake(up, 'left');
  assert.equal(turnSnake(corner, 'down'), corner);
  assert.deepEqual(stepSnake(up).body[0], { x: 4, y: 3 });
  assert.deepEqual(stepSnake(stepSnake(corner)).body[0], { x: 3, y: 3 });
});

test('chocar contra una pared o el cuerpo termina la partida', () => {
  assert.equal(stepSnake({ ...playing(), body: [{ x: 7, y: 4 }, { x: 6, y: 4 }] }).status, 'lost');
  assert.equal(stepSnake({ ...playing(), body: [{ x: 4, y: 4 }, { x: 5, y: 4 }, { x: 5, y: 5 }] }).status, 'lost');
});

test('permite entrar a la casilla que la cola está abandonando', () => {
  const game = { ...playing(), body: [{ x: 4, y: 4 }, { x: 4, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 4 }] };
  assert.equal(stepSnake(game).status, 'playing');
});

test('pausa, inicio y reinicio conservan un estado inmóvil y predecible', () => {
  for (const status of ['ready', 'paused', 'lost', 'won']) {
    const game = { ...playing(), status };
    assert.equal(stepSnake(game), game);
    assert.equal(turnSnake(game, 'up'), game);
  }
  assert.equal(createGame(0).status, 'won');
});

test('la comida puede ocupar la última casilla libre sin bucles aleatorios', () => {
  assert.deepEqual(placeFood([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 2, () => 0.99), { x: 1, y: 1 });
  assert.equal(placeFood([{ x: 0, y: 0 }], 1), null);
});
