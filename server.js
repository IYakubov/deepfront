// ═══════════════════════════════════════════════════════
//  ОПГ (Огонь по готовности) — combined-arms 3D browser battle
//  Express + Socket.io: 6-digit rooms, lobby, vehicles, tickets, damage authority
// ═══════════════════════════════════════════════════════
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 10000, pingTimeout: 30000 });

// models, textures and sounds are cached by the browser (the game asks for them with a version number)
app.use('/models', express.static(path.join(__dirname, 'public/models'), { maxAge: '30d', immutable: true }));
app.use('/audio', express.static(path.join(__dirname, 'public/audio'), { maxAge: '30d' }));
// the page and the game code: always ask the server whether there is a newer version (Railway builds stamp the files
// with an old date, so without this a browser keeps running last week's game.js for days)
app.use(express.static(path.join(__dirname, 'public'), { lastModified: false, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules/three/build'), { maxAge: '7d' }));
app.use('/vendor/three-addons', express.static(path.join(__dirname, 'node_modules/three/examples/jsm'), { maxAge: '7d' }));

const PORT = process.env.PORT || 3000;

// ── game constants (keep in sync with client) ──
const MAX_PLAYERS = 16;
const MATCH_TIME = 60 * 60;      // safety cap, seconds; normally a match ends when one side has no machines left
const HP = { tank: 120, jeep: 50, plane: 70, ship: 260, gunner: 40, icbm: 90, drone: 8, soldier: 30, moto: 35 };
const MACHINES = 17;             // per team; machine-gun posts, drones and foot soldiers don't count
const NOT_MACHINE = new Set(['gunner', 'drone', 'soldier']);
const PFX = { soldier: 'a' };     // vid prefix (ship already uses 's')
const SKIN_HP = { harley: 45, b2: 130, heli: 95, uav: 60 };   // the UAV: two rockets bring it down   // the Apache: armoured, but a Hellfire or two bring it down   // the Harley survives one shotgun blast (a moto takes 35)
// repair hangar per base (team 0; team 1 mirrored in x): one machine at a time, 60 s, can be destroyed
const HANGAR = { x: -1195, z: -75, hx: 18, hz: 15, hp: 120 };   // as tough as a tank
const REPAIR_T = 60;
const REPAIRABLE = new Set(['tank', 'jeep', 'plane', 'moto']);
// base layout for team 0 (west); team 1 is mirrored in x
const LAYOUT = [
  ['tank', -1110, -10, Math.PI / 2], ['tank', -1110, 25, Math.PI / 2], ['tank', -1110, 60, Math.PI / 2],
  ['tank', -1070, 5, Math.PI / 2],
  ['tank', -1070, 45, Math.PI / 2, 'kv2'], ['tank', -1030, 25, Math.PI / 2, 'kv2'],   // two KV-2 heavy tanks: slow, but 150 a shot
  ['jeep', -1170, 150, Math.PI / 2], ['jeep', -1150, 165, Math.PI / 2], ['jeep', -1130, 180, Math.PI / 2],
  ['jeep', -1110, 200, Math.PI / 2, 'l9'],              // Li Auto L9 with a roof machine gun
  // aircraft on the three arms of the E-shaped apron south of the runway, noses towards the runway
  ['plane', -1170, -345, 0], ['plane', -1050, -345, 0],
  ['plane', -1110, -345, 0, 'b2'],                      // B-2 Spirit: 80 bombs, invisible to ПВО
  // AH-64D Apache attack helicopters on their own pads, out on the far side of the base from the runway
  ['plane', -1430, 250, Math.PI / 2, 'heli'], ['plane', -1430, 205, Math.PI / 2, 'heli'],
  // the reconnaissance UAV, parked on the apron beside the jets: it flies by itself on orders, high, unseen by ПВО
  ['plane', -990, -345, 0, 'uav'],                     // on its own apron arm, inside its concrete shelter
  ['ship', -1260, 560, 0.25], ['ship', -1150, 590, 0.25],
  ['drone', -1185, 14, Math.PI / 2], ['drone', -1185, 22, Math.PI / 2],
  ['moto', -1235, 75, Math.PI / 2], ['moto', -1235, 90, Math.PI / 2],
  ['moto', -1235, 105, Math.PI / 2, 'harley'],          // the biker on the Harley with a pump shotgun (no sidecar)
  ['gunner', -985, 40, Math.PI / 2], ['gunner', -1010, 215, Math.PI / 2], ['gunner', -1150, 405, 0],
];

const MAPS = ['valley', 'ice', 'storm', 'canyon', 'ruins'];
// neutral animals: 20 dogs, six raptor packs (3, 4, 3, 3, 4, 3), 8 goose snipers. Nobody's side; the host's browser moves them.
const ANIMAL_HP = { dog: 40, dino: 120, goose: 60 };
const GOOSE_DMG = { soldier: 30, gunner: 20, moto: 15, jeep: 12, drone: 8, plane: 8, icbm: 5, tank: 4, ship: 3 };
function makeAnimals(map) {
  if (map === 'mars') return [];                       // nothing lives on Mars
  const list = [];
  for (let i = 0; i < 20; i++) list.push(['dog', 0]);
  [3, 4, 3, 3, 4, 3].forEach((n, g) => { for (let i = 0; i < n; i++) list.push(['dino', g + 1]); });
  for (let i = 0; i < 8; i++) list.push(['goose', 0]);
  return list.map(([kind, grp], id) => ({ id, kind, grp, hp: ANIMAL_HP[kind], max: ANIMAL_HP[kind], alive: true, st: null, lastFire: 0 }));
}       // Долина, Ледяной остров, Ночной шторм (no ships)
const rooms = new Map();

function newCode() {
  let c;
  do { c = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(c));
  return c;
}
function cleanName(n) {
  n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 14);
  return n || 'Боец' + Math.floor(Math.random() * 90 + 10);
}
// Ледяной остров: the blue airfield is on the south side of its base and its harbour further south
function iceBlueSpot(type, x, z, skin) {
  if (type === 'plane' && skin !== 'heli') return 120 - z;       // the helipads stay where they are
  if (type === 'ship') return z + 260;
  if (type === 'gunner' && z > 300) return 490;          // the coastal gun, clear of the runway
  return z;
}
function makeVehicles(map) {
  const vs = [];
  for (const team of [0, 1]) {
    const count = {};
    for (const [type, x, z, yaw, skin] of LAYOUT) {
      if ((map === 'storm' || map === 'mars' || map === 'canyon' || map === 'ruins') && type === 'ship') continue;   // no sea: no ships
      if (map === 'mars' && skin === 'b2') continue;          // no B-2 on Mars
      const ck = skin || type;
      count[ck] = (count[ck] || 0) + 1;
      const isle = map === 'ice' || map === 'storm';
      // blue mirrors red in x; on the island maps its airfield is also mirrored in z (planes then face the other way)
      const sp = team === 0 ? { x, z, yaw } : { x: -x, z: isle ? iceBlueSpot(type, x, z, skin) : z, yaw: isle && type === 'plane' && skin !== 'heli' ? Math.PI + yaw : -yaw };
      vs.push({ vid: `${team}${skin === 'harley' ? 'h' : skin === 'b2' ? 'b' : skin === 'heli' ? 'c' : skin === 'uav' ? 'u' : skin === 'kv2' ? 'k' : skin ? 'l' : PFX[type] || type[0]}${count[ck]}`, team, type, skin: skin || null, n: count[ck], hp: SKIN_HP[skin] || HP[type], max: SKIN_HP[skin] || HP[type], alive: true, driver: null, ammo: type === 'icbm' ? 2 : 0, spent: false, spawn: sp, st: null, respawnAt: 0, lastHitBy: null, lastHitAt: 0 });
    }
  }
  return vs;
}
// ── bots: computer players. The host picks how many per team in the lobby; in battle each one takes a ground machine
// of its team (tank first, then jeep, then motorcycle), and when it is destroyed takes the next free one a few seconds later.
// Their machines are driven by the browser of a player who has the game open (the same one that moves the animals).
const BOT_NAMES = ['Беркут', 'Сокол', 'Гром', 'Кобра', 'Тайфун', 'Вихрь', 'Ястреб', 'Медведь', 'Волк', 'Рысь', 'Кречет', 'Буран', 'Шквал', 'Сапсан', 'Барс', 'Кондор', 'Гюрза', 'Таран', 'Ураган', 'Варяг'];
const BOT_MAX = 12, BOT_TYPES = ['tank', 'jeep', 'moto', 'plane', 'ship', 'drone', 'gunner'];
// which machine a bot takes next: ground first, then the Apache, jets, ships, the B-2, FPV drones, MG nests.
// A team that has lost its ground machines keeps fighting with whatever is left.
// The pick adapts: a machine type that keeps dying is used less, and what killed it is answered with its counter
// (a camping tank gets the Apache and the jets, aircraft get the machine-gun jeeps and fighters).
const kindOf = x => x.skin === 'heli' ? 'heli' : x.skin === 'b2' ? 'b2' : x.skin === 'uav' ? 'uav' : x.type;
const BOT_BASE = { tank: 5, jeep: 3.5, moto: 2.5, heli: 4.5, plane: 4, ship: 3, b2: 3, drone: 1.2, gunner: 0.3 };
const BOT_COUNTER = {
  tank: { heli: 3.5, plane: 2, b2: 2, drone: 1.5 }, jeep: { tank: 2, heli: 2 }, moto: { tank: 2, heli: 2 }, gunner: { tank: 2, heli: 2.5 },
  heli: { jeep: 3, moto: 2, plane: 2.5 }, plane: { plane: 3, jeep: 2 }, ship: { plane: 2.5, heli: 2, b2: 2.5 }, drone: { jeep: 2, tank: 1 },
};
function botPick(r, b, free) {
  const now = Date.now(), mem = (r.botMem = r.botMem || [{ loss: [], killer: [] }, { loss: [], killer: [] }])[b.team];
  const recent = a => a.filter(e => now - e.t < 180000);
  let best = null, bs = -Infinity;
  for (const x of r.vehicles) {
    if (!free(x) || x.skin === 'harley' || x.skin === 'uav') continue;
    const k = kindOf(x);
    let sc = BOT_BASE[k] ?? 1;
    sc -= 1.6 * recent(mem.loss).filter(e => e.k === k).length;                       // it keeps getting killed in these
    for (const e of recent(mem.killer)) sc += ((BOT_COUNTER[e.k] || {})[k] || 0) * 0.8;   // answer what kills us
    if (r.vehicles.some(o => o.bot && o.team === b.team && o.alive && kindOf(o) === k)) sc -= 1;   // mix the force
    sc += Math.random() * 2;
    if (sc > bs) { bs = sc; best = x; }
  }
  return best;
}
// the host adds bots one by one (each with its own callsign) and removes any of them with ✕
function addBot(r, t) {
  r.bots = r.bots || [];
  if (r.bots.filter(b => b.team === t).length >= BOT_MAX) return;
  const used = new Set(r.bots.map(b => b.name));
  let name = BOT_NAMES.map(n => 'Бот ' + n).find(n => !used.has(n));
  for (let k = 2; !name; k++) name = BOT_NAMES.map(n => 'Бот ' + n + ' ' + k).find(n => !used.has(n));
  r.bots.push({ id: 'bot:' + crypto.randomBytes(4).toString('hex'), name, team: t, vid: null, kills: 0, deaths: 0, dmg: 0, bot: true, nextAt: 0 });
}
const botN = r => [0, 1].map(t => (r.bots || []).filter(b => b.team === t).length);
const getP = (r, id) => id ? r.players.get(id) || (r.bots || []).find(b => b.id === id) : null;
function botTick(r) {
  if (!r.bots || !r.bots.length || r.state !== 'playing') return;
  const host = pickAnimHost(r), now = Date.now();
  let changed = false;
  for (const b of r.bots) {
    let v = b.vid && r.vehicles.find(x => x.vid === b.vid);
    if (v && (!v.alive || v.driver !== b.id)) { v = null; b.vid = null; }
    if (v) { if (v.auto !== host) { v.auto = host; changed = true; } continue; }
    if (!host || now < Math.max(b.nextAt, r.startAt)) continue;
    const free = x => x.team === b.team && x.alive && !x.spent && !x.driver && !x.gunner && !x.auto && BOT_TYPES.includes(x.type);
    const pick = botPick(r, b, free);
    if (!pick) continue;
    pick.driver = b.id; pick.bot = b.id; pick.auto = host; b.vid = pick.vid; changed = true;
  }
  if (changed) broadcastRoom(r);
}
function publicRoom(r) {
  return {
    code: r.code, title: r.title, hostId: r.hostId, animHost: r.animHost || null, state: r.state, mode: 'team', map: r.map || 'valley', seed: r.seed, tickets: r.tickets,
    timeLeft: r.endsAt && r.state === 'playing' ? Math.max(0, r.endsAt - Date.now()) : null,
    players: [...r.players.values(), ...(r.bots || [])].map(p => ({ id: p.id, name: p.name, team: p.team, away: !!p.away, vid: p.vid, kills: p.kills, deaths: p.deaths, dmg: Math.round(p.dmg), bot: !!p.bot })),
    botN: botN(r),
    vehicles: r.vehicles.map(v => ({ vid: v.vid, team: v.team, type: v.type, skin: v.skin || null, n: v.n, hp: v.hp, max: v.max, alive: v.alive, ammo: v.ammo, spent: v.spent, driver: v.driver, gunner: v.gunner || null, auto: v.auto || null, bot: v.bot || null, spawn: v.spawn, st: v.st, })),
    hangars: (r.hangars || []).map(h => ({ team: h.team, hp: h.hp, max: h.max, busy: h.busy, prog: h.prog })),
    animals: (r.animals || []).map(a => ({ id: a.id, kind: a.kind, grp: a.grp, hp: a.hp, max: a.max, alive: a.alive, st: a.st })),
  };
}
function countMachines(r) { r.tickets = [0, 1].map(t => r.vehicles.filter(v => v.team === t && v.alive && !v.spent && !NOT_MACHINE.has(v.type) && v.skin !== 'uav').length); }
function makeHangars() { return [0, 1].map(team => ({ team, x: team ? -HANGAR.x : HANGAR.x, z: HANGAR.z, hx: HANGAR.hx, hz: HANGAR.hz, hp: HANGAR.hp, max: HANGAR.hp, busy: null, prog: 0, from: 0, t0: 0 })); }
const hangarState = h => ({ team: h.team, hp: h.hp, max: h.max, busy: h.busy, prog: h.prog });
// once a second: the hangar takes the machine that has been parked inside longest and repairs it over 60 s
function hangarTick(r) {
  const now = Date.now();
  for (const h of r.hangars || []) {
    if (h.hp <= 0) continue;
    const inside = v => v.team === h.team && v.alive && REPAIRABLE.has(v.type) && v.st && Math.abs(v.st[0] - h.x) < h.hx - 1 && Math.abs(v.st[2] - h.z) < h.hz - 1 && Math.abs(v.st[6] || 0) < 1.5;
    for (const v of r.vehicles) if (v.team === h.team) { if (inside(v)) v.inHangar = v.inHangar || now; else v.inHangar = 0; }
    let cur = h.busy && r.vehicles.find(v => v.vid === h.busy);
    if (cur && cur.noRepair > now) { cur = null; h.busy = null; h.prog = 0; io.to(r.code).emit('hangar', hangarState(h)); }
    if (cur && !cur.inHangar) { io.to(r.code).emit('repair', { vid: cur.vid, state: 'left', prog: h.prog }); cur = null; h.busy = null; h.prog = 0; io.to(r.code).emit('hangar', hangarState(h)); }
    if (!cur) {
      const next = r.vehicles.filter(v => v.team === h.team && v.inHangar && v.hp < v.max && !(v.noRepair > now)).sort((a, b) => a.inHangar - b.inHangar)[0];
      if (!next) continue;
      cur = next; h.busy = next.vid; h.from = next.hp; h.t0 = now; h.prog = 0;
      io.to(r.code).emit('repair', { vid: next.vid, state: 'start', prog: 0 });
    }
    h.prog = Math.min(1, (now - h.t0) / 1000 / REPAIR_T);
    cur.hp = Math.round(h.from + (cur.max - h.from) * h.prog);
    io.to(r.code).emit('heal', { vid: cur.vid, hp: cur.hp, prog: h.prog });
    if (h.prog >= 1) { cur.hp = cur.max; io.to(r.code).emit('repair', { vid: cur.vid, state: 'done', prog: 1 }); h.busy = null; h.prog = 0; }
    io.to(r.code).emit('hangar', hangarState(h));
  }
}
const ROOM_KEEP = 30 * 60 * 1000;                    // a room nobody is playing in stays open this long
const online = r => [...r.players.values()].filter(p => !p.away);
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) {
    if (online(r).length) { r.lastActive = now; continue; }
    if (now - (r.lastActive || 0) > ROOM_KEEP) { clearInterval(r.tick); for (const p of r.players.values()) { clearTimeout(p.awayTimer); clearTimeout(p.seatTimer); } rooms.delete(r.code); listSoon(); console.log('room closed (idle 30 min)', r.code); }
  }
}, 60000);
// who moves the animals: a player whose game is actually open on screen (a minimised tab or a locked phone
// stops drawing frames, and the animals would freeze for everybody). Sticks with one player while it can.
function pickAnimHost(r) {
  const ok = p => p && !p.away && !p.hidden;
  if (!ok(r.players.get(r.animHost))) { const p = [...r.players.values()].find(ok); r.animHost = p ? p.id : null; }
  return r.animHost;
}
function broadcastRoom(r) { pickAnimHost(r); io.to(r.code).emit('room', publicRoom(r)); listSoon(); }
// the open battles, for everyone on the main menu (a room shows while someone is actually connected to it)
function gameList() {
  return [...rooms.values()].filter(r => [...r.players.values()].some(p => !p.away)).map(r => ({
    code: r.code, title: r.title, map: r.map || 'valley', n: r.players.size, max: MAX_PLAYERS, state: r.state,
    mins: r.state === 'playing' && r.startAt ? Math.max(0, Math.floor((Date.now() - r.startAt) / 60000)) : 0,
  })).sort((a, b) => (a.state === 'lobby' ? 0 : 1) - (b.state === 'lobby' ? 0 : 1) || b.n - a.n);
}
let listTimer = null;
function listSoon() { if (!listTimer) listTimer = setTimeout(() => { listTimer = null; io.to('menu').emit('games', gameList()); }, 400); }
setInterval(listSoon, 30000);
// a battle's name: the one typed in, or «Бой N» with the first free number
function battleTitle(t) {
  t = String(t || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32);
  if (t) return t;
  const used = new Set([...rooms.values()].map(r => r.title));
  let n = 1; while (used.has('Бой ' + n)) n++;
  return 'Бой ' + n;
}
function teamCount(r, t) { let n = 0; for (const p of r.players.values()) if (p.team === t) n++; return n; }
function rebalance(r) {
  const a = teamCount(r, 0), b = teamCount(r, 1);
  if (Math.abs(a - b) <= 1) return;
  const from = a > b ? 0 : 1;
  const mover = [...r.players.values()].reverse().find(p => p.team === from);
  if (mover) mover.team = 1 - from;
}

