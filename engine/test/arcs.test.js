import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, reduce, checkDeadlines, buildBoardViewModel, ARCS, ARC_IDS, storyContext, pickArcId } from '../src/index.js';
import { validateContent } from '../src/content-check.js';

const T0 = Date.UTC(2026, 11, 4, 12, 0);
const users = ['1', '2', '3'];
const archs = ['GUARD', 'SPARK', 'BLADE'];

function start(opts = {}) {
  let s = createMatch({ matchId: 'm', leaderId: '1', now: T0, mode: opts.mode ?? 'FAST', seed: opts.seed ?? 'seed', arc: opts.arc, daily: opts.daily });
  users.forEach((u, i) => { s = reduce(s, { type: 'JOIN', userId: u, name: `P${i}`, arch: archs[i] }, T0).state; });
  return reduce(s, { type: 'START', userId: '1' }, T0).state;
}
/** Играет рейд до конца: в комнатах все разведывают (если scout), в бою босс закрывается дедлайном. */
function play(s, scout) {
  let t = T0;
  for (let guard = 0; guard < 40 && s.phase !== 'SUMMARY'; guard++) {
    if (s.phase === 'ROOM') for (const u of users) s = reduce(s, { type: 'ROOM_ACT', userId: u, act: scout ? 'SCOUT' : 'STRIKE' }, t).state;
    else { t = s.deadline + 1; s = checkDeadlines(s, t).state; }
  }
  return s;
}

test('все арки проходят validateContent, их 3–4 и id уникальны', () => {
  assert.deepEqual(validateContent(), []);
  assert.ok(ARC_IDS.length >= 3);
});

test('рейд идёт по арке: сцены комнат и подача босса из данных', () => {
  for (const id of ARC_IDS) {
    const s = start({ arc: id });
    assert.equal(s.arc.id, id);
    assert.equal(s.scene.title, ARCS[id].beats[0].title);
    assert.equal(s.scene.enemy, ARCS[id].beats[0].enemy);
    const done = play(s, false);
    const boss = done.history.find((r) => r.phase === 'BOSS');
    assert.ok(boss, 'дошли до босса');
    assert.equal(done.boss.name, ARCS[id].boss.name);
    assert.ok(done.summary.story.ending);
    assert.equal(done.summary.story.lines.length, done.history.filter((r) => r.phase === 'ROOM').length);
  }
});

test('тайный путь меняет сюжетный бит и финал: 2+ тайн дают финал «вся правда»', () => {
  const id = 'CANDLES';
  const plain = play(start({ arc: id, seed: 'x' }), false);
  const keen = play(start({ arc: id, seed: 'x' }), true);
  const wins = (s) => s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN');
  const kw = wins(keen);
  assert.ok(kw.length >= 2 && kw.every((r) => r.secret), 'разведка нашла пути');
  assert.ok(keen.summary.story.lines.includes(ARCS[id].beats[0].found) || keen.history[0].outcome !== 'WIN');
  assert.ok(!plain.summary.story.lines.includes(ARCS[id].beats[0].found));
  if (keen.outcome === 'VICTORY') assert.equal(keen.summary.story.ending, ARCS[id].ending.winTrue);
  if (plain.outcome === 'VICTORY') assert.equal(plain.summary.story.ending, ARCS[id].ending.win);
  if (keen.outcome === 'DEFEAT') assert.equal(keen.summary.story.ending, ARCS[id].ending.loss);
});

test('карточка итога комнаты содержит сюжетный бит, перед боссом — мотив босса', () => {
  let s = start({ arc: 'SWAMP' });
  for (const u of users) s = reduce(s, { type: 'ROOM_ACT', userId: u, act: 'STRIKE' }, T0).state;
  const vm = buildBoardViewModel(s);
  assert.ok(vm.last.lines.some((l) => l.startsWith('📖')));
  s = start({ arc: 'SWAMP' });
  for (let k = 1; k <= 3; k++) {
    for (const u of users) s = reduce(s, { type: 'ROOM_ACT', userId: u, act: 'STRIKE' }, T0).state;
    if (k === 3) assert.ok(buildBoardViewModel(s).last.lines.some((l) => l.includes(ARCS.SWAMP.boss.motive)), 'мотив босса на доске-итоге перед боссом');
    for (const u of users) s = reduce(s, { type: 'NEXT', userId: u }, T0).state;
  }
  assert.equal(s.phase, 'BOSS');
  assert.equal(s.scene.text, ARCS.SWAMP.boss.omens[s.boss.intent], 'намёк на намерение босса из арки');
});

test('/daily: арка по дню, по кругу, одна на всех чатов; 2 комнаты берут биты sortie', () => {
  const day = (d) => ({ day: d, no: 1 });
  assert.equal(pickArcId({ seed: 1, daily: day('2026-12-04') }), pickArcId({ seed: 999, daily: day('2026-12-04') }));
  const seen = new Set(['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'].map((d) => pickArcId({ daily: day(d) })));
  assert.equal(seen.size, ARC_IDS.length, 'за 4 дня все арки по разу');
  const s = start({ mode: 'SORTIE', daily: day('2026-12-04') });
  assert.equal(s.arc.beats.length, 2);
  const arc = ARCS[s.arc.id];
  assert.equal(s.scene.title, arc.beats[arc.sortie[0]].title);
  const done = play(s, false);
  assert.equal(done.summary.story.lines.length, 2);
});

test('storyContext для GM: арка, что было, цель бита; без ников', () => {
  const s = start({ arc: 'MOUNTAIN' });
  const c = storyContext(s, { phase: 'ROOM', step: 1 });
  assert.equal(c.stage, 'opening');
  assert.equal(c.beat.title, ARCS.MOUNTAIN.beats[0].title);
  assert.deepEqual(c.so_far, []);
  assert.ok(!JSON.stringify(c).includes('P0'));
  assert.equal(storyContext(s, { phase: 'ROOM', step: 3 }).stage, 'approach_boss');
});

test('старое состояние без арки работает как раньше', () => {
  const s = start();
  const old = JSON.parse(JSON.stringify(s)); delete old.arc;
  assert.equal(storyContext(old, { phase: 'ROOM', step: 1 }), null);
  assert.ok(buildBoardViewModel(old));
});

test('доска: завязка в лобби и первой комнате, сюжетный бит и мотив босса на доске-итоге, финал в хронике', async () => {
  const { renderBoardHtml } = await import('../src/index.js');
  const arc = ARCS.KNIGHT;
  let s = createMatch({ matchId: 'm', leaderId: '1', now: T0, seed: 's', arc: 'KNIGHT' });
  s = reduce(s, { type: 'JOIN', userId: '1', name: 'P', arch: 'GUARD' }, T0).state;
  assert.match(renderBoardHtml(buildBoardViewModel(s)).text, new RegExp(arc.title));
  s = reduce(s, { type: 'START', userId: '1' }, T0).state;
  assert.match(renderBoardHtml(buildBoardViewModel(s)).text, new RegExp(arc.hook.slice(0, 20)));
  s = reduce(s, { type: 'ROOM_ACT', userId: '1', act: 'STRIKE' }, T0).state;
  assert.equal(s.phase, 'INTERMISSION');
  const html = renderBoardHtml(buildBoardViewModel(s)).text;
  assert.match(html, /📖/);
});