function startMatch(r) {
  clearInterval(r.tick);
  r.state = 'playing';
  r.botMem = null;
  r.seed = Math.floor(Math.random() * 1e9);
  r.tickets = [MACHINES, MACHINES];
  r.vehicles = makeVehicles(r.map);
  r.hangars = makeHangars();
  r.animals = makeAnimals(r.map);
  for (const p of r.players.values()) { p.kills = 0; p.deaths = 0; p.dmg = 0; p.vid = null; }
  for (const b of r.bots || []) { b.kills = 0; b.deaths = 0; b.dmg = 0; b.vid = null; b.nextAt = 0; }
  r.endsAt = Date.now() + 3000 + MATCH_TIME * 1000;
  r.startAt = Date.now() + 3000;
  broadcastRoom(r);
  io.to(r.code).emit('matchStart', { startAt: 3000 });
  r.tick = setInterval(() => tick(r), 1000);
}
function tick(r) {
  if (r.state !== 'playing') return;
  const now = Date.now();
  if (now >= r.endsAt) endMatch(r);
  hangarTick(r);
  botTick(r);
}
function endMatch(r) {
  if (r.state !== 'playing') return;
  clearInterval(r.tick);
  r.state = 'ended';
  const winner = r.tickets[0] === r.tickets[1] ? -1 : r.tickets[0] > r.tickets[1] ? 0 : 1;
  io.to(r.code).emit('matchEnd', { winner, tickets: r.tickets });
  broadcastRoom(r);
}
function botLost(r, v, by) {
  const mem = (r.botMem = r.botMem || [{ loss: [], killer: [] }, { loss: [], killer: [] }])[v.team], now = Date.now();
  mem.loss.push({ k: kindOf(v), t: now }); if (mem.loss.length > 20) mem.loss.shift();
  let kp = getP(r, by); if ((!kp || kp.team === v.team) && v.lastHitBy && now - v.lastHitAt < 15000) kp = getP(r, v.lastHitBy);
  const kv = kp && kp.vid && r.vehicles.find(x => x.vid === kp.vid);
  if (kv) { mem.killer.push({ k: kindOf(kv), t: now }); if (mem.killer.length > 20) mem.killer.shift(); }
}
function destroyVehicle(r, v, by, how) {
  if (!v.alive) return;
  v.alive = false; v.hp = 0;
  countMachines(r);
  const driver = getP(r, v.driver);
  if (driver) { driver.deaths++; driver.vid = null; if (driver.bot) { driver.nextAt = Date.now() + 4000; botLost(r, v, by); } }
  const gunner = v.gunner && r.players.get(v.gunner);
  if (gunner) { gunner.deaths++; gunner.vid = null; }
  // credit: the shooter, or whoever hit it last in the past 15 s
  let killer = getP(r, by);
  if ((!killer || killer.team === v.team) && v.lastHitBy && Date.now() - v.lastHitAt < 15000) killer = getP(r, v.lastHitBy);
  if (killer && killer.team !== v.team) killer.kills++;
  io.to(r.code).emit('vdead', { vid: v.vid, by: killer ? killer.id : null, driver: v.driver, gunner: v.gunner || null, how: how || '' });
  v.driver = null; v.gunner = null; v.auto = null; v.bot = null;
  broadcastRoom(r);
  if (r.tickets[v.team] <= 0) setTimeout(() => endMatch(r), 1500);
}
function damage(r, v, dmg, by, pt, kind) {
  if (!v.alive || r.state !== 'playing') return;
  const real = Math.min(dmg, v.hp);
  v.hp -= real;
  const sh = getP(r, by);
  if (sh && sh.team !== v.team) { sh.dmg += real; v.lastHitBy = sh.id; v.lastHitAt = Date.now(); }
  io.to(r.code).emit('dmg', { vid: v.vid, by, dmg: real, hp: v.hp, pt, kind });
  // hit while in the repair hangar: no repair for a minute, counted from the last hit
  if ((v.inHangar || (v.type === 'plane' && Date.now() - (v.fixAt || 0) < 2500)) && v.hp > 0) { v.noRepair = Date.now() + REPAIR_T * 1000; io.to(r.code).emit('repair', { vid: v.vid, state: 'hit', prog: 0 }); }
  if (v.hp <= 0) destroyVehicle(r, v, by, kind);
}

io.on('connection', socket => {
  // on the main menu until the player creates or joins a battle
  socket.join('menu'); socket.emit('games', gameList());
  let room = null;
  const me = () => room && room.players.get(socket.id);
  const myVehicle = () => { const p = me(); return p && p.vid ? room.vehicles.find(v => v.vid === p.vid) : null; };
  // free my seat (driver's, or the gunner's seat of a motorcycle)
  const leaveSeat = v => { if (!v) return; if (v.gunner === socket.id) { v.gunner = null; v.gst = null; } if (v.driver === socket.id) v.driver = null; };

  function attach(r, name) {
    room = r;
    socket.join(r.code);
    const team = teamCount(r, 0) <= teamCount(r, 1) ? 0 : 1;
    const token = crypto.randomBytes(12).toString('hex');
    r.players.set(socket.id, { id: socket.id, token, name: cleanName(name), team, vid: null, kills: 0, deaths: 0, dmg: 0 });
    return token;
  }
  // free the driver's / gunner's seat of a player who is not here (the autopilot car keeps going)
  function releaseSeats(r, id) {
    const p = r.players.get(id); if (!p) return;
    for (const v of r.vehicles) { if (v.gunner === id) { v.gunner = null; v.gst = null; } if (v.driver === id) v.driver = null; }
    p.vid = null;
    broadcastRoom(r);
  }
  // final removal of a player (left, or did not come back in time)
  function removePlayer(r, id) {
    const p = r.players.get(id); if (!p) return;
    for (const v of r.vehicles) {
      if (v.gunner === id) { v.gunner = null; v.gst = null; }
      if (v.driver === id) v.driver = null;
      if (v.auto === id) v.auto = null;                                   // the car stops where it is
    }
    clearTimeout(p.seatTimer); clearTimeout(p.awayTimer);
    r.players.delete(id);
    if (r.players.size === 0) return;                                     // the empty room is kept for 30 min (see sweep)
    if (r.hostId === id) r.hostId = (online(r)[0] || r.players.values().next().value).id;
    if (r.state === 'lobby') rebalance(r);
    io.to(r.code).emit('left', { id, name: p.name });
    broadcastRoom(r);
  }

  socket.onAny(() => { if (room) room.lastActive = Date.now(); });
  socket.on('create', (d, cb) => {
    if (room) return cb && cb({ ok: false, err: 'Вы уже в комнате' });
    const code = newCode();
    socket.leave('menu');
    const r = { code, title: battleTitle(d && d.title), hostId: socket.id, players: new Map(), state: 'lobby', map: 'valley', seed: Math.floor(Math.random() * 1e9), tickets: [MACHINES, MACHINES], vehicles: makeVehicles(), hangars: makeHangars(), endsAt: null };
    r.lastActive = Date.now();
    rooms.set(code, r);
    const token = attach(r, d && d.name);
    cb && cb({ ok: true, code, id: socket.id, token });
    broadcastRoom(r);
  });
  socket.on('join', (d, cb) => {
    const code = String((d && d.code) || '').replace(/\D/g, '');
    const r = rooms.get(code);
    if (!r) return cb && cb({ ok: false, err: 'Нет игры с кодом ' + code });
    if (r.players.size >= MAX_PLAYERS) return cb && cb({ ok: false, err: 'Комната заполнена' });
    if (room) return cb && cb({ ok: false, err: 'Вы уже в комнате' });
    socket.leave('menu');
    const token = attach(r, d && d.name);
    if (!r.players.has(r.hostId) || r.players.get(r.hostId).away) r.hostId = socket.id;
    cb && cb({ ok: true, code, id: socket.id, token });
    broadcastRoom(r);
    if (r.state === 'playing') socket.emit('lateJoin', {});
  });
  socket.on('setMode', () => {});
  // the host picks the map in the lobby
  socket.on('setMap', m => {
    if (!room || room.hostId !== socket.id || room.state === 'playing' || !MAPS.includes(m)) return;
    room.map = m; room.vehicles = makeVehicles(m); broadcastRoom(room);
  });
  socket.on('setTeam', t => {
    if (!room || room.state === 'playing') return;
    const p = me();
    if (p) { p.team = t ? 1 : 0; broadcastRoom(room); }
  });
  socket.on('start', () => {
    if (!room || room.hostId !== socket.id || room.state === 'playing') return;
    startMatch(room);
  });
  socket.on('toLobby', () => {
    if (!room || room.hostId !== socket.id) return;
    clearInterval(room.tick);
    room.state = 'lobby';
    for (const p of room.players.values()) p.vid = null;
    broadcastRoom(room);
    io.to(room.code).emit('lobby');
  });

  // ── vehicles: get in, get out ──
  socket.on('enter', (vid, cb) => {
    const p = me();
    if (!p || !room || room.state !== 'playing') return cb && cb({ ok: false });
    const v = room.vehicles.find(x => x.vid === vid);
    if (!v || !v.alive || v.team !== p.team) return cb && cb({ ok: false, err: 'Недоступно' });
    if (v.bot) return cb && cb({ ok: false, err: 'Этой машиной управляет бот' });
    let seat = 0;
    if (v.driver && v.driver !== p.id) {
      // a motorcycle has a second seat: the machine-gunner in the sidecar
      if (v.type !== 'moto' || v.skin === 'harley' || (v.gunner && v.gunner !== p.id)) return cb && cb({ ok: false, err: 'Занято' });
      seat = 1;
    }
    const old = myVehicle(); if (old && old !== v) leaveSeat(old);
    if (seat) v.gunner = p.id; else { if (v.gunner === p.id) { v.gunner = null; v.gst = null; } v.driver = p.id; v.auto = null; }   // taking over an autopilot car
    p.vid = v.vid;
    cb && cb({ ok: true, st: v.st, seat });
    broadcastRoom(room);
  });
  // a plane parked on its own airfield gets its hit points back over 30 s (the client asks once a second)
  socket.on('pfix', () => {
    const v = myVehicle(), now = Date.now();
    if (!v || v.type !== 'plane' || !v.alive || v.driver !== socket.id || room.state !== 'playing' || !v.st) return;
    const bx = v.team ? 1200 : -1200;
    const x = v.st[0], z = v.st[2];
    const rz = (room.map === 'ice' || room.map === 'storm') && v.team ? 370 : -250;
    const home = Math.hypot(x - bx, z - 60) < 290 || (Math.abs(x) > 990 && Math.sign(x) === (v.team ? 1 : -1) && Math.abs(z - rz) < 90);   // base or its runway
    if (!home || Math.abs(v.st[6] || 0) > 2) return;
    if (now - (v.fixAt || 0) < 850) return;
    v.fixAt = now;
    if (v.noRepair > now || v.hp >= v.max) return;
    v.hp = Math.min(v.max, v.hp + Math.ceil(v.max / 30));
    io.to(room.code).emit('heal', { vid: v.vid, hp: v.hp, prog: v.hp / v.max });
  });
  socket.on('exit', () => {
    const p = me(), v = myVehicle();
    if (!p) return;
    leaveSeat(v);
    p.vid = null;
    broadcastRoom(room);
  });
  // own vehicle state: stored (for empty vehicles / late joiners) and relayed
  socket.on('st', s => {
    const v = myVehicle();
    if (!v || !v.alive || !Array.isArray(s) || v.driver !== socket.id) return;
    v.st = s.slice(0, 13);
    if (v.gunner && v.gst) { v.st[7] = v.gst[0]; v.st[8] = v.gst[1]; v.st[9] = v.gst[2]; }   // the gunner aims and fires
    socket.to(room.code).volatile.emit('st', v.vid, v.st);
  });
  // autopilot: the driver hands the car to his own browser, which drives it and reports its state
  socket.on('autopilot', vid => {
    const p = me(), v = myVehicle();
    if (!p || !v || v.vid !== vid || !v.alive || v.driver !== socket.id || v.skin !== 'l9') return;
    v.auto = socket.id; v.driver = null; p.vid = null;
    broadcastRoom(room);
  });
  // strategic orders: free machines of my team move under my control (they only drive)
  socket.on('order', vids => {
    const p = me(); if (!p || !room || room.state !== 'playing' || !Array.isArray(vids)) return;
    for (const vid of vids.slice(0, 40)) {
      const v = room.vehicles.find(x => x.vid === vid);
      // (the UAV is the team's: any player of the side may take over its orders)
      if (!v || !v.alive || v.team !== p.team || v.driver || (v.auto && v.auto !== socket.id && v.skin !== 'uav') || !['tank', 'jeep', 'moto', 'icbm', 'plane', 'ship', 'drone'].includes(v.type)) continue;
      v.auto = socket.id;
    }
    broadcastRoom(room);
  });
  socket.on('unorder', vid => {
    const v = room && room.vehicles.find(x => x.vid === vid);
    if (v && v.auto === socket.id) { v.auto = null; broadcastRoom(room); }
  });
  socket.on('ast', (vid, s) => {
    if (!room || !Array.isArray(s)) return;
    const v = room.vehicles.find(x => x.vid === vid);
    if (!v || !v.alive || v.auto !== socket.id) return;
    v.st = s.slice(0, 13);
    socket.to(room.code).volatile.emit('st', v.vid, v.st);
  });
  // motorcycle gunner: where the machine gun points and whether it fires
  socket.on('gst', s => {
    const v = myVehicle();
    if (!v || !v.alive || v.gunner !== socket.id || !Array.isArray(s)) return;
    v.gst = [Number(s[0]) || 0, Number(s[1]) || 0, s[2] ? 1 : 0];
    if (v.st) { v.st[7] = v.gst[0]; v.st[8] = v.gst[1]; v.st[9] = v.gst[2]; }
    socket.to(room.code).volatile.emit('gst', v.vid, v.gst);
  });
  // shooter reports a hit; server owns hp
  socket.on('hit', h => {
    if (!room || room.state !== 'playing' || !h) return;
    let p = me(); const v = room.vehicles.find(x => x.vid === h.vid);
    if (!p || !v || Date.now() < room.startAt) return;                  // friendly fire counts (no credit for it)
    if (h.from) { const fv = room.vehicles.find(x => x.vid === h.from); if (fv && fv.bot && fv.auto === socket.id) p = getP(room, fv.bot) || p; }
    const now = Date.now();
    p.hits = (p.hits || []).filter(t => now - t < 1000);
    if (p.hits.length >= 18) return;
    p.hits.push(now);
    const dmg = Math.max(1, Math.min(h.k === 'icbm' ? 300 : h.k === 'kvshell' ? 150 : 95, Math.round(Number(h.dmg) || 0)));
    const pt = Array.isArray(h.pt) ? h.pt.slice(0, 3).map(Number) : null;
    damage(room, v, dmg, p.id, pt, String(h.k || '').slice(0, 8));
  });
  socket.on('setBots', d => {
    if (!room || room.hostId !== socket.id || room.state === 'playing' || !d) return;
    if (d.add != null) addBot(room, d.add ? 1 : 0);
    else if (d.del) room.bots = (room.bots || []).filter(b => b.id !== d.del);
    broadcastRoom(room);
  });
  // animals: the host streams where they are; anyone may shoot them; the goose sniper's shot is checked here
  socket.on('anst', list => {
    if (!room || room.state !== 'playing' || room.animHost !== socket.id || !Array.isArray(list) || !room.animals) return;
    const out = [];
    for (const s of list.slice(0, 64)) {
      if (!Array.isArray(s)) continue;
      const a = room.animals[s[0] | 0]; if (!a || !a.alive) continue;
      a.st = [a.id, +s[1] || 0, +s[2] || 0, +s[3] || 0, Math.max(0, Math.min(12, +s[4] || 0)), s[5] ? 1 : 0];
      out.push(a.st);
    }
    socket.to(room.code).volatile.emit('anst', out);
  });
  socket.on('ahit', h => {
    if (!room || room.state !== 'playing' || !h || !room.animals || Date.now() < room.startAt) return;
    const p = me(), a = room.animals[h.id | 0];
    if (!p || !a || !a.alive) return;
    const now = Date.now();
    p.ah = (p.ah || []).filter(t => now - t < 1000); if (p.ah.length >= 20) return; p.ah.push(now);
    const dmg = Math.max(1, Math.min(h.k === 'crush' ? 999 : 300, Math.round(Number(h.dmg) || 0)));
    a.hp = Math.max(0, a.hp - dmg);
    io.to(room.code).emit('admg', { id: a.id, hp: a.hp, by: p.id });
    if (a.hp <= 0) { a.alive = false; a.st = null; io.to(room.code).emit('adead', { id: a.id, by: p.id }); broadcastRoom(room); }
  });
  // a ship has locked an enemy machine: tell whoever sits in it (once a second at most per locker)
  socket.on('lockon', vid => {
    const p = me(); if (!p || !room || room.state !== 'playing') return;
    const now = Date.now(); if (now - (p.lockAt || 0) < 800) return; p.lockAt = now;
    const mv = myVehicle(), v = room.vehicles.find(x => x.vid === vid);
    if (!mv || !(mv.type === 'ship' || mv.skin === 'heli') || !v || !v.alive || v.team === p.team) return;
    for (const id of [v.driver, v.gunner]) if (id) io.to(id).emit('lockwarn');
  });
  socket.on('avis', hidden => {
    const p = me(); if (!p || !room) return;
    p.hidden = !!hidden;
    const before = room.animHost; pickAnimHost(room);
    if (room.animHost !== before) broadcastRoom(room);
  });
  socket.on('gfire', d => {
    if (!room || room.state !== 'playing' || room.animHost !== socket.id || !d || !room.animals) return;
    const a = room.animals[d.g | 0], v = room.vehicles.find(x => x.vid === d.vid), now = Date.now();
    if (!a || a.kind !== 'goose' || !a.alive || now - a.lastFire < 2500 || !v || !v.alive || !(v.driver || v.gunner) || now < room.startAt) return;
    a.lastFire = now;
    io.to(room.code).emit('gshot', { g: a.id, vid: v.vid });
    damage(room, v, GOOSE_DMG[v.type] || 10, null, null, 'goose');
  });
  // an enemy repair hangar hit by a shell, rocket, bomb or drone
  socket.on('hhit', h => {
    if (!room || room.state !== 'playing' || !h) return;
    const p = me(), hg = (room.hangars || [])[h.team ? 1 : 0];
    if (!p || !hg || hg.team === p.team || hg.hp <= 0 || Date.now() < room.startAt) return;
    const now = Date.now();
    p.hh = (p.hh || []).filter(t => now - t < 1000); if (p.hh.length >= 10) return; p.hh.push(now);
    hg.hp = Math.max(0, hg.hp - Math.max(1, Math.min(120, Math.round(Number(h.dmg) || 0))));
    if (hg.hp <= 0) {
      const cur = hg.busy; hg.busy = null; hg.prog = 0;
      if (cur) io.to(room.code).emit('repair', { vid: cur, state: 'lost', prog: 0 });
      io.to(room.code).emit('hangarDown', { team: hg.team, by: p.id });
    }
    io.to(room.code).emit('hangar', hangarState(hg));
  });
  // own vehicle hit by an enemy SAM (simulated on the victim's client)
  socket.on('samhit', vid => {
    let v = myVehicle(); const now = Date.now();
    const bv = room && vid && room.vehicles.find(x => x.vid === vid);
    if (bv && bv.bot && bv.auto === socket.id) v = bv;              // a bot aircraft this browser flies
    if (!v || v.type !== 'plane' || now - (v.lastSam || 0) < 400) return;
    v.lastSam = now;
    damage(room, v, 40, null, null, 'sam');
  });
  // crashed / sank / abandoned in the air
  // a drone flying under my orders blew up or fell
  socket.on('acrash', (vid, how) => {
    const v = room && room.vehicles.find(x => x.vid === vid);
    if (!v || !v.alive || v.auto !== socket.id || !(v.bot || ((v.type === 'drone' || v.skin === 'uav') && !v.driver))) return;
    destroyVehicle(room, v, null, String(how || 'crash').slice(0, 10));
  });
  socket.on('crash', how => {
    const v = myVehicle();
    if (!v || !room || v.driver !== socket.id) return;
    destroyVehicle(room, v, null, String(how || 'crash').slice(0, 10));
  });
  // visuals of shots for everyone else
  socket.on('shot', s => {
    if (!room || !s) return;
    if (s.k === 'icbm') {
      // an SS-27 has 2 missiles; once both are gone (and the last one has landed) it no longer counts as a machine
      const v = myVehicle(), r = room;
      if (!v || v.type !== 'icbm' || v.ammo <= 0) return;
      v.ammo--;
      if (v.ammo <= 0) setTimeout(() => {
        if (!r.vehicles.includes(v) || r.state !== 'playing') return;
        v.spent = true; countMachines(r); broadcastRoom(r);
        io.to(r.code).emit('spent', { vid: v.vid });
        if (r.tickets[v.team] <= 0) setTimeout(() => endMatch(r), 1500);
      }, 27000);
      broadcastRoom(r);
    }
    socket.to(room.code).emit('shot', socket.id, s);
  });
  socket.on('missile', m => { if (room && m) socket.to(room.code).emit('missile', socket.id, m); });
  socket.on('mboom', m => { if (room && m) socket.to(room.code).emit('mboom', socket.id, m); });
  socket.on('flare', () => { if (room) io.to(room.code).emit('flare', socket.id); });

  socket.on('chat', t => {
    if (!room) return;
    const p = me();
    t = String(t || '').replace(/[<>]/g, '').slice(0, 80);
    if (p && t) io.to(room.code).emit('chat', { name: p.name, team: p.team, text: t });
  });
  // a dropped connection or a reloaded page keeps the player: his seat for 90 s, himself (team, score) for 30 min
  socket.on('disconnect', () => {
    if (!room) return;
    const r = room, p = me(); if (!p) return;
    if (p.leaving) { removePlayer(r, socket.id); return; }
    p.away = Date.now();
    p.seatTimer = setTimeout(() => { if (r.players.get(p.id) === p && p.away) releaseSeats(r, p.id); }, 90000);
    p.awayTimer = setTimeout(() => { if (r.players.get(p.id) === p && p.away) removePlayer(r, p.id); }, ROOM_KEEP);
    if (r.hostId === p.id && online(r).length) r.hostId = online(r)[0].id;
    io.to(r.code).emit('away', { id: p.id, name: p.name });
    broadcastRoom(r);
  });
  socket.on('leaving', () => { const p = me(); if (p) p.leaving = true; });
  // the Leave button: out at once, seat freed
  socket.on('leave', (d, cb) => { if (room) { const r = room; removePlayer(r, socket.id); socket.leave(r.code); room = null; listSoon(); } socket.join('menu'); cb && cb(); });
  socket.on('rejoin', (d, cb) => {
    const r = rooms.get(String((d && d.code) || ''));
    const p = r && [...r.players.values()].find(q => q.token && q.token === (d && d.token));
    if (!r || !p || room) return cb && cb({ ok: false });
    const old = p.id, nid = socket.id;
    clearTimeout(p.awayTimer); clearTimeout(p.seatTimer); p.away = 0;
    r.lastActive = Date.now();
    // the player now answers to the new connection's id
    r.players.delete(old); p.id = nid; r.players.set(nid, p);
    if (r.hostId === old || !r.players.has(r.hostId) || r.players.get(r.hostId).away) r.hostId = nid;
    if (r.animHost === old) r.animHost = nid;
    for (const v of r.vehicles) { if (v.driver === old) v.driver = nid; if (v.gunner === old) v.gunner = nid; if (v.auto === old) v.auto = nid; if (v.lastHitBy === old) v.lastHitBy = nid; }
    room = r; socket.join(r.code); socket.leave('menu');
    cb && cb({ ok: true, code: r.code, id: nid, old, state: r.state });
    io.to(r.code).emit('rejoined', { old, id: nid, name: p.name });
    broadcastRoom(r);
  });
});

server.listen(PORT, () => console.log('ОПГ running on http://localhost:' + PORT));
