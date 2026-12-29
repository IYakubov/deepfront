// ═══════════════════════════════════════════════════════
//  ОПГ (Огонь по готовности) — client
// ═══════════════════════════════════════════════════════
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { createGfx, particles, hook as gfxHook, gkey as gfxKey, surf, surfAll, smoothGround, groundMaterial, seaMaterial, seaGeometry, erodeGrid, LEVELS as GFX_LEVELS } from './gfx.js';

const socket = io({ transports: ['websocket', 'polling'] });
const $ = id => document.getElementById(id);
const TAU = Math.PI * 2;
// a phone or tablet (touch screen, no mouse): on-screen controls, lighter graphics
const MOBILE = matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
if (MOBILE) document.body.classList.add('touch');

// ── map & bases (keep in sync with server) ──
const MAP_X = 1600, MAP_Z = 1100;
const BASE_Y = 6;
const BASES = [{ x: -1200, z: 60 }, { x: 1200, z: 60 }];
const BASE_R = 270;
const RWY = { x0: 1030, x1: 1480, z: -250, w: 30 };   // |x| range, mirrored per team
// airfield z for a team: on Ледяной остров the blue airfield is turned to the south side of its base,
// so the canyons don't lead straight onto both runways (MAP_ID is set before anything is built)
const afZ = (team, z) => ((MAP_ID === 'ice' || MAP_ID === 'storm') && team === 1 ? 120 - z : z);
const rwyZ = team => afZ(team, RWY.z);
const sideTeam = x => (x < 0 ? 0 : 1);
// E-shaped aircraft apron beside each runway: a spine parallel to the runway and three arms running up to it.
// u = distance from the runway centre line, negative on the apron side (mirrored with the airfield)
const APRON = { x0: 975, x1: 1190, u0: -128, u1: -30, spine: [-128, -116], arms: [[1170, 22], [1110, 42], [1050, 22], [990, 26]] };
// the UAV's concrete shelter on the fourth apron arm: closed at the back and sides, open towards the runway
// concrete shelters over the parked aircraft (not the helicopters): closed back and sides, open towards the runway
const SHELTERS = [
  { x: 990, z: -347, R: 12.5, H: 7.5, L: 18 },        // the UAV
  { x: 1170, z: -345, R: 10.5, H: 8.5, L: 24 },       // jets
  { x: 1050, z: -345, R: 10.5, H: 8.5, L: 24 },
  { x: 1110, z: -345, R: 21.5, H: 8.5, L: 20 },       // the B-2
];
const UAV_SHELTER = SHELTERS[0];
function shelterOf(team, S) { const z = afZ(team, S.z); return { x: teamX(team, -S.x), z, dir: Math.sign(rwyZ(team) - z) || 1 }; }
function uavShelter(team) { return shelterOf(team, UAV_SHELTER); }
// covers: shelters and caves; a machine inside one is hurt only by a blast inside it (through the open side)
let COVERS = [];
const inCover = (c, x, z, y, m) => Math.abs(x - c.x) < c.hx - m && Math.abs(z - c.z) < c.hz - m && (y === null || y < c.top - 0.5);
function coverOf(v) { for (const c of COVERS) if (inCover(c, v.pos.x, v.pos.z, null, 0) && v.pos.y < c.top) return c; return null; }
const apronU = (x, z) => { const t = sideTeam(x); return (z - rwyZ(t)) * (afZ(t, 0) !== 0 ? -1 : 1); };
const apronFlat = (x, z) => { const ax = Math.abs(x), u = apronU(x, z); return 1 - smooth(10, 60, Math.max(APRON.x0 - ax, ax - APRON.x1, APRON.u0 - u, u - APRON.u1, 0)); };
const PORT = [{ x: -1200, z: 520 }, { x: 1200, z: 520 }];
const SAMS = [[-1010, -110], [-1300, 330], [-1450, -60]];   // team 0, team 1 mirrored
const HP = { tank: 120, jeep: 50, plane: 70, ship: 260, gunner: 40, icbm: 90, drone: 8, soldier: 30, moto: 35 };
const HANGAR = { x: -1195, z: -75, hx: 18, hz: 15 };   // repair hangar of team 0; team 1 mirrored in x
const ASSET_V = '16';                                  // bump when models change (they are cached by the browser)
const TYPE_NAME = { tank: 'Танк', jeep: 'Джип', plane: 'Самолёт', ship: 'Корабль', gunner: 'Пулемётчик', icbm: 'SS-27', drone: 'FPV-дрон', soldier: 'Солдат', moto: 'Мотоцикл' };
const TYPE_ICON = { tank: '▣', jeep: '◆', plane: '✈', ship: '⛴', gunner: '☗', icbm: '⇪', drone: '✣', soldier: '✚', moto: '⚙' };
const TEAM_COL = [0x6f7d40, 0x3f6283];
const TEAM_CSS = ['#a9b86a', '#7fa6c9'];
// collision / hit boxes in local space [hx, y0, y1, hz]
const HITBOX = { kv2: [1.66, 0, 3.3, 3.45], uav: [8.5, -1.9, 0.9, 5.5], heli: [2.2, -1.9, 2.6, 7.0], tank: [1.7, 0, 2.7, 3.7], jeep: [1.35, 0.2, 2.6, 2.3], plane: [6.6, -1.2, 2.6, 9.5], ship: [3.2, -2, 10, 24], gunner: [1.7, 0, 2.2, 1.7], icbm: [2.05, 0, 4.3, 11], drone: [0.7, -0.35, 0.5, 0.7], soldier: [0.42, 0, 1.85, 0.42], moto: [1.05, 0, 1.7, 1.6], harley: [0.55, 0, 1.75, 1.2], b2: [17.5, -0.8, 2.2, 7.2], l9: [1.0, 0.15, 2.3, 2.6] };
// damage per weapon against each vehicle type
const DMG = {
  shell: { tank: 30, jeep: 50, plane: 45, ship: 24, gunner: 40, soldier: 60, moto: 45 },
  mg: { tank: 1, jeep: 3, plane: 4, ship: 1, gunner: 5, soldier: 7, moto: 3 },   // on tanks and ships only every 3rd machine-gun hit counts (see hitVehicle)
  cannon: { tank: 1, jeep: 5, plane: 5, ship: 1, gunner: 8, soldier: 12, moto: 5 },
  rocket: { tank: 36, jeep: 45, plane: 40, ship: 30, gunner: 40, soldier: 60, moto: 45 },
  navshell: { tank: 24, jeep: 40, plane: 30, ship: 22, gunner: 40, soldier: 60, moto: 40 },
  navrocket: { tank: 34, jeep: 45, plane: 40, ship: 32, gunner: 40, soldier: 60, moto: 45 },
  fpv: { tank: 65, jeep: 90, plane: 90, ship: 45, gunner: 90, icbm: 90, drone: 90, soldier: 90, moto: 90 },
  bomb: { tank: 85, jeep: 90, plane: 90, ship: 90, gunner: 90, soldier: 90, moto: 90 },
  ak: { tank: 0, jeep: 2, plane: 3, ship: 0, gunner: 4, icbm: 1, drone: 8, soldier: 9, moto: 2 },
  sg: { tank: 10, jeep: 35, plane: 10, ship: 10, gunner: 35, icbm: 10, drone: 90, soldier: 90, moto: 35 },
  kvshell: { tank: 150, jeep: 150, plane: 150, ship: 150, gunner: 150, icbm: 150, drone: 150, soldier: 150, moto: 150 },   // the KV-2's 152 mm howitzer: 150 off anything it hits   // the Harley's pump shotgun
  b2bomb: { tank: 30, jeep: 50, plane: 60, ship: 26, gunner: 40, soldier: 90, moto: 50, drone: 90, icbm: 30 },   // one Mk-82 of the B-2's stick of 16
  chain: { tank: 2, jeep: 7, plane: 8, ship: 2, gunner: 10, soldier: 20, moto: 8, drone: 8, icbm: 3 },        // the Apache's 30 mm chain gun
  hydra: { tank: 22, jeep: 40, plane: 35, ship: 18, gunner: 40, soldier: 60, moto: 40, drone: 40, icbm: 25 },   // Hydra 70 rocket, unguided
  hellfire: { tank: 75, jeep: 60, plane: 60, ship: 55, gunner: 60, soldier: 80, moto: 60, drone: 40, icbm: 75 }, // AGM-114 Hellfire: anti-tank, homing
  crush: { tank: 0, jeep: 0, plane: 0, ship: 0, gunner: 0, soldier: 90, moto: 0 },
};

// ── state ──
let myId = null, room = null, inGame = false, worldSeed = null;
let myToken = null;              // proves who I am if the connection drops and the game reconnects
let mode = 'cmd';               // 'cmd' (top view over the base) | 'drive'
let myVid = null;               // vehicle I'm driving
let mySeat = 0;                 // 0 — driver, 1 — machine-gunner in a motorcycle's sidecar
const ASSAULT_X = 462;          // |x| beyond which a base's territory starts (the town nearest to it)
let matchStartAt = 0;
const vehicles = new Map();     // vid -> entity
let world = null;
// ═══════════ MENU / LOBBY UI ═══════════
const nameIn = $('name');
try { nameIn.value = localStorage.getItem('wf_name') || ''; } catch (e) {}
const digitEls = [...document.querySelectorAll('#digits input')];
digitEls.forEach((el, i) => {
  el.addEventListener('input', () => {
    el.value = el.value.replace(/\D/g, '').slice(-1);
    if (el.value && i < 5) digitEls[i + 1].focus();
    if (digitCode().length === 6) $('joinBtn').focus();
  });
  el.addEventListener('keydown', e => {
    if (e.key === 'Backspace' && !el.value && i > 0) digitEls[i - 1].focus();
    if (e.key === 'Enter') doJoin();
  });
  el.addEventListener('paste', e => {
    const t = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
    if (t.length) { e.preventDefault(); t.split('').forEach((c, k) => digitEls[k] && (digitEls[k].value = c)); digitEls[Math.min(5, t.length)].focus(); }
  });
});
const digitCode = () => digitEls.map(e => e.value).join('');
const urlCode = (new URLSearchParams(location.search).get('code') || '').replace(/\D/g, '').slice(0, 6);
if (urlCode.length === 6) urlCode.split('').forEach((c, i) => digitEls[i].value = c);

// my seat in a room: survives a page reload, so the game can put me back
function keepToken(t) { myToken = t; try { if (t) localStorage.setItem('wf_tok', JSON.stringify(t)); else localStorage.removeItem('wf_tok'); } catch (e) {} }
let resumeAfterLoad = false;
(() => { try { const t = JSON.parse(localStorage.getItem('wf_tok') || 'null'); if (t && t.code === urlCode && t.token) { myToken = t; resumeAfterLoad = true; } } catch (e) {} })();
function saveName() { try { localStorage.setItem('wf_name', nameIn.value.trim()); } catch (e) {} }
function showScreen(id) {
  for (const s of ['menu', 'lobby', 'pause', 'result']) $(s).classList.toggle('on', s === id);
}
// battle names: a random one is offered, the dice rolls another; an empty name becomes «Бой N» on the server
const BATTLE_NAMES = ['Железный шторм', 'Стальной рассвет', 'Красная линия', 'Операция «Полярная ночь»', 'Последний рубеж', 'Огненная дуга', 'Ледяной кулак',
  'Операция «Буря»', 'Гром над долиной', 'Ночной прорыв', 'Чёрный перевал', 'Операция «Цитадель»', 'Стальной кулак', 'Танковый клин', 'Небесный щит',
  'Операция «Багратион»', 'Пылающий горизонт', 'Северный ветер', 'Холодная сталь', 'Раскалённый металл', 'Бронированный кулак', 'Огненный рассвет',
  'Операция «Тайфун»', 'Каменный мост', 'Волчья стая', 'Тихий берег', 'Операция «Молот»', 'Пепел и сталь', 'Кровавый закат', 'Высота 312',
  'Операция «Гроза»', 'Удар на рассвете', 'Стальной горизонт', 'Огненный вал', 'Операция «Лавина»', 'Последний патрон', 'Чёрный дождь',
  'Операция «Кобра»', 'Полночный штурм', 'Граница огня', 'Мёртвая петля', 'Операция «Сокол»', 'Броня и пламя', 'Дорога ярости'];
let lastName = '';
const rollName = () => { let n; do n = BATTLE_NAMES[Math.floor(Math.random() * BATTLE_NAMES.length)]; while (n === lastName); return (lastName = n); };
$('createBtn').onclick = () => { $('gTitle').value = rollName(); $('newGame').classList.add('on'); setTimeout(() => $('gTitle').select(), 30); };
$('gDice').onclick = () => { $('gTitle').value = rollName(); $('gTitle').focus(); };
$('gCancel').onclick = () => $('newGame').classList.remove('on');
$('gTitle').addEventListener('keydown', e => { if (e.key === 'Enter') $('gCreate').click(); if (e.key === 'Escape') $('gCancel').click(); });
$('gCreate').onclick = () => {
  audio.unlock(); saveName(); $('newGame').classList.remove('on');
  socket.emit('create', { name: nameIn.value, title: $('gTitle').value }, r => {
    if (!r.ok) return $('err').textContent = r.err;
    myId = r.id; keepToken({ code: r.code, token: r.token }); history.replaceState(null, '', '?code=' + r.code); showScreen('lobby');
  });
};
function doJoin(direct) {
  audio.unlock(); saveName();
  const code = typeof direct === 'string' ? direct : digitCode();
  if (code.length !== 6) return $('err').textContent = 'Введите 6-значный код';
  socket.emit('join', { code, name: nameIn.value }, r => {
    if (!r.ok) return $('err').textContent = r.err;
    myId = r.id; keepToken({ code: r.code, token: r.token }); history.replaceState(null, '', '?code=' + r.code); showScreen('lobby');
  });
}
$('joinBtn').onclick = () => doJoin();
// open battles, live from the server while on the main menu
socket.on('games', list => {
  if (!Array.isArray(list)) return;
  const MAP_NAME = Object.fromEntries(MAP_LIST.map(m => [m.id, m.name]));
  $('gCount').textContent = list.length ? list.length + ' ' + (list.length % 10 === 1 && list.length % 100 !== 11 ? 'игра' : [2, 3, 4].includes(list.length % 10) && ![12, 13, 14].includes(list.length % 100) ? 'игры' : 'игр') : '';
  $('games').innerHTML = list.length ? list.map(g => `<div class="game ${g.state === 'playing' ? 'live' : ''}" data-code="${g.code}"><img src="maps/${MAP_NAME[g.map] ? g.map : 'valley'}.jpg?v=${ASSET_V}d" alt=""><div class="gi"><b>${esc(g.title || 'Бой')}</b><small>${esc(MAP_NAME[g.map] || '')} · ${g.n} / ${g.max}${g.state === 'playing' ? ' · ' + g.mins + ' мин' : ' игроков'}</small></div><span class="st ${g.state === 'playing' ? 'live' : 'wait'}">${g.state === 'playing' ? 'идёт бой' : 'в лобби'}</span><button class="go">Войти</button></div>`).join('')
    : '<div class="nogames">Пока нет открытых боёв — создайте свой</div>';
  $('games').querySelectorAll('.game').forEach(el => el.onclick = () => doJoin(el.dataset.code));
});
$('copyBtn').onclick = () => {
  const link = location.origin + location.pathname + '?code=' + room.code;
  (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(
    () => { $('copyBtn').textContent = 'Ссылка скопирована'; setTimeout(() => $('copyBtn').textContent = 'Скопировать ссылку', 1500); },
    () => prompt('Ссылка-приглашение', link));
};
$('mTeam').onclick = () => socket.emit('setMode', 'team');
$('mFfa').onclick = () => socket.emit('setMode', 'ffa');
$('startBtn').onclick = () => { audio.unlock(); socket.emit('start'); };
$('leaveBtn').onclick = $('pLeaveBtn').onclick = $('resLeave').onclick = () => {
  keepToken(null);
  let gone = false; const go = () => { if (!gone) { gone = true; location.href = location.pathname; } };
  socket.emit('leave', null, go); setTimeout(go, 600);
};
$('resumeBtn').onclick = () => { showScreen(null); if (mode === 'drive') lockPointer(); };
$('pLobbyBtn').onclick = () => socket.emit('toLobby');
$('resLobby').onclick = () => socket.emit('toLobby');
$('resAgain').onclick = () => socket.emit('start');

function isHost() { return room && room.hostId === myId; }
function me() { return room && room.players.find(p => p.id === myId); }

function renderLobby() {
  if (!room) return;
  $('codebig').innerHTML = room.code.split('').map(c => `<b>${c}</b>`).join('');
  $('gname').innerHTML = '<small>БОЙ</small>' + esc(room.title || '');
  $('pcode').textContent = room.code;
  $('mTeam').classList.toggle('on', room.mode === 'team');
  $('mFfa').classList.toggle('on', room.mode === 'ffa');
  $('mTeam').disabled = $('mFfa').disabled = !isHost();
  const chip = p => `<div class="chip ${p.id === myId ? 'me' : ''} ${p.bot ? 'bot' : ''}"><span>${esc(p.name)}${p.away ? ' <small style="opacity:.6">· нет связи</small>' : ''}</span>${p.id === room.hostId ? '<i>ХОСТ</i>' : p.bot ? (isHost() ? `<button class="botdel" data-del="${p.id}" title="Убрать бота">✕</button>` : '<i>БОТ</i>') : ''}</div>`;
  const bn = room.botN || [0, 0];
  const botAdd = t => isHost() && bn[t] < 12 ? `<button class="botadd" data-add="${t}">+ Добавить бота</button>` : '';
  if (room.mode === 'team') {
    const col = (t, nm, c) => `<div class="team"><h4 style="color:${c}">${nm}<button data-t="${t}">${me() && me().team === t ? 'ВАША КОМАНДА' : 'ВОЙТИ'}</button></h4>${room.players.filter(p => p.team === t).map(chip).join('')}${botAdd(t)}</div>`;
    $('teams').innerHTML = col(0, 'АЛЬФА', 'var(--a)') + col(1, 'БРАВО', 'var(--b)');
    $('teams').querySelectorAll('button[data-t]').forEach(b => b.onclick = () => socket.emit('setTeam', +b.dataset.t));
    $('teams').querySelectorAll('button[data-add]').forEach(b => b.onclick = () => socket.emit('setBots', { add: +b.dataset.add }));
    $('teams').querySelectorAll('button[data-del]').forEach(b => b.onclick = () => socket.emit('setBots', { del: b.dataset.del }));
  } else {
    $('teams').innerHTML = `<div class="team"><h4>ВСЕ ПРОТИВ ВСЕХ · ${room.players.length}/10</h4>${room.players.map(chip).join('')}</div>`;
  }
  // map choice (the host picks)
  const cur = room.map || 'valley';
  $('maps').innerHTML = MAP_LIST.map(m => `<button data-map="${m.id}" class="${m.id === cur ? 'on' : ''}" ${isHost() ? '' : 'disabled'}><img src="maps/${m.id}.jpg?v=${ASSET_V}d" alt=""><b>${m.name}</b><span>${m.desc}</span></button>`).join('');
  $('maps').querySelectorAll('button').forEach(b => b.onclick = () => { if (isHost() && b.dataset.map !== cur) socket.emit('setMap', b.dataset.map); });
  $('startBtn').disabled = !isHost();
  $('startBtn').textContent = isHost() ? (room.players.length < 2 ? 'Начать (тренировка)' : 'Начать бой') : 'Ожидание хоста…';   // bots count as players here
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));



// ═══════════ AUDIO ═══════════
const audio = (() => {
  let ctx = null, master = null, muted = false, musicOff = false, unlocked = false;   // M / ♪ switch only the music; game sounds always stay on
  const buffers = {}, SOUNDS = ['shoot', 'hit', 'ricochet', 'energy', 'victory', 'missile_alert', 'explosion', 'tank_shot_1', 'tank_shot_2', 'tank_shot_3', 'tank_shot_4', 'shotgun', 'engine'];
  const TRACKS = ['ship', 'frontline', 'math', 'bladerunner', 'tank_epic', 'dark_place'];
  let trackI = 0;
  const music = new Audio('audio/' + TRACKS[0] + '.mp3');
  music.volume = 0.3;
  const nextTrack = () => { trackI = (trackI + 1) % TRACKS.length; music.src = 'audio/' + TRACKS[trackI] + '.mp3'; if (!musicOff && unlocked) music.play().catch(() => {}); };
  music.addEventListener('ended', nextTrack);
  music.addEventListener('error', () => setTimeout(nextTrack, 2000));
  const sirenEl = new Audio('audio/siren.mp3'); sirenEl.loop = true; sirenEl.volume = 0.55;
  let sirenOn = false;
  let engOsc, engOsc2, engGain, engFilter, noiseBuf = null, amb = null;
  const loading = new Set();
  async function load(name) {
    if (loading.has(name)) return; loading.add(name);
    try {
      const r = await fetch('audio/' + name + '.mp3');
      buffers[name] = await ctx.decodeAudioData(await r.arrayBuffer());
    } catch (e) {}
    loading.delete(name);
  }
  // master → compressor → speakers. A single NaN reaching the compressor breaks it for good (silence until reload),
  // so the output is checked every 2 s and the compressor replaced if that ever happens.
  let comp = null, probe = null, probeBuf = null;
  function buildOut() {
    if (comp) { try { master.disconnect(comp); comp.disconnect(); } catch (e) {} }
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.2;
    master.connect(comp); comp.connect(ctx.destination);
    probe = ctx.createAnalyser(); probe.fftSize = 256; probeBuf = new Float32Array(probe.fftSize); comp.connect(probe);
  }
  const ok = (...a) => a.every(Number.isFinite);
  // keeps everything alive: the sound engine is resumed when the browser suspended it (tab switch, phone call,
  // headphones, sleep); the music is restarted when it paused or got stuck by itself
  let lastT = -1, stuckN = 0, reloadT = 0;
  function watchdog() {
    if (!unlocked) return;
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
    if (probe) { probe.getFloatTimeDomainData(probeBuf); for (let i = 0; i < probeBuf.length; i += 8) if (!Number.isFinite(probeBuf[i])) { buildOut(); break; } }
    if (ctx && ++reloadT % 5 === 0) for (const n of SOUNDS) if (!buffers[n]) load(n);   // a sound whose download failed is fetched again
    if (musicOff || document.hidden) { stuckN = 0; return; }
    if (music.paused || music.ended) { music.play().catch(() => {}); stuckN = 0; }
    else if (music.currentTime === lastT) { if (++stuckN >= 4) { stuckN = 0; nextTrack(); } }   // 8 s without moving: next track
    else stuckN = 0;
    lastT = music.currentTime;
  }
  setInterval(watchdog, 2000);
  document.addEventListener('visibilitychange', () => setTimeout(watchdog, 300));
  for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, () => { if (unlocked && (ctx && ctx.state !== 'running' || (!musicOff && music.paused))) watchdog(); }, { capture: true, passive: true });
  function unlock() {
    if (unlocked) return; unlocked = true;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0.9;
    buildOut();
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    SOUNDS.forEach(load);
    // electric motor + propeller hum
    engOsc = ctx.createOscillator(); engOsc.type = 'sawtooth'; engOsc.frequency.value = 50;
    engOsc2 = ctx.createOscillator(); engOsc2.type = 'triangle'; engOsc2.frequency.value = 25;
    engFilter = ctx.createBiquadFilter(); engFilter.type = 'lowpass'; engFilter.frequency.value = 260;
    engGain = ctx.createGain(); engGain.gain.value = 0;
    const g2 = ctx.createGain(); g2.gain.value = 0.6;
    engOsc.connect(engFilter); engOsc2.connect(g2); g2.connect(engFilter);
    engFilter.connect(engGain); engGain.connect(master);
    engOsc.start(); engOsc2.start();
    // deep-water ambience: low filtered noise
    const an = ctx.createBufferSource(); an.buffer = noiseBuf; an.loop = true;
    const af = ctx.createBiquadFilter(); af.type = 'lowpass'; af.frequency.value = 180;
    amb = ctx.createGain(); amb.gain.value = 0;
    an.connect(af); af.connect(amb); amb.connect(master); an.start();
    if (!musicOff) music.play().catch(() => {});
  }
  function play(name, vol = 1, pan = 0, rate = 1) {
    if (!ctx || muted || !buffers[name] || !ok(vol, pan, rate) || vol <= 0.01 || rate <= 0) return;
    const s = ctx.createBufferSource(); s.buffer = buffers[name]; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = vol;
    let node = s;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); s.connect(p); node = p; }
    node.connect(g); g.connect(master); s.start();
  }
  function panOf(pos) {
    const dx = pos.x - camera.position.x, dy = pos.y - camera.position.y, dz = pos.z - camera.position.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    camera.getWorldDirection(_a1);
    const right = _a2.set(-_a1.z, 0, _a1.x).normalize();
    return { d, pan: d > 0.1 ? (dx * right.x + dz * right.z) / d : 0 };
  }
  function at(name, pos, vol = 1, rate = 1, range = 1200) {
    if (!camera) return play(name, vol);
    if (!pos || !ok(pos.x, pos.y, pos.z)) return;
    const { d, pan } = panOf(pos);
    const att = Math.max(0, 1 - d / range) ** 1.4;
    play(name, vol * att, pan * 0.8, rate);
  }
  // recorded engine loop for ground vehicles: [pitch at idle, pitch flat out, volume]
  const ENG_S = { tank: [0.55, 0.95, 1.0], jeep: [0.8, 1.45, 0.8], moto: [1.1, 1.9, 0.7] };
  let engSrc = null, engSG = null;
  const ENG = { tank: [32, 60, 260, 520], drone: [55, 140, 400, 1300], jeep: [55, 140, 400, 1300], plane: [70, 190, 700, 2600], b2: [34, 78, 220, 820], ship: [24, 34, 160, 300] };
  function engine(kind, load, speed) {
    if (!ctx || !ok(load, speed)) return;
    heliQuiet(0.2);
    const t = ctx.currentTime, on = muted ? 0 : 1, e = ENG[kind] || ENG.tank;
    const sm = ENG_S[kind];
    if (sm && buffers.engine) {
      // the file is 0.3 s lead-in + an 8 s seamless loop + 0.5 s tail
      if (!engSrc) { engSrc = ctx.createBufferSource(); engSrc.buffer = buffers.engine; engSrc.loop = true; engSrc.loopStart = 0.35; engSrc.loopEnd = 8.35; engSG = ctx.createGain(); engSG.gain.value = 0; engSrc.connect(engSG); engSG.connect(master); engSrc.start(0, 0.35); }
      const k = Math.min(1, Math.max(speed, load * 0.35));
      engSrc.playbackRate.setTargetAtTime(sm[0] + (sm[1] - sm[0]) * k, t, 0.35);
      engSG.gain.setTargetAtTime(on * sm[2] * (0.08 + load * 0.06 + Math.min(1, speed) * 0.05), t, 0.25);
      engGain.gain.setTargetAtTime(0, t, 0.2); amb.gain.setTargetAtTime(on * 0.008, t, 0.5);
      return;
    }
    if (engSG) engSG.gain.setTargetAtTime(0, t, 0.25);
    engGain.gain.setTargetAtTime(on * (0.025 + load * 0.03 + speed * 0.025), t, 0.25);
    engOsc.frequency.setTargetAtTime(e[0] + (e[1] - e[0]) * Math.max(load, speed), t, 0.3);
    engOsc2.frequency.setTargetAtTime((e[0] + (e[1] - e[0]) * Math.max(load, speed)) * 0.5, t, 0.3);
    engFilter.frequency.setTargetAtTime(e[2] + (e[3] - e[2]) * speed, t, 0.3);
    amb.gain.setTargetAtTime(on * 0.008, t, 0.5);
  }
  function engineOff() { if (ctx) { heliQuiet(0.3); if (engSG) engSG.gain.setTargetAtTime(0, ctx.currentTime, 0.3); engGain.gain.setTargetAtTime(0, ctx.currentTime, 0.3); amb.gain.setTargetAtTime(0, ctx.currentTime, 0.5); if (jetN) { jetN.g.gain.setTargetAtTime(0, ctx.currentTime, 0.3); jetN.wg.gain.setTargetAtTime(0, ctx.currentTime, 0.3); } } }
  // spaceship drive: a jet roar (band-passed noise) with a turbine whine on top — no piston engine at all
  let jetN = null;
  function jet(k) {
    if (!ctx || !noiseBuf || !ok(k)) return;
    const t = ctx.currentTime, on = muted ? 0 : 1;
    if (!jetN) {
      const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.7;
      const lo = ctx.createBiquadFilter(); lo.type = 'lowpass'; lo.frequency.value = 5200;
      const g = ctx.createGain(); g.gain.value = 0;
      s.connect(f); f.connect(lo); lo.connect(g); g.connect(master); s.start();
      const w = ctx.createOscillator(); w.type = 'sine'; const wg = ctx.createGain(); wg.gain.value = 0; w.connect(wg); wg.connect(master); w.start();
      jetN = { f, g, w, wg };
    }
    engGain.gain.setTargetAtTime(0, t, 0.2); if (engSG) engSG.gain.setTargetAtTime(0, t, 0.2); heliQuiet(0.2);
    jetN.f.frequency.setTargetAtTime(420 + k * 1900, t, 0.3);
    jetN.g.gain.setTargetAtTime(on * (0.05 + k * 0.16), t, 0.25);
    jetN.w.frequency.setTargetAtTime(1500 + k * 2300, t, 0.4);
    jetN.wg.gain.setTargetAtTime(on * (0.006 + k * 0.012), t, 0.3);
    amb.gain.setTargetAtTime(0, t, 0.5);
  }
  // helicopter: the rotor's blade slap (low noise chopped ~4 times a revolution) over a soft turbine whine
  let heliN = null;
  function heliQuiet(tc) { if (heliN) { heliN.g.gain.setTargetAtTime(0, ctx.currentTime, tc); heliN.wg.gain.setTargetAtTime(0, ctx.currentTime, tc); } }
  function heli(k, spd) {
    if (!ctx || !noiseBuf || !ok(k, spd)) return;
    const t = ctx.currentTime, on = muted ? 0 : 1;
    if (!heliN) {
      const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300; lp.Q.value = 1.2;
      const am = ctx.createGain(); am.gain.value = 0.45;
      const lfo = ctx.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 16;
      const lfoG = ctx.createGain(); lfoG.gain.value = 0.55; lfo.connect(lfoG); lfoG.connect(am.gain);
      const g = ctx.createGain(); g.gain.value = 0;
      s.connect(lp); lp.connect(am); am.connect(g); g.connect(master); s.start(); lfo.start();
      const w = ctx.createOscillator(); w.type = 'triangle'; const wg = ctx.createGain(); wg.gain.value = 0; w.connect(wg); wg.connect(master); w.start();
      heliN = { lp, lfo, g, w, wg };
    }
    engGain.gain.setTargetAtTime(0, t, 0.2); if (engSG) engSG.gain.setTargetAtTime(0, t, 0.2);
    if (jetN) { jetN.g.gain.setTargetAtTime(0, t, 0.2); jetN.wg.gain.setTargetAtTime(0, t, 0.2); }
    heliN.lfo.frequency.setTargetAtTime(5 + k * 13, t, 0.5);
    heliN.lp.frequency.setTargetAtTime(160 + k * 220 + spd * 160, t, 0.3);
    heliN.g.gain.setTargetAtTime(on * (0.03 + k * 0.22 + spd * 0.05), t, 0.3);
    heliN.w.frequency.setTargetAtTime(600 + k * 700, t, 0.6);
    heliN.wg.gain.setTargetAtTime(on * (0.002 + k * 0.007), t, 0.4);
    amb.gain.setTargetAtTime(0, t, 0.5);
  }
  function setMusicVol(v) { if (ok(v)) music.volume = Math.max(0, Math.min(1, v)); }
  function toggle() {
    musicOff = !musicOff;
    $('mute').textContent = musicOff ? '✕' : '♪';
    $('mute').title = musicOff ? 'Музыка выключена (M)' : 'Музыка (M)';
    if (musicOff) music.pause(); else if (unlocked) music.play().catch(() => {});
    if (typeof logMsg === 'function') logMsg(musicOff ? 'Музыка выключена · M — включить' : 'Музыка включена');
  }
  // base alarm: loops while it is wanted
  function siren(on) {
    on = !!on && !muted && unlocked;
    if (on === sirenOn && (!on || !sirenEl.paused)) return;
    sirenOn = on;
    if (on) sirenEl.play().catch(() => { sirenOn = false; }); else { sirenEl.pause(); sirenEl.currentTime = 0; }
  }
  function tone(freq, dur = 0.06, vol = 0.06, type = 'square') {
    if (!ctx || muted || !ok(freq, dur, vol)) return;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = ctx.createGain(); g.gain.value = vol; g.gain.setTargetAtTime(0, ctx.currentTime + dur * 0.7, 0.01);
    o.connect(g); g.connect(master); o.start(); o.stop(ctx.currentTime + dur + 0.05);
  }
  // launch: filtered noise rush
  function whoosh(vol = 1) {
    if (!ctx || muted || !noiseBuf || !ok(vol) || vol <= 0.01) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8;
    f.frequency.setValueAtTime(220, t); f.frequency.exponentialRampToValueAtTime(900, t + 0.4); f.frequency.exponentialRampToValueAtTime(300, t + 1.4);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol * 1.3, t + 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + 1.6);
  }
  // explosion: deep thump + crack
  function boom(pos, vol = 1) {
    if (!ctx || muted) return;
    const { d, pan } = panOf(pos);
    const k = vol * Math.max(0, 1 - d / 1500) ** 1.2; if (!ok(k, pan) || k < 0.01) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(28, t + 1.2);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.7 * k, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    let node = g; o.connect(g);
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan * 0.7)); g.connect(p); node = p; }
    node.connect(master); o.start(t); o.stop(t + 1.7);
    play('hit', 1.1 * k, pan * 0.6, 0.55);
  }
  // a flare cartridge firing: a dull pop, a bright crack, then the magnesium fizz and crackle as it burns away
  function flare(pos, vol = 1) {
    if (!ctx || muted || !noiseBuf) return;
    const { d, pan } = panOf(pos); const k = vol * Math.max(0, 1 - d / 1400) ** 1.3; if (!ok(k, pan) || k < 0.01) return;
    const t = ctx.currentTime, out = ctx.createGain(); let node = out;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan * 0.8)); out.connect(p); node = p; }
    node.connect(master);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(170 + Math.random() * 70, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.1);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.6 * k, t + 0.004); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(og); og.connect(out); o.start(t); o.stop(t + 0.16);
    const n = ctx.createBufferSource(); n.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1300 + Math.random() * 1000; bp.Q.value = 0.8;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(1.0 * k, t + 0.003); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    n.connect(bp); bp.connect(ng); ng.connect(out); n.start(t, Math.random() * 1.5, 0.12);
    const h = ctx.createBufferSource(); h.buffer = noiseBuf; h.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2200 + Math.random() * 800;
    const am = ctx.createGain(); am.gain.value = 0.55;
    const lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 16 + Math.random() * 18;
    const lg = ctx.createGain(); lg.gain.value = 0.45; lfo.connect(lg); lg.connect(am.gain);                 // crackle
    const hg = ctx.createGain(); hg.gain.setValueAtTime(0.0001, t); hg.gain.exponentialRampToValueAtTime(0.26 * k, t + 0.05); hg.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    h.connect(hp); hp.connect(am); am.connect(hg); hg.connect(out); h.start(t, Math.random() * 1.5); h.stop(t + 1.35); lfo.start(t); lfo.stop(t + 1.35);
  }
  // night storm: rolling thunder, and the rain loop
  function thunder(dist = 0.5) {
    if (!ctx || muted || !noiseBuf) return;
    const t = ctx.currentTime, k = 1.1 - dist * 0.7;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(900 - dist * 500, t); f.frequency.exponentialRampToValueAtTime(120, t + 3.5);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9 * k, t + 0.05 + dist * 0.3);
    g.gain.exponentialRampToValueAtTime(0.35 * k, t + 1.2); g.gain.exponentialRampToValueAtTime(0.0001, t + 4.2);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + 4.3);
    play('explosion', 0.5 * k, 0, 0.45);
  }
  let rainNode = null;
  function rain(on) {
    if (!ctx || !noiseBuf) return;
    on = on && !muted;
    if (on && !rainNode) {
      const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2400; f.Q.value = 0.5;
      const g = ctx.createGain(); g.gain.value = 0.0045;
      s.connect(f); f.connect(g); g.connect(master); s.start();
      rainNode = { s, g };
    } else if (!on && rainNode) { rainNode.s.stop(); rainNode = null; }
  }
  const musicState = () => ({ src: music.src.split('/').pop(), paused: music.paused, t: +music.currentTime.toFixed(1), vol: music.volume, err: music.error && music.error.code, ready: music.readyState, musicOff, ctx: ctx && ctx.state, unlocked });
  return { unlock, play, at, engine, engineOff, jet, heli, setMusicVol, toggle, tone, whoosh, boom, siren, musicState, thunder, rain, flare };
})();
$('mute').onclick = () => { audio.unlock(); audio.toggle(); };
const _a1 = new THREE.Vector3(), _a2 = new THREE.Vector3();



// ═══════════ THREE SETUP ═══════════
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, MOBILE ? 1 : 1.5));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.matrixAutoUpdate = false;           // the scene root never moves: no forced re-pass over every object each frame
const SKY = new THREE.Color(0xa3aaae), skyTop = new THREE.Color(0x868f97);          // overcast
scene.background = SKY;
scene.fog = new THREE.Fog(SKY, 520, 2700);
const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 7000);
camera.position.set(-1200, 600, 500); camera.lookAt(-1200, 0, 60);
scene.add(camera);

const hemi = new THREE.HemisphereLight(0xdde2e5, 0x504d42, 1.45);   // soft light from the cloud cover
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xe9e8e3, 1.25);
sun.castShadow = true;
sun.shadow.mapSize.set(MOBILE ? 1024 : 2048, MOBILE ? 1024 : 2048);
let shadowSize = 0;
function setShadowSize(s) {
  if (s === shadowSize) return; shadowSize = s;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 2400 });
  sun.shadow.camera.updateProjectionMatrix(); if (typeof GFX === 'object') GFX.shadowSoft();
}
var GFX;                                  // the renderer (gfx.js): sky, light, water, passes
setShadowSize(140);
scene.add(sun, sun.target);
const SUN_DIR = new THREE.Vector3(0.45, 0.8, 0.35).normalize();
GFX = createGfx({ renderer, scene, camera, sun, hemi, SKY, SUN_DIR, MOBILE });
function placeSun(x, y, z) {
  // moved in whole shadow-map texels, so the shadow edges don't crawl as the camera moves
  const tx = 2 * shadowSize / sun.shadow.mapSize.x * 4; x = Math.round(x / tx) * tx; y = Math.round(y / tx) * tx; z = Math.round(z / tx) * tx;
  sun.position.set(x + SUN_DIR.x * 900, y + SUN_DIR.y * 900, z + SUN_DIR.z * 900);
  sun.target.position.set(x, y, z);
}

const hud = $('hud'), hctx = hud.getContext('2d');
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  const dpr = Math.min(devicePixelRatio, 2);
  hud.width = w * dpr; hud.height = h * dpr; hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
resize();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();

function fwd(h, p, out) { const c = Math.cos(p); return out.set(Math.sin(h) * c, Math.sin(p), Math.cos(h) * c); }
// merge static child meshes that share a material into one mesh (far fewer draw calls)
function compact(g, ex) {
  const by = new Map();
  for (const m of [...g.children]) {
    if (m.isGroup) { if (!ex.has(m) || true) compact(m, ex); continue; }
    if (!m.isMesh || m.isInstancedMesh || m.children.length || ex.has(m) || Array.isArray(m.material)) continue;
    const at = m.geometry.attributes; if (!at.uv || !at.normal || at.color) continue;     // vertex-coloured pieces keep their colours
    if (!by.has(m.material)) by.set(m.material, []);
    by.get(m.material).push(m);
  }
  for (const [mat, list] of by) {
    if (list.length < 2) continue;
    const geos = list.map(m => {
      m.updateMatrix();
      const q = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const k of Object.keys(q.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') q.deleteAttribute(k);
      q.applyMatrix4(m.matrix); return q;
    });
    const mg = mergeGeometries(geos); if (!mg) continue;
    const mesh = new THREE.Mesh(mg, mat); mesh.castShadow = list.some(m => m.castShadow); mesh.receiveShadow = list.some(m => m.receiveShadow);
    for (const m of list) g.remove(m);
    g.add(mesh);
  }
}
function visRefs(vis) {
  const set = new Set();
  const walk = (o, d) => { if (!o || d > 3) return; if (o.isObject3D) { set.add(o); return; } if (Array.isArray(o)) { for (const e of o) walk(e, d + 1); return; } if (typeof o === 'object' && !o.isColor && !o.isMaterial && !o.isTexture) for (const k of Object.keys(o)) walk(o[k], d + 1); };
  for (const k of Object.keys(vis)) if (k !== 'g') walk(vis[k], 0);
  return set;
}
// ── weathering textures shared by every vehicle ──
const WEAR = (() => {
  const mk = (size, draw, srgb) => { const cv = document.createElement('canvas'); cv.width = cv.height = size; draw(cv.getContext('2d'), size); const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
  const R = Math.random;
  // paint: slightly uneven tone, dirt blotches, rain streaks, chipped paint, darker panel edges
  const paint = mk(512, (g, S) => {
    g.fillStyle = '#e6e6e6'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 90; i++) { const x = R() * S, y = R() * S, r = 20 + R() * 70; const gr = g.createRadialGradient(x, y, 0, x, y, r); const d = R() < .5; gr.addColorStop(0, d ? 'rgba(70,62,50,.13)' : 'rgba(255,255,255,.09)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2); }
    for (let i = 0; i < 130; i++) { const x = R() * S, y = R() * S * 0.6, l = 30 + R() * 140; const gr = g.createLinearGradient(0, y, 0, y + l); gr.addColorStop(0, 'rgba(50,44,36,.22)'); gr.addColorStop(1, 'rgba(50,44,36,0)'); g.fillStyle = gr; g.fillRect(x, y, 1 + R() * 3, l); }
    for (let i = 0; i < 500; i++) { g.fillStyle = R() < .6 ? `rgba(40,36,32,${.25 + R() * .4})` : `rgba(150,110,80,${.2 + R() * .3})`; const r = .6 + R() * 2.4; g.beginPath(); g.ellipse(R() * S, R() * S, r, r * (.5 + R()), R() * 3, 0, 7); g.fill(); }
    for (let i = 0; i < 9000; i++) { const v = 120 + R() * 135 | 0; g.fillStyle = `rgba(${v},${v},${v},.10)`; g.fillRect(R() * S, R() * S, 1.5, 1.5); }
  }, true);
  // surface: grey = roughness and height; scratches and pitting
  const surf = mk(256, (g, S) => {
    g.fillStyle = '#b4b4b4'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 7000; i++) { const v = 120 + R() * 120 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(R() * S, R() * S, 1 + R() * 2, 1 + R() * 2); }
    g.lineWidth = 1; for (let i = 0; i < 70; i++) { g.strokeStyle = R() < .5 ? 'rgba(70,70,70,.7)' : 'rgba(235,235,235,.6)'; const x = R() * S, y = R() * S, a = R() * 6.3, l = 8 + R() * 50; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }
  }, false);
  paint.repeat.set(0.3, 0.3); surf.repeat.set(0.6, 0.6);
  return { paint, surf };
})();
// turn a vehicle's flat low-poly look into smooth, weathered, reflective surfaces
function realism(root) {
  root.traverse(o => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m.isMeshStandardMaterial || m.userData.real) continue;
      m.userData.real = true;
      m.flatShading = false;
      if (m.transparent) { m.roughness = 0.06; m.metalness = 0.9; m.envMapIntensity = 2.2; m.needsUpdate = true; continue; }
      const c = m.color, lum = c.r * 0.3 + c.g * 0.6 + c.b * 0.1;
      const glassy = m.roughness <= 0.25, dark = lum < 0.035;
      if (glassy) { m.roughness = 0.05; m.metalness = 0.95; m.envMapIntensity = 2.4; }
      else {
        if (!m.map) m.map = WEAR.paint;
        m.roughnessMap = WEAR.surf;
        m.roughness = dark ? 0.85 : Math.min(0.95, Math.max(0.55, m.roughness));
        m.metalness = Math.max(m.metalness, dark ? 0.25 : 0.4);
        m.envMapIntensity = 1.5; surf(m, 3);
      }
      m.needsUpdate = true;
    }
  });
}
function wrap(a) { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; }

// ═══════════ WORLD GENERATION ═══════════
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function makeNoise(rand) {
  const p = new Uint8Array(512), v = new Float32Array(256);
  for (let i = 0; i < 256; i++) { p[i] = i; v[i] = rand(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 256; i++) p[i + 256] = p[i];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, X = xi & 255, Y = yi & 255;
    const a = v[p[p[X] + Y]], b = v[p[p[X + 1] + Y]], c = v[p[p[X] + Y + 1]], d = v[p[p[X + 1] + Y + 1]];
    const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
    return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
  };
}
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
let H = () => -150;

function camFade(mat, near, far) {
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCfWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvec4 cfw = vec4(transformed,1.0);\n#ifdef USE_INSTANCING\ncfw = instanceMatrix * cfw;\n#endif\nvCfWorld = (modelMatrix * cfw).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCfWorld;')
      .replace('void main() {', `void main() {
  float cfd = distance(vCfWorld, cameraPosition);
  if (cfd < ${far.toFixed(1)}) {
    float cfa = smoothstep(${near.toFixed(1)}, ${far.toFixed(1)}, cfd);
    vec2 cfp = floor(mod(gl_FragCoord.xy, 4.0));
    float cft = (mod(cfp.x * 2.0 + cfp.y * 3.0 + cfp.x * cfp.y, 4.0) + 0.5) / 4.0;
    if (cfa < 0.98 && cft > cfa) discard;
  }`);
  };
  { const f = mat.onBeforeCompile; mat.onBeforeCompile = sh => { f(sh); gfxHook(sh, mat.userData); }; }
  mat.customProgramCacheKey = () => 'cf' + near + '_' + far + gfxKey(mat);
  return mat;
}

// ═══════════ MAPS ═══════════
// 'valley' — the first map (hills, sea in the south); 'ice' — Ледяной остров: a winter island with three
// one mountain massif in the middle cut by narrow zig-zag canyons, dirt tracks around. Both keep the same bases,
// runways, hangars and ports, so the vehicle layout on the server is shared.
const MAP_LIST = [
  { id: 'valley', name: 'Долина', desc: 'Холмы, городки и море на юге' },
  { id: 'ice', name: 'Ледяной остров', desc: 'Зима, горы в центре, ущелья для полётов под ПВО' },
  { id: 'storm', name: 'Ночной шторм', desc: 'Ночь, ливень и молнии; горный лабиринт; без кораблей' },
  { id: 'canyon', name: 'Каньон', desc: 'Пустыня: красные столовые горы, сухое русло; без воды и кораблей' },
  { id: 'ruins', name: 'Руины', desc: 'Разрушенный город: улицы среди руин, стена по краю; без воды и кораблей' },
];
// ── Mars: the ground is a real HiRISE height model (baked to a 10 m grid, maps/mars_h.bin) ──
const MARS = { h: null, GX: 411, GZ: 311, SX: 4100, SZ: 3100, ref: [0, 0] };
// (the Mars map has been retired; MARS.h stays empty)
function marsRaw(x, z) {
  const gx = Math.max(0, Math.min(MARS.GX - 1.001, (x + MARS.SX / 2) / (MARS.SX / (MARS.GX - 1))));
  const gz = Math.max(0, Math.min(MARS.GZ - 1.001, (z + MARS.SZ / 2) / (MARS.SZ / (MARS.GZ - 1))));
  const i = gx | 0, k = gz | 0, fx = gx - i, fz = gz - k, W = MARS.GX, h = MARS.h, j = k * W + i;
  return (h[j] * (1 - fx) + h[j + 1] * fx) * (1 - fz) + (h[j + W] * (1 - fx) + h[j + W + 1] * fx) * fz;
}
function marsH(x, z) {
  if (!MARS.h) return BASE_Y;
  // shifted so each base side sits at BASE_Y; the shift blends across the middle of the map
  const ref = lerp(MARS.ref[0], MARS.ref[1], smooth(-900, 900, x));
  let h = BASE_Y + (marsRaw(x, z) - ref);
  const ax = Math.abs(x);
  let flat = 0;
  for (const b of BASES) flat = Math.max(flat, 1 - smooth(BASE_R + 40, BASE_R + 170, Math.hypot(x - b.x, z - b.z)));
  if (ax > RWY.x0 - 60 && ax < RWY.x1 + 60) flat = Math.max(flat, 1 - smooth(RWY.w + 50, RWY.w + 120, Math.abs(z - RWY.z)));
  if (ax > APRON.x0 - 70 && ax < APRON.x1 + 70) flat = Math.max(flat, apronFlat(x, z));
  h = lerp(h, BASE_Y, flat);
  // crater rims around the play area
  const ez = Math.abs(z) - (MAP_Z - 130), ex = ax - (MAP_X - 120);
  if (ez > 0) h += Math.min(220, ez * 1.3);
  if (ex > 0) h += Math.min(220, ex * 1.3);
  return Math.max(1.5, h);           // no water on Mars: crater floors stop above "sea level"
}
const ISLE = () => MAP_ID === 'ice' || MAP_ID === 'storm';      // the island maps (same outline and bases)
let MAP_ID = 'valley';
let CANYON_CAVES = [], world_villages = [];
const CAVE = { R: 8, CH: 7.5, L: 26 };   // canyon caves: half-width, height, depth of the tunnel             // caves cut into the canyon mesas (filled when the canyon terrain is built)
const mapName = id => (MAP_LIST.find(m => m.id === id) || MAP_LIST[0]).name;

// ── Ледяной остров ──
const ICE = {
  ranges: [   // mountain ridges (x, z), west → east
    [[-700, -470], [-430, -420], [-180, -510], [60, -430], [330, -510], [640, -430]],
    [[-700, 40], [-440, -10], [-150, 80], [150, 0], [430, 70], [700, 30]],
    [[-640, 500], [-400, 560], [-130, 480], [150, 550], [420, 480], [640, 540]],
  ],
  canyons: null,   // built by iceCanyons(): narrow zig-zag gorges through one solid mountain massif
  roads: [    // packed-snow dirt tracks: a ring around the mountains + spurs
    [[-980, -420], [-760, -760], [-380, -900], [0, -930], [380, -900], [760, -760], [980, -420], [1010, -60], [980, 330], [800, 760], [420, 900], [0, 960], [-420, 900], [-800, 760], [-980, 330], [-1010, -60], [-980, -420]],
    [[-1010, -60], [-1150, -60]], [[1010, -60], [1150, -60]], [[-980, 330], [-1060, 300]], [[980, 330], [1060, 300]],
    [[-760, -760], [-560, -800]], [[760, -760], [560, -800]], [[0, 960], [0, 880]],
  ],
  towns: [ { id: 'country', x: 0, z: 930, hx: 26, hz: 26 }, { id: 'vil0', x: -600, z: -850, hx: 88, hz: 90 }, { id: 'vil1', x: 600, z: -850, hx: 88, hz: 90 } ],
  sams: [[-560, -440], [-560, 40], [-520, 510]],     // team 0 targets; the site goes on the highest point nearby
  coastZ: x => { const g = ICE.coast; if (!g) return 600; const i = Math.max(0, Math.min(g.length - 1, Math.round((x + MAP_X + 500) / 10))); return g[i]; },
  grid: null, grids: {}, coasts: {},
};
// Ночной шторм: the massif is a maze — a grid of cells joined by narrow gorges (a random perfect maze with
// a few extra openings, so there are dead ends and more than one way), two ways in from each base
function stormMaze() {
  if (ICE.maze) return ICE.maze;
  const rnd = mulberry32(777), NX = 7, NZ = 6, X0 = -790, Z0 = -640, CX = 1580 / NX, CZ = 1300 / NZ;
  const ctr = [];
  for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) ctr.push([X0 + CX * (i + .5) + (rnd() - .5) * 50, Z0 + CZ * (k + .5) + (rnd() - .5) * 50]);
  const id = (i, k) => k * NX + i, seen = new Uint8Array(NX * NZ), links = [];
  const stack = [[3, 2]]; seen[id(3, 2)] = 1;
  while (stack.length) {
    const [i, k] = stack[stack.length - 1];
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => [i + a, k + b]).filter(([a, b]) => a >= 0 && b >= 0 && a < NX && b < NZ && !seen[id(a, b)]);
    if (!nb.length) { stack.pop(); continue; }
    const [a, b] = nb[Math.floor(rnd() * nb.length)];
    seen[id(a, b)] = 1; links.push([id(i, k), id(a, b)]); stack.push([a, b]);
  }
  // a few walls knocked through: loops, so it isn't one single path
  for (let n = 0; n < 7; n++) {
    const i = Math.floor(rnd() * (NX - 1)), k = Math.floor(rnd() * NZ), h = rnd() < .5;
    const a = id(i, k), b = h ? id(i + 1, k) : id(i, Math.min(NZ - 1, k + 1));
    if (a !== b && !links.some(([p, q]) => (p === a && q === b) || (p === b && q === a))) links.push([a, b]);
  }
  const out = links.map(([a, b]) => [ctr[a], ctr[b]]);
  // the ways in: two from each base side, one from the north coast, one from the south coast
  for (const k of [2, 4]) { const w = ctr[id(0, k)], e = ctr[id(NX - 1, k - 1)]; out.push([[-1060, w[1]], w]); out.push([[1060, e[1]], e]); }
  out.push([[-150, -1100], ctr[id(2, 0)]]); out.push([[150, 1150], ctr[id(4, NZ - 1)]]);
  return (ICE.maze = out);
}
// "a snake that caught a cold": tight, uneven zig-zags, so there is no straight line through
function iceCanyons() {
  if (MAP_ID === 'storm') return stormMaze();
  if (ICE.canyons) return ICE.canyons;
  // long bends (a plane can just make them: turn radius ~100 m) — no straight line of sight end to end
  const rnd = mulberry32(4242), zig = (z0, amp0) => {
    const pts = [[-1060, z0], [-930, z0]];
    let x = -930, side = rnd() < .5 ? 1 : -1;
    while (x < 520) { x += 270 + rnd() * 90; pts.push([x, z0 + side * amp0 * (0.8 + rnd() * 0.35)]); side = -side; }
    pts.push([930, z0], [1060, z0]);
    return pts;
  };
  const gorge = [[-140, -1100], [-140, -980]];
  for (let z = -980, side = 1; z < -420; side = -side) { z += 190 + rnd() * 50; gorge.push([-140 + side * (75 + rnd() * 25), Math.min(z, -420)]); }
  gorge.push([-140, -300]);
  return (ICE.canyons = [zig(-200, 115), zig(300, 115), gorge]);
}
function catmullPts(pts, n = 10) {
  const out = [], p = [pts[0], ...pts, pts[pts.length - 1]];
  for (let i = 1; i < p.length - 2; i++) for (let k = 0; k < n; k++) {
    const t = k / n, t2 = t * t, t3 = t2 * t, q = j => 0.5 * (2 * p[i][j] + (-p[i - 1][j] + p[i + 1][j]) * t + (2 * p[i - 1][j] - 5 * p[i][j] + 4 * p[i + 1][j] - p[i + 2][j]) * t2 + (-p[i - 1][j] + 3 * p[i][j] - 3 * p[i + 1][j] + p[i + 2][j]) * t3);
    out.push([q(0), q(1)]);
  }
  out.push(pts[pts.length - 1]); return out;
}
function segDist(x, z, pts) {
  let d = 1e9;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], dx = x2 - x1, dz = z2 - z1, L = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / L));
    const ex = x - x1 - t * dx, ez = z - z1 - t * dz, e = ex * ex + ez * ez; if (e < d) d = e;
  }
  return Math.sqrt(d);
}
// the height of the island, computed once into a 6 m grid (H samples it)
const ICE_CELL = 8, ICE_X0 = -MAP_X - 500, ICE_Z0 = -MAP_Z - 500, ICE_NX = Math.ceil((MAP_X * 2 + 1000) / ICE_CELL) + 1, ICE_NZ = Math.ceil((MAP_Z * 2 + 1000) / ICE_CELL) + 1;
function iceGrid() {
  const key = MAP_ID;
  if (ICE.grids[key]) { ICE.grid = ICE.grids[key]; ICE.coast = ICE.coasts[key]; return ICE.grid; }
  const n1 = makeNoise(mulberry32(911)), n2 = makeNoise(mulberry32(912)), n3 = makeNoise(mulberry32(913));
  const fbm = (n, x, z, o) => { let s = 0, a = 1, t = 0; for (let i = 0; i < o; i++) { s += n(x, z) * a; t += a; a *= .5; x *= 2.03; z *= 2.03; } return s / t; };
  const ridged = (x, z) => { let s = 0, a = 1, t = 0; for (let i = 0; i < 6; i++) { const v = 1 - Math.abs(n1(x, z) * 2 - 1); s += v * a; t += a; a *= .5; x *= 2.07; z *= 2.07; } return s / t; };
  const ranges = ICE.ranges.map(r => catmullPts(r, 5)), canyons = iceCanyons().map(c => catmullPts(c, 5));
  const bbox = (pts, m) => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); } return [x0 - m, x1 + m, z0 - m, z1 + m]; };
  const rbox = ranges.map(r => bbox(r, 470)), cbox = canyons.map(c => bbox(c, 95));
  const inB = (b, x, z) => x > b[0] && x < b[1] && z > b[2] && z < b[3];
  const g = new Float32Array(ICE_NX * ICE_NZ);
  for (let j = 0; j < ICE_NZ; j++) for (let i = 0; i < ICE_NX; i++) {
    const x = ICE_X0 + i * ICE_CELL, z = ICE_Z0 + j * ICE_CELL, ax = Math.abs(x);
    // island outline: south coast (bulges out in the middle), north coast, the two ends
    // a rounded island with a harbour bay below each base (the ships start there)
    const wob = (fbm(n2, x * 0.004, z * 0.004, 3) - .5) * 110;
    const Ri = Math.pow(ax / 1570, 2.6) + Math.pow(Math.abs(z - 10) / 1075, 2.2);
    let dc = (1 - Ri) * 430 + wob * (Math.hypot(ax - 1200, z - 60) < 420 ? 0.15 : 1);
    const bz = x < 0 ? 660 : 820;                // the blue harbour sits further south, below its airfield
    if (MAP_ID === 'ice') dc = Math.min(dc, (Math.hypot(ax - 1215 + (z - bz) * 0.25, (z - bz) / 1.25) - 190 + wob * 0.6) * 1.4);
    let h = 7 + fbm(n2, x * 0.003 + 5, z * 0.003, 4) * 22;
    // mountains: ridged fractal inside the range masks
    let mask = 0;
    for (let r = 0; r < ranges.length; r++) {
      if (!inB(rbox[r], x, z)) continue;
      const d = segDist(x, z, ranges[r]), w = 150 * (0.45 + 1.1 * fbm(n3, x * 0.006 + r * 7, z * 0.006, 4));
      mask = Math.max(mask, Math.pow(smooth(w * 1.5, w * 0.1, d), 1.4) + 0.2 * smooth(w * 2.1, w * 1.1, d));
    }
    const Rm = Math.hypot(x / 860, (z - 20) / 760) * (1 + (fbm(n3, x * 0.004 + 11, z * 0.004, 3) - .5) * .35);
    mask = Math.max(Math.min(1, mask), smooth(1.0, 0.72, Rm)) * smooth(900 + (n3(x * 0.005, z * 0.005 + 9) - .5) * 200, 640, ax);
    if (mask > 0) h += Math.pow(mask, 0.9) * (190 + 480 * Math.pow(ridged(x * 0.0042, z * 0.0042), 1.6) * (0.55 + 0.7 * fbm(n3, x * 0.0038 + 3, z * 0.0038 - 4, 3)));
    // canyon floors
    let kc = 0;
    for (let ci = 0; ci < canyons.length; ci++) { const c = canyons[ci]; if (!inB(cbox[ci], x, z)) continue; const k = smooth(MAP_ID === 'storm' ? 72 : 90, 20, segDist(x, z + (n2(x * 0.011, z * 0.011 + 31) - .5) * 34, c)); /* shivering walls */ if (k > 0) { h = lerp(h, Math.min(h, 38 + 8 * n2(x * 0.008, z * 0.008)), k); kc = Math.max(kc, k); } }
    // flat bases and runways (same as the first map)
    let flat = 0;
    for (const b of BASES) flat = Math.max(flat, 1 - smooth(BASE_R + 50, BASE_R + 190, Math.hypot(x - b.x, z - b.z)));
    if (ax > RWY.x0 - 60 && ax < RWY.x1 + 60) flat = Math.max(flat, 1 - smooth(RWY.w + 50, RWY.w + 120, Math.abs(z - (x < 0 ? RWY.z : 120 - RWY.z))));    // runway + hangars
    if (ax > APRON.x0 - 70 && ax < APRON.x1 + 70) flat = Math.max(flat, apronFlat(x, z));     // the E-shaped apron
    h = lerp(h, BASE_Y, flat);
    // canyon mouths: one long, even ramp from the base up to the canyon floor (~8°), the same on both sides
    if (kc > 0 && ax > 600) h = lerp(h, BASE_Y + 36 * smooth(1020, 640, ax), kc);
    if (flat > 0.3) dc = Math.max(dc, 70 * flat);      // the runways never run into the sea
    // coast and sea
    if (dc < 60) h = lerp(h, 1.2, smooth(60, 0, dc));
    if (dc < 0) h = Math.max(-26, 1.2 + dc * 0.17);
    g[j * ICE_NX + i] = h;
  }
  ICE.grid = ICE.grids[key] = g;
  // the south coast line (for the ports): first water south of the middle of the island, every 10 m
  const cs = new Float32Array(Math.ceil((MAP_X * 2 + 1000) / 10) + 1);
  for (let k = 0; k < cs.length; k++) { const x = -MAP_X - 500 + k * 10; let z = 100; while (z < MAP_Z + 400 && iceH(x, z) > 0) z += 4; cs[k] = z; }
  ICE.coast = ICE.coasts[key] = cs;
  return g;
}
function iceH(x, z) {
  const g = ICE.grid, fx = (x - ICE_X0) / ICE_CELL, fz = (z - ICE_Z0) / ICE_CELL;
  if (fx < 0 || fz < 0 || fx >= ICE_NX - 1 || fz >= ICE_NZ - 1) return -26;
  const i = fx | 0, j = fz | 0, u = fx - i, w = fz - j, k = j * ICE_NX + i;
  return (g[k] * (1 - u) + g[k + 1] * u) * (1 - w) + (g[k + ICE_NX] * (1 - u) + g[k + ICE_NX + 1] * u) * w;
}
const iceRoadSegs = () => ICE.roadSegs || (ICE.roadSegs = ICE.roads.map(r => catmullPts(r, 14)));
const nearIceRoad = (x, z, m) => iceRoadSegs().some(r => segDist(x, z, r) < m);

const VALLEY_PADS = TOWN_PADS_INIT();
function TOWN_PADS_INIT() {
  return [
    { id: 'country', x: 30, z: -200, hx: 26, hz: 26 },
    { id: 'vil0', x: -560, z: -260, hx: 88, hz: 90 },
    { id: 'vil1', x: 560, z: -260, hx: 88, hz: 90 },
  ];
}
// a ball pushed in and out by noise: leafy clumps, or boulders with flat broken faces
function lumpGeo(r, detail, amp, freq, seed, rock) {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position, n = makeNoise(mulberry32(seed)), v = new THREE.Vector3();
  const f = (x, y, z) => (n(x * freq + 9, y * freq + z * freq * 0.7 + 9) + n(z * freq + 40, x * freq - y * freq * 0.6 + 40)) / 2;
  const cuts = rock ? Array.from({ length: 9 }, (_, i) => { const a = i * 2.4, y = 1 - (i + 0.5) / 4.5, q = Math.sqrt(Math.max(0, 1 - y * y)); return [Math.cos(a) * q, y, Math.sin(a) * q, 0.7 + n(i * 3.3, 5) * 0.28]; }) : [];
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).normalize(); const q = v.clone(); let k = 1 + (f(q.x, q.y, q.z) - 0.5) * 2 * amp + (f(q.x * 2.9, q.y * 2.9, q.z * 2.9) - 0.5) * amp * 0.9; for (const c of cuts) { const d = q.x * c[0] + q.y * c[1] + q.z * c[2]; if (d * k > c[3]) k = c[3] / d; } v.multiplyScalar(r * k); p.setXYZ(i, v.x, v.y, v.z); }
  // shared normals across the ball
  const key = i => Math.round(p.getX(i) * 500) + ',' + Math.round(p.getY(i) * 500) + ',' + Math.round(p.getZ(i) * 500), m = new Map(), idx = [], P = [];
  for (let i = 0; i < p.count; i++) { const k = key(i); if (!m.has(k)) { m.set(k, P.length / 3); P.push(p.getX(i), p.getY(i), p.getZ(i)); } idx.push(m.get(k)); }
  const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); o.setIndex(idx); o.computeVertexNormals(); o.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(P.length / 3 * 2), 2)); return o;
}
// switch the map: the world is rebuilt right after
function applyMap(id) {
  MAP_ID = MAP_LIST.some(m => m.id === id) ? id : 'valley';
  const ice = ISLE(), storm = MAP_ID === 'storm', mars = MAP_ID === 'mars';
  TOWN_PADS.length = 0;
  if (!mars && MAP_ID !== 'ruins') for (const p of (ice ? ICE.towns : VALLEY_PADS)) TOWN_PADS.push(Object.assign({}, p));
  coastZ = ice ? ICE.coastZ : mars ? () => 1e6 : VALLEY_COAST;
  roadZ = ice || mars || MAP_ID === 'ruins' ? () => 1e6 : VALLEY_ROAD;
  GRAV = mars ? 3.7 : 9.8;
  CAM.drone = mars ? [4, 18, 7] : [0, 0, 0];      // Mars space drones: chase camera like a plane
  if (mars) {      // butterscotch sky, dusty haze, a smaller and paler sun
    SKY.set(0xc8a07a); scene.fog.color.copy(SKY); skyTop.set(0x7d5a44);
    scene.fog.near = 500; scene.fog.far = 2900;
    hemi.color.set(0xf2d6bb); hemi.groundColor.set(0x6a3a22); hemi.intensity = 1.25; sun.intensity = 1.15; sun.color.set(0xffe2c4);
    return;
  }
  const sky = new THREE.Color(storm ? 0x0c1117 : ice ? 0xb4bfc7 : 0xa3aaae);
  SKY.copy(sky); scene.fog.color.copy(sky); skyTop.set(storm ? 0x04060a : 0x868f97);
  scene.fog.near = storm ? 80 : ice ? 420 : 520; scene.fog.far = storm ? 820 : ice ? 2500 : 2700;
  hemi.color.set(storm ? 0x6a7e98 : ice ? 0xe4ecf2 : 0xdde2e5); hemi.groundColor.set(storm ? 0x0a0a0a : ice ? 0x8a929a : 0x504d42);
  hemi.intensity = storm ? 0.16 : 1.45; sun.intensity = storm ? 0.2 : 1.25; sun.color.set(storm ? 0x9db4d8 : 0xe9e8e3);
  if (MAP_ID === 'canyon') {     // desert: warm dusty haze, clear blue sky above, hard bright sun; no sea anywhere
    coastZ = () => 1e6;
    SKY.set(0xd9c7aa); scene.fog.color.copy(SKY); skyTop.set(0x5d93cc);
    scene.fog.near = 650; scene.fog.far = 3300;
    hemi.color.set(0xf6e4cc); hemi.groundColor.set(0x7a4a2e); hemi.intensity = 1.3; sun.intensity = 1.6; sun.color.set(0xfff0da);
  }
  if (MAP_ID === 'ruins') {      // a ruined city under a low grey overcast: dusty haze, soft light; no sea
    coastZ = () => 1e6;
    SKY.set(0xa6a7a3); scene.fog.color.copy(SKY); skyTop.set(0x7e848a);
    scene.fog.near = 420; scene.fog.far = 2500;
    hemi.color.set(0xc9ccd0); hemi.groundColor.set(0x5a5146); hemi.intensity = 1.4; sun.intensity = 1.15; sun.color.set(0xfff1dc);
  }
  if (ice) iceGrid();
  GFX.applyMap(MAP_ID);
}
const waterUniforms = { uTime: { value: 0 } };
const VALLEY_COAST = x => 440 + Math.sin(x * 0.0023) * 55 + Math.sin(x * 0.007 + 1) * 15;
let coastZ = VALLEY_COAST;
const teamX = (team, x) => team === 0 ? x : -x;
const VALLEY_ROAD = x => 60 + Math.sin(x * 0.004) * 80;
let roadZ = VALLEY_ROAD;
// fixed town sites (the terrain is flattened under them; the same every match)
const TOWN_PADS = TOWN_PADS_INIT();
const inPad = (x, z, m = 0) => TOWN_PADS.some(p => Math.abs(x - p.x) < p.hx + m && Math.abs(z - p.z) < p.hz + m);
const onBasePad = (x, z) => BASES.some(b => Math.hypot(x - b.x, z - b.z) < BASE_R + 15) || nearHelipad(x, z, 22) || (Math.abs(x) > RWY.x0 - 50 && Math.abs(z - rwyZ(sideTeam(x))) < RWY.w + 25) || (Math.abs(x) > APRON.x0 - 70 && Math.abs(x) < APRON.x1 + 70 && apronFlat(x, z) > 0.9);

function buildWorld(seed) {
  if (world) { scene.remove(world.group); world.group.traverse(o => { if (o.geometry) o.geometry.dispose(); }); }
  const rand = mulberry32(seed);
  const n1 = makeNoise(mulberry32(777)), n2 = makeNoise(mulberry32(778));   // terrain is the same every match
  const fbm = (x, z) => { let s = 0, a = 1, f = 1; for (let i = 0; i < 5; i++) { s += (n1(x * f, z * f) - .5) * a; a *= .5; f *= 2.03; } return s; };
  const ICEMAP = ISLE(), WINTER = MAP_ID === 'ice', STORM = MAP_ID === 'storm', MARSMAP = MAP_ID === 'mars', CANYON = MAP_ID === 'canyon', RUINS = MAP_ID === 'ruins', NOSEA = MARSMAP || CANYON || RUINS;
  if (ICEMAP) H = iceH;
  else if (MARSMAP) H = marsH;
  else if (CANYON) {
    // red flat-topped mesas and buttes on a sandy floor, a dry riverbed winding north to south; the bases, runways,
    // the road between the bases and the towns stay open ground
    const n3 = makeNoise(mulberry32(5150)), n4 = makeNoise(mulberry32(5151));
    const fb = (n, x, z, o) => { let s = 0, a = 1, f = 1, t = 0; for (let i = 0; i < o; i++) { s += (n(x * f, z * f) - .5) * a; t += a; a *= .5; f *= 2.05; } return s / t; };
    const wadi = catmullPts([[-260, -1250], [-140, -900], [120, -640], [-40, -380], [90, -120], [-80, 160], [130, 460], [-60, 820], [40, 1250]], 8);
    H = (x, z) => {
      const ax = Math.abs(x);
      let h = BASE_Y + 2 + fb(n2, x * 0.004, z * 0.004, 3) * 14 + fb(n4, x * 0.02, z * 0.02, 2) * 1.5;
      // keep-clear mask: bases, airfields, the road, the towns
      let clear = 0;
      for (const b of BASES) clear = Math.max(clear, smooth(BASE_R + 330, BASE_R + 170, Math.hypot(x - b.x, z - b.z)));
      if (ax > 880) clear = Math.max(clear, smooth(260, 150, Math.abs(z - RWY.z)));
      if (ax < 1100) clear = Math.max(clear, smooth(95, 55, Math.abs(z - roadZ(x))));
      for (const p of TOWN_PADS) clear = Math.max(clear, smooth(150, 80, Math.hypot(Math.max(0, Math.abs(x - p.x) - p.hx), Math.max(0, Math.abs(z - p.z) - p.hz))));
      // mesas: a blobby noise field cut flat at the top, with a second step on the bigger ones, and lone buttes
      const m = fb(n3, x * 0.0021 + 7, z * 0.0021 - 3, 4) + 0.05 * fb(n4, x * 0.012, z * 0.012, 2);
      const lift = smooth(0.015, 0.05, m) * (88 + 26 * fb(n4, x * 0.003, z * 0.003, 2)) + smooth(0.13, 0.16, m) * 48;
      h += lift * (1 - clear) * smooth(MAP_X + 60, MAP_X - 220, ax) * smooth(MAP_Z + 60, MAP_Z - 220, Math.abs(z));
      // the dry riverbed: a shallow sandy channel (cuts through the mesas as a gorge)
      const w = segDist(x, z, wadi), kw = smooth(70, 26, w);
      if (kw > 0) h = lerp(h, BASE_Y - 3.5, kw);
      // flat bases, runways and apron
      let flat = 0;
      for (const b of BASES) flat = Math.max(flat, 1 - smooth(BASE_R + 50, BASE_R + 190, Math.hypot(x - b.x, z - b.z)));
      if (ax > RWY.x0 - 60 && ax < RWY.x1 + 60) flat = Math.max(flat, 1 - smooth(RWY.w, RWY.w + 70, Math.abs(z - RWY.z)));
      if (ax > APRON.x0 - 70 && ax < APRON.x1 + 70) flat = Math.max(flat, apronFlat(x, z));
      h = lerp(h, BASE_Y, flat);
      // no mountains round the edge: open sand out to the horizon (an invisible wall keeps the battle in, see zoneWall);
      // the ground eases down at the very edge of the drawn terrain onto the endless sand plain
      h = lerp(h, 1.2, Math.max(smooth(MAP_X + 300, MAP_X + 440, ax), smooth(MAP_Z + 300, MAP_Z + 440, Math.abs(z))));
      return Math.max(1.2, h);
    };
    // caves: a low hole in the foot of a cliff, a tunnel straight into the mesa. The coarse ground is cut down under it;
    // the rock above is drawn again finely (see the build below) with the hole cut out of the cliff face
    const H0 = H, DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]], caves = [], { R: CR, CH, L: CL } = CAVE;
    const okZone = (x, z) => BASES.every(b => Math.hypot(x - b.x, z - b.z) > BASE_R + 220) && Math.abs(x) < MAP_X - 260 && Math.abs(z) < MAP_Z - 260 && Math.abs(z - roadZ(x)) > 60;
    for (let gz = -MAP_Z + 260; gz <= MAP_Z - 260; gz += 25) for (let gx = -MAP_X + 260; gx <= MAP_X - 260; gx += 25) {
      if (!okZone(gx, gz) || caves.some(c => Math.hypot(c.x - gx, c.z - gz) < 280)) continue;
      const fl = H0(gx, gz); if (fl > BASE_Y + 8) continue;
      for (const [dx, dz] of DIRS) {
        const px = -dz, pz = dx, at = (t, w) => H0(gx + dx * t + px * w, gz + dz * t + pz * w);
        if ([-CR - 8, 0, CR + 8].some(w => at(-18, w) > fl + 4)) continue;                                      // open ground in front
        let u0 = -1; for (let t = 0; t <= 24; t++) if (at(t, 0) > fl + 2.5) { u0 = t; break; }                  // the foot of the cliff
        if (u0 < 0) continue;
        let u1 = -1; for (let t = u0; t <= u0 + 20; t++) if ([-CR - 2, -CR / 2, 0, CR / 2, CR + 2].every(w => at(t, w) > fl + CH + 2.5)) { u1 = t; break; }   // rock over the roof
        if (u1 < 0) continue;
        let ok = true; for (let t = u1 + 4; t <= u1 + CL + 14; t += 5) for (const w of [-CR - 28, -CR - 14, -CR, 0, CR, CR + 14, CR + 28]) if (at(t, w) < fl + CH + 12) ok = false;
        if (!ok) continue;
        caves.push({ x: gx, z: gz, dx, dz, fl, u0, u1, n: caves.length }); break;
      }
      if (caves.length >= 14) break;
    }
    for (const c of caves) { let top = 0; for (let t = c.u1; t <= c.u1 + CL + 18; t += 4) for (const w of [-CR - 30, -CR - 12, 0, CR + 12, CR + 30]) top = Math.max(top, H0(c.x + c.dx * t - c.dz * w, c.z + c.dz * t + c.dx * w)); c.top = top; c.H0 = H0; }
    CANYON_CAVES = caves;
    H = (x, z) => {
      let h = H0(x, z);
      for (const c of caves) {
        const u = (x - c.x) * c.dx + (z - c.z) * c.dz, w = Math.abs(-(x - c.x) * c.dz + (z - c.z) * c.dx);
        if (u < -34 || u > c.u1 + CL + 18 || w > CR + 30) continue;
        h = lerp(h, c.fl, smooth(CR + 26, CR + 13, w) * smooth(c.u1 + CL + 16, c.u1 + CL + 4, u) * smooth(c.u0 - 14, c.u0 - 2, u));     // the tunnel (wide: the ground grid is 13 m)
        if (u < c.u0) h = lerp(h, c.fl, smooth(CR + 24, CR + 10, w) * smooth(-34, -20, u));                                    // a clear way in
      }
      return h;
    };
  }
  else if (RUINS) H = (x, z) => {
    // the ruined city: flat ground inside the wall, the bases and airfields level; low hills beyond the wall that
    // ease down at the edge of the drawn ground onto a plain
    const ax = Math.abs(x), az = Math.abs(z);
    let h = BASE_Y + 0.4 + (n2(x * 0.004, z * 0.004) - .5) * 2.4;
    let flat = 0;
    for (const b of BASES) flat = Math.max(flat, 1 - smooth(BASE_R + 45, BASE_R + 130, Math.hypot(x - b.x, z - b.z)));
    if (ax > RWY.x0 - 80) flat = Math.max(flat, 1 - smooth(RWY.w + 40, RWY.w + 150, Math.abs(z - RWY.z)));
    if (ax > APRON.x0 - 70 && ax < APRON.x1 + 70) flat = Math.max(flat, apronFlat(x, z));
    h = lerp(h, BASE_Y, flat);
    const d = Math.max(ax - RUINS_C.WX - 75, az - RUINS_C.WZ - 75);   // a flat strip 75 m wide outside the wall
    if (d > 0) h = lerp(h + smooth(0, 230, d) * (70 + 60 * n2(x * 0.005, z * 0.005)) + (n2(x * 0.03, z * 0.03) - .5) * 8 * smooth(0, 60, d), 1.2, smooth(320, 440, d));
    return Math.max(1.2, h);
  };
  else H = (x, z) => {
    // rolling hills, flattened at both bases and their runways
    let h = BASE_Y + Math.max(-3, fbm(x * 0.0024 + 3, z * 0.0024 - 2) * 85 + 10);
    let flat = 0;
    for (const b of BASES) flat = Math.max(flat, 1 - smooth(BASE_R + 50, BASE_R + 190, Math.hypot(x - b.x, z - b.z)));
    const ax = Math.abs(x);
    if (ax > RWY.x0 - 60 && ax < RWY.x1 + 60) flat = Math.max(flat, 1 - smooth(RWY.w, RWY.w + 70, Math.abs(z - RWY.z)));
    if (ax > APRON.x0 - 70 && ax < APRON.x1 + 70) flat = Math.max(flat, apronFlat(x, z));
    h = lerp(h, BASE_Y, flat);
    // mountains along the north edge and the sides
    if (z < -MAP_Z + 220) h += Math.min(240, (-MAP_Z + 220 - z) * 1.1) + (n2(x * 0.01, z * 0.01) - .5) * 40 * smooth(-MAP_Z + 220, -MAP_Z, z);
    if (ax > MAP_X - 140) h += Math.min(240, (ax - MAP_X + 140) * 1.1);
    // coast and sea to the south
    const cz = coastZ(x);
    if (z > cz - 70) h = lerp(h, 1.2, smooth(cz - 70, cz, z));
    if (z > cz) h = Math.max(-26, 1.2 - (z - cz) * 0.17);
    return h + (n2(x * 0.05, z * 0.05) - .5) * 0.6 * (1 - flat);
  };
  // town sites: flat at the average height of their footprint, blending out over 70 m
  { const H0 = H;
    for (const p of TOWN_PADS) {
      if (p.like) { p.y = TOWN_PADS.find(q => q.id === p.like).y; continue; }
      let s = 0, n = 0; for (let i = -4; i <= 4; i++) for (let k = -4; k <= 4; k++) { s += H0(p.x + i / 4 * p.hx, p.z + k / 4 * p.hz); n++; }
      p.y = Math.max(BASE_Y, s / n);
    }
    H = (x, z) => {
      let h = H0(x, z);
      for (const p of TOWN_PADS) {
        const d = Math.hypot(Math.max(0, Math.abs(x - p.x) - p.hx), Math.max(0, Math.abs(z - p.z) - p.hz));
        if (d < 70) h = lerp(h, p.y, 1 - smooth(0, 70, d));
      }
      return h;
    };
  }

  const group = new THREE.Group();
  const boxes = [];             // axis-aligned solid blocks {x,z,hx,hz,y0,y1}
  const dummy = new THREE.Object3D();
  const addBox = (x, z, hx, hz, y1) => boxes.push({ x, z, hx, hz, y0: -5, y1 });
  const covers = [];
  if (!CANYON) CANYON_CAVES = [];
  world_villages = [];

  // ── terrain ──
  const SX = MAP_X * 2 + 900, SZ = MAP_Z * 2 + 900;
  let geo = new THREE.PlaneGeometry(SX, SZ, 320, 220);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, H(pos.getX(i), pos.getZ(i)));
  // rain and wind have cut gullies into the steep slopes (the same on every computer: it only depends on the map)
  if (!MARSMAP) erodeGrid(pos, 320, 220, SX, SZ, ICEMAP ? 15 : CANYON ? 9 : 11, CANYON ? (x, z) => CANYON_CAVES.some(c => Math.hypot(c.x - x, c.z - z) < 75) : null);
  // from here on the ground height is the drawn surface itself (the same triangles the GPU draws), so nothing
  // can sink into a slope where the 10 m terrain triangles sit above the smooth height function
  {
    const NX = 320, NZ = 220, W = NX + 1, cw = SX / NX, cz = SZ / NZ, hv = new Float32Array(W * (NZ + 1)), Hs = H;
    for (let iz = 0; iz <= NZ; iz++) for (let ix = 0; ix <= NX; ix++) hv[iz * W + ix] = pos.getY(iz * W + ix);
    H = (x, z) => {
      const gx = (x + SX / 2) / cw, gz = (z + SZ / 2) / cz;
      if (!(gx >= 0 && gz >= 0 && gx < NX && gz < NZ)) return Hs(x, z);
      const ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz, i = iz * W + ix;
      const ha = hv[i], hb = hv[i + W], hc = hv[i + W + 1], hd = hv[i + 1];
      return fx + fz <= 1 ? ha + (hd - ha) * fx + (hb - ha) * fz : hc + (hb - hc) * (1 - fx) + (hd - hc) * (1 - fz);
    };
  }
  geo = geo.toNonIndexed(); geo.computeVertexNormals();
  const p2 = geo.attributes.position, nrm = geo.attributes.normal;
  const cols = new Float32Array(p2.count * 3);
  const cG1 = new THREE.Color(1.22, 1.24, 1.12), cG2 = new THREE.Color(1.34, 1.28, 1.08), cDirt = new THREE.Color(1.3, 1.12, 0.92), cRock = new THREE.Color(1.15, 1.12, 1.08),
        cSand = new THREE.Color(1.9, 1.75, 1.3), cWet = new THREE.Color(1.1, 1.02, 0.86), cBase = new THREE.Color(1.15, 1.13, 1.1), cSnow = new THREE.Color(2.6, 2.65, 2.7), c = new THREE.Color();
  const cIce = new THREE.Color(0.8, 0.82, 0.86), cIce2 = new THREE.Color(0.72, 0.76, 0.82), cGrassW = new THREE.Color(0.5, 0.5, 0.4), cRockW = new THREE.Color(0.33, 0.34, 0.37),
        cPeak = new THREE.Color(0.9, 0.92, 0.96), cBaseW = new THREE.Color(0.6, 0.6, 0.6), cShore = new THREE.Color(0.55, 0.57, 0.6);
  const cDesert = new THREE.Color(0.8, 0.58, 0.32), cDesert2 = new THREE.Color(0.86, 0.65, 0.38), cMesaTop = new THREE.Color(0.66, 0.36, 0.2), cCliff = new THREE.Color(0.44, 0.17, 0.09),
        cCliff2 = new THREE.Color(0.58, 0.27, 0.14), cWadi = new THREE.Color(0.9, 0.74, 0.5), cBaseD = new THREE.Color(0.74, 0.64, 0.5);
  // the canyon's ground colour at a point (the terrain and the rock drawn over the caves share it)
  const canyonCol = (c, x, y, z, slope) => {
    const band = 0.5 + 0.5 * Math.sin(y * 0.22 + n2(x * 0.01, z * 0.01) * 3);
    c.copy(cDesert).lerp(cDesert2, n2(x * 0.005, z * 0.005));
    if (y > 26) c.lerp(cMesaTop, smooth(26, 60, y));
    if (slope > 0.2) c.copy(cCliff).lerp(cCliff2, band).multiplyScalar(0.92 + 0.12 * smooth(30, 140, y));
    if (y < BASE_Y - 0.5) c.lerp(cWadi, 0.75);
    for (const b of BASES) if (Math.hypot(x - b.x, z - b.z) < BASE_R) c.lerp(cBaseD, 0.4);
    if (inPad(x, z, -4)) c.lerp(cBaseD, 0.3);
    return c;
  };
  const cStreetR = new THREE.Color(0.25, 0.225, 0.19), cRubR = new THREE.Color(0.2, 0.195, 0.185), cConcR = new THREE.Color(0.29, 0.28, 0.26), cHillR = new THREE.Color(0.24, 0.205, 0.16), cHillR2 = new THREE.Color(0.19, 0.18, 0.155);
  const cMud = new THREE.Color(1.0, 0.86, 0.66), cWetRock = new THREE.Color(0.72, 0.74, 0.78), cMoss = new THREE.Color(0.95, 1.1, 0.8), cBaseS = new THREE.Color(1.05, 1.05, 1.02);
  for (let i = 0; i < p2.count; i += 3) {
    const x = (p2.getX(i) + p2.getX(i + 1) + p2.getX(i + 2)) / 3, y = (p2.getY(i) + p2.getY(i + 1) + p2.getY(i + 2)) / 3, z = (p2.getZ(i) + p2.getZ(i + 1) + p2.getZ(i + 2)) / 3;
    const slope = 1 - nrm.getY(i);
    if (MARSMAP) {   // the HiRISE photo carries the colour; bases and pads a little lighter, steep faces a touch darker
      c.setRGB(1, 1, 1);
      if (slope > 0.3) c.multiplyScalar(1 - Math.min(0.25, (slope - 0.3) * 0.6));
      for (const b of BASES) if (Math.hypot(x - b.x, z - b.z) < BASE_R) c.lerp(new THREE.Color(1.25, 1.15, 1.05), 0.35);
      for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
      continue;
    }
    if (CANYON) {   // sand on the floor, red rock with banded strata on the cliffs, orange crust on the mesa tops
      canyonCol(c, x, y, z, slope);
      c.multiplyScalar(0.96 + rand() * 0.06);
      for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
      continue;
    }
    if (RUINS) {    // dusty streets, grey rubble in the blocks, pale old concrete on the bases, brown-grey hills beyond the wall
      const d = Math.max(Math.abs(x) - RUINS_C.WX, Math.abs(z) - RUINS_C.WZ);
      if (d > 3) c.copy(cHillR).lerp(cHillR2, n2(x * 0.006, z * 0.006)).lerp(cRubR, Math.min(1, slope * 2));
      else if (ruinClear(x, z, 12)) c.copy(cConcR).lerp(cStreetR, n2(x * 0.02, z * 0.02) * 0.6);
      else if (ruinStreet(x, z)) c.copy(cStreetR);
      else c.copy(cStreetR).lerp(cRubR, 0.4);
      c.multiplyScalar(0.94 + rand() * 0.08);
      for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
      continue;
    }
    if (STORM) {    // wet summer night: dark grass, mud on the tracks' sides, dark wet rock on the slopes, moss up high
      c.copy(cG1).lerp(cG2, n2(x * 0.004, z * 0.004)).multiplyScalar(0.78);
      if (y > 3 && y < 80 && n2(x * 0.012 + 4, z * 0.012) > 0.64) c.lerp(cMud, 0.5);
      if (slope > 0.22) c.lerp(cWetRock, Math.min(1, (slope - 0.22) * 2.4));
      if (y > 360) c.lerp(cMoss, smooth(360, 520, y) * 0.5);
      for (const b of BASES) if (Math.hypot(x - b.x, z - b.z) < BASE_R) c.lerp(cBaseS, 0.35);
      if (inPad(x, z, -4)) c.lerp(cBaseS, 0.25);
      if (y < 3) c.lerp(cSand, smooth(3, 1, y) * 0.7);
      if (y < 0) c.copy(cWet);
      c.multiplyScalar(0.96 + rand() * 0.06);
      for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
      continue;
    }
    if (ICEMAP) {   // snow everywhere, grey rock on the steep slopes, a little dead grass showing through on the plains
      c.copy(cIce).lerp(cIce2, n2(x * 0.004, z * 0.004));
      if (y > 3 && y < 60 && n2(x * 0.012 + 4, z * 0.012) > 0.66) c.lerp(cGrassW, 0.55);
      if (slope > 0.22) c.lerp(cRockW, Math.min(1, (slope - 0.22) * 2.6) * (1 - 0.55 * smooth(330, 470, y)));
      if (y > 300) c.lerp(cPeak, smooth(300, 420, y) * 0.7);
      for (const b of BASES) if (Math.hypot(x - b.x, z - b.z) < BASE_R) c.lerp(cBaseW, 0.45);
      if (inPad(x, z, -4)) c.lerp(cBaseW, 0.3);
      if (y < 3) c.lerp(cShore, smooth(3, 1, y));
      if (y < 0) c.copy(cWet);
      c.multiplyScalar(0.96 + rand() * 0.06);
      for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
      continue;
    }
    c.copy(cG1).lerp(cG2, n2(x * 0.004, z * 0.004));
    if (n2(x * 0.02 + 9, z * 0.02) > 0.7) c.lerp(cDirt, 0.6);
    if (slope > 0.18) c.lerp(cRock, Math.min(1, (slope - 0.18) * 3));
    if (y > 200) c.lerp(cSnow, smooth(200, 270, y) * 0.85);
    for (const b of BASES) if (Math.hypot(x - b.x, z - b.z) < BASE_R) c.lerp(cBase, 0.5);
    if (inPad(x, z, -4)) c.lerp(cBase, 0.35);
    if (y < 3) c.lerp(cSand, smooth(3, 1, y));
    if (y < 0) c.copy(cWet);
    c.multiplyScalar(0.94 + rand() * 0.1);
    for (let k = 0; k < 3; k++) { cols[(i + k) * 3] = c.r; cols[(i + k) * 3 + 1] = c.g; cols[(i + k) * 3 + 2] = c.b; }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const groundTex = GROUND_TEX || (GROUND_TEX = new THREE.TextureLoader().load('models/ground.jpg?v=' + ASSET_V));
  groundTex.wrapS = groundTex.wrapT = THREE.RepeatWrapping; groundTex.repeat.set(SX / 16, SZ / 16); groundTex.colorSpace = THREE.SRGBColorSpace; groundTex.anisotropy = 8;
  let tmat = new THREE.MeshStandardMaterial({ vertexColors: true, map: groundTex, roughness: 1, flatShading: true });
  if (MARSMAP) {
    const mt = MARS_TEX || (MARS_TEX = new THREE.TextureLoader().load('maps/mars_tex.jpg?v=' + ASSET_V));
    mt.colorSpace = THREE.SRGBColorSpace; mt.anisotropy = 8;
    tmat = new THREE.MeshStandardMaterial({ vertexColors: true, map: mt, roughness: 1 });
  }
  // two scales of the same ground picture, so the repeat doesn't show
  if (!MARSMAP) tmat.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
    vec4 sampledDiffuseColor = texture2D( map, vMapUv );
    vec4 tex2 = texture2D( map, vMapUv * 0.213 + vec2(0.37, 0.71) );
    diffuseColor *= mix( vec4(1.0), mix( sampledDiffuseColor, tex2, 0.45 ) * ${WINTER ? '2.6' : CANYON || RUINS ? '2.2' : '1.0'}, ${WINTER ? '0.3' : CANYON || RUINS ? '0.45' : '1.0'} );`); };
  groundMaterial(tmat, MAP_ID); geo = smoothGround(geo);
  if (CANYON || RUINS) {   // the plain beyond the drawn ground, out to the horizon
    const plain = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000), surf(new THREE.MeshStandardMaterial({ color: RUINS ? 0x57503f : 0xc3ad86, roughness: 1 }), 1));
    plain.rotation.x = -Math.PI / 2; plain.position.y = 0.9; plain.receiveShadow = true; group.add(plain);
  }
  const terrain = new THREE.Mesh(geo, tmat);
  terrain.receiveShadow = true;
  group.add(terrain);

  // ── sea ──
  const seaRect = new THREE.Vector4(-SX / 2 - 1000, ICEMAP ? -SZ / 2 - 1000 : MAP_Z - 1200, SX / 2 + 1000, ICEMAP ? SZ / 2 + 1000 : MAP_Z + 1200);      // where there is sea at all
  const wmat = new THREE.MeshStandardMaterial({ color: STORM ? 0x1e2c34 : ICEMAP ? 0x3b5f74 : 0x3f6d78, roughness: .35, metalness: .15, flatShading: true, transparent: true, opacity: .9 });
  wmat.userData.seaR = { value: seaRect };
  const water = new THREE.Mesh(seaGeometry(), wmat); water.frustumCulled = false; water.renderOrder = 1; water.receiveShadow = true; seaMaterial(wmat, MAP_ID); if (!NOSEA) group.add(water);
  GFX.terrain(H, SX, SZ); GFX.setSea(NOSEA ? null : water, seaRect);

  // ── materials ──
  const M = (color, extra = {}) => surf(new THREE.MeshStandardMaterial(Object.assign({ color, roughness: .85, flatShading: true }, extra)), 1);
  const mWall = M(0x9a9384), mWall2 = M(0x7f8a7a), mRoof = M(0x5b4a3e), mMetal = M(0x80878a, { metalness: .4, roughness: .55 }), mDark = M(0x3a3d3e),
        mConc = M(0xa29f96), mWood = M(0x6e5840), mRed = M(0x9a3a2e), mWhite = M(0xe2e0d8), mGlass = M(0x2a3a44, { metalness: .5, roughness: .2 });
  const mk = (geo, mat, x, y, z, ry = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; m.receiveShadow = true; group.add(m); return m; };
  const PR = { win: [], crate: [], barrel: [], lamp: [], bulb: [], rl: [], pole: [], bush: [], rock: [], hay: [], cloud: [] };
  const winBox = (x, z, w, d, y) => {
    for (let a = -w / 2 + 1.8; a <= w / 2 - 1.8 + 0.01; a += 3.4) { PR.win.push([x + a, y, z + d / 2 + 0.03, 0]); PR.win.push([x + a, y, z - d / 2 - 0.03, 0]); }
    for (let a = -d / 2 + 1.8; a <= d / 2 - 1.8 + 0.01; a += 3.4) { PR.win.push([x + w / 2 + 0.03, y, z + a, Math.PI / 2]); PR.win.push([x - w / 2 - 0.03, y, z + a, Math.PI / 2]); }
  };
  const tentGeo = (() => { const sh = new THREE.Shape(); sh.moveTo(-3, 0); sh.lineTo(3, 0); sh.lineTo(0, 3); sh.closePath(); const g = new THREE.ExtrudeGeometry(sh, { depth: 7, bevelEnabled: false }); g.translate(0, 0, -3.5); return g; })();
  const block = (x, z, w, h, d, mat, y = null) => { const y0 = y ?? H(x, z) - 0.5; mk(new THREE.BoxGeometry(w, h, d), mat, x, y0 + h / 2, z); addBox(x, z, w / 2, d / 2, y0 + h); };

  // ── the two bases ──
  const rwTex = (() => {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 512;
    const g = cv.getContext('2d'); g.fillStyle = '#3c3e3f'; g.fillRect(0, 0, 64, 512);
    g.fillStyle = '#d8d6cc'; for (let y = 10; y < 512; y += 64) g.fillRect(29, y, 6, 36);
    g.fillRect(2, 0, 3, 512); g.fillRect(59, 0, 3, 512);
    const t = new THREE.CanvasTexture(cv); t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 6); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const flagTex = team => { const cv = document.createElement('canvas'); cv.width = 64; cv.height = 40; const g = cv.getContext('2d'); g.fillStyle = TEAM_CSS[team]; g.fillRect(0, 0, 64, 40); g.fillStyle = '#f3f1e8'; g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.fillText(team ? 'Б' : 'А', 32, 30); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const samSites = [], hangarsW = [], decks = [];
  // «Руины»: the runways, aprons and base squares are old concrete, drifted with dust and cracked (UVs in 40 m tiles)
  const ruinUV = (g, w, h) => { if (RUINS) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 40, uv.getY(i) * h / 40); } return g; };
  const mRuinC = RUINS ? surf(new THREE.MeshStandardMaterial({ map: ruinTex('tile'), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), 1) : null;
  for (const team of [0, 1]) {
    const bx = BASES[team].x, bz = BASES[team].z, sx = team ? -1 : 1;   // sx: direction towards the map centre
    // runway
    const rl = RWY.x1 - RWY.x0 + 40;
    const rw = new THREE.Mesh(new THREE.PlaneGeometry(RWY.w * 2, rl), surf(new THREE.MeshStandardMaterial({ map: RUINS ? ruinTex('rwy') : rwTex, roughness: .95, polygonOffset: true, polygonOffsetFactor: -2 }), 1));
    rw.rotation.set(-Math.PI / 2, 0, Math.PI / 2); rw.position.set(teamX(team, -(RWY.x0 + RWY.x1) / 2), BASE_Y + 0.05, rwyZ(team)); rw.receiveShadow = true; group.add(rw);
    // E-shaped apron: the spine and three arms up to the runway, each with a yellow centre line and a stop bar
    { const mA = surf(new THREE.MeshStandardMaterial({ color: RUINS ? 0xe4e0d8 : 0x5f6264, map: RUINS ? ruinTex('tile') : null, roughness: .95, polygonOffset: true, polygonOffsetFactor: -2 }), 1);
      const mY = new THREE.MeshStandardMaterial({ color: 0xd9b02a, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3 });
      const slab = (xc, u0, u1, w, m, y) => { const p = new THREE.Mesh(ruinUV(new THREE.PlaneGeometry(w, u1 - u0), w, u1 - u0), m); p.rotation.x = -Math.PI / 2; p.position.set(teamX(team, -xc), BASE_Y + y, afZ(team, RWY.z + (u0 + u1) / 2)); p.receiveShadow = true; group.add(p); };
      const xs = APRON.arms.map(a => a[0]), xa = Math.min(...xs) - 11, xb = Math.max(...xs) + 11;
      // spine (a plane along x: width = length along x)
      { const p = new THREE.Mesh(ruinUV(new THREE.PlaneGeometry(xb - xa, APRON.spine[1] - APRON.spine[0]), xb - xa, APRON.spine[1] - APRON.spine[0]), mA); p.rotation.x = -Math.PI / 2; p.position.set(teamX(team, -(xa + xb) / 2), BASE_Y + 0.045, afZ(team, RWY.z + (APRON.spine[0] + APRON.spine[1]) / 2)); p.receiveShadow = true; group.add(p); }
      for (const [xc, w] of APRON.arms) {
        slab(xc, APRON.spine[0], -RWY.w, w, mA, 0.04);
        slab(xc, APRON.spine[0] + 6, -RWY.w, 0.35, mY, 0.06);                  // centre line
        slab(xc, -82, -80.8, w - 4, mY, 0.06);                                  // stop bar at the nose of the parked aircraft
      }
      // the aircraft shelters: a concrete vault over each spot, a back wall, the front open towards the runway.
      // Their walls stop machines; their roofs stop shells and bombs (they burst on them)
      for (const S of SHELTERS) { const sh = shelterOf(team, S), n = 20, pos = [], idx = [];
        for (let i = 0; i <= n; i++) { const a = Math.PI * i / n, x = Math.cos(a) * S.R, y = Math.sin(a) * S.H; for (const zz of [-S.L / 2, S.L / 2]) pos.push(x, y, zz); }
        for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
        const vg = new THREE.BufferGeometry(); vg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); vg.setIndex(idx); vg.computeVertexNormals();
        const mS = surf(new THREE.MeshStandardMaterial({ color: 0x8d8f88, roughness: 0.95, side: THREE.DoubleSide }), 1);
        const hs = new THREE.Group(); hs.position.set(sh.x, BASE_Y, sh.z); if (sh.dir < 0) hs.rotation.y = Math.PI; group.add(hs);
        const vault = new THREE.Mesh(vg, mS); vault.castShadow = vault.receiveShadow = true; hs.add(vault);
        const sp = new THREE.Shape(); sp.moveTo(-S.R, 0); for (let i = 1; i <= n; i++) { const a = Math.PI - Math.PI * i / n; sp.lineTo(Math.cos(a) * S.R, Math.sin(a) * S.H); } sp.lineTo(-S.R, 0);
        const back = new THREE.Mesh(new THREE.ShapeGeometry(sp), mS); back.position.z = -S.L / 2; back.castShadow = back.receiveShadow = true; hs.add(back);
        const lip = new THREE.Mesh(new THREE.TorusGeometry(S.R, 0.45, 6, 24, Math.PI), new THREE.MeshStandardMaterial({ color: 0x6f716b, roughness: 0.9 })); lip.scale.y = S.H / S.R; lip.position.z = S.L / 2; hs.add(lip);
        const L2 = S.L / 2;
        boxes.push({ x: sh.x - S.R, z: sh.z, hx: 0.8, hz: L2, y0: -5, y1: BASE_Y + 4 }, { x: sh.x + S.R, z: sh.z, hx: 0.8, hz: L2, y0: -5, y1: BASE_Y + 4 });
        boxes.push({ x: sh.x, z: sh.z - sh.dir * L2, hx: S.R, hz: 0.8, y0: -5, y1: BASE_Y + S.H });
        boxes.push({ x: sh.x, z: sh.z, hx: S.R, hz: L2, y0: BASE_Y + S.H - 1.9, y1: BASE_Y + S.H + 0.6 });     // the roof, above anything that drives in
        covers.push({ x: sh.x, z: sh.z, hx: S.R, hz: L2, top: BASE_Y + S.H });
      }
    }
    // taxiway to the base (caves are built once, after both bases — see below)
    const tw = new THREE.Mesh(ruinUV(new THREE.PlaneGeometry(18, 200), 18, 200), RUINS ? mRuinC : surf(new THREE.MeshStandardMaterial({ color: 0x55585a, roughness: .95, polygonOffset: true, polygonOffsetFactor: -2 }), 1));
    tw.rotation.x = -Math.PI / 2; tw.position.set(bx - sx * 60, BASE_Y + 0.04, afZ(team, -130)); tw.receiveShadow = true; if (!RUINS) group.add(tw);
    if (RUINS) for (const [cx, cz, w, d] of [[bx, bz + 20, 420, 420], [teamX(team, -1275), -235, 190, 230]]) {    // the base square, the ground by the hangars
      const p = new THREE.Mesh(ruinUV(new THREE.PlaneGeometry(w, d), w, d), mRuinC); p.rotation.x = -Math.PI / 2; p.position.set(cx, BASE_Y + 0.03, cz); p.receiveShadow = true; group.add(p);
    }
    // hangars (open towards the runway)
    for (const hx of [-1330, -1210]) {
      const x = teamX(team, hx), z = afZ(team, -330);
      const hg = mk(new THREE.CylinderGeometry(20, 20, 40, 14, 1, true, 0, Math.PI), M(0x80878a, { metalness: .4, roughness: .55, side: THREE.DoubleSide }), x, BASE_Y, z); hg.rotation.set(0, 0, Math.PI / 2);
      addBox(x, z - 19, 20, 1.5, BASE_Y + 14); addBox(x, z + 19, 20, 1.5, BASE_Y + 14);
    }
    // control tower
    const tx = teamX(team, -1270), tz = afZ(team, -180);
    block(tx, tz, 8, 18, 8, mConc, BASE_Y);
    mk(new THREE.BoxGeometry(11, 4, 11), mGlass, tx, BASE_Y + 20, tz);
    mk(new THREE.BoxGeometry(12, 0.8, 12), mDark, tx, BASE_Y + 22.4, tz);
    const radar = mk(new THREE.BoxGeometry(5, 1.2, 0.3), mWhite, tx, BASE_Y + 24.5, tz);
    // HQ with the team flag
    block(bx - sx * 70, bz - 40, 34, 9, 22, mWall2, BASE_Y);
    mk(new THREE.BoxGeometry(36, 1, 24), mRoof, bx - sx * 70, BASE_Y + 9.5, bz - 40);
    mk(new THREE.CylinderGeometry(0.25, 0.25, 22, 6), mMetal, bx - sx * 40, BASE_Y + 11, bz - 60);
    const flag = mk(new THREE.PlaneGeometry(7, 4.4), new THREE.MeshStandardMaterial({ map: flagTex(team), side: THREE.DoubleSide, roughness: .9 }), bx - sx * 40 + 3.6, BASE_Y + 19.5, bz - 60);
    // repair hangar: drive-through (open at both ends along x), one machine repaired at a time
    { const hx = teamX(team, HANGAR.x), hz = HANGAR.z, L = HANGAR.hx * 2, R = HANGAR.hz;
      const hg = new THREE.Group(); hg.position.set(hx, BASE_Y, hz); group.add(hg);
      const pad = new THREE.Mesh(new THREE.BoxGeometry(L + 8, 0.3, R * 2 + 4), mConc); pad.position.y = 0.05; pad.receiveShadow = true; hg.add(pad);
      for (let i = -3; i <= 3; i++) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.04, 6), M(0xd9b02a)); st.position.set(i * 4.6, 0.22, 0); hg.add(st); }
      const roofM = M(0x7c8487, { metalness: .45, roughness: .5, side: THREE.DoubleSide });
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(R, R, L, 20, 1, true, -Math.PI / 2, Math.PI), roofM); roof.rotation.z = Math.PI / 2; roof.position.y = 2.5; roof.castShadow = true; roof.receiveShadow = true; hg.add(roof);
      for (const sz of [-1, 1]) {
        const wall = new THREE.Mesh(new THREE.BoxGeometry(L, 2.5, 0.8), mConc); wall.position.set(0, 1.25, sz * R); wall.castShadow = true; hg.add(wall);
        for (let i = -2; i <= 2; i++) { const rib = new THREE.Mesh(new THREE.TorusGeometry(R, 0.25, 4, 16, Math.PI), mDark); rib.rotation.y = Math.PI / 2; rib.position.set(i * L / 4, 2.5, 0); hg.add(rib); }
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(L + 0.2, 0.9, 0.1), M(TEAM_COL[team])); stripe.position.set(0, 1.9, sz * (R + 0.45)); hg.add(stripe);
      }
      const signTex = (() => { const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64; const g2 = cv.getContext('2d'); g2.fillStyle = '#1d2020'; g2.fillRect(0, 0, 256, 64); g2.fillStyle = '#e8c547'; g2.font = '800 38px Arial'; g2.textAlign = 'center'; g2.fillText('РЕМОНТ', 128, 46); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t; })();
      for (const sx of [-1, 1]) {
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.25), new THREE.MeshBasicMaterial({ map: signTex, side: THREE.DoubleSide })); sign.position.set(sx * (HANGAR.hx + 0.2), R + 1.2, 0); sign.rotation.y = sx * Math.PI / 2; hg.add(sign);
        for (const sz of [-1, 1]) { const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial({ color: 0xffd36a })); lamp.position.set(sx * HANGAR.hx, 3.4, sz * (R - 1.2)); hg.add(lamp); }
      }
      const tools = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.6, 3.6), M(0xb02a20)); tools.position.set(0, 0.95, R - 1.6); tools.castShadow = true; hg.add(tools);   // tool chest
      const boxesH = [{ x: hx, z: hz - R, hx: HANGAR.hx, hz: 0.6, y0: -5, y1: BASE_Y + 3, hangar: team }, { x: hx, z: hz + R, hx: HANGAR.hx, hz: 0.6, y0: -5, y1: BASE_Y + 3, hangar: team },
                      { x: hx, z: hz, hx: HANGAR.hx, hz: R, y0: BASE_Y + R + 1.8, y1: BASE_Y + R + 3, hangar: team }];
      for (const b of boxesH) boxes.push(b);
      hangarsW.push({ team, x: hx, z: hz, hx: HANGAR.hx, hz: R, g: hg, roof, roofM, hp: 120, max: 120, busy: null, prog: 0 });
    }
    // barracks, fuel tanks, sandbag walls
    for (let i = 0; i < 3; i++) { block(bx - sx * 150, bz + 80 + i * 38, 14, 6, 30, mWall, BASE_Y); mk(new THREE.BoxGeometry(16, 1, 32), mRoof, bx - sx * 150, BASE_Y + 6.4, bz + 80 + i * 38); }
    for (let i = 0; i < 3; i++) { const fx = bx - sx * (40 + i * 18), fz = bz + 210; mk(new THREE.CylinderGeometry(7, 7, 10, 16), mWhite, fx, BASE_Y + 5, fz); addBox(fx, fz, 6, 6, BASE_Y + 10); }
    for (const m of buildHelipads(team)) group.add(m);
    for (const [ox, oz, w, d] of [[150, -140, 4, 50], [150, 235, 4, 50], [20, 290, 60, 4]]) {
      // where the airfield is turned to the other side of the base, a wall would land on the runway: leave it out
      const wx = bx + sx * ox, wz = bz + oz;
      if (Math.abs(wz - rwyZ(team)) < RWY.w + 25 + d / 2 && Math.abs(wx) + w / 2 > RWY.x0 - 40) continue;
      block(wx, wz, w, 2.4, d, M(0xa08f6a), BASE_Y);
    }
    // garage sheds for tanks / jeeps
    mk(new THREE.BoxGeometry(30, 0.6, 100), mRoof, bx + sx * 115, BASE_Y + 7, bz + 30);
    for (const oz of [-20, 80]) mk(new THREE.CylinderGeometry(0.4, 0.4, 7, 6), mMetal, bx + sx * 115, BASE_Y + 3.5, bz + oz);
    if (!NOSEA) {   // pier and port buildings (no sea on Mars or in the desert)
    const px = PORT[team].x, cz = coastZ(px);
    block(px, cz + 50, 14, 3, 150, mConc, -1.5);
    for (let i = 0; i < 6; i++) mk(new THREE.CylinderGeometry(0.6, 0.6, 6, 6), mDark, px + 6, -1, cz + 0 + i * 25);
    block(px - sx * 40, cz - 30, 26, 10, 18, mWall2);
    mk(new THREE.BoxGeometry(2, 22, 2), M(0xc9a23a), px - sx * 18, H(px - sx * 18, cz - 10) + 11, cz - 10);   // crane
    mk(new THREE.BoxGeometry(2, 2, 26), M(0xc9a23a), px - sx * 18, H(px - sx * 18, cz - 10) + 22, cz + 2);
    }
    // ── extra base detail ──
    winBox(bx - sx * 70, bz - 40, 34, 22, BASE_Y + 5.2);
    mk(new THREE.BoxGeometry(3, 4.5, 0.3), mDark, bx - sx * 70, BASE_Y + 2.2, bz - 28.9);                 // HQ door
    for (let i = 0; i < 3; i++) winBox(bx - sx * 150, bz + 80 + i * 38, 14, 30, BASE_Y + 3.4);
    for (const [ox, oz] of [[205, -150], [205, 255], [-225, 10]]) {                                       // watchtowers
      const tx2 = bx + sx * ox, tz2 = bz + oz, ty = H(tx2, tz2);
      for (const [a, b2] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) mk(new THREE.CylinderGeometry(0.18, 0.22, 9, 5), mWood, tx2 + a, ty + 4.5, tz2 + b2);
      mk(new THREE.BoxGeometry(4.4, 0.3, 4.4), mWood, tx2, ty + 9, tz2);
      for (const [a, b2, w2, d2] of [[0, 2.1, 4.4, 0.15], [0, -2.1, 4.4, 0.15], [2.1, 0, 0.15, 4.4], [-2.1, 0, 0.15, 4.4]]) mk(new THREE.BoxGeometry(w2, 1.1, d2), mWood, tx2 + a, ty + 9.7, tz2 + b2);
      mk(new THREE.ConeGeometry(3.6, 1.8, 4), mRoof, tx2, ty + 12.6, tz2, Math.PI / 4);
      for (const [a, b2] of [[-1.9, -1.9], [1.9, -1.9], [-1.9, 1.9], [1.9, 1.9]]) mk(new THREE.BoxGeometry(0.14, 2.6, 0.14), mWood, tx2 + a, ty + 10.5, tz2 + b2);
      mk(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshBasicMaterial({ color: 0xfff2b0 }), tx2 + sx * 2.3, ty + 10.6, tz2);   // searchlight
      addBox(tx2, tz2, 2, 2, ty + 12);
    }
    for (let i = 0; i < 12; i++) PR.crate.push([bx - sx * (16 + rand() * 12), BASE_Y + 0.8 + (i > 7 ? 1.6 : 0), bz + 96 + rand() * 10, rand() * 0.6, 0.8 + rand() * 0.3]);
    addBox(bx - sx * 22, bz + 101, 8, 7, BASE_Y + 2);
    for (let i = 0; i < 10; i++) PR.barrel.push([bx - sx * (2 + rand() * 6), BASE_Y + 0.6, bz + 118 + rand() * 6, 0, 1]);
    addBox(bx - sx * 5, bz + 121, 4, 4, BASE_Y + 1.3);
    for (let i = 0; i < 5; i++) { mk(tentGeo, M(0x6f7350), bx - sx * (112 + i * 9), BASE_Y, bz - 120); addBox(bx - sx * (112 + i * 9), bz - 120, 3, 3.5, BASE_Y + 2.4); }
    for (let z0 = -30; z0 >= -190; z0 -= 40) { const z = afZ(team, z0); PR.lamp.push([bx - sx * 60 + 11, BASE_Y + 3.5, z, 0, 1]); PR.bulb.push([bx - sx * 60 + 11, BASE_Y + 7.1, z, 0, 1]); }
    for (const [ox, oz] of [[60, 0], [60, 120], [-30, 60], [-110, 30]]) { PR.lamp.push([bx + sx * ox, BASE_Y + 3.5, bz + oz, 0, 1]); PR.bulb.push([bx + sx * ox, BASE_Y + 7.1, bz + oz, 0, 1]); }
    for (let x = RWY.x0 - 15; x <= RWY.x1 + 15; x += 22) for (const dz of [-RWY.w - 1.5, RWY.w + 1.5]) PR.rl.push([teamX(team, -x), BASE_Y + 0.3, rwyZ(team) + dz, 0, 1]);
    mk(new THREE.CylinderGeometry(0.22, 0.4, 34, 6), mMetal, bx - sx * 100, BASE_Y + 17, bz - 78);        // radio mast
    for (let k = 1; k <= 3; k++) mk(new THREE.BoxGeometry(2.4, 0.12, 0.12), mMetal, bx - sx * 100, BASE_Y + 8 + k * 7, bz - 78);
    mk(new THREE.SphereGeometry(0.4, 6, 4), new THREE.MeshBasicMaterial({ color: 0xff3020 }), bx - sx * 100, BASE_Y + 34.3, bz - 78);
    // windsock, fuel truck by the runway
    mk(new THREE.CylinderGeometry(0.08, 0.08, 6, 5), mMetal, teamX(team, -1050), BASE_Y + 3, afZ(team, RWY.z + 45));
    const sock = mk(new THREE.ConeGeometry(0.5, 2.4, 8), new THREE.MeshStandardMaterial({ color: 0xe8642a, roughness: .9 }), teamX(team, -1050) + 1.2, BASE_Y + 5.8, afZ(team, RWY.z + 45)); sock.rotation.z = -Math.PI / 2;
    { const fx = teamX(team, -1290), fz = afZ(team, -205);
      mk(new THREE.BoxGeometry(2.4, 1.0, 7), mDark, fx, BASE_Y + 0.9, fz); mk(new THREE.BoxGeometry(2.3, 1.8, 2), M(0x5d6640), fx, BASE_Y + 2.1, fz + 2.4);
      const tk = mk(new THREE.CylinderGeometry(1.1, 1.1, 4.4, 10), mWhite, fx, BASE_Y + 2.4, fz - 1.1); tk.rotation.x = Math.PI / 2; addBox(fx, fz, 1.5, 3.8, BASE_Y + 3.4); }
    // lighthouse at the port
    { const lx = PORT[team].x + sx * 70, lz = coastZ(lx) - 18, ly = H(lx, lz);
      for (let k = 0; k < 5; k++) mk(new THREE.CylinderGeometry(2.6 - k * 0.22, 2.8 - k * 0.22, 4.4, 10), k % 2 ? mRed : mWhite, lx, ly + 2.2 + k * 4.4, lz);
      mk(new THREE.CylinderGeometry(1.5, 1.5, 2.2, 8), mGlass, lx, ly + 23.1, lz); mk(new THREE.ConeGeometry(2, 1.8, 8), mRed, lx, ly + 25.1, lz);
      mk(new THREE.SphereGeometry(0.7, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff6c8 }), lx, ly + 23.1, lz); addBox(lx, lz, 2.6, 2.6, ly + 24); }
    winBox(PORT[team].x - sx * 40, coastZ(PORT[team].x) - 30, 26, 18, H(PORT[team].x - sx * 40, coastZ(PORT[team].x) - 30) + 5);
    for (let i = 0; i < 8; i++) PR.crate.push([PORT[team].x - 3 + (i % 2) * 2.2, 2.4 + (i > 5 ? 1.7 : 0), coastZ(PORT[team].x) + 20 + (i >> 1) * 2.4, 0, 1]);
    // ПВО sites
    const samSpots = ICEMAP ? ICE.sams.map(([x0, z0]) => {      // the highest point near each target
      let bx = teamX(team, x0), bz = z0, by = -1e9;
      for (let dx = -150; dx <= 150; dx += 10) for (let dz = -150; dz <= 150; dz += 10) { const xx = teamX(team, x0) + dx, zz = z0 + dz, yy = H(xx, zz); if (yy > by) { by = yy; bx = xx; bz = zz; } }
      return [bx, bz];
    }) : SAMS.map(([x0, z0]) => [teamX(team, x0), z0]);
    for (const [x, z] of samSpots) {
      const y = H(x, z);
      const g = new THREE.Group(); g.position.set(x, y, z); group.add(g);
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(11, 13, 1.6, 10), mConc); pad.receiveShadow = true; g.add(pad);
      const base = new THREE.Mesh(new THREE.BoxGeometry(5, 2, 7.5), M(0x5d6640)); base.position.set(0, 1.8, 0); base.castShadow = true; g.add(base);
      const turn = new THREE.Group(); turn.position.set(0, 3, 0); g.add(turn);
      const rack = new THREE.Group(); rack.rotation.x = -0.7; turn.add(rack);
      for (let k = 0; k < 4; k++) { const tb = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 7), M(0x5d6640)); tb.position.set(k % 2 ? 0.65 : -0.65, (k < 2 ? 0.65 : -0.65) + 1, 1.2); tb.castShadow = true; rack.add(tb); }
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 7, 6), mDark); mast.position.set(6, 3.5, 0); g.add(mast);
      const rad = new THREE.Mesh(new THREE.BoxGeometry(5.5, 2, 0.35), M(0x5d6640)); rad.position.set(6, 7.4, 0); g.add(rad);
      samSites.push({ team, x, z, y, g, turn, rad, top: new THREE.Vector3(x, y + 5, z), lockT: 0, cd: 0, spin: rand() * TAU });
      addBox(x, z, 4, 4, y + 5);
    }
    world_flags.push(flag); world_radars.push(radar);
  }

  // ── forests (the village is now the town models, placed when they load) ──
  const crownGeo = new THREE.ConeGeometry(2.8, 9, 6); crownGeo.translate(0, 7, 0);
  const trunkGeo = new THREE.CylinderGeometry(.35, .5, 3.4, 5); trunkGeo.translate(0, 1.7, 0);
  const trees = [];
  // 1.5× the trees (12,600), forests spread over the whole map, plus one tree in four standing on its own between them
  const clusters = Array.from({ length: ICEMAP ? 140 : 105 }, () => [(rand() * 2 - 1) * (MAP_X - 150), (rand() * 2 - 1) * (MAP_Z - 80)]);
  for (let i = 0; i < (MARSMAP ? 0 : 180000) && trees.length < (CANYON || RUINS ? 0 : 12600); i++) {     // nothing grows on Mars
    const cl = clusters[i % clusters.length], lone = i % 4 === 3;
    const x = lone ? (rand() * 2 - 1) * (MAP_X - 60) : cl[0] + (rand() - .5) * 320, z = lone ? (rand() * 2 - 1) * (MAP_Z - 60) : cl[1] + (rand() - .5) * 320, y = H(x, z);
    if (y < 3 || y > (ICEMAP ? 240 : 160)) continue;
    if (ICEMAP && (Math.abs(H(x + 6, z) - y) > 5 || Math.abs(H(x, z + 6) - y) > 5 || nearIceRoad(x, z, 12))) continue;
    if (BASES.some(b => Math.hypot(x - b.x, z - b.z) < BASE_R + 90)) continue;
    if (Math.abs(x) < 1020 && Math.abs(z - roadZ(x)) < 11) continue;
    if (Math.abs(x) > RWY.x0 - 80 && Math.abs(z - rwyZ(sideTeam(x))) < 150) continue;
    if (boxes.some(b => Math.abs(b.x - x) < b.hx + 4 && Math.abs(b.z - z) < b.hz + 4) || inPad(x, z, 12)) continue;
    trees.push({ x, y, z, s: 0.8 + rand() * 0.8, r: rand() * TAU });
  }
  const pineMat = camFade(M(STORM ? 0x34482f : ICEMAP ? 0x3d5446 : CANYON ? 0x7a7a48 : 0x4b5e36, { roughness: 1 }), 3, 10), trunkMat = M(0x5a4a3a);
  const tr = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length), cr = new THREE.InstancedMesh(crownGeo, pineMat, trees.length);
  trees.forEach((t, i) => { dummy.position.set(t.x, t.y - .3, t.z); dummy.rotation.set(0, t.r, 0); dummy.scale.setScalar(t.s); dummy.updateMatrix(); tr.setMatrixAt(i, dummy.matrix); cr.setMatrixAt(i, dummy.matrix); });
  cr.castShadow = true;
  const treeProc = new THREE.Group(); treeProc.add(tr, cr); group.add(treeProc);

  // ── caves in the canyon mesas: the cliff and the rock above the tunnel drawn finely from the uncut ground, with a
  // ragged hole where the cliff face is lower than the tunnel's arch; inside, a dark rock vault ──
  if (CANYON_CAVES.length) {
    const { R: CR, CH, L: CL } = CAVE, mIn = M(0x4a2a1c, { roughness: 1, side: THREE.DoubleSide });
    const rockMat = tmat.clone(); rockMat.side = THREE.DoubleSide; rockMat.onBeforeCompile = tmat.onBeforeCompile; rockMat.customProgramCacheKey = () => 'cave_' + MAP_ID;
    for (const c of CANYON_CAVES) {
      const H0 = c.H0, rr = mulberry32(900 + c.n), STEP = 1.1, W = CR + 32, U0 = c.u0 - 3, U1 = c.u1 + CL + 20;
      const arch = (w, k) => CH * Math.sqrt(Math.max(0, 1 - (w / CR) ** 2)) + (n2(k * 0.4 + c.n * 13, w * 0.35) - .5) * 1.6;   // a ragged arch
      const wp = (u, w) => [c.x + c.dx * u - c.dz * w, c.z + c.dz * u + c.dx * w];
      const nu = Math.ceil((U1 - U0) / STEP) + 1, nw = Math.ceil(2 * W / STEP) + 1, pos = [], hole = [];
      for (let iu = 0; iu < nu; iu++) for (let iw = 0; iw < nw; iw++) {
        const u = U0 + iu * STEP, w = -W + iw * STEP, [x, z] = wp(u, w), y = H0(x, z) + 0.12;
        pos.push(x, y, z); hole.push(Math.abs(w) < CR + 0.6 && y < c.fl + Math.max(0.5, arch(w, u)));
      }
      const idx = [];
      for (let iu = 0; iu < nu - 1; iu++) for (let iw = 0; iw < nw - 1; iw++) {
        const a = iu * nw + iw, b = a + 1, d = a + nw, e = d + 1;
        if (hole[a] || hole[b] || hole[d] || hole[e]) continue;
        idx.push(a, d, b, b, d, e);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
      const nr = g.attributes.normal, col = [], uv = [], cc = new THREE.Color();
      for (let i = 0; i < pos.length / 3; i++) { const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; canyonCol(cc, x, y, z, 1 - Math.abs(nr.getY(i))); col.push(cc.r, cc.g, cc.b); uv.push((x + SX / 2) / SX, (SZ / 2 - z) / SZ); }
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      const rock = new THREE.Mesh(g, rockMat); rock.castShadow = rock.receiveShadow = true; group.add(rock);
      // the tunnel: a dark vault from where the rock closes over it, to a back wall
      const cg = new THREE.Group(); cg.position.set(c.x, c.fl, c.z); cg.rotation.y = Math.atan2(c.dx, c.dz); group.add(cg);
      const n = 16, vp = [], vi = [], z0 = c.u1 - 1, z1 = c.u1 + CL;
      for (let i = 0; i <= n; i++) { const a = Math.PI * i / n; for (const zz of [z0, z1]) { const j = 1 + 0.07 * Math.sin(i * 2.1 + zz * 0.3); vp.push(Math.cos(a) * CR * j, Math.sin(a) * CH * j, zz); } }
      for (let i = 0; i < n; i++) { const a = i * 2; vi.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const vg = new THREE.BufferGeometry(); vg.setAttribute('position', new THREE.Float32BufferAttribute(vp, 3)); vg.setIndex(vi); vg.computeVertexNormals();
      const vault = new THREE.Mesh(vg, mIn); vault.receiveShadow = true; cg.add(vault);
      const sp = new THREE.Shape(); sp.moveTo(-CR, 0); for (let i = 1; i <= n; i++) { const a = Math.PI - Math.PI * i / n; sp.lineTo(Math.cos(a) * CR, Math.sin(a) * CH); } sp.lineTo(-CR, 0);
      const back = new THREE.Mesh(new THREE.ShapeGeometry(sp), mIn); back.position.z = z1; cg.add(back);
      for (let i = 0; i < 5; i++) { const b = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), mIn); const s2 = 0.6 + rr() * 1.1; b.scale.set(s2 * 1.4, s2, s2); b.position.set((rr() - .5) * CR * 1.6, s2 * 0.4, z0 + 4 + rr() * (CL - 8)); cg.add(b); }
      // solid parts (caves open north, south, east or west, so these are exact)
      const aabb = (u0, u1, w0, w1, y0, y1) => { const [xa, za] = wp(u0, w0), [xb, zb] = wp(u1, w1); return { x: (xa + xb) / 2, z: (za + zb) / 2, hx: Math.abs(xb - xa) / 2, hz: Math.abs(zb - za) / 2, y0, y1 }; };
      const top = c.top + 2;
      boxes.push(aabb(c.u0, z1 + 18, CR, CR + 30, -5, top), aabb(c.u0, z1 + 18, -CR - 30, -CR, -5, top));    // the rock either side of the hole
      boxes.push(aabb(z1, z1 + 18, -CR, CR, -5, top));                                                       // the back
      boxes.push(aabb(c.u1, z1 + 18, -CR - 30, CR + 30, c.fl + CH - 0.8, top));                             // the rock over the tunnel
      const ci = aabb(c.u1, z1, -CR, CR, 0, 0); covers.push({ x: ci.x, z: ci.z, hx: ci.hx, hz: ci.hz, top: c.fl + CH });
    }
  }
  // ── adobe villages on the open sand: flat-roofed mud-brick houses with parapets, a few domes ──
  if (CANYON) {
    const vr = mulberry32(4711), sites = [], flatAt = (x, z) => { let lo = 1e9, hi = -1e9; for (let a = 0; a < 8; a++) for (const r of [0, 40, 75]) { const y = H(x + Math.cos(a * 0.785) * r, z + Math.sin(a * 0.785) * r); lo = Math.min(lo, y); hi = Math.max(hi, y); } return hi - lo < 5 && lo > BASE_Y - 0.5 && hi < BASE_Y + 12; };
    const cand = []; for (let gz = -MAP_Z + 200; gz <= MAP_Z - 200; gz += 40) for (let gx = -MAP_X + 300; gx <= MAP_X - 300; gx += 40) cand.push([gx, gz, vr()]);
    cand.sort((a, b) => a[2] - b[2]);
    for (const [gx, gz] of cand) {
      if (sites.length >= 6) break;
      const x = gx + (vr() - .5) * 30, z = gz + (vr() - .5) * 30;
      if (BASES.some(b => Math.hypot(x - b.x, z - b.z) < BASE_R + 260) || Math.abs(z - roadZ(x)) < 70 || inPad(x, z, 110)) continue;
      if (CANYON_CAVES.some(c => Math.hypot(c.x - x, c.z - z) < 170) || sites.some(p => Math.hypot(p[0] - x, p[1] - z) < 480) || !flatAt(x, z)) continue;
      sites.push([x, z]);
    }
    const walls = [], roofs = [], doors = [], domes = [], wcol = [0xd8b98c, 0xcfa977, 0xe2c79e, 0xc49766, 0xdcc19b, 0xe9d8b8].map(h => new THREE.Color(h));
    for (const [cx, cz] of sites) for (let x = cx - 76; x <= cx + 76; x += 17) for (let z = cz - 76; z <= cz + 76; z += 17) {
      const px = x + (vr() - .5) * 4, pz = z + (vr() - .5) * 4;
      if (Math.hypot(px - cx, pz - cz) > 72 + (vr() - .5) * 16 || Math.abs(px - cx) < 7 || Math.abs(pz - cz) < 7 || vr() < 0.25) continue;   // round-ish, two streets through
      const w = 8 + vr() * 5, l = 8 + vr() * 5, h = 4.5 + vr() * (vr() < 0.25 ? 6 : 2.5), y = Math.min(H(px - w / 2, pz - l / 2), H(px + w / 2, pz + l / 2), H(px, pz)) - 0.4;
      if (Math.abs(H(px, pz) - BASE_Y) > 8) continue;
      const c = wcol[Math.floor(vr() * wcol.length)];
      walls.push([px, y + h / 2, pz, w, h, l, c]); roofs.push([px, y + h + 0.45, pz, w + 0.5, 0.9, l + 0.5, c.clone().multiplyScalar(0.9)]);
      const side = Math.floor(vr() * 4), dx = [0, 0, 1, -1][side], dz = [1, -1, 0, 0][side];
      doors.push([px + dx * (w / 2 + 0.05), y + 1.2, pz + dz * (l / 2 + 0.05), dx ? 0.12 : 1.6, 2.4, dz ? 0.12 : 1.6]);
      if (vr() < 0.09) domes.push([px, y + h, pz, Math.min(w, l) * 0.32]);
      boxes.push({ x: px, z: pz, hx: w / 2, hz: l / 2, y0: -5, y1: y + h + 0.9 });
    }
    const put = (geo, mat, list, f) => { if (!list.length) return; const im = new THREE.InstancedMesh(geo, mat, list.length); list.forEach((t, i) => { f(t); dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix); if (t[6]) im.setColorAt(i, t[6]); }); im.castShadow = im.receiveShadow = true; group.add(im); };
    const box1 = new THREE.BoxGeometry(1, 1, 1), adobe = M(0xffffff, { roughness: 0.95 });
    const boxT = t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, 0, 0); dummy.scale.set(t[3], t[4], t[5]); };
    put(box1, adobe, walls, boxT); put(box1, adobe, roofs, boxT); put(box1, M(0x3a2a1e, { roughness: 1 }), doors, boxT);
    put(new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), M(0xece2cf, { roughness: 0.8 }), domes, t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(t[3]); });
    world_villages = sites;
  }
  if (RUINS) ruinsBuild(group, boxes);
  // ── dirt road between the bases, telegraph poles (Ледяной остров: tracks around the mountains) ──
  if (ICEMAP) {
    const rmat = new THREE.MeshStandardMaterial({ color: 0x7d6a55, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    for (const line of iceRoadSegs()) {
      const pts = [], idx = []; let n = 0;
      const dense = []; for (let k = 0; k < line.length - 1; k++) { const [x1, z1] = line[k], [x2, z2] = line[k + 1], L = Math.hypot(x2 - x1, z2 - z1), m = Math.max(1, Math.ceil(L / 6)); for (let q = 0; q < m; q++) dense.push([x1 + (x2 - x1) * q / m, z1 + (z2 - z1) * q / m]); }
      dense.push(line[line.length - 1]);
      for (let k = 0; k < dense.length; k++) {
        const [x, z] = dense[k], [xa, za] = dense[Math.max(0, k - 1)], [xb, zb] = dense[Math.min(dense.length - 1, k + 1)];
        let tx = xb - xa, tz = zb - za; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const nx = -tz * 4.5, nz = tx * 4.5, y = Math.max(H(x, z), H(x + nx, z + nz), H(x - nx, z - nz)) + 0.3;
        pts.push(x + nx, y, z + nz, x - nx, y, z - nz);
        if (n) idx.push(n * 2 - 2, n * 2 - 1, n * 2, n * 2 - 1, n * 2 + 1, n * 2);
        n++;
      }
      const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); rg.setIndex(idx); rg.computeVertexNormals();
      const road = new THREE.Mesh(rg, rmat); road.receiveShadow = true; group.add(road);
    }
  } else if (!MARSMAP && !RUINS) { const pts = [], idx = []; let n = 0;
    for (let x = -1000; x <= 1000; x += 8) {
      const z = roadZ(x), y = Math.max(H(x, z), H(x, z - 5), H(x, z + 5)) + 0.35;
      pts.push(x, y, z - 5.5, x, y, z + 5.5);
      if (n) idx.push(n * 2 - 2, n * 2 - 1, n * 2, n * 2 - 1, n * 2 + 1, n * 2);
      n++;
    }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); rg.setIndex(idx); rg.computeVertexNormals();
    const road = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ color: 0x86745a, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })); road.receiveShadow = true; group.add(road);
    for (let x = -960; x <= 960; x += 64) { const z = roadZ(x) + 10; PR.pole.push([x, H(x, z) + 4, z, 0, 1]); }
  }
  // ── bushes, boulders, hay bales, clouds ──
  for (let i = 0; i < (MARSMAP ? 0 : 9000) && PR.bush.length < (ICEMAP ? 700 : CANYON ? 2600 : RUINS ? 0 : 2200); i++) {
    const x = (rand() * 2 - 1) * (MAP_X - 100), z = ICEMAP ? (rand() * 2 - 1) * (MAP_Z - 60) : (rand() * 2 - 1) * 760 - 240, y = H(x, z);
    if (ICEMAP && (y > 200 || nearIceRoad(x, z, 7))) continue;
    if (y < 3 || y > 170 || onBasePad(x, z) || Math.abs(z - roadZ(x)) < 8 || inPad(x, z, 6) || covers.some(c => inCover(c, x, z, null, -8)) || world_villages.some(p => Math.hypot(p[0] - x, p[1] - z) < 90) || CANYON_CAVES.some(c => Math.hypot(c.x + c.dx * c.u0 - x, c.z + c.dz * c.u0 - z) < 50)) continue;
    PR.bush.push([x, y + 0.5, z, rand() * 3, 0.6 + rand() * 1.1]);
  }
  for (let i = 0; i < 6000 && PR.rock.length < (MARSMAP ? 1400 : CANYON ? 2000 : RUINS ? 0 : 700); i++) {
    const x = (rand() * 2 - 1) * (MAP_X - 60), z = (rand() * 2 - 1) * (MAP_Z - 100), y = H(x, z);
    if (y < 1 || onBasePad(x, z) || Math.abs(z - roadZ(x)) < 8 || inPad(x, z, 6) || covers.some(c => inCover(c, x, z, null, -8)) || world_villages.some(p => Math.hypot(p[0] - x, p[1] - z) < 90) || CANYON_CAVES.some(c => Math.hypot(c.x + c.dx * c.u0 - x, c.z + c.dz * c.u0 - z) < 50)) continue;
    PR.rock.push([x, y + 0.2, z, rand() * 6, 0.5 + rand() * rand() * 3.5, rand() * 3]);
  }
  for (let i = 0; i < (ICEMAP || NOSEA ? 0 : 600) && PR.hay.length < 40; i++) {
    const x = (rand() - .5) * 900, z = (rand() - .5) * 700 - 60, y = H(x, z);
    if (y < 4 || Math.abs(H(x + 5, z) - y) > 0.8 || Math.abs(z - roadZ(x)) < 9 || inPad(x, z, 8) || boxes.some(b => Math.abs(b.x - x) < b.hx + 3 && Math.abs(b.z - z) < b.hz + 3)) continue;
    PR.hay.push([x, y + 1.0, z, rand() * 3, 1, Math.PI / 2]);
  }
  for (let i = 0; i < (MARSMAP || RUINS ? 0 : CANYON ? 22 : 130); i++) { const cx = (rand() * 2 - 1) * (MAP_X + 900), cz = (rand() * 2 - 1) * (MAP_Z + 900), cy = 620 + rand() * 300;
    for (let k = 0; k < 5; k++) PR.cloud.push([cx + (rand() - .5) * 220, cy + (rand() - .5) * 26, cz + (rand() - .5) * 140, 0, 45 + rand() * 60]); }
  // overcast: a layer of grey cloud above everything (planes can climb through it)
  if (false) { const cv = document.createElement('canvas'); cv.width = cv.height = 512; const g2 = cv.getContext('2d'); const img = g2.createImageData(512, 512);
    const cn = makeNoise(mulberry32(91)), fb = (x, y) => { let s = 0, a = 0.5, f = 1; for (let o = 0; o < 6; o++) { s += cn(x * f, y * f) * a; a *= 0.5; f *= 2; } return s; };
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
      // tile seamlessly: blend the four wrapped copies
      const u = x / 512, v = y / 512, P = 8;
      const n = fb(u * P + 32, v * P + 32) * (1 - u) * (1 - v) + fb((u - 1) * P + 32, v * P + 32) * u * (1 - v) + fb(u * P + 32, (v - 1) * P + 32) * (1 - u) * v + fb((u - 1) * P + 32, (v - 1) * P + 32) * u * v;
      const a = Math.max(0, Math.min(1, (n - 0.36) * 3.2)), i = (y * 512 + x) * 4, c = 205 + n * 40;
      img.data[i] = c; img.data[i + 1] = c + 3; img.data[i + 2] = c + 8; img.data[i + 3] = a * 255;
    }
    g2.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(5, 4); t.colorSpace = THREE.SRGBColorSpace;
    for (const [y, op, sc] of [[1050, 0.92, 1], [980, 0.6, 1.37]]) {
      const deck = new THREE.Mesh(new THREE.PlaneGeometry(14000, 11000), new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide, color: 0xd6dadd }));
      deck.rotation.x = -Math.PI / 2; deck.position.y = y; deck.scale.setScalar(sc); deck.renderOrder = 2; deck.frustumCulled = false; group.add(deck);
      decks.push(deck);
    }
  }
  const instance = (geo, mat, list, shadow = true, sy = 1) => {
    if (!list.length) return;
    const m = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((e, i) => { dummy.position.set(e[0], e[1], e[2]); dummy.rotation.set(e[5] || 0, e[3] || 0, 0); const sc = e[4] || 1; dummy.scale.set(sc, sc * sy, sc); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); });
    m.castShadow = shadow; m.receiveShadow = shadow; group.add(m); return m;
  };
  instance(new THREE.BoxGeometry(1.3, 1.2, 0.14), mGlass, PR.win, false);
  instance(new THREE.BoxGeometry(1.6, 1.6, 1.6), mWood, PR.crate);
  instance(new THREE.CylinderGeometry(0.45, 0.45, 1.2, 8), M(0x4a5a3a), PR.barrel);
  instance(new THREE.CylinderGeometry(0.1, 0.16, 7, 5), mDark, PR.lamp);
  instance(new THREE.SphereGeometry(0.32, 6, 4), new THREE.MeshBasicMaterial({ color: 0xfff0b8 }), PR.bulb, false);
  instance(new THREE.SphereGeometry(0.3, 6, 4), new THREE.MeshBasicMaterial({ color: 0x9fd8ff }), PR.rl, false);
  instance(new THREE.CylinderGeometry(0.14, 0.2, 8, 5), mWood, PR.pole);
  instance(new THREE.BoxGeometry(2.6, 0.14, 0.14), mWood, PR.pole.map(e => [e[0], e[1] + 3.3, e[2], 0, 1]), false);
  // spread over the map in tiles, so only the ones in view (or in the shadow area) are drawn
  const tiled = (geo, mat, list, shadow, sy) => { const T = new Map(); for (const e of list) { const k = Math.floor((e[0] + MAP_X) / 400) + ',' + Math.floor((e[2] + MAP_Z) / 370); if (!T.has(k)) T.set(k, []); T.get(k).push(e); } for (const l of T.values()) instance(geo, mat, l, shadow, sy); };
  tiled(lumpGeo(1.5, 2, 0.5, 2.3, 5), camFade(surf(M(ICEMAP ? 0x4c5c46 : CANYON ? 0x7d7340 : 0x4c5f2c, { roughness: 1, flatShading: false }), 6, 1), 3, 9), PR.bush, true, 0.75);
  tiled(lumpGeo(1.05, 2, 0.42, 1.3, 9, true), surf(M(MARSMAP ? 0x7a4a32 : CANYON ? 0x8a4a2c : WINTER ? 0x5c6068 : 0x6a6860, { roughness: 1, flatShading: false }), 4), PR.rock, true, 0.7);
  instance(new THREE.CylinderGeometry(1.1, 1.1, 1.5, 10), M(0xc9b060, { roughness: 1 }), PR.hay);
  const cl = GFX.clouds(PR.cloud); group.add(cl);

  compact(group, new Set([...world_radars, ...samSites.map(q => q.rad), ...samSites.map(q => q.turn), ...hangarsW.map(q => q.roof), ...decks, cl]));
  scene.add(group);
  world = { group, boxes, trees, samSites, seed, map: MAP_ID, boxGrid: new Map(), hangars: hangarsW, clouds: [...decks, cl].filter(Boolean), covers }; COVERS = covers;
  if (!RUINS) RUINS_C.hi = [];
  stormSetup();
  for (const b of boxes) gridAddBox(b);
  world.treeState = plantTrees(group, trees, treeProc);
  world.towns = setupTowns(group, seed);
  for (let i = 0; i < GR_N * 2; i++) grC[i] = 1e9;
  buildMinimapBase();
}
const world_flags = [], world_radars = [];
let GROUND_TEX = null, MARS_TEX = null;
// ── solid blocks in a coarse grid, so buildings by the hundred stay cheap to test ──
const BOX_CELL = 40;
let _boxStamp = 1;
const _boxOut = [];
function gridAddBox(b) {
  const g = world.boxGrid;
  const i0 = Math.floor((b.x - b.hx) / BOX_CELL), i1 = Math.floor((b.x + b.hx) / BOX_CELL), k0 = Math.floor((b.z - b.hz) / BOX_CELL), k1 = Math.floor((b.z + b.hz) / BOX_CELL);
  for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) { const key = i * 65536 + k; let l = g.get(key); if (!l) g.set(key, l = []); l.push(b); }
}
// boxes overlapping the rectangle [x0,x1]×[z0,z1] (a shared array: use it before the next call)
function boxesIn(x0, z0, x1, z1) {
  _boxOut.length = 0; const st = ++_boxStamp, g = world.boxGrid;
  if (x0 > x1) { const t = x0; x0 = x1; x1 = t; } if (z0 > z1) { const t = z0; z0 = z1; z1 = t; }
  const i0 = Math.floor(x0 / BOX_CELL), i1 = Math.floor(x1 / BOX_CELL), k0 = Math.floor(z0 / BOX_CELL), k1 = Math.floor(z1 / BOX_CELL);
  if ((i1 - i0 + 1) * (k1 - k0 + 1) > 400) return world.boxes;     // a very long ray: just test everything
  for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) {
    const l = g.get(i * 65536 + k); if (!l) continue;
    for (const b of l) if (b._st !== st) { b._st = st; _boxOut.push(b); }
  }
  return _boxOut;
}
function landY(x, z) { return Math.max(H(x, z), -30); }

// ═══════════ RAYS ═══════════
// terrain + buildings + vehicles. Returns { t, kind, v } or null.
function rayTerrain(o, d, maxT, step = 3) {
  let prev = 0;
  for (let t = step; t <= maxT + step; t += step) {
    const tt = Math.min(t, maxT);
    const x = o[0] + d[0] * tt, y = o[1] + d[1] * tt, z = o[2] + d[2] * tt;
    if (y < H(x, z)) {
      let a = prev, b = tt;
      for (let i = 0; i < 8; i++) { const m = (a + b) / 2; if (o[1] + d[1] * m < H(o[0] + d[0] * m, o[2] + d[2] * m)) b = m; else a = m; }
      return b;
    }
    prev = tt;
    if (tt >= maxT) break;
  }
  return null;
}
const _ro = new THREE.Vector3(), _rd = new THREE.Vector3();
function rayBox(o, d, b) {
  let tmin = 0, tmax = Infinity;
  const mn = [b.x - b.hx, b.y0, b.z - b.hz], mx = [b.x + b.hx, b.y1, b.z + b.hz];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-8) { if (o[k] < mn[k] || o[k] > mx[k]) return null; continue; }
    let t1 = (mn[k] - o[k]) / d[k], t2 = (mx[k] - o[k]) / d[k];
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}
function rayVehicle(o, d, v, maxT) {
  // into the vehicle's local frame
  _ro.set(o[0], o[1], o[2]).applyMatrix4(v.inv);
  _rd.set(d[0], d[1], d[2]).transformDirection(v.inv);
  const hb = HITBOX[v.skin || v.type] || HITBOX[v.type];
  const t = rayBox([_ro.x, _ro.y, _ro.z], [_rd.x, _rd.y, _rd.z], { x: 0, z: 0, hx: hb[0], hz: hb[3], y0: hb[1], y1: hb[2] });
  return t !== null && t <= maxT ? t : null;
}
function castRay(o, d, maxT, ignoreVid = null, opts = {}) {
  let best = null;
  const tt = rayTerrain(o, d, maxT, opts.step || 3);
  if (tt !== null) best = { t: tt, kind: 'terrain' };
  if (!opts.noWater && d[1] < 0 && o[1] > 0) { const tw = -o[1] / d[1]; if (tw <= maxT && (!best || tw < best.t) && H(o[0] + d[0] * tw, o[2] + d[2] * tw) < 0) best = { t: tw, kind: 'water' }; }
  const lim = best ? best.t : maxT;
  for (const b of boxesIn(o[0], o[2], o[0] + d[0] * lim, o[2] + d[2] * lim)) { const t = rayBox(o, d, b); if (t !== null && t < (best ? best.t : lim)) best = { t, kind: 'box', b }; }
  if (!opts.noVeh) for (const v of vehicles.values()) {
    if (v.vid === ignoreVid || !v.vis.g.visible) continue;
    const dx = v.pos.x - o[0], dy = v.pos.y - o[1], dz = v.pos.z - o[2];
    const along = dx * d[0] + dy * d[1] + dz * d[2];
    if (along < -30 || along > (best ? best.t : maxT) + 30) continue;
    const t = rayVehicle(o, d, v, best ? best.t : maxT);
    if (t !== null && (!best || t < best.t)) best = { t, kind: 'veh', v };
  }
  if (!opts.noVeh && !opts.noAnim) for (const a of animals.values()) {
    if (!a.alive) continue;
    const dx = a.pos.x - o[0], dy = a.pos.y - o[1], dz = a.pos.z - o[2];
    const along = dx * d[0] + dy * d[1] + dz * d[2];
    if (along < -10 || along > (best ? best.t : maxT) + 10) continue;
    const t = rayAnimal(o, d, a, best ? best.t : maxT);
    if (t !== null && (!best || t < best.t)) best = { t, kind: 'animal', a };
  }
  return best;
}

// ── grass that follows the camera: dense near you, free everywhere else ──
const GR_N = 8000, GR_L = 150;
const grassMesh = (() => {
  const geo = new THREE.ConeGeometry(0.2, 0.9, 3); geo.translate(0, 0.42, 0);
  const m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }), GR_N);
  const c = new THREE.Color();
  for (let i = 0; i < GR_N; i++) { c.setHSL(0.2 + Math.random() * 0.08, 0.3 + Math.random() * 0.2, 0.3 + Math.random() * 0.14); m.setColorAt(i, c); }
  m.frustumCulled = false; m.receiveShadow = true; scene.add(m); return m;
})();
const grO = new Float32Array(GR_N * 2).map(() => Math.random() * GR_L), grC = new Int32Array(GR_N * 2).fill(1e9);
const _gd = new THREE.Object3D();
function updateGrass() {
  if (!world) return;
  const cx = camera.position.x, cz = camera.position.z;
  grassMesh.visible = false;
  if (grassMesh.visible === false) return;            // the cone grass is switched off
  const high = camera.position.y - Math.max(0, H(cx, cz)) > 200;
  if (high) return;
  let ch = false;
  for (let i = 0; i < GR_N; i++) {
    const ox = grO[i * 2], oz = grO[i * 2 + 1];
    const kx = Math.round((cx - ox) / GR_L), kz = Math.round((cz - oz) / GR_L);
    if (kx === grC[i * 2] && kz === grC[i * 2 + 1]) continue;
    grC[i * 2] = kx; grC[i * 2 + 1] = kz;
    const x = ox + kx * GR_L, z = oz + kz * GR_L, y = H(x, z);
    const ok = y > 2.6 && y < 180 && !onBasePad(x, z) && !(Math.abs(x) < 1010 && Math.abs(z - roadZ(x)) < 6.5);
    _gd.position.set(x, y - 0.05, z); _gd.rotation.set(0, i * 1.7, (i % 5 - 2) * 0.06); _gd.scale.setScalar(ok ? 0.6 + (i % 9) / 9 : 0.0001); _gd.updateMatrix();
    grassMesh.setMatrixAt(i, _gd.matrix); ch = true;
  }
  if (ch) grassMesh.instanceMatrix.needsUpdate = true;
}

// ═══════════ NIGHT STORM (map 'storm') ═══════════
// rain around the camera, lightning with thunder, warm lamps and a sweeping searchlight at each base,
// and headlights on the machine you drive
const STORM = { rain: null, seeds: null, lights: [], search: [], head: null, flashT: 0, nextFlash: 8, flashSeq: null };
(() => {
  // the streaks fall in the vertex shader (no per-frame buffer upload); 4500 of them instead of 7000
  const N = 4500, seed = new Float32Array(N * 6), tip = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    const x = Math.random() * 260 - 130, y = Math.random() * 110, z = Math.random() * 260 - 130;
    seed.set([x, y, z, x, y, z], i * 6); tip[i * 2 + 1] = 1;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(seed, 3)); g.setAttribute('tip', new THREE.BufferAttribute(tip, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, cam: { value: new THREE.Vector3() }, wind: { value: 0 }, col: { value: new THREE.Color(0x8ea3b8) } },
    vertexShader: `uniform float t; uniform vec3 cam; uniform float wind; attribute float tip;
      void main() {
        float y = mod(position.y - t * 42.0, 110.0) - 35.0 + cam.y;
        vec3 p = vec3(cam.x + position.x + wind * (y - cam.y) * 0.05, y, cam.z + position.z) + tip * vec3(-0.4, 2.4, -0.15);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `uniform vec3 col; void main() { gl_FragColor = vec4(col, 0.5);
      #include <colorspace_fragment>
    }`,
    transparent: true, depthWrite: false
  });
  const rain = new THREE.LineSegments(g, mat);
  rain.frustumCulled = false; rain.visible = false; rain.renderOrder = 2; scene.add(rain);
  STORM.rain = rain;
  const head = new THREE.SpotLight(0xfff2d0, 0, 140, 0.42, 0.5, 1.2); head.visible = false; scene.add(head, head.target);
  STORM.head = head; STORM.beam = GFX.beam(70, 9, 0xfff2d0, 0.10); STORM.beam.visible = false; scene.add(STORM.beam);
})();
// called right after buildWorld: lamps and searchlights for this map (they live in the world group)
function stormSetup() {
  const on = MAP_ID === 'storm';
  STORM.rain.visible = on; STORM.head.visible = on; STORM.beam.visible = false; STORM.lights = []; STORM.search = [];
  sun.castShadow = !on;          // at night the moon's shadows are barely visible: skip the whole shadow pass (a big part of the frame)
  audio.rain(on);
  treeTint();
  if (!on || !world) return;
  for (const team of [0, 1]) {
    const B = BASES[team], sx = team ? -1 : 1;
    for (const [ox, oz] of [[10, -10]]) {            // one warm lamp per base: every extra light is paid by every pixel on screen
      const l = new THREE.PointLight(0xffc27a, 260, 150, 1.4); l.position.set(B.x + sx * ox, BASE_Y + 8, B.z + oz); world.group.add(l); STORM.lights.push(l);
    }
    const s = new THREE.SpotLight(0xdfe8ff, 500, 700, 0.1, 0.5, 1);
    s.position.set(B.x + sx * 30, BASE_Y + 40, B.z - 70); world.group.add(s, s.target);
    const beam = GFX.beam(420, 30, 0xcfe0ff, 0.10); beam.position.copy(s.position); world.group.add(beam);
    STORM.search.push({ s, team, a: team * 1.7, beam });
  }
}
function updateStorm(dt) {
  if (MAP_ID !== 'storm' || !STORM.rain.visible) return;
  // rain: streaks falling around the camera
  const t = performance.now() / 1000, u = STORM.rain.material.uniforms;
  u.t.value = t % 1100;   // 1100 s × 42 m/s is a whole number of 110 m loops: no jump u.cam.value.copy(camera.position); u.wind.value = Math.sin(t * 0.3) * 6;
  // searchlights sweep the field in front of each base
  for (const q of STORM.search) {
    q.a += dt * 0.35;
    const B = BASES[q.team], sx = q.team ? -1 : 1;
    q.s.target.position.set(B.x + sx * (330 + Math.sin(q.a * 0.7) * 120), 0, B.z + Math.sin(q.a) * 320);
    q.s.target.updateMatrixWorld(); q.beam.lookAt(2 * q.beam.position.x - q.s.target.position.x, 2 * q.beam.position.y - q.s.target.position.y, 2 * q.beam.position.z - q.s.target.position.z);
  }
  // my headlights
  const v = myVehicle(), h = STORM.head;
  if (v && v.alive && mode === 'drive' && !mySeat && ['tank', 'jeep', 'moto', 'icbm'].includes(v.type)) {
    h.intensity = 160;
    h.position.set(v.pos.x + Math.sin(v.h) * 3, v.pos.y + 2.2, v.pos.z + Math.cos(v.h) * 3);
    h.target.position.set(v.pos.x + Math.sin(v.h) * 40, v.pos.y - 2, v.pos.z + Math.cos(v.h) * 40); h.target.updateMatrixWorld();
    STORM.beam.visible = true; STORM.beam.position.copy(h.position); STORM.beam.lookAt(2 * h.position.x - h.target.position.x, 2 * h.position.y - h.target.position.y, 2 * h.position.z - h.target.position.z);
  } else { h.intensity = 0; STORM.beam.visible = false; }
  // lightning: two or three quick flashes every 12–30 s, thunder a moment later
  STORM.nextFlash -= dt;
  if (STORM.nextFlash <= 0) {
    STORM.nextFlash = 12 + Math.random() * 18;
    const d = Math.random();
    STORM.flashSeq = [0.07, 0.09, 0.12, 0.25, Math.random() < 0.5 ? 0.08 : 0];
    STORM.flashT = 0;
    setTimeout(() => audio.thunder(d), 300 + d * 2500);
  }
  let flash = 0;
  if (STORM.flashSeq) {
    STORM.flashT += dt;
    let acc = 0, on = true;
    for (const len of STORM.flashSeq) { if (STORM.flashT < acc + len) { flash = on && len ? 1 : 0; break; } acc += len; on = !on; }
    if (STORM.flashT > acc) STORM.flashSeq = null;
  }
  GFX.U.uGFlash.value = flash; hemi.intensity = flash ? 2.4 : GFX.look.hemi[0];
  hemi.color.setHex(flash ? 0xc8d6ff : 0x6a7e98);
  scene.fog.color.setHex(flash ? 0x4a5670 : GFX.look.fog);
}
// ═══════════ TANK MODEL ═══════════
// shared textures: grey camo (tinted per team via material colour), track tread, turret numbers
const camoTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const c = cv.getContext('2d');
  c.fillStyle = '#c8c8c8'; c.fillRect(0, 0, 256, 256);
  let s = 11; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (const [shade, n] of [['#9a9a9a', 16], ['#e6e6e6', 12], ['#7c7c7c', 8]]) {
    c.fillStyle = shade;
    for (let i = 0; i < n; i++) {
      c.beginPath(); const x = r() * 256, y = r() * 256, rad = 14 + r() * 26;
      for (let k = 0; k < 9; k++) { const a = k / 9 * Math.PI * 2, rr = rad * (0.6 + r() * 0.6); c.lineTo(x + Math.cos(a) * rr * 1.5, y + Math.sin(a) * rr); }
      c.closePath(); c.fill();
    }
  }
  const img = c.getImageData(0, 0, 256, 256);   // fine grain so plates don't look like plastic
  for (let i = 0; i < img.data.length; i += 4) { const n = (r() - .5) * 18; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
  c.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const treadCanvas = (() => {
  const cv = document.createElement('canvas'); cv.width = 32; cv.height = 64;
  const c = cv.getContext('2d');
  c.fillStyle = '#3a3a37'; c.fillRect(0, 0, 32, 64);
  for (let y = 0; y < 64; y += 16) { c.fillStyle = '#1e1e1c'; c.fillRect(0, y, 32, 5); c.fillStyle = '#56544e'; c.fillRect(3, y + 7, 26, 3); }
  return cv;
})();
function numberTex(num) {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64;
  const c = cv.getContext('2d');
  c.font = '900 46px Unbounded, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = 'rgba(240,236,224,.85)'; c.fillText(num, 64, 34);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const TMAT = {
  dark: new THREE.MeshStandardMaterial({ color: 0x2b2c2b, roughness: .9, flatShading: true }),
  metal: new THREE.MeshStandardMaterial({ color: 0x55585b, roughness: .55, metalness: .5, flatShading: true }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x232322, roughness: 1, flatShading: true }),
  lens: new THREE.MeshStandardMaterial({ color: 0xfff1c8, emissive: 0x6b5a2a, roughness: .2 }),
  canvas: new THREE.MeshStandardMaterial({ color: 0x6f6a4f, roughness: 1, flatShading: true }),
  wood: new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 1, flatShading: true })
};
// road wheel: rubber tyre + metal hub, built once and shared
const WHEEL_R = 0.37;
const wheelGeo = (() => {
  const tyre = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.26, 14); tyre.rotateZ(Math.PI / 2);
  return tyre;
})();
const hubGeo = (() => { const h = new THREE.CylinderGeometry(0.17, 0.2, 0.3, 8); h.rotateZ(Math.PI / 2); return h; })();
const sprocketGeo = (() => {
  const parts = [];
  const core = new THREE.CylinderGeometry(0.4, 0.4, 0.22, 12); core.rotateZ(Math.PI / 2); parts.push(core.toNonIndexed());
  for (let k = 0; k < 12; k++) {
    const tooth = new THREE.BoxGeometry(0.2, 0.12, 0.1); tooth.translate(0, 0.44, 0); tooth.rotateX(k / 12 * Math.PI * 2); parts.push(tooth.toNonIndexed());
  }
  return mergeGeometries(parts);
})();

// collects transformed part geometries per (group, material) and merges them into one mesh each
function partBuilder() {
  const buckets = new Map();
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  function add(group, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(_m);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    const key = group.uuid + mat.uuid;
    if (!buckets.has(key)) buckets.set(key, { group, mat, list: [] });
    buckets.get(key).list.push(g);
  }
  function finish() {
    for (const { group, mat, list } of buckets.values()) {
      const m = new THREE.Mesh(mergeGeometries(list), mat);
      m.castShadow = true; m.receiveShadow = true; group.add(m);
    }
  }
  return { add, finish };
}
const BOX = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const CYL = (r1, r2, h, s = 10) => new THREE.CylinderGeometry(r1, r2, h, s);

function buildTank(color, num = '000') {
  const g = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color, map: camoTex, roughness: .82, metalness: .12, flatShading: true });
  const detMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.72), roughness: .85, metalness: .15, flatShading: true });
  const trackTexL = new THREE.CanvasTexture(treadCanvas), trackTexR = new THREE.CanvasTexture(treadCanvas);
  for (const t of [trackTexL, trackTexR]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 9); }
  const trackL = new THREE.MeshStandardMaterial({ map: trackTexL, roughness: 1, flatShading: true });
  const trackR = new THREE.MeshStandardMaterial({ map: trackTexR, roughness: 1, flatShading: true });
  const mats = [hullMat, detMat];
  const P = partBuilder(), A = P.add;

  // ── hull: side profile extruded across the width, with chamfered edges ──
  {
    const prof = [[3.15, 0.62], [3.32, 0.95], [2.2, 1.42], [-2.6, 1.48], [-3.05, 1.25], [-3.1, 0.62], [-2.6, 0.38], [2.7, 0.38]];
    const sh = new THREE.Shape(); sh.moveTo(prof[0][0], prof[0][1]); for (const [z, y] of prof.slice(1)) sh.lineTo(z, y); sh.closePath();
    const hg = new THREE.ExtrudeGeometry(sh, { depth: 2.4, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 1 });
    hg.rotateY(-Math.PI / 2); hg.translate(1.2, 0, 0);
    A(g, hg, hullMat);
  }
  for (const sx of [-1, 1]) {
    // fenders, front mudguards, side skirts
    A(g, BOX(0.8, 0.07, 6.3), detMat, sx * 1.62, 1.2, -0.05);
    A(g, BOX(0.8, 0.06, 0.62), detMat, sx * 1.62, 1.08, 3.32, 0.55);
    for (let i = 0; i < 5; i++) A(g, BOX(0.06, 0.6, 1.22), hullMat, sx * 2.0, 0.86, -2.6 + i * 1.3, 0, 0, sx * 0.04);
    // track runs (tread texture scrolls with speed)
    const tm = sx < 0 ? trackL : trackR;
    A(g, BOX(0.7, 0.12, 5.5), tm, sx * 1.62, 1.05, -0.1);
    A(g, BOX(0.7, 0.12, 5.3), tm, sx * 1.62, 0.07, 0);
    A(g, CYL(0.47, 0.47, 0.7, 12), tm, sx * 1.62, 0.55, 2.85, 0, 0, Math.PI / 2);
    A(g, CYL(0.47, 0.47, 0.7, 12), tm, sx * 1.62, 0.58, -2.95, 0, 0, Math.PI / 2);
    // stowage on the fenders, jerrycans at the back
    A(g, BOX(0.6, 0.36, 1.25), detMat, sx * 1.62, 1.41, 0.7);
    A(g, BOX(0.62, 0.04, 1.27), TMAT.dark, sx * 1.62, 1.6, 0.7);
    for (const jz of [-2.35, -2.75]) A(g, BOX(0.22, 0.42, 0.36), TMAT.canvas, sx * 1.62, 1.44, jz);
    // headlights, tow hooks
    A(g, CYL(0.09, 0.11, 0.14, 8), TMAT.dark, sx * 0.85, 1.22, 2.95, Math.PI / 2);
    A(g, CYL(0.075, 0.075, 0.02, 8), TMAT.lens, sx * 0.85, 1.22, 3.03, Math.PI / 2);
    A(g, BOX(0.12, 0.16, 0.22), TMAT.metal, sx * 0.8, 0.72, 3.25);
    // exhausts with mufflers
    A(g, CYL(0.11, 0.11, 0.55, 8), TMAT.metal, sx * 0.7, 1.12, -3.2, Math.PI / 2);
    A(g, BOX(0.36, 0.3, 0.2), TMAT.dark, sx * 0.7, 1.12, -3.0);
  }
  // spare track links on the glacis, hull machine gun, engine deck grilles, shovel
  for (let i = 0; i < 4; i++) A(g, BOX(0.5, 0.06, 0.24), TMAT.dark, -0.85 + i * 0.57, 1.2, 2.72, 0.404);
  A(g, new THREE.SphereGeometry(0.13, 8, 6), detMat, 0.62, 1.2, 2.55);
  A(g, CYL(0.03, 0.03, 0.45, 6), TMAT.dark, 0.62, 1.2, 2.8, Math.PI / 2);
  for (let i = 0; i < 6; i++) A(g, BOX(1.8, 0.05, 0.08), TMAT.dark, 0, 1.52, -1.6 - i * 0.2);
  A(g, BOX(1.9, 0.04, 1.3), detMat, 0, 1.5, -2.15);
  A(g, BOX(0.08, 0.04, 1.1), TMAT.wood, -1.1, 1.52, 1.4); A(g, BOX(0.22, 0.03, 0.28), TMAT.metal, -1.1, 1.52, 2.05);
  A(g, CYL(0.06, 0.06, 1.5, 6), TMAT.dark, 0.95, 1.55, -0.6, Math.PI / 2);   // tow cable drum

  // ── road wheels, sprocket and idler: separate meshes so they can spin ──
  const wheels = [];
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const w = new THREE.Group(); w.position.set(sx * 1.62, 0.42, -2.1 + i * 0.84); g.add(w);
      const tyre = new THREE.Mesh(wheelGeo, TMAT.rubber), hub = new THREE.Mesh(hubGeo, TMAT.metal);
      tyre.castShadow = true; w.add(tyre, hub); w.userData.r = WHEEL_R; wheels.push(w);
    }
    for (const [z, y, geo, r] of [[-2.95, 0.6, sprocketGeo, 0.44], [2.85, 0.56, wheelGeo, WHEEL_R]]) {
      const w = new THREE.Group(); w.position.set(sx * 1.62, y, z); g.add(w);
      const m = new THREE.Mesh(geo, TMAT.metal); m.castShadow = true; w.add(m); w.userData.r = r; wheels.push(w);
    }
  }

  // ── turret ──
  const turret = new THREE.Group(); turret.position.set(0, 1.62, 0.2); g.add(turret);
  {
    const pts = [[0.55, 1.35], [1.25, 0.6], [1.32, -0.8], [0.92, -1.9], [-0.92, -1.9], [-1.32, -0.8], [-1.25, 0.6], [-0.55, 1.35]];
    const sh = new THREE.Shape(); sh.moveTo(pts[0][0], -pts[0][1]); for (const [x, z] of pts.slice(1)) sh.lineTo(x, -z); sh.closePath();
    const tg = new THREE.ExtrudeGeometry(sh, { depth: 0.72, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.08, bevelSegments: 1 });
    tg.rotateX(-Math.PI / 2); tg.translate(0, 0.08, 0);
    A(turret, tg, hullMat);
  }
  A(turret, CYL(1.18, 1.25, 0.2, 18), detMat, 0, 0.04, -0.1);
  // commander cupola with periscopes and an open hatch, loader hatch, roof MG
  A(turret, CYL(0.34, 0.38, 0.3, 12), detMat, -0.55, 1.02, -0.45);
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; A(turret, BOX(0.1, 0.09, 0.07), TMAT.lens, -0.55 + Math.sin(a) * 0.33, 1.04, -0.45 + Math.cos(a) * 0.33, 0, a); }
  A(turret, CYL(0.3, 0.3, 0.05, 12), detMat, -0.55, 1.32, -0.82, -1.1);
  A(turret, CYL(0.27, 0.27, 0.05, 12), detMat, 0.55, 0.9, -0.35);
  A(turret, BOX(0.12, 0.22, 0.12), TMAT.dark, 0.55, 1.05, -0.05);
  A(turret, CYL(0.035, 0.035, 0.9, 6), TMAT.dark, 0.55, 1.12, 0.32, Math.PI / 2);
  A(turret, BOX(0.1, 0.16, 0.3), TMAT.dark, 0.55, 1.12, -0.05);
  // smoke dischargers, storage basket, antennas, side bins
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 3; k++) A(turret, CYL(0.06, 0.06, 0.3, 8), TMAT.dark, sx * (1.12 + k * 0.03), 0.55 + k * 0.12, 0.62, -0.7, 0, -sx * 0.5);
    A(turret, BOX(0.28, 0.42, 0.9), detMat, sx * 1.38, 0.4, -0.75);
  }
  A(turret, BOX(1.9, 0.05, 0.55), TMAT.dark, 0, 0.42, -2.18);
  for (const sx of [-0.95, 0, 0.95]) A(turret, BOX(0.04, 0.35, 0.04), TMAT.dark, sx, 0.6, -2.44);
  A(turret, BOX(1.9, 0.04, 0.04), TMAT.dark, 0, 0.78, -2.44);
  A(turret, CYL(0.17, 0.17, 1.6, 10), TMAT.canvas, 0, 0.62, -2.15, 0, 0, Math.PI / 2);
  for (const sx of [-0.8, 0.8]) { A(turret, CYL(0.025, 0.012, 2.4, 4), TMAT.dark, sx, 1.95, -1.55); A(turret, CYL(0.06, 0.08, 0.12, 6), TMAT.dark, sx, 0.84, -1.55); }

  // ── gun: mantlet, barrel with fume extractor, muzzle brake ──
  const gun = new THREE.Group(); gun.position.set(0, 0.45, 1.35); turret.add(gun);
  A(gun, BOX(1.0, 0.62, 0.42), detMat, 0, 0, 0.12);
  A(gun, CYL(0.31, 0.31, 0.98, 14), hullMat, 0, 0, 0.32, 0, 0, Math.PI / 2);
  A(gun, CYL(0.1, 0.14, 4.3, 12), hullMat, 0, 0, 2.35, Math.PI / 2);
  A(gun, CYL(0.17, 0.17, 0.75, 12), detMat, 0, 0, 2.55, Math.PI / 2);
  A(gun, BOX(0.4, 0.24, 0.52), TMAT.dark, 0, 0, 4.48);
  for (const sx of [-1, 1]) A(gun, BOX(0.03, 0.18, 0.08), TMAT.metal, sx * 0.205, 0, 4.42);
  A(gun, CYL(0.04, 0.04, 0.7, 6), TMAT.dark, 0.45, 0.18, 0.6, Math.PI / 2);   // coaxial MG
  const tip = new THREE.Object3D(); tip.position.set(0, 0, 4.75); gun.add(tip);
  const barrel = new THREE.Object3D(); gun.add(barrel);

  P.finish();
  // turret numbers on both sides
  const nt = numberTex(num);
  for (const sx of [-1, 1]) {
    const n = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.37), new THREE.MeshStandardMaterial({ map: nt, transparent: true, roughness: .9, polygonOffset: true, polygonOffsetFactor: -2 }));
    n.position.set(sx * 1.335, 0.46, -0.35); n.rotation.y = sx * Math.PI / 2 + (sx > 0 ? 0 : 0); n.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
    turret.add(n);
  }
  return { g, turret, gun, barrel, tip, mats, color: new THREE.Color(color), wheels, tracks: [trackTexL, trackTexR] };
}
function buildPlane(color) {
  // low-poly fighter jet, ~17 units long (about twice the old prop plane)
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: .6, metalness: .35, flatShading: true, side: THREE.DoubleSide });
  const detMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.68), roughness: .65, metalness: .35, flatShading: true, side: THREE.DoubleSide });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2b2c, roughness: .5, metalness: .6, flatShading: true, side: THREE.DoubleSide });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1d2a38, roughness: .1, metalness: .7, emissive: 0x0a1420 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xdcdcd6, roughness: .5, metalness: .2, flatShading: true });
  const mats = [bodyMat, detMat];
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
  // extruded outline lying flat in the x/z plane; pts are [x, z]
  const flat = (pts, depth, mat) => {
    const sh = new THREE.Shape(); sh.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false });
    geo.rotateX(Math.PI / 2);          // shape y -> world z, extrusion depth -> downward thickness
    geo.translate(0, depth / 2, 0);
    const m = new THREE.Mesh(geo, mat); m.castShadow = true; return m;
  };
  // fuselage + nose
  const fus = add(new THREE.CylinderGeometry(1.05, 0.95, 11.5, 8), bodyMat, 0, 0, -0.2); fus.rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(1.3, 0.7, 8), bodyMat, 0, 0.75, -1.2);                       // spine
  const nose = add(new THREE.ConeGeometry(1.05, 5, 8), bodyMat, 0, 0, 8.05); nose.rotation.x = Math.PI / 2;
  const tipC = add(new THREE.ConeGeometry(0.32, 1.4, 8), darkMat, 0, 0, 10.2); tipC.rotation.x = Math.PI / 2;
  const canopy = add(new THREE.SphereGeometry(0.8, 12, 8), glassMat, 0, 1.0, 4.4); canopy.scale.set(0.95, 0.85, 2.6);
  for (const sx of [-1, 1]) { const intake = add(new THREE.BoxGeometry(1.0, 1.35, 4.2), detMat, sx * 1.35, -0.25, 1.6); intake.rotation.z = sx * 0.12; }
  const nozzle = add(new THREE.CylinderGeometry(0.95, 0.75, 1.6, 10, 1, true), darkMat, 0, 0, -6.6); nozzle.rotation.x = Math.PI / 2;
  // afterburner flame (scaled by throttle / boost every frame)
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.7, 4, 10, 1, true), new THREE.MeshBasicMaterial({ color: 0xffa64a, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false }));
  flame.rotation.x = -Math.PI / 2; flame.position.z = -9.2; g.add(flame);
  const core = new THREE.Mesh(new THREE.ConeGeometry(0.4, 2.4, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xbfe2ff, transparent: true, opacity: .9, blending: THREE.AdditiveBlending, depthWrite: false }));
  core.rotation.x = -Math.PI / 2; core.position.z = -8.2; g.add(core);
  // swept wings, tailplanes, twin canted fins
  for (const sx of [-1, 1]) {
    const w = flat([[sx * 0.9, 3.0], [sx * 7.4, -3.4], [sx * 7.4, -4.6], [sx * 0.9, -4.8]], 0.28, bodyMat); w.position.y = -0.25; g.add(w);
    const st = flat([[sx * 0.8, -5.6], [sx * 4.0, -7.6], [sx * 4.0, -8.3], [sx * 0.8, -8.0]], 0.2, detMat); st.position.y = -0.1; g.add(st);
    // fin: outline in (height, z) drawn flat, then stood up and canted outward
    const fin = flat([[0, -4.4], [3.4, -6.5], [3.4, -8.2], [0, -7.9]], 0.2, detMat);
    fin.rotation.z = Math.PI / 2 - sx * 0.28; fin.position.set(sx * 1.0, 0.55, 0); g.add(fin);
    const rd = add(new THREE.CylinderGeometry(0.55, 0.55, 0.05, 16), new THREE.MeshBasicMaterial({ color: 0xe8e4d8 }), sx * 5.2, 0.05, -2.9); rd.castShadow = false; // roundel
  }
  // missiles on wing pylons (hidden once fired)
  const missiles = [];
  for (const sx of [-1, 1]) {
    const mg = new THREE.Group(); mg.position.set(sx * 4.0, -0.85, -1.4); g.add(mg);
    const tube = add(new THREE.CylinderGeometry(0.2, 0.2, 3.2, 8), whiteMat, 0, 0, 0, mg); tube.rotation.x = Math.PI / 2;
    const mn = add(new THREE.ConeGeometry(0.2, 0.7, 8), whiteMat, 0, 0, 1.95, mg); mn.rotation.x = Math.PI / 2;
    add(new THREE.BoxGeometry(0.9, 0.06, 0.5), darkMat, 0, 0, -1.4, mg);
    add(new THREE.BoxGeometry(0.06, 0.9, 0.5), darkMat, 0, 0, -1.4, mg);
    add(new THREE.BoxGeometry(0.15, 0.5, 1.4), darkMat, 0, 0.42, 0, mg);   // pylon
    missiles.push(mg);
  }
  const gunL = new THREE.Object3D(); gunL.position.set(1.1, 0.35, 5.8); g.add(gunL);
  const gunR = new THREE.Object3D(); gunR.position.set(-1.1, 0.35, 5.8); g.add(gunR);
  return { g, flame, core, guns: [gunL, gunR], missiles, mats, color: new THREE.Color(color) };
}
function buildShip(color) {
  // low-poly cruiser, ~48 units long, bow towards +z
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const hullMat = new THREE.MeshStandardMaterial({ color, roughness: .75, metalness: .25, flatShading: true });
  const detMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).lerp(new THREE.Color(0x8c9092), 0.55), roughness: .7, metalness: .25, flatShading: true });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x8b8274, roughness: .95, flatShading: true });
  const redMat = new THREE.MeshStandardMaterial({ color: 0x6b2a22, roughness: .9, flatShading: true });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2b2d2e, roughness: .6, metalness: .4, flatShading: true });
  const mats = [hullMat, detMat];
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  const outline = s => [[0, 24 * s], [3.0 * s, 15], [3.9 * s, 5], [3.9 * s, -15], [3.1 * s, -21.5], [1.6 * s, -23.2], [-1.6 * s, -23.2], [-3.1 * s, -21.5], [-3.9 * s, -15], [-3.9 * s, 5], [-3.0 * s, 15]];
  const prism = (pts, y0, y1, mat) => {   // extrude an x/z outline between heights y0..y1
    const sh = new THREE.Shape(); sh.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: y1 - y0, bevelEnabled: false }); geo.rotateX(Math.PI / 2); geo.translate(0, y1, 0);
    const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; g.add(m); return m;
  };
  prism(outline(0.97), -2.6, -0.5, redMat);       // anti-fouling below the waterline
  prism(outline(1), -0.5, 3.0, hullMat);           // hull sides
  prism(outline(0.94), 3.0, 3.25, deckMat);        // deck
  // superstructure
  add(new THREE.BoxGeometry(5.2, 3.4, 8), detMat, 0, 4.9, 4.5);           // bridge block
  add(new THREE.BoxGeometry(3.8, 2.6, 4.2), detMat, 0, 7.9, 5.6);          // bridge
  add(new THREE.BoxGeometry(4.4, 0.4, 1.4), darkMat, 0, 8.4, 7.75);        // bridge windows
  const mast = add(new THREE.CylinderGeometry(0.25, 0.35, 12, 6), darkMat, 0, 14, 4.2);
  add(new THREE.BoxGeometry(4.5, 0.25, 0.25), darkMat, 0, 16.5, 4.2);      // yard
  const fun = add(new THREE.CylinderGeometry(1.3, 1.6, 6.5, 10), detMat, 0, 7.2, -2.6); fun.rotation.x = -0.12;
  add(new THREE.CylinderGeometry(1.35, 1.35, 0.6, 10), darkMat, 0, 10.4, -3.0);
  add(new THREE.BoxGeometry(4.6, 2.6, 7), detMat, 0, 4.5, -9.2);           // aft deckhouse
  for (const sx of [-1, 1]) {                                               // torpedo tubes
    const tt = add(new THREE.CylinderGeometry(0.28, 0.28, 4.2, 6), darkMat, sx * 2.6, 3.7, -5.6); tt.rotation.z = Math.PI / 2; tt.rotation.y = sx * 0.3;
    add(new THREE.BoxGeometry(1.4, 0.8, 4.4), darkMat, sx * 1.9, 4.6, 1.2);  // secondary gun mounts
  }
  // main turrets
  const turrets = [];
  for (const T of TURRETS) {
    const tg = new THREE.Group(); tg.position.set(0, T.y, T.z); tg.rotation.y = T.rest; g.add(tg);
    if (T.y > 4) add(new THREE.CylinderGeometry(2.2, 2.4, T.y - 3.2, 10), detMat, 0, -(T.y - 3.2) / 2, 0, tg);   // barbette
    add(new THREE.CylinderGeometry(1.9, 2.1, 0.7, 10), detMat, 0, 0.35, 0, tg);
    const house = add(new THREE.BoxGeometry(3.3, 1.6, 3.8), hullMat, 0, 1.3, 0.2, tg);
    add(new THREE.BoxGeometry(3.0, 1.2, 1.0), hullMat, 0, 1.15, 2.3, tg).rotation.x = 0.35;
    const gun = new THREE.Group(); gun.position.set(0, 1.3, 2.0); tg.add(gun);
    const tips = [];
    for (const bx of [-0.65, 0.65]) {
      const br = add(new THREE.CylinderGeometry(0.17, 0.23, 6.2, 8), darkMat, bx, 0, 3.0, gun); br.rotation.x = Math.PI / 2;
      const tip = new THREE.Object3D(); tip.position.set(bx, 0, 6.2); gun.add(tip); tips.push(tip);
    }
    turrets.push({ g: tg, gun, tips, house });
  }
  const funnelTop = new THREE.Object3D(); funnelTop.position.set(0, 11, -3.1); g.add(funnelTop);
  return { g, turrets, funnelTop, mats, color: new THREE.Color(color) };
}


// ═══════════ JEEP MODEL ═══════════
const TURRETS = [{ z: 14.5, y: 3.4, rest: 0 }, { z: 9.2, y: 4.8, rest: 0 }, { z: -15.5, y: 3.4, rest: Math.PI }];
const ARC = 2.55;
function buildJeep(color) {
  // ~4.6 m long open jeep with a pintle machine gun, front towards +z
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const body = new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b2d2b, roughness: .7, metalness: .3, flatShading: true });
  const tyreM = new THREE.MeshStandardMaterial({ color: 0x1d1e1d, roughness: .95, flatShading: true });
  const seatM = new THREE.MeshStandardMaterial({ color: 0x4a3f30, roughness: 1, flatShading: true });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  add(new THREE.BoxGeometry(1.9, 0.55, 4.2), body, 0, 0.95, 0);              // tub
  add(new THREE.BoxGeometry(1.8, 0.4, 1.5), body, 0, 1.35, 1.35);            // bonnet
  add(new THREE.BoxGeometry(1.95, 0.5, 0.15), dark, 0, 1.05, 2.12);          // grille
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.45, 0.12, 1.1), body, sx * 1.02, 1.32, 1.45); // fenders
    add(new THREE.BoxGeometry(0.45, 0.12, 1.0), body, sx * 1.02, 1.32, -1.45);
    add(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshStandardMaterial({ color: 0xfff2c0, emissive: 0x554422 }), sx * 0.6, 1.2, 2.18);
    add(new THREE.BoxGeometry(0.5, 0.55, 0.55), seatM, sx * 0.45, 1.45, -0.05);
  }
  const ws = add(new THREE.BoxGeometry(1.8, 0.75, 0.06), dark, 0, 1.85, 0.6); ws.rotation.x = -0.25;   // windscreen frame
  const bar = add(new THREE.BoxGeometry(1.9, 0.09, 0.09), dark, 0, 2.2, -0.75);                       // roll bar
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.09, 1.0, 0.09), dark, sx * 0.92, 1.7, -0.75);
  add(new THREE.CylinderGeometry(0.42, 0.42, 0.25, 12), tyreM, 0, 1.3, -2.2).rotation.x = Math.PI / 2;   // spare wheel
  const wheels = [];
  const tyre = new THREE.CylinderGeometry(0.44, 0.44, 0.32, 12); tyre.rotateZ(Math.PI / 2);
  for (const [x, z] of [[-1.0, 1.4], [1.0, 1.4], [-1.0, -1.4], [1.0, -1.4]]) { const w = add(tyre, tyreM, x, 0.44, z); wheels.push(w); }
  // machine gun on a post
  add(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 6), dark, 0, 1.75, -0.95);
  const turret = new THREE.Group(); turret.position.set(0, 2.3, -0.95); g.add(turret);
  const gun = new THREE.Group(); turret.add(gun);
  add(new THREE.BoxGeometry(0.22, 0.26, 0.9), dark, 0, 0, 0.2, gun);
  add(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 6), dark, 0, 0.03, 1.15, gun).rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(0.5, 0.4, 0.06), dark, 0, 0.15, 0.55, gun);    // gun shield
  add(new THREE.BoxGeometry(0.25, 0.2, 0.35), new THREE.MeshStandardMaterial({ color: 0x5a5a3a, flatShading: true }), 0.22, -0.08, 0.15, gun);   // ammo box
  const tip = new THREE.Object3D(); tip.position.set(0, 0.03, 1.75); gun.add(tip);
  // extra detail: bumper, steering wheel, jerrycan, antenna, mirrors, tow hook, crew
  add(new THREE.BoxGeometry(2.1, 0.18, 0.18), dark, 0, 0.75, 2.25);
  add(new THREE.BoxGeometry(2.0, 0.18, 0.18), dark, 0, 0.75, -2.2);
  const sw = add(new THREE.TorusGeometry(0.2, 0.035, 5, 12), dark, -0.45, 1.75, 0.35); sw.rotation.x = -0.9;
  add(new THREE.BoxGeometry(0.2, 0.5, 0.36), new THREE.MeshStandardMaterial({ color: 0x4f5a34, roughness: .8, flatShading: true }), 1.06, 1.25, -1.8);
  const ant = add(new THREE.CylinderGeometry(0.015, 0.025, 2.6, 4), dark, -0.9, 2.5, -1.9); ant.rotation.x = -0.12;
  for (const sx of [-1, 1]) { add(new THREE.BoxGeometry(0.22, 0.16, 0.04), dark, sx * 1.08, 1.8, 0.62); add(new THREE.BoxGeometry(0.5, 0.06, 4.0), dark, sx * 0.98, 0.72, 0); }
  add(new THREE.BoxGeometry(0.7, 0.35, 0.5), seatM, 0, 1.3, -1.6);   // kit bag
  const drv = makeSoldier(); drv.position.set(-0.45, 0.72, -0.1); drv.scale.setScalar(0.92); g.add(drv);
  const gnr = makeSoldier(); gnr.position.set(0, -1.32, -0.55); turret.add(gnr);
  return { g, turret, gun, tip, wheels, mats: [body], color: new THREE.Color(color) };
}

// simple soldier figure, feet at y = 0, facing +z, arms forward (holding a gun)
const SOLD = {
  uni: new THREE.MeshStandardMaterial({ color: 0x4d5536, roughness: 1, flatShading: true }),
  skin: new THREE.MeshStandardMaterial({ color: 0xc79a78, roughness: 1, flatShading: true }),
  helm: new THREE.MeshStandardMaterial({ color: 0x353b2a, roughness: .8, flatShading: true }),
  boot: new THREE.MeshStandardMaterial({ color: 0x232321, roughness: 1, flatShading: true }),
};
function makeSoldier() {
  const g = new THREE.Group();
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m); return m; };
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.2, 0.62, 0.24), SOLD.uni, sx * 0.14, 0.58, 0);
    add(new THREE.BoxGeometry(0.22, 0.28, 0.32), SOLD.boot, sx * 0.14, 0.14, 0.03);
    const arm = add(new THREE.BoxGeometry(0.15, 0.6, 0.17), SOLD.uni, sx * 0.34, 1.28, 0.25); arm.rotation.x = -1.25;
    add(new THREE.BoxGeometry(0.12, 0.12, 0.12), SOLD.skin, sx * 0.3, 1.33, 0.55);
  }
  add(new THREE.BoxGeometry(0.52, 0.62, 0.28), SOLD.uni, 0, 1.2, 0);
  add(new THREE.BoxGeometry(0.56, 0.3, 0.34), SOLD.helm, 0, 1.12, 0.02);        // vest
  add(new THREE.BoxGeometry(0.3, 0.4, 0.16), SOLD.helm, 0, 1.25, -0.2);          // backpack
  add(new THREE.SphereGeometry(0.16, 8, 6), SOLD.skin, 0, 1.68, 0);
  const h = add(new THREE.SphereGeometry(0.2, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.55), SOLD.helm, 0, 1.7, 0);
  return g;
}
// machine-gun post: sandbag ring, soldier and a heavy MG on a tripod
function buildGunner(color) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const bagM = new THREE.MeshStandardMaterial({ color: 0xa8976e, roughness: 1, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x262827, roughness: .6, metalness: .4, flatShading: true });
  const teamM = new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  const bag = new THREE.CapsuleGeometry(0.22, 0.6, 3, 6); bag.rotateZ(Math.PI / 2);
  for (let row = 0; row < 3; row++) for (let i = 0; i < 12; i++) {
    const a = (i + row * 0.5) / 12 * TAU;
    if (Math.abs(wrap(a - Math.PI)) < 0.5) continue;                       // entrance at the back
    if (row === 2 && Math.abs(wrap(a)) < 0.9) continue;                    // firing slit
    const b = add(bag, bagM, Math.sin(a) * 1.7, 0.2 + row * 0.38, Math.cos(a) * 1.7); b.rotation.y = a;
  }
  add(new THREE.CylinderGeometry(0.03, 0.03, 2.6, 4), dark, -1.5, 1.3, -1.2);
  add(new THREE.BoxGeometry(0.7, 0.45, 0.02), teamM, -1.14, 2.35, -1.2);   // team pennant
  add(new THREE.BoxGeometry(0.5, 0.35, 0.7), new THREE.MeshStandardMaterial({ color: 0x4f5a34, roughness: .9, flatShading: true }), 0.9, 0.2, -0.6);   // ammo crate
  const turret = new THREE.Group(); g.add(turret);
  const man = makeSoldier(); man.position.set(0, 0, -0.35); turret.add(man);
  for (let i = 0; i < 3; i++) { const leg = add(new THREE.CylinderGeometry(0.03, 0.03, 1.3, 4), dark, Math.sin(i / 3 * TAU) * 0.35, 0.6, 0.45 + Math.cos(i / 3 * TAU) * 0.35, turret); leg.rotation.set(Math.cos(i / 3 * TAU) * 0.5, 0, -Math.sin(i / 3 * TAU) * 0.5); }
  const gun = new THREE.Group(); gun.position.set(0, 1.3, 0.45); turret.add(gun);
  add(new THREE.BoxGeometry(0.16, 0.22, 0.9), dark, 0, 0, 0.05, gun);
  add(new THREE.CylinderGeometry(0.035, 0.045, 1.3, 6), dark, 0, 0.02, 1.1, gun).rotation.x = Math.PI / 2;
  add(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6), dark, 0, 0.02, 0.75, gun).rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(0.3, 0.26, 0.3), new THREE.MeshStandardMaterial({ color: 0x4f5a34, flatShading: true }), 0.24, -0.05, 0.05, gun);
  const tip = new THREE.Object3D(); tip.position.set(0, 0.02, 1.8); gun.add(tip);
  return { g, turret, gun, tip, man, mats: [teamM], color: new THREE.Color(color) };
}

// SS-27 «Тополь-М» mobile launcher: 16-wheel truck with a missile canister that erects
function buildIcbm(color) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const body = new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const body2 = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.72), roughness: .8, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x232524, roughness: .8, flatShading: true });
  const glass = new THREE.MeshStandardMaterial({ color: 0x22323c, roughness: .2, metalness: .6 });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  add(new THREE.BoxGeometry(3.0, 0.9, 20.5), body2, 0, 1.55, 0);                       // chassis
  add(new THREE.BoxGeometry(3.3, 0.25, 20.8), dark, 0, 1.05, 0);
  const wheels = [];
  const tyre = new THREE.CylinderGeometry(0.82, 0.82, 0.62, 12); tyre.rotateZ(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(0.4, 0.4, 0.66, 8); hub.rotateZ(Math.PI / 2);
  for (let i = 0; i < 8; i++) for (const sx of [-1, 1]) {
    const z = 8.6 - i * 2.2 - (i > 3 ? 1.6 : 0);
    const w = add(tyre, dark, sx * 1.55, 0.82, z); add(hub, body2, 0, 0, 0, w); wheels.push(w);
    add(new THREE.BoxGeometry(0.75, 0.1, 1.9), body, sx * 1.55, 1.78, z);                // mudguards
  }
  for (const sx of [-1, 1]) {                                                           // twin cabs beside the canister nose
    add(new THREE.BoxGeometry(1.15, 1.7, 2.6), body, sx * 1.05, 2.85, 9.0);
    add(new THREE.BoxGeometry(1.0, 0.7, 0.08), glass, sx * 1.05, 3.2, 10.32);
    add(new THREE.BoxGeometry(0.08, 0.6, 1.2), glass, sx * 1.64, 3.2, 9.4);
    add(new THREE.SphereGeometry(0.16, 6, 4), new THREE.MeshStandardMaterial({ color: 0xfff2c0, emissive: 0x554422 }), sx * 1.1, 1.75, 10.3);
    add(new THREE.BoxGeometry(0.5, 1.2, 5), body2, sx * 1.45, 2.6, -3);                  // equipment lockers
    add(new THREE.BoxGeometry(0.5, 1.0, 3), body2, sx * 1.45, 2.5, 3.6);
    add(new THREE.BoxGeometry(0.6, 0.5, 0.6), dark, sx * 1.9, 1.3, -1);                  // jacks
    add(new THREE.BoxGeometry(0.6, 0.5, 0.6), dark, sx * 1.9, 1.3, -9.4);
  }
  add(new THREE.BoxGeometry(3.3, 0.5, 0.3), dark, 0, 1.3, 10.4);                         // bumper
  add(new THREE.BoxGeometry(2.6, 1.3, 2.2), body2, 0, 2.6, -8.8);                         // erector base
  // canister pivots at the rear
  const canister = new THREE.Group(); canister.position.set(0, 2.9, -8.6); g.add(canister);
  const tube = add(new THREE.CylinderGeometry(1.02, 1.02, 19.5, 14), body, 0, 0.55, 9.6, canister); tube.rotation.x = Math.PI / 2;
  for (let k = 0; k < 6; k++) { const r = add(new THREE.CylinderGeometry(1.08, 1.08, 0.3, 14), body2, 0, 0.55, 1 + k * 3.5, canister); r.rotation.x = Math.PI / 2; }
  const cap = add(new THREE.SphereGeometry(1.02, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), body2, 0, 0.55, 19.35, canister); cap.rotation.x = Math.PI / 2;
  add(new THREE.CylinderGeometry(0.16, 0.16, 6, 6), dark, 0, -0.4, 5, canister).rotation.x = Math.PI / 2 - 0.12;   // hydraulic ram
  const tip = new THREE.Object3D(); tip.position.set(0, 0.55, 20); canister.add(tip);
  return { g, canister, tip, wheels, mats: [body, body2], color: new THREE.Color(color) };
}
// FPV kamikaze quadcopter with a warhead strapped underneath
function buildDrone(color) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c1d1e, roughness: .6, metalness: .3, flatShading: true });
  const teamM = new THREE.MeshStandardMaterial({ color, roughness: .7, flatShading: true });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
  add(new THREE.BoxGeometry(0.34, 0.1, 0.62), dark, 0, 0, 0);
  add(new THREE.BoxGeometry(0.26, 0.12, 0.36), teamM, 0, 0.11, -0.05);                 // battery
  add(new THREE.BoxGeometry(0.12, 0.12, 0.1), dark, 0, 0.08, 0.32).rotation.x = -0.4;    // camera
  const props = [];
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const arm = add(new THREE.BoxGeometry(0.62, 0.05, 0.07), dark, sx * 0.27, 0, sz * 0.27); arm.rotation.y = sx * sz * -Math.PI / 4;
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.1, 6), dark, sx * 0.48, 0.06, sz * 0.48);
    const p = add(new THREE.CylinderGeometry(0.24, 0.24, 0.012, 10), new THREE.MeshBasicMaterial({ color: 0x9aa0a4, transparent: true, opacity: 0.35, depthWrite: false }), sx * 0.48, 0.13, sz * 0.48);
    add(new THREE.BoxGeometry(0.46, 0.014, 0.05), dark, 0, 0, 0, p); props.push(p);
  }
  const wh = add(new THREE.CylinderGeometry(0.07, 0.07, 0.6, 8), new THREE.MeshStandardMaterial({ color: 0x4d5536, flatShading: true }), 0, -0.13, 0.1); wh.rotation.x = Math.PI / 2;
  add(new THREE.ConeGeometry(0.12, 0.34, 8), new THREE.MeshStandardMaterial({ color: 0x4d5536, flatShading: true }), 0, -0.13, 0.52).rotation.x = Math.PI / 2;
  add(new THREE.CylinderGeometry(0.008, 0.008, 0.5, 3), dark, 0.1, 0.3, -0.28);         // antenna
  g.scale.setScalar(1.5);
  return { g, props, mats: [teamM], color: new THREE.Color(color) };
}

// foot soldier with an AK-47 (the simple figure is the far-away / fallback version)
function buildSoldierVis(color) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const man = makeSoldier(); g.add(man);
  const dark = new THREE.MeshStandardMaterial({ color: 0x262827, roughness: .6, metalness: .4, flatShading: true });
  const teamM = new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.12, 0.85), dark); rifle.position.set(0.08, 1.33, 0.45); man.add(rifle);
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.08, 0.3), teamM); band.position.set(0, 1.42, 0); man.add(band);   // team armband / vest stripe
  const tip = new THREE.Object3D(); tip.position.set(0.08, 1.36, 0.92); g.add(tip);
  return { g, man, tip, mats: [teamM], color: new THREE.Color(color) };
}

// motorcycle with a sidecar (front towards +z, sidecar on the right = -x); the pintle machine gun stays with the real model too
function buildMotoVis(color) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const body = new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x232524, roughness: .55, metalness: .5, flatShading: true });
  const add = (geo, m, x, y, z, par = g) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; par.add(o); return o; };
  add(new THREE.BoxGeometry(0.4, 0.55, 2.0), body, 0.48, 0.7, 0);
  add(new THREE.BoxGeometry(0.85, 0.6, 2.0), body, -0.35, 0.55, 0.15);
  for (const [x, z] of [[0.45, 0.9], [0.5, -0.9], [-0.84, -0.47]]) { const w = add(new THREE.CylinderGeometry(0.41, 0.41, 0.16, 12), dark, x, 0.41, z); w.rotation.z = Math.PI / 2; }
  const turret = new THREE.Group(); turret.position.set(-0.3, 1.02, -0.36); g.add(turret);      // the pivot is the gunner's seat
  const ring = add(new THREE.TorusGeometry(0.4, 0.025, 5, 20), dark, 0, -0.2, 0, turret); ring.rotation.x = Math.PI / 2;   // ring mount
  add(new THREE.CylinderGeometry(0.03, 0.04, 0.24, 6), dark, 0, -0.1, 0.4, turret);
  const gun = new THREE.Group(); gun.position.z = 0.42; turret.add(gun);
  add(new THREE.BoxGeometry(0.09, 0.13, 0.5), dark, 0, 0.02, 0.05, gun);                       // receiver
  const br = add(new THREE.CylinderGeometry(0.022, 0.022, 0.62, 6), dark, 0, 0.03, 0.6, gun); br.rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(0.2, 0.16, 0.14), dark, 0.13, -0.02, 0.05, gun);                   // ammo box
  add(new THREE.BoxGeometry(0.05, 0.1, 0.2), dark, 0, -0.03, -0.28, gun);                      // grips
  const tip = new THREE.Object3D(); tip.position.set(0, 0.03, 0.93); gun.add(tip);
  return { g, turret, gun, tip, wheels: [], mats: [body], color: new THREE.Color(color) };
}
// ═══════════ PARTICLES ═══════════
// (the particles live in gfx.js)

// ═══════════ 3D MODELS (Sketchfab glTF, optimised offline) ═══════════
// Every machine is still built procedurally first (that keeps all the gameplay hooks: muzzles, turrets,
// hitboxes); once the models are loaded the procedural body is hidden and the real model is fitted in.
const MODELS = {};
let modelsDone = false;
const modelWaiters = [];
function whenModels(fn) { if (modelsDone) fn(); else modelWaiters.push(fn); }
{
  const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
  const names = ['tank', 'jet', 'ship', 'jeep', 'drone', 'soldier', 'tree2', 'tank_lo', 'jet_lo', 'ship_lo', 'jeep_lo', 'drone_lo',
    'country', 'country_lo', 'abandoned', 'abandoned_lo', 'moto', 'moto_lo', 'l9', 'l9_lo', 'harley', 'harley_lo', 'shotgun', 'b2', 'b2_lo', 'b2bomb', 'shell', 'heli', 'heli_lo', 'dog', 'dino', 'goose', 'uav', 'kv2'];
  let left = names.length;
  const prog = Object.fromEntries(names.map(n => [n, 0]));
  const showProg = () => { const k = Object.values(prog).reduce((a, b) => a + b, 0) / names.length; loadingUI(k * 0.9, 'ЗАГРУЗКА ' + Math.round(k * 90) + '%'); };
  const done = () => {
    if (--left > 0) return;
    try { prepModels(); } catch (e) { console.error(e); }
    modelsDone = true;
    for (const f of modelWaiters.splice(0)) { try { f(); } catch (e) { console.error(e); } }
    loadingUI(0.92, 'ПОДГОТОВКА ГРАФИКИ…');
    setTimeout(() => { try { warmup(); } catch (e) { console.error(e); } loadingUI(1, 'ГОТОВО'); setTimeout(() => loadingUI(-1), 250); }, 60);
  };
  // a model that fails to download (e.g. the server was restarting) is tried again, up to 5 times, before
  // the game gives up on it and keeps the plain built-in shape for that machine
  const get = (n, tries) => L.load('models/' + n + '.glb?v=' + ASSET_V + (tries ? '&r=' + tries : ''), gl => { gl.scene.updateMatrixWorld(true); MODELS[n] = gl.scene; if (/^(country|abandoned)/.test(n)) surfAll(gl.scene, 1); else if (/^(soldier|dog|dino|goose)$/.test(n)) surfAll(gl.scene, 0, 2); else if (n !== 'tree2') surfAll(gl.scene, 3); prog[n] = 1; showProg(); done(); },
    x => { if (x && x.total) { prog[n] = Math.min(0.99, x.loaded / x.total); showProg(); } },
    e => { if (tries < 5) { setTimeout(() => get(n, tries + 1), 1200 * (tries + 1)); return; } console.warn('model failed', n, e); prog[n] = 1; done(); });
  for (const n of names) get(n, 0);
  // sounds into the browser cache too (they are decoded once the audio starts)
  for (const a of ['siren', 'engine', 'shoot', 'hit', 'ricochet', 'energy', 'victory', 'missile_alert', 'explosion', 'tank_shot_1', 'tank_shot_2', 'tank_shot_3', 'ship']) fetch('audio/' + a + '.mp3').catch(() => {});
}
// loading screen: k in 0..1, or -1 to hide it
function loadingUI(k, text) {
  const el = $('loading'); if (!el) return;
  if (k < 0) { el.classList.add('done'); setTimeout(() => el.remove(), 600); return; }
  el.querySelector('i').style.width = Math.round(k * 100) + '%'; if (text) el.querySelector('b').textContent = text;
}
// draw everything once, off screen: every shader is compiled and every texture and mesh is on the GPU before the first battle
const _wsc = new THREE.Vector4();
function warmup() {
  const tmp = new THREE.Group(); scene.add(tmp);
  [['tank'], ['jeep'], ['plane'], ['ship'], ['gunner'], ['drone'], ['soldier'], ['moto'], ['plane', 'b2'], ['plane', 'heli'], ['jeep', 'l9'], ['moto', 'harley'], ['plane', 'uav'], ['tank', 'kv2']].forEach(([t, skin], i) => {
    const vis = buildVis(t, i % 2, 1); vis.skin = skin || null; addDetail(t, vis, TEAM_COL[i % 2]); if (t !== 'tank') compact(vis.g, visRefs(vis)); realism(vis.g); dressVis(t, vis, TEAM_COL[i % 2]);
    vis.g.position.set(camera.position.x + (i - 6) * 30, 0, camera.position.z - 200); tmp.add(vis.g);
  });
  ['dog', 'dino', 'goose'].forEach((k, i) => { if (!MODELS[k]) return; try { const r = buildAnimalRig(k, MODELS[k]); r.root.position.set(camera.position.x + i * 6, 0, camera.position.z - 30); tmp.add(r.root); } catch (e) { console.error(e); } });
  const changed = [];
  scene.traverse(o => { if (!o.visible && !o.isLight) { changed.push([o, 'visible', false]); o.visible = true; }     // (lights stay as they are: the light count is part of every shader)
    if ((o.isMesh || o.isSprite || o.isPoints || o.isLine) && o.frustumCulled) { changed.push([o, 'frustumCulled', true]); o.frustumCulled = false; } });
  // drawn to the screen itself (an off-screen target would compile other shader versions: they differ by output
  // colour space), clipped to one pixel, so nothing shows; the next frame paints over it
  GFX.begin(); renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); GFX.end();
  for (const [o, k, v] of changed) o[k] = v;
  scene.remove(tmp);
  tmp.traverse(o => { if (o.geometry && !o.isInstancedMesh) o.geometry.dispose(); });   // the copies' buffers (materials stay: their shaders are shared)
}
const _mb = new THREE.Box3(), _mb2 = new THREE.Box3(), _mv = new THREE.Vector3(), _mv2 = new THREE.Vector3(), _mv3 = new THREE.Vector3();

// clone a model into a holder group: centred on x/z, scaled to a length (z) / height (y) / factor,
// standing on y = 0 (or centred, or keeping its own y = 0 as the waterline)
function fitModel(name, o = {}) {
  const src = MODELS[name]; if (!src) return null;
  const m = o.skinned ? SkeletonUtils.clone(src) : src.clone(true);
  if (o.rotY) m.rotation.y = o.rotY;
  const holder = new THREE.Group(); holder.add(m); holder.updateMatrixWorld(true);
  _mb.setFromObject(m);
  const size = _mb.getSize(_mv), c = _mb.getCenter(_mv2);
  const s = o.len ? o.len / size.z : o.height ? o.height / size.y : (o.scale || 1);
  m.scale.multiplyScalar(s);
  m.position.set(-c.x * s, o.keepY ? 0 : o.centerY ? -c.y * s : -_mb.min.y * s, -c.z * s);
  m.position.y += o.y || 0; m.position.z += o.z || 0;
  holder.updateMatrixWorld(true);
  return holder;
}
// the low-detail version of a model, placed exactly like the fitted full one
function fitLike(holder, name, ref) {
  const src = MODELS[name]; if (!src) return null;
  ref = ref || holder.children[0];
  const m = src.clone(true); m.position.copy(ref.position); m.rotation.copy(ref.rotation); m.scale.copy(ref.scale);
  const h = new THREE.Group(); h.add(m); h.position.copy(holder.position); h.scale.copy(holder.scale); h.visible = false;
  return h;
}
// switch between full and low detail by distance (and zoom); my own machine is always full detail
function lodCheck(v) {
  const vis = v.vis;
  const d = camera.position.distanceTo(v.pos) * camera.getEffectiveFOV() / 62;
  const lo = v.vid !== myVid && (vis.lo ? d > 140 : d > 170);
  if (lo === !!vis.lo) return;
  vis.lo = lo;
  for (const o of vis.hiParts) o.visible = !lo;
  for (const o of vis.loParts) o.visible = lo;
}
// movers: turning parts (turret, gun…) listed innermost first. The far model's triangles inside a mover's box
// are cut out and put into that mover, so a far-away turret still turns where the player aims.
function addLod(v, g, hiParts, lo, col, k, movers = []) {
  if (!lo) return;
  g.add(lo); v.mats = v.mats.concat(ownMats(lo, col, k));
  const loParts = [lo];
  if (movers.length) {
    // a mover keeps showing: hide its own detailed meshes instead of the whole pivot
    const moverSet = new Set(movers);
    const hiMeshes = []; for (const m of movers) m.traverse(o => { if (o.isMesh) hiMeshes.push(o); });
    hiParts = hiParts.filter(o => !moverSet.has(o)).concat(hiMeshes);
    g.updateMatrixWorld(true);
    const boxes = movers.map(m => new THREE.Box3().setFromObject(m).expandByScalar(0.05));
    const meshes = []; lo.traverse(o => { if (o.isMesh) meshes.push(o); });
    for (const m of meshes) {
      const sp = splitMesh(m, p => { const i = boxes.findIndex(b => b.containsPoint(p)); return i < 0 ? 'base' : 'm' + i; });
      movers.forEach((mv, i) => { const part = sp['m' + i]; if (part) { mv.attach(part); part.visible = false; loParts.push(part); } });
    }
  }
  v.hiParts = hiParts; v.loParts = loParts; v.lo = false;
}
// far away a machine is drawn in one piece per moving part: the meshes of its low-detail model are baked into one per
// part that moves on its own (turret, rotor, limb…), their materials' colours (texture averages included) stored per vertex
function bakeLo(v) {
  if (!v.loParts || v._baked) return; v._baked = true;
  const vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.15 });
  vc.userData.real = true; vc.userData.base = new THREE.Color(1, 1, 1); v.mats = (v.mats || []).concat(vc);
  const out = [], loose = new Map();
  for (const p of v.loParts) {
    if (p.isMesh) { if (p.isSkinnedMesh) { out.push(p); continue; } const par = p.parent; if (!loose.has(par)) loose.set(par, []); loose.get(par).push(p); continue; }
    const ms = []; p.traverse(o => { if (o.isMesh && !o.isSkinnedMesh) ms.push(o); });
    if (ms.length > 1) bakeMeshes(p, ms, vc);
    out.push(p);
  }
  for (const [par, list] of loose) {
    const shown = list[0].visible, m = list.length > 1 ? bakeMeshes(par, list, vc) : null;
    if (m) { m.visible = shown; out.push(m); } else out.push(...list);
  }
  // far away a shadow is a few pixels at most: low-detail parts don't cast
  for (const p of out) p.traverse(o => { if (o.isMesh) o.castShadow = false; });
  v.loParts = out;
}
// average colour of a texture (cached per image), in linear space
const _texAvg = new WeakMap();
function texAvg(tex) {
  const img = tex && tex.image; if (!img || !img.width) return null;
  let c = _texAvg.get(img); if (c) return c;
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 8; const x = cv.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, 8, 8); const d = x.getImageData(0, 0, 8, 8).data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 30) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    c = n ? new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace) : new THREE.Color(1, 1, 1);
  } catch (e) { c = new THREE.Color(1, 1, 1); }
  _texAvg.set(img, c); return c;
}
// merge meshes into one child of root, colours per vertex; the originals are removed. Returns the new mesh (or null).
function bakeMeshes(root, list, mat) {
  if (!list.length) return null;
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), geos = [], col = new THREE.Color();
  for (const m of list) {
    let g = floatGeo(m.geometry); if (g.index) g = g.toNonIndexed();
    const out = new THREE.BufferGeometry(); out.setAttribute('position', g.attributes.position);
    if (g.attributes.normal) out.setAttribute('normal', g.attributes.normal); else out.computeVertexNormals();
    out.applyMatrix4(_m4.multiplyMatrices(inv, m.matrixWorld));
    const mm = Array.isArray(m.material) ? m.material[0] : m.material;
    col.copy(mm && mm.color ? mm.color : col.set(1, 1, 1)); const t = mm && texAvg(mm.map); if (t) col.multiply(t);
    const n = out.attributes.position.count, ca = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
    out.setAttribute('color', new THREE.BufferAttribute(ca, 3)); geos.push(out);
  }
  const mg = mergeGeometries(geos); if (!mg) return null;
  const mesh = new THREE.Mesh(mg, mat); mesh.castShadow = mesh.receiveShadow = true; root.add(mesh);
  for (const m of list) m.parent.remove(m);
  return mesh;
}
// own copies of the materials (team tint, wreck darkening), lightly tinted towards the team colour
function ownMats(root, color, k = 0.35) {
  const c = new THREE.Color(color); c.multiplyScalar(1 / Math.max(c.r, c.g, c.b, 0.001));
  const tint = new THREE.Color(1, 1, 1).lerp(c, k);
  const copies = new Map(), mats = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true;
    if (o.isSkinnedMesh) o.frustumCulled = false;
    let m = copies.get(o.material);
    if (!m) {
      m = o.material.clone(); m.userData.real = true;
      m.userData.base = m.color.clone().multiply(tint); m.color.copy(m.userData.base);
      m.envMapIntensity = 1.1;
      copies.set(o.material, m); mats.push(m);
    }
    o.material = m;
  });
  return mats;
}
// hide the procedural body, except the given objects (and everything under them)
function hideProc(g, keep = []) {
  const keepSet = new Set(); for (const k of keep) if (k) k.traverse(o => keepSet.add(o));
  g.traverse(o => { if (o.isMesh && !keepSet.has(o)) o.visible = false; });
}
// a pivot group at a world point, adopting the given objects without moving them
function pivotAt(parent, at, ...nodes) {
  const p = new THREE.Group(); parent.add(p); parent.updateMatrixWorld(true);
  p.position.copy(parent.worldToLocal(at.clone())); p.updateMatrixWorld(true);
  for (const n of nodes) if (n) p.attach(n);
  return p;
}
const meshesNamed = (root, re) => { const out = []; root.traverse(o => { if (o.isMesh && re.test(o.name)) out.push(o); }); return out; };
const boxOf = list => { _mb2.makeEmpty(); for (const o of list) _mb2.expandByObject(o); return _mb2.clone(); };
// split a mesh's triangles into groups (by a key from the triangle's world-space centroid); new meshes sit beside the old one
function splitMesh(mesh, keyOf) {
  const geo = mesh.geometry, pos = geo.attributes.position, idx = geo.index;
  mesh.updateMatrixWorld(true);
  const buckets = new Map(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = idx ? idx.count : pos.count, gi = i => idx ? idx.getX(i) : i;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, gi(i)); b.fromBufferAttribute(pos, gi(i + 1)); c.fromBufferAttribute(pos, gi(i + 2));
    let k;
    if (keyOf.length > 1) { const t = [a, b, c].map(q => q.clone().applyMatrix4(mesh.matrixWorld)); k = keyOf(t[0].clone().add(t[1]).add(t[2]).multiplyScalar(1 / 3), t); }
    else { a.add(b).add(c).multiplyScalar(1 / 3).applyMatrix4(mesh.matrixWorld); k = keyOf(a); } if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(gi(i), gi(i + 1), gi(i + 2));
  }
  const out = {};
  for (const [k, list] of buckets) {
    // keep only the vertices this part uses, so its bounding box (and the pivot made from it) is its own
    const remap = new Map(), order = [];
    const idx2 = list.map(i => { let j = remap.get(i); if (j === undefined) { j = order.length; remap.set(i, j); order.push(i); } return j; });
    const g2 = new THREE.BufferGeometry();
    for (const nm in geo.attributes) {
      const a = geo.attributes[nm], sz = a.itemSize, arr = new Float32Array(order.length * sz);   // decoded floats (sources are often packed integers)
      order.forEach((vi, k) => { for (let c = 0; c < sz; c++) arr[k * sz + c] = a.getComponent(vi, c); });
      g2.setAttribute(nm, new THREE.BufferAttribute(arr, sz));
    }
    g2.setIndex(idx2);
    const m = new THREE.Mesh(g2, mesh.material);
    m.position.copy(mesh.position); m.quaternion.copy(mesh.quaternion); m.scale.copy(mesh.scale); m.name = mesh.name + '_' + k;
    m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow;
    mesh.parent.add(m); m.updateMatrixWorld(true);
    out[k] = m;
  }
  mesh.parent.remove(mesh);
  return out;
}
// do the fitting with the vehicle at the origin (world space == vehicle space), then put it back
function atOrigin(g, fn) {
  const par = g.parent, p = g.position.clone(), r = g.rotation.clone();
  if (par) par.remove(g);
  g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); g.updateMatrixWorld(true);
  try { fn(); } finally { g.position.copy(p); g.rotation.copy(r); if (par) par.add(g); g.updateMatrixWorld(true); }
}

// merge the parts that don't move into one mesh per material (far fewer draw calls)
const _m4 = new THREE.Matrix4();
function mergeStatic(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), by = new Map();
  root.traverse(o => { if (o.isMesh && !o.isSkinnedMesh && o.visible && !o.userData.keep) { if (!by.has(o.material)) by.set(o.material, []); by.get(o.material).push(o); } });
  for (const [mat, list] of by) {
    if (list.length < 2) continue;
    const geos = list.map(m => {
      const g = floatGeo(m.geometry);
      if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
      g.applyMatrix4(_m4.multiplyMatrices(inv, m.matrixWorld));
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      return g;
    });
    const mg = mergeGeometries(geos); if (!mg) continue;
    const mesh = new THREE.Mesh(mg, mat); mesh.castShadow = mesh.receiveShadow = true; root.add(mesh);
    for (const m of list) m.parent.remove(m);
  }
}
// turn a bone so that it points from itself to its child along dir (world space)
function aimBone(b, child, dir) {
  if (!b || !child) return;
  const bp = b.getWorldPosition(new THREE.Vector3()), cur = child.getWorldPosition(new THREE.Vector3()).sub(bp).normalize();
  const rot = new THREE.Quaternion().setFromUnitVectors(cur, dir.clone().normalize());
  const bw = b.getWorldQuaternion(new THREE.Quaternion()), pw = b.parent.getWorldQuaternion(new THREE.Quaternion());
  b.quaternion.copy(pw.invert().multiply(rot.multiply(bw))); b.updateMatrixWorld(true);
}
// a seated soldier (hips at `hip`, in the vehicle's space)
function seatedSoldier(hip, thigh, shin, arms) {
  const s = fitModel('soldier', { height: 1.75, skinned: true }); if (!s) return null;
  s.updateMatrixWorld(true);
  const bone = re => { let b = null; s.traverse(o => { if (!b && o.isBone && re.test(o.name)) b = o; }); return b; };
  for (const [side, sx] of [['Left', 1], ['Right', -1]]) {
    const up = bone(new RegExp(side + 'UpLeg(_\\d+)?$')), leg = bone(new RegExp(side + 'Leg(_\\d+)?$')), foot = bone(new RegExp(side + 'Foot(_\\d+)?$'));
    if (thigh) { aimBone(up, leg, new THREE.Vector3(sx * thigh[0], thigh[1], thigh[2])); aimBone(leg, foot, new THREE.Vector3(sx * shin[0], shin[1], shin[2])); }
    else if (up) up.scale.setScalar(0.01);        // legs are down inside the sidecar: not drawn, so they can't poke through it
    if (arms) {                                   // arms: [upper arm, forearm] directions
      const arm = bone(new RegExp(side + 'Arm(_\\d+)?$')), fore = bone(new RegExp(side + 'ForeArm(_\\d+)?$')), hand = bone(new RegExp(side + 'Hand(_\\d+)?$'));
      aimBone(arm, fore, new THREE.Vector3(sx * arms[0][0], arms[0][1], arms[0][2]));
      aimBone(fore, hand, new THREE.Vector3(sx * arms[1][0], arms[1][1], arms[1][2]));
    }
  }
  s.position.set(hip[0], hip[1] - 0.93, hip[2]);
  return s;
}
// Li Auto L9: the scan has a single plain material; paint it by part
const L9_PART = (() => {
  const m = {}, set = (cls, ids) => { for (const i of ids) m['L9' + String(i).padStart(3, '0')] = cls; };
  set('wheel', [15, 16, 17, 18, 19, 20, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 56, 57, 76, 77, 108, 109]);
  set('glass', [2, 11, 6, 41, 8, 43, 63, 80, 66, 103, 52, 62]);
  set('trim', [3, 12, 93, 115, 96, 118, 82, 54, 55, 75, 102, 88, 71, 74]);
  set('light', [105]);
  return m;
})();
const l9Part = o => { const mm = /^(L9\d{3})/.exec(o.name) || /^(L9\d{3})/.exec(o.parent ? o.parent.name : ''); return (mm && L9_PART[mm[1]]) || 'body'; };
function l9Paint(root) {
  const M = {
    body: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .78, metalness: .15 }),
    wheel: new THREE.MeshStandardMaterial({ color: 0x1d1e1c, roughness: .85 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x1b2328, roughness: .12, metalness: .55 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x151615, roughness: .6, metalness: .3 }),
    light: new THREE.MeshStandardMaterial({ color: 0xd8d4b8, emissive: 0x302a18, roughness: .3 }),
  };
  M.body.userData.camo = true;
  for (const k in M) M[k].side = THREE.DoubleSide;
  root.traverse(o => { if (o.isMesh) o.material = M[l9Part(o)]; });
}
// woodland camouflage painted in the shader from the model's own coordinates (no texture needed)
function camo(m) {
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamo;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamo = (modelMatrix * vec4(position, 1.0)).xyz - (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vCamo;
float cHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float cNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(cHash(i), cHash(i + vec3(1,0,0)), f.x), mix(cHash(i + vec3(0,1,0)), cHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(cHash(i + vec3(0,0,1)), cHash(i + vec3(1,0,1)), f.x), mix(cHash(i + vec3(0,1,1)), cHash(i + vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{ vec3 q = vCamo * 1.1; float n = cNoise(q) * 0.6 + cNoise(q * 2.3 + 7.1) * 0.4; float n2 = cNoise(q * 1.7 + 19.3);
  vec3 c = vec3(0.30, 0.33, 0.20);                                  // olive drab
  c = mix(c, vec3(0.20, 0.17, 0.11), smoothstep(0.52, 0.56, n));     // brown
  c = mix(c, vec3(0.07, 0.08, 0.06), smoothstep(0.63, 0.67, n2));    // black
  c = mix(c, vec3(0.42, 0.40, 0.28), smoothstep(0.66, 0.70, 1.0 - n) * 0.8);   // khaki
  diffuseColor.rgb *= c * 1.6; }`);
  };
  surf(m, 3); { const f = m.onBeforeCompile; m.onBeforeCompile = sh => { f(sh); gfxHook(sh, m.userData); }; }
  m.customProgramCacheKey = () => 'camo1' + gfxKey(m);
}
function prepModels() {
  for (const n of ['l9', 'l9_lo']) if (MODELS[n]) l9Paint(MODELS[n]);
  // the motorcycle scan has no colours: army paint
  for (const n of ['moto', 'moto_lo']) if (MODELS[n]) MODELS[n].traverse(o => { if (o.isMesh) { o.material.color.set(0x5d6642); o.material.roughness = 0.62; o.material.metalness = 0.3; } });
  // gunner: Mixamo T-pose → arms forward onto the machine gun's grips
  const sol = MODELS.soldier;
  if (sol) {
    sol.updateMatrixWorld(true);
    const bone = re => { let b = null; sol.traverse(o => { if (!b && o.isBone && re.test(o.name)) b = o; }); return b; };
    const aim = (b, child, dir) => {
      if (!b || !child) return;
      const bp = b.getWorldPosition(new THREE.Vector3()), cur = child.getWorldPosition(new THREE.Vector3()).sub(bp).normalize();
      const rot = new THREE.Quaternion().setFromUnitVectors(cur, dir.clone().normalize());
      const bw = b.getWorldQuaternion(new THREE.Quaternion()), pw = b.parent.getWorldQuaternion(new THREE.Quaternion());
      b.quaternion.copy(pw.invert().multiply(rot.multiply(bw))); b.updateMatrixWorld(true);
    };
    for (const [side, sx] of [['Left', 1], ['Right', -1]]) {
      const arm = bone(new RegExp(side + 'Arm(_\\d+)?$')), fore = bone(new RegExp(side + 'ForeArm(_\\d+)?$')), hand = bone(new RegExp(side + 'Hand(_\\d+)?$'));
      aim(arm, fore, new THREE.Vector3(sx * 0.3, -0.75, 0.6));
      aim(fore, hand, new THREE.Vector3(-sx * 0.3, 0.12, 1));
    }
    const head = bone(/Head(_\d+)?$/); if (head) { head.rotation.x += 0.15; head.updateMatrixWorld(true); }
  }
  prepTrees();
  prepTowns();
}

// ── moving tank tracks ──
// the tracks are chains of separate links; a vertex shader slides every link along the loop around the wheels.
// Per vertex we store where it sits along the loop (s) and how far outside the loop's line it is (d).
const TRK_K = 128;
function trackRig(mesh) {
  const geo = mesh.geometry;
  if (!geo.userData.trk) {
    // which geometry axes are the tank's forward and up
    const e = mesh.matrixWorld.elements, col = i => [e[i * 4], e[i * 4 + 1], e[i * 4 + 2]];
    const cols = [col(0), col(1), col(2)];
    const axU = [0, 1, 2].reduce((a, b) => Math.abs(cols[b][1]) > Math.abs(cols[a][1]) ? b : a, 0);
    const axF = [0, 1, 2].filter(i => i !== axU).reduce((a, b) => Math.abs(cols[b][2]) > Math.abs(cols[a][2]) ? b : a);
    const pos = geo.attributes.position, n = pos.count, comp = ['getX', 'getY', 'getZ'];
    const P = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { P[i * 2] = pos[comp[axF]](i); P[i * 2 + 1] = pos[comp[axU]](i); }
    // convex hull of the side profile (monotone chain), counter-clockwise
    const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => P[a * 2] - P[b * 2] || P[a * 2 + 1] - P[b * 2 + 1]);
    const cross = (o, a, b) => (P[a * 2] - P[o * 2]) * (P[b * 2 + 1] - P[o * 2 + 1]) - (P[a * 2 + 1] - P[o * 2 + 1]) * (P[b * 2] - P[o * 2]);
    const lo = [], up = [];
    for (const i of idx) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], i) <= 0) lo.pop(); lo.push(i); }
    for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], i) <= 0) up.pop(); up.push(i); }
    const hull = lo.slice(0, -1).concat(up.slice(0, -1)).map(i => [P[i * 2], P[i * 2 + 1]]);
    // resample the loop evenly by length
    const segL = hull.map((p, i) => { const q = hull[(i + 1) % hull.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
    const L = segL.reduce((a, b) => a + b, 0);
    const path = new Float32Array(TRK_K * 2);
    for (let k = 0, j = 0, acc = 0; k < TRK_K; k++) {
      const want = k / TRK_K * L;
      while (acc + segL[j] < want) { acc += segL[j]; j = (j + 1) % hull.length; }
      const t = (want - acc) / (segL[j] || 1), p = hull[j], q = hull[(j + 1) % hull.length];
      path[k * 2] = p[0] + (q[0] - p[0]) * t; path[k * 2 + 1] = p[1] + (q[1] - p[1]) * t;
    }
    // each vertex: nearest point on the loop → (s, d)
    const trk = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const x = P[i * 2], y = P[i * 2 + 1]; let best = 1e18, bs = 0, bd = 0;
      for (let k = 0; k < TRK_K; k++) {
        const ax = path[k * 2], ay = path[k * 2 + 1], bx = path[((k + 1) % TRK_K) * 2], by = path[((k + 1) % TRK_K) * 2 + 1];
        const dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy || 1e-9;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / ll));
        const px = ax + dx * u, py = ay + dy * u, dd = (x - px) ** 2 + (y - py) ** 2;
        if (dd < best) { best = dd; bs = (k + u) / TRK_K * L; const sl = Math.sqrt(ll); bd = ((x - px) * dy - (y - py) * dx) / sl; }
      }
      trk[i * 2] = bs; trk[i * 2 + 1] = bd;
    }
    geo.setAttribute('aTrk', new THREE.BufferAttribute(trk, 2));
    // which way to slide so the top run moves forward when the tank drives forward
    let top = 0; for (let k = 1; k < TRK_K; k++) if (path[k * 2 + 1] * Math.sign(cols[axU][1]) > path[top * 2 + 1] * Math.sign(cols[axU][1])) top = k;
    const tdir = path[((top + 1) % TRK_K) * 2] - path[top * 2];
    const unit = Math.hypot(...cols[axF]);                       // world metres per geometry unit along forward
    geo.userData.trk = { path, L, axF, axU, sign: Math.sign(tdir * cols[axF][2]) || 1, unit };
  }
  const T = geo.userData.trk, A = 'xyz';
  const uOff = { value: 0 };
  const mat = mesh.material.clone(); mat.userData = Object.assign({}, mesh.material.userData);
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTrkOff = uOff; sh.uniforms.uTrkLen = { value: T.L };
    sh.uniforms.uTrkP = { value: Array.from({ length: TRK_K }, (_, k) => new THREE.Vector2(T.path[k * 2], T.path[k * 2 + 1])) };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
attribute vec2 aTrk; uniform float uTrkOff; uniform float uTrkLen; uniform vec2 uTrkP[${TRK_K}];`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{ float s = mod(aTrk.x + uTrkOff, uTrkLen); float f = s / uTrkLen * ${TRK_K}.0;
  int i0 = int(floor(f)); if (i0 >= ${TRK_K}) i0 = 0; int i1 = i0 + 1; if (i1 >= ${TRK_K}) i1 = 0;
  vec2 p0 = uTrkP[i0], p1 = uTrkP[i1]; vec2 tt = p1 - p0; float tl = length(tt); tt = tl > 1e-6 ? tt / tl : vec2(1.0, 0.0);
  vec2 q = mix(p0, p1, fract(f)) + vec2(tt.y, -tt.x) * aTrk.y;
  transformed.${A[T.axF]} = q.x; transformed.${A[T.axU]} = q.y; }`);
  };
  { const f = mat.onBeforeCompile; mat.onBeforeCompile = sh => { f(sh); gfxHook(sh, mat.userData); }; }
  mat.customProgramCacheKey = () => 'trk' + T.L.toFixed(4) + gfxKey(mat);
  mesh.material = mat;
  return { mesh, mat, uOff, k: T.sign / T.unit, L: T.L };
}

// ── per-type fitting ──
function dressVis(type, vis, color) {
  if (!modelsDone || vis.model) return;
  let key = vis.skin && DRESS[vis.skin] && MODELS[vis.skin] ? vis.skin : type;
  if (MAP_ID === 'mars' && !vis.skin && type === 'plane' && MODELS.sdrone) key = 'splane';       // Mars: spaceships and space drones
  if (MAP_ID === 'mars' && type === 'drone' && MODELS.sship) key = 'sdrone';
  const name = { tank: 'tank', plane: 'jet', ship: 'ship', jeep: 'jeep', icbm: 'topol', drone: 'drone', gunner: 'soldier', soldier: 'soldier', moto: 'moto', l9: 'l9', harley: 'harley', b2: 'b2', heli: 'heli', uav: 'uav', kv2: 'kv2', splane: 'sdrone', sdrone: 'sship' }[key];
  if (!MODELS[name]) return;
  atOrigin(vis.g, () => { DRESS[key](vis, color); if (MAP_ID === 'mars') marsHelmets(vis); bakeLo(vis); });
  vis.model = true;
  vis.g._sig = NaN;                       // new parts: place them on the next frame
}
// control surfaces follow what the plane is doing (its turn rates), so they move for every jet: yours, other players', bots'.
// Ailerons deflect opposite ways to roll, the tailplanes pitch, the rudders yaw; flaps are down for take-off and landing.
function animSurfaces(v, dt) {
  const S = v.vis.surf, st = S._st || (S._st = { p: v.p, r: v.r, h: v.h, pr: 0, rr: 0, yr: 0 }), d = Math.max(1e-3, Math.min(0.1, dt || 0.016));
  const k = 1 - Math.exp(-d * 6), w = a => Math.atan2(Math.sin(a), Math.cos(a));
  st.pr += ((w(v.p - st.p) / d) - st.pr) * k; st.rr += ((w(v.r - st.r) / d) - st.rr) * k; st.yr += ((w(v.h - st.h) / d) - st.yr) * k;
  st.p = v.p; st.r = v.r; st.h = v.h;
  const cl = (x, m) => Math.max(-m, Math.min(m, x)), on = v.alive && !v.dead;
  const spd = Math.abs(v.speed || 0), slow = v.air ? cl((95 - spd) / 35, 1) : spd > 2 ? 1 : 0.15;
  // (a positive angle lifts a trailing edge, or swings a rudder's to the plane's right; the model's x<0 wing is the right one)
  const pitch = on ? cl(st.pr * 0.9, 0.35) : 0, roll = on ? cl(st.rr * 0.7, 0.4) : 0, yaw = on ? cl(st.yr * 1.2, 0.3) : 0;
  const flap = on ? Math.max(0, slow) * 0.5 : 0;
  let target = { aL: roll - flap * 0.25, aR: -roll - flap * 0.25, fL: -flap, fR: -flap, sL: pitch + roll * 0.3, sR: pitch - roll * 0.3, rL: -yaw, rR: -yaw };
  if (v.vis.surfKind === 'b2') {
    // elevons: pitch together, roll against each other (the axis points to +x on both wings, so a positive angle lifts
    // the trailing edge); the split drag rudder on the side the plane turns to opens up and down, and both open a
    // little as air brakes when the bomber rolls on the ground
    const brake = on && !v.air && spd > 3 ? 0.35 : 0, oL = Math.max(0, yaw) * 1.4 + brake, oR = Math.max(0, -yaw) * 1.4 + brake;
    const eL = pitch * 0.8 - roll, eR = pitch * 0.8 + roll;
    target = { mL: eL, iL: eL * 0.9, nL: eL * 0.7, mR: eR, iR: eR * 0.9, nR: eR * 0.7,
      oLt: eL + oL, oLb: eL - oL, oRt: eR + oR, oRb: eR - oR };
  }
  const kk = 1 - Math.exp(-d * 9);
  for (const key in target) { const s = S[key]; if (!s) continue; s.a += (target[key] - s.a) * kk; s.pv.quaternion.setFromAxisAngle(s.axis, s.a); }
}
// a jet afterburner: layer 0 the long outer plume, 1 the bright core with shock diamonds, 2 the glowing nozzle disc.
// Colour runs white-hot at the nozzle → orange → pink-violet and fades out; the edges are soft, and it flickers.
function afterburnerMat(U, layer) {
  const plume = layer === 1 ? `
        vec3 c = mix(vec3(1.0, 0.97, 0.9), vec3(1.0, 0.62, 0.22), smoothstep(0.1, 0.7, t));
        float dia = 0.6 + 0.4 * smoothstep(0.3, 1.0, sin(t * 3.14159 * 6.0 - 1.2)) * min(p, 1.0);   // shock diamonds
        float a = (1.0 - smoothstep(0.35, 1.0, t)) * edge * dia;` : `
        vec3 c = mix(vec3(1.0, 0.7, 0.3), vec3(1.0, 0.35, 0.15), smoothstep(0.0, 0.4, t));
        c = mix(c, vec3(0.85, 0.25, 0.55), smoothstep(0.35, 0.85, t));
        float a = (1.0 - smoothstep(0.15, 1.0, t)) * edge * 0.75;`;
  const body = layer === 2 ? `
        float r = length(vUv - 0.5) * 2.0;
        vec3 c = mix(vec3(1.0, 0.95, 0.85), vec3(1.0, 0.45, 0.1), smoothstep(0.2, 1.0, r));
        gl_FragColor = vec4(c * (0.6 + p * 0.9), (1.0 - smoothstep(0.75, 1.0, r)) * (0.35 + p * 0.65));` : `
        float t = vUv.y;                                                   // 0 at the nozzle, 1 at the tip
        float edge = pow(vFace, ${layer ? '1.2' : '2.0'});                 // soft silhouette
        float fl = 0.85 + 0.15 * sin(t * 23.0 - time * 47.0) * sin(time * 31.0 + t * 7.0);   // flicker
        ${plume}
        gl_FragColor = vec4(c * fl * (${layer ? '0.4 + p * 0.45' : '0.35 + p * 0.5'}), a * fl * (0.25 + p * 0.6));`;
  return new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv; varying float vFace;
      void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 n = normalize(normalMatrix * normal); vFace = abs(dot(n, normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float power, time; varying vec2 vUv; varying float vFace;
      void main() { float p = clamp(power, 0.0, 1.3);${body}
      }`,
  });
}
const DRESS = {
  tank(v, col) {
    const g = v.g; hideProc(g);
    const S = 0.85, model = MODELS.tank.clone(true);
    model.scale.setScalar(S); model.position.set(0, 0.27 * S, 0.35);
    g.add(model); v.mats = ownMats(model, col, 0.42);
    g.updateMatrixWorld(true);
    const nodes = re => { const out = []; model.traverse(o => { if (re.test(o.name) && !o.isMesh) out.push(o); }); return out; };
    const wpos = n => n.getWorldPosition(new THREE.Vector3());
    const turretNode = nodes(/^Turret_low/)[0], mantle = nodes(/^Mantle/)[0], cannon = nodes(/^Cannon_low/)[0];
    const turret = pivotAt(g, wpos(turretNode), turretNode, ...nodes(/^Hatch/));
    const gun = pivotAt(turret, wpos(mantle), mantle);
    _mb.setFromObject(cannon);
    const tip = new THREE.Object3D(); gun.add(tip);
    tip.position.copy(gun.worldToLocal(new THREE.Vector3((_mb.min.x + _mb.max.x) / 2, (_mb.min.y + _mb.max.y) / 2, _mb.max.z)));
    const wheels = [];
    for (const w of nodes(/^(Roadwheel|Sprocket|Upper_?Wheel)/)) {
      _mb.setFromObject(w);
      const p = pivotAt(g, _mb.getCenter(new THREE.Vector3()), w);
      p.userData.r = Math.max(0.15, (_mb.max.y - _mb.min.y) / 2); wheels.push(p);
    }
    // tracks: every track mesh gets its own sliding-link material
    const trackMeshes = []; for (const tn of nodes(/^(Track_low|Link_low)/)) tn.traverse(o => { if (o.isMesh) trackMeshes.push(o); });
    const trk = [];
    for (const m of trackMeshes) { try { const r = trackRig(m); r.side = Math.sign(new THREE.Box3().setFromObject(m).getCenter(_mv).x) || 0; r.mat.userData.base = r.mat.userData.base || r.mat.color.clone(); v.mats.push(r.mat); trk.push(r); m.userData.keep = true; } catch (e) { console.warn('track rig', e); } }
    Object.assign(v, { turret, gun, tip, barrel: cannon, wheels, tracks: [], trk });
    mergeStatic(model);
    if (MODELS.tank_lo) { const lo = MODELS.tank_lo.clone(true); lo.scale.setScalar(S); lo.position.copy(model.position); lo.visible = false; addLod(v, g, [model, turret, ...wheels], lo, col, 0.42, [gun, turret]); }
  },
  kv2(v, col) {
    // KV-2 (1940): hull, tracks and wheels fixed; the tall box turret with its 152 mm howitzer turns; the barrel lifts
    const g = v.g; hideProc(g);
    const holder = fitModel('kv2', { len: 6.95, y: -0.05 }); g.add(holder); g.updateMatrixWorld(true);
    v.mats = ownMats(holder, col, 0.3); for (const m of v.mats) { m.metalness = 0.12; m.roughness = 0.8; if (m.color) m.color.multiplyScalar(2.3); }
    const tNode = holder.getObjectByName('turret'), tMesh = []; tNode.traverse(o => { if (o.isMesh) tMesh.push(o); });
    // the turret's ring: the middle of its lowest vertices
    const P = new THREE.Vector3(), all = [];
    for (const m of tMesh) { const p = m.geometry.attributes.position; m.updateMatrixWorld(true); for (let i = 0; i < p.count; i += 3) all.push(P.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).clone()); }
    let y0 = Infinity, zMax = -Infinity, y1 = -Infinity; for (const q of all) { y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); zMax = Math.max(zMax, q.z); }
    const base = all.filter(q => q.y < y0 + (y1 - y0) * 0.06), ring = new THREE.Vector3();
    for (const q of base) ring.add(q); ring.multiplyScalar(1 / Math.max(1, base.length)); ring.y = y0;
    const turret = pivotAt(g, ring, tNode);
    // the howitzer barrel: what sticks out ahead of the turret's front face
    const zCut = zMax - 1.25, gunParts = [];
    for (const m of tMesh) { const parts = splitMesh(m, p => p.z > zCut ? 'gun' : 'body'); if (parts.gun) gunParts.push(parts.gun); }
    const gb = new THREE.Box3(); for (const p of gunParts) gb.expandByObject(p);
    const gun = pivotAt(turret, new THREE.Vector3(0, gb.isEmpty() ? ring.y + 1.2 : (gb.min.y + gb.max.y) / 2, zCut), ...gunParts);
    const tip = new THREE.Object3D(); gun.add(tip);
    tip.position.copy(gun.worldToLocal(new THREE.Vector3(0, gb.isEmpty() ? ring.y + 1.2 : (gb.min.y + gb.max.y) / 2, zMax + 0.2)));
    // tracks: the model's own links, gathered into one loop per side; each loop slides its links round (like the other tanks)
    const tracksNode = holder.getObjectByName('tracks'), tm = []; tracksNode.traverse(o => { if (o.isMesh) tm.push(o); });
    const sides = { L: [], R: [] }; let tmat = null;
    for (const m of tm) { tmat = tmat || m.material; for (const [k2, part] of Object.entries(splitMesh(m, p => p.x > 0 ? 'L' : 'R'))) sides[k2].push(part); }
    const trk = [];
    for (const [sd, parts] of Object.entries(sides)) {
      if (!parts.length) continue;
      const geos = parts.map(p => { p.updateMatrixWorld(true); const g2 = floatGeo(p.geometry); g2.applyMatrix4(p.matrixWorld); for (const k2 of Object.keys(g2.attributes)) if (!['position', 'normal', 'uv'].includes(k2)) g2.deleteAttribute(k2); if (!g2.index) g2.setIndex(Array.from({ length: g2.attributes.position.count }, (_, i) => i)); return g2; });
      const loop = new THREE.Mesh(mergeGeometries(geos), parts[0].material); loop.castShadow = loop.receiveShadow = true;
      for (const p of parts) p.parent.remove(p);
      g.add(loop); g.updateMatrixWorld(true);
      try { const r = trackRig(loop); r.side = sd === 'L' ? 1 : -1; r.mat.userData.base = r.mat.userData.base || r.mat.color.clone(); v.mats.push(r.mat); trk.push(r); loop.userData.keep = true; } catch (e) { console.warn('kv2 track', e); }
    }
    // road wheels, return rollers, sprocket and idler: cut apart and each hung on its own axle
    const wheelsNode = holder.getObjectByName('wheels'), wm = []; wheelsNode.traverse(o => { if (o.isMesh) wm.push(o); });
    // the mesh's own connected pieces (tyre, hub, bolts...); pieces sharing a centre make one wheel
    const pieces = [], triKey = new Map(), ck = p => Math.round(p.x * 1e4) + ',' + Math.round(p.y * 1e4) + ',' + Math.round(p.z * 1e4);
    for (const m of wm) {
      m.updateMatrixWorld(true);
      const ps = m.geometry.attributes.position, ix = m.geometry.index, n = ix ? ix.count : ps.count, gi = j => ix ? ix.getX(j) : j;
      const par = new Int32Array(ps.count); for (let i = 0; i < ps.count; i++) par[i] = i;
      const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; }, uni = (a, b2) => { a = find(a); b2 = find(b2); if (a !== b2) par[a] = b2; };
      const weld = new Map(); for (let i = 0; i < ps.count; i++) { const k2 = Math.round(ps.getX(i) * 2e4) + ',' + Math.round(ps.getY(i) * 2e4) + ',' + Math.round(ps.getZ(i) * 2e4); const w0 = weld.get(k2); if (w0 == null) weld.set(k2, i); else uni(i, w0); }
      for (let i = 0; i < n; i += 3) { uni(gi(i), gi(i + 1)); uni(gi(i), gi(i + 2)); }
      const bb = new Map(), P = new THREE.Vector3();
      for (let i = 0; i < ps.count; i++) { const r0 = find(i); let b = bb.get(r0); if (!b) bb.set(r0, b = new THREE.Box3()); b.expandByPoint(P.fromBufferAttribute(ps, i).applyMatrix4(m.matrixWorld)); }
      const local = new Map(); for (const [r0, b] of bb) { const pc = { b, c: b.getCenter(new THREE.Vector3()), tris: [] }; local.set(r0, pc); pieces.push(pc); }
      const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
      for (let i = 0; i < n; i += 3) { A.fromBufferAttribute(ps, gi(i)); B.fromBufferAttribute(ps, gi(i + 1)); C.fromBufferAttribute(ps, gi(i + 2)); const cen = A.add(B).add(C).multiplyScalar(1 / 3).applyMatrix4(m.matrixWorld); local.get(find(gi(i))).tris.push(ck(cen)); }
    }
    const groups = [];
    for (const p of pieces.sort((a, b2) => (b2.b.max.y - b2.b.min.y) - (a.b.max.y - a.b.min.y))) {
      const sz = p.b.getSize(new THREE.Vector3()), fixed = sz.z > 1.2;            // a piece across several wheels stays put
      let gr = fixed ? null : groups.find(q => !q.fixed && Math.sign(q.c.x) === Math.sign(p.c.x) && Math.hypot(q.c.y - p.c.y, q.c.z - p.c.z) < 0.22);
      if (!gr) groups.push(gr = { c: p.c.clone(), fixed, id: groups.length });
      for (const t of p.tris) triKey.set(t, gr.id);
    }
    const byGroup = {};
    for (const m of wm) for (const [k2, part] of Object.entries(splitMesh(m, cen => { const q = triKey.get(ck(cen)); return q == null ? 'f' : q; }))) (byGroup[k2] = byGroup[k2] || []).push(part);
    const wheels = [];
    for (const [k2, list] of Object.entries(byGroup)) {
      const gr = groups[+k2], bb = boxOf(list), sz = bb.getSize(new THREE.Vector3());
      if (k2 === 'f' || !gr || gr.fixed || sz.y < 0.25) continue;                 // bits and pieces stay on the hull
      const p = pivotAt(g, new THREE.Vector3(bb.getCenter(_mv).x, gr.c.y, gr.c.z), ...list); p.userData.r = Math.max(0.15, sz.y / 2); wheels.push(p);
    }
    Object.assign(v, { turret, gun, tip, barrel: gunParts[0] || null, wheels, tracks: [], trk });
    mergeStatic(holder);
  },
  plane(v, col) {
    const g = v.g;
    hideProc(g, [v.flame, v.core]);
    const holder = fitModel('jet', { len: 19, rotY: Math.PI, y: -1.9 }), lo = fitLike(holder, 'jet_lo');
    g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.3);
    // canopy: the model has it open; hinge it shut at its rear edge
    const can = meshesNamed(holder, /^K_canopy/);
    if (can.length) {
      const b = boxOf(can);
      const hinge = pivotAt(g, new THREE.Vector3((b.min.x + b.max.x) / 2, b.min.y + (b.max.y - b.min.y) * 0.25, b.min.z), ...can);
      // the canopy frame rods are part of the body mesh: take the body triangles up inside the open canopy along
      const ylim = b.min.y + (b.max.y - b.min.y) * 0.45, body0 = []; holder.traverse(o => { if (o.isMesh && !/^K_/.test(o.name)) body0.push(o); });
      for (const m of body0) { const parts = splitMesh(m, p => p.y > ylim && b.containsPoint(p) ? 'frame' : 'body'); if (parts.frame) hinge.attach(parts.frame); }
      v.canopy = hinge;
    }
    // landing gear: the triangles of the body that hang below the belly; retracted in the air
    const body = []; holder.traverse(o => { if (o.isMesh && !/^K_/.test(o.name)) body.push(o); });
    const gearParts = [];
    for (const m of body) { const parts = splitMesh(m, p => p.y < -0.65 ? 'gear' : 'body'); if (parts.gear) gearParts.push(parts.gear); }
    const gear = new THREE.Group(); g.add(gear); for (const p of gearParts) gear.attach(p);
    v.gear = gear;
    // control surfaces, cut out of the body mesh (measured on the model, which sits a little skewed: the right side is
    // ~0.17 m further back): ailerons and flaps on the wings, the all-moving tailplanes, the rudders on the fins
    const zhL = y => -7.56 - (y - 0.8) * 0.25, zhR = y => -7.63 - (y - 0.8) * 0.264;
    const surfKey = (c, t) => {
      const zmax = Math.max(t[0].z, t[1].z, t[2].z);
      if (c.y > 0.25 && c.y < 0.8 && c.z > -6.1) {
        if (c.x > -6.2 && c.x < -3.99 && zmax <= -4.40) return 'aL';
        if (c.x >= -3.99 && c.x < -2.1 && zmax <= -4.39 && c.z > -5.45) return 'fL';
        if (c.x > 1.85 && c.x < 3.77 && zmax <= -4.53 && c.z > -5.6) return 'fR';
        if (c.x >= 3.77 && c.x < 5.95 && zmax <= -4.60) return 'aR';
      }
      if (c.y > 0 && c.y < 0.65 && c.z < -5.5) { if (c.x > -4.5 && c.x < -2.05) return 'sL'; if (c.x > 1.65 && c.x < 4.1) return 'sR'; }
      if (c.y > 0.75 && c.y < 2.3) {
        if (c.x > -2.12 && c.x < -1.7 && t.every(p => p.z <= zhL(p.y) + 0.04)) return 'rL';
        if (c.x > 1.3 && c.x < 1.75 && t.every(p => p.z <= zhR(p.y) + 0.04)) return 'rR';
      }
      return 'body';
    };
    const sParts = {}, body2 = []; holder.traverse(o => { if (o.isMesh && !/^K_/.test(o.name)) body2.push(o); });
    for (const m of body2) { const parts = splitMesh(m, surfKey); for (const k in parts) if (k !== 'body') (sParts[k] = sParts[k] || []).push(parts[k]); }
    const rAx = new THREE.Vector3(0, 1.4, -0.35).normalize();
    const SURF = { aL: [-5.1, 0.5, -4.44, 'x'], fL: [-3.05, 0.45, -4.42, 'x'], fR: [2.8, 0.45, -4.57, 'x'], aR: [4.85, 0.5, -4.63, 'x'],
      sL: [-3.0, 0.3, -7.15, 'x'], sR: [2.6, 0.3, -7.32, 'x'], rL: [-1.9, 1.5, zhL(1.5), 'r'], rR: [1.52, 1.5, zhR(1.5), 'r'] };
    v.surf = {};
    for (const [k, [x, y, z, ax]] of Object.entries(SURF)) if (sParts[k]) v.surf[k] = { pv: pivotAt(g, new THREE.Vector3(x, y, z), ...sParts[k]), axis: ax === 'x' ? new THREE.Vector3(1, 0, 0) : rAx, a: 0 };
    // twin afterburners at the two nozzles
    // the nozzle rings (measured on the model): centres x -0.855 and +0.45, y 0.25, inner radius ~0.4, exit at z -8.3
    const nz = -8.15, ny = 0.25;
    // (the second flame is a child of the first, so stretching the first along its axis stretches both;
    //  the plume's base is its origin, so the flame grows out of the nozzle instead of floating behind it)
    v.flameU = { power: { value: 0 }, time: { value: 0 } };
    for (const [key, len, r, layer] of [['flame', 5, 0.4, 0], ['core', 2.6, 0.28, 1]]) {
      const m = v[key]; m.geometry = new THREE.CylinderGeometry(r * 0.25, r, len, 20, 12, true).translate(0, len / 2, 0); m.position.set(-0.86, ny, nz); m.visible = true;
      m.material = afterburnerMat(v.flameU, layer); m.renderOrder = 5 + layer;
      const twin = new THREE.Mesh(m.geometry, m.material); twin.position.set(1.305, 0, 0); twin.renderOrder = m.renderOrder; m.add(twin);
    }
    // the white-hot inside of each nozzle
    const glowM = afterburnerMat(v.flameU, 2), glowG = new THREE.CircleGeometry(0.4, 24).rotateX(Math.PI / 2);
    for (const x of [0, 1.305]) { const d = new THREE.Mesh(glowG, glowM); d.position.set(x, -0.02, 0); d.renderOrder = 4; v.flame.add(d); }
    // weapons on the model are always shown; the procedural ones stay hidden
    v.bombs.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
    v.missiles.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
    for (const [i, gun] of v.guns.entries()) gun.position.set(i ? -0.9 : 0.9, -0.1, 6.2);
    mergeStatic(holder); mergeStatic(gear);
    const surfPv = Object.values(v.surf).map(s => s.pv);
    surfPv.forEach(p => mergeStatic(p));
    addLod(v, g, [holder, v.canopy, ...surfPv].filter(Boolean), lo, col, 0.3, surfPv);
  },
  ship(v, col) {
    const g = v.g; hideProc(g);
    const holder = fitModel('ship', { len: 48, keepY: true }), lo = fitLike(holder, 'ship_lo');
    g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.22);
    const order = [/^K_HP_JGM_1__/, /^K_HP_JGM_2__/, /^K_HP_JGM_5__/];
    order.forEach((re, i) => {
      const parts = meshesNamed(holder, re); if (!parts.length) return;
      const b = boxOf(parts), mean = new THREE.Vector3(); let cnt = 0;
      for (const m of parts) { const pa = m.geometry.attributes.position; for (let k = 0; k < pa.count; k++) { mean.add(_mv.fromBufferAttribute(pa, k).applyMatrix4(m.matrixWorld)); cnt++; } }
      mean.multiplyScalar(1 / cnt);
      const cz = (b.min.z + b.max.z) / 2, dir = cz >= mean.z ? 1 : -1;       // barrels stick out on the far side of the gun house
      const endZ = dir > 0 ? b.max.z : b.min.z;
      const T = TURRETS[i], t = v.turrets[i];
      T.z = mean.z; T.y = b.min.y; T.rest = dir > 0 ? 0 : Math.PI;
      t.g.position.set(mean.x, b.min.y, mean.z); t.g.rotation.set(0, T.rest, 0); g.updateMatrixWorld(true);
      for (const m of parts) t.g.attach(m);
      const by = b.min.y + (b.max.y - b.min.y) * 0.45;
      t.gun.position.copy(t.g.worldToLocal(new THREE.Vector3(mean.x, by, mean.z))); t.gun.updateMatrixWorld(true);
      t.tips.forEach((tp, j) => tp.position.copy(t.gun.worldToLocal(new THREE.Vector3(mean.x + (j ? 0.35 : -0.35), by, endZ))));
    });
    v.funnelTop.position.set(0, 9.5, -2);
    mergeStatic(holder);
    addLod(v, g, [holder, ...v.turrets.map(t => t.g)], lo, col, 0.22, [...v.turrets.map(t => t.gun), ...v.turrets.map(t => t.g)]);
  },
  jeep(v, col) {
    const g = v.g; hideProc(g);
    const holder = fitModel('jeep', { len: 4.6 }), lo = fitLike(holder, 'jeep_lo');
    g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.5);
    // roof machine gun and its shield turn together
    const mg = meshesNamed(holder, /^K_Machine_Gun/);
    if (mg.length) {
      const mount = meshesNamed(holder, /^K_Machine_Gun_004/), shield = meshesNamed(holder, /^K_Machine_Gun_001/), barrel = meshesNamed(holder, /^K_Machine_Gun__/);
      const bm = boxOf(mount.length ? mount : mg), bs = boxOf(shield.length ? shield : mg);
      const at = new THREE.Vector3(0, bm.min.y, ((bm.min.z + bm.max.z) / 2 + (bs.min.z + bs.max.z) / 2) / 2);
      v.turret.position.copy(at); v.turret.rotation.set(0, 0, 0); v.gun.position.set(0, 0, 0); v.gun.rotation.set(0, 0, 0); g.updateMatrixWorld(true);
      for (const m of mg) v.gun.attach(m);
      const bb = boxOf(barrel.length ? barrel : mg);
      v.tip.position.copy(v.gun.worldToLocal(new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.max.y - 0.06, bb.max.z)));
    }
    // tyres: one mesh per material holds all four; split them by corner and spin each corner
    const tyres = meshesNamed(holder, /^K_Tire/), corners = {};
    for (const m of tyres) for (const [k, part] of Object.entries(splitMesh(m, p => (p.x < 0 ? 'L' : 'R') + (p.z < 0 ? 'B' : 'F')))) (corners[k] = corners[k] || []).push(part);
    v.wheels = Object.values(corners).map(list => pivotAt(g, boxOf(list).getCenter(new THREE.Vector3()), ...list));
    mergeStatic(holder); for (const w of v.wheels) mergeStatic(w); mergeStatic(v.gun);
    // front wheels steer: each sits in its own turning group
    v.steerers = v.wheels.filter(w => w.position.z > 0).map(w => { const sg = new THREE.Group(); sg.position.copy(w.position); g.add(sg); sg.add(w); w.position.set(0, 0, 0); return sg; });
    addLod(v, g, [holder, v.turret, ...v.wheels], lo, col, 0.5, mg.length ? [v.gun, v.turret] : []);
  },
  // Li Auto L9 in army paint with the jeep's roof machine gun
  l9(v, col) {
    const g = v.g; hideProc(g);
    const holder = fitModel('l9', { len: 5.2, rotY: Math.PI / 2 }), lo = fitLike(holder, 'l9_lo');
    g.add(holder); g.updateMatrixWorld(true);
    v.mats = ownMats(holder, col, 0.25);
    for (const m of v.mats) if (m.userData.camo) camo(m);
    // wheels: split by corner, spin each, front ones steer
    const wheels = []; holder.traverse(o => { if (o.isMesh && l9Part(o) === 'wheel') wheels.push(o); });
    const corners = {};
    for (const m of wheels) for (const [k, part] of Object.entries(splitMesh(m, p => (p.x < 0 ? 'L' : 'R') + (p.z < 0 ? 'B' : 'F')))) (corners[k] = corners[k] || []).push(part);
    v.wheels = Object.values(corners).map(list => pivotAt(g, boxOf(list).getCenter(new THREE.Vector3()), ...list));
    v.steerers = v.wheels.filter(w => w.position.z > 0).map(w => { const sg = new THREE.Group(); sg.position.copy(w.position); g.add(sg); sg.add(w); w.position.set(0, 0, 0); return sg; });
    // roof machine gun taken from the jeep model
    const top = boxOf([holder]).max.y;
    v.turret.position.set(0, top - 0.06, -0.35); v.turret.rotation.set(0, 0, 0); v.gun.position.set(0, 0, 0); v.gun.rotation.set(0, 0, 0);
    if (MODELS.jeep) {
      const jh = fitModel('jeep', { len: 4.6 }); jh.updateMatrixWorld(true);
      const mg = meshesNamed(jh, /^K_Machine_Gun/);
      if (mg.length) {
        const mount = meshesNamed(jh, /^K_Machine_Gun_004/), shield = meshesNamed(jh, /^K_Machine_Gun_001/), barrel = meshesNamed(jh, /^K_Machine_Gun__/);
        const bm = boxOf(mount.length ? mount : mg), bs = boxOf(shield.length ? shield : mg);
        const at = new THREE.Vector3(0, bm.min.y, ((bm.min.z + bm.max.z) / 2 + (bs.min.z + bs.max.z) / 2) / 2);
        const bb = boxOf(barrel.length ? barrel : mg);
        const off = new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z);
        for (const m of mg) { const c = m.clone(); c.matrixAutoUpdate = true; new THREE.Matrix4().multiplyMatrices(off, m.matrixWorld).decompose(c.position, c.quaternion, c.scale); v.gun.add(c); }
        v.mats = v.mats.concat(ownMats(v.gun, col, 0.3));
        v.tip.position.set((bb.min.x + bb.max.x) / 2 - at.x, bb.max.y - 0.06 - at.y, bb.max.z - at.z);
        if (v.tip.parent !== v.gun) v.gun.add(v.tip);
      }
    }
    mergeStatic(holder); for (const w of v.wheels) mergeStatic(w);
    if (lo) { g.add(lo); v.mats = v.mats.concat(ownMats(lo, col, 0.25).map(m => { if (m.userData.camo) camo(m); return m; })); v.hiParts = [holder, ...v.wheels]; v.loParts = [lo]; v.lo = false; lo.visible = false; }
  },
  moto(v, col) {
    const g = v.g; hideProc(g, [v.turret]);
    const S = 1.2, OX = -0.10, OZ = -0.95;                       // model point (OX, ·, OZ) becomes the vehicle's origin; model -x is the front
    const mk = name => { const src = MODELS[name]; if (!src) return null; const m = src.clone(true); m.rotation.y = Math.PI / 2; m.scale.setScalar(S); m.position.set(-OZ * S, 0, OX * S); const h = new THREE.Group(); h.add(m); return h; };
    const holder = mk('moto'), lo = mk('moto_lo'); if (lo) lo.visible = false;
    g.add(holder); g.updateMatrixWorld(true);
    const paint = ownMats(holder, col, 0.3); v.mats = v.mats.concat(paint);
    const rubber = paint[0].clone(); rubber.userData = { real: true, base: new THREE.Color(0x191a19) }; rubber.color.copy(rubber.userData.base); rubber.roughness = 0.9; rubber.metalness = 0; v.mats.push(rubber);
    // cut the single mesh into body, front fork (+handlebars), and the three wheels
    const d2 = (p, cz, cy) => Math.hypot(p.z - cz, p.y - cy);
    const parts = { fw: [], fork: [], rw: [], sw: [] };
    const meshes = []; holder.traverse(o => { if (o.isMesh) meshes.push(o); });
    for (const m of meshes) {
      const sp = splitMesh(m, p => {
        if (p.x > 0.2) {
          if (Math.abs(p.x - 0.41) < 0.13 && d2(p, 0.90, 0.41) < 0.425) return 'fw';
          if (p.z > 0.5 || (p.y > 1.17 && p.z > 0.05)) return 'fork';
          if (Math.abs(p.x - 0.51) < 0.11 && d2(p, -0.90, 0.41) < 0.425) return 'rw';
        } else if (p.x > 0.02 && p.y > 1.17 && p.z > 0.05) return 'fork';
        else if (p.x < -0.72 && p.x > -0.97 && d2(p, -0.47, 0.43) < 0.42) return 'sw';
        return 'body';
      });
      for (const k in parts) if (sp[k]) { parts[k].push(sp[k]); if (k !== 'fork') sp[k].material = rubber; }
    }
    // steering: a raked axis through the steering head
    const rake = new THREE.Group(); rake.position.set(0.47, 1.14, 0.54); rake.rotation.x = -0.46; g.add(rake);
    const steer = new THREE.Group(); rake.add(steer); g.updateMatrixWorld(true);
    for (const m of parts.fork) steer.attach(m);
    const fw = pivotAt(steer, new THREE.Vector3(0.41, 0.41, 0.90), ...parts.fw);
    const rw = pivotAt(g, new THREE.Vector3(0.51, 0.41, -0.90), ...parts.rw);
    const sw = pivotAt(g, new THREE.Vector3(-0.84, 0.43, -0.47), ...parts.sw);
    v.steer = steer; v.wheels = [fw, rw, sw];
    // crew: the rider and the machine-gunner in the sidecar
    const crew = [seatedSoldier([0.49, 0.97, -0.42], [0.16, -0.12, 1], [0.02, -1, -0.05]), seatedSoldier([-0.23, 0.72, -0.17], null, null, [[-0.1, -0.55, 0.6], [-0.3, 0.15, 1]])].filter(Boolean);
    for (const c of crew) { g.add(c); v.mats = v.mats.concat(ownMats(c, col, 0.1)); }
    // the gunner turns with his machine gun, hands on the grips
    if (crew[1]) { g.updateMatrixWorld(true); v.turret.attach(crew[1]); }
    addLod(v, g, [holder, rake, rw, sw, ...crew], lo, col, 0.3);
  },
  icbm(v, col) {
    const g = v.g; hideProc(g);
    const holder = fitModel('topol', { len: 22 }), lo = fitLike(holder, 'topol_lo');
    g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.3);
    const full = boxOf([holder]), cut = full.min.y + (full.max.y - full.min.y) * 0.5;
    const meshes = []; holder.traverse(o => { if (o.isMesh) meshes.push(o); });
    const top = [];
    for (const m of meshes) { const p = splitMesh(m, c => c.y > cut && Math.abs(c.x) < 1.9 ? 'top' : 'low'); if (p.top) top.push(p.top); }
    if (top.length) {
      const b = boxOf(top);
      v.canister.position.set(0, b.min.y, b.min.z + 0.6); v.canister.rotation.set(0, 0, 0); g.updateMatrixWorld(true);
      for (const m of top) v.canister.attach(m);
      v.tip.position.copy(v.canister.worldToLocal(new THREE.Vector3(0, (b.min.y + b.max.y) / 2, b.max.z)));
    }
    v.wheels = [];
    const hiCan = new THREE.Group(); v.canister.add(hiCan); for (const m of [...v.canister.children]) if (m !== hiCan && m.isMesh) hiCan.attach(m);
    mergeStatic(holder); mergeStatic(hiCan);
    if (lo) {
      g.add(lo); lo.visible = true; g.updateMatrixWorld(true);
      const loCan = new THREE.Group(); v.canister.add(loCan);
      const lm = []; lo.traverse(o => { if (o.isMesh) lm.push(o); });
      for (const m of lm) { const p = splitMesh(m, c => c.y > cut && Math.abs(c.x) < 1.9 ? 'top' : 'low'); if (p.top) loCan.attach(p.top); }
      g.remove(lo);
      addLod(v, g, [holder, hiCan], lo, col, 0.3);
      v.mats = v.mats.concat(ownMats(loCan, col, 0.3));
      v.loParts.push(loCan); loCan.visible = false; lo.visible = false;
    }
  },
  drone(v, col) {
    const g = v.g; hideProc(g);
    const holder = fitModel('drone', { len: 1.3, centerY: true });
    holder.scale.divideScalar(g.scale.x);                     // the drone group itself is scaled
    g.add(holder); v.mats = ownMats(holder, col, 0.2);
    addLod(v, g, [holder], fitLike(holder, 'drone_lo'), col, 0.2);
    v.props = [];
  },
  soldier(v, col) {
    const s = fitModel('soldier', { height: 1.8, skinned: true });
    v.man.traverse(o => { if (o.isMesh) o.visible = false; });
    v.g.add(s);
    v.mats = v.mats.concat(ownMats(s, col, 0.12));
    // the AK between his hands (the model's muzzle points along -z)
    const rifle = new THREE.Group(); rifle.position.set(0.04, 1.34, 0.3); v.g.add(rifle);
    if (MODELS.ak) {
      const ak = fitModel('ak', { len: 0.88, rotY: Math.PI, centerY: true });
      rifle.add(ak); ownMats(ak, 0xffffff, 0);
    }
    v.rifle = rifle;
    v.tip.position.set(0.04, 1.37, 0.78); v.g.add(v.tip);
    // legs to swing while walking
    const bone = re => { let b = null; s.traverse(o => { if (!b && o.isBone && re.test(o.name)) b = o; }); return b; };
    v.legs = ['Left', 'Right'].map(sd => bone(new RegExp(sd + 'UpLeg(_\\d+)?$'))).filter(Boolean).map(b => ({ b, q0: b.quaternion.clone() }));
    v.knees = ['Left', 'Right'].map(sd => bone(new RegExp(sd + 'Leg(_\\d+)?$'))).filter(Boolean).map(b => ({ b, q0: b.quaternion.clone() }));
    const man = []; v.man.traverse(o => { if (o.isMesh) man.push(o); });
    v.hiParts = [s, rifle]; v.loParts = man; v.lo = false;
  },
  gunner(v, col) {
    if (!v.man) return;
    const s = fitModel('soldier', { height: 1.8, skinned: true });
    v.man.traverse(o => { if (o.isMesh) o.visible = false; });
    s.position.copy(v.man.position); s.position.z -= 0.1;
    v.man.parent.add(s);
    v.mats = v.mats.concat(ownMats(s, col, 0.12));
    const man = []; v.man.traverse(o => { if (o.isMesh) man.push(o); });
    v.hiParts = [s]; v.loParts = man; v.lo = false;
  },
};
// ═══════════ HARLEY: an original biker (the game's own soldier, re-dressed) with a pump shotgun ═══════════
// the bike: front towards +z, origin on the ground under its middle
const HARLEY = {
  S: 2.05,                                   // the scan is 1.14 m long; a Fatboy is about 2.35 m
  FW: [0.84, 0.335], RW: [-0.82, 0.335], WR: 0.362,     // wheel centres (z, y) once scaled and fitted
  HIP: [0, 0.86, -0.3],
  GRIP_L: [0.36, 1.17, 0.18],
  ARC: 1.9,                                  // how far round (each side) he can swing the shotgun
  N: 11,                                     // arm poses sampled across that arc
  SPIN: 0.72, RELOAD: 1.05,                  // spin-cock time, then a beat to aim again
};
// which wheel a triangle belongs to: every corner inside the tyre's circle and between its sidewalls
// (fenders, the exhaust, belt and swingarm pass close to the wheels but stick out of that disc)
function harleyWheelOf(c, tri) {
  for (const [k, W, half] of [['fw', HARLEY.FW, 0.085], ['rw', HARLEY.RW, 0.115]]) {
    if (tri.every(p => Math.abs(p.x) < half && Math.hypot(p.z - W[0], p.y - W[1]) < HARLEY.WR)) return k;
  }
  return 'body';
}
// split a skinned mesh by its bones: triangles carried by the neck/head stay as they are, the rest get the suit
function harleySuit(mesh, suit) {
  const geo = mesh.geometry, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, idx = geo.index; if (!si || !sw) return;
  const bones = mesh.skeleton.bones, top = new Set();
  bones.forEach((b, i) => { for (let p = b; p; p = p.parent) if (/(Neck|Head)(_\d+)?$/.test(p.name)) { top.add(i); break; } });
  const headW = vi => { let w = 0; for (let c = 0; c < 4; c++) if (top.has(si.getComponent(vi, c))) w += sw.getComponent(vi, c); return w; };
  const n = idx ? idx.count : geo.attributes.position.count, gi = i => idx ? idx.getX(i) : i;
  const body = [], head = [];
  for (let i = 0; i < n; i += 3) { const t = [gi(i), gi(i + 1), gi(i + 2)]; (t.reduce((a, v) => a + headW(v), 0) / 3 > 0.5 ? head : body).push(...t); }
  const g2 = geo.clone(); g2.setIndex(body.concat(head)); g2.clearGroups();
  g2.addGroup(0, body.length, 0); g2.addGroup(body.length, head.length, 1);
  mesh.geometry = g2; mesh.material = [suit, mesh.material];
}
// two-bone IK at dress time (the vehicle sits at the origin, so world space == vehicle space)
function ik2(b1, b2, b3, T, pole) {
  if (!b1 || !b2 || !b3) return;
  const S = b1.getWorldPosition(new THREE.Vector3()), E0 = b2.getWorldPosition(new THREE.Vector3()), W0 = b3.getWorldPosition(new THREE.Vector3());
  const l1 = S.distanceTo(E0), l2 = E0.distanceTo(W0);
  const d = T.clone().sub(S), u = d.clone().normalize();
  const dl = Math.min(d.length(), (l1 + l2) * 0.995);
  const x = (l1 * l1 - l2 * l2 + dl * dl) / (2 * dl), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const n = pole.clone().sub(u.clone().multiplyScalar(pole.dot(u))).normalize();
  const E = S.clone().addScaledVector(u, x).addScaledVector(n, h);
  aimBone(b1, b2, E.clone().sub(S));
  aimBone(b2, b3, T.clone().sub(E));
}
const qOf = (...bs) => bs.map(b => b ? b.quaternion.clone() : null);
function setQ(bs, qs) { bs.forEach((b, i) => { if (b && qs[i]) b.quaternion.copy(qs[i]); }); }
function slerpQ(bs, qa, qb, t) { bs.forEach((b, i) => { if (b && qa[i] && qb[i]) b.quaternion.slerpQuaternions(qa[i], qb[i], t); }); }

DRESS.harley = function (v, col) {
  const g = v.g; hideProc(g);
  const lean = new THREE.Group(); g.add(lean);                  // the whole bike leans onto the foot when it stops
  const fit = name => {
    const src = MODELS[name]; if (!src) return null;
    const m = src.clone(true); m.scale.setScalar(HARLEY.S);
    const h = new THREE.Group(); h.add(m); h.updateMatrixWorld(true);
    _mb.setFromObject(m);
    m.position.set(-(_mb.min.x + _mb.max.x) / 2, -_mb.min.y, -(_mb.min.z + _mb.max.z) / 2);
    return h;
  };
  const holder = fit('harley'); lean.add(holder); g.updateMatrixWorld(true);
  v.mats = ownMats(holder, col, 0.12);
  // wheels: cut them out of the single mesh so they can roll
  const parts = { fw: [], rw: [] }, meshes = []; holder.traverse(o => { if (o.isMesh) meshes.push(o); });
  for (const m of meshes) {
    const sp = splitMesh(m, harleyWheelOf);
    for (const k in parts) if (sp[k]) parts[k].push(sp[k]);
  }
  const fw = pivotAt(lean, new THREE.Vector3(0, HARLEY.FW[1], HARLEY.FW[0]), ...parts.fw);
  const rw = pivotAt(lean, new THREE.Vector3(0, HARLEY.RW[1], HARLEY.RW[0]), ...parts.rw);
  v.wheels = [fw, rw];
  // the rider
  const s = fitModel('soldier', { height: 1.75, skinned: true });
  const H = { lean, rider: s };
  if (s) {
    lean.add(s); s.updateMatrixWorld(true);
    const bone = re => { let b = null; s.traverse(o => { if (!b && o.isBone && re.test(o.name)) b = o; }); return b; };
    const side = sd => ['UpLeg', 'Leg', 'Foot', 'Arm', 'ForeArm', 'Hand'].map(n => bone(new RegExp(sd + n + '(_\\d+)?$')));
    const [lUp, lLeg, lFoot, lArm, lFore, lHand] = side('Left'), [rUp, rLeg, rFoot, rArm, rFore, rHand] = side('Right');
    const hips = bone(/Hips(_\d+)?$/), head = bone(/Head(_\d+)?$/);
    // sit him on the seat
    lean.updateMatrixWorld(true);
    const hp = hips ? hips.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 0.93, 0);
    s.position.x += HARLEY.HIP[0] - hp.x; s.position.y += HARLEY.HIP[1] - hp.y; s.position.z += HARLEY.HIP[2] - hp.z;
    s.updateMatrixWorld(true);
    // legs on the forward pegs
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    ik2(lUp, lLeg, lFoot, V(0.3, 0.3, 0.32), V(0.3, 1, 0.8));
    ik2(rUp, rLeg, rFoot, V(-0.3, 0.3, 0.32), V(-0.3, 1, 0.8));
    const legL = [lUp, lLeg], seat = qOf(lUp, lLeg);
    ik2(lUp, lLeg, lFoot, V(0.46, 0.06, -0.12), V(0.4, 0.2, 1));      // the left foot down on the ground
    const down = qOf(lUp, lLeg); setQ(legL, seat);
    // left hand on the grip
    ik2(lArm, lFore, lHand, V(...HARLEY.GRIP_L), V(0.7, -1, -0.4));
    // right arm: sampled poses holding the shotgun out across the arc
    const sh = rArm ? rArm.getWorldPosition(new THREE.Vector3()) : V(-0.2, 1.3, -0.3);
    const armB = [rArm, rFore], arm = [], hand = [];
    for (let i = 0; i < HARLEY.N; i++) {
      const a = -HARLEY.ARC + 2 * HARLEY.ARC * i / (HARLEY.N - 1);
      const T = sh.clone().add(V(Math.sin(a) * 0.4, -0.1, Math.cos(a) * 0.4 + 0.04));
      ik2(rArm, rFore, rHand, T, V(-1, -0.7, -0.3));
      arm.push(qOf(rArm, rFore)); hand.push(T);
    }
    setQ(armB, arm[(HARLEY.N - 1) >> 1]);
    Object.assign(H, { legL, seat, down, armB, arm, hand });
    v.mats = v.mats.concat(ownMats(s, col, 0.1));
    // the soldier's own head (helmet, balaclava), the rest of him in a black leather suit
    const leather = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.42, metalness: 0.08 });
    leather.userData = { real: true, base: leather.color.clone() }; v.mats.push(leather);
    s.traverse(o => { if (o.isSkinnedMesh) harleySuit(o, leather); });
    // his head: the same as the other soldiers riding the motorcycles and manning the machine guns
  }
  // the shotgun: pivot in his right hand (turns with the aim), spin group inside for the reload
  const gp = new THREE.Group(); gp.rotation.order = 'YXZ'; lean.add(gp);
  const spin = new THREE.Group(); gp.add(spin);
  const gun = fitModel('shotgun', { len: 0.95, rotY: Math.PI / 2, centerY: true });
  if (gun) { gun.position.set(0, 0.03, 0.105); spin.add(gun); v.mats = v.mats.concat(ownMats(gun, 0xffffff, 0)); }
  const tip = new THREE.Object3D(); tip.position.set(0, 0.06, 0.6); gp.add(tip);
  v.tip = tip; v.turret = gp; v.gun = spin;
  if (H.hand) gp.position.copy(H.hand[(HARLEY.N - 1) >> 1]);
  Object.assign(H, { gp, spin });
  v.harley = H;
  const lo = (() => {
    const src = MODELS.harley_lo; if (!src) return null;
    const m = src.clone(true); m.scale.setScalar(HARLEY.S); m.position.copy(holder.children[0].position);
    const h = new THREE.Group(); h.add(m); return h;
  })();
  if (lo) { lean.add(lo); v.mats = v.mats.concat(ownMats(lo, col, 0.12)); v.hiParts = [holder, fw, rw]; v.loParts = [lo]; v.lo = false; lo.visible = false; }
};
// every frame: right arm and shotgun follow the aim, the spin-cock after a shot, the foot down when stopped
function animHarley(v, dt, rel) {
  const H = v.vis.harley; if (!H) return;
  v.spinT = (v.spinT ?? 9) + dt;
  const a = Math.max(-HARLEY.ARC, Math.min(HARLEY.ARC, rel));
  if (H.arm) {
    const f = (a + HARLEY.ARC) / (2 * HARLEY.ARC) * (HARLEY.N - 1), i = Math.min(HARLEY.N - 2, Math.floor(f)), t = f - i;
    slerpQ(H.armB, H.arm[i], H.arm[i + 1], t);
    H.gp.position.lerpVectors(H.hand[i], H.hand[i + 1], t);
  }
  H.gp.rotation.set(-Math.max(-0.5, Math.min(0.6, v.aimPitch)), a, 0);
  const k = Math.min(1, v.spinT / HARLEY.SPIN);
  H.spin.rotation.x = k < 1 ? TAU * (k * k * (3 - 2 * k)) : 0;      // one full turn round his hand
  // stopped: the left foot goes down and the bike leans onto it
  const want = Math.abs(v.speed) < 1.5 && v.alive ? 1 : 0;
  v.footK = (v.footK || 0) + (want - (v.footK || 0)) * Math.min(1, dt * 6);
  if (H.legL) slerpQ(H.legL, H.seat, H.down, v.footK);
  H.lean.rotation.z = -0.09 * v.footK;
}
// ═══════════ B-2 SPIRIT: stealth bomber (a plane with skin 'b2') ═══════════
// the real aircraft carries up to 80 Mk-82 500-lb bombs; here they go in sticks of 16 (a carpet along the track)
const B2 = {
  S: 3.1,                   // model units → metres: about a 36 m span (the real one is 52 m — kept smaller for the runway)
  BOMBS: 80, STICK: 16, GAP: 0.07,
  LOAD_T: 45,               // seconds parked at home to reload all 80
  TAKEOFF: 62, THRUST: 11, VMIN: 45, VCRUISE: 50, VBOOST: 80, TURN: 0.55,
};
const isB2 = v => !!v && v.skin === 'b2';
const isUav = v => !!v && v.skin === 'uav';
// the reconnaissance UAV (an MQ-9-like drone, 11 m long, 17 m span): white-grey paint, no weapons, no afterburner
DRESS.uav = function (v, col) {
  const g = v.g;
  const holder = fitModel('uav', { len: 11, y: -1.9 });
  if (!holder) return;
  hideProc(g, []);
  g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.04);
  // landing gear: the wheels and legs under the fuselage, folded away in the air (the tail fins stay)
  // the pusher propeller at the very tail: cut out and hung on its own hub so it can turn
  const zMin = new THREE.Box3().setFromObject(holder).min.z;
  const body0 = []; holder.traverse(o => { if (o.isMesh) body0.push(o); });
  const propParts = [];
  for (const m of body0) { const parts = splitMesh(m, p => p.z < zMin + 0.7 ? 'prop' : 'body'); if (parts.prop) propParts.push(parts.prop); }
  if (propParts.length) {
    const pb = new THREE.Box3(); for (const p of propParts) pb.expandByObject(p);
    const hub = new THREE.Group(); hub.position.set((pb.min.x + pb.max.x) / 2, (pb.min.y + pb.max.y) / 2, (pb.min.z + pb.max.z) / 2); g.add(hub); g.updateMatrixWorld(true);
    for (const p of propParts) hub.attach(p);
    // a faint blur disc, seen when it turns fast
    const R = Math.max(pb.max.x - pb.min.x, pb.max.y - pb.min.y) / 2;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 28), new THREE.MeshBasicMaterial({ color: 0xc9cbc8, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    disc.position.copy(hub.position); g.add(disc);
    v.prop = hub; v.propDisc = disc;
  }
  const body = []; holder.traverse(o => { if (o.isMesh) body.push(o); });
  const gearParts = [];
  for (const m of body) { const parts = splitMesh(m, p => p.y < -1.2 && p.z > -2.2 ? 'gear' : 'body'); if (parts.gear) gearParts.push(parts.gear); }
  const gear = new THREE.Group(); g.add(gear); for (const p of gearParts) gear.attach(p);
  v.gear = gear;
  v.flame.visible = v.core.visible = false; v.noFlame = true;
  mergeStatic(holder); mergeStatic(gear);
};
DRESS.b2 = function (v, col) {
  const g = v.g;
  const holder = fitModel('b2', { len: 4.66 * B2.S, rotY: Math.PI, y: -1.9 }), lo = fitLike(holder, 'b2_lo');
  if (!holder) return;
  hideProc(g, [v.flame, v.core]);
  g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.1);
  // landing gear: everything under the belly; folded away in the air
  const body = []; holder.traverse(o => { if (o.isMesh) body.push(o); });
  const gearParts = [];
  for (const m of body) { const parts = splitMesh(m, p => p.y < -0.8 ? 'gear' : 'body'); if (parts.gear) gearParts.push(parts.gear); }
  const gear = new THREE.Group(); g.add(gear); for (const p of gearParts) gear.attach(p);
  v.gear = gear;
  // control surfaces: the B-2 has no tail. Four elevons on each wing's zigzag trailing edge (one model part, material_0)
  // pitch and roll it; the outermost one is the split drag rudder, which opens up and down like a beak to turn.
  const sm = []; holder.traverse(o => { if (o.isMesh && o.material && o.material.name === 'material_0') sm.push(o); });
  const bParts = {}, _n = new THREE.Vector3(), _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3();
  for (const m of sm) {
    const parts = splitMesh(m, (c, t) => {
      const ax = Math.abs(c.x), sd = c.x < 0 ? 'R' : 'L';        // the model's x<0 wing is the right one
      if (c.z > -2.0 || ax < 1.9) return 'body';
      if (ax > 9.5) { _n.crossVectors(_e1.subVectors(t[1], t[0]), _e2.subVectors(t[2], t[0])); return 'o' + sd + (_n.y < -1e-6 ? 'b' : 't'); }
      return (ax > 6.5 ? 'm' : ax > 4.0 ? 'i' : 'n') + sd;
    });
    for (const k in parts) if (k !== 'body') (bParts[k] = bParts[k] || []).push(parts[k]);
  }
  // each hinge runs along the part's front edge: from the foremost point at its inner end to the one at its outer end
  const hingeOf = list => {
    const pts = []; for (const m of list) { m.updateMatrixWorld(true); const pa = m.geometry.attributes.position; for (let i = 0; i < pa.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pa, i).applyMatrix4(m.matrixWorld)); }
    const ax = p => Math.abs(p.x), lo = Math.min(...pts.map(ax)), hi = Math.max(...pts.map(ax)), yc = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    const front = end => pts.filter(p => Math.abs(ax(p) - end) < 0.35).reduce((a, p) => p.z > a.z ? p : a);
    const a = front(lo).clone().setY(yc), b = front(hi).clone().setY(yc);
    if (a.x > b.x) [a.x, b.x, a.z, b.z] = [b.x, a.x, b.z, a.z];          // the axis points to +x on both wings
    return { at: a.clone().add(b).multiplyScalar(0.5), axis: b.sub(a).normalize() };
  };
  v.surf = {};
  for (const sd of ['L', 'R']) {
    for (const p of ['m', 'i', 'n']) if (bParts[p + sd]) { const h = hingeOf(bParts[p + sd]); v.surf[p + sd] = { pv: pivotAt(g, h.at, ...bParts[p + sd]), axis: h.axis, a: 0 }; }
    const o = [...(bParts['o' + sd + 't'] || []), ...(bParts['o' + sd + 'b'] || [])];
    if (o.length) { const h = hingeOf(o); for (const hb of ['t', 'b']) if (bParts['o' + sd + hb]) v.surf['o' + sd + hb] = { pv: pivotAt(g, h.at, ...bParts['o' + sd + hb]), axis: h.axis, a: 0 }; }
  }
  v.surfKind = 'b2';
  // no afterburner on a B-2, and the jet's procedural bombs / rockets stay hidden
  v.flame.visible = v.core.visible = false; v.noFlame = true;
  v.bombs.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  v.missiles.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  for (const [i, gun] of v.guns.entries()) gun.position.set(i ? -1.6 : 1.6, -1.2, 0.5);   // the bomb bay, left and right
  mergeStatic(holder); mergeStatic(gear);
  const surfPv = Object.values(v.surf).map(s => s.pv);
  surfPv.forEach(p => mergeStatic(p));
  addLod(v, g, [holder, ...surfPv], lo, col, 0.1, surfPv);
};
// the falling bombs use the bomb from the same model
whenModels(() => {
  const src = MODELS.b2bomb; if (!src) return;
  let mesh = null; src.updateMatrixWorld(true); src.traverse(o => { if (o.isMesh && !mesh) mesh = o; });
  if (!mesh) return;
  const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  geo.computeBoundingBox(); const c = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-c.x, -c.y, -c.z); geo.scale(B2.S, B2.S, B2.S); geo.rotateY(Math.PI);     // nose along +z (shots look along their velocity)
  SPEC.b2bomb.geo = geo; SPEC.b2bomb.mat = mesh.material;
});
// tank and ship shells use the 'Tank Shell (bullet)' model: nose along +z (shots look along their velocity)
whenModels(() => {
  const src = MODELS.shell; if (!src) return;
  let mesh = null; src.updateMatrixWorld(true); src.traverse(o => { if (o.isMesh && !mesh) mesh = o; });
  if (!mesh) return;
  const mk = len => {
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    geo.computeBoundingBox(); const bb = geo.boundingBox, c = bb.getCenter(new THREE.Vector3()), s = len / (bb.max.y - bb.min.y);
    geo.translate(-c.x, -c.y, -c.z); geo.scale(s, s, s); geo.rotateX(Math.PI / 2);
    return geo;
  };
  SPEC.shell.geo = mk(1.3); SPEC.navshell.geo = mk(1.8); SPEC.kvshell.geo = mk(1.9);
  SPEC.shell.mat = SPEC.navshell.mat = SPEC.kvshell.mat = mesh.material;
});
// a stick: 16 bombs a few metres apart, alternating left and right bay
function b2Stick(v, dt) {
  if (!v.stickN) return;
  v.stickT -= dt;
  while (v.stickN > 0 && v.stickT <= 0) {
    v.stickT += B2.GAP; v.stickN--; v.bombs--;
    v.vis.g.updateMatrixWorld(true);
    const o = v.vis.guns[v.stickN % 2].getWorldPosition(new THREE.Vector3());
    fireShot('b2bomb', o, new THREE.Vector3(0, -1, 0), { inherit: fwd(v.h, v.p, new THREE.Vector3()).multiplyScalar(v.speed) });
    if (v.bombs <= 0) { v.stickN = 0; break; }
  }
}
// ═══════════ MARS: spaceships for the planes, small spacecraft for the FPV drones, astronaut helmets ═══════════
DRESS.splane = function (v, col) {
  const g = v.g;
  const holder = fitModel('sdrone', { len: 19, y: -1.9 }), lo = fitLike(holder, 'sdrone_lo');      // the orange 'SpaceShip'
  if (!holder) return;
  hideProc(g, [v.flame, v.core]);
  g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.25);
  v.gear = new THREE.Group(); g.add(v.gear);                 // it sits on its belly: nothing to fold away
  // one engine glow at the tail
  const bb = new THREE.Box3().setFromObject(holder), cy = (bb.min.y + bb.max.y) / 2 - 1.2;
  for (const [key, len, r] of [['flame', 4.5, 1.1], ['core', 2.6, 0.6]]) { const m = v[key]; m.geometry = new THREE.ConeGeometry(r, len, 12, 1, true); m.position.set(0, cy, bb.min.z - len / 2 + 0.6); m.visible = true; }
  v.flame.material.color.set(0x7fc8ff); v.core.material.color.set(0xe8f6ff);      // an ion-blue exhaust
  v.bombs.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  v.missiles.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  for (const [i, gun] of v.guns.entries()) gun.position.set(i ? -1.4 : 1.4, cy, bb.max.z - 1);
  mergeStatic(holder);
  addLod(v, g, [holder], lo, col, 0.25);
};
DRESS.sdrone = function (v, col) {
  const g = v.g;
  const holder = fitModel('sship', { len: 1.6, centerY: true });                                   // the blue 'Spaceship 1/10'
  if (!holder) return;
  hideProc(g);
  holder.scale.divideScalar(g.scale.x);                       // the drone group itself is scaled
  g.add(holder); v.mats = ownMats(holder, col, 0.2);
  addLod(v, g, [holder], fitLike(holder, 'sship_lo'), col, 0.2);
  v.props = [];
};
// a glass bubble helmet with a white neck ring on every soldier figure in this machine
function marsHelmets(vis) {
  const heads = [];
  vis.g.traverse(o => { if (o.isBone && /Head(_\d+)?$/.test(o.name)) heads.push(o); });
  if (!heads.length) return;
  vis.g.updateMatrixWorld(true);
  const glass = new THREE.MeshStandardMaterial({ color: 0xcfe6ff, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.32, depthWrite: false });
  const ring = new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.5 });
  for (const head of heads) {
    const hw = head.getWorldPosition(new THREE.Vector3());
    const ws = head.getWorldScale(new THREE.Vector3()).x;
    if (!(ws > 0.0001)) continue;
    const h = new THREE.Group();
    const bubble = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 14), glass); bubble.position.y = 0.06; bubble.renderOrder = 3;
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.035, 8, 20), ring); collar.rotation.x = Math.PI / 2; collar.position.y = -0.1;
    h.add(bubble, collar);
    vis.g.add(h); h.position.copy(vis.g.worldToLocal(hw.clone()));
    vis.g.updateMatrixWorld(true); head.attach(h);
  }
}
// ═══════════ ANIMALS: dogs, raptors and the goose sniper ═══════════
// The dog and dinosaur scans come without skeletons, so each gets a procedural rig: bones placed at the
// joints (measured on the models) and every vertex skinned to them by body region. The goose has its own rig.
const ANIMAL = {
  dog: {
    len: 1.25, rotY: 0, hp: 40,
    bones: {
      hips: [null, 0, 0.48, -0.15], chest: ['hips', 0, 0.45, 0.2], neck: ['chest', 0, 0.55, 0.32], head: ['neck', 0, 0.64, 0.45],
      tail1: ['hips', 0, 0.56, -0.28], tail2: ['tail1', 0, 0.64, -0.42],
      FLu: ['chest', 0.08, 0.40, 0.28], FLl: ['FLu', 0.08, 0.275, 0.245], FLp: ['FLl', 0.085, 0.095, 0.27],
      FRu: ['chest', -0.08, 0.40, 0.28], FRl: ['FRu', -0.08, 0.275, 0.245], FRp: ['FRl', -0.085, 0.095, 0.27],
      RLu: ['hips', 0.085, 0.48, -0.245], RLl: ['RLu', 0.085, 0.33, -0.284], RLp: ['RLl', 0.09, 0.145, -0.375],
      RRu: ['hips', -0.085, 0.48, -0.245], RRl: ['RRu', -0.085, 0.33, -0.284], RRp: ['RRl', -0.09, 0.145, -0.375],
    },
  },
  dino: {
    len: 3.3, rotY: Math.PI, hp: 120,
    bones: {
      hips: [null, 0, 1.10, 0.45], chest: ['hips', 0, 1.15, 0.85], neck: ['chest', 0, 1.30, 1.0], head: ['neck', 0, 1.60, 1.24],
      t1: ['hips', 0, 1.18, 0.18], t2: ['t1', 0, 1.22, -0.32], t3: ['t2', 0, 1.24, -0.82], t4: ['t3', 0, 1.20, -1.28],
      Lth: ['hips', 0.17, 1.06, 0.50], Lsh: ['Lth', 0.17, 0.63, 0.46], Lme: ['Lsh', 0.16, 0.27, 0.55], Lto: ['Lme', 0.15, 0.07, 0.62],
      Rth: ['hips', -0.17, 1.06, 0.50], Rsh: ['Rth', -0.17, 0.63, 0.46], Rme: ['Rsh', -0.16, 0.27, 0.55], Rto: ['Rme', -0.15, 0.07, 0.62],
      Lar: ['chest', 0.15, 1.08, 1.02], Lfo: ['Lar', 0.18, 0.94, 1.26],
      Rar: ['chest', -0.15, 1.08, 1.02], Rfo: ['Rar', -0.18, 0.94, 1.26],
    },
  },
  goose: { len: 1.2, rotY: 0, hp: 60, height: 1.35 },
};
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// blend along a chain: list of [bone, start] from the top down (start = coordinate where that bone takes over)
function chainW(val, chain, soft, down = true) {
  const out = [];
  for (let i = 0; i < chain.length; i++) {
    const [b, a] = chain[i], next = chain[i + 1];
    const wIn = i === 0 ? 1 : (down ? sstep(a + soft, a - soft, val) : sstep(a - soft, a + soft, val));
    const wOut = next ? (down ? sstep(next[1] + soft, next[1] - soft, val) : sstep(next[1] - soft, next[1] + soft, val)) : 0;
    const w = wIn * (1 - wOut);
    if (w > 0.001) out.push([b, w]);
  }
  return out;
}
const SKIN = {
  dog(p) {
    const s = p.x >= 0 ? 'L' : 'R', body = chainW(p.z, [['hips', 0], ['chest', 0]], 0.12, false);
    // the body blends hips → chest from back to front
    const bodyW = p.z < -0.12 ? [['hips', 1]] : p.z > 0.12 ? [['chest', 1]] : body;
    if (p.z > 0.12 && p.z < 0.42 && p.y < 0.42) {           // front leg
      const leg = chainW(p.y, [['F' + s + 'u', 0.42], ['F' + s + 'l', 0.27], ['F' + s + 'p', 0.10]], 0.025);
      const k = sstep(0.40, 0.33, p.y);                          // the top of the leg melts into the chest
      return leg.map(([b, w]) => [b, w * k]).concat([['chest', 1 - k]]);
    }
    if (p.z < -0.12 && p.z > -0.48 && p.y < 0.46) {          // hind leg
      const leg = chainW(p.y, [['R' + s + 'u', 0.48], ['R' + s + 'l', 0.33], ['R' + s + 'p', 0.15]], 0.025);
      const k = sstep(0.45, 0.36, p.y);
      return leg.map(([b, w]) => [b, w * k]).concat([['hips', 1 - k]]);
    }
    if (p.z < -0.28 && p.y > 0.46) {                           // tail
      const t = chainW(-p.z, [['tail1', 0.28], ['tail2', 0.42]], 0.04, false);
      const k = sstep(0.28, 0.34, -p.z);
      return t.map(([b, w]) => [b, w * k]).concat([['hips', 1 - k]]);
    }
    if (p.z > 0.28 && p.y > 0.42) {                            // neck and head
      const t = chainW(p.z, [['neck', 0.28], ['head', 0.42]], 0.04, false);
      const k = sstep(0.28, 0.34, p.z);
      return t.map(([b, w]) => [b, w * k]).concat([['chest', 1 - k]]);
    }
    return bodyW;
  },
  dino(p) {
    const s = p.x >= 0 ? 'L' : 'R';
    const bodyW = p.z < 0.5 ? [['hips', 1]] : p.z > 0.8 ? [['chest', 1]] : chainW(p.z, [['hips', 0], ['chest', 0.65]], 0.15, false);
    if (p.z > 0.95 && p.y < 1.12 && p.y > 0.55 && Math.abs(p.x) > 0.06) {     // arms
      const a = chainW(p.z, [[s + 'ar', 0.95], [s + 'fo', 1.18]], 0.05, false);
      const k = sstep(1.12, 1.04, p.y);
      return a.map(([b, w]) => [b, w * k]).concat([['chest', 1 - k]]);
    }
    if (p.z > 0.18 && p.z < 0.95 && p.y < 1.02) {               // legs
      const leg = chainW(p.y, [[s + 'th', 1.06], [s + 'sh', 0.63], [s + 'me', 0.28], [s + 'to', 0.08]], 0.04);
      const k = sstep(1.0, 0.86, p.y);
      return leg.map(([b, w]) => [b, w * k]).concat([['hips', 1 - k]]);
    }
    if (p.z < 0.25) {                                           // tail
      const t = chainW(-p.z, [['t1', -0.25], ['t2', 0.32], ['t3', 0.82], ['t4', 1.28]], 0.12, false);
      const k = sstep(-0.25, -0.12, -p.z);
      return t.map(([b, w]) => [b, w * k]).concat([['hips', 1 - k]]);
    }
    if (p.z > 0.92 && p.y > 1.16) {                             // neck and head
      const t = chainW(p.z, [['neck', 0.92], ['head', 1.2]], 0.05, false);
      const k = sstep(0.92, 1.0, p.z);
      return t.map(([b, w]) => [b, w * k]).concat([['chest', 1 - k]]);
    }
    return bodyW;
  },
};
// skinned geometry is built once per kind and shared by every animal of that kind
const ANIM_GEO = {};
function animalGeo(kind, src) {
  if (ANIM_GEO[kind]) return ANIM_GEO[kind];
  const spec = ANIMAL[kind];
  src.updateMatrixWorld(true);
  // normalising transform: rotate, scale to length, centre, feet on y = 0
  const rot = new THREE.Matrix4().makeRotationY(spec.rotY);
  const box = new THREE.Box3(), tmp = new THREE.Vector3();
  const meshes = []; src.traverse(o => { if (o.isMesh) meshes.push(o); });
  for (const m of meshes) { const pos = m.geometry.attributes.position; const mw = new THREE.Matrix4().multiplyMatrices(rot, m.matrixWorld); for (let i = 0; i < pos.count; i += 3) box.expandByPoint(tmp.fromBufferAttribute(pos, i).applyMatrix4(mw)); }
  const sc = spec.len / (box.max.z - box.min.z), cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
  const norm = new THREE.Matrix4().makeTranslation(-cx * sc, -box.min.y * sc, -cz * sc).multiply(new THREE.Matrix4().makeScale(sc, sc, sc)).multiply(rot);
  const names = Object.keys(spec.bones), index = Object.fromEntries(names.map((n, i) => [n, i]));
  const parts = [];
  for (const m of meshes) {
    const geo = m.geometry.clone();
    // quantised (int16) positions/normals would clip when transformed: unpack them to floats first
    for (const key of ['position', 'normal']) { const at = geo.attributes[key]; if (at && !(at.array instanceof Float32Array)) { const f = new Float32Array(at.count * 3); for (let i = 0; i < at.count; i++) { f[i * 3] = at.getX(i); f[i * 3 + 1] = at.getY(i); f[i * 3 + 2] = at.getZ(i); } geo.setAttribute(key, new THREE.BufferAttribute(f, 3)); } }
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(norm, m.matrixWorld));
    const pos = geo.attributes.position, n = pos.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const ws = SKIN[kind](tmp.fromBufferAttribute(pos, i)).sort((a, b) => b[1] - a[1]).slice(0, 4);
      let tot = 0; for (const [, w] of ws) tot += w;
      ws.forEach(([bn, w], k) => { si[i * 4 + k] = index[bn]; sw[i * 4 + k] = w / (tot || 1); });
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    geo.computeBoundingSphere(); geo.boundingSphere.radius *= 1.6;
    parts.push([geo, m.material]);
  }
  return (ANIM_GEO[kind] = { parts, names });
}
// a rigged, normalised animal: { root (Group, feet at y = 0, head towards +z), bones{}, meshes[] }
function buildAnimalRig(kind, src) {
  if (kind === 'goose') return buildGooseRig(src);
  const spec = ANIMAL[kind], G = animalGeo(kind, src);
  const bones = {}, list = [];
  for (const name of G.names) { const [, x, y, z] = spec.bones[name]; const b = new THREE.Bone(); b.name = name; b.userData.abs = new THREE.Vector3(x, y, z); bones[name] = b; list.push(b); }
  for (const b of list) { const par = spec.bones[b.name][0]; if (par) { bones[par].add(b); b.position.copy(b.userData.abs).sub(bones[par].userData.abs); } else b.position.copy(b.userData.abs); }
  const root = new THREE.Group(); root.add(list.find(b => !spec.bones[b.name][0]));
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(list), meshes = [];
  for (const [geo, mat] of G.parts) { const sm = new THREE.SkinnedMesh(geo, mat); sm.castShadow = true; root.add(sm); sm.bind(skeleton); meshes.push(sm); }
  for (const b of list) b.userData.q0 = b.quaternion.clone();
  return { kind, root, bones, meshes };
}
// the goose comes with its own skeleton; its rifle is a loose mesh, so it is pinned to the upper spine
const GOOSE_BONES = { root: 'rootx', sp1: 'spine_01x', sp2: 'spine_02x', neck: 'neckx', head: 'headx', armL: 'arm_stretchl', armR: 'arm_stretchr',
  thL: 'thigh_stretchl', legL: 'leg_stretchl', ftL: 'footl', toL: 'toes_01l', thR: 'thigh_stretchr', legR: 'leg_stretchr', ftR: 'footr', toR: 'toes_01r' };
function buildGooseRig(src) {
  const inner = SkeletonUtils.clone(src); inner.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inner), s = ANIMAL.goose.height / (box.max.y - box.min.y);
  inner.scale.setScalar(s); inner.position.set(-(box.min.x + box.max.x) / 2 * s, -box.min.y * s, -(box.min.z + box.max.z) / 2 * s);
  const hip = new THREE.Group(), root = new THREE.Group(); hip.add(inner); root.add(hip);
  root.updateMatrixWorld(true);
  const found = {}; inner.traverse(o => { if (o.isBone) { const k = o.name.replace(/[._]\d+$/, '').replace(/\./g, ''); if (!found[k]) found[k] = o; } });
  const bones = { hip };
  for (const [k, n] of Object.entries(GOOSE_BONES)) bones[k] = found[n];
  const meshes = [];
  inner.traverse(o => { if (o.isMesh) { o.castShadow = true; meshes.push(o); if (o.isSkinnedMesh) { o.frustumCulled = false; } } });
  const gun = meshes.find(m => !m.isSkinnedMesh); if (gun && bones.sp2) bones.sp2.attach(gun);
  for (const b of Object.values(bones)) if (b) b.userData.q0 = b.quaternion.clone();
  // muzzle: the rifle lies across the chest, barrel to the goose's left (+x)
  const muzzle = new THREE.Object3D(); hip.add(muzzle);
  if (gun) { root.updateMatrixWorld(true); const gb = new THREE.Box3().setFromObject(gun); muzzle.position.set(gb.max.x, (gb.min.y + gb.max.y) / 2, (gb.min.z + gb.max.z) / 2); }
  return { kind: 'goose', root, bones, meshes, muzzle };
}
const _gq = new THREE.Quaternion(), _gv = new THREE.Vector3();
function gRot(b, ax, a) { if (!b) return; _gv.set(ax === 'x' ? 1 : 0, ax === 'y' ? 1 : 0, ax === 'z' ? 1 : 0); b.quaternion.multiply(_gq.setFromAxisAngle(_gv, a)); }
function gReset(rig) { for (const b of Object.values(rig.bones)) if (b && b.userData.q0) b.quaternion.copy(b.userData.q0); }
// ── gaits ──
// dog: walk (lateral sequence), trot (diagonal pairs), gallop (rotary) — blended by speed
function poseDog(rig, ph, spd, t) {
  const B = rig.bones;
  const run = sstep(3.5, 7, spd), trot = sstep(1.4, 3.2, spd) * (1 - run), walk = 1 - run - trot, move = sstep(0.1, 0.6, spd);
  const offs = { FL: 0.25 * walk + 0 * trot + 0 * run, FR: 0.75 * walk + 0.5 * trot + 0.12 * run, RL: 0 * walk + 0.5 * trot + 0.5 * run, RR: 0.5 * walk + 0 * trot + 0.62 * run };
  const amp = (0.38 + 0.25 * run) * move;
  for (const leg of ['FL', 'FR', 'RL', 'RR']) {
    const p = ((ph + offs[leg]) % 1 + 1) % 1, duty = 0.62 - 0.22 * run;
    const front = leg[0] === 'F';
    let sw, lift;
    if (p < duty) { sw = -amp + 2 * amp * (p / duty); lift = 0; }                                   // stance: paw on the ground, leg sweeps back
    else { const q = (p - duty) / (1 - duty); sw = amp - 2 * amp * (q * q * (3 - 2 * q)); lift = Math.sin(Math.PI * q); }   // swing: forward, paw tucked
    B[leg + 'u'].rotation.x = sw;
    B[leg + 'l'].rotation.x = front ? lift * (0.9 + 0.5 * run) * move : -lift * (0.7 + 0.4 * run) * move;
    B[leg + 'p'].rotation.x = front ? lift * 0.8 * move : lift * 0.9 * move;
  }
  // spine: flexes in the gallop, bobs at twice the step rate otherwise
  const flex = Math.sin(ph * Math.PI * 2) * 0.16 * run;
  B.hips.rotation.x = flex * 0.6; B.chest.rotation.x = -flex;
  B.hips.position.y = B.hips.userData.abs.y + Math.abs(Math.sin(ph * Math.PI * 2)) * 0.025 * move - 0.012 * move + Math.sin(ph * Math.PI * 2) * 0.04 * run;
  B.hips.rotation.z = Math.sin(ph * Math.PI * 2) * 0.04 * walk * move;
  // head nods with the stride, tail wags (slower when running, held out)
  B.neck.rotation.x = Math.sin(ph * Math.PI * 4) * 0.05 * move + 0.15 * run;
  B.head.rotation.x = -B.neck.rotation.x * 0.8 + Math.sin(t * 0.7) * 0.05 * (1 - move);
  B.head.rotation.y = Math.sin(t * 0.37) * 0.25 * (1 - move);
  B.tail1.rotation.y = Math.sin(t * (6 + 4 * (1 - run))) * (0.45 - 0.25 * run); B.tail2.rotation.y = B.tail1.rotation.y * 0.8;
  B.tail1.rotation.x = 0.35 * run;
}
// raptor: biped walk / run, tail swings against the hips, head held level
function poseDino(rig, ph, spd, t) {
  const B = rig.bones;
  const run = sstep(2.2, 6, spd), move = sstep(0.1, 0.6, spd);
  const amp = (0.42 + 0.35 * run) * move;
  for (const [s, off] of [['L', 0], ['R', 0.5]]) {
    const p = ((ph + off) % 1 + 1) % 1, duty = 0.6 - 0.2 * run;
    let sw, lift;
    if (p < duty) { sw = -amp + 2 * amp * (p / duty); lift = 0; }
    else { const q = (p - duty) / (1 - duty); sw = amp - 2 * amp * (q * q * (3 - 2 * q)); lift = Math.sin(Math.PI * q); }
    B[s + 'th'].rotation.x = sw - 0.05;
    B[s + 'sh'].rotation.x = -lift * (0.9 + 0.4 * run) * move - 0.1 * move;   // knee folds as the foot comes forward
    B[s + 'me'].rotation.x = lift * (1.0 + 0.4 * run) * move;
    B[s + 'to'].rotation.x = -lift * 0.6 * move;
    // arms held in, a little sway
    B[s + 'ar'].rotation.x = Math.sin((ph + off) * Math.PI * 2) * 0.12 * move;
  }
  const c = Math.sin(ph * Math.PI * 2);
  B.hips.position.y = B.hips.userData.abs.y - Math.abs(Math.cos(ph * Math.PI * 2)) * (0.05 + 0.05 * run) * move + 0.03 * move;
  B.hips.rotation.y = c * 0.10 * move; B.hips.rotation.z = c * 0.05 * move;
  B.hips.rotation.x = 0.18 * run;                                    // leans forward to run, tail out straight behind
  B.t1.rotation.y = -c * 0.14 * move + Math.sin(t * 0.8) * 0.12 * (1 - move); B.t2.rotation.y = B.t1.rotation.y * 1.1; B.t3.rotation.y = B.t1.rotation.y * 1.2; B.t4.rotation.y = B.t1.rotation.y * 1.2;
  B.t1.rotation.x = -0.12 * run;
  B.neck.rotation.x = -0.18 * run + Math.sin(ph * Math.PI * 4) * 0.04 * move;
  B.head.rotation.x = -B.hips.rotation.x - B.neck.rotation.x * 0.8;
  B.neck.rotation.y = -c * 0.08 * move + Math.sin(t * 0.5) * 0.3 * (1 - move);
}
// goose: a waddle — short quick steps, the body rolls over the planted foot, webbed feet fold as they lift,
// head pumps forward with each step. Running: longer strides, leaning in, wings lifted a little.
// aim (0..1) turns the body side-on and shoulders the rifle.
function poseGoose(rig, ph, spd, t, aim = 0) {
  const B = rig.bones; gReset(rig);
  const run = sstep(1.6, 3.6, spd), move = sstep(0.05, 0.4, spd);
  const amp = (0.38 + 0.3 * run) * move;
  let rollTo = 0;
  for (const [s, off] of [['L', 0], ['R', 0.5]]) {
    const p = ((ph + off) % 1 + 1) % 1, duty = 0.58 - 0.18 * run;
    let sw, lift;
    if (p < duty) { sw = amp - 2 * amp * (p / duty); lift = 0; rollTo += (s === 'L' ? 1 : -1) * Math.sin(Math.PI * p / duty); }
    else { const q = (p - duty) / (1 - duty); sw = -amp + 2 * amp * (q * q * (3 - 2 * q)); lift = Math.sin(Math.PI * q); }
    gRot(B['th' + s], 'x', sw);
    gRot(B['leg' + s], 'x', -lift * (0.9 + 0.5 * run) * move);
    gRot(B['ft' + s], 'x', lift * 0.9 * move - sw * 0.6 * (1 - lift));   // webbing folds in the air, lies flat on the ground
    gRot(B['to' + s], 'x', lift * 0.5 * move);
  }
  const c2 = Math.cos(ph * Math.PI * 4);
  B.hip.rotation.z = -rollTo * (0.09 - 0.04 * run) * move;               // waddle over the standing foot
  B.hip.rotation.y = Math.sin(ph * Math.PI * 2) * 0.08 * move;
  B.hip.position.y = (c2 * 0.5 + 0.5) * 0.025 * move * (1 + run);
  B.hip.rotation.x = 0.14 * run;
  gRot(B.sp2, 'x', 0.12 * run - 0.05 * aim);
  gRot(B.neck, 'x', Math.sin(ph * Math.PI * 4) * 0.10 * move + 0.18 * run - 0.1 * aim + Math.sin(t * 0.6) * 0.05 * (1 - move));
  gRot(B.head, 'x', -Math.sin(ph * Math.PI * 4) * 0.06 * move - 0.1 * run);
  gRot(B.neck, 'z', Math.sin(t * 0.43) * 0.25 * (1 - move) * (1 - aim));     // looks around while standing
  gRot(B.armL, 'z', 0.25 * run); gRot(B.armR, 'z', -0.25 * run);
  rig.root.children[0].rotation.y = B.hip.rotation.y - aim * Math.PI / 2;    // side-on to shoot (the barrel points left)
}
// death in two beats: the legs buckle and the body drops (0 → .4), then it keels over onto its side,
// legs stiffening out, head and neck going limp (.4 → 1)
function poseDead(rig, kind, k, side) {
  const B = rig.bones, drop = sstep(0, 0.42, k), fall = sstep(0.3, 0.85, k), stiff = sstep(0.7, 1, k);
  if (kind === 'goose') {
    gReset(rig); const hip = B.hip;
    hip.position.y = -0.08 * drop; hip.rotation.x = 0.25 * drop - 0.2 * fall;
    hip.rotation.z = side * fall * Math.PI / 2 * 0.92; hip.position.x = side * fall * 0.18; hip.position.y += 0.22 * fall;
    for (const s of ['L', 'R']) { gRot(B['th' + s], 'x', 0.5 * drop - 0.2 * stiff); gRot(B['leg' + s], 'x', -0.9 * drop + 0.6 * stiff); gRot(B['ft' + s], 'x', 0.6 * stiff); }
    gRot(B.neck, 'x', 0.6 * fall); gRot(B.head, 'x', 0.3 * fall); gRot(B.neck, 'z', -side * 0.5 * fall);
    gRot(B.armL, 'z', 0.4 * fall); gRot(B.armR, 'z', -0.4 * fall);
    return;
  }
  rig.root.rotation.z = side * fall * Math.PI / 2 * 0.96;
  rig.root.position.y = -drop * (kind === 'dino' ? 0.35 : 0.14) * (1 - fall) + fall * (kind === 'dino' ? 0.2 : 0.12);
  rig.root.position.x = side * fall * (kind === 'dino' ? 0.25 : 0.1);
  if (kind === 'dog') {
    for (const leg of ['FL', 'FR', 'RL', 'RR']) {
      const f = leg[0] === 'F';
      B[leg + 'u'].rotation.x = (f ? 0.5 : -0.35) * drop * (1 - fall) + (f ? -0.55 : 0.5) * fall;
      B[leg + 'l'].rotation.x = (f ? 1.1 : -1.0) * drop * (1 - stiff) + (f ? 0.15 : -0.1) * stiff;
      B[leg + 'p'].rotation.x = (f ? 0.6 : 0.5) * drop * (1 - stiff);
    }
    B.hips.position.y = B.hips.userData.abs.y; B.hips.rotation.set(0, 0, 0); B.chest.rotation.set(0, 0, 0);
    B.neck.rotation.set(0.2 * drop + 0.25 * fall, 0, -side * 0.3 * fall); B.head.rotation.set(0.25 * fall, 0, -side * 0.25 * fall);
    B.tail1.rotation.set(-0.2 * fall, 0, 0); B.tail2.rotation.set(-0.2 * fall, 0, 0);
  } else {
    for (const s of ['L', 'R']) {
      B[s + 'th'].rotation.x = 0.6 * drop * (1 - fall) - 0.25 * fall; B[s + 'sh'].rotation.x = -1.1 * drop * (1 - stiff) - 0.3 * stiff;
      B[s + 'me'].rotation.x = 1.2 * drop * (1 - stiff) + 0.3 * stiff; B[s + 'to'].rotation.x = 0;
      B[s + 'ar'].rotation.x = 0.4 * fall;
    }
    B.hips.position.y = B.hips.userData.abs.y; B.hips.rotation.set(0.15 * drop * (1 - fall), 0, 0);
    B.neck.rotation.set(0.35 * drop + 0.2 * fall, -side * 0.4 * fall, 0); B.head.rotation.set(0.3 * fall, 0, 0);
    for (const tb of ['t1', 't2', 't3', 't4']) B[tb].rotation.set(0.12 * fall, side * 0.1 * fall, 0);
  }
}

// ═══════════ ANIMALS IN THE BATTLE ═══════════
// Neutral: nobody's friend or enemy. The room's host simulates them (wander, packs, the goose's guard duty)
// and streams their state; every client animates them. Anyone can shoot them; their health is the server's.
const ANIM_NAME = { dog: 'Собака', dino: 'Велоцираптор', goose: 'Гусь-снайпер' };
// animals are drawn 3× their natural size; they move 1.7× faster on the ground, with a slower, heavier cadence
const ANIM_SCALE = 3, ANIM_FAST = 1.7;
const ANIM_BOX = Object.fromEntries(Object.entries({ dog: [0.26, 0, 0.82, 0.64], dino: [0.36, 0, 1.75, 1.7], goose: [0.36, 0, 1.42, 0.42] }).map(([k, b]) => [k, b.map(x => x * ANIM_SCALE)]));   // half width, y0, y1, half length
const ANIM_GAIT = { dog: { walk: 1.25 * ANIM_FAST, run: 7.8 * ANIM_FAST, turn: 2.2 }, dino: { walk: 1.7 * ANIM_FAST, run: 6.8 * ANIM_FAST, turn: 1.5 }, goose: { walk: 0.75 * ANIM_FAST, run: 3 * ANIM_FAST, turn: 1.9 } };
// metres covered by one full stride cycle at a given speed (longer strides as they speed up)
const ANIM_STRIDE = { dog: s => 0.8 + Math.min(1, s / 8) * 1.5, dino: s => 1.5 + Math.min(1, s / 7) * 2.2, goose: s => 0.42 + Math.min(1, s / 3.5) * 0.45 };
const GOOSE_R = 20, GOOSE_AIM = 0.9;              // he guards 20 m around himself; shoulders the rifle for 0.9 s, then fires once
const animals = new Map();
const animalsG = new THREE.Group(); scene.add(animalsG);
let animHost = false, animSendT = 0, animKey = null;
const animRand = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
// solid, dry, open ground an animal may stand on
function animLand(x, z) {
  if (Math.abs(x) > MAP_X - 120 || Math.abs(z) > MAP_Z - 120) return false;
  const y = H(x, z); if (y < 3 || y > 230) return false;
  if (BASES.some(b => Math.hypot(x - b.x, z - b.z) < BASE_R + 40)) return false;
  for (const b of boxesIn(x - 1.5, z - 1.5, x + 1.5, z + 1.5)) if (b.y1 > y + 0.8 && Math.abs(x - b.x) < b.hx + 1.2 && Math.abs(z - b.z) < b.hz + 1.2) return false;
  return true;
}
function animPathOK(x0, z0, x1, z1) { const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 12); for (let i = 1; i <= n; i++) if (!animLand(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n)) return false; return true; }
function makeAnimalObj(a) {
  const src = MODELS[a.kind]; if (!src) return null;
  const rig = buildAnimalRig(a.kind, src), g = new THREE.Group();
  g.rotation.order = 'YXZ'; g.scale.setScalar(ANIM_SCALE); g.add(rig.root); animalsG.add(g);
  return Object.assign(a, { rig, g, pos: new THREE.Vector3(), yaw: 0, spd: 0, ph: Math.random(), t: Math.random() * 10, aim: 0, deadT: -1, side: a.id % 2 ? 1 : -1, net: null, ai: null, poseSkip: 0 });
}
// first placement: worked out the same on every client from the match seed
function placeAnimals() {
  const R = animRand((room.seed ^ 0x5eed) >>> 0), list = [...animals.values()];
  const spot = (cx, cz, r) => { for (let k = 0; k < 60; k++) { const x = cx + (R() * 2 - 1) * r, z = cz + (R() * 2 - 1) * r; if (animLand(x, z)) return [x, z]; } return null; };
  const anywhere = () => { for (let k = 0; k < 400; k++) { const p = spot(0, 0, MAP_X - 150); if (p && (ISLE() || Math.abs(p[1]) < MAP_Z - 150)) return p; } return [BASES[0].x + 200, BASES[0].z]; };
  const trees = (world.trees || []).filter(t => animLand(t.x, t.z));
  const packs = {};
  for (const a of list) {
    let p;
    if (a.kind === 'dino') {
      if (!packs[a.grp]) { const t = trees.length ? trees[Math.floor(R() * trees.length)] : null; packs[a.grp] = t ? [t.x, t.z] : anywhere(); }
      p = spot(packs[a.grp][0], packs[a.grp][1], 30) || packs[a.grp];
    } else p = anywhere();
    a.pos.set(p[0], H(p[0], p[1]), p[1]); a.yaw = R() * TAU;
  }
}
function setupAnimals() {
  const key = room.seed + ':' + room.map;
  if (animKey === key && animals.size) { syncAnimals(); return; }
  clearAnimals(); animKey = key; sendVis();
  if (!room.animals || !room.animals.length) return;
  if (!modelsDone) { modelWaiters.push(() => { if (inGame && animKey === key) { animKey = null; setupAnimals(); } }); return; }
  for (const ra of room.animals) { const a = makeAnimalObj({ id: ra.id, kind: ra.kind, grp: ra.grp, hp: ra.hp, max: ra.max, alive: ra.alive }); if (a) animals.set(a.id, a); }
  placeAnimals();
  for (const ra of room.animals) { const a = animals.get(ra.id); if (a && ra.st) applyAnimalState(a, ra.st, true); if (a && !ra.alive) { a.alive = false; a.deadT = 9; } }
}
function syncAnimals() {
  if (!room.animals) return;
  for (const ra of room.animals) { const a = animals.get(ra.id); if (!a) continue; a.hp = ra.hp; if (!ra.alive && a.alive) killAnimal(a); }
}
function clearAnimals() { for (const a of animals.values()) animalsG.remove(a.g); animals.clear(); animKey = null; animalMk && (animalMk.style.display = 'none'); }
function applyAnimalState(a, s, snap) {
  a.net = { x: s[1], z: s[2], yaw: s[3], spd: s[4], aim: s[5] || 0, t: performance.now() };
  if (snap) { a.pos.set(s[1], H(s[1], s[2]), s[2]); a.yaw = s[3]; a.spd = s[4]; }
}
// tell the server whether this game is on screen, so a minimised tab never ends up moving the animals
const sendVis = () => socket.emit('avis', document.hidden);
document.addEventListener('visibilitychange', sendVis); socket.on('connect', sendVis);
socket.on('anst', list => { if (!inGame || animHost || !Array.isArray(list)) return; for (const s of list) { const a = animals.get(s[0]); if (a && a.alive) applyAnimalState(a, s, a.pos.distanceToSquared(_v1.set(s[1], a.pos.y, s[2])) > 2500); } });
socket.on('admg', d => {
  const a = animals.get(d.id); if (!a) return; a.hp = d.hp;
  if (animHost && a.alive) animalScared(a, d.by);
});
socket.on('adead', d => { const a = animals.get(d.id); if (a && a.alive) { a.hp = 0; killAnimal(a); if (d.by === myId) logMsg('<b style="color:#ffd54a">' + ANIM_NAME[a.kind] + '</b> — убит(а)'); } });
function killAnimal(a) {
  a.alive = false; a.deadT = 0; a.spd = 0; a.aim = 0;
  // fall away from whoever is looking, so the fall reads well
  const r = _v1.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw)); a.side = r.dot(_v2.copy(camera.position).sub(a.pos)) > 0 ? 1 : -1;
}
// a shot or a blast reached an animal (my own shot: report it)
function hitAnimal(a, k, pt, scale = 1) {
  if (!a.alive) return;
  const dmg = Math.round(((DMG[k] && (DMG[k].soldier ?? DMG[k].jeep)) || 10) * scale);
  if (dmg <= 0) return;
  socket.emit('ahit', { id: a.id, dmg, k });
}
function rayAnimal(o, d, a, maxT) {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw), hb = ANIM_BOX[a.kind];
  const ox = o[0] - a.pos.x, oz = o[2] - a.pos.z;
  const lo = [ox * c - oz * s, o[1] - a.pos.y, ox * s + oz * c], ld = [d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c];
  const t = rayBox(lo, ld, { x: 0, z: 0, hx: hb[0], hz: hb[3], y0: hb[1], y1: hb[2] });
  return t !== null && t <= maxT ? t : null;
}
// ── the host's brains ──
function animalScared(a, by) {
  const ai = a.ai || (a.ai = {}); const p = by && room.players.find(q => q.id === by), v = p && p.vid && vehicles.get(p.vid);
  const from = v ? v.pos : camera.position, ang = Math.atan2(a.pos.x - from.x, a.pos.z - from.z);
  if (a.kind === 'goose') return;
  const flee = (o, dist) => { for (let k = 0; k < 10; k++) { const aa = ang + (Math.random() - 0.5) * 1.4, x = o.pos.x + Math.sin(aa) * dist, z = o.pos.z + Math.cos(aa) * dist; if (animLand(x, z)) { o.ai = Object.assign(o.ai || {}, { tx: x, tz: z, mode: 'run', wait: 0, scared: 6 }); return; } } };
  if (a.kind === 'dog') flee(a, 120 + Math.random() * 80);
  else { const lead = [...animals.values()].find(o => o.kind === 'dino' && o.grp === a.grp && o.alive && !o.follow) || a; flee(lead, 150 + Math.random() * 100); }
}
function animalBrain(a, dt) {
  const ai = a.ai || (a.ai = { tx: a.pos.x, tz: a.pos.z, mode: 'idle', wait: Math.random() * 4 });
  const G = ANIM_GAIT[a.kind];
  // dinosaurs move as a pack: the first one alive leads, the rest keep their places around it
  if (a.kind === 'dino') {
    const lead = [...animals.values()].find(o => o.kind === 'dino' && o.grp === a.grp && o.alive);
    a.follow = lead !== a ? lead : null;
    if (a.follow) {
      const i = a.id - lead.id, sx = (i % 2 ? 1 : -1) * (3 + i * 1.3) * ANIM_SCALE, sz = -3.5 * i * ANIM_SCALE;
      const c = Math.cos(lead.yaw), s = Math.sin(lead.yaw);
      ai.tx = lead.pos.x + sx * c + sz * s; ai.tz = lead.pos.z - sx * s + sz * c;
      const d = Math.hypot(ai.tx - a.pos.x, ai.tz - a.pos.z);
      const want = d < 3 ? 0 : Math.min(G.run * 1.05, lead.spd + Math.max(0, d - 2) * 0.6 + (lead.spd < 0.3 && d > 2 ? G.walk : 0));
      return steer(a, ai, want, dt);
    }
  }
  if (a.kind === 'goose') {
    // guard duty: anyone (a machine with somebody in it, or a soldier) within 20 m gets one round, once per visit
    ai.shot = ai.shot || new Map();
    ai.look = (ai.look || 0) - dt;
    if (ai.look <= 0 && !ai.tgt) {
      ai.look = 0.25;
      for (const v of vehicles.values()) {
        const d = v.pos.distanceTo(a.pos);
        if (ai.shot.has(v.vid) && d > GOOSE_R + 10) ai.shot.delete(v.vid);
        if (!v.alive || v.dead || !(v.driver || v.gunner) || ai.shot.has(v.vid) || d > GOOSE_R) continue;
        ai.tgt = v.vid; ai.aimT = 0; ai.shot.set(v.vid, 1); break;
      }
    }
    if (ai.tgt) {
      const v = vehicles.get(ai.tgt);
      ai.aimT += dt;
      if (v) a.yaw = turnTo(a.yaw, Math.atan2(v.pos.x - a.pos.x, v.pos.z - a.pos.z), 3.5 * dt);
      a.spd = Math.max(0, a.spd - 4 * dt); a.aim = Math.min(1, a.aim + dt / 0.5);
      if (ai.aimT >= GOOSE_AIM && !ai.fired) { ai.fired = true; if (v && v.alive) socket.emit('gfire', { g: a.id, vid: v.vid }); }
      if (ai.aimT > GOOSE_AIM + 1.6 || !v) { ai.tgt = null; ai.fired = false; }
      return;
    }
    a.aim = Math.max(0, a.aim - dt / 0.6);
  }
  ai.wait -= dt; if (ai.scared) ai.scared -= dt;
  const d = Math.hypot(ai.tx - a.pos.x, ai.tz - a.pos.z);
  if (ai.mode !== 'idle' && d < (ai.mode === 'run' ? 8 : 4)) { ai.mode = 'idle'; ai.wait = a.kind === 'goose' ? 3 + Math.random() * 9 : 1 + Math.random() * (a.kind === 'dog' ? 6 : 10); }
  if (ai.mode === 'idle' && ai.wait <= 0) {
    // somewhere new: dogs roam far and often break into a run; the pack strolls between the trees; the goose potters about
    const runP = a.kind === 'dog' ? 0.35 : a.kind === 'dino' ? 0.2 : 0.05;
    const [r0, r1] = a.kind === 'dog' ? [40, 260] : a.kind === 'dino' ? [60, 300] : [15, 70];
    const home = a.kind === 'goose' ? (ai.home || (ai.home = [a.pos.x, a.pos.z])) : null;
    for (let k = 0; k < 12; k++) {
      let x, z;
      if (a.kind === 'dino' && world.trees && world.trees.length && k < 8) { const t = world.trees[Math.floor(Math.random() * world.trees.length)]; if (Math.hypot(t.x - a.pos.x, t.z - a.pos.z) > r1 * 1.6) continue; x = t.x + (Math.random() - 0.5) * 30; z = t.z + (Math.random() - 0.5) * 30; }
      else { const ang = Math.random() * TAU, r = r0 + Math.random() * (r1 - r0), cx = home ? home[0] : a.pos.x, cz = home ? home[1] : a.pos.z; x = cx + Math.sin(ang) * r; z = cz + Math.cos(ang) * r; }
      if (animLand(x, z) && animPathOK(a.pos.x, a.pos.z, x, z)) { ai.tx = x; ai.tz = z; ai.mode = Math.random() < runP ? 'run' : 'walk'; break; }
    }
    if (ai.mode === 'idle') ai.wait = 1;
  }
  steer(a, ai, ai.mode === 'idle' ? 0 : ai.mode === 'run' ? G.run * (0.85 + (a.id % 5) * 0.04) : G.walk, dt);
}
function turnTo(y, want, max) { let dy = ((want - y + Math.PI) % TAU + TAU) % TAU - Math.PI; return y + Math.max(-max, Math.min(max, dy)); }
function steer(a, ai, want, dt) {
  const G = ANIM_GAIT[a.kind], d = Math.hypot(ai.tx - a.pos.x, ai.tz - a.pos.z);
  if (want > 0 && d > 1.5) {
    const ang = Math.atan2(ai.tx - a.pos.x, ai.tz - a.pos.z), off = Math.abs(((ang - a.yaw + Math.PI) % TAU + TAU) % TAU - Math.PI);
    a.yaw = turnTo(a.yaw, ang, G.turn * dt * (a.spd > 4 ? 0.7 : 1));
    want *= Math.max(0.25, Math.cos(Math.min(off, 1.3)));             // slow down into a sharp turn
  } else want = 0;
  const acc = want > a.spd ? (a.kind === 'dog' ? 6 : 4) : 5;
  a.spd += Math.max(-acc * dt, Math.min(acc * dt, want - a.spd));
  const nx = a.pos.x + Math.sin(a.yaw) * a.spd * dt, nz = a.pos.z + Math.cos(a.yaw) * a.spd * dt;
  if (a.spd > 0.01) { if (animLand(nx, nz)) { a.pos.x = nx; a.pos.z = nz; } else { a.spd = 0; if (ai) { ai.mode = 'idle'; ai.wait = 0.3; } } }
}
// ── every frame, every client ──
let animalMk = null;
function updateAnimals(dt, now) {
  if (!animals.size) return;
  animHost = !!room && (room.animHost || room.hostId) === myId && room.state === 'playing';
  const cam = camera.position;
  for (const a of animals.values()) {
    if (a.alive) {
      if (animHost) animalBrain(a, dt);
      else if (a.net) {
        // follow the host's stream, predicting along the heading in between packets
        const n = a.net, age = Math.min(0.5, (now - n.t) / 1000);
        const px = n.x + Math.sin(n.yaw) * n.spd * age, pz = n.z + Math.cos(n.yaw) * n.spd * age, k = 1 - Math.exp(-6 * dt);
        a.pos.x += (px - a.pos.x) * k; a.pos.z += (pz - a.pos.z) * k;
        a.yaw = turnTo(a.yaw, n.yaw, 4 * dt); a.spd += (n.spd - a.spd) * k; a.aim += ((n.aim ? 1 : 0) - a.aim) * Math.min(1, dt * 3);
      }
    } else a.deadT += dt;
    // corpses stay a while, then sink away
    if (!a.alive && a.deadT > 45) { a.g.visible = false; continue; }
    a.pos.y = H(a.pos.x, a.pos.z) - (!a.alive && a.deadT > 40 ? (a.deadT - 40) * 0.7 : 0);
    const dist = a.pos.distanceTo(cam);
    a.g.visible = dist < 650;
    if (!a.g.visible) continue;
    a.g.position.copy(a.pos); a.g.rotation.y = a.yaw;
    // lie along the slope (only four-legged and the raptor; the goose stays upright)
    if (a.kind !== 'goose') { const L = (a.kind === 'dog' ? 0.5 : 1.0) * ANIM_SCALE, f = H(a.pos.x + Math.sin(a.yaw) * L, a.pos.z + Math.cos(a.yaw) * L), b = H(a.pos.x - Math.sin(a.yaw) * L, a.pos.z - Math.cos(a.yaw) * L); a.g.rotation.x += ((-Math.atan2(f - b, 2 * L)) - a.g.rotation.x) * Math.min(1, dt * 6); }
    const gs = a.spd / ANIM_FAST; a.ph = (a.ph + dt * a.spd / ANIM_SCALE / ANIM_STRIDE[a.kind](gs)) % 1; a.t += dt;
    // far away: pose less often
    if (dist > 220 && (a.poseSkip = (a.poseSkip + 1) % 3)) continue;
    if (!a.alive) { if (!a.deadDone) { const k = Math.min(1, a.deadT / (a.kind === 'dino' ? 1.3 : 1.05)); poseDead(a.rig, a.kind, k, a.side); a.deadDone = k >= 1; } continue; }
    if (a.kind === 'dog') poseDog(a.rig, a.ph, gs, a.t); else if (a.kind === 'dino') poseDino(a.rig, a.ph, gs, a.t); else poseGoose(a.rig, a.ph, gs, a.t, a.aim);
  }
  if (animHost) {
    animSendT -= dt;
    if (animSendT <= 0) {
      animSendT = 0.2;
      const list = []; for (const a of animals.values()) if (a.alive) list.push([a.id, +a.pos.x.toFixed(1), +a.pos.z.toFixed(1), +a.yaw.toFixed(2), +a.spd.toFixed(1), a.aim > 0.5 ? 1 : 0]);
      socket.emit('anst', list);
    }
  }
  crushAnimals();
}
// running one over with a machine
const crushT = new Map();
function crushAnimals() {
  const v = myVehicle(); if (!v || !v.alive || mySeat === 1 || v.type === 'plane' || v.type === 'drone' || v.type === 'ship' || v.type === 'soldier' || Math.abs(v.speed || 0) < 3) return;
  const hb = HITBOX[v.skin || v.type] || HITBOX[v.type], r = Math.max(hb[0], hb[3]) * 0.8;
  for (const a of animals.values()) {
    if (!a.alive || Math.abs(a.pos.x - v.pos.x) > r + 2 || Math.abs(a.pos.z - v.pos.z) > r + 2 || a.pos.distanceTo(v.pos) > r + ANIM_BOX[a.kind][0] + 0.4) continue;
    if (performance.now() - (crushT.get(a.id) || 0) < 1000) continue;
    crushT.set(a.id, performance.now());
    socket.emit('ahit', { id: a.id, dmg: v.type === 'tank' ? 999 : Math.round(Math.abs(v.speed) * 6), k: 'crush' });
  }
}
// the goose's single shot: a tracer from his rifle to the target, and the crack of a big rifle
socket.on('gshot', d => {
  const a = animals.get(d.g), v = vehicles.get(d.vid); if (!a || !v) return;
  a.aim = 1;
  a.g.updateMatrixWorld(true);
  const o = a.rig.muzzle ? a.rig.muzzle.getWorldPosition(new THREE.Vector3()) : a.pos.clone().setY(a.pos.y + 0.8);
  const to = v.pos.clone(); to.y += v.type === 'soldier' ? 1.3 : 1.2;
  o.y = Math.max(o.y, a.pos.y + 0.5);
  const dir = to.clone().sub(o).normalize();
  spawnShot('ak', o, dir.clone().multiplyScalar(700), false, null);
  particles.muzzle(o, dir);
  audio.at('shoot', o, 1.6, 0.62, 1600);
  if (v.vid === myVid) logMsg('<b style="color:#ffd54a">Гусь-снайпер</b> выстрелил в вас!');
});
// the marker of an animal under the crosshair: name and a yellow health bar
function updateAnimalMarker() {
  if (!animalMk) { animalMk = document.createElement('div'); animalMk.className = 'mk an'; animalMk.innerHTML = '<span></span><div class="bar"><i></i></div>'; $('markers').appendChild(animalMk); }
  const a = mode === 'drive' && aimHit && aimHit.kind === 'animal' ? aimHit.a : null;
  if (a && a.alive) { animalMk.a = a; animalMk.t = performance.now(); }
  const m = animalMk.a;
  if (!m || !m.alive || !inGame || mode !== 'drive' || performance.now() - animalMk.t > 180 || !m.g.visible) { animalMk.style.display = 'none'; return; }
  const p = project(_v1.copy(m.pos).setY(m.pos.y + ANIM_BOX[m.kind][2] + 0.7));
  if (!p) { animalMk.style.display = 'none'; return; }
  const v = myVehicle(), dist = v ? m.pos.distanceTo(v.pos) : 0;
  animalMk.style.display = 'block'; animalMk.style.left = p[0] + 'px'; animalMk.style.top = p[1] + 'px';
  animalMk.firstChild.textContent = ANIM_NAME[m.kind] + ' · ' + Math.round(dist) + ' м';
  animalMk.querySelector('i').style.width = Math.max(0, Math.round(m.hp / m.max * 100)) + '%';
}
// ═══════════ AH-64D APACHE: attack helicopter (a plane with skin 'heli') ═══════════
// Flies like a helicopter: the mouse points the nose (turn and pitch), W pulls it along the nose (nose down = faster,
// and it dives), S brakes / backs up, A/D slide sideways, E climbs, R descends.
// Weapons where the real one has them: the 30 mm chain gun in the chin turret follows the sight (the mouse),
// the two Hydra 70 rocket pods on the inner pylons fire along the nose, and the Hellfire rails on the outer
// pylons launch anti-tank missiles that home on a target held in the sight for 1.5 s.
const HELI = {
  S: 7.1,                                    // model units → metres (17.7 m rotor tip to tail, like the real AH-64D)
  VF: 70, VB: 14, VS: 22, VUP: 11, VDN: 9,   // forward / back / sideways / climb / descent, m/s (nose down: up to 1.7× VF)
  PMIN: -0.55, PMAX: 0.4,                    // how far the mouse tips the nose down / up
  YAW: 1.5, LOAD_T: 30, HYDRA: 38, HELL: 8,
  GUN_RATE: 0.1, HYDRA_RATE: 0.16, HELL_RATE: 0.7,
};
const isHeli = v => !!v && v.skin === 'heli';
// pads: two per base, out on the far side from the runway (team 1 mirrored in x)
const HELIPADS = [[-1430, 250], [-1430, 205]];
const nearHelipad = (x, z, m) => HELIPADS.some(([px, pz]) => Math.hypot(Math.abs(x) - Math.abs(px), z - pz) < 11 + m);
// model points (model units, nose +x, left +z, up +y) → the vehicle's frame (nose +z, left +x, wheels at y = -1.9)
const heliPt = (mx, my, mz) => new THREE.Vector3(-mz * HELI.S, (my + 0.3416) * HELI.S - 1.9, mx * HELI.S);
DRESS.heli = function (v, col) {
  const g = v.g;
  const holder = fitModel('heli', { len: 2.5 * HELI.S, rotY: -Math.PI / 2, y: -1.9 }), lo = fitLike(holder, 'heli_lo');
  if (!holder) return;
  hideProc(g, [v.flame, v.core]);
  g.add(holder); g.updateMatrixWorld(true); v.mats = ownMats(holder, col, 0.08);
  // the main rotor and the tail rotor turn about their own hubs
  const pivot = (re, axis) => {
    const parts = []; holder.traverse(o => { if (o.isMesh && re.test(o.name)) parts.push(o); });
    if (!parts.length) return null;
    const bb = new THREE.Box3(); for (const p of parts) bb.expandByObject(p);
    const pv = new THREE.Group(); g.add(pv); pv.position.copy(g.worldToLocal(bb.getCenter(new THREE.Vector3())));
    g.updateMatrixWorld(true); for (const p of parts) pv.attach(p);
    pv.userData.axis = axis; return pv;
  };
  v.rotor = pivot(/^K_rotor/, 'y'); v.tailRotor = pivot(/^K_tail/, 'x');
  v.heli = true;
  v.gear = new THREE.Group(); g.add(v.gear);                     // fixed wheels: nothing folds away
  v.flame.visible = v.core.visible = false; v.noFlame = true;
  v.bombs.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  v.missiles.forEach(b => b.traverse(o => { if (o.isMesh) o.visible = false; }));
  // muzzles: chin gun turret, Hydra pods (inner pylons), Hellfire rails (outer pylons)
  v.chin = heliPt(0.58, -0.28, 0);
  v.pods = [heliPt(0.41, -0.245, 0.15), heliPt(0.41, -0.245, -0.15)];
  v.rails = [heliPt(0.42, -0.24, 0.25), heliPt(0.42, -0.24, -0.25)];
  mergeStatic(holder);
  addLod(v, g, [holder], lo, col, 0.08, [v.rotor, v.tailRotor].filter(Boolean));
};
// the rotors, for every helicopter on screen: full speed in the air or with the engines spooled up
function animHeli(v, dt) {
  const vis = v.vis;
  vis.rpm = (vis.rpm || 0) + (((v.air || v.f1) ? 1 : Math.min(1, v.f2 || 0)) - (vis.rpm || 0)) * Math.min(1, dt * 0.8);
  if (vis.rotor) vis.rotor.rotation.y -= dt * 30 * vis.rpm;
  if (vis.tailRotor) vis.tailRotor.rotation.x += dt * 140 * vis.rpm;
}
// helipads: a dark disc, a yellow ring and a white H
function buildHelipads(team) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const c = cv.getContext('2d');
  c.fillStyle = '#3a3d3c'; c.beginPath(); c.arc(128, 128, 126, 0, TAU); c.fill();
  c.strokeStyle = '#e8b53a'; c.lineWidth = 9; c.beginPath(); c.arc(128, 128, 108, 0, TAU); c.stroke();
  c.fillStyle = '#f2f0e8'; c.fillRect(82, 66, 22, 124); c.fillRect(152, 66, 22, 124); c.fillRect(82, 117, 92, 22);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, transparent: true, polygonOffset: true, polygonOffsetFactor: -2 });
  const out = [];
  for (const [x, z] of HELIPADS) {
    const px = team ? -x : x, m = new THREE.Mesh(new THREE.CircleGeometry(11, 40), mat);
    m.rotation.x = -Math.PI / 2; m.rotation.z = team ? -Math.PI / 2 : Math.PI / 2;
    m.position.set(px, Math.max(H(px, z), 0) + 0.06, z); m.receiveShadow = true; out.push(m);
  }
  return out;
}
// height gained or lost from flying with the nose tipped (level ±6° holds height)
const pitchVy = v => { const p = Math.abs(v.p) < 0.1 ? 0 : v.p - Math.sign(v.p) * 0.1; return v.fs > 0 ? v.fs * Math.sin(p) * 0.45 : 0; };
let heliGunT = 0, heliPodT = 0, heliRailT = 0;
function driveHeli(v, dt, frozen) {
  const k = chatOpen ? {} : keys;
  const fw = (k.KeyW || k.ArrowUp ? 1 : 0) - (k.KeyS || k.ArrowDown ? 1 : 0);
  const st = (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0);
  const ud = (k.KeyE ? 1 : 0) - (k.KeyR ? 1 : 0);
  const ground = Math.max(H(v.pos.x, v.pos.z), 0);
  // the turbines: they spool up with E and idle down when it sits on the ground with nothing pressed
  v.thr += ((v.air || ud > 0 ? 1 : 0.15) - v.thr) * Math.min(1, dt * (v.air ? 2 : 0.9));
  v.f2 = v.thr;
  const right = _v5.set(-Math.cos(v.h), 0, Math.sin(v.h));
  if (!v.air) {
    v.fs = v.ss = v.vy = 0; v.speed = 0;
    v.pos.y = ground + 1.9;
    const gf = groundFollow(v, v.pos.x, v.pos.z, 5, 2);
    v.p += (gf.p - v.p) * Math.min(1, dt * 6); v.r += (gf.r - v.r) * Math.min(1, dt * 6);
    if (!frozen) v.h = wrap(v.h + Math.max(-0.7 * dt, Math.min(0.7 * dt, wrap(camYaw - v.h) * 2 * dt)));   // turns on its wheels, slowly
    if (H(v.pos.x, v.pos.z) < -0.5) return crashMine(v, 'water');
    if (ud > 0 && v.thr > 0.75 && !frozen) { v.air = true; v.vy = 3; logMsg('Взлёт! Мышь — нос (разворот, наклон) · <b>W</b> — тяга по носу · <b>S</b> — тормоз · <b>A/D</b> — вбок · <b>E</b> — вверх · <b>R</b> — вниз'); }
    else if (ud > 0) warnText = 'РАСКРУТКА ВИНТА ' + Math.round(v.thr / 0.75 * 100) + '%';
    else warnText = warnText || 'E — ВЗЛЁТ';
  } else {
    // the mouse flies it: the nose turns and tips after the sight
    if (!frozen) v.h = wrap(v.h + Math.max(-HELI.YAW, Math.min(HELI.YAW, wrap(camYaw - v.h) * 2.4)) * dt);
    const wantP = frozen ? 0 : Math.max(HELI.PMIN, Math.min(HELI.PMAX, camPitch + 0.08));
    v.p += (wantP - v.p) * Math.min(1, dt * 2.6);
    // close to the ground the descent eases off by itself (a gentle touch-down even with R held)
    const agl0 = v.pos.y - 1.9 - ground;
    const dive = Math.max(0, -v.p) / -HELI.PMIN;                                           // 0 level … 1 nose fully down
    const tf = fw > 0 ? HELI.VF * (1 + 0.7 * dive) : fw < 0 ? -HELI.VB : 0;
    const ts = st * HELI.VS, tv = ud > 0 ? HELI.VUP : ud < 0 ? -Math.min(HELI.VDN, 1.8 + Math.max(0, agl0) * 0.35) : 0;
    // W pulls along the nose; let go and it coasts to a hover; climbing nose-up bleeds speed
    v.fs = (v.fs || 0) + (tf - (v.fs || 0)) * Math.min(1, dt * (fw > 0 ? 0.6 : fw < 0 ? 1.1 : 0.35));
    if (v.p > 0 && v.fs > 0) v.fs -= Math.sin(v.p) * 9 * dt;
    v.ss = (v.ss || 0) + (ts - (v.ss || 0)) * Math.min(1, dt * 1.3);
    v.vy = (v.vy || 0) + (tv - (v.vy || 0)) * Math.min(1, dt * 2.2);
    v.speed = Math.hypot(v.fs, v.ss);
    v.r += ((v.ss / HELI.VS) * 0.32 + wrap(camYaw - v.h) * -0.2 - v.r) * Math.min(1, dt * 3);
    if (!frozen) {
      const cp = Math.cos(v.p), pv = pitchVy(v);
      v.pos.x += (Math.sin(v.h) * v.fs * cp + right.x * v.ss) * dt;
      v.pos.z += (Math.cos(v.h) * v.fs * cp + right.z * v.ss) * dt;
      v.pos.y += (v.vy + pv) * dt;                                                        // nose down + W: it dives (nose up: climbs)
    }
    if (v.pos.y > 1100) v.pos.y = 1100;
    if (Math.abs(v.pos.x) > MAP_X + 200 || Math.abs(v.pos.z) > MAP_Z + 250) warnText = 'ВЕРНИТЕСЬ В ЗОНУ БОЯ';
    const g2 = Math.max(H(v.pos.x, v.pos.z), 0), agl = v.pos.y - 1.9 - g2;
    // buildings and hangars
    for (const b of boxesIn(v.pos.x - 6, v.pos.z - 6, v.pos.x + 6, v.pos.z + 6)) {
      if (Math.abs(v.pos.x - b.x) < b.hx + 5 && Math.abs(v.pos.z - b.z) < b.hz + 5 && v.pos.y - 1.9 < b.y1 && v.pos.y + 2.5 > b.y0) {
        if (v.speed > 14 || v.vy < -6) return crashMine(v, 'crash');
        v.pos.x -= (Math.sin(v.h) * v.fs + right.x * v.ss) * dt * 1.5; v.pos.z -= (Math.cos(v.h) * v.fs + right.z * v.ss) * dt * 1.5; v.fs *= -0.3; v.ss *= -0.3;
      }
    }
    if (agl < 30 && (v.vy + pitchVy(v)) < -8) warnText = 'ЗЕМЛЯ! НОС ВВЕРХ · R — ПЛАВНАЯ ПОСАДКА';
    if (agl <= 0) {
      // touching the ground: slow and level is a landing; fast or on a steep slope is a crash
      const gf = groundFollow(v, v.pos.x, v.pos.z, 5, 2);
      if (H(v.pos.x, v.pos.z) < -0.3) return crashMine(v, 'water');
      if (v.vy + pitchVy(v) < -7 || v.speed > 20 || Math.abs(gf.p) > 0.3 || Math.abs(gf.r) > 0.3) return crashMine(v, 'crash');
      v.pos.y = g2 + 1.9;
      if (ud <= 0) { v.air = false; v.fs = v.ss = v.vy = 0; v.p = gf.p; logMsg('Посадка'); }
      else v.vy = Math.max(v.vy, 0);
    }
  }
  v.f1 = v.air ? 1 : 0;
  // weapons
  v.aimYaw = camYaw; v.aimPitch = camPitch;
  heliGunT = Math.max(0, heliGunT - dt); heliPodT = Math.max(0, heliPodT - dt); heliRailT = Math.max(0, heliRailT - dt);
  if (!chatOpen && !frozen) {
    v.vis.g.updateMatrixWorld(true);
    const M = v.vis.g.matrixWorld;
    // chain gun: the turret follows the sight, but only so far round (±110°) and down to 60° below the body
    if (mouseFire && heliGunT <= 0) {
      const rel = wrap(camYaw - v.h);
      if (Math.abs(rel) < 1.92 && camPitch - v.p > -1.05 && camPitch - v.p < 0.35) {
        heliGunT = HELI.GUN_RATE;
        const o = _v1.copy(v.vis.chin).applyMatrix4(M).clone();
        const dir = _v2.copy(aimPt).sub(o).normalize().clone();
        dir.x += (Math.random() - .5) * 0.012; dir.y += (Math.random() - .5) * 0.012; dir.z += (Math.random() - .5) * 0.012; dir.normalize();
        o.addScaledVector(dir, 1.6);
        fireShot('chain', o, dir);
        particles.mgflash(o, dir); audio.play('shoot', 0.3, 0, 1.5);
      } else warnText = warnText || 'ПУШКА НЕ ДОСТАЁТ — ПОВЕРНИТЕ ВЕРТОЛЁТ';
    }
    // Hydra pods: fixed to the pylons, they fire along the nose (the pods tilt a little: from 15° down to 4° up)
    if (keys.Space && heliPodT <= 0) {
      if (v.bombs > 0) {
        heliPodT = HELI.HYDRA_RATE; v.bombs--; v.podSide = 1 - (v.podSide || 0);
        const o = _v1.copy(v.vis.pods[v.podSide]).applyMatrix4(M).clone();
        const el = Math.max(v.p - 0.26, Math.min(v.p + 0.07, camPitch));
        const dir = fwd(v.h + (Math.random() - .5) * 0.02, el + (Math.random() - .5) * 0.02, new THREE.Vector3());
        fireShot('hydra', o, dir, { inherit: _v3.set(Math.sin(v.h) * v.fs, v.vy || 0, Math.cos(v.h) * v.fs) });
        particles.muzzle(o, dir); audio.play('shoot', 0.3, 0, 0.7);
      } else if (heliPodT <= 0) { heliPodT = 1; logMsg('Ракеты Hydra кончились — сядьте на своей базе'); }
    }
  }
  // Hellfire: hold an enemy in the sight 1.5 s (laser lock through the turret sight), then ПКМ
  let best = null, bs = Infinity;
  const cdir = fwd(camYaw, camPitch, _v3);
  for (const o of vehicles.values()) {
    if (!o.alive || o.dead || o.team === v.team || o.type === 'soldier') continue;
    const d0 = o.pos.distanceTo(v.pos); if (d0 > 2000 || d0 < 30) continue;
    const dx = o.pos.x - camera.position.x, dy = o.pos.y + 1.5 - camera.position.y, dz = o.pos.z - camera.position.z, d = Math.hypot(dx, dy, dz);
    const ang = Math.acos(Math.max(-1, Math.min(1, (dx * cdir.x + dy * cdir.y + dz * cdir.z) / d)));
    if (ang > 0.07) continue;
    const sc = ang + d0 / 30000 - (o.vid === lockVid ? 0.03 : 0);
    if (sc < bs) { bs = sc; best = o; }
  }
  if (best && !canSee(camera.position, best)) best = null;
  if (best && best.vid === lockVid) lockT += dt; else { lockVid = best ? best.vid : null; lockT = 0; }
  const lockedOn = lockVid && lockT >= LOCK_TIME;
  if (lockedOn) { lockSendT -= dt; if (lockSendT <= 0) { lockSendT = 1; socket.emit('lockon', lockVid); } } else lockSendT = 0;
  lockBeep -= dt;
  if (lockVid && lockBeep <= 0 && v.rk > 0) { audio.tone(lockedOn ? 1250 : 760, lockedOn ? 0.12 : 0.05, 0.035); lockBeep = lockedOn ? 0.16 : 0.32; }
  if (mouseAlt && heliRailT <= 0 && !chatOpen && !frozen) {
    if (v.rk > 0) {
      heliRailT = HELI.HELL_RATE; v.rk--; v.railSide = 1 - (v.railSide || 0);
      v.vis.g.updateMatrixWorld(true);
      const o = _v1.copy(v.vis.rails[v.railSide]).applyMatrix4(v.vis.g.matrixWorld).clone();
      const dir = lockedOn ? _v2.copy(vehicles.get(lockVid).pos).sub(o).normalize().clone() : _v2.copy(aimPt).sub(o).normalize().clone();
      fireShot('hellfire', o, dir, { tv: lockedOn ? lockVid : null });
      audio.play('shoot', 0.4, 0, 0.5);
      logMsg(lockedOn ? 'Hellfire с наведением: <b style="color:#ff7a68">' + vName(vehicles.get(lockVid)) + '</b>' : 'Hellfire без захвата — летит в точку прицела');
    } else { heliRailT = 1; logMsg('Hellfire кончились — сядьте на своей базе'); }
  }
  // rearm and repair: landed and still in the home base for 30 s
  const hurt = v.hp < v.max;
  if (!v.air && inOwnBase(v) && (v.bombs < HELI.HYDRA || v.rk < HELI.HELL || flares < 3 || hurt)) {
    v.loadT += dt;
    v.fixT = (v.fixT || 0) - dt;
    if (hurt && v.fixT <= 0) { v.fixT = 1; socket.emit('pfix'); }
    const blocked = hurt && v.repairBlock > performance.now();
    warnText = (hurt ? (blocked ? 'РЕМОНТ ОСТАНОВЛЕН (ОБСТРЕЛ) · ' : 'РЕМОНТ ' + Math.round(v.hp / v.max * 100) + '% · ') : '') + 'ЗАГРУЗКА РАКЕТ: ' + Math.ceil(HELI.LOAD_T - v.loadT) + ' с';
    if (v.loadT >= HELI.LOAD_T) { v.bombs = HELI.HYDRA; v.rk = HELI.HELL; flares = 3; v.loadT = 0; audio.play('energy', 0.7); centerMsg(hurt ? 'ВООРУЖЕНИЕ ЗАГРУЖЕНО' : 'ВЕРТОЛЁТ ГОТОВ', HELI.HYDRA + ' Hydra · ' + HELI.HELL + ' Hellfire' + (hurt ? '' : ' · прочность 100%'), 1800, '#9bff7a'); }
  } else v.loadT = 0;
  flareCd = Math.max(0, flareCd - dt);
  audio.heli(v.thr, Math.min(1, v.speed / HELI.VF));
}
// HUD: the gun sight (where the turret aims), where the rockets go, and the Hellfire lock
function drawHeliSight(c, v) {
  const pa = project(_v1.copy(aimPt));
  if (pa) { ring(c, pa[0], pa[1], 9, 'rgba(255,255,255,.9)', 1.5); c.fillStyle = 'rgba(255,255,255,.9)'; c.fillRect(pa[0] - 1, pa[1] - 1, 2, 2); }
  if (v.bombs > 0) {
    const el = Math.max(v.p - 0.26, Math.min(v.p + 0.07, camPitch)), fd = fwd(v.h, el, _v2);
    _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z; _d3[0] = fd.x; _d3[1] = fd.y; _d3[2] = fd.z;
    const gh = castRay(_o3, _d3, 1800, myVid, { step: 8 });
    const pr = project(_v1.set(_o3[0] + fd.x * (gh ? gh.t : 900), _o3[1] + fd.y * (gh ? gh.t : 900), _o3[2] + fd.z * (gh ? gh.t : 900)));
    if (pr) { c.strokeStyle = '#ffb03a'; c.lineWidth = 2; c.beginPath(); c.rect(pr[0] - 7, pr[1] - 7, 14, 14); c.stroke(); c.fillStyle = '#ffb03a'; c.font = '800 9px Unbounded'; c.textAlign = 'center'; c.fillText('HYDRA', pr[0], pr[1] + 22); }
  }
  drawLock(c, v);
}
// ═══════════ TREES: the two tree models, mixed at random ═══════════
// near the camera: the full models, instanced per 250 m cell; further out: a cut-out picture of the same tree
// on two crossed quads (rendered once from the model), so thousands of trees stay cheap
const TREE_FLAT = true;        // lowest quality: every tree is the flat cut-out picture, at any distance
const TREE_CELL = 40; let TREE_NEAR = 60; var TREE_NEAR_T = null;
const TREE_KINDS = [];
function floatGeo(src) {
  const g = new THREE.BufferGeometry(), get = ['getX', 'getY', 'getZ', 'getW'];
  for (const n of ['position', 'normal', 'uv']) {
    const a = src.attributes[n]; if (!a) continue;
    const arr = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a[get[k]](i);
    g.setAttribute(n, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (src.index) g.setIndex(Array.from(src.index.array));
  return g;
}
function prepTrees() {
  for (const [name, h0, h1] of [['tree2', 10, 17]]) {            // pines only
    const src = MODELS[name]; if (!src) continue;
    src.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(src), size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
    const unit = 1 / size.y;                                   // geometry for a tree 1 m tall, base at the origin
    const parts = [];
    src.traverse(o => {
      if (!o.isMesh) return;
      const geo = floatGeo(o.geometry);
      geo.applyMatrix4(o.matrixWorld); geo.translate(-c.x, -b.min.y, -c.z); geo.scale(unit, unit, unit);
      geo.computeBoundingSphere();
      const mat = o.material.clone(); mat.envMapIntensity = 0.5;
      if (mat.map) mat.alphaTest = Math.max(mat.alphaTest, 0.4);
      camFade(mat, 3, 10);
      parts.push({ geo, mat });
    });
    // impostor: orthographic side and top views of the tree, rendered once
    const S = Math.max(size.x, size.z, size.y), T = Math.max(size.x, size.z);
    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xe4ecf2, 0x8a8a78, 2.6));
    const dl = new THREE.DirectionalLight(0xfff0d8, 1.4); dl.position.set(0.6, 1, 0.8); sc.add(dl);
    sc.add(src.clone(true));
    const snap = cam => {
      const rt = new THREE.WebGLRenderTarget(256, 256);
      rt.texture.generateMipmaps = true; rt.texture.minFilter = THREE.LinearMipmapLinearFilter; rt.texture.anisotropy = 4;
      const prevRT = renderer.getRenderTarget(), prevCol = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
      renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam);
      renderer.setRenderTarget(prevRT); renderer.setClearColor(prevCol, prevA);
      return GFX.treeLight(new THREE.MeshBasicMaterial({ map: rt.texture, alphaTest: 0.45, side: THREE.DoubleSide, color: 0xd8d8d8 }));
    };
    const side = new THREE.OrthographicCamera(-S / 2, S / 2, S, 0, 0.1, S * 10);
    side.position.set(c.x, b.min.y, c.z + S * 3); side.lookAt(c.x, b.min.y, c.z);
    const top = new THREE.OrthographicCamera(-T / 2, T / 2, T / 2, -T / 2, 0.1, size.y * 4);
    top.up.set(0, 0, -1); top.position.set(c.x, b.max.y + size.y, c.z); top.lookAt(c.x, b.min.y, c.z);
    const sideMat = snap(side), topMat = snap(top);
    const w = S * unit, tw = T * unit, quads = [];
    for (const ry of [0, Math.PI / 2]) { const q = new THREE.PlaneGeometry(w, w); q.translate(0, w / 2, 0); q.rotateY(ry); quads.push(q); }
    const tq = new THREE.PlaneGeometry(tw, tw); tq.rotateX(-Math.PI / 2); tq.translate(0, 0.62, 0); quads.push(tq);
    const ig = mergeGeometries(quads, true);
    const nr = ig.attributes.normal; for (let i = 0; i < nr.count; i++) nr.setXYZ(i, 0, 1, 0);
    const imat = [sideMat, sideMat, topMat];
    TREE_KINDS.push({ parts, imp: { geo: ig, mat: imat }, h0, h1 });
  }
  treeTint();
}
// the cut-out trees ignore the light: dim them on the night map
function treeTint() { for (const k of TREE_KINDS) for (const m of k.imp.mat) m.color.setHex(GFX.look.tree); }
// trees: [{x, y, z, s (0.8..1.6), r}]; proc: the old procedural trees, shown until the models are in
function plantTrees(group, trees, proc) {
  const st = { group, trees, proc, cells: new Map(), far: [], model: false };
  const build = () => {
    if (!TREE_KINDS.length || st.model || !world || world.group !== group) return;
    st.model = true;
    if (proc) { group.remove(proc); proc.traverse(o => { if (o.geometry) o.geometry.dispose(); }); }
    const dummy = new THREE.Object3D(), K = TREE_KINDS.length;
    const byCell = new Map(), perKind = Array.from({ length: K }, () => []);
    for (const t of trees) {
      const k = Math.floor(t.r * 997) % K, kind = TREE_KINDS[k];
      const h = kind.h0 + (kind.h1 - kind.h0) * Math.min(1, Math.max(0, (t.s - 0.8) / 0.8));
      dummy.position.set(t.x, t.y - 0.3, t.z); dummy.rotation.set(0, t.r, 0); dummy.scale.setScalar(h); dummy.updateMatrix();
      const key = Math.floor(t.x / TREE_CELL) + ',' + Math.floor(t.z / TREE_CELL);
      if (!byCell.has(key)) byCell.set(key, { y: t.y, x: (Math.floor(t.x / TREE_CELL) + 0.5) * TREE_CELL, z: (Math.floor(t.z / TREE_CELL) + 0.5) * TREE_CELL, list: Array.from({ length: K }, () => []), meshes: [], near: false });
      const m = dummy.matrix.clone();
      byCell.get(key).list[k].push(m); perKind[k].push(m);
    }
    for (const [key, cell] of byCell) {
      cell.list.forEach((mats, k) => {
        if (!mats.length) return;
        if (!TREE_FLAT) for (const p of TREE_KINDS[k].parts) {
          const im = new THREE.InstancedMesh(p.geo, p.mat, mats.length);
          mats.forEach((m, i) => im.setMatrixAt(i, m));
          im.castShadow = false; im.receiveShadow = true; im.visible = false;
          im.computeBoundingSphere();
          group.add(im); cell.meshes.push(im);
        }
      });
      st.cells.set(key, cell);
    }
    st.far = TREE_KINDS.map((kind, k) => {
      const im = new THREE.InstancedMesh(kind.imp.geo, kind.imp.mat, Math.max(1, perKind[k].length));
      im.count = 0; im.frustumCulled = false; group.add(im); return im;
    });
    st.dirty = true;
    updateTrees(true);
  };
  if (TREE_KINDS.length) build(); else whenModels(build);
  return st;
}
function updateTrees(force) {
  const st = world && world.treeState; if (!st || !st.model) return;
  if (TREE_NEAR_T != null) { TREE_NEAR = TREE_NEAR_T; TREE_NEAR_T = null; force = true; }
  const cx = camera.position.x, cz = camera.position.z;
  let changed = !!force || st.dirty;
  for (const c of st.cells.values()) {
    const d = Math.hypot(c.x - cx, c.z - cz, Math.max(0, camera.position.y - c.y - 20));
    const near = !TREE_FLAT && d < TREE_NEAR, shad = false;            // trees cast no shadows (cheap)
    if (near !== c.near) { c.near = near; changed = true; for (const m of c.meshes) m.visible = near; }
    if (shad !== c.shad) { c.shad = shad; for (const m of c.meshes) m.castShadow = shad; }
  }
  if (!changed) return;
  st.dirty = false;
  st.far.forEach((im, k) => { im.castShadow = !!GFX.treeShadow;
    let n = 0;
    for (const c of st.cells.values()) if (!c.near) for (const m of c.list[k]) im.setMatrixAt(n++, m);
    im.count = n; im.instanceMatrix.needsUpdate = true;
  });
}
// ═══════════ TOWNS ═══════════
// the old walled town in the middle, the countryside farmstead beside it, two abandoned towns either side,
// and blocks of the abandoned town scattered through both bases. Colliders come from the models' own shapes.
const SPAWN_PTS = [   // team 0 layout (server.js LAYOUT); team 1 is mirrored in x
  [-1110, -10], [-1110, 25], [-1110, 60], [-1170, 150], [-1150, 165], [-1130, 180], [-1430, -262], [-1395, -238],
  [-1070, 5], [-1070, 45], [-1110, 200], [-1185, 14], [-1185, 22], [-985, 40], [-1010, 215], [-1150, 405], [-1235, 75], [-1235, 90],
];
const TOWN_T = {};
// the abandoned town is a cross of two streets; its four corner blocks are cut apart so they can be placed on their own
const AB_CX = 0.2, AB_CZ = -0.8;
function prepTowns() {
  const tpl = (name) => { const s = MODELS[name]; if (s) { s.updateMatrixWorld(true); s.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; if (o.material) o.material.envMapIntensity = 0.6; } }); } return s; };
  for (const n of ['country', 'country_lo', 'abandoned', 'abandoned_lo']) tpl(n);
  // quadrant templates (model space): split every mesh by the side of the crossing its triangles are on
  for (const lvl of ['abandoned', 'abandoned_lo']) {
    const src = MODELS[lvl]; if (!src) continue;
    const q = { NE: new THREE.Group(), NW: new THREE.Group(), SE: new THREE.Group(), SW: new THREE.Group(), ALL: new THREE.Group() };
    const meshes = []; src.traverse(o => { if (o.isMesh) meshes.push(o); });
    const tmp = new THREE.Group();
    for (const m of meshes) {
      const c = m.clone(); c.matrix.copy(m.matrixWorld); c.matrix.decompose(c.position, c.quaternion, c.scale); tmp.add(c); tmp.updateMatrixWorld(true);
      // the whole town (minus the stray scraps) and its four corner blocks
      const c2 = c.clone(); tmp.add(c2);
      const whole = splitMesh(c2, p => (p.x > 9 && p.z < -9) ? 'drop' : 'ALL'); if (whole.ALL) q.ALL.add(whole.ALL);
      const parts = splitMesh(c, p => (p.x > 9 && p.z < -9) ? 'drop' : (p.z < AB_CZ ? 'N' : 'S') + (p.x < AB_CX ? 'W' : 'E'));
      for (const [k, pm] of Object.entries(parts)) if (q[k] && k !== 'ALL') q[k].add(pm);
    }
    TOWN_T[lvl] = q;
  }
}
// one placed piece: a LOD with the full and the light model; returns the full-detail object (for colliders)
function placePiece(group, hi, lo, at, s, ry, cx, cz, far) {
  const lod = new THREE.LOD(); lod.position.copy(at); lod.rotation.y = ry;
  const make = src => { const o = src.clone(true); o.scale.setScalar(s); o.position.set(-cx * s, 0, -cz * s); return o; };
  const h = make(hi); lod.addLevel(h, 0);
  if (lo) lod.addLevel(make(lo), far);
  group.add(lod); lod.updateMatrixWorld(true);
  return { lod, hi: h };
}
// colliders: rasterise the model's triangles that stand above the ground into a height grid, merge solid cells into boxes
function boxesFromModel(root, groundY, cell = 1, minH = 2.2) {
  root.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(root);
  const x0 = bb.min.x, z0 = bb.min.z, nx = Math.ceil((bb.max.x - x0) / cell) + 1, nz = Math.ceil((bb.max.z - z0) / cell) + 1;
  const hg = new Float32Array(nx * nz).fill(-1e9), lo = new Float32Array(nx * nz).fill(1e9);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
  root.traverse(o => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : pos.count, gi = i => idx ? idx.getX(i) : i;
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(pos, gi(i)).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(pos, gi(i + 1)).applyMatrix4(o.matrixWorld); c.fromBufferAttribute(pos, gi(i + 2)).applyMatrix4(o.matrixWorld);
      const ymax = Math.max(a.y, b.y, c.y);
      if (ymax - groundY < minH) continue;
      const L = Math.max(Math.hypot(a.x - b.x, a.z - b.z), Math.hypot(b.x - c.x, b.z - c.z), Math.hypot(c.x - a.x, c.z - a.z));
      const k = Math.min(60, Math.ceil(L / (cell * 0.5)));
      for (let u = 0; u <= k; u++) for (let v = 0; v <= k - u; v++) {
        p.copy(a).addScaledVector(b.clone().sub(a), u / k || 0).addScaledVector(c.clone().sub(a), v / k || 0);
        const ix = Math.floor((p.x - x0) / cell), iz = Math.floor((p.z - z0) / cell);
        if (ix >= 0 && iz >= 0 && ix < nx && iz < nz) { const q = iz * nx + ix; if (hg[q] < ymax) hg[q] = ymax; if (lo[q] > p.y) lo[q] = p.y; }
      }
    }
  });
  // greedy merge: runs along x, then stack identical runs along z
  // solid = something tall that also comes down to vehicle height (so roof overhangs, wires and lamp arms don't block)
  const solid = i => hg[i] - groundY >= minH && lo[i] - groundY < 2.0, used = new Uint8Array(nx * nz), out = [];
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    if (used[iz * nx + ix] || !solid(iz * nx + ix)) continue;
    let ex = ix; while (ex + 1 < nx && !used[iz * nx + ex + 1] && solid(iz * nx + ex + 1)) ex++;
    let ez = iz;
    for (;;) { const z2 = ez + 1; if (z2 >= nz) break; let ok = true; for (let x = ix; x <= ex; x++) if (used[z2 * nx + x] || !solid(z2 * nx + x)) { ok = false; break; } if (!ok) break; ez = z2; }
    let top = -1e9; for (let z = iz; z <= ez; z++) for (let x = ix; x <= ex; x++) { used[z * nx + x] = 1; top = Math.max(top, hg[z * nx + x]); }
    out.push({ x: x0 + (ix + ex + 1) / 2 * cell, z: z0 + (iz + ez + 1) / 2 * cell, hx: Math.max(0.2, (ex - ix + 1) / 2 * cell - 0.3), hz: Math.max(0.2, (ez - iz + 1) / 2 * cell - 0.3), y0: groundY - 1, y1: top });
  }
  return out;
}
// colliders of an abandoned-town block, computed once per size in the block's own frame, then moved into place
const _pbCache = new Map();
function pieceBoxes(k, s, cx, cz) {
  const key = k + '@' + s + '@' + cx.toFixed(2) + cz.toFixed(2);
  if (!_pbCache.has(key)) {
    const o = TOWN_T.abandoned[k].clone(true); o.scale.setScalar(s); o.position.set(-cx * s, 0, -cz * s);
    const g = new THREE.Group(); g.add(o);
    _pbCache.set(key, boxesFromModel(g, 0, 1, 2.2));
  }
  return _pbCache.get(key);
}
function xformBoxes(list, x, y, z, ry) {
  const c = Math.cos(ry), s = Math.sin(ry), odd = Math.abs(Math.round(s)) === 1;
  return list.map(b => ({ x: x + b.x * c + b.z * s, z: z - b.x * s + b.z * c, hx: odd ? b.hz : b.hx, hz: odd ? b.hx : b.hz, y0: y + b.y0, y1: y + b.y1 }));
}
// ═══════════ RUINED CITY (map 'ruins') ═══════════
// Streets on a 120 m grid (98 m blocks, 22 m streets; the street middles fall on the bots' 20 m path grid), packed
// with ruined houses from one model of 22 kinds, some stacked into taller wrecks. The bases and airfields are open
// squares inside the city; a wall of concrete T-wall slabs with watchtowers round it is the edge of the battlefield.
// Drawing: the houses near the camera in full detail, the rest of the city as simple shapes.
const RUINS_C = {
  x0: -1479, x1: 1499, z0: -1019, z1: 999, BLOCK: 98, STREET: 22, WX: 1560, WZ: 1060, NEAR: 350,
  SIZE: { '01': [7.54, 6.47, 6.61], '02': [6.68, 6.44, 8.96], '03': [5.18, 6.19, 7.71], '04': [5.4, 7.74, 7.45], '05': [7.97, 8.59, 6.29], '06': [5.35, 7.74, 7.45],
          '07': [8.55, 7.69, 6.07], '08': [5.08, 8.08, 7.38], '09': [6.01, 8.28, 7.88], '10': [6.21, 6.11, 8.53], '11': [5.08, 8.08, 7.38], '12': [6.65, 6.44, 8.96],
          '13': [6.22, 6.1, 8.45], '14': [7.99, 6.91, 7.54], '15': [8.53, 7.71, 6.07], '16': [5.21, 6.78, 7.9], '17': [6.01, 8.28, 7.88], '18': [7.72, 6.47, 6.85],
          '19': [8, 8.59, 6.27], '20': [5.21, 6.78, 7.94], '21': [8.04, 6.91, 7.52], '22': [5.19, 6.22, 7.69] },   // model size (x, height, z) of each house at scale 1
  placed: [], mats: [], foot: [], hi: [], lo: [], group: null,
  at: new THREE.Vector3(1e9, 0, 1e9), uAt: { value: new THREE.Vector3(1e9, 0, 1e9) }, uR: { value: 260 },
};
const RUIN_NAMES = Object.keys(RUINS_C.SIZE).sort();
let RUIN_KINDS = null, RUIN_LOADING = false;
const RUIN_TEX = {};
// open ground inside the city: each base and the ground round it, the runway and apron, helipads, ПВО sites, the far MG nest
const RUIN_SPOTS = [[1430, 250, 48], [1430, 205, 48], [1010, -110, 32], [1300, 330, 32], [1450, -60, 32], [1150, 405, 28], [995, 315, 16]];
function ruinClear(x, z, m = 0) {
  const ax = Math.abs(x), b = BASES[x < 0 ? 0 : 1];
  if (Math.hypot(x - b.x, z - b.z) < BASE_R + 45 + m) return true;
  if (ax > RWY.x0 - 50 - m && ax < RWY.x1 + 30 + m && z > RWY.z + APRON.u0 - 22 - m && z < RWY.z + RWY.w + 28 + m) return true;
  return RUIN_SPOTS.some(([px, pz, r]) => Math.hypot(ax - px, z - pz) < r + m);
}
// old concrete: weathered slabs, drifted dust, cracks; 'rwy' also has faded runway paint (no wrap), 'tile' repeats
function ruinTex(kind) {
  if (RUIN_TEX[kind]) return RUIN_TEX[kind];
  const rwy = kind === 'rwy', R = mulberry32(rwy ? 61 : 67), cv = document.createElement('canvas'); cv.width = rwy ? 256 : 512; cv.height = rwy ? 2048 : 512;
  const c = cv.getContext('2d'), W = cv.width, Hh = cv.height;
  const wrap = (f) => { for (const dx of rwy ? [0] : [-W, 0, W]) for (const dy of rwy ? [0] : [-Hh, 0, Hh]) { c.save(); c.translate(dx, dy); f(); c.restore(); } };
  c.fillStyle = '#7b776f'; c.fillRect(0, 0, W, Hh);
  for (let i = 0; i < (rwy ? 1400 : 900); i++) { const x = R() * W, y = R() * Hh, w = 6 + R() * 40, h = 6 + R() * 40, v = 96 + R() * 34, col = `rgba(${v + 4},${v},${v - 8},${0.2 + R() * 0.3})`; wrap(() => { c.fillStyle = col; c.fillRect(x, y, w, h); }); }
  c.strokeStyle = 'rgba(40,38,34,.5)'; c.lineWidth = 1.3;                               // slab joints
  const js = rwy ? W / 4 : W / 6;
  for (let y = 0; y <= Hh; y += js) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
  for (let x = 0; x <= W; x += js) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, Hh); c.stroke(); }
  if (rwy) {                                                                             // faded centre dashes, threshold bars and edge lines
    c.fillStyle = 'rgba(206,200,186,.42)';
    for (let y = 120; y < Hh - 120; y += 96) c.fillRect(W / 2 - 3, y, 6, 50);
    for (const yy of [18, Hh - 78]) for (let k = 0; k < 8; k++) c.fillRect(22 + k * (W - 44) / 8, yy, 14, 60);
    c.fillRect(6, 0, 3, Hh); c.fillRect(W - 9, 0, 3, Hh);
  }
  for (let i = 0; i < (rwy ? 150 : 60); i++) {                                            // cracks: wandering branching lines
    let x = R() * W, y = R() * Hh, a = R() * 6.28; const pts = [[x, y]], alpha = 0.22 + R() * 0.3, lw = rwy ? 0.5 + R() * 0.6 : 0.6 + R() * 1.0, n = 8 + R() * 18;
    for (let k = 0; k < n; k++) { a += (R() - .5) * 1.2; x += Math.cos(a) * (6 + R() * 12); y += Math.sin(a) * (6 + R() * 12); pts.push([x, y]); }
    wrap(() => { c.strokeStyle = `rgba(28,26,22,${alpha})`; c.lineWidth = lw; c.beginPath(); pts.forEach(([px, py], k) => k ? c.lineTo(px, py) : c.moveTo(px, py)); c.stroke(); });
  }
  for (let i = 0; i < (rwy ? 60 : 26); i++) {                                             // drifted dust
    const x = R() * W, y = R() * Hh, rr = 30 + R() * 110;
    wrap(() => { const g = c.createRadialGradient(x, y, 4, x, y, rr); g.addColorStop(0, 'rgba(140,132,118,.45)'); g.addColorStop(1, 'rgba(140,132,118,0)'); c.fillStyle = g; c.fillRect(x - rr, y - rr, rr * 2, rr * 2); });
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (!rwy) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return (RUIN_TEX[kind] = t);
}
// the dusty ground: patches of darker rubble here and there (no street grid any more)
function ruinStreet(x, z) { return Math.sin(x * 0.013 + Math.cos(z * 0.011) * 2) + Math.sin(z * 0.017 + x * 0.005) > -0.5; }
// the 10 cracked gaps in the wall: [side, position along it]; mirrored left/right so both teams have the same
const RUIN_GAPS = [['n', -1000], ['n', 0], ['n', 1000], ['s', -1000], ['s', 0], ['s', 1000], ['w', -520], ['w', 620], ['e', -520], ['e', 620]];
const RUIN_GAP_W = 16;
// the map: 100 ruined houses spread over the ground inside the wall (one collider each), rubble round them, the wall
function ruinsBuild(group, boxes) {
  const C = RUINS_C, R = mulberry32(4242), placed = RUIN_NAMES.map(() => []), foot = [], dummy = new THREE.Object3D();
  const size = k => C.SIZE[RUIN_NAMES[k]];
  for (let tries = 0; foot.length < 100 && tries < 20000; tries++) {
    const x = (R() * 2 - 1) * (C.WX - 45), z = (R() * 2 - 1) * (C.WZ - 45);
    if (ruinClear(x, z, 30) || foot.some(f => Math.hypot(f[0] - x, f[1] - z) < 120)) continue;
    const k = Math.floor(R() * RUIN_NAMES.length), s = 2.0 + R() * 0.5, q = Math.floor(R() * 4), sz = size(k);
    const hx = (q % 2 ? sz[2] : sz[0]) * s / 2, hz = (q % 2 ? sz[0] : sz[2]) * s / 2, y = H(x, z) - 0.6;
    placed[k].push([x, y, z, q * Math.PI / 2, s]);
    boxes.push({ x, z, hx: hx * 0.92, hz: hz * 0.92, y0: -5, y1: y + sz[1] * s * 0.9 });
    foot.push([x, z, hx, hz]);
  }
  C.placed = placed; C.foot = foot; C.group = group; C.hi = []; C.lo = []; C.at.set(1e9, 0, 1e9);
  C.mats = placed.map(list => { const a = new Float32Array(list.length * 16); list.forEach((t, j) => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, t[3], 0); dummy.scale.setScalar(t[4]); dummy.updateMatrix(); dummy.matrix.toArray(a, j * 16); }); return a; });
  const inst = (g, m, list, f, shadow = true) => { if (!list.length) return; const im = new THREE.InstancedMesh(g, m, list.length); list.forEach((t, j) => { f(t); dummy.updateMatrix(); im.setMatrixAt(j, dummy.matrix); }); im.castShadow = shadow; im.receiveShadow = true; group.add(im); return im; };
  // rubble: heaps round each house and a scatter of small stones over the ground (no colliders)
  const rub = [];
  for (const [fx, fz, hx, hz] of foot) for (let i = 0; i < 26; i++) { const a = R() * TAU, d = Math.max(hx, hz) + 1 + R() * 16, x = fx + Math.cos(a) * d, z = fz + Math.sin(a) * d, s = 0.5 + R() * 1.3 * (1 - (d - hx) / 20); rub.push([x, H(x, z), z, R() * 6, s * 1.6, s * 0.6, s * 1.3]); }
  for (let i = 0; i < 2500; i++) { const x = (R() * 2 - 1) * C.WX, z = (R() * 2 - 1) * C.WZ; if (ruinClear(x, z, -20)) continue; const s = 0.35 + R() * 0.5; rub.push([x, H(x, z), z, R() * 6, s * 1.6, s * 0.6, s * 1.3]); }
  // the wall: tall T-wall slabs on a wide foot, watchtowers every ~300 m; 10 cracked gaps, the slabs either side broken
  { const WX = C.WX, WZ = C.WZ, SL = 3.2, GW = RUIN_GAP_W / 2, slabs = [], broken = [], fallen = [], towers = [], top = BASE_Y + 7;
    const sides = { n: [-WX, -WZ, WX, -WZ], e: [WX, -WZ, WX, WZ], s: [WX, WZ, -WX, WZ], w: [-WX, WZ, -WX, -WZ] };
    for (const [nm, [x0, z0, x1, z1]] of Object.entries(sides)) {
      const L = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(L / SL), ry = Math.atan2(x1 - x0, z1 - z0) + Math.PI / 2, ux = (x1 - x0) / L, uz = (z1 - z0) / L;
      const along = (x, z) => nm === 'n' || nm === 's' ? x : z;                     // a gap's position is its x (north/south) or z (east/west)
      const gaps = RUIN_GAPS.filter(g => g[0] === nm).map(g => g[1]);
      const gapAt = (x, z) => { let d = 1e9; for (const g of gaps) d = Math.min(d, Math.abs(along(x, z) - g)); return d; };
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t, d = gapAt(x, z);
        if (d < GW) continue;
        if (d < GW + 7) broken.push([x, H(x, z) - 0.2, z, ry, 0.35 + R() * 0.5, (R() - .5) * 0.5, (R() - .5) * 0.3]);   // cracked, lower, leaning
        else slabs.push([x, H(x, z) - 0.2, z, ry, 0.9 + R() * 0.08, 0, 0]);
      }
      // colliders: the wall in pieces between the gaps
      const cuts = gaps.map(g => [g - GW, g + GW]).sort((a, b) => a[0] - b[0]);
      let a = along(x0, z0) < along(x1, z1) ? along(x0, z0) : along(x1, z1); const end = Math.max(along(x0, z0), along(x1, z1));
      for (const [c0, c1] of [...cuts, [end, end]]) {
        if (c0 > a) { const m = (a + c0) / 2, h = (c0 - a) / 2; boxes.push(nm === 'n' || nm === 's' ? { x: m, z: z0, hx: h, hz: 1, y0: -5, y1: top } : { x: x0, z: m, hx: 1, hz: h, y0: -5, y1: top }); }
        a = Math.max(a, c1);
      }
      for (const g of gaps) {                                                         // broken slabs lying either side of the gap, and rubble in it
        for (const sd of [-1, 1]) { const p = g + sd * (GW + 2 + R() * 4), o = (R() < 0.5 ? -1 : 1) * (3 + R() * 2);
          const x = nm === 'n' || nm === 's' ? p : x0 + o, z = nm === 'n' || nm === 's' ? z0 + o : p; fallen.push([x, H(x, z) + 0.25, z, ry + (R() - .5) * 0.6]); }
        for (let i = 0; i < 14; i++) { const p = g + (R() * 2 - 1) * (GW + 4), o = (R() * 2 - 1) * 6, x = nm === 'n' || nm === 's' ? p : x0 + o, z = nm === 'n' || nm === 's' ? z0 + o : p, s = Math.abs(p - g) > GW - 3 ? 0.6 + R() * 0.9 : 0.3 + R() * 0.3; rub.push([x, H(x, z), z, R() * 6, s * 1.6, s * 0.6, s * 1.3]); }
      }
      for (let dd = 0; dd < L - 1; dd += 300) { const x = x0 + ux * dd, z = z0 + uz * dd; if (gapAt(x, z) > GW + 12) towers.push([x, z]); }
    }
    const pan = new THREE.BoxGeometry(SL - 0.12, 6, 0.45); pan.translate(0, 3.6, 0); const ft = new THREE.BoxGeometry(SL - 0.12, 0.6, 1.6); ft.translate(0, 0.3, 0);
    const mC = new THREE.MeshStandardMaterial({ color: 0xa29d92, roughness: 0.95 }), mB = new THREE.MeshStandardMaterial({ color: 0x8f897e, roughness: 1, flatShading: true });
    const sl = t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(t[6], t[3], t[5], 'YXZ'); dummy.scale.set(1, t[4], 1); };
    for (const g of [pan, ft]) { inst(g, mC, slabs, sl); inst(g, mB, broken, sl); }
    inst(pan, mB, fallen, t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(Math.PI / 2, t[3], 0, 'YXZ'); dummy.scale.set(1, 1, 1); dummy.position.y -= 3.6 * 0; });
    dummy.rotation.order = 'XYZ';
    const mT = new THREE.MeshStandardMaterial({ color: 0x6b665e, roughness: 0.9 }), leg = new THREE.BoxGeometry(0.3, 12, 0.3), cab = new THREE.BoxGeometry(4.4, 2.6, 4.4), roof = new THREE.BoxGeometry(5.2, 0.4, 5.2);
    const legs = [], cabs = [], roofs = [];
    for (const [x, z] of towers) { const y = H(x, z); for (const [lx, lz] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) legs.push([x + lx, y + 6, z + lz]); cabs.push([x, y + 13.3, z]); roofs.push([x, y + 14.9, z]); boxes.push({ x, z, hx: 2.4, hz: 2.4, y0: -5, y1: y + 15 }); }
    const at = t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); };
    inst(leg, mT, legs, at); inst(cab, mT, cabs, at); inst(roof, mT, roofs, at);
  }
  inst(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x8a8579, roughness: 1, flatShading: true }), rub, t => { dummy.position.set(t[0], t[1], t[2]); dummy.rotation.set(0, t[3], 0); dummy.scale.set(t[4], t[5], t[6]); }, false);
  ruinsModels(group);
}
// the house models: full detail (models/ruins.glb) and a plain low-poly version for far away (models/ruins_lo.glb)
function ruinsModels(group) {
  const C = RUINS_C;
  const make = () => {
    if (C.group !== group || !RUIN_KINDS) return;
    const loMat = new THREE.MeshStandardMaterial({ color: 0x98938b, roughness: 1, flatShading: true });
    // the far houses are hidden where the detailed ones are drawn: inside NEAR of the point the near set was picked from
    loMat.onBeforeCompile = sh => {
      sh.uniforms.uAt = C.uAt; sh.uniforms.uR = C.uR;
      sh.vertexShader = 'uniform vec3 uAt;\nuniform float uR;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        { vec3 c0 = (modelMatrix * instanceMatrix[3]).xyz; if (distance(c0.xz, uAt.xz) < uR) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`);
    };
    surf(loMat, 1); { const f = loMat.onBeforeCompile; loMat.onBeforeCompile = sh => { f(sh); gfxHook(sh, loMat.userData); }; }
    loMat.customProgramCacheKey = () => 'ruins_lo' + gfxKey(loMat);
    C.uR.value = C.NEAR;
    RUIN_NAMES.forEach((nm, i) => {
      const list = C.placed[i], K = RUIN_KINDS[nm]; if (!list.length || !K) { C.hi.push([]); return; }
      C.hi.push(K.hi.map(p => { const im = new THREE.InstancedMesh(p.g, p.mat, list.length); im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true; group.add(im); return im; }));
      const tiles = new Map();                // far houses in 6 tiles per kind, so the ones out of view are not drawn
      list.forEach((t, j) => { const k = Math.min(2, Math.floor((t[0] - C.x0) / ((C.x1 - C.x0) / 3))) * 2 + (t[2] > 0 ? 1 : 0); if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(j); });
      for (const js of tiles.values()) for (const g of K.lo) {
        const im = new THREE.InstancedMesh(g, loMat, js.length);
        js.forEach((j, n) => im.instanceMatrix.array.set(C.mats[i].subarray(j * 16, j * 16 + 16), n * 16));
        im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); im.castShadow = false; im.receiveShadow = true; group.add(im); C.lo.push(im);
      }
    });
    C.at.set(1e9, 0, 1e9);
    try { GFX.begin(); renderer.compile(scene, camera); } catch (e) { } GFX.end();
  };
  if (RUIN_KINDS) return make();
  if (RUIN_LOADING) return; RUIN_LOADING = true;
  const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
  const load = f => new Promise((ok, no) => L.load(`models/${f}?v=${ASSET_V}`, ok, undefined, no));
  // each house as plain float geometry at its own origin (centred, standing on y = 0); the far version shares the offset
  const parts = (root, nm, off) => {
    const k = root.getObjectByName('RootNode').children.find(o => o.name === nm); if (!k) return [];
    const out = []; k.traverse(o => { if (!o.isMesh) return; const src = o.geometry, g = new THREE.BufferGeometry();
      for (const [an, at] of Object.entries(src.attributes)) { if (an !== 'position' && an !== 'uv') continue; const n = at.count, sz = at.itemSize, arr = new Float32Array(n * sz); for (let i = 0; i < n; i++) for (let c = 0; c < sz; c++) arr[i * sz + c] = at.getComponent(i, c); g.setAttribute(an, new THREE.BufferAttribute(arr, sz)); }
      if (src.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(src.index.array), 1));
      g.applyMatrix4(o.matrixWorld); out.push({ g, mat: o.material }); });
    if (!off) { const bb = new THREE.Box3(); for (const p of out) { p.g.computeBoundingBox(); bb.union(p.g.boundingBox); } off = new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2); }
    for (const p of out) { p.g.translate(-off.x, -off.y, -off.z); p.g.computeVertexNormals(); p.g.computeBoundingSphere(); }
    return { out, off };
  };
  Promise.all([load('ruins.glb'), load('ruins_lo.glb')]).then(([hi, lo]) => {
    hi.scene.updateMatrixWorld(true); lo.scene.updateMatrixWorld(true);
    const kinds = {};
    for (const nm of RUIN_NAMES) {
      const h = parts(hi.scene, nm); if (!h.out || !h.out.length) continue;
      for (const p of h.out) { p.mat.color.setRGB(0.92, 0.9, 0.86); p.mat.metalness = 0; p.mat.roughness = 0.95; surf(p.mat, 1); }
      const l = parts(lo.scene, nm, h.off);
      kinds[nm] = { hi: h.out, lo: (l.out || []).map(p => p.g) };
    }
    RUIN_KINDS = kinds; RUIN_LOADING = false; make();
  }).catch(e => { RUIN_LOADING = false; console.warn('ruins models', e); });
}
// every frame: pick the houses within NEAR of the camera for full detail (only when the camera has moved ~12 m)
function updateRuins() {
  const C = RUINS_C;
  if (!world || world.map !== 'ruins' || !C.hi.length) return;
  const cx = camera.position.x, cz = camera.position.z;
  if ((cx - C.at.x) ** 2 + (cz - C.at.z) ** 2 < 900) return;
  C.at.set(cx, 0, cz); C.uAt.value.copy(C.at);
  const R2 = C.NEAR * C.NEAR;
  C.hi.forEach((ims, i) => {
    if (!ims.length) return;
    const list = C.placed[i], m = C.mats[i]; let n = 0;
    for (let j = 0; j < list.length; j++) { const t = list[j]; if ((t[0] - cx) ** 2 + (t[2] - cz) ** 2 < R2) { for (const im of ims) im.instanceMatrix.array.set(m.subarray(j * 16, j * 16 + 16), n * 16); n++; } }
    for (const im of ims) { im.count = n; im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, Math.max(1, n) * 16); im.instanceMatrix.needsUpdate = true; }
  });
}
// the minimap: houses as dark blocks, the wall as a line
function ruinsMinimap(c) {
  c.fillStyle = 'rgba(78,74,70,.9)';
  for (const [x, z, hx, hz] of RUINS_C.foot) { const [a, b] = mmP(x - hx, z - hz), [d, e] = mmP(x + hx, z + hz); c.fillRect(a, b, Math.max(1, d - a), Math.max(1, e - b)); }
  c.strokeStyle = 'rgba(200,196,186,.9)'; c.lineWidth = 2;
  const [a, b] = mmP(-RUINS_C.WX, -RUINS_C.WZ), [d, e] = mmP(RUINS_C.WX, RUINS_C.WZ); c.strokeRect(a, b, d - a, e - b);
  c.fillStyle = 'rgb(124,120,112)';                       // the gaps in the wall
  for (const [sd, g] of RUIN_GAPS) { const ns = sd === 'n' || sd === 's', [px, py] = mmP(ns ? g : (sd === 'e' ? RUINS_C.WX : -RUINS_C.WX), ns ? (sd === 's' ? RUINS_C.WZ : -RUINS_C.WZ) : g); c.fillRect(px - 3, py - 3, 6, 6); }
}
function setupTowns(group, seed) {
  const st = { group, pieces: [], done: false };
  const build = () => {
    if (st.done || !world || world.group !== group || !TOWN_T.abandoned) return;
    st.done = true;
    if (!TOWN_PADS.length) return;                 // Mars: no towns
    const addBoxes = list => { for (const b of list) { world.boxes.push(b); gridAddBox(b); } };
    const pad = id => TOWN_PADS.find(p => p.id === id);
    if (MODELS.country) {
      const p = pad('country'), s = 1.6;
      const pc = placePiece(group, MODELS.country, MODELS.country_lo, new THREE.Vector3(p.x, p.y - 0.25, p.z), s, Math.PI / 2, -0.133, 1.207, 260);
      addBoxes(boxesFromModel(pc.hi, p.y, 0.75, 2)); st.pieces.push(pc);
    }
    // two whole abandoned towns either side of the middle
    const ub = new THREE.Box3(); for (const k of ['NE', 'NW', 'SE', 'SW']) ub.union(new THREE.Box3().setFromObject(TOWN_T.abandoned[k]));
    const ucx = (ub.min.x + ub.max.x) / 2, ucz = (ub.min.z + ub.max.z) / 2;
    for (const [id, ry] of [['vil0', 0], ['vil1', Math.PI]]) {
      const p = pad(id);
      const pc = placePiece(group, TOWN_T.abandoned.ALL, TOWN_T.abandoned_lo && TOWN_T.abandoned_lo.ALL, new THREE.Vector3(p.x, p.y + 0.3, p.z), 4.5, ry, ucx, ucz, 260);
      for (const k of ['NE', 'NW', 'SE', 'SW']) addBoxes(xformBoxes(pieceBoxes(k, 4.5, ucx, ucz), p.x, p.y, p.z, ry));
      st.pieces.push(pc);
    }
    // blocks of the abandoned town at random free spots in each base (different every match)
    const rnd = mulberry32((seed || 1) * 31 + 7), S = 3.4;
    const qb = {}; for (const k of ['NE', 'NW', 'SE', 'SW']) { const b = new THREE.Box3().setFromObject(TOWN_T.abandoned[k]); qb[k] = b; }
    for (const team of [0, 1]) {
      const B = BASES[team], keep = [];
      const sp = SPAWN_PTS.map(([x, z]) => [teamX(team, x), z]);
      const corridors = [
        [-1500, -1000, rwyZ(team) - 75, rwyZ(team) + 75],      // runway and hangars side
        [-1500, -1000, afZ(team, -330) - 30, afZ(team, -330) + 30],
        [-1295, -1225, Math.min(afZ(team, -250), afZ(team, 10)), Math.max(afZ(team, -250), afZ(team, 10))],   // taxiway
        [-1190, -880, -45, 240],                      // tanks / jeeps / drones drive out this way
        [-1245, -1150, 190, 470],                     // road down to the port
        [-1300, -1150, -115, -30],                    // way into the repair hangar
      ].map(([a, b2, c, d]) => team ? [-b2, -a, c, d] : [a, b2, c, d]);
      const order = ['NE', 'NW', 'SE', 'SW'].sort(() => rnd() - 0.5).concat(['NE', 'NW', 'SE', 'SW'].sort(() => rnd() - 0.5));   // up to two of each block
      for (const k of order) {
        const b = qb[k], cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
        let placed = false;
        for (let tries = 0; tries < 400 && !placed; tries++) {
          const ry = Math.floor(rnd() * 4) * Math.PI / 2, odd = Math.round(ry / (Math.PI / 2)) % 2 === 1;
          const hx = (odd ? b.max.z - b.min.z : b.max.x - b.min.x) / 2 * S, hz = (odd ? b.max.x - b.min.x : b.max.z - b.min.z) / 2 * S;
          const r = Math.sqrt(rnd()) * (BASE_R + 40), a = rnd() * TAU, x = B.x + Math.cos(a) * r, z = B.z + Math.sin(a) * r;
          const m = 10;
          // whole footprint on the flat base ground
          if ([[-1, -1], [1, -1], [-1, 1], [1, 1]].some(([u, w]) => Math.hypot(x + u * hx - B.x, z + w * hz - B.z) > BASE_R + 45)) continue;
          if (Math.abs(x) > MAP_X - 150 || z > coastZ(x) - 80) continue;
          const hit = (bx, bz, bhx, bhz) => Math.abs(x - bx) < hx + bhx + m && Math.abs(z - bz) < hz + bhz + m;
          if (sp.some(([px, pz]) => hit(px, pz, 14, 14))) continue;
          if (HELIPADS.some(([px, pz]) => hit(teamX(team, px), pz, 30, 30))) continue;      // the helipads and the air over them
          if (corridors.some(([a0, a1, c0, c1]) => hit((a0 + a1) / 2, (c0 + c1) / 2, (a1 - a0) / 2, (c1 - c0) / 2))) continue;
          if (boxesIn(x - hx - m, z - hz - m, x + hx + m, z + hz + m).some(q => hit(q.x, q.z, q.hx, q.hz))) continue;
          if (world.samSites.some(q => hit(q.x, q.z, 16, 16)) || keep.some(q => hit(q[0], q[1], q[2], q[3]))) continue;
          keep.push([x, z, hx, hz]); placed = true;
          const pc = placePiece(group, TOWN_T.abandoned[k], TOWN_T.abandoned_lo && TOWN_T.abandoned_lo[k], new THREE.Vector3(x, BASE_Y + 0.25, z), S, ry, cx, cz, 220);
          addBoxes(xformBoxes(pieceBoxes(k, S, cx, cz), x, BASE_Y, z, ry)); st.pieces.push(pc);
        }
      }
    }
    if (typeof buildMinimapBase === 'function') buildMinimapBase();
  };
  if (TOWN_T.abandoned) build(); else whenModels(build);
  return st;
}

// ═══════════ VEHICLE ENTITIES ═══════════
function buildVis(type, team, n) {
  const col = TEAM_COL[team];
  if (type === 'tank') { const v = buildTank(col, String(team ? 200 + n : 100 + n)); v.g.rotation.order = 'YXZ'; return v; }
  if (type === 'jeep') return buildJeep(col);
  if (type === 'gunner') return buildGunner(col);
  if (type === 'icbm') return buildIcbm(col);
  if (type === 'drone') return buildDrone(col);
  if (type === 'soldier') return buildSoldierVis(col);
  if (type === 'moto') return buildMotoVis(col);
  const dk = new THREE.MeshStandardMaterial({ color: 0x2a2c2d, roughness: .6, metalness: .5, flatShading: true });
  const part = (parent, geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
  if (type === 'plane') {
    const v = buildPlane(col);
    // landing gear (shown on the ground), 3 bombs, extra detail
    const gear = new THREE.Group(); v.g.add(gear); v.gear = gear;
    for (const [x, z] of [[0, 5.2], [-1.9, -2.2], [1.9, -2.2]]) {
      part(gear, new THREE.CylinderGeometry(0.07, 0.07, 1.1, 5), dk, x, -1.2, z);
      const wh = part(gear, new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), dk, x, -1.56, z); wh.rotation.z = Math.PI / 2;
      part(gear, new THREE.BoxGeometry(0.5, 0.04, 0.9), v.mats[1] ? new THREE.MeshStandardMaterial({ color: v.color.clone().multiplyScalar(0.6), flatShading: true }) : dk, x + (x ? Math.sign(x) * 0.3 : 0.3), -0.95, z);
    }
    const bm = new THREE.MeshStandardMaterial({ color: 0x3d4630, roughness: .6, flatShading: true });
    v.bombs = [];
    for (const [x, y, z] of [[0, -1.25, 0.2], [-2.4, -0.8, -1.2], [2.4, -0.8, -1.2]]) {
      const b = new THREE.Group(); b.position.set(x, y, z); v.g.add(b);
      part(b, new THREE.CylinderGeometry(0.26, 0.26, 1.5, 8), bm, 0, 0, 0).rotation.x = Math.PI / 2;
      part(b, new THREE.ConeGeometry(0.26, 0.6, 8), bm, 0, 0, 1.05).rotation.x = Math.PI / 2;
      part(b, new THREE.BoxGeometry(0.7, 0.04, 0.4), dk, 0, 0, -0.85); part(b, new THREE.BoxGeometry(0.04, 0.7, 0.4), dk, 0, 0, -0.85);
      part(b, new THREE.BoxGeometry(0.1, 0.25, 0.8), dk, 0, 0.3, 0);
      v.bombs.push(b);
    }
    part(v.g, new THREE.CylinderGeometry(0.03, 0.03, 1.6, 4), dk, 0, 0.1, 11.2).rotation.x = Math.PI / 2;       // pitot
    part(v.g, new THREE.BoxGeometry(0.9, 0.5, 0.9), dk, 0, 0.9, 3.9);                                         // seat / pilot
    part(v.g, new THREE.SphereGeometry(0.22, 8, 6), new THREE.MeshStandardMaterial({ color: 0xd8d8d0, roughness: .5 }), 0, 1.35, 4.2);   // pilot helmet
    for (const sx of [-1, 1]) {
      part(v.g, new THREE.BoxGeometry(0.08, 0.3, 1.2), dk, sx * 7.4, -0.1, -4.0);                           // wingtip rails
      part(v.g, new THREE.SphereGeometry(0.12, 6, 4), new THREE.MeshBasicMaterial({ color: sx > 0 ? 0x40ff60 : 0xff4030 }), sx * 7.45, -0.1, -3.4);
      part(v.g, new THREE.BoxGeometry(2.6, 0.03, 0.12), dk, sx * 4.2, -0.08, -4.2);                          // flap lines
      part(v.g, new THREE.BoxGeometry(0.9, 1.2, 0.08), dk, sx * 1.35, -0.25, 3.72);                          // intake mouths
    }
    return v;
  }
  const v = buildShip(col);
  // extra detail: rails, lifeboats, radar, AA guns, flag, anchors
  const rail = new THREE.MeshStandardMaterial({ color: 0xcfd2d0, roughness: .7, flatShading: true });
  for (const sx of [-1, 1]) {
    part(v.g, new THREE.BoxGeometry(0.06, 0.06, 20), rail, sx * 3.8, 4.1, -5);
    for (let z = -15; z <= 5; z += 2.5) part(v.g, new THREE.BoxGeometry(0.06, 0.85, 0.06), rail, sx * 3.8, 3.68, z);
    const boat = part(v.g, new THREE.CapsuleGeometry(0.55, 2.2, 3, 6), rail, sx * 2.9, 5.0, -3.5); boat.rotation.x = Math.PI / 2; boat.scale.y = 1;
    part(v.g, new THREE.BoxGeometry(0.1, 1.4, 0.1), dk, sx * 2.9, 4.1, -2.4); part(v.g, new THREE.BoxGeometry(0.1, 1.4, 0.1), dk, sx * 2.9, 4.1, -4.6);
    for (const z of [10.5, -12.5]) {                                                                        // AA guns
      part(v.g, new THREE.CylinderGeometry(0.5, 0.6, 0.6, 8), v.mats[1], sx * 2.6, 3.55, z);
      const br = part(v.g, new THREE.CylinderGeometry(0.05, 0.05, 1.8, 5), dk, sx * 2.6, 4.3, z + 0.5); br.rotation.x = 0.9;
    }
    part(v.g, new THREE.BoxGeometry(0.25, 0.9, 0.7), dk, sx * 2.5, 2.2, 19.5);                              // anchors
    for (let z = -12; z <= 12; z += 3) part(v.g, new THREE.CylinderGeometry(0.16, 0.16, 0.05, 8), dk, sx * 3.92, 1.6, z).rotation.z = Math.PI / 2;   // portholes
  }
  const radar = new THREE.Group(); radar.position.set(0, 18.2, 4.2); v.g.add(radar); v.radar = radar;
  part(radar, new THREE.BoxGeometry(3.4, 1.0, 0.15), dk, 0, 0, 0);
  part(v.g, new THREE.CylinderGeometry(0.04, 0.04, 3.5, 4), dk, 0, 5, -22.6);
  part(v.g, new THREE.BoxGeometry(0.03, 0.9, 1.5), new THREE.MeshStandardMaterial({ color: col, roughness: .9, side: THREE.DoubleSide }), 0, 6.2, -23.4);
  part(v.g, new THREE.BoxGeometry(1.2, 0.5, 1.2), dk, 0, 9.5, 5.6);                                          // rangefinder
  part(v.g, new THREE.BoxGeometry(5.0, 0.3, 0.3), dk, 0, 9.7, 5.6);
  for (let z = 16; z <= 22; z += 1.2) part(v.g, new THREE.BoxGeometry(0.12, 0.12, 0.5), dk, 0, 3.35, z);       // anchor chain
  // rocket launcher on the aft deckhouse
  const lm = new THREE.MeshStandardMaterial({ color: new THREE.Color(col).multiplyScalar(0.75), roughness: .7, flatShading: true });
  const launcher = new THREE.Group(); launcher.position.set(0, 6.2, -9.2); v.g.add(launcher);
  const box = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.8, 4.2), lm); box.position.y = 1; box.rotation.x = -0.45; box.castShadow = true; launcher.add(box);
  for (let i = 0; i < 6; i++) { const c = new THREE.Mesh(new THREE.CircleGeometry(0.42, 8), new THREE.MeshBasicMaterial({ color: 0x1a1a1a })); c.position.set(-1.05 + (i % 3) * 1.05, 1.0 + (i < 3 ? 0.42 : -0.42) + 0.9, 2.1 + 0.4); c.rotation.x = -0.45; launcher.add(c); }
  v.launcher = launcher;
  return v;
}
function makeVehicle(d) {
  const vis = buildVis(d.type, d.team, d.n);
  vis.skin = d.skin || null;
  addDetail(d.type, vis, TEAM_COL[d.team]);
  if (d.type !== 'tank') compact(vis.g, visRefs(vis));
  realism(vis.g);
  try { dressVis(d.type, vis, TEAM_COL[d.team]); } catch (e) { console.error('dress', d.vid, e); }
  scene.add(vis.g);
  const v = {
    vid: d.vid, team: d.team, type: d.type, skin: d.skin || null, n: d.n, vis, alive: d.alive, hp: d.hp, max: d.max, driver: d.driver, gunner: d.gunner || null,
    pos: new THREE.Vector3(), h: 0, p: 0, r: 0, speed: 0, aimYaw: 0, aimPitch: 0, f1: 0, f2: 0,
    tpos: new THREE.Vector3(), th: 0, tp: 0, tr: 0, tspeed: 0, recv: 0,
    inv: new THREE.Matrix4(), marker: null, dead: null, smokeT: 0, wheelA: 0, seen: false, seenT: 0, fireAcc: 0, mgT: 0
  };
  const mk = document.createElement('div');
  mk.className = 'mk'; mk.innerHTML = '<span></span><div class="bar"><i></i></div>';
  $('markers').appendChild(mk); v.marker = mk;
  vehicles.set(d.vid, v);
  resetVehicle(v, d);
  if (d.st) applyState(v, d.st, true);
  if (!d.alive) { v.vis.g.visible = false; }
  if (!vis.model) whenModels(() => {
    if (vehicles.get(v.vid) !== v) return;
    dressVis(v.type, v.vis, TEAM_COL[v.team]);
    if (!v.alive || v.dead) for (const m of v.vis.mats) m.color.multiplyScalar(0.3);
    updateVis(v, 0);
  });
  return v;
}
function spawnY(type, x, z) { return type === 'drone' ? Math.max(H(x, z), 0) + 0.35 : type === 'ship' ? 0 : type === 'plane' ? Math.max(H(x, z), 0) + 1.9 : Math.max(H(x, z), 0); }
function resetVehicle(v, d) {
  const sp = d.spawn;
  v.pos.set(sp.x, spawnY(v.type, sp.x, sp.z), sp.z); v.tpos.copy(v.pos);
  v.h = v.th = sp.yaw; v.p = v.r = v.tp = v.tr = 0; v.speed = v.tspeed = 0;
  v.aimYaw = sp.yaw; v.aimPitch = 0; v.f1 = 0; v.f2 = 0; v.dead = null;
  v.air = false; v.thr = 0; v.tel = 1; v.rudder = 0; v.crashSent = false; v.bombs = d.skin === 'b2' ? B2.BOMBS : d.skin === 'heli' ? HELI.HYDRA : 3; v.rk = d.skin === 'b2' ? 0 : d.skin === 'heli' ? HELI.HELL : 16; v.stickN = 0; v.loadT = 0; v.bat = 100; v.erect = 0; v.tmode = false; v.mload = 0; v.icbms = 2; v.altPrev = false;
  v.tgt = { x: BASES[1 - v.team].x, z: BASES[1 - v.team].z }; v.tzoom = 500;
  v.alive = true; v.hp = d.max || v.max;
  v.vis.g.visible = true;
  for (const m of v.vis.mats) m.color.copy(m.userData.base || v.vis.color);
  updateVis(v, 0);
}
// st: [x, y, z, h, p, r, speed, aimYaw, aimPitch, f1, f2]
function applyState(v, s, snap) {
  v.tpos.set(s[0], s[1], s[2]); v.th = s[3]; v.tp = s[4]; v.tr = s[5]; v.tspeed = s[6];
  if (!(v.vid === myVid && mySeat === 1)) { v.aimYaw = s[7]; v.aimPitch = s[8]; v.f1 = s[9] || 0; }   // (as the sidecar gunner I aim myself)
  v.f2 = s[10] || 0;
  v.air = (v.type === 'plane' || v.type === 'drone') && !!v.f1;
  if (v.type === 'plane' && s[11] != null) { v.bombs = s[11]; v.rk = s[12] ?? v.rk; }
  v.recv = performance.now();
  if (snap) { v.pos.copy(v.tpos); v.h = v.th; v.p = v.tp; v.r = v.tr; v.speed = v.tspeed; }
}
function stateOf(v) {
  return [+v.pos.x.toFixed(2), +v.pos.y.toFixed(2), +v.pos.z.toFixed(2), +v.h.toFixed(3), +v.p.toFixed(3), +v.r.toFixed(3), +v.speed.toFixed(1), +v.aimYaw.toFixed(3), +v.aimPitch.toFixed(3), v.f1, v.f2, v.bombs, v.rk];
}
socket.on('st', (vid, s) => { const v = vehicles.get(vid); if (v && (vid !== myVid || mySeat === 1) && !isAuto(v)) applyState(v, s, false); });
socket.on('gst', (vid, s) => { const v = vehicles.get(vid); if (v && !(vid === myVid && mySeat === 1)) { v.aimYaw = s[0]; v.aimPitch = s[1]; v.f1 = s[2]; } });
function updateRemote(v, dt, now) {
  if (!v.alive || v.dead) return;
  // moved by someone else: a driver, or another player's orders / autopilot (those used to stay frozen at their old spot here)
  const driven = (v.driver && v.driver !== myId) || (v.auto && v.auto !== myId);
  if (!driven) { v.speed *= Math.exp(-2 * dt); return; }
  const ex = Math.min(0.3, (now - v.recv) / 1000);
  const fly = v.type === 'plane' || v.type === 'drone';
  const f = fwd(v.th, fly ? v.tp : 0, _v1);
  const px = v.tpos.x + f.x * v.tspeed * ex, py = v.tpos.y + (fly ? f.y * v.tspeed * ex : 0), pz = v.tpos.z + f.z * v.tspeed * ex;
  const k = 1 - Math.exp(-dt * 10);
  if (v.pos.distanceTo(_v2.set(px, py, pz)) > 80) v.pos.set(px, py, pz);
  else { v.pos.x = lerp(v.pos.x, px, k); v.pos.y = lerp(v.pos.y, py, k); v.pos.z = lerp(v.pos.z, pz, k); }
  v.h = wrap(v.h + wrap(v.th - v.h) * k); v.p += (v.tp - v.p) * k; v.r += (v.tr - v.r) * k; v.speed = v.tspeed;
}
const _q = new THREE.Quaternion();
// ── suspension: the body sits on springs. Pulling away lifts the nose and squats the tail, braking dips the nose,
// and at a steady speed it settles level again. Wheels and tracks stay on the ground: they hang on their own group
// that undoes the body's pitch. [how much, how far at most (rad), spring speed, damping]
const SUSP = { tank: [0.0085, 0.055, 6.5, 0.38], kv2: [0.011, 0.045, 4.6, 0.42], jeep: [0.0075, 0.065, 8, 0.34], l9: [0.0065, 0.05, 8.5, 0.4], moto: [0.003, 0.02, 9, 0.45], icbm: [0.006, 0.014, 4, 0.5] };
const _sq1 = new THREE.Quaternion(), _sq2 = new THREE.Quaternion(), _se = new THREE.Euler(0, 0, 0, 'YXZ');
function suspension(v, dt) {
  const S = SUSP[v.skin] || SUSP[v.type]; if (!S) return 0;
  const vis = v.vis;
  if (v.dead || !v.alive || dt <= 0) { v.suQ = v.suV = v.suA = 0; v.suS = v.speed; }
  else {
    const a = Math.max(-25, Math.min(25, (v.speed - (v.suS ?? v.speed)) / dt)); v.suS = v.speed;
    v.suA = (v.suA || 0) + (a - (v.suA || 0)) * Math.min(1, dt * 9);                              // smoothed: other players' speeds arrive in steps
    const want = Math.max(-S[1], Math.min(S[1], v.suA * S[0])), n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n;
    for (let i = 0; i < n; i++) { v.suV = (v.suV || 0) + ((want - (v.suQ || 0)) * S[2] * S[2] - 2 * S[3] * S[2] * (v.suV || 0)) * h; v.suQ = (v.suQ || 0) + v.suV * h; }
    if (Math.abs(v.suQ) < 2e-4 && Math.abs(v.suV) < 2e-3 && Math.abs(v.suA) < 0.02) v.suQ = v.suV = v.suA = 0;
  }
  if (!vis.gear0 && vis.model && v.type !== 'moto' && v.type !== 'icbm') {                          // gather the running gear once the real model is in
    const u = vis.gear0 = new THREE.Group(); vis.g.add(u); vis.g.updateWorldMatrix(true, false);
    const st = vis.steerers || []; for (const o of st) u.attach(o);
    for (const w of vis.wheels || []) if (!st.includes(w.parent)) u.attach(w);
    for (const t of vis.trk || []) if (t.mesh) { u.attach(t.mesh); if (vis.hiParts) { vis.hiParts.push(t.mesh); t.mesh.visible = !vis.lo; } }
    vis.g._sig = null;
  }
  if (vis.gear0) vis.gear0.quaternion.copy(_sq1.setFromEuler(_se.set(-(v.p + v.suQ), 0, v.r)).invert()).multiply(_sq2.setFromEuler(_se.set(-v.p, 0, v.r)));
  return v.suQ;
}
function updateVis(v, dt) {
  const g = v.vis.g;
  if (v.vis.prop) {                                          // the UAV's propeller: spins up when it moves or flies
    const vis = v.vis, on = v.air || Math.abs(v.speed || 0) > 0.5 || (v.order && v.order.phase && v.order.phase !== 'done');
    vis.rpm = (vis.rpm || 0) + ((on ? 1 : 0) - (vis.rpm || 0)) * Math.min(1, dt * (on ? 0.9 : 0.4));
    vis.prop.rotation.z += dt * 38 * vis.rpm;
    vis.propDisc.material.opacity = Math.max(0, vis.rpm - 0.4) * 0.28;
  }
  g.position.copy(v.pos);
  if (v.type === 'ship') g.position.y = Math.sin(performance.now() / 900 + v.n) * 0.25;
  const sq = suspension(v, dt);
  g.rotation.set(-(v.p + sq), v.type === 'soldier' && !v.dead ? v.aimYaw : v.h, v.r);
  const rel = wrap(v.aimYaw - v.h);
  if (v.type === 'tank') {
    v.vis.turret.rotation.y = rel;
    v.vis.gun.rotation.x = -(v.aimPitch - (v.p + sq) * Math.cos(rel));          // the gun is stabilised: the hull rocks under it
    // each side runs at its own speed: driving speed, plus the turn (turning right on the spot: left side forward, right side back)
    const yawRate = v._visH == null || dt <= 0 ? 0 : wrap(v.h - v._visH) / dt; v._visH = v.h;
    const half = v.skin === 'kv2' ? 1.35 : 1.45, sL = v.speed - yawRate * half, sR = v.speed + yawRate * half;
    v.wheelA += v.speed * dt / 0.37; v.trkL = (v.trkL || 0) + sL * dt; v.trkR = (v.trkR || 0) + sR * dt;
    for (const w of v.vis.wheels) { const d = w.position.x > 0.2 ? v.trkL : w.position.x < -0.2 ? v.trkR : v.wheelA * 0.37; w.rotation.x = d / (w.userData.r || 0.37); }
    if (v.vis.trk) for (const t of v.vis.trk) t.uOff.value = ((t.side > 0 ? v.trkL : t.side < 0 ? v.trkR : v.wheelA * 0.37) * t.k) % t.L;
  } else if (v.type === 'jeep') {
    v.vis.turret.rotation.y = rel;
    v.vis.gun.rotation.x = -v.aimPitch;
    v.wheelA += v.speed * dt / (v.vis.model ? 0.54 : 0.44);
    for (const w of v.vis.wheels) w.rotation.x = v.wheelA;
    v.steerV = (v.steerV || 0) + ((v.f2 || 0) - (v.steerV || 0)) * Math.min(1, dt * 12);
    if (v.vis.steerers) for (const sg of v.vis.steerers) sg.rotation.y = v.steerV;     // front wheels turn
  } else if (v.type === 'moto') {
    if (v.vis.harley) animHarley(v, dt, rel);
    else { v.vis.turret.rotation.y = rel; v.vis.gun.rotation.x = -v.aimPitch; }
    v.wheelA += v.speed * dt / (v.vis.harley ? 0.335 : 0.41);
    for (const w of v.vis.wheels) w.rotation.x = v.wheelA;
    v.steerV = (v.steerV || 0) + ((v.f2 || 0) - (v.steerV || 0)) * Math.min(1, dt * 12);
    if (v.vis.steer) v.vis.steer.rotation.y = v.steerV;                                // fork, handlebars and front wheel
  } else if (v.type === 'icbm') {
    v.vis.canister.rotation.x = -v.f2 * 1.5;
    v.wheelA += v.speed * dt / 0.82;
    for (const w of v.vis.wheels) w.rotation.x = v.wheelA;
  } else if (v.type === 'drone') {
    if (v.air) for (const p of v.vis.props) p.rotation.y += dt * 60;
  } else if (v.type === 'soldier') {
    // walking: swing the legs with the pace; the body faces where he aims
    const pace = Math.min(1, (v.f2 || 0) / 3.5);
    v.walkA = (v.walkA || 0) + (v.f2 || 0) * dt * 2.1;
    if (v.vis.legs) v.vis.legs.forEach((L, i) => { L.b.quaternion.copy(L.q0); L.b.rotateX(Math.sin(v.walkA + i * Math.PI) * 0.55 * pace); });
    if (v.vis.knees) v.vis.knees.forEach((L, i) => { L.b.quaternion.copy(L.q0); L.b.rotateX(-Math.max(0, Math.sin(v.walkA + i * Math.PI + 1.2)) * 0.7 * pace); });
    if (v.vis.rifle) v.vis.rifle.rotation.x = -Math.max(-0.5, Math.min(0.6, v.aimPitch)) * 0.5;
  } else if (v.type === 'gunner') {
    v.vis.turret.rotation.y = rel;
    v.vis.gun.rotation.x = -v.aimPitch;
  } else if (v.type === 'plane' && v.vis.heli) {
    animHeli(v, dt);
  } else if (v.type === 'plane') {
    v.vis.gear.visible = !v.air && !v.vis.lo;
    v.vis.bombs.forEach((b, i) => { b.visible = i < v.bombs; });
    v.vis.missiles.forEach((m, i) => { m.visible = v.rk > i * 8; });
    if (v.vis.canopy) v.vis.canopy.rotation.x = v.air || Math.abs(v.speed) > 6 ? 0.42 : 0;
    const k = v.air ? 0.4 + v.f2 * 0.8 : v.f2 * 0.5;
    v.vis.flame.scale.set(1, 0.3 + k, 1); v.vis.core.scale.set(1, 0.3 + k, 1);
    if (v.vis.flameU) { v.vis.flameU.power.value = k; v.vis.flameU.time.value = performance.now() / 1000; }
    if (v.vis.surf) animSurfaces(v, dt);
    v.vis.flame.visible = v.vis.core.visible = !v.vis.noFlame && v.alive && !v.dead && (v.f2 > 0.05 || v.air);
  } else if (v.type === 'ship') {
    for (let i = 0; i < 3; i++) {
      const T = TURRETS[i];
      let a = wrap(rel - T.rest); a = Math.max(-ARC, Math.min(ARC, a));
      v.vis.turrets[i].g.rotation.y = T.rest + a;
      v.vis.turrets[i].gun.rotation.x = -Math.max(-0.05, Math.min(0.6, v.aimPitch));
    }
    v.vis.radar.rotation.y += dt * 2;
  }
  if (v.vis.loParts) lodCheck(v);
  // matrices only when the machine (or a part of it) moved: most of the ~40 machines stand parked,
  // and recomputing their thousands of model nodes every frame cost more than drawing them
  if (!g._vehUMW) { g._vehUMW = true; g.updateMatrixWorld = vehMatrixWorld; }
  const sig = sq * 53 + v.pos.x + v.pos.y * 3.1 + v.pos.z * 7.3 + v.h * 11 + v.p * 13 + v.r * 17 + v.aimYaw * 19 + v.aimPitch * 23 + (v.wheelA || 0) * 29 + (v.steerV || 0) * 31 + (v.f2 || 0) * 37 + (v.walkA || 0) * 41 + (v.vis.lo ? 43 : 0) + (v.air ? 47 : 0) + (v.speed || 0) * 53;
  if (sig !== g._sig || v.type === 'ship' || v.type === 'drone' || v.dead || --g._refresh <= 0) {
    g._sig = sig; g._refresh = 50 + (v.n * 7) % 30;          // a full refresh now and then anyway
    g.updateMatrixWorld(true);
    v.inv.copy(g.matrixWorld).invert();
  }
}
// a vehicle's group only recomputes when asked to (forced); the renderer's per-frame pass skips it
function vehMatrixWorld(force) { if (force) THREE.Object3D.prototype.updateMatrixWorld.call(this, true); }
function syncVehicles() {
  if (!room) return;
  for (const d of room.vehicles) {
    let v = vehicles.get(d.vid);
    if (!v) { v = makeVehicle(d); continue; }
    v.hp = d.hp; v.max = d.max; v.driver = d.driver; v.gunner = d.gunner || null; v.spent = !!d.spent;
    v.bot = d.bot || null;
    if (v.auto !== (d.auto || null)) { v.auto = d.auto || null; v.ai = null; }
    if (v.type === 'icbm' && d.ammo != null) v.icbms = Math.min(v.icbms, d.ammo);
    if (!d.alive && v.alive && !v.dead) { v.alive = false; v.vis.g.visible = false; }
    if (d.alive && !v.alive && !v.dead) { resetVehicle(v, d); if (d.st) applyState(v, d.st, true); }
  }
}
function clearVehicles() { for (const v of vehicles.values()) { scene.remove(v.vis.g); v.marker.remove(); } vehicles.clear(); }
function destroyVis(v) {
  v.alive = false;
  v.dead = { t: 0, vy: v.type === 'plane' && v.air ? Math.min(0, fwd(v.h, v.p, _v1).y * v.speed) : 0, spin: (Math.random() - .5) * 2 };
  for (const m of v.vis.mats) m.color.multiplyScalar(0.3);
  if (v.type === 'plane') v.vis.flame.visible = v.vis.core.visible = false;
  if (v.type === 'soldier') { v.p = -1.45; v.h = v.aimYaw; audio.at('hit', v.pos, 0.8, 0.7, 500); return; }
  const big = v.type === 'ship' ? 3 : v.type === 'tank' ? 1.6 : 1.2;
  particles.explosion(v.pos.clone().setY(v.pos.y + 2), big);
  audio.boom(v.pos, 0.8); audio.at('explosion', v.pos, v.type === 'drone' || v.type === 'gunner' ? 0.9 : 1.6, v.type === 'ship' ? 0.8 : 1, 2600);
  if (v.type === 'tank' && v.vis.turret) v.vis.turret.rotation.z = 0.25;
  if (v.type === 'drone') v.vis.g.visible = false;
}
function updateDead(v, dt) {
  const d = v.dead; d.t += dt;
  if (v.type === 'plane' && d.vy !== null) {
    const ground = Math.max(H(v.pos.x, v.pos.z), 0);
    if (v.pos.y > ground + 1.5) {
      d.vy -= 25 * dt; v.pos.y += d.vy * dt;
      v.pos.addScaledVector(fwd(v.h, 0, _v1), v.speed * 0.6 * dt);
      v.r += d.spin * dt; v.p = Math.max(-1, v.p - 0.4 * dt);
      if (v.pos.y <= ground + 1.5) { v.pos.y = ground + 1; particles.explosion(v.pos, 1.3); audio.boom(v.pos, 1); }
    }
  }
  if (v.type === 'ship') { v.pos.y -= 1.2 * dt; v.r += 0.04 * dt; }
  if (v.type === 'soldier') { v.vis.g.position.y = v.pos.y + 0.25; if (d.t > 30) v.vis.g.visible = false; return; }
  v.smokeT -= dt;
  if (v.smokeT <= 0 && d.t < 20) { v.smokeT = 0.15; particles.smoke(_v1.copy(v.pos).setY(v.pos.y + 2.5), true); if (d.t < 6) particles.fire(_v1.copy(v.pos).setY(v.pos.y + 1.5)); }
  if (d.t > 22 && (v.type === 'ship' || H(v.pos.x, v.pos.z) < 0)) v.vis.g.visible = false;   // wrecks on land stay
}

// ═══════════ EXTRA VEHICLE DETAIL ═══════════
const DM = {
  dark: new THREE.MeshStandardMaterial({ color: 0x232526, roughness: .6, metalness: .4, flatShading: true }),
  steel: new THREE.MeshStandardMaterial({ color: 0x8a8f92, roughness: .5, metalness: .6, flatShading: true }),
  white: new THREE.MeshStandardMaterial({ color: 0xe0ded6, roughness: .7, flatShading: true }),
  red: new THREE.MeshStandardMaterial({ color: 0xb02a20, roughness: .6, emissive: 0x300400, flatShading: true }),
  amber: new THREE.MeshStandardMaterial({ color: 0xe8a020, roughness: .5, emissive: 0x402000, flatShading: true }),
  yellow: new THREE.MeshStandardMaterial({ color: 0xd9b02a, roughness: .8, flatShading: true }),
  olive: new THREE.MeshStandardMaterial({ color: 0x4a5232, roughness: .9, flatShading: true }),
  wood: new THREE.MeshStandardMaterial({ color: 0x6b5438, roughness: 1, flatShading: true }),
  canvas: new THREE.MeshStandardMaterial({ color: 0x77704f, roughness: 1, flatShading: true }),
  lamp: new THREE.MeshBasicMaterial({ color: 0xfff3c4 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x9fc0d0, roughness: .1, metalness: .3, transparent: true, opacity: .35 }),
};
function addDetail(type, v, col) {
  const P = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; parent.add(m); return m; };
  const B = (w, h, d) => new THREE.BoxGeometry(w, h, d), C = (r, l, n = 8, r2 = r) => new THREE.CylinderGeometry(r2, r, l, n);
  const HP2 = Math.PI / 2, g = v.g;
  if (type === 'tank') {
    const ex = new THREE.Group(); g.add(ex);
    for (const sx of [-1, 1]) {
      P(ex, C(0.36, 1.25, 10), DM.olive, sx * 0.75, 1.72, -3.62, 0, 0, HP2);                 // external fuel drums
      for (const o of [-0.4, 0.4]) P(ex, C(0.375, 0.06, 10), DM.dark, sx * 0.75 + o, 1.72, -3.62, 0, 0, HP2);
      P(ex, B(0.34, 0.16, 0.06), DM.red, sx * 1.45, 1.25, -3.74);                              // tail lights
      P(ex, B(0.55, 0.5, 0.05), DM.dark, sx * 1.5, 0.85, 3.72, 0.3);                           // mud flaps
      P(ex, B(0.5, 0.55, 0.05), DM.dark, sx * 1.5, 0.8, -3.78, -0.2);
      P(ex, C(0.1, 0.5, 6), DM.steel, sx * 1.0, 1.05, 3.85, HP2);                              // tow shackles
      P(ex, B(0.09, 0.09, 1.5), DM.steel, sx * 1.72, 1.5, 1.2);                                // crowbar / tools on the fenders
    }
    P(ex, C(0.17, 3.1, 7), DM.wood, 0, 1.32, -3.98, 0, 0, HP2);                               // unditching log
    for (const o of [-1.1, 1.1]) P(ex, B(0.08, 0.4, 0.42), DM.steel, o, 1.32, -3.98);
    P(ex, new THREE.TorusGeometry(0.34, 0.045, 5, 12), DM.steel, 0.6, 1.5, 3.3, HP2 - 0.4);     // coiled tow cable
    const tex = new THREE.Group(); v.turret.add(tex);
    P(tex, C(0.26, 2.2, 8), DM.canvas, 0, 0.75, -2.35, 0, 0, HP2);                             // rolled tarp
    for (const o of [-0.7, 0, 0.7]) P(tex, B(0.06, 0.56, 0.56), DM.dark, o, 0.75, -2.35);
    compact(ex, new Set()); compact(tex, new Set());
  } else if (type === 'jeep') {
    for (let i = 0; i < 4; i++) P(g, B(1.2, 0.03, 0.08), DM.dark, 0, 1.56, 0.95 + i * 0.28);        // bonnet louvres
    P(g, B(1.7, 0.66, 0.02), DM.glass, 0, 1.86, 0.63, -0.25);                                    // windscreen glass
    P(g, B(1.6, 0.25, 0.3), DM.dark, 0, 1.45, 0.45);                                             // dashboard
    P(g, C(0.3, 0.02, 14), DM.white, 0, 1.565, 1.55);                                            // bonnet marking
    P(g, B(0.5, 0.2, 0.03), DM.white, 0, 0.78, 2.36); P(g, B(0.5, 0.2, 0.03), DM.white, 0.5, 0.95, -2.31);   // plates
    P(g, new THREE.TorusGeometry(0.2, 0.04, 5, 10), DM.canvas, -0.55, 0.9, 2.38);                // rope coil
    P(g, C(0.14, 1.8, 7), DM.canvas, 0, 2.32, -0.75, 0, 0, HP2);                                 // rolled canvas on the roll bar
    P(g, B(0.4, 0.3, 0.3), DM.olive, -0.62, 1.38, -1.55); P(g, C(0.012, 0.9, 3), DM.dark, -0.62, 1.95, -1.55);   // radio
    P(g, B(0.06, 0.06, 1.1), DM.wood, -1.0, 1.25, -0.3); P(g, B(0.05, 0.26, 0.2), DM.steel, -1.0, 1.25, -0.9);  // shovel
    P(g, B(0.05, 0.05, 0.8), DM.wood, -1.0, 1.05, -0.2); P(g, B(0.05, 0.2, 0.12), DM.steel, -1.0, 1.05, 0.22);  // axe
    for (const sx of [-1, 1]) {
      P(g, B(0.5, 0.6, 0.12), DM.canvas, sx * 0.45, 1.85, -0.38, -0.12);                         // seat backs
      P(g, B(0.16, 0.12, 0.05), DM.red, sx * 0.8, 1.05, -2.12); P(g, B(0.12, 0.1, 0.05), DM.amber, sx * 0.85, 1.05, 2.14);
      P(g, new THREE.TorusGeometry(0.17, 0.02, 4, 10), DM.dark, sx * 0.6, 1.2, 2.22);            // headlight guards
      P(g, B(0.04, 0.5, 0.04), DM.dark, sx * 0.7, 1.0, 2.3); P(g, B(0.04, 0.5, 0.04), DM.dark, sx * 0.25, 1.0, 2.3);   // bull bar
      P(g, C(0.1, 0.6, 6), DM.dark, sx * 0.75, 0.55, -1.9, HP2);                                 // exhaust / drawbar
    }
    for (const w of v.wheels) { const hub = new THREE.Mesh(C(0.2, 0.36, 8), DM.olive); hub.rotation.z = HP2; w.add(hub); }
    P(v.gun, B(0.05, 0.12, 0.5), DM.yellow, 0.14, -0.02, 0.35);                                   // ammo belt
    P(v.gun, B(0.05, 0.2, 0.3), DM.dark, 0, -0.18, -0.25); P(v.gun, B(0.3, 0.05, 0.05), DM.dark, 0, -0.1, -0.42);   // grips
  } else if (type === 'plane') {
    for (const z of [-4.2, -2.1, 0, 2.1]) P(g, C(1.0 + (z + 5) * 0.008, 0.04, 8, 1.0 + (z + 5) * 0.008), DM.dark, 0, 0, z, HP2).scale.set(1.012, 1, 1.012);   // panel lines
    P(g, C(1.0, 0.45, 8, 1.0), DM.white, 0, 0, -3.3, HP2).scale.set(1.02, 1, 1.02);                // identification band
    P(g, B(0.07, 0.05, 4.0), DM.dark, 0, 1.68, 4.4);                                             // canopy frame
    for (const z of [3.3, 5.5]) P(g, new THREE.TorusGeometry(0.72, 0.035, 4, 10, Math.PI), DM.dark, 0, 1.0, z);
    for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; P(g, B(0.42, 0.05, 1.1), DM.dark, Math.cos(a) * 0.86, Math.sin(a) * 0.86, -7.35, 0.12 * Math.sin(a), 0, a + HP2); }   // nozzle petals
    P(g, B(0.05, 0.55, 0.7), DM.dark, 0, 1.35, 0.3); P(g, B(0.05, 0.4, 0.5), DM.dark, 0, -1.2, 2.2);   // blade antennas
    P(g, C(0.05, 1.7, 5), DM.steel, 0.75, 0.55, 7.0, HP2);                                        // refuelling probe
    P(g, B(0.5, 0.3, 0.5), DM.dark, 0, -1.02, 6.2);                                              // sensor pod
    for (const sx of [-1, 1]) {
      P(g, C(0.11, 1.0, 6), DM.dark, sx * 1.1, 0.35, 5.6, HP2);                                   // gun ports
      P(g, B(0.05, 0.5, 1.5), DM.dark, sx * 1.92, -0.2, 1.4, 0, 0, sx * 0.12);                     // intake splitters
      P(g, B(0.7, 0.03, 1.1), DM.white, sx * 7.0, -0.09, -4.0);                                   // wingtip stripes
      P(g, B(3.4, 0.03, 0.1), DM.dark, sx * 4.4, -0.095, -3.0, 0, sx * 0.42);                      // slat line
      P(g, B(0.03, 0.9, 0.5), DM.white, sx * (1.0 + 0.72), 3.2, -7.4, 0, 0, -sx * 0.28);           // fin flashes
      const om = new THREE.Group(); om.position.set(sx * 6.0, -0.62, -3.5); g.add(om);            // outer pylon with a short-range missile
      P(om, C(0.11, 2.3, 6), DM.white, 0, 0, 0, HP2); P(om, new THREE.ConeGeometry(0.11, 0.4, 6), DM.dark, 0, 0, 1.35, HP2);
      P(om, B(0.55, 0.03, 0.35), DM.dark, 0, 0, -0.95); P(om, B(0.03, 0.55, 0.35), DM.dark, 0, 0, -0.95); P(om, B(0.1, 0.4, 0.9), DM.dark, 0, 0.3, 0);
      const tk = new THREE.Group(); tk.position.set(sx * 1.2, -1.15, -1.6); g.add(tk);            // conformal fuel tanks
      P(tk, new THREE.CapsuleGeometry(0.32, 2.6, 3, 8), v.mats[1], 0, 0, 0, HP2);
    }
    if (v.gear) for (const [x, z] of [[0, 5.2], [-1.9, -2.2], [1.9, -2.2]]) { P(v.gear, B(0.05, 0.9, 0.5), DM.steel, x, -1.0, z + 0.3, 0.35); P(v.gear, C(0.2, 0.26, 8), DM.steel, x, -1.56, z, 0, 0, HP2); }
  } else if (type === 'ship') {
    for (const sx of [-1, 1]) {
      P(g, B(0.04, 0.22, 20), DM.white, sx * 3.93, -0.3, -5);                                     // waterline stripe
      P(g, B(1.6, 0.15, 2.4), v.mats[1], sx * 3.3, 7.3, 6.4); P(g, B(0.05, 0.7, 2.4), DM.white, sx * 4.08, 7.7, 6.4);   // bridge wings
      P(g, C(0.28, 0.4, 8), DM.dark, sx * 3.7, 7.75, 7.2, HP2); P(g, C(0.22, 0.05, 8), DM.lamp, sx * 3.7, 7.75, 7.42, HP2);   // searchlights
      for (let z = 1.5; z <= 7.5; z += 1.5) P(g, C(0.15, 0.05, 8), DM.dark, sx * 2.62, 5.4, z, 0, 0, HP2);      // portholes on the bridge block
      for (let z = -12; z <= -7; z += 1.6) P(g, C(0.15, 0.05, 8), DM.dark, sx * 2.32, 4.9, z, 0, 0, HP2);
      for (const z of [18, 8, -2, -18]) { P(g, C(0.16, 0.5, 6), DM.dark, sx * 3.3 * (z > 15 ? 0.6 : 1), 3.5, z); P(g, C(0.22, 0.08, 6), DM.dark, sx * 3.3 * (z > 15 ? 0.6 : 1), 3.78, z); }   // bollards
      P(g, new THREE.TorusGeometry(0.33, 0.09, 5, 10), DM.red, sx * 2.63, 4.6, 0.0, 0, HP2);        // life rings
      P(g, new THREE.TorusGeometry(0.33, 0.09, 5, 10), DM.red, sx * 2.33, 4.4, -6.5, 0, HP2);
      P(g, B(0.9, 0.7, 1.4), DM.olive, sx * 2.9, 3.6, -16.5);                                     // ready-ammo lockers
      P(g, C(0.3, 0.9, 8), DM.steel, sx * 1.6, 3.7, 12.2);                                        // vents
      P(g, C(0.4, 0.3, 8, 0.25), DM.steel, sx * 1.6, 4.25, 12.2);
      P(g, B(0.06, 3.2, 0.5), DM.steel, sx * 2.62, 5.0, 8.2);                                      // ladders
      for (let k = 0; k < 6; k++) P(g, B(0.08, 0.04, 0.5), DM.dark, sx * 2.66, 3.6 + k * 0.5, 8.2);
      P(g, C(0.12, 1.5, 6), DM.steel, sx * 0.9, 9.8, -2.8, 0.1);                                   // funnel pipes
      P(g, C(0.5, 0.35, 8), DM.dark, sx * 1.4, 3.45, 20.2);                                        // capstans
    }
    P(g, C(1.5, 0.35, 10, 1.45), DM.dark, 0, 9.3, -2.85, -0.12);                                   // funnel band
    P(g, new THREE.SphereGeometry(0.75, 10, 8), DM.white, 0, 9.75, 4.6);                           // radar dome
    P(g, C(0.16, 6, 6, 0.1), DM.dark, 0, 9.4, -11.5); P(g, B(3, 0.14, 0.14), DM.dark, 0, 11.4, -11.5);   // aft mast
    P(g, C(0.05, 2.4, 4), DM.steel, 0, 4.4, 23.2);                                                // jack staff
    for (let z = -20; z <= 20; z += 4) P(g, B(7.2 * (Math.abs(z) > 14 ? 0.55 : 1), 0.02, 0.06), DM.dark, 0, 3.27, z);   // deck seams
    P(g, B(1.6, 0.25, 1.6), DM.dark, 0, 3.4, -19.5); P(g, B(1.4, 0.2, 2.2), DM.dark, 0, 3.4, 9.0);   // hatches
    P(g, B(5.3, 0.12, 8.1), DM.dark, 0, 6.65, 4.5); P(g, B(4.7, 0.12, 7.1), DM.dark, 0, 5.85, -9.2);   // roof edges
    for (const t of v.turrets) {
      P(t.g, B(4.1, 0.34, 0.4), DM.dark, 0, 1.75, -0.7);                                          // rangefinder arms
      P(t.g, C(0.35, 0.14, 8), DM.dark, 0.8, 2.16, -0.3); P(t.g, B(0.08, 1.0, 0.08), DM.steel, 1.72, 1.3, -1.0);   // hatch, ladder
      P(t.g, B(2.3, 0.9, 0.5), DM.canvas, 0, 1.3, 2.75, 0.2);                                      // blast bags
      for (const bx of [-0.65, 0.65]) P(t.gun, C(0.26, 0.5, 8), DM.dark, bx, 0, 5.9, HP2);          // muzzle rings
    }
  } else if (type === 'icbm') {
    for (const sx of [-1, 1]) {
      P(g, B(0.3, 0.2, 0.05), DM.dark, sx * 1.95, 3.5, 10.2); P(g, B(0.04, 0.5, 0.04), DM.dark, sx * 1.8, 3.3, 10.2);     // mirrors
      P(g, B(0.06, 1.5, 0.5), DM.steel, sx * 1.66, 2.1, 8.1); for (let k = 0; k < 4; k++) P(g, B(0.1, 0.04, 0.5), DM.dark, sx * 1.7, 1.5 + k * 0.4, 8.1);   // cab ladders
      P(g, C(0.14, 0.12, 8), DM.amber, sx * 1.05, 3.78, 9.0);                                      // roof beacons
      P(g, B(0.6, 0.5, 0.03), DM.dark, sx * 1.05, 2.4, 10.33);                                     // grilles
      P(g, B(0.3, 0.16, 0.05), DM.red, sx * 1.3, 1.6, -10.28); P(g, B(0.2, 0.12, 0.05), DM.amber, sx * 1.4, 1.75, 10.42);
      P(g, C(0.42, 2.6, 10), DM.olive, sx * 1.15, 1.25, -0.7, HP2);                                 // fuel tanks between the axle groups
      P(g, C(0.1, 2.2, 6), DM.dark, sx * 1.7, 3.3, -6.5, 0.15);                                    // exhaust stacks
      P(g, B(0.25, 0.25, 1.2), DM.steel, sx * 1.9, 1.3, -1); P(g, B(0.25, 0.25, 1.2), DM.steel, sx * 1.9, 1.3, -9.4);   // outrigger beams
      P(g, B(0.45, 0.08, 0.45), DM.steel, sx * 2.2, 0.95, -1); P(g, B(0.45, 0.08, 0.45), DM.steel, sx * 2.2, 0.95, -9.4);
      P(g, B(0.52, 0.04, 0.9), DM.dark, sx * 1.45, 3.22, -3); P(g, B(0.04, 0.3, 0.04), DM.steel, sx * 1.72, 2.9, -1.2);   // locker lids, handles
      for (let k = 0; k < 5; k++) P(g, B(0.06, 0.12, 0.3), k % 2 ? DM.dark : DM.yellow, sx * 1.66, 1.2, 10.25 - k * 0.0 + 0, 0, 0, 0).position.set(sx * (0.3 + k * 0.3), 1.3, 10.57);   // hazard stripes on the bumper
    }
    P(g, C(0.75, 0.5, 10), DM.dark, 0, 2.4, -10.0, HP2);                                           // spare wheel
    P(g, B(0.7, 0.3, 0.04), DM.white, 0, 1.3, -10.3);
    P(g, C(0.015, 2.4, 3), DM.dark, 1.5, 4.6, 8.2, -0.15);                                         // whip antenna
    for (const z of [3, 9, 15]) P(v.canister, B(2.3, 0.25, 0.4), DM.dark, 0, -0.45, z);            // cradle saddles
    P(v.canister, C(1.04, 1.0, 14), DM.yellow, 0, 0.55, 18.6, HP2); P(v.canister, C(1.045, 0.25, 14), DM.dark, 0, 0.55, 18.6, HP2);   // warning band
    P(v.canister, B(0.3, 0.2, 12), DM.dark, 0.95, 0.9, 9);                                         // cable duct
  } else if (type === 'drone') {
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      P(g, new THREE.TorusGeometry(0.26, 0.012, 4, 14), DM.dark, sx * 0.48, 0.13, sz * 0.48, HP2);    // prop guards
      P(g, new THREE.SphereGeometry(0.025, 5, 4), sz > 0 ? DM.lamp : DM.red, sx * 0.48, 0.0, sz * 0.48);
      P(g, B(0.02, 0.14, 0.02), DM.dark, sx * 0.14, -0.1, sz * 0.2);                                // skids
    }
    P(g, B(0.3, 0.02, 0.06), DM.yellow, 0, 0.18, -0.05); P(g, B(0.02, 0.02, 0.5), DM.dark, 0.09, -0.18, 0.1); P(g, B(0.02, 0.02, 0.5), DM.dark, -0.09, -0.18, 0.1);
    P(g, new THREE.SphereGeometry(0.03, 5, 4), DM.dark, 0.1, 0.56, -0.28); P(g, B(0.03, 0.03, 0.12), DM.steel, 0, -0.13, 0.75);   // antenna tip, fuse
  } else if (type === 'gunner') {
    P(g, B(0.5, 0.3, 0.3), DM.olive, -0.9, 0.17, -0.5); P(g, B(0.5, 0.3, 0.3), DM.olive, -0.95, 0.47, -0.45); P(g, B(0.35, 0.28, 0.45), DM.wood, 0.95, 0.52, -0.7);
    P(g, B(0.05, 0.05, 1.0), DM.wood, 1.1, 0.35, 0.5, 0.9); P(g, B(0.04, 0.22, 0.18), DM.steel, 1.1, 0.72, 0.82, 0.9);   // shovel leaning on the bags
    P(g, C(0.09, 0.22, 7), DM.olive, -0.6, 0.12, 0.3); P(g, B(0.3, 0.22, 0.2), DM.dark, 0.6, 0.12, 0.2);               // canteen, radio
    P(v.gun, B(0.04, 0.1, 0.45), DM.yellow, 0.12, -0.05, 0.3); P(v.gun, B(0.34, 0.26, 0.04), DM.steel, 0, 0.14, 0.52);     // belt, shield
    P(v.gun, B(0.26, 0.04, 0.04), DM.dark, 0, 0, -0.45); P(v.gun, B(0.04, 0.1, 0.04), DM.dark, 0, 0.16, 1.55);            // spade grips, front sight
  }
}

// ═══════════ PROJECTILES ═══════════
// shells (ballistic), bullets (fast, light drop), rockets (straight or guided to a point), SAM missiles (homing)
const shots = [];
const bulletGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 4); bulletGeo.rotateX(Math.PI / 2);
const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd27a });
const shellGeo = new THREE.SphereGeometry(0.22, 6, 4);
const shellMat = new THREE.MeshBasicMaterial({ color: 0xffe0a0 });
// a missile: body, nose cone and four tail fins (nose towards +z)
const rocketGeo = (() => {
  const parts = [new THREE.CylinderGeometry(0.15, 0.15, 2.4, 8), new THREE.ConeGeometry(0.15, 0.55, 8)];
  parts[1].translate(0, 1.47, 0);
  for (let k = 0; k < 4; k++) { const f = new THREE.BoxGeometry(0.03, 0.42, 0.34); f.translate(0, -0.95, 0.24); f.rotateY(k * Math.PI / 2); parts.push(f); }
  const g = mergeGeometries(parts.map(p => p.toNonIndexed())); g.rotateX(Math.PI / 2); g.computeVertexNormals(); return g;
})();
const rocketMat = new THREE.MeshStandardMaterial({ color: 0xd8d6cc, roughness: .5 });
const bombGeo = new THREE.CapsuleGeometry(0.28, 1.4, 3, 8); bombGeo.rotateX(Math.PI / 2);
const bombMat = new THREE.MeshStandardMaterial({ color: 0x3d4630, roughness: .6 });
const icbmGeo = (() => { const g = new THREE.CylinderGeometry(0.85, 0.85, 12, 10); g.rotateX(Math.PI / 2); return g; })();
const icbmMat = new THREE.MeshStandardMaterial({ color: 0x5d6648, roughness: .5, metalness: .3 });
const ICBM_T = 25, ICBM_R = 50;
let GRAV = 9.8;                       // set per map: Mars pulls with 3.7
const SPEC = {
  shell: { speed: 330, grav: 0, life: 6, geo: shellGeo, mat: shellMat, boom: 1.0 },
  kvshell: { speed: 300, grav: 0, life: 6, geo: shellGeo, mat: shellMat, boom: 1.7 },      // the KV-2: a bigger, slower 152 mm shell       // tank and ship shells fly dead straight to the aim
  navshell: { speed: 300, grav: 0, life: 8, geo: shellGeo, mat: shellMat, boom: 1.1 },
  mg: { speed: 650, grav: 0.3, life: 1.6, geo: bulletGeo, mat: tracerMat, len: 4 },
  ak: { speed: 715, grav: 0.3, life: 1.3, geo: bulletGeo, mat: tracerMat, len: 3 },
  sg: { speed: 520, grav: 0.5, life: 0.24, geo: bulletGeo, mat: tracerMat, len: 5 },
  cannon: { speed: 900, grav: 0.2, life: 1.4, geo: bulletGeo, mat: tracerMat, len: 7 },
  icbm: { speed: 0, grav: 0, life: 60, geo: icbmGeo, mat: icbmMat, boom: 6, trail: true },
  bomb: { speed: 0, grav: 1.6, life: 25, geo: bombGeo, mat: bombMat, boom: 2.4, splash: 18 },
  b2bomb: { speed: 0, grav: 1.6, life: 25, geo: bombGeo, mat: bombMat, boom: 1.6, splash: 11 },
  rocket: { speed: 230, grav: 0, life: 8, geo: rocketGeo, mat: rocketMat, boom: 1.0, splash: 9, trail: true },
  navrocket: { speed: 170, grav: 0, life: 10, geo: rocketGeo, mat: rocketMat, boom: 1.2, splash: 9, trail: true },
  chain: { speed: 800, grav: 0.25, life: 2.2, geo: bulletGeo, mat: tracerMat, len: 6, boom: 0.35, splash: 2.5 },
  hydra: { speed: 260, grav: 0.15, life: 7, geo: rocketGeo, mat: rocketMat, boom: 0.9, splash: 7, trail: true },
  hellfire: { speed: 210, grav: 0, life: 12, geo: rocketGeo, mat: rocketMat, boom: 1.3, splash: 8, trail: true },
};
// spawn a projectile; mine=true means I simulate hits and report them
function spawnShot(k, o, vel, mine, ownerVid, extra = {}) {
  const sp = SPEC[k];
  const mesh = new THREE.Mesh(sp.geo, sp.mat);
  if (sp.len) mesh.scale.z = sp.len;
  mesh.position.copy(o); scene.add(mesh);
  const s = Object.assign({ k, pos: o.clone(), o0: o.clone(), vel: vel.clone(), mine, ownerVid, age: 0, mesh, trailT: 0 }, extra);
  // a jet's missile drops off the pylon first, then lights its motor and accelerates
  if (k === 'rocket') { s.vmax = vel.length(); s.dir0 = vel.clone().normalize(); s.drop = 0.32; s.vel.setLength(Math.max(45, s.vmax * 0.36)); s.offY = 0; s.fallV = 0; }
  shots.push(s);
}
function teamOfVid(vid) { const v = vehicles.get(vid); return v ? v.team : -1; }
function sheltered(v, pt) {
  if (v.air) return false;
  const c = coverOf(v); if (!c) return false;                     // out in the open
  return !(pt && inCover(c, pt.x, pt.z, pt.y, 0.5));              // only a blast inside (through the open side) reaches it
}
function hitVehicle(v, k, pt, scale = 1) {
  if (sheltered(v, pt)) return;
  const dmg = Math.round((DMG[k][v.type] ?? DMG[k].jeep) * scale);
  if (dmg <= 0) return;
  // machine guns barely scratch armour: only every third hit on a tank or ship takes a point
  if (k === 'mg' && (v.type === 'tank' || v.type === 'ship')) { v.mgTick = ((v.mgTick || 0) + 1) % 3; if (v.mgTick) return; }
  socket.emit('hit', { vid: v.vid, dmg, k, pt: [+pt.x.toFixed(1), +pt.y.toFixed(1), +pt.z.toFixed(1)], from: hitFrom });
}
let hitFrom = null;           // a bot's machine that fired the shot now hitting (the bot gets the credit)
// the shotgun: full damage up to 50 m, then the shot spreads out — a fifth of it at 90 m, gone at about 120 m
const sgFalloff = d => d <= 50 ? 1 : Math.max(0.05, 1 - (d - 50) / 40 * 0.8);
const HANGAR_DMG = k => (DMG[k] && DMG[k].tank) || 0;       // a hangar takes what a tank would
function impact(s, pt, kind, v) {
  const sp = SPEC[s.k];
  if (kind === 'animal' && !sp.boom) particles.blood(pt);
  if (kind === 'water') particles.splash(pt, sp.boom ? 1.4 : 0.4);
  else if (kind === 'veh' && !sp.boom) particles.spark(pt);
  else if (!sp.boom) particles.dirt(pt);
  if (sp.boom) { particles.explosion(pt, sp.boom); audio.boom(pt, sp.boom * 0.8); if (s.k === 'bomb' || s.k === 'b2bomb') shake = Math.max(shake, Math.max(0, 1 - pt.distanceTo(camera.position) / 300)); }
  else if (kind === 'veh') audio.at('ricochet', pt, 0.35, 1.2, 300);
  if (!s.mine) return;
  const ov = vehicles.get(s.ownerVid); hitFrom = ov && ov.bot ? ov.vid : null;
  const myTeam = teamOfVid(s.ownerVid);
  // an enemy repair hangar: direct hits, and blasts close to it
  if (world && world.hangars && HANGAR_DMG(s.k)) for (const hg of world.hangars) {
    if (hg.team === myTeam || hg.hp <= 0) continue;
    const near = Math.max(Math.abs(pt.x - hg.x) - hg.hx, Math.abs(pt.z - hg.z) - hg.hz, 0) < (sp.splash || 1.5) && pt.y < BASE_Y + 16;
    if (near) socket.emit('hhit', { team: hg.team, dmg: HANGAR_DMG(s.k) });
  }
  if (kind === 'veh' && v && v.vid !== s.ownerVid) hitVehicle(v, s.k, pt, s.k === 'sg' ? sgFalloff(s.o0.distanceTo(pt)) : 1);
  if (kind === 'animal' && v) hitAnimal(v, s.k, pt, s.k === 'sg' ? sgFalloff(s.o0.distanceTo(pt)) : 1);
  if (sp.splash) for (const a of animals.values()) { if (!a.alive || a === v) continue; const d = a.pos.distanceTo(pt); if (d < sp.splash + 2) hitAnimal(a, s.k, pt, 0.7 * (1 - d / (sp.splash + 2))); }
  if (sp.splash) for (const o of vehicles.values()) {   // blast damage nearby
    if (!o.alive || o === v || o.vid === s.ownerVid) continue;            // friendly fire: teammates nearby get hurt too
    const d = o.pos.distanceTo(pt);
    if (d < sp.splash + 3) hitVehicle(o, s.k, pt, 0.55 * (1 - d / (sp.splash + 3)));
  }
  hitFrom = null;
}
const _o3 = [0, 0, 0], _d3 = [0, 0, 0];
function updateShots(dt) {
  for (let i = shots.length - 1; i >= 0; i--) {
    const s = shots[i], sp = SPEC[s.k];
    s.age += dt;
    if (s.k === 'icbm') {   // ballistic arc: up, over the top, down onto the target
      if (!s.o0) s.o0 = s.pos.clone();
      const u = Math.min(1, s.age / ICBM_T), e = u * u * (3 - 2 * u);
      const px = s.pos.x, py = s.pos.y, pz = s.pos.z;
      s.pos.set(lerp(s.o0.x, s.target.x, e), lerp(s.o0.y, s.target.y, u) + 1100 * 4 * u * (1 - u), lerp(s.o0.z, s.target.z, e));
      s.vel.set(s.pos.x - px, s.pos.y - py, s.pos.z - pz); if (s.vel.lengthSq() < 1e-6) s.vel.set(0, 1, 0);
      s.mesh.position.copy(s.pos); s.mesh.lookAt(_v1.copy(s.pos).add(s.vel));
      for (let k = 0; k < 3; k++) { particles.mtrail(_v1.copy(s.pos).addScaledVector(s.vel, -k * 0.3)); particles.mflame(s.pos); }
      if (u >= 1) { icbmImpact(s); scene.remove(s.mesh); shots.splice(i, 1); }
      continue;
    }
    // guided naval rockets: climb, then dive onto the target point
    if (s.drop > 0) {                          // falling free under the wing
      // the fall is only drawn: the missile's real path stays on the line the jet aimed it along
      s.drop -= dt; s.fallV += GRAV * 1.6 * dt; s.offY -= (4 + s.fallV) * dt;
      if (s.drop <= 0) { s.vel.copy(s.dir0).multiplyScalar(s.vel.length()); particles.muzzle(s.pos, _v2.copy(s.dir0).negate()); audio.at('shoot', s.pos, 0.7, 0.55, 900); }   // motor lights: flies where the jet aimed it
    } else if (s.vmax) { if (s.vel.length() < s.vmax) s.vel.setLength(Math.min(s.vmax, s.vel.length() + 320 * dt)); s.offY *= Math.exp(-5 * dt); }
    const tvv = s.tv ? vehicles.get(s.tv) : null;
    const hom = s.k === 'rocket' || s.k === 'hellfire' || s.hm;                                  // jet missiles and a ship's locked salvo hunt their target
    const droneT = !!tvv && (tvv.type === 'drone' || isUav(tvv)) && hom;   // a locked FPV drone or UAV: the rocket hunts it down
    if (tvv && tvv.alive && !(hom && s.age > (s.hm ? 8 : 7) && !droneT)) { (s.target || (s.target = new THREE.Vector3())).copy(tvv.pos); s.target.y += tvv.type === 'ship' ? 4 : droneT ? 0 : 1.2; }
    else if (s.tv) { s.tv = null; if (hom) s.target = null; }
    if (s.target && !(s.drop > 0)) {
      const want = _v1.copy(s.target).sub(s.pos);
      const dist = want.length();
      if (s.hm && s.age < 0.9) want.set(s.vel.x, Math.abs(s.vel.length()), s.vel.z);    // out of the launcher first, then straight at it
      else if (s.k === 'navrocket' && !s.hm) { if (s.age < 0.9) want.set(s.vel.x, Math.abs(s.vel.length()), s.vel.z); else if (dist > 260) want.y += dist * 0.25; }
      want.normalize();
      const dir = _v2.copy(s.vel).normalize();
      const ang = Math.acos(Math.max(-1, Math.min(1, dir.dot(want))));
      if (ang > 1e-4) dir.lerp(want, Math.min(1, (droneT ? 14 : s.hm ? 2 : 1.6) * dt / ang)).normalize();
      const spd = s.hm ? Math.min(345, s.vel.length() + 320 * dt) : Math.min(sp.speed * 1.5, s.vel.length() + (s.k === 'rocket' || s.k === 'hellfire' ? 320 : 60) * dt);
      s.vel.copy(dir).multiplyScalar(spd);
    } else if (!(s.drop > 0)) s.vel.y -= GRAV * sp.grav * dt;
    // proximity fuse against a locked drone (or the target of a ship's locked salvo): close enough is a hit
    if (tvv && tvv.alive && (droneT || s.hm) && !(s.drop > 0) && s.pos.distanceTo(tvv.pos) < (droneT ? 7 : 6)) { impact(s, tvv.pos.clone(), 'veh', tvv); scene.remove(s.mesh); shots.splice(i, 1); continue; }
    const step = s.vel.length() * dt;
    _o3[0] = s.pos.x; _o3[1] = s.pos.y; _o3[2] = s.pos.z;
    _d3[0] = s.vel.x / (step / dt); _d3[1] = s.vel.y / (step / dt); _d3[2] = s.vel.z / (step / dt);
    const hit = castRay(_o3, _d3, step, s.ownerVid, { step: Math.max(2, step / 4) });
    if (hit) {
      const pt = new THREE.Vector3(_o3[0] + _d3[0] * hit.t, _o3[1] + _d3[1] * hit.t, _o3[2] + _d3[2] * hit.t);
      impact(s, pt, hit.kind, hit.v || hit.a);
      scene.remove(s.mesh); shots.splice(i, 1); continue;
    }
    s.pos.addScaledVector(s.vel, dt);
    if (s.age > sp.life) {
      if (sp.boom && s.target) impact(s, s.pos.clone(), 'air', null);
      scene.remove(s.mesh); shots.splice(i, 1); continue;
    }
    s.mesh.position.copy(s.pos); if (s.offY) s.mesh.position.y += s.offY;
    s.mesh.lookAt(_v1.copy(s.mesh.position).add(s.drop > 0 ? s.dir0 : s.vel));
    if (sp.trail && !(s.drop > 0)) { s.trailT -= dt; if (s.trailT <= 0) { s.trailT = 0.03; particles.mtrail(s.mesh.position); particles.mflame(s.mesh.position); } }
  }
}
socket.on('shot', (pid, s) => {
  if (!inGame || !s || !SPEC[s.k]) return;
  const o = new THREE.Vector3(...s.o), vel = new THREE.Vector3(...s.v);
  spawnShot(s.k, o, vel, false, s.vid, Object.assign(s.t ? { target: new THREE.Vector3(...s.t) } : {}, s.tv ? { tv: s.tv } : {}, s.hm ? { hm: true } : {}));
  if (s.tv && s.tv === myVid) logMsg('<b style="color:#ff6a50">По вам пущена ракета!</b>');
  if (s.k === 'icbm') { centerMsg('РАКЕТНЫЙ УДАР!', 'цель отмечена на карте · ' + ICBM_T + ' с до удара', 4000, '#ff5a46'); audio.play('missile_alert', 0.9); setTimeout(() => audio.play('missile_alert', 0.9), 2300); audio.at('shoot', o, 2, 0.4, 3000); return; }
  if (s.k === 'mg' || s.k === 'cannon' || s.k === 'ak') { if (Math.random() < 0.5) audio.at('shoot', o, 0.25, s.k === 'mg' ? 1.9 : s.k === 'ak' ? 2.2 : 2.4, 700); }
  else if (s.k === 'sg') { audio.at('shotgun', o, 1.0, 1, 1200); particles.muzzle(o, vel.clone().normalize()); const sv = vehicles.get(s.vid); if (sv) sv.spinT = 0; }
  else if (s.k === 'shell' || s.k === 'navshell' || s.k === 'kvshell') { audio.at(gunSound(), o, s.k === 'kvshell' ? 1.3 : 1.1, s.k === 'navshell' ? 0.85 : s.k === 'kvshell' ? 0.72 : 1, 1800); particles.muzzle(o, vel.clone().normalize()); }
  else { audio.at('shoot', o, 1, s.k.includes('rocket') ? 0.6 : 0.8); particles.muzzle(o, vel.clone().normalize()); }
});
function icbmImpact(s) {
  const pt = s.target;
  particles.explosion(pt, 7);
  for (let k = 0; k < 10; k++) { const a = k / 10 * TAU; setTimeout(() => particles.explosion(new THREE.Vector3(pt.x + Math.cos(a) * 22, pt.y + 2, pt.z + Math.sin(a) * 22), 3), 80 + k * 60); }
  audio.boom(pt, 2.5); audio.at('explosion', pt, 2.2, 0.8, 6000); setTimeout(() => audio.at('explosion', pt, 1.4, 0.6, 6000), 350);
  shake = Math.max(shake, Math.max(0.2, 1.4 - pt.distanceTo(camera.position) / 700));
  if (!s.mine) return;
  const myT = teamOfVid(s.ownerVid);
  for (const o of vehicles.values()) {
    if (!o.alive || o.vid === s.ownerVid) continue;                        // friendly fire: the strike hits whoever is there
    const d = Math.hypot(o.pos.x - pt.x, o.pos.z - pt.z);
    if (d > ICBM_R) continue;
    socket.emit('hit', { vid: o.vid, dmg: d < 16 ? 300 : Math.round(150 * (1 - d / ICBM_R)), k: 'icbm', pt: [+o.pos.x.toFixed(1), +o.pos.y.toFixed(1), +o.pos.z.toFixed(1)] });
  }
  for (const a of animals.values()) if (a.alive && Math.hypot(a.pos.x - pt.x, a.pos.z - pt.z) < ICBM_R) socket.emit('ahit', { id: a.id, dmg: 300, k: 'icbm' });
}
function fireShot(k, o, dir, extra = {}) {
  const vel = dir.clone().multiplyScalar(SPEC[k].speed);
  if (extra.inherit) vel.add(extra.inherit);
  const owner = extra.owner || myVid;
  spawnShot(k, o, vel, true, owner, Object.assign(extra.target ? { target: extra.target.clone() } : {}, extra.tv ? { tv: extra.tv } : {}, extra.hm ? { hm: true } : {}));
  socket.emit('shot', { k, vid: owner, o: [+o.x.toFixed(2), +o.y.toFixed(2), +o.z.toFixed(2)], v: [+vel.x.toFixed(1), +vel.y.toFixed(1), +vel.z.toFixed(1)], t: extra.target ? [+extra.target.x.toFixed(1), +extra.target.y.toFixed(1), +extra.target.z.toFixed(1)] : null, tv: extra.tv || null, hm: extra.hm ? 1 : 0 });
}
function clearShots() { for (const s of shots) scene.remove(s.mesh); shots.length = 0; for (const m of sams) scene.remove(m.mesh); sams.length = 0; }

// ═══════════ ПВО ═══════════
// each client runs the enemy SAM sites against its own plane only
const SAM_RANGE = 1500, SAM_LOCK = 2, SAM_CD = 6, SAM_HOME = 6, SAM_SPEED = 300, SAM_TURN = 1.6;
const sams = [];      // SAM missiles in flight
let samLock = 0, samSeq = 0, flares = 3, flareCd = 0, samHidden = false;
// Ледяной остров: a plane flying lower than the mountains around it is lost in the ground clutter —
// the radars on the peaks can't pick it out, and missiles already in the air lose it too
function terrainMasked(v) {
  if (!ISLE() || !v) return false;
  let top = H(v.pos.x, v.pos.z);
  for (let k = 0; k < 12; k++) {
    const a = k / 12 * TAU, c = Math.cos(a), s = Math.sin(a);
    top = Math.max(top, H(v.pos.x + c * 130, v.pos.z + s * 130), H(v.pos.x + c * 280, v.pos.z + s * 280));
  }
  return v.pos.y < top - 10;
}
const samGeo = new THREE.CylinderGeometry(0.25, 0.25, 3.2, 6); samGeo.rotateX(Math.PI / 2);
function updateSamSites(dt, now) {
  if (!world) return;
  const me_ = myVehicle();
  const flyer = o => o && o.type === 'plane' && o.air && o.alive && !o.dead && !isB2(o) && !isUav(o);   // the B-2 and the UAV are invisible to ПВО radar
  const mine = flyer(me_) ? me_ : null;
  // this browser runs the ПВО against its own aircraft and against the bot aircraft it flies
  const cands = []; if (mine) cands.push(mine);
  for (const o of vehicles.values()) if (o.bot && isAuto(o) && o !== me_ && flyer(o)) cands.push(o);
  let lvl = 0;
  const maskedMe = mine && terrainMasked(mine);
  samHidden = !!maskedMe && world.samSites.some(s => s.team !== mine.team && s.top.distanceTo(mine.pos) < SAM_RANGE);
  for (const s of world.samSites) {
    s.spin += dt * (s.lockT > 0 ? 4 : 1);
    s.rad.rotation.y = s.spin;
    s.cd -= dt;
    let sees = false, target = null;
    if (now > matchStartAt) {
      // the nearest enemy aircraft in reach; a new one restarts the lock
      let bd = SAM_RANGE;
      for (const c of cands) { if (c.team === s.team) continue; const d = s.top.distanceTo(c.pos); if (d < bd && !(c === mine ? maskedMe : terrainMasked(c))) { bd = d; target = c; } }
      if (target && s.tgt !== target.vid) { s.tgt = target.vid; s.lockT = 0; }
    }
    if (target) {
      const d = s.top.distanceTo(target.pos);
      {
        _o3[0] = s.top.x; _o3[1] = s.top.y + 3; _o3[2] = s.top.z;
        const dx = target.pos.x - _o3[0], dy = target.pos.y - _o3[1], dz = target.pos.z - _o3[2];
        _d3[0] = dx / d; _d3[1] = dy / d; _d3[2] = dz / d;
        sees = rayTerrain(_o3, _d3, d - 5, 8) === null;
      }
    }
    if (sees) { s.lockT += dt; s.turn.rotation.y += (Math.atan2(target.pos.x - s.x, target.pos.z - s.z) - s.turn.rotation.y) * Math.min(1, dt * 3); }
    else s.lockT = Math.max(0, s.lockT - dt);
    if (s.lockT > 0 && target === mine) lvl = Math.max(lvl, s.lockT > SAM_LOCK * 0.5 ? 2 : 1);
    if (sees && s.lockT >= SAM_LOCK && s.cd <= 0) {
      s.cd = SAM_CD; s.lockT = SAM_LOCK * 0.5;
      const o = s.top.clone().add(_v1.set(0, 3, 0));
      const vel = new THREE.Vector3(Math.sin(s.turn.rotation.y) * 40, 80, Math.cos(s.turn.rotation.y) * 40);
      const id = myId + ':s' + samSeq++;
      launchSam({ id, pos: o, vel, target: target.vid, mine: true });
      socket.emit('missile', { id, o: [o.x, o.y, o.z], v: [vel.x, vel.y, vel.z], t: target.vid });
    }
  }
  samLock = lvl;
}
function launchSam(m) {
  m.age = 0; m.decoy = null; m.mesh = new THREE.Mesh(samGeo, rocketMat); m.mesh.position.copy(m.pos); scene.add(m.mesh);
  sams.push(m);
  audio.at('shoot', m.pos, 1.6, 0.5); particles.explosion(m.pos, 0.3);
}
socket.on('missile', (pid, m) => { if (inGame && m) launchSam({ id: m.id, pos: new THREE.Vector3(...m.o), vel: new THREE.Vector3(...m.v), target: m.t, mine: false }); });
socket.on('mboom', (pid, m) => { const i = sams.findIndex(x => x.id === m.id); if (i >= 0) { particles.explosion(sams[i].pos, 0.8); audio.boom(sams[i].pos, 0.7); scene.remove(sams[i].mesh); sams.splice(i, 1); } });
socket.on('flare', pid => {
  const p = room && room.players.find(q => q.id === pid); const v = p && vehicles.get(p.vid);
  if (!v) return;
  const decoy = launchFlares(v);
  for (const m of sams) if (m.target === v.vid && !m.decoy && Math.random() < 0.75) m.decoy = { pos: decoy };
  for (const s of shots) if (s.tv === v.vid && (s.k === 'rocket' || s.k === 'hellfire' || s.hm) && Math.random() < 0.7) { s.tv = null; s.target = null; }
});
// ═══════════ FLARES ═══════════
// A salvo like a real one: the cartridges fire one after another (a jet: 16, upwards and out to both sides in a fan;
// a helicopter: 12, thrown far out sideways), each a white-hot burning point that starts with the aircraft's speed,
// slows hard in the air and arcs down, drawing a long white smoke trail that lingers. Each flare is one glow sprite
// and one trail ribbon (a strip that faces the camera), so a salvo costs a few dozen draws, not hundreds.
const flareSalvos = [], FLARE_TRAIL_N = 90;
const flareGlowMat = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64; const c = cv.getContext('2d');
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,246,225,.42)'); g.addColorStop(0.2, 'rgba(255,226,180,.26)'); g.addColorStop(0.5, 'rgba(255,180,100,.07)'); g.addColorStop(1, 'rgba(255,150,60,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  return new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
})();
const flareTrailMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: `attribute float aA; attribute float aS; varying float vA; varying float vS; varying float vHot;
    attribute float aH;
    void main() { vA = aA; vS = aS; vHot = aH; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `varying float vA; varying float vS; varying float vHot;
    void main() { float e = 1.0 - vS * vS; vec3 c = mix(vec3(0.9, 0.89, 0.87), vec3(0.97, 0.88, 0.72), vHot * 0.6);
      gl_FragColor = vec4(c, vA * e * e); }`,
});
// returns the point the seeker missiles now chase: it follows the first flare of the salvo
function launchFlares(v) {
  const heli = isHeli(v), n = heli ? 12 : 16, gap = heli ? 0.07 : 0.055;
  const salvo = { v, heli, items: [], t: 0, decoy: v.pos.clone().add(_v1.set(0, -20, 0)) };
  for (let i = 0; i < n; i++) salvo.items.push({ at: i * gap, i, on: false, done: false });
  flareSalvos.push(salvo);
  return salvo.decoy;
}
function spawnFlare(S, it) {
  const v = S.v, h = v.h || 0, p = v.p || 0, sp = S.heli ? Math.max(0, v.speed || 0) : Math.max(40, v.speed || 0);
  const f = _v1.set(Math.sin(h) * Math.cos(p), Math.sin(p), Math.cos(h) * Math.cos(p));
  const right = _v2.set(Math.cos(h), 0, -Math.sin(h)), side = it.i % 2 ? 1 : -1, R = Math.random;
  const pos = v.pos.clone().addScaledVector(f, S.heli ? -2 : -6).add(_v3.set(0, S.heli ? 0.5 : -1.2, 0));
  // a jet throws them up and out in a fan (the cartridges sit on its back); a helicopter far out to the sides
  // (each one a bit further round the fan: the salvo opens out like the photo, not along one line)
  const fan = it.i / Math.max(1, S.items.length - 1);
  const out = S.heli ? 55 + R() * 30 : 14 + fan * 30 + R() * 10, up = S.heli ? 4 + R() * 10 : -(16 + fan * 16 + R() * 8);
  const vel = f.clone().multiplyScalar(sp * 0.7).addScaledVector(right, side * out).add(_v3.set(0, up, 0)).addScaledVector(f, -8 - R() * 8);
  const glow = new THREE.Sprite(flareGlowMat); glow.scale.setScalar(0.01); glow.position.copy(pos); scene.add(glow);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLARE_TRAIL_N * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aA', new THREE.BufferAttribute(new Float32Array(FLARE_TRAIL_N * 2), 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aH', new THREE.BufferAttribute(new Float32Array(FLARE_TRAIL_N * 2), 1).setUsage(THREE.DynamicDrawUsage));
  const sd = new Float32Array(FLARE_TRAIL_N * 2); for (let k = 0; k < FLARE_TRAIL_N; k++) { sd[k * 2] = -1; sd[k * 2 + 1] = 1; }
  geo.setAttribute('aS', new THREE.BufferAttribute(sd, 1));
  const idx = []; for (let k = 0; k < FLARE_TRAIL_N - 1; k++) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  geo.setIndex(idx); geo.setDrawRange(0, 0);
  const trail = new THREE.Mesh(geo, flareTrailMat); trail.frustumCulled = false; trail.renderOrder = 3; scene.add(trail);
  Object.assign(it, { on: true, pos, vel, glow, trail, age: 0, burn: 3.2 + R() * 1.2, pts: [], ptT: 0, drag: S.heli ? 0.8 : 1.5 });
  audio.at('shoot', pos, 0.42, 1.75 + Math.random() * 0.2, 1400);
}
const _fT = new THREE.Vector3(), _fV = new THREE.Vector3(), _fN = new THREE.Vector3();
function updateFlares(dt) {
  for (let s = flareSalvos.length - 1; s >= 0; s--) {
    const S = flareSalvos[s]; S.t += dt; let alive = false;
    for (const it of S.items) {
      if (it.done) continue; alive = true;
      if (!it.on) { if (S.t < it.at) continue; if (!S.v || !vehicles.has(S.v.vid) || !S.v.alive) { it.done = true; continue; } spawnFlare(S, it); }
      it.age += dt;
      const burning = it.age < it.burn;
      if (burning) {
        const dr = Math.exp(-it.drag * dt); it.vel.multiplyScalar(dr); it.vel.y -= 9.8 * dt;
        it.pos.addScaledVector(it.vel, dt);
        it.glow.position.copy(it.pos);
        const fade = it.age > it.burn - 0.5 ? (it.burn - it.age) / 0.5 : 1;
        it.glow.scale.setScalar(((2.8 + Math.random() * 0.7) * fade + 0.3) * Math.min(1, it.age / 0.15));
        it.ptT -= dt;
        if (it.ptT <= 0) { it.ptT = 0.04; it.pts.push({ p: it.pos.clone(), b: it.age }); if (it.pts.length > FLARE_TRAIL_N) it.pts.shift(); }
        if (it.i === 0) S.decoy.copy(it.pos);
      } else if (it.glow.parent) scene.remove(it.glow);
      // the trail: drifts up a little, widens and thins out with age
      const pts = it.pts, n = pts.length, geo = it.trail.geometry;
      const pa = geo.attributes.position.array, aa = geo.attributes.aA.array, ah = geo.attributes.aH.array;
      let any = false;
      for (let k = 0; k < n; k++) {
        const q = pts[k], age = it.age - q.b; q.p.y += 0.35 * dt;
        const a = Math.max(0, 1 - age / 5.5) ** 1.6 * 0.42 * Math.min(1, age / 0.25) * Math.min(1, k / 3);
        if (a > 0.004) any = true;
        const w = 0.25 + Math.min(5, age * 1.4);
        const qa = pts[Math.max(0, k - 1)].p, qb = burning && k === n - 1 ? it.pos : pts[Math.min(n - 1, k + 1)].p;
        _fT.subVectors(qb, qa); if (_fT.lengthSq() < 1e-6) _fT.set(0, 1, 0);
        _fV.subVectors(camera.position, q.p);
        _fN.crossVectors(_fT, _fV).normalize().multiplyScalar(w);
        pa[k * 6] = q.p.x - _fN.x; pa[k * 6 + 1] = q.p.y - _fN.y; pa[k * 6 + 2] = q.p.z - _fN.z;
        pa[k * 6 + 3] = q.p.x + _fN.x; pa[k * 6 + 4] = q.p.y + _fN.y; pa[k * 6 + 5] = q.p.z + _fN.z;
        aa[k * 2] = aa[k * 2 + 1] = a;
        ah[k * 2] = ah[k * 2 + 1] = burning ? Math.max(0, 1 - (it.age - q.b) / 0.35) : 0;
      }
      geo.attributes.position.needsUpdate = geo.attributes.aA.needsUpdate = geo.attributes.aH.needsUpdate = true;
      geo.setDrawRange(0, Math.max(0, n - 1) * 6);
      if (!burning && !any) { scene.remove(it.trail); it.trail.geometry.dispose(); it.done = true; }
    }
    if (!alive) flareSalvos.splice(s, 1);
  }
}
function updateSams(dt) {
  for (let i = sams.length - 1; i >= 0; i--) {
    const m = sams[i];
    m.age += dt;
    const tv = vehicles.get(m.target);
    let want = null;
    if (m.mine && tv && !m.lost && m.age > 0.6 && terrainMasked(tv)) m.lost = true;      // dived under the ridges: lost
    if (m.age > 0.6 && m.age < SAM_HOME && !m.lost) {
      if (m.decoy) want = _v1.copy(m.decoy.pos).sub(m.pos).normalize();
      else if (tv && tv.alive) want = _v1.copy(tv.pos).sub(m.pos).normalize();
    }
    const dir = _v2.copy(m.vel).normalize();
    if (want) { const ang = Math.acos(Math.max(-1, Math.min(1, dir.dot(want)))); if (ang > 1e-4) dir.lerp(want, Math.min(1, SAM_TURN * dt / ang)).normalize(); }
    const mspd = Math.min(SAM_SPEED, m.vel.length() + 160 * dt);
    m.vel.copy(dir).multiplyScalar(mspd);
    m.pos.addScaledVector(m.vel, dt);
    m.mesh.position.copy(m.pos); m.mesh.lookAt(_v3.copy(m.pos).add(m.vel));
    particles.mtrail(m.pos);
    let boom = m.age > 9 || m.pos.y < H(m.pos.x, m.pos.z);
    if (m.decoy && m.pos.distanceTo(m.decoy.pos) < 10) boom = true;
    if (m.mine && tv && tv.alive && m.pos.distanceTo(tv.pos) < 9) { boom = true; socket.emit('samhit', m.target); }
    if (boom) {
      particles.explosion(m.pos, 0.8); audio.boom(m.pos, 0.8);
      if (m.mine) socket.emit('mboom', { id: m.id });
      scene.remove(m.mesh); sams.splice(i, 1);
    }
  }
}

// ═══════════ INPUT ═══════════
const keys = {};
let sniper = false, gunMarker = null, markerOnEnemy = false;
let camYaw = 0, camPitch = -0.1, camDist = 14, zoom = false, mouseFire = false, mouseAlt = false, locked = false, chatOpen = false, quietUnlock = false;
const CAM = { tank: [9, 34, 15], jeep: [7, 28, 11], plane: [16, 60, 26], ship: [40, 140, 70], gunner: [3, 12, 6], icbm: [16, 55, 26], drone: [0, 0, 0], soldier: [8, 14, 11], moto: [5, 22, 9] };   // min, max, default distance
addEventListener('keydown', e => {
  if (chatOpen) {
    if (e.key === 'Enter') { const t = $('chatin').value.trim(); if (t) socket.emit('chat', t); closeChat(); }
    if (e.key === 'Escape') closeChat();
    return;
  }
  if (!inGame) return;
  if (keys[e.code]) return;
  keys[e.code] = true;
  if (e.code === 'Tab') { e.preventDefault(); $('board').classList.add('on'); renderBoard(); }
  if (e.code === 'KeyM') audio.toggle();
  if (e.code === 'KeyV') { toggleUavView(); return; }
  if (e.code === 'Escape' && uavCam) { toggleUavView(); return; }
  if (e.code === 'KeyT' && uavCam) { uavTKey = { had: !!(uavTrack && uavTrack.uav === uavCam.vid), clicked: false }; return; }
  if (e.code === 'KeyN' && uavCam) { uavNeg = !uavNeg; document.body.classList.toggle('neg', uavNeg); audio.tone(520, 0.04, 0.04); return; }
  if (e.code === 'Enter') { e.preventDefault(); openChat(); }
  if (e.code === 'KeyG' && mode === 'cmd') setStrat(!stratOn);
  if (e.code === 'Escape' && mode === 'cmd' && stratSel.size) { stratSel.clear(); renderCmdList(); return; }
  if (e.code === 'Escape' && mode === 'cmd') { $('pLobbyBtn').style.display = isHost() ? '' : 'none'; showScreen($('pause').classList.contains('on') ? null : 'pause'); }
  const v = myVehicle();
  // P from anywhere (on foot, in any machine, commander view): the team's UAV takes off and patrols on its own;
  // P again while it patrols: it comes home and lands
  if (e.code === 'KeyP' && !(mode === 'drive' && v && (isUav(v) || (v.skin === 'l9' && !mySeat)))) {
    const u = [...vehicles.values()].find(q => isUav(q) && q.team === myTeam() && q.alive && !q.dead);
    if (!u) logMsg('БПЛА нет'); else uavOrder(u, u.order && u.order.uav && u.order.mode === 'patrol' && u.order.phase !== 'done' ? 'home' : 'patrol');
  }
  if (mode === 'drive' && v && v.alive) {
    if (e.code === 'KeyX') leaveVehicle(true);
    if (e.code === 'KeyP' && v.skin === 'l9' && !mySeat && !apPick) openApMap(v);
    if (isUav(v) && e.code === 'KeyP') { socket.emit('exit'); goCommander(v); uavOrder(v, 'patrol'); }
    if (isUav(v) && e.code === 'KeyH') { socket.emit('exit'); goCommander(v); uavOrder(v, 'home'); }
    if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && v.type === 'tank') sniper = !sniper;
    if (v.type === 'ship') {
      if (e.code === 'KeyW' || e.code === 'ArrowUp') v.tel = Math.min(SHIP_TEL.length - 1, v.tel + 1);
      if (e.code === 'KeyS' || e.code === 'ArrowDown') v.tel = Math.max(0, v.tel - 1);
    }
    if (e.code === 'KeyQ') mouseAlt = true;
    if (e.code === 'KeyF' && v.type === 'plane') dropFlares();
    if ((e.code === 'Space' || e.code === 'KeyB') && v.type === 'plane') { e.preventDefault(); if (!isHeli(v)) dropBomb(); }
  }
});
addEventListener('keyup', e => { keys[e.code] = false; if (e.code === 'KeyT' && uavTKey) { if (uavTKey.had && !uavTKey.clicked) { uavTrack = null; audio.tone(440, 0.05, 0.04); } uavTKey = null; } if (e.code === 'Tab') $('board').classList.remove('on'); if (e.code === 'KeyQ') mouseAlt = false; });
function openChat() { chatOpen = true; const c = $('chatin'); c.style.display = 'block'; c.value = ''; quietUnlock = true; document.exitPointerLock && document.exitPointerLock(); setTimeout(() => c.focus(), 0); }
function closeChat() { chatOpen = false; const c = $('chatin'); c.style.display = 'none'; c.blur(); if (mode === 'drive') lockPointer(); }
function lockPointer() { if (MOBILE) { locked = inGame; return; } if (inGame && canvas.requestPointerLock) { try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) {} } }
canvas.addEventListener('mousedown', e => {
  if (!inGame) return;
  audio.unlock();
  if (uavCam && e.button === 0 && uavTKey) { const r = canvas.getBoundingClientRect(), lk = document.pointerLockElement === canvas; if (uavPick(lk ? 0.5 : (e.clientX - r.left) / r.width, lk ? 0.5 : (e.clientY - r.top) / r.height)) uavTKey.clicked = true; return; }
  if (uavCam) { if (e.button === 2) uavCam.drag = true; if (mode === 'cmd' || e.button === 2) return; }
  if (mode === 'cmd') return cmdMouseDown(e);
  if (!locked) { lockPointer(); return; }
  if (e.button === 0) mouseFire = true;
  if (e.button === 2) { const v = myVehicle(); if (v && v.type === 'tank') sniper = !sniper; else mouseAlt = true; }
});
addEventListener('mouseup', e => { if (e.button === 0) mouseFire = false; if (e.button === 2) { mouseAlt = false; cmdDrag = null; if (uavCam) uavCam.drag = false; } });
canvas.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (!locked) { mouseFire = false; mouseAlt = false; }
  if (!locked && inGame && mode === 'drive' && !quietUnlock && !chatOpen && !$('result').classList.contains('on')) { $('pLobbyBtn').style.display = isHost() ? '' : 'none'; showScreen('pause'); }
  quietUnlock = false;
  if (locked) showScreen(null);
});
addEventListener('mousemove', e => {
  // the UAV camera: right mouse held turns the camera a little; let go and it swings back
  if (uavCam && uavCam.drag) { if (Math.abs(e.movementX) < 400 && Math.abs(e.movementY) < 400) { uavCam.ox = Math.max(-0.7, Math.min(0.7, uavCam.ox - e.movementX * 0.0022)); uavCam.oy = Math.max(-0.45, Math.min(0.45, uavCam.oy - e.movementY * 0.0022)); } return; }
  if (mode === 'cmd') return cmdMouseMove(e);
  if (!locked) return;
  const tv0 = myVehicle();
  if (tv0 && tv0.tmode) { const k = tv0.tzoom / innerHeight * 1.5; tv0.tgt.x = Math.max(-MAP_X, Math.min(MAP_X, tv0.tgt.x + e.movementX * k)); tv0.tgt.z = Math.max(-MAP_Z, Math.min(MAP_Z + 300, tv0.tgt.z + e.movementY * k)); return; }
  if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;   // Chrome sometimes reports a bogus jump right after locking
  const s = sniper ? 0.00055 : zoom ? 0.0006 : 0.0021;
  camYaw -= e.movementX * s;
  camPitch = Math.max(sniper ? -0.45 : -1.2, Math.min(sniper ? 0.4 : 1.2, camPitch - e.movementY * s));
});
addEventListener('wheel', e => {
  if (!inGame) return;
  if (mode === 'cmd') return cmdWheel(e);
  const v = myVehicle(); if (!v) return;
  const c = CAM[v.type];
  if (v.tmode) { v.tzoom = Math.max(200, Math.min(1400, v.tzoom * (e.deltaY > 0 ? 1.15 : 0.87))); return; }
  if (v.type === 'tank') {   // wheel in past the closest view = gun sight, wheel out leaves it
    if (sniper) { if (e.deltaY > 0) sniper = false; return; }
    if (e.deltaY < 0 && camDist <= c[0] + 0.01) { sniper = true; return; }
  }
  if (e.deltaY > 0 && camDist >= c[1] - 0.01) {
    // scrolled out past the farthest view: rise to the commander view
    if ((v.type === 'plane' || v.type === 'drone') && v.air) { logMsg('В воздухе: <b>X</b> — бросить управление (аппарат разобьётся)'); return; }
    leaveVehicle(false);
    return;
  }
  camDist = Math.max(c[0], Math.min(c[1], camDist * (e.deltaY > 0 ? 1.15 : 0.87)));
}, { passive: true });

// ═══════════ DRIVING ═══════════
let gunN = 0;
const gunSound = () => ++gunN % 2 === 0 ? 'tank_shot_4' : 'tank_shot_' + (1 + Math.floor(Math.random() * 3));   // every second shot is the new one
const myVehicle = () => myVid ? vehicles.get(myVid) : null;
const SHIP_TEL = [-0.4, 0, 0.33, 0.66, 1];
const SHIP_TEL_TXT = ['НАЗАД', 'СТОП', '1/3', '2/3', 'ПОЛНЫЙ'];
let lockSendT = 0, lockWarnUntil = 0;
let sendT = 0, shake = 0, warnText = '', repairT = 0, reload = 0, reload2 = 0, rockets = 6, bombCd = 0, lockVid = null, lockT = 0, lockBeep = 0;
const LOCK_TIME = 1.5, LOCK_RANGE = 1500, LOCK_CONE = 0.3;
const SHIP_LOCK_RANGE = 1800, SHIP_LOCK_CONE = 0.09;
const aimPt = new THREE.Vector3(), _mk = new THREE.Vector3(), _mkv = new THREE.Vector3();
let aimHit = null;
function resetWeaponsFor(type) { akMag = 30; akReload = 0; reload = 0; reload2 = 0; rockets = 6; flares = 3; flareCd = 0; lockVid = null; lockT = 0; }
function inOwnBase(v) {
  if (v.type === 'ship') return Math.hypot(v.pos.x - PORT[v.team].x, v.pos.z - PORT[v.team].z) < 220;
  if (v.type === 'plane' && v.air) return false;
  const b = BASES[v.team];
  return Math.hypot(v.pos.x - b.x, v.pos.z - b.z) < BASE_R || (Math.abs(v.pos.x) > RWY.x0 - 40 && Math.sign(v.pos.x) === (v.team ? 1 : -1) && Math.abs(v.pos.z - rwyZ(v.team)) < 80);
}
// where the camera is looking: the point the weapons aim at
function updateAim(v) {
  const d = fwd(camYaw, camPitch, _v1);
  _o3[0] = camera.position.x; _o3[1] = camera.position.y; _o3[2] = camera.position.z;
  _d3[0] = d.x; _d3[1] = d.y; _d3[2] = d.z;
  const h = castRay(_o3, _d3, 2500, myVid, { step: 6 });
  const t = h ? h.t : 2500;
  aimPt.set(_o3[0] + d.x * t, _o3[1] + d.y * t, _o3[2] + d.z * t);
  aimHit = h;
}
// aim at the middle of a vehicle under the crosshair, a little above the ground otherwise
function aimTargetY() {
  if (aimHit && aimHit.kind === 'veh') return Math.max(aimPt.y, aimHit.v.pos.y + (aimHit.v.type === 'ship' ? 5 : 1.4));
  return aimPt.y + 0.4;
}
// elevation that drops a shell of speed V onto a point dist away and dy higher
function ballisticElev(dist, dy, V, g) {
  const v2 = V * V, root = v2 * v2 - g * (g * dist * dist + 2 * dy * v2);
  if (root < 0) return 0.6;
  return Math.atan((v2 - Math.sqrt(root)) / (g * dist));
}
// ground under the four wheel corners → pitch and roll; restY then lifts the body so no corner is underground
function groundFollow(v, x, z, len, wid) {
  const ch = Math.cos(v.h), sh = Math.sin(v.h);
  const c = [[len, wid], [len, -wid], [-len, wid], [-len, -wid]].map(([f, l]) => H(x + sh * f + ch * l, z + ch * f - sh * l));
  const hf = (c[0] + c[1]) / 2, hb = (c[2] + c[3]) / 2, hl = (c[0] + c[2]) / 2, hr = (c[1] + c[3]) / 2;
  const gf = { c, len, wid, hc: H(x, z), p: Math.atan2(hf - hb, len * 2), r: Math.atan2(hl - hr, wid * 2) };
  gf.y = restY(gf, gf.p, gf.r);
  return gf;
}
function restY(gf, p, r) {
  const tp = Math.tan(p), tr = Math.tan(r);
  let y = gf.hc - 0.12;
  [[gf.len, gf.wid], [gf.len, -gf.wid], [-gf.len, gf.wid], [-gf.len, -gf.wid]].forEach(([f, l], i) => { y = Math.max(y, gf.c[i] - f * tp - l * tr); });
  return y;
}
// two ground machines sunk into each other get eased apart (about 3 m/s), never left interlocked
function unstick(v, r, dt) {
  for (const o of vehicles.values()) {
    if (o === v || !o.alive || !o.vis.g.visible || !(o.type === 'tank' || o.type === 'jeep' || o.type === 'moto' || o.type === 'gunner')) continue;
    const rr = o.type === 'tank' ? 2.1 : o.type === 'moto' ? 1.0 : o.type === 'gunner' ? 1.2 : 1.5;
    const dx = v.pos.x - o.pos.x, dz = v.pos.z - o.pos.z, d = Math.hypot(dx, dz), pen = r + rr - d;
    if (pen <= 0.05) continue;
    const ux = d > 0.01 ? dx / d : Math.sin(v.h + 1.57), uz = d > 0.01 ? dz / d : Math.cos(v.h + 1.57), step = Math.min(pen, 3 * dt);
    const nx = v.pos.x + ux * step, nz = v.pos.z + uz * step;
    if (H(nx, nz) > -1.4) { v.pos.x = nx; v.pos.z = nz; }
  }
}
// already overlapping something (two machines rammed into each other, a remote one slid into us)? Then only
// moves that do not go deeper are refused, so the machines can always back out or drive apart instead of locking up
function blocked(x, z, r, self) {
  const sp = self && self.pos, cx = sp ? sp.x : x, cz = sp ? sp.z : z;
  for (const b of boxesIn(x - r, z - r, x + r, z + r)) if (Math.abs(x - b.x) < b.hx + r && Math.abs(z - b.z) < b.hz + r && b.y1 > H(x, z) + 0.5 && b.y0 < H(x, z) + 4) {
    const inNow = sp && Math.abs(cx - b.x) < b.hx + r && Math.abs(cz - b.z) < b.hz + r;
    if (!inNow || Math.max(Math.abs(x - b.x) - b.hx, Math.abs(z - b.z) - b.hz) < Math.max(Math.abs(cx - b.x) - b.hx, Math.abs(cz - b.z) - b.hz) - 1e-3) return true;
  }
  for (const o of vehicles.values()) {
    if (o === self || !o.vis.g.visible || o.type === 'plane' && o.air) continue;
    if (o.type === 'soldier') {
      if (!o.alive || o.dead) continue;
      const dd = Math.hypot(x - o.pos.x, z - o.pos.z);
      if (o.team !== self.team && self.type !== 'soldier' && self.type !== 'gunner') {
        const now = performance.now();
        if (dd < r + 0.9 && Math.abs(self.speed) > 2 && now - (o.crushT || 0) > 1000) { o.crushT = now; hitFrom = self.bot ? self.vid : null; hitVehicle(o, 'crush', o.pos); hitFrom = null; }
        continue;
      }
      if (dd < r + 0.5 && !(sp && dd > Math.hypot(cx - o.pos.x, cz - o.pos.z) + 1e-3)) return true;
      continue;
    }
    const rr = o.type === 'ship' ? 0 : o.type === 'tank' ? 2.1 : o.type === 'plane' ? 4.5 : o.type === 'gunner' ? 1.2 : o.type === 'drone' ? 0 : o.type === 'icbm' ? 6 : o.type === 'moto' ? 1.0 : 1.5;
    if (!rr) continue;
    const dn = Math.hypot(x - o.pos.x, z - o.pos.z);
    if (dn < r + rr && !(sp && dn > Math.hypot(cx - o.pos.x, cz - o.pos.z) + 1e-3)) return true;
  }
  if (MAP_ID === 'ruins') return Math.abs(x) > RUINS_C.WX + 50 || Math.abs(z) > RUINS_C.WZ + 50;   // «Руины»: the edge is 50 m outside the wall
  if (ISLE()) return Math.abs(x) > MAP_X + 430 || Math.abs(z) > MAP_Z + 430;       // the islands end in open sea: the water stops you, not a line on the beach
  return Math.abs(x) > MAP_X - 60 || z < -MAP_Z + 60 || z > MAP_Z;
}
// gravity on slopes for ground machines: going uphill costs speed, downhill adds it; on a slope steeper
// than ~35° the tracks/tyres lose grip and the machine slides back down
const SLIDE_SLOPE = 0.7, GRIP = 0.5;
function slopePhysics(v, dt, r) {
  const x = v.pos.x, z = v.pos.z, e = 2.5;
  const gx = (H(x + e, z) - H(x - e, z)) / (2 * e), gz = (H(x, z + e) - H(x, z - e)) / (2 * e), s = Math.hypot(gx, gz);
  const along = gx * Math.sin(v.h) + gz * Math.cos(v.h);                 // rise per metre straight ahead
  v.speed -= 9.8 * along / Math.sqrt(1 + along * along) * 0.7 * dt;
  const sl = v.slide || (v.slide = { x: 0, z: 0 });
  if (s > SLIDE_SLOPE) {
    const c = 1 / Math.sqrt(1 + s * s), a = 9.8 * (s * c - GRIP * c) + 2;
    sl.x -= gx / s * a * dt; sl.z -= gz / s * a * dt;
    if (along > 0.2) v.speed *= Math.exp(-3 * dt);                          // wheels spinning on the steep part
    if (v === myVehicle()) warnText = 'СЛИШКОМ КРУТО — СКОЛЬЗИТ';
  } else { const k = Math.exp(-5 * dt); sl.x *= k; sl.z *= k; }
  if (Math.abs(sl.x) + Math.abs(sl.z) > 0.05) {
    const nx = x + sl.x * dt, nz = z + sl.z * dt;
    if (H(nx, nz) < -1.4 || blocked(nx, nz, r, v)) { sl.x = 0; sl.z = 0; }
    else { v.pos.x = nx; v.pos.z = nz; }
  }
}
// Mars: a third of Earth's pull. Over a crest the ground falls away faster than the machine drops, so it
// leaves the ground with the upward speed it had on the slope, glides, and lands further on
const JUMP_G = 1.5, JUMP_VY = 7;      // machines fall at 1.5× Mars gravity and leave a crest at most 7 m/s upwards: a hop of a few metres, not a flight
function marsJump(v, gf, dt) {
  const ground = restY(gf, gf.p, gf.r), g = GRAV * JUMP_G;
  if (v.jumpAir) {
    v.vy -= g * dt; v.pos.y += v.vy * dt;
    // nose follows the flight path a little; roll levels out
    const fp = Math.atan2(v.vy, Math.max(4, Math.abs(v.speed))) * 0.6;
    v.p += (fp - v.p) * Math.min(1, dt * 2.5); v.r *= 1 - Math.min(1, dt * 2);
    if (v.pos.y <= ground) {
      const hard = -v.vy;
      v.pos.y = ground; v.jumpAir = false; v.vy = 0;
      if (hard > 6) { shake = Math.max(shake, Math.min(0.9, hard / 18)); audio.at('hit', v.pos, Math.min(1, hard / 15), 0.6, 300); particles.dirt(v.pos.clone()); }
      v.speed *= hard > 10 ? 0.8 : 0.95;
    }
    v.airT = (v.airT || 0) + dt;
    return;
  }
  const prev = v.pos.y, vyPrev = v.vy || 0;
  // would the ballistic path from here stay above the ground? then we are off it
  const ballistic = prev + vyPrev * dt - 0.5 * g * dt * dt;
  if (Math.abs(v.speed) > 7 && vyPrev > 0.8 && ground < ballistic - 0.08) {
    v.jumpAir = true; v.vy = Math.min(JUMP_VY, vyPrev); v.airT = 0; v.pos.y = ballistic;
    return;
  }
  v.p += (gf.p - v.p) * Math.min(1, dt * 8); v.r += (gf.r - v.r) * Math.min(1, dt * 8);
  v.pos.y = restY(gf, v.p, v.r);
  v.vy = dt > 0 ? (v.vy || 0) * 0.5 + ((v.pos.y - prev) / dt) * 0.5 : 0;       // how fast the slope carries us up
}
// the KV-2's turret isn't stabilised: when the hull turns, the turret is carried round with it; its own slow
// traverse towards the aim comes on top of that
function kvCarry(v) {
  if (v.skin !== 'kv2') return;
  const d = v._lastH == null ? 0 : wrap(v.h - v._lastH);
  if (Math.abs(d) < 0.5) v.aimYaw = wrap(v.aimYaw + d);          // (a big jump is a fresh start, not a turn)
  v._lastH = v.h;
}
function driveGround(v, dt, frozen) {
  const tank = v.type === 'tank';
  const thr = chatOpen ? 0 : (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const steer = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
  const moto = v.type === 'moto';
  const crew = moto && v.gunner && v.gunner !== myId;          // a teammate mans the sidecar machine gun
  const kv = v.skin === 'kv2';                                   // the KV-2 heavy tank: 40 km/h, slow hull and turret, slow reload, 150 a shot
  const maxF = kv ? 11.1 : tank ? 22.2 : 33.3, maxR = kv ? 5 : tank ? 8 : 10, acc = kv ? 3.5 : tank ? 6 : moto ? 13 : 11;   // 80 km/h tanks, 120 km/h jeeps and motorcycles
  const target = thr > 0 ? maxF : thr < 0 ? -maxR : 0;
  if (!v.jumpAir) v.speed += Math.max(-acc * 1.5 * dt, Math.min(acc * dt, target - v.speed));   // in the air the wheels have nothing to push on
  let turn;
  if (tank) turn = steer * (kv ? 0.375 : 0.75) * (v.speed < -0.5 ? -1 : 1);     // the KV-2 turns at half the rate (21°/s)
  else {
    // a car: the front wheels turn and the rest follows — no turning on the spot, wide turns at speed
    const L = moto ? 1.8 : 3.0, maxD = 0.6 / (1 + Math.abs(v.speed) / 45);      // the wheels still turn well at speed
    v.steerA = (v.steerA || 0) + (steer * maxD - (v.steerA || 0)) * Math.min(1, dt * 9);
    const cap = 24 / Math.max(6, Math.abs(v.speed));             // tyre grip: at full speed the turn radius is about 45 m (was 120 m)
    turn = Math.max(-cap, Math.min(cap, v.speed / L * Math.tan(v.steerA)));
    v.f2 = +v.steerA.toFixed(2);
  }
  if (frozen) return;
  const nh = wrap(v.h + turn * dt * (v.jumpAir ? 0.15 : 1));
  const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
  const r = tank ? 1.9 : moto ? 0.9 : 1.4;                     // about half the hull's width: you stop when you actually touch
  if (H(nx, nz) < -1.4) { v.speed = 0; warnText = 'ВОДА — ДАЛЬШЕ НЕ ПРОЕХАТЬ'; v.h = nh; }
  else if (blocked(nx, nz, r, v)) { v.speed *= -0.2; v.h = nh; }
  else { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
  unstick(v, r, dt);
  if (!v.jumpAir) slopePhysics(v, dt, r);
  const gf = groundFollow(v, v.pos.x, v.pos.z, tank ? 3.3 : moto ? 0.9 : 1.45, tank ? 1.45 : moto ? 0.7 : 1.1);
  if (MAP_ID === 'mars') marsJump(v, gf, dt);
  else {
    v.p += (gf.p - v.p) * Math.min(1, dt * 8); v.r += (gf.r - v.r) * Math.min(1, dt * 8);
    v.pos.y = restY(gf, v.p, v.r);              // with the tilt actually shown, so the wheels never dip into the ground
  }
  // turret: turn towards the aim point; gun elevates to land the shell there
  if (crew) { audio.engine('moto', Math.abs(thr), Math.abs(v.speed) / maxF); return; }
  const tp = _v3.set(v.pos.x, v.pos.y + (tank ? 2.4 : moto ? 1.3 : 2.3), v.pos.z);
  const want = Math.atan2(aimPt.x - tp.x, aimPt.z - tp.z);
  kvCarry(v);                                                    // the KV-2's turret turns with its hull, then slowly on its own
  const rate = kv ? 0.25 : tank ? 0.9 : 3.5;
  v.aimYaw = wrap(v.aimYaw + Math.max(-rate * dt, Math.min(rate * dt, wrap(want - v.aimYaw))));
  if (tank) { v.vis.g.updateMatrixWorld(true); v.vis.tip.getWorldPosition(tp); }   // the shell starts at the muzzle
  const dist = Math.hypot(aimPt.x - tp.x, aimPt.z - tp.z), dy = aimTargetY() - tp.y;
  const harley = v.skin === 'harley', bs = harley ? SPEC.sg : SPEC.mg;
  const el = tank ? Math.atan2(dy, dist) : Math.atan2(dy, dist) + 0.5 * GRAV * bs.grav * dist / (bs.speed * bs.speed);
  v.aimPitch += (Math.max(-0.2, Math.min(tank ? 0.35 : 0.9, el)) - v.aimPitch) * Math.min(1, dt * (tank ? 4 : 12));
  // weapons
  reload = Math.max(0, reload - dt);
  if (tank) {
    // where the shell will really land: fly it along its path
    v.vis.g.updateMatrixWorld(true);
    const mp = v.vis.tip.getWorldPosition(_mk), mv = fwd(v.aimYaw, v.aimPitch, _mkv).multiplyScalar(SPEC.shell.speed);
    markerOnEnemy = false;
    for (let i = 0; i < 110; i++) {
      const sdt = 0.05, len = mv.length() * sdt;
      _o3[0] = mp.x; _o3[1] = mp.y; _o3[2] = mp.z; _d3[0] = mv.x / (len / sdt); _d3[1] = mv.y / (len / sdt); _d3[2] = mv.z / (len / sdt);
      const mh = castRay(_o3, _d3, len, myVid, { step: 4 });
      if (mh) { mp.set(_o3[0] + _d3[0] * mh.t, _o3[1] + _d3[1] * mh.t, _o3[2] + _d3[2] * mh.t); if (mh.kind === 'veh' && mh.v.alive && mh.v.team !== v.team) markerOnEnemy = mh.v; break; }
      mp.addScaledVector(mv, sdt); mv.y -= GRAV * SPEC.shell.grav * sdt;    // shells fly straight now (grav 0): the circle must not predict a drop
    }
    gunMarker = mp;
    if (mouseFire && reload <= 0 && !chatOpen) {
      reload = kv ? 12 : 4;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const dir = fwd(v.aimYaw, v.aimPitch, new THREE.Vector3());
      fireShot(kv ? 'kvshell' : 'shell', o, dir);
      particles.muzzle(o, dir); audio.play(gunSound(), 1.0); shake = Math.max(shake, kv ? 0.8 : 0.45);
      v.speed -= kv ? 1.6 : 0.8;
    }
  } else if (harley) {
    // pump shotgun: one blast, then he spins it round his hand to cock it and aims again
    v.f1 = 0;
    const rel = wrap(v.aimYaw - v.h), inArc = Math.abs(rel) <= HARLEY.ARC + 0.05;
    gunMarker = null;
    if (mouseFire && reload <= 0 && !chatOpen && inArc) {
      reload = HARLEY.RELOAD; v.spinT = 0;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const dir = fwd(v.aimYaw, v.aimPitch, new THREE.Vector3());
      fireShot('sg', o, dir);
      particles.muzzle(o, dir); audio.play('shotgun', 1.0); shake = Math.max(shake, 0.25);
    }
    if (!inArc) warnText = warnText || 'ДРОБОВИК НЕ ДОСТАЁТ НАЗАД';
  } else {
    v.f1 = mouseFire && !chatOpen ? 1 : 0;
    if (v.f1) {
      v.fireAcc += dt;
      while (v.fireAcc > 0.09) {
        v.fireAcc -= 0.09;
        v.vis.g.updateMatrixWorld(true);
        const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
        const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.02, v.aimPitch + (Math.random() - .5) * 0.02, new THREE.Vector3());
        fireShot('mg', o, dir);
        particles.mgflash(o, dir); audio.play('shoot', 0.35, 0, 1.9);
      }
    } else v.fireAcc = Math.min(v.fireAcc, 0.09);
  }
  audio.engine(tank ? 'tank' : moto ? 'moto' : 'jeep', Math.abs(thr), Math.abs(v.speed) / maxF);
}
// Mars spaceship: lifts straight up from where it stands, flies after the mouse at any speed (it can hover),
// and with the throttle at zero it sinks gently and sets down anywhere reasonably flat
const SPACE = { VMAX: 170, TURN: 1.5, LIFT: 7, SINK: 5 };
function spaceFlight(v, dt, frozen) {
  const ground = Math.max(H(v.pos.x, v.pos.z), 0);
  if (!v.air) {
    v.speed = 0;
    const steer = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
    if (!frozen) v.h = wrap(v.h + steer * 0.8 * dt);               // turn on the spot
    v.pos.y = ground + 1.9; v.p += (0 - v.p) * Math.min(1, dt * 6); v.r += (0 - v.r) * Math.min(1, dt * 6);
    if (v.thr > 0.15 && !frozen) { v.air = true; v.vy = SPACE.LIFT; logMsg('Взлёт! Корабль летит за мышью · тяга 0 — плавная посадка'); }
    else if (v.thr > 0.02) warnText = 'ТЯГА — ВЕРТИКАЛЬНЫЙ ВЗЛЁТ';
    return false;
  }
  // flying: nose chases the mouse aim, quicker than a jet and at any speed
  const desH = camYaw, desP = Math.max(-1.3, Math.min(1.3, camPitch));
  const dh = wrap(desH - v.h), dp = desP - v.p;
  const yawRate = Math.max(-SPACE.TURN, Math.min(SPACE.TURN, dh * 2.6)), pitchRate = Math.max(-SPACE.TURN, Math.min(SPACE.TURN, dp * 2.6));
  if (!frozen) { v.h = wrap(v.h + yawRate * dt); v.p = Math.max(-1.35, Math.min(1.35, v.p + pitchRate * dt)); }
  v.r += (Math.max(-0.9, Math.min(0.9, -yawRate * 0.7)) - v.r) * (1 - Math.exp(-4 * dt));
  v.speed += (v.thr * SPACE.VMAX - v.speed) * 0.6 * dt;
  // vertical thrusters: the lift-off push fades; at zero throttle it settles down at a gentle rate
  v.vy = (v.vy || 0) * Math.exp(-1.2 * dt);
  const sink = v.thr < 0.05 ? -SPACE.SINK : 0;
  if (!frozen) { v.pos.addScaledVector(fwd(v.h, v.p, _v1), v.speed * dt); v.pos.y += (v.vy + sink) * dt; }
  if (v.pos.y > 1400) v.p = Math.min(v.p, -0.05);
  if (Math.abs(v.pos.x) > MAP_X + 200 || Math.abs(v.pos.z) > MAP_Z + 250) warnText = 'ВЕРНИТЕСЬ В ЗОНУ БОЯ';
  const agl = v.pos.y - ground;
  if (v.thr < 0.05 && agl < 40) warnText = 'ПОСАДКА · ' + Math.max(0, Math.round(agl - 1.9)) + ' м';
  let hitObj = false;
  if (v.pos.y < 80) for (const b of boxesIn(v.pos.x - 2, v.pos.z - 2, v.pos.x + 2, v.pos.z + 2)) if (Math.abs(v.pos.x - b.x) < b.hx + 2 && Math.abs(v.pos.z - b.z) < b.hz + 2 && v.pos.y < b.y1) { hitObj = true; break; }
  if (hitObj) { crashMine(v, 'crash'); return true; }
  if (agl < 1.9) {
    // a soft set-down when slow; flying into the ground fast is still a crash
    const gf = groundFollow(v, v.pos.x, v.pos.z, 5, 3);
    if (v.speed > 35 || Math.abs(gf.p) > 0.3 || Math.abs(gf.r) > 0.3) { crashMine(v, 'crash'); return true; }
    v.air = false; v.speed = 0; v.vy = 0; v.thr = 0; v.pos.y = ground + 1.9;
    logMsg('Посадка');
  }
  return false;
}
function drivePlane(v, dt, frozen) {
  if (isHeli(v)) return driveHeli(v, dt, frozen);
  if (!chatOpen) {
    if (keys.KeyW || keys.ArrowUp) v.thr = Math.min(1, v.thr + 0.6 * dt);
    if (keys.KeyS || keys.ArrowDown) v.thr = Math.max(0, v.thr - 0.6 * dt);
  }
  v.f2 = v.thr;
  const b2 = isB2(v), U = isUav(v), TAKEOFF = b2 ? B2.TAKEOFF : U ? UAV.TAKEOFF : 55, space = MAP_ID === 'mars';
  if (space) { if (spaceFlight(v, dt, frozen)) return; }
  else if (!v.air) {
    // on wheels: taxi, take-off roll
    const steer = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
    const braking = (keys.KeyS || keys.ArrowDown) && v.thr <= 0.01;
    v.speed += (v.thr * (b2 ? B2.THRUST : U ? 9 : 16) - v.speed * 0.04 - (braking ? 14 : 0.8) * Math.sign(v.speed)) * dt;
    if (Math.abs(v.speed) < 0.3 && v.thr < 0.01) v.speed = 0;
    v.speed = Math.max(-3, v.speed);
    if (!frozen) {
      v.h = wrap(v.h + steer * (0.25 + 0.5 * Math.min(1, Math.abs(v.speed) / 12)) * dt * (v.speed > 25 ? 0.3 : 1));
      const nx = v.pos.x + Math.sin(v.h) * v.speed * dt, nz = v.pos.z + Math.cos(v.h) * v.speed * dt;
      if (blocked(nx, nz, 3, v)) { if (v.speed > 15) return crashMine(v, 'crash'); v.speed = 0; }
      else { v.pos.x = nx; v.pos.z = nz; }
    }
    const gy = H(v.pos.x, v.pos.z);
    if (gy < -0.5) return crashMine(v, 'water');
    v.pos.y = Math.max(gy, 0) + 1.9;
    const gf = groundFollow(v, v.pos.x, v.pos.z, 5, 3);
    if (Math.abs(gf.p) > 0.12 && v.speed > 25) return crashMine(v, 'crash');
    v.p = gf.p * 0.5 + (v.speed > TAKEOFF * 0.8 ? 0.05 : 0); v.r = gf.r * 0.5;
    if (v.speed > TAKEOFF && camPitch > 0.06 && !frozen) {
      v.air = true; v.p = 0.12; logMsg('Взлёт! Самолёт летит за мышью');
    } else if (v.speed > TAKEOFF) warnText = 'МЫШЬ ВВЕРХ — ВЗЛЁТ';
    else if (v.thr > 0.05 && v.speed > 5) warnText = 'РАЗБЕГ ' + Math.round(v.speed * 3.6) + ' / ' + Math.round(TAKEOFF * 3.6) + ' КМ/Ч';
  } else {
    // flying: chase the mouse-aim direction
    const desH = camYaw, desP = Math.max(-1.2, Math.min(1.2, camPitch));
    const turnK = U ? 0.6 : Math.max(0.35, Math.min(1, (v.speed - 40) / 70)) * (b2 ? B2.TURN : 1);   // the heavy bomber turns slowly
    const dh = wrap(desH - v.h), dp = desP - v.p;
    let yawRate = Math.max(-1.1 * turnK, Math.min(1.1 * turnK, dh * 2.2));
    const rud = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
    yawRate += rud * 0.4;
    let pitchRate = Math.max(-1 * turnK, Math.min(1 * turnK, dp * 2.2));
    const vmin = b2 ? B2.VMIN : U ? 30 : 48;
    if (v.speed < vmin) { pitchRate -= (vmin - v.speed) / 10 * 0.8; warnText = 'СВАЛИВАНИЕ — ТЯГУ!'; }
    if (!frozen) { v.h = wrap(v.h + yawRate * dt); v.p = Math.max(-1.25, Math.min(1.25, v.p + pitchRate * dt)); }
    const wantBank = Math.max(-1.2, Math.min(1.2, -yawRate * 1.1 - rud * 0.25));
    v.r += (wantBank - v.r) * (1 - Math.exp(-4 * dt));
    const target = b2 ? B2.VCRUISE + v.thr * B2.VBOOST : U ? 36 + v.thr * 44 : 55 + v.thr * 105;
    v.speed += (target - v.speed) * 0.45 * dt - 28 * Math.sin(v.p) * dt;
    v.speed = Math.max(U ? 24 : 30, Math.min(U ? 95 : 230, v.speed));
    if (!frozen) v.pos.addScaledVector(fwd(v.h, v.p, _v1), v.speed * dt);
    if (v.pos.y > 1400) v.p = Math.min(v.p, -0.05);
    if (Math.abs(v.pos.x) > MAP_X + 200 || v.pos.z < -MAP_Z - 200 || v.pos.z > MAP_Z + 300) { warnText = 'ВЕРНИТЕСЬ В ЗОНУ БОЯ'; }
    const ground = Math.max(H(v.pos.x, v.pos.z), 0);
    const agl = v.pos.y - ground;
    if (agl < 80 && v.p < -0.12) warnText = 'ТЯНИ ВВЕРХ!';
    if (agl < 70 && v.speed < 85 && v.p > -0.2) warnText = 'ПОСАДКА: РОВНО И МЕДЛЕННО · S — ТОРМОЗ';
    // buildings
    let hitObj = false;
    if (v.pos.y < 80) for (const b of boxesIn(v.pos.x - 2, v.pos.z - 2, v.pos.x + 2, v.pos.z + 2)) if (Math.abs(v.pos.x - b.x) < b.hx + 2 && Math.abs(v.pos.z - b.z) < b.hz + 2 && v.pos.y < b.y1) { hitObj = true; break; }
    if (hitObj) return crashMine(v, 'crash');
    // touching down
    if (agl < 1.9) {
      const gf = groundFollow(v, v.pos.x, v.pos.z, 5, 3);
      const ok = H(v.pos.x, v.pos.z) > 0 && v.speed < 82 && v.p > -0.22 && v.p < 0.3 && Math.abs(v.r) < 0.35 && Math.abs(gf.p) < 0.08 && Math.abs(gf.r) < 0.08;
      if (!ok) return crashMine(v, H(v.pos.x, v.pos.z) < 0 ? 'water' : 'crash');
      v.air = false; v.p = 0; v.r = 0; v.pos.y = ground + 1.9; v.thr = Math.min(v.thr, 0.2);
      logMsg('Посадка! <b>S</b> — тормоз');
    }
  }
  v.f1 = v.air ? 1 : 0;
  if (U) { audio.engine('b2', 0.25 + v.thr * 0.4, Math.min(1, Math.abs(v.speed) / 90)); return; }   // the UAV carries no weapons
  // guns: along the nose (the B-2 has none: a click drops a stick of bombs instead)
  reload2 = Math.max(0, reload2 - dt);
  if (b2) { if (mouseFire && v.air && !chatOpen && !frozen) dropBomb(); b2Stick(v, dt); }
  else if (mouseFire && !chatOpen && !frozen) {
    v.fireAcc += dt;
    while (v.fireAcc > 0.075) {
      v.fireAcc -= 0.075;
      v.vis.g.updateMatrixWorld(true);
      const gun = v.vis.guns[(v.mgT++) % 2];
      const o = gun.getWorldPosition(new THREE.Vector3());
      const dir = fwd(v.h + (Math.random() - .5) * 0.012, v.p + (Math.random() - .5) * 0.012, new THREE.Vector3());
      fireShot('cannon', o, dir);
      audio.play('shoot', 0.28, 0, 2.3);
    }
  } else v.fireAcc = Math.min(v.fireAcc, 0.075);
  // lock-on: keep an enemy inside the cone ahead for 1.5 s, then right-click / Q sends homing rockets
  let best = null, bs = Infinity;
  if (v.air && !b2) {
    const nose = fwd(v.h, v.p, _v1);
    for (const o of vehicles.values()) {
      if (!o.alive || o.team === v.team || o.dead || o.type === 'gunner') continue;   // a man at a machine gun is too small for the plane's lock
      const dx = o.pos.x - v.pos.x, dy = o.pos.y - v.pos.y, dz = o.pos.z - v.pos.z, d = Math.hypot(dx, dy, dz);
      if (d > LOCK_RANGE || d < 40) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, (dx * nose.x + dy * nose.y + dz * nose.z) / d)));
      if (ang > LOCK_CONE) continue;
      const sc = ang + d / 6000 - (o.vid === lockVid ? 0.08 : 0);
      if (sc < bs) { bs = sc; best = o; }
    }
    if (best) {   // not through a hill
      _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z;
      const dx = best.pos.x - v.pos.x, dy = best.pos.y + 2 - v.pos.y, dz = best.pos.z - v.pos.z, d = Math.hypot(dx, dy, dz);
      _d3[0] = dx / d; _d3[1] = dy / d; _d3[2] = dz / d;
      if (rayTerrain(_o3, _d3, d - 6, 12) !== null) best = null;
    }
  }
  if (best && best.vid === lockVid) lockT += dt; else { lockVid = best ? best.vid : null; lockT = 0; }
  const lockedOn = lockVid && lockT >= LOCK_TIME;
  lockBeep -= dt;
  if (lockVid && lockBeep <= 0 && v.rk > 0) { audio.tone(lockedOn ? 1250 : 760, lockedOn ? 0.12 : 0.05, 0.035); lockBeep = lockedOn ? 0.16 : 0.32; }
  if (mouseAlt && reload2 <= 0 && v.rk > 0 && !b2 && !chatOpen && !frozen) {
    // one missile per press (hold to ripple them off), alternating left and right pylons
    reload2 = 0.4;
    v.vis.g.updateMatrixWorld(true);
    v.rkSide = -(v.rkSide || 1);
    v.rk--;
    const o = _v2.set(v.rkSide * 3.3, -1.25, 0.6).applyMatrix4(v.vis.g.matrixWorld).clone();
    const dir = fwd(v.h, v.p, new THREE.Vector3());
    fireShot('rocket', o, dir, { inherit: dir.clone().multiplyScalar(v.speed * 0.6), tv: lockedOn ? lockVid : null });
    audio.play('shoot', 0.35, 0, 0.5);
    logMsg(lockedOn ? 'Ракеты с наведением: <b style="color:#ff7a68">' + vName(vehicles.get(lockVid)) + '</b>' : 'Ракеты без захвата — летят прямо');
  }
  bombCd = Math.max(0, bombCd - dt);
  // rearm and repair: parked at the home base for 30 s (the server adds the hit points second by second)
  const hurt = v.hp < v.max;
  const fullB = b2 ? B2.BOMBS : 3, fullR = b2 ? 0 : 16, loadT = b2 ? B2.LOAD_T : 30;
  if (!v.air && Math.abs(v.speed) < 1 && inOwnBase(v) && (v.bombs < fullB || v.rk < fullR || flares < 3 || hurt)) {
    v.loadT += dt;
    v.fixT = (v.fixT || 0) - dt;
    if (hurt && v.fixT <= 0) { v.fixT = 1; socket.emit('pfix'); }
    const blocked = hurt && v.repairBlock > performance.now();
    warnText = (hurt ? (blocked ? 'РЕМОНТ ОСТАНОВЛЕН (ОБСТРЕЛ) · ' : 'РЕМОНТ ' + Math.round(v.hp / v.max * 100) + '% · ') : '') + (b2 ? 'ЗАГРУЗКА 80 БОМБ: ' : 'ЗАГРУЗКА БОМБ И РАКЕТ: ') + Math.ceil(loadT - v.loadT) + ' с';
    if (v.loadT >= loadT) { v.bombs = fullB; v.rk = fullR; flares = 3; v.loadT = 0; audio.play('energy', 0.7); centerMsg(hurt ? 'ВООРУЖЕНИЕ ЗАГРУЖЕНО' : 'САМОЛЁТ ГОТОВ', (b2 ? '80 бомб Mk-82 · 5 серий по 16' : '3 бомбы · 16 ракет') + (hurt ? '' : ' · прочность 100%'), 1800, '#9bff7a'); }
  } else v.loadT = 0;
  flareCd = Math.max(0, flareCd - dt);
  if (space) audio.jet(v.air ? 0.3 + 0.55 * v.thr + 0.15 * Math.min(1, v.speed / 170) : 0.12 + v.thr * 0.5);
  else audio.engine(b2 ? 'b2' : 'plane', v.thr, Math.min(1, Math.abs(v.speed) / (b2 ? 130 : 160)));
}
function dropBomb() {
  const v = myVehicle(); if (isUav(v)) return;
  if (!v || v.type !== 'plane' || !v.alive || chatOpen) return;
  if (!v.air) { logMsg('Бомбы сбрасываются только в воздухе'); return; }
  if (v.bombs <= 0) { if (bombCd <= 0) { bombCd = 1; logMsg('Бомб нет — сядьте на своей базе и подождите ' + (isB2(v) ? B2.LOAD_T : 30) + ' с'); audio.tone(220, 0.1, 0.05); } return; }
  if (bombCd > 0) return;
  if (isB2(v)) {        // a whole stick: 16 bombs in a line along the track
    if (v.stickN) return;
    const n = Math.min(B2.STICK, v.bombs); v.stickN = n; v.stickT = 0; bombCd = 1.4;
    audio.tone(300, 0.12, 0.05);
    logMsg('Серия из ' + n + ' бомб · осталось ' + (v.bombs - n) + ' (' + Math.ceil((v.bombs - n) / B2.STICK) + ' серий)');
    return;
  }
  bombCd = 0.6; v.bombs--;
  const o = v.pos.clone(); o.y -= 1.6;
  fireShot('bomb', o, new THREE.Vector3(0, -1, 0), { inherit: fwd(v.h, v.p, new THREE.Vector3()).multiplyScalar(v.speed) });
  audio.tone(420, 0.08, 0.05);
  logMsg('Бомба сброшена · осталось ' + v.bombs);
}
// where a bomb dropped right now would land
function bombImpact(v, out) {
  const f = fwd(v.h, v.p, _v1), g = GRAV * SPEC.bomb.grav;
  const vx = f.x * v.speed, vy = f.y * v.speed, vz = f.z * v.speed;
  let t = 3, gy = 0;
  for (let i = 0; i < 3; i++) {
    gy = Math.max(H(v.pos.x + vx * t, v.pos.z + vz * t), 0);
    const hh = Math.max(1, v.pos.y - 1.6 - gy);
    t = (vy + Math.sqrt(vy * vy + 2 * g * hh)) / g;
  }
  return out.set(v.pos.x + vx * t, gy, v.pos.z + vz * t);
}
// ── foot soldier: WASD walk (Shift — run), mouse aims, click — AK bursts, R — reload ──
let akMag = 30, akReload = 0;
function driveSoldier(v, dt, frozen) {
  const fw = chatOpen ? 0 : (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const st = chatOpen ? 0 : (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const run = !!(keys.ShiftLeft || keys.ShiftRight) && fw > 0;
  const spd = run ? 6.8 : 3.6;
  // aim: body and rifle turn to the crosshair point
  const want = Math.atan2(aimPt.x - v.pos.x, aimPt.z - v.pos.z);
  v.aimYaw = wrap(v.aimYaw + Math.max(-9 * dt, Math.min(9 * dt, wrap(want - v.aimYaw))));
  v.h = v.aimYaw;
  const dist = Math.hypot(aimPt.x - v.pos.x, aimPt.z - v.pos.z), dy = aimTargetY() - (v.pos.y + 1.4);
  v.aimPitch += (Math.max(-1.0, Math.min(1.1, Math.atan2(dy, dist))) - v.aimPitch) * Math.min(1, dt * 16);
  let mx = 0, mz = 0;
  if (!frozen && (fw || st)) {
    const ch = Math.cos(camYaw), sh = Math.sin(camYaw);
    mx = sh * fw - ch * st; mz = ch * fw + sh * st;
    const l = Math.hypot(mx, mz); mx *= spd / l; mz *= spd / l;
    const nx = v.pos.x + mx * dt, nz = v.pos.z + mz * dt;
    if (H(nx, nz) < -0.9) { warnText = 'ВОДА'; mx = mz = 0; }
    else if (!blocked(nx, nz, 0.45, v)) { v.pos.x = nx; v.pos.z = nz; }
    else if (!blocked(nx, v.pos.z, 0.45, v)) v.pos.x = nx;          // slide along walls
    else if (!blocked(v.pos.x, nz, 0.45, v)) v.pos.z = nz;
    else mx = mz = 0;
  }
  v.f2 = Math.hypot(mx, mz);                                          // walking pace, for the legs
  v.speed = mx * Math.sin(v.h) + mz * Math.cos(v.h);
  v.p = 0; v.r = 0;
  v.pos.y += (Math.max(H(v.pos.x, v.pos.z), -0.5) - v.pos.y) * Math.min(1, dt * 14);
  // AK-47
  akReload = Math.max(0, akReload - dt);
  if (keys.KeyR && akMag < 30 && akReload <= 0) { akReload = 2.3; akMag = 30; logMsg('Перезарядка…'); audio.tone(300, 0.06, 0.04); }
  v.f1 = mouseFire && !chatOpen && !frozen && akReload <= 0 && akMag > 0 ? 1 : 0;
  if (v.f1) {
    v.fireAcc += dt;
    while (v.fireAcc > 0.1 && akMag > 0) {
      v.fireAcc -= 0.1; akMag--;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const spread = run ? 0.05 : zoom ? 0.006 : 0.018;
      const dir = fwd(v.aimYaw + (Math.random() - .5) * spread, v.aimPitch + (Math.random() - .5) * spread, new THREE.Vector3());
      fireShot('ak', o, dir);
      particles.mgflash(o, dir); audio.play('shoot', 0.32, 0, 2.2); shake = Math.max(shake, 0.12);
      if (akMag <= 0) { akReload = 2.3; akMag = 30; logMsg('Магазин пуст — перезарядка'); }
    }
  } else v.fireAcc = Math.min(v.fireAcc, 0.1);
  audio.engineOff();
}
// sidecar machine-gunner: a teammate drives, I aim and fire
let gstT = 0;
function driveMotoGunner(v, dt, frozen) {
  const tp = _v3.set(v.pos.x, v.pos.y + 1.3, v.pos.z);
  const want = Math.atan2(aimPt.x - tp.x, aimPt.z - tp.z);
  v.aimYaw = wrap(v.aimYaw + Math.max(-3.5 * dt, Math.min(3.5 * dt, wrap(want - v.aimYaw))));
  const dist = Math.hypot(aimPt.x - tp.x, aimPt.z - tp.z), dy = aimTargetY() - tp.y;
  const el = Math.atan2(dy, dist) + 0.5 * GRAV * 0.3 * dist / (SPEC.mg.speed * SPEC.mg.speed);
  v.aimPitch += (Math.max(-0.2, Math.min(0.9, el)) - v.aimPitch) * Math.min(1, dt * 12);
  v.f1 = mouseFire && !chatOpen && !frozen ? 1 : 0;
  if (v.f1) {
    v.fireAcc += dt;
    while (v.fireAcc > 0.09) {
      v.fireAcc -= 0.09;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.02, v.aimPitch + (Math.random() - .5) * 0.02, new THREE.Vector3());
      fireShot('mg', o, dir);
      particles.mgflash(o, dir); audio.play('shoot', 0.35, 0, 1.9);
    }
  } else v.fireAcc = Math.min(v.fireAcc, 0.09);
  audio.engine('moto', 0.3, Math.abs(v.speed) / 33.3);
  gstT -= dt;
  if (gstT <= 0) { gstT = 0.05; socket.emit('gst', [+v.aimYaw.toFixed(3), +v.aimPitch.toFixed(3), v.f1]); }
}
function driveGunner(v, dt, frozen) {
  const want = Math.atan2(aimPt.x - v.pos.x, aimPt.z - v.pos.z);
  v.aimYaw = wrap(v.aimYaw + Math.max(-5 * dt, Math.min(5 * dt, wrap(want - v.aimYaw))));
  const dist = Math.hypot(aimPt.x - v.pos.x, aimPt.z - v.pos.z), dy = aimTargetY() - (v.pos.y + 1.3);
  const el = Math.atan2(dy, dist) + 0.5 * GRAV * 0.3 * dist / (SPEC.mg.speed * SPEC.mg.speed);
  v.aimPitch += (Math.max(-0.3, Math.min(1.0, el)) - v.aimPitch) * Math.min(1, dt * 14);
  v.f1 = mouseFire && !chatOpen && !frozen ? 1 : 0;
  if (v.f1) {
    v.fireAcc += dt;
    while (v.fireAcc > 0.075) {
      v.fireAcc -= 0.075;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.016, v.aimPitch + (Math.random() - .5) * 0.016, new THREE.Vector3());
      fireShot('mg', o, dir);
      particles.mgflash(o, dir); audio.play('shoot', 0.4, 0, 1.7);
    }
  } else v.fireAcc = Math.min(v.fireAcc, 0.075);
  audio.engineOff();
}
function driveIcbm(v, dt, frozen) {
  v.mload = Math.max(0, v.mload - dt);
  const thr = chatOpen ? 0 : (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const steer = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
  const stowed = !v.tmode && v.erect <= 0.01;
  const target = stowed ? (thr > 0 ? 10 : thr < 0 ? -4 : 0) : 0;
  v.speed += Math.max(-5 * dt, Math.min(2.2 * dt, target - v.speed));
  if (!stowed && thr) warnText = 'РАКЕТА ПОДНЯТА — ПКМ, ЧТОБЫ ОПУСТИТЬ И ЕХАТЬ';
  if (!frozen && Math.abs(v.speed) > 0.01) {
    const nh = wrap(v.h + steer * 0.3 * Math.max(-1, Math.min(1, v.speed / 5)) * dt);
    const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
    let bad = H(nx, nz) < -1;
    for (const off of [8, 0, -8]) if (blocked(nx + Math.sin(nh) * off, nz + Math.cos(nh) * off, 2.2, v)) bad = true;
    if (bad) v.speed *= -0.2; else { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
  }
  const gf = groundFollow(v, v.pos.x, v.pos.z, 9, 1.7);
  v.p += (gf.p - v.p) * Math.min(1, dt * 5); v.r += (gf.r - v.r) * Math.min(1, dt * 5);
  v.pos.y = restY(gf, v.p, v.r);
  // right-click / Q: raise the missile and open the targeting view
  if (mouseAlt && !v.altPrev) {
    if (!v.tmode && Math.abs(v.speed) > 1) logMsg('Сначала остановитесь');
    else if (!v.tmode && v.icbms <= 0) logMsg('Ракет больше нет');
    else { v.tmode = !v.tmode; audio.tone(v.tmode ? 520 : 380, 0.1, 0.05); }
  }
  v.altPrev = mouseAlt;
  v.erect = Math.max(0, Math.min(1, v.erect + (v.tmode ? dt / 7 : -dt / 5)));
  if (v.tmode) {
    const far = Math.hypot(v.tgt.x - v.pos.x, v.tgt.z - v.pos.z);
    warnText = v.erect < 1 ? 'ПОДЪЁМ РАКЕТЫ ' + Math.round(v.erect * 100) + '%' : v.mload > 0 ? 'ПЕРЕЗАРЯДКА ' + Math.ceil(v.mload) + ' с' : far < 350 ? 'ЦЕЛЬ СЛИШКОМ БЛИЗКО' : 'КЛИК — ПУСК · ПКМ — ОТМЕНА';
    if (mouseFire && v.erect >= 1 && v.mload <= 0 && far >= 350 && v.icbms > 0 && !frozen && !chatOpen) {
      mouseFire = false; v.icbms--; v.mload = 90;
      v.vis.g.updateMatrixWorld(true);
      const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
      const tgt = new THREE.Vector3(v.tgt.x, Math.max(H(v.tgt.x, v.tgt.z), 0), v.tgt.z);
      fireShot('icbm', o, new THREE.Vector3(0, 1, 0), { target: tgt });
      particles.explosion(o, 1.5); audio.play('shoot', 1.6, 0, 0.4); audio.whoosh(1.2); shake = 1;
      centerMsg('ПУСК!', 'удар через ' + ICBM_T + ' с · осталось ракет: ' + v.icbms, 3000, '#ffb03a');
      if (v.icbms <= 0) v.tmode = false;
    }
  }
  v.f1 = v.tmode ? 1 : 0; v.f2 = +v.erect.toFixed(2);
  v.aimYaw = v.h;
  audio.engine('tank', Math.abs(thr) * (stowed ? 1 : 0), Math.abs(v.speed) / 10);
}
function droneBoom(v, pt, hit) {
  if (v.crashSent) return;
  particles.explosion(pt, 1.3); audio.boom(pt, 1.1);
  if (hit && hit.kind === 'veh' && hit.v.alive) hitVehicle(hit.v, 'fpv', pt);
  for (const a of animals.values()) if (a.alive && a.pos.distanceTo(pt) < 8) hitAnimal(a, 'fpv', pt, hit && hit.a === a ? 1 : 0.6 * (1 - a.pos.distanceTo(pt) / 8));
  for (const o of vehicles.values()) {
    if (!o.alive || o === v || (hit && hit.v === o)) continue;
    const d = o.pos.distanceTo(pt);
    if (d < 8) hitVehicle(o, 'fpv', pt, 0.5 * (1 - d / 8));
  }
  if (world.hangars) for (const hg of world.hangars) if (hg.team !== v.team && hg.hp > 0 && Math.max(Math.abs(pt.x - hg.x) - hg.hx, Math.abs(pt.z - hg.z) - hg.hz, 0) < 6) socket.emit('hhit', { team: hg.team, dmg: DMG.fpv.tank });
  crashMine(v, 'fpv');
}
function driveDrone(v, dt, frozen) {
  if (!chatOpen) {
    if (keys.KeyW || keys.ArrowUp) v.thr = Math.min(1, v.thr + 1.2 * dt);
    if (keys.KeyS || keys.ArrowDown) v.thr = Math.max(0, v.thr - 1.6 * dt);
  }
  v.f2 = v.thr;
  if (!v.air) {
    v.f1 = 0; v.speed = 0;
    warnText = 'W — ВЗЛЁТ';
    if (v.thr > 0.05 && !frozen) { v.air = true; v.pos.y += 0.8; v.h = camYaw; logMsg('FPV в воздухе: летит туда, куда смотрите · W/S — скорость'); }
    if (MAP_ID === 'mars') audio.jet(0.08 + v.thr * 0.3); else audio.engine('drone', v.thr, 0);
    return;
  }
  v.bat -= dt;
  const dh = wrap(camYaw - v.h);
  v.h = wrap(v.h + Math.max(-3.5, Math.min(3.5, dh * 7)) * dt);
  v.p += Math.max(-3, Math.min(3, (camPitch - v.p) * 7)) * dt;
  v.r += (Math.max(-0.9, Math.min(0.9, -dh * 2.5)) - v.r) * (1 - Math.exp(-6 * dt));
  v.speed += (v.thr * 42 - v.speed) * Math.min(1, 2.5 * dt);
  if (v.bat <= 0) { warnText = 'БАТАРЕЯ РАЗРЯЖЕНА'; v.p = Math.max(-1.3, v.p - 2 * dt); v.speed = Math.max(v.speed, 18); }
  else if (v.bat < 20) warnText = 'БАТАРЕЯ ' + Math.ceil(v.bat) + ' с';
  if (!frozen) {
    const f = fwd(v.h, v.p, _v1), step = v.speed * dt;
    if (step > 0.001) {
      _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z; _d3[0] = f.x; _d3[1] = f.y; _d3[2] = f.z;
      const hit = castRay(_o3, _d3, step + 0.9, v.vid, { step: 1 });
      if (hit) return droneBoom(v, new THREE.Vector3(_o3[0] + f.x * hit.t, _o3[1] + f.y * hit.t, _o3[2] + f.z * hit.t), hit);
      v.pos.addScaledVector(f, step);
    }
    if (v.pos.y < Math.max(H(v.pos.x, v.pos.z), 0) + 0.3) return droneBoom(v, v.pos.clone(), null);
    if (v.pos.y > 500) v.pos.y = 500;
  }
  v.f1 = 1; v.aimYaw = v.h; v.aimPitch = v.p;
  if (MAP_ID === 'mars') audio.jet(0.25 + v.thr * 0.45 + Math.min(0.3, v.speed / 230));      // a little jet, not a propeller buzz
  else audio.engine('drone', 0.5 + v.thr * 0.5, 0.4 + v.speed / 70);
}
function dropFlares() {
  const v = myVehicle(); if (isUav(v)) return;
  if (!v || !v.air || flares <= 0 || flareCd > 0) return;
  flares--; flareCd = 2;
  socket.emit('flare');
}
function driveShip(v, dt, frozen) {
  const rud = chatOpen ? 0 : (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
  v.rudder += Math.max(-dt, Math.min(dt, rud - v.rudder));
  const target = SHIP_TEL[v.tel] * 20.6;                    // 74 km/h flat out
  v.speed += Math.max(-1.4 * dt, Math.min(1.0 * dt, target - v.speed));
  const yawRate = v.rudder * 0.13 * Math.min(1, Math.abs(v.speed) / 5 + 0.1) * Math.sign(v.speed || 1);
  v.r += ((-yawRate * Math.abs(v.speed) * 0.05) - v.r) * (1 - Math.exp(-1.5 * dt));
  v.f1 = +v.rudder.toFixed(2);
  if (!frozen) {
    const nh = wrap(v.h + yawRate * dt);
    const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
    let ok = true;
    for (const off of [22, 0, -22]) if (H(nx + Math.sin(nh) * off, nz + Math.cos(nh) * off) > -3.5) ok = false;
    for (const o of vehicles.values()) if (o !== v && o.type === 'ship' && o.vis.g.visible && Math.hypot(nx - o.pos.x, nz - o.pos.z) < 26) ok = false;
    if (MAP_ID === 'ice' ? Math.abs(nx) > MAP_X + 380 || Math.abs(nz) > MAP_Z + 380 : Math.abs(nx) > MAP_X || nz > MAP_Z) ok = false;   // the island has open sea all around
    for (const b of boxesIn(nx - 5, nz - 5, nx + 5, nz + 5)) if (b.y0 < 0 && Math.abs(nx - b.x) < b.hx + 5 && Math.abs(nz - b.z) < b.hz + 5) ok = false;
    if (ok) { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
    else { v.speed *= Math.exp(-4 * dt); v.h = nh; warnText = 'МЕЛЬ / ПРЕПЯТСТВИЕ'; }
  }
  v.pos.y = 0;
  // turrets follow the aim; elevation for the arcing shells
  const want = Math.atan2(aimPt.x - v.pos.x, aimPt.z - v.pos.z);
  v.aimYaw = wrap(v.aimYaw + Math.max(-0.7 * dt, Math.min(0.7 * dt, wrap(want - v.aimYaw))));
  const dist = Math.hypot(aimPt.x - v.pos.x, aimPt.z - v.pos.z);
  v.aimPitch += (Math.max(-0.3, Math.min(0.6, Math.atan2(aimTargetY() - 5, dist))) - v.aimPitch) * Math.min(1, dt * 3);   // straight at the aim point
  reload = Math.max(0, reload - dt); reload2 = Math.max(0, reload2 - dt);
  if (mouseFire && reload <= 0 && !chatOpen && !frozen) {
    v.vis.g.updateMatrixWorld(true);
    let fired = 0;
    for (let i = 0; i < 3; i++) {
      const rel = wrap(v.aimYaw - v.h - TURRETS[i].rest);
      if (Math.abs(rel) > ARC) continue;
      for (const tip of v.vis.turrets[i].tips) {
        const o = tip.getWorldPosition(new THREE.Vector3());
        const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.01, v.aimPitch + (Math.random() - .5) * 0.008, new THREE.Vector3());
        fireShot('navshell', o, dir); particles.muzzle(o, dir); fired++;
      }
    }
    if (fired) { reload = 5; audio.play(gunSound(), 1.1, 0, 0.85); setTimeout(() => audio.play(gunSound(), 0.8, 0, 0.9), 140); shake = Math.max(shake, 0.35); }
    else logMsg('Орудия не достают — поверните корабль');
  }
  // lock-on, as in the jet: hold an enemy (planes too) at the crosshair for 1.5 s, then the salvo hunts it
  let best = null, bs = Infinity;
  const cdir = camera.getWorldDirection(_v3);
  for (const o of vehicles.values()) {
    if (!o.alive || o.dead || o.team === v.team || isB2(o)) continue;   // the ship's air defence can't see the B-2
    const d0 = o.pos.distanceTo(v.pos); if (d0 > SHIP_LOCK_RANGE || d0 < 40) continue;
    const dx = o.pos.x - camera.position.x, dy = o.pos.y + 1.5 - camera.position.y, dz = o.pos.z - camera.position.z, d = Math.hypot(dx, dy, dz);
    const ang = Math.acos(Math.max(-1, Math.min(1, (dx * cdir.x + dy * cdir.y + dz * cdir.z) / d)));
    if (ang > SHIP_LOCK_CONE) continue;
    const sc = ang + d0 / 30000 - (o.vid === lockVid ? 0.03 : 0);
    if (sc < bs) { bs = sc; best = o; }
  }
  if (best && !canSee(camera.position, best)) best = null;     // only what I actually see: any distance, but no cover in between
  if (best && best.vid === lockVid) lockT += dt; else { lockVid = best ? best.vid : null; lockT = 0; }
  const lockedOn = lockVid && lockT >= LOCK_TIME;
  // the target is told it is locked (once a second while the lock holds)
  if (lockedOn) { lockSendT -= dt; if (lockSendT <= 0) { lockSendT = 1; socket.emit('lockon', lockVid); } } else lockSendT = 0;
  lockBeep -= dt;
  if (lockVid && lockBeep <= 0 && reload2 <= 0) { audio.tone(lockedOn ? 1250 : 760, lockedOn ? 0.12 : 0.05, 0.035); lockBeep = lockedOn ? 0.16 : 0.32; }
  if (mouseAlt && reload2 <= 0 && !chatOpen && !frozen) {
    reload2 = 36;          // ship rocket salvo: twice the old 18 s
    const lockV = lockedOn && vehicles.get(lockVid);
    const shipTv = lockV ? lockVid : aimHit && aimHit.kind === 'veh' && aimHit.v.team !== v.team && aimHit.v.alive ? aimHit.v.vid : null;
    logMsg(lockV ? 'Ракеты с захватом: <b style="color:#ff7a68">' + vName(lockV) + '</b>' : shipTv ? 'Ракетный залп с наведением: <b style="color:#ff7a68">' + vName(aimHit.v) + '</b>' : 'Ракетный залп по точке');
    v.vis.g.updateMatrixWorld(true);
    for (let i = 0; i < 6; i++) setTimeout(() => {
      if (!v.alive || myVid !== v.vid) return;
      const o = _v2.set(-1.05 + (i % 3) * 1.05, 8.3, -7).applyMatrix4(v.vis.g.matrixWorld).clone();
      const tgt = aimPt.clone().add(new THREE.Vector3((Math.random() - .5) * 14, 0, (Math.random() - .5) * 14));
      fireShot('navrocket', o, new THREE.Vector3(Math.sin(v.h) * -0.3, 1, Math.cos(v.h) * -0.3).normalize(), { target: lockV ? lockV.pos.clone() : tgt, tv: shipTv, hm: !!lockV });
      audio.whoosh(0.7);
    }, i * 180);
  }
  audio.engine('ship', Math.abs(SHIP_TEL[v.tel]), Math.abs(v.speed) / 20.6);
}
function crashMine(v, how) {
  if (v.crashSent) return;
  v.crashSent = true;
  if (v.vid !== myVid) { socket.emit('acrash', v.vid, how); return; }   // a drone flying under my orders
  socket.emit('crash', how);
  shake = 1;
}
// line of sight from the eye to an enemy machine: hills, buildings, walls and hangars block it, and so does a forest
// (two or more tree crowns across the line). Checked a few times a second per target.
const seeCache = new Map();
let treeGrid = null, treeGridOf = null;
const TG = 24;
function treesNear(x, z) {
  if (treeGridOf !== world.trees) { treeGridOf = world.trees; treeGrid = new Map(); for (const t of world.trees || []) { const k = Math.floor(t.x / TG) + ',' + Math.floor(t.z / TG); let c = treeGrid.get(k); if (!c) treeGrid.set(k, c = []); c.push(t); } }
  return treeGrid.get(Math.floor(x / TG) + ',' + Math.floor(z / TG));
}
function canSee(from, o) {
  const now = performance.now(), c = seeCache.get(o.vid);
  if (c && now - c.t < 150) return c.ok;
  const tx = o.pos.x, ty = o.pos.y + (o.type === 'ship' ? 5 : o.type === 'soldier' ? 1.2 : 1.5), tz = o.pos.z;
  const dx = tx - from.x, dy = ty - from.y, dz = tz - from.z, d = Math.hypot(dx, dy, dz);
  _o3[0] = from.x; _o3[1] = from.y; _o3[2] = from.z; _d3[0] = dx / d; _d3[1] = dy / d; _d3[2] = dz / d;
  let ok = castRay(_o3, _d3, d - 4, myVid, { noVeh: true, noAnim: true, noWater: true, step: 3 }) === null;
  if (ok && !(o.type === 'plane' && o.air)) {
    // tree crowns crossed by the line (crown: about 3.5 m around the trunk, up to ~11 m × size)
    const seen = new Set(); let hits = 0;
    for (let s = 8; s < d - 2 && hits < 2; s += 4) {
      const px = from.x + _d3[0] * s, py = from.y + _d3[1] * s, pz = from.z + _d3[2] * s;
      if (py - H(px, pz) > 20) continue;
      for (const t of treesNear(px, pz) || []) { if (seen.has(t) || Math.hypot(px - t.x, pz - t.z) > 3.5 || py > t.y + 11 * t.s) continue; seen.add(t); hits++; }
    }
    if (hits >= 2) ok = false;
  }
  seeCache.set(o.vid, { t: now, ok });
  return ok;
}
socket.on('lockwarn', () => { lockWarnUntil = performance.now() + 1400; });
// «Каньон» has no mountains round the edge: an invisible wall keeps everything in. Planes and helicopters are turned
// back (no crash), machines on the ground just stop. Returns true near the wall (for the warning)
const ZONE = { X: MAP_X + 1160, Z: MAP_Z + 1160, WARN: 160 };   // the warning about 1 km out past the battle zone, the wall 160 m further
function zoneWall(v) {
  if ((MAP_ID !== 'canyon' && MAP_ID !== 'ruins') || !v || !v.alive) return false;
  const ax = Math.abs(v.pos.x), az = Math.abs(v.pos.z), air = v.type === 'plane' || v.type === 'drone';
  if (MAP_ID === 'ruins' && !air) {        // on the ground: 50 m past the wall and no further
    const LX = RUINS_C.WX + 50, LZ = RUINS_C.WZ + 50;
    if (ax > LX) { v.pos.x = Math.sign(v.pos.x) * LX; v.speed = 0; }
    if (az > LZ) { v.pos.z = Math.sign(v.pos.z) * LZ; v.speed = 0; }
    return ax > LX - 20 || az > LZ - 20;
  }
  if (ax > ZONE.X) { v.pos.x = Math.sign(v.pos.x) * ZONE.X; if (air) { if (Math.sin(v.h) * v.pos.x > 0) v.h = -v.h; } else v.speed = 0; if (v.vel) v.vel.x = 0; if (v.vx != null) v.vx = 0; }
  if (az > ZONE.Z) { v.pos.z = Math.sign(v.pos.z) * ZONE.Z; if (air) { if (Math.cos(v.h) * v.pos.z > 0) v.h = Math.PI - v.h; } else v.speed = 0; if (v.vel) v.vel.z = 0; if (v.vz != null) v.vz = 0; }
  return ax > ZONE.X - ZONE.WARN || az > ZONE.Z - ZONE.WARN;
}
function updateMe(dt, now) {
  const v = myVehicle();
  warnText = '';
  if (mode !== 'drive' || !v || !v.alive) { audio.engineOff(); sniper = false; gunMarker = null; return; }
  const frozen = now < matchStartAt;
  zoom = v.type === 'soldier' ? !!mouseAlt : !!(keys.ShiftLeft || keys.ShiftRight) && (v.type !== 'plane' || isHeli(v)) && v.type !== 'drone' && v.type !== 'tank';
  if (v.type !== 'tank') sniper = false;
  if (v.type === 'moto' && mySeat === 1) { driveMotoGunner(v, dt, frozen); return; }
  if (v.type === 'tank' || v.type === 'jeep' || v.type === 'moto') driveGround(v, dt, frozen);
  else if (v.type === 'plane') drivePlane(v, dt, frozen);
  else if (v.type === 'gunner') driveGunner(v, dt, frozen);
  else if (v.type === 'soldier') driveSoldier(v, dt, frozen);
  else if (v.type === 'icbm') driveIcbm(v, dt, frozen);
  else if (v.type === 'drone') driveDrone(v, dt, frozen);
  else driveShip(v, dt, frozen);
  if (v.type === 'plane') { v.aimYaw = v.h; v.aimPitch = v.p; }
  if (zoneWall(v)) warnText = 'ВЕРНИТЕСЬ В ЗОНУ БОЕВЫХ ДЕЙСТВИЙ';
  // an enemy ship has me locked: warn, beep — time to get behind something
  if (performance.now() < lockWarnUntil) { warnText = 'РАКЕТНЫЙ ЗАХВАТ! УЙДИТЕ В УКРЫТИЕ'; lockBeep -= dt; if (lockBeep <= 0) { audio.tone(1500, 0.08, 0.05); lockBeep = 0.22; } }
  if (!warnText && aimHit && aimHit.kind === 'box' && aimHit.b && aimHit.b.hangar != null && aimHit.b.hangar !== v.team) { const eh = world.hangars.find(h => h.team === aimHit.b.hangar); if (eh && eh.hp > 0) warnText = 'ВРАЖЕСКИЙ АНГАР · ' + Math.round(eh.hp / eh.max * 100) + '%'; }
  // in my repair hangar?
  if ((v.type === 'tank' || v.type === 'jeep' || v.type === 'plane' || v.type === 'moto') && world.hangars && !warnText) {
    const hg = world.hangars.find(h => h.team === v.team);
    if (hg && Math.abs(v.pos.x - hg.x) < hg.hx - 1 && Math.abs(v.pos.z - hg.z) < hg.hz - 1) {
      if (hg.hp <= 0) warnText = 'АНГАР УНИЧТОЖЕН — РЕМОНТА НЕТ';
      else if (v.repairBlock > performance.now() && v.hp < v.max) warnText = 'ПОД ОБСТРЕЛОМ — РЕМОНТ ЧЕРЕЗ ' + Math.ceil((v.repairBlock - performance.now()) / 1000) + ' с';
      else if (hg.busy === v.vid) warnText = 'РЕМОНТ ' + Math.round(hg.prog * 100) + '% — НЕ ДВИГАЙТЕСЬ';
      else if (v.hp >= v.max) warnText = 'МАШИНА ЦЕЛА';
      else if (Math.abs(v.speed) > 1.4) warnText = 'ОСТАНОВИТЕСЬ ДЛЯ РЕМОНТА';
      else if (hg.busy) warnText = 'АНГАР ЗАНЯТ — ЖДИТЕ ОЧЕРЕДИ';
      else warnText = 'РЕМОНТ НАЧИНАЕТСЯ…';
    }
  }
  // repair at home
  sendT -= dt;
  if (sendT <= 0) { sendT = 0.05; socket.emit('st', stateOf(v)); }
}
// ═══════════ AUTOPILOT (Li L9) ═══════════
// P in the L9: the car drives itself at full speed, cross country through the forests (off the road), to the far back of the enemy base, hides next to the houses there
// and waits. On the way it hunts enemy machines it sees (not ships, not jets in the air, not ones inside their base),
// destroys them with the roof machine gun and carries on. The player who switched it on runs it from his own browser;
// anyone of the team can climb in at any moment and take over.
const AUTO_CRUISE = 33.3, AUTO_SEE = 230, AUTO_LOSE = 330;
const isAuto = v => !!v && v.auto === myId && v.alive && !v.dead && v.vid !== myVid;
function autopilotOn(v, dest) {
  if (!v || v.skin !== 'l9' || !v.alive) return;
  socket.emit('autopilot', v.vid);
  v.auto = myId; v.ai = null; v.autoDest = dest || null;
  logMsg('<b>Li L9</b> — автопилот: ' + (dest ? 'едет в указанную точку' : 'едет в тыл вражеской базы'));
  centerMsg('АВТОПИЛОТ', 'машина едет сама — кликните на неё, чтобы снова взять управление', 2500, '#9bff7a');
  leaveVehicle(true);
}
// where to hide: beside the house block deepest in the enemy base
function autoHideSpot(team) {
  const e = 1 - team, B = BASES[e], back = Math.sign(B.x);
  let best = null;
  if (world.towns) for (const pc of world.towns.pieces) {
    const p = pc.lod.position;
    if (Math.hypot(p.x - B.x, p.z - B.z) > BASE_R + 60) continue;
    if (!best || p.x * back > best.x * back) best = p;
  }
  const c = best ? { x: best.x, z: best.z } : { x: B.x + back * BASE_R * 0.75, z: B.z };
  // a free patch of ground next to it, on the far side
  let pick = null, score = -1e9;
  for (let k = 0; k < 48; k++) {
    const a = k / 48 * TAU, r = 22 + (k % 3) * 12, x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
    if (Math.abs(H(x, z) - BASE_Y) > 1.5 || Math.hypot(x - B.x, z - B.z) > BASE_R + 40 || blocked(x, z, 4, {}) || Math.abs(x) > MAP_X - 60) continue;   // flat base ground, beside the houses
    const s = x * back - Math.abs(z - c.z) * 0.3;
    if (s > score) { score = s; pick = { x, z }; }
  }
  return pick || c;
}
// path finding on a 20 m grid: cross country, through the forests, away from the road and the towns; no water, no cliffs
const AG = 20, AGX = Math.ceil(MAP_X * 2 / AG), AGZ = Math.ceil(MAP_Z * 2 / AG);
let autoCost = null;
// the left flank seen from home (team 0 drives towards +x, so its left is -z; team 1 the other way)
function autoCostGrid(team) {
  if (autoCost && autoCost.world === world && autoCost.team === team) return autoCost.c;
  const left = team ? 1 : -1;
  const c = new Float32Array(AGX * AGZ), trees = new Uint16Array(AGX * AGZ);
  for (const t of world.trees) { const i = Math.floor((t.x + MAP_X) / AG), k = Math.floor((t.z + MAP_Z) / AG); if (i >= 0 && k >= 0 && i < AGX && k < AGZ) trees[k * AGX + i]++; }
  for (let k = 0; k < AGZ; k++) for (let i = 0; i < AGX; i++) {
    const x = -MAP_X + (i + 0.5) * AG, z = -MAP_Z + (k + 0.5) * AG, h = H(x, z);
    let cost = 1;
    if (h < -0.6 || Math.abs(x) > MAP_X - 40 || Math.abs(z) > MAP_Z - 40) cost = Infinity;                       // sea, map edge
    else {
      const sl = Math.max(Math.abs(H(x + 8, z) - H(x - 8, z)), Math.abs(H(x, z + 8) - H(x, z - 8))) / 16;
      if (sl > 0.75) cost = Infinity; else cost += sl * sl * 12;                                                     // cliffs no, slopes cost
      if (boxesIn(x - 9, z - 9, x + 9, z + 9).some(b => b.y1 > h + 1.5 && Math.abs(x - b.x) < b.hx + 9 && Math.abs(z - b.z) < b.hz + 9)) cost = Infinity;
      cost += Math.max(0, 1 - Math.abs(z - roadZ(x)) / 120) * 2.5;                                                   // keep off the road
      if (typeof inPad === 'function' && inPad(x, z, 40)) cost += 2;                                                 // and out of the towns
      if ((z - roadZ(x)) * left < 0) cost += 2;                                                                       // the right-hand side: avoid
      cost *= trees[k * AGX + i] ? 0.55 : 1;                                                                          // under the trees
    }
    c[k * AGX + i] = cost;
  }
  autoCost = { world, team, c };
  return c;
}
function autoPath(sx, sz, dx, dz, team, danger) {
  const c = autoCostGrid(team), N = AGX * AGZ;
  const dz_ = danger && danger.length ? dangerGrid(danger) : null;
  const cell = (x, z) => Math.max(0, Math.min(AGZ - 1, Math.floor((z + MAP_Z) / AG))) * AGX + Math.max(0, Math.min(AGX - 1, Math.floor((x + MAP_X) / AG)));
  const s = cell(sx, sz), d = cell(dx, dz);
  const g = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = [], push = (n, f) => { heap.push([f, n]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const hx = d % AGX, hz = (d / AGX) | 0, heur = n => Math.hypot(n % AGX - hx, ((n / AGX) | 0) - hz) * 0.55;
  const sxI = s % AGX, szI = (s / AGX) | 0;
  g[s] = 0; push(s, heur(s));
  const nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
  while (heap.length) {
    const [, n] = pop(); if (done[n]) continue; done[n] = 1; if (n === d) break;
    const ni = n % AGX, nk = (n / AGX) | 0;
    for (const [di, dk, w] of nb) {
      const i = ni + di, k = nk + dk; if (i < 0 || k < 0 || i >= AGX || k >= AGZ) continue;
      const m = k * AGX + i;
      let cm = c[m];
      // right by the start and the goal buildings are close: let it squeeze through there
      if (cm === Infinity && (Math.max(Math.abs(i - sxI), Math.abs(k - szI)) <= 3 || Math.max(Math.abs(i - hx), Math.abs(k - hz)) <= 3)) cm = 4;
      if (cm === Infinity || done[m]) continue;
      if (dz_) cm += dz_[m];
      const ng = g[n] + w * ((c[n] === Infinity ? 4 : c[n]) + cm) / 2;
      if (ng < g[m]) { g[m] = ng; from[m] = n; push(m, ng + heur(m)); }
    }
  }
  if (from[d] < 0 && d !== s) return null;
  const out = []; for (let n = d; n >= 0 && n !== s; n = from[n]) out.push({ x: -MAP_X + (n % AGX + 0.5) * AG, z: -MAP_Z + (((n / AGX) | 0) + 0.5) * AG });
  out.reverse();
  return out.filter((p, i) => i % 3 === 2 || i === out.length - 1);
}
// the free spot nearest to the point picked on the map
function autoFreeNear(p) {
  for (let r = 0; r <= 60; r += 6) for (let k = 0; k < (r ? 16 : 1); k++) {
    const x = p.x + Math.cos(k / 16 * TAU) * r, z = p.z + Math.sin(k / 16 * TAU) * r;
    if (H(x, z) > -0.5 && !blocked(x, z, 4, {})) return { x, z };
  }
  return { x: p.x, z: p.z };
}
// extra path cost around dangerous places: where machines of this team died, where enemies shot from
function dangerGrid(list) {
  const out = new Float32Array(AGX * AGZ);
  for (const p of list) {
    const r = Math.ceil(p.r / AG), ci = Math.floor((p.x + MAP_X) / AG), ck = Math.floor((p.z + MAP_Z) / AG);
    for (let k = ck - r; k <= ck + r; k++) for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || k < 0 || i >= AGX || k >= AGZ) continue;
      const d = Math.hypot(i - ci, k - ck) * AG; if (d < p.r) out[k * AGX + i] += p.w * (1 - d / p.r);
    }
  }
  return out;
}
function autoRoute(v) {
  const dest = v.autoDest ? autoFreeNear(v.autoDest) : autoHideSpot(v.team);
  let pts = autoPath(v.pos.x, v.pos.z, dest.x, dest.z, v.team, v.bot ? botDanger(v.team) : null);
  if (!pts) {                                     // no way found: fall back to the road
    pts = []; const dir = Math.sign(dest.x - v.pos.x) || 1;
    for (let x = v.pos.x + dir * 40; (dest.x - x) * dir > 0; x += dir * 70) pts.push({ x, z: roadZ(x) });
  }
  pts.push(dest);
  return { pts, i: 0, dest, mode: 'go', stuckT: 0, revT: 0, revS: 1, lastPos: v.pos.clone(), checkT: 0, scanT: 0, target: null, losT: 0, sendT: 0, fireT: 0 };
}
const autoFree = (x, z, v) => H(x, z) > -1.0 && !blocked(x, z, 1.6, v);
function autoDrive(v, dt) {
  if (!v.ai) v.ai = autoRoute(v);
  const ai = v.ai, e = 1 - v.team, EB = BASES[e];
  const inEnemyBase = (x, z, m) => Math.hypot(x - EB.x, z - EB.z) < BASE_R + m;
  // ── look for something to hunt
  ai.scanT -= dt;
  if (ai.scanT <= 0) {
    ai.scanT = 0.4;
    if (ai.target && (!ai.target.alive || ai.target.dead || ai.target.pos.distanceTo(v.pos) > AUTO_LOSE || inEnemyBase(ai.target.pos.x, ai.target.pos.z, 120))) ai.target = null;
    if (!ai.target && ai.mode !== 'park' && !inEnemyBase(v.pos.x, v.pos.z, 260)) {
      let best = null, bd = AUTO_SEE;
      for (const o of vehicles.values()) {
        if (o.team === v.team || !o.alive || o.dead || o.type === 'ship' || (o.type === 'plane' && o.air) || o.type === 'drone' && o.air) continue;
        if (inEnemyBase(o.pos.x, o.pos.z, 120)) continue;            // the ones in their base: leave them, sneak past
        const d = o.pos.distanceTo(v.pos); if (d > bd || !autoSees(v, o)) continue;
        best = o; bd = d;
      }
      if (best) { ai.target = best; ai.losT = 0; }
    }
  }
  // ── where to go
  let gx, gz, cruise = AUTO_CRUISE, stopAt = 0;
  const t = ai.target;
  if (t) { gx = t.pos.x; gz = t.pos.z; stopAt = 55; cruise = 18; }
  else {
    let wp = ai.pts[ai.i];
    while (wp && Math.hypot(wp.x - v.pos.x, wp.z - v.pos.z) < (ai.i === ai.pts.length - 1 ? 6 : 28)) { ai.i++; ai.stuckN = 0; wp = ai.pts[ai.i]; }
    if (!wp) { ai.mode = 'park'; }
    else { gx = wp.x; gz = wp.z; if (ai.i === ai.pts.length - 1) cruise = 14; }
  }
  // ── steering towards the goal, around obstacles and water
  let thr = 0, steer = 0;
  if (ai.mode !== 'park' && gx !== undefined) {
    const dist = Math.hypot(gx - v.pos.x, gz - v.pos.z);
    let want = Math.atan2(gx - v.pos.x, gz - v.pos.z);
    const probe = (a, d) => autoFree(v.pos.x + Math.sin(a) * d, v.pos.z + Math.cos(a) * d, v);
    if (!probe(want, 9) || !probe(want, 18)) {
      for (const da of [0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6]) if (probe(want + da, 9) && probe(want + da, 16)) { want += da; break; }
    }
    const err = wrap(want - v.h);
    steer = Math.max(-1, Math.min(1, err * 2.2));
    const sharp = Math.abs(err) > 0.8 ? 10 : Math.abs(err) > 0.4 ? 20 : cruise;
    const tgt = Math.min(cruise, sharp, stopAt ? Math.max(0, (dist - stopAt) * 0.5) : Math.max(4, dist * 0.6));
    thr = v.speed < tgt - 0.5 ? 1 : v.speed > tgt + 1.5 ? -1 : 0;
    // stuck? back up turning the other way for a moment
    ai.checkT += dt;
    if (ai.checkT > 1.5) { if (ai.revT <= 0 && thr > 0 && ai.lastPos.distanceTo(v.pos) < 1.5) {
      ai.revT = 1.8; ai.revS = -Math.sign(steer || 1); ai.stuckN = (ai.stuckN || 0) + 1;
      // can't get through: close to the hiding place is close enough; elsewhere skip this waypoint
      if (!t && Math.hypot(ai.dest.x - v.pos.x, ai.dest.z - v.pos.z) < 70) { ai.i = ai.pts.length; ai.revT = 0; }
      else if (!t && ai.stuckN >= 4 && ai.i < ai.pts.length - 1) { ai.i++; ai.stuckN = 0; }
    } ai.lastPos.copy(v.pos); ai.checkT = 0; }
    if (ai.revT > 0) { ai.revT -= dt; thr = -1; steer = ai.revS; }
  } else thr = v.speed > 0.5 ? -1 : 0;
  autoPhysics(v, dt, thr, steer);
  // ── machine gun
  if (t) autoShoot(v, t, dt); else { v.f1 = 0; v.aimYaw = wrap(v.aimYaw + Math.max(-2 * dt, Math.min(2 * dt, wrap(v.h - v.aimYaw)))); v.aimPitch *= 0.9; }
  updateVis(v, dt);
  ai.sendT -= dt;
  if (ai.sendT <= 0) { ai.sendT = ai.mode === 'park' && !t ? 0.5 : 0.08; socket.emit('ast', v.vid, stateOf(v)); }
}
function autoSees(v, o) {
  const a = [v.pos.x, v.pos.y + 2.2, v.pos.z], d = [o.pos.x - a[0], o.pos.y + 1.2 - a[1], o.pos.z - a[2]];
  const L = Math.hypot(d[0], d[1], d[2]); if (L < 1) return true;
  d[0] /= L; d[1] /= L; d[2] /= L;
  const h = castRay(a, d, L, v.vid, { step: 6, noAnim: true });
  return !h || (h.kind === 'veh' && h.v === o) || h.t > L - 3;
}
function autoPhysics(v, dt, thr, steer) {
  const maxF = v.skin === 'kv2' ? 11.1 : 33.3, maxR = v.skin === 'kv2' ? 5 : 10, acc = v.skin === 'kv2' ? 3.5 : 11;
  const target = thr > 0 ? maxF : thr < 0 ? -maxR : 0;
  v.speed += Math.max(-acc * 1.5 * dt, Math.min(acc * dt, target - v.speed));
  const L = 3.0, maxD = 0.6 / (1 + Math.abs(v.speed) / 45);
  v.steerA = (v.steerA || 0) + (steer * maxD - (v.steerA || 0)) * Math.min(1, dt * 9);
  const cap = 24 / Math.max(6, Math.abs(v.speed));
  const turn = Math.max(-cap, Math.min(cap, v.speed / L * Math.tan(v.steerA)));
  v.f2 = +v.steerA.toFixed(2);
  const nh = wrap(v.h + turn * dt);
  const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
  if (H(nx, nz) < -1.4) { v.speed = 0; v.h = nh; }
  else if (blocked(nx, nz, 1.4, v)) { v.speed *= -0.2; v.h = nh; unstick(v, 1.4, dt); }
  else { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
  slopePhysics(v, dt, 1.4);
  const gf = groundFollow(v, v.pos.x, v.pos.z, 1.45, 1.1);
  v.p += (gf.p - v.p) * Math.min(1, dt * 8); v.r += (gf.r - v.r) * Math.min(1, dt * 8);
  v.pos.y = restY(gf, v.p, v.r);
  v.tpos.copy(v.pos); v.th = v.h;
  kvCarry(v);
}
function autoShoot(v, t, dt, range = AUTO_SEE) {
  const ai = v.ai, tp = _v3.set(v.pos.x, v.pos.y + 2.2, v.pos.z);
  const dist = Math.hypot(t.pos.x - tp.x, t.pos.z - tp.z), lead = dist / SPEC.mg.speed;
  const ax = t.pos.x + Math.sin(t.h) * (t.speed || 0) * lead, az = t.pos.z + Math.cos(t.h) * (t.speed || 0) * lead;
  const want = Math.atan2(ax - tp.x, az - tp.z);
  v.aimYaw = wrap(v.aimYaw + Math.max(-3.5 * dt, Math.min(3.5 * dt, wrap(want - v.aimYaw))));
  const el = Math.atan2(t.pos.y + 1.2 - tp.y, dist) + 0.5 * GRAV * 0.3 * dist / (SPEC.mg.speed * SPEC.mg.speed);
  v.aimPitch += (Math.max(-0.2, Math.min(isAirborne(t) ? 1.4 : 0.9, el)) - v.aimPitch) * Math.min(1, dt * 12);   // aircraft: almost straight up
  ai.losT += dt;
  if (ai.losT > 0.5) { ai.losT = 0; ai.los = autoSees(v, t); if (!ai.los) ai.blindT = (ai.blindT || 0) + 0.5; else ai.blindT = 0; if (ai.blindT > 4) { ai.target = null; v.f1 = 0; return; } }
  v.f1 = ai.los !== false && (Math.abs(wrap(want - v.aimYaw)) < 0.06 || dist < 25) && dist < range + 40 ? 1 : 0;
  if (!v.f1) { v.fireAcc = Math.min(v.fireAcc, 0.09); return; }
  v.fireAcc += dt;
  while (v.fireAcc > 0.09) {
    v.fireAcc -= 0.09;
    v.vis.g.updateMatrixWorld(true);
    const o = v.vis.tip.getWorldPosition(new THREE.Vector3());
    const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.02, v.aimPitch + (Math.random() - .5) * 0.02, new THREE.Vector3());
    fireShot('mg', o, dir, { owner: v.vid });
    particles.mgflash(o, dir); if (Math.random() < 0.5) audio.at('shoot', o, 0.3, 1.9, 600);
  }
}

// ═══════════ BOTS ═══════════
// Computer players drive whatever machine their team still has: tanks, jeeps, motorcycles, the Apache, jets, the B-2,
// FPV drones, warships and the machine-gun nests. Run by one browser (v.auto), seen by everyone.
// Ground: cross country to the enemy base, fighting what they see on the way — and shooting at aircraft overhead;
//   badly hurt, they drive back to their repair hangar; enemies in their own base, they turn back to defend it.
// Apache: hunts at 70 m above the ground, stands off and uses gun, Hellfires and Hydras; goes home to rearm.
// Jets: take off, dogfight enemy aircraft (gun + homing missiles), strafe and bomb ground targets; the B-2 bombs.
// Drones: wait at home until an enemy comes within reach, then fly at it and blow up.
// Ships: sail to the enemy coast, shell what they see, fire homing rocket salvos.
// Aircraft keep out of enemy air defence (ПВО) range; the ПВО of the host shoots at bot aircraft too.
const BOT_SEE = { tank: 560, jeep: 290, moto: 250 }, BOT_STOP = { tank: 170, jeep: 70, moto: 55 };
const BOT_SPEED = { kv2: [11.1, 5, 3.5, 1.9], tank: [22.2, 8, 6, 1.9], jeep: [33.3, 10, 11, 1.4], moto: [33.3, 10, 13, 0.9] };   // forward, reverse, accel, radius
const isAirborne = o => (o.type === 'plane' || o.type === 'drone') && o.air;
// ── the bots' shared memory, per team: where they died and where the enemy shot from, what they have seen
const botMem = [{ deaths: [], threats: [], seen: new Map(), lastDir: 0 }, { deaths: [], threats: [], seen: new Map(), lastDir: 0 }];
function botMemReset() { for (const m of botMem) { m.deaths.length = 0; m.threats.length = 0; m.seen.clear(); } }
const MEM_T = 240000;                                    // memories fade after 4 minutes
function botDanger(team) {
  const m = botMem[team], now = performance.now(), out = [];
  for (const d of m.deaths) if (now - d.t < MEM_T) out.push({ x: d.x, z: d.z, r: 260, w: 9 });
  for (const d of m.threats) if (now - d.t < MEM_T) out.push({ x: d.x, z: d.z, r: d.r || 420, w: 5 });   // its field of fire
  return out;
}
// a bot machine died (all browsers note it, so whoever runs the bots next knows too)
function botNoteDeath(v, byId) {
  if (!v || !v.bot) return;
  const m = botMem[v.team], now = performance.now();
  m.deaths.push({ x: v.pos.x, z: v.pos.z, t: now, type: v.type }); if (m.deaths.length > 12) m.deaths.shift();
  const p = byId && room && room.players.find(q => q.id === byId), kv = p && vehicles.get(p.vid);
  if (kv && kv.alive && !isAirborne(kv)) botNoteThreat(v.team, kv);
}
function botNoteThreat(team, o) {
  const m = botMem[team], now = performance.now();
  const r = o.type === 'tank' ? 480 : o.type === 'ship' ? 900 : o.type === 'gunner' ? 350 : 300;
  const old = m.threats.find(t => Math.hypot(t.x - o.pos.x, t.z - o.pos.z) < 60);
  if (old) { old.t = now; old.n++; return; }
  m.threats.push({ x: o.pos.x, z: o.pos.z, t: now, r, n: 1, type: o.type, vid: o.vid }); if (m.threats.length > 10) m.threats.shift();
}
// where to attack: the enemy base, but each push from a different side, away from where we died;
// a known camper is attacked from the flank, at gun range, not head-on
function botObjective(v) {
  const m = botMem[v.team], now = performance.now(), EB = BASES[1 - v.team], home = BASES[v.team];
  const camp = m.threats.filter(t => now - t.t < MEM_T && t.n >= 1 && (t.type === 'tank' || t.type === 'gunner' || t.type === 'jeep' || t.type === 'moto')).sort((a, b) => b.t - a.t)[0];
  const danger = botDanger(v.team);
  const score = (x, z) => { let sc = 0; for (const d of danger) { const k = Math.hypot(x - d.x, z - d.z); if (k < d.r) sc += d.w * (1 - k / d.r); } return sc + Math.random() * 2; };
  let best = null, bs = Infinity;
  if (camp && v.type === 'tank' && Math.random() < 0.75) {
    // a firing position beside the camper: 300–420 m away, off the line we came along last time
    const base = Math.atan2(home.x - camp.x, home.z - camp.z);
    for (let k = 0; k < 14; k++) {
      const a = base + (k % 2 ? 1 : -1) * (0.6 + Math.random() * 1.2), r = 300 + Math.random() * 120;
      const x = camp.x + Math.sin(a) * r, z = camp.z + Math.cos(a) * r;
      if (H(x, z) < -0.5 || blocked(x, z, 4, {})) continue;
      const sc = score(x, z) + (Math.sign(Math.sin(a - base)) === m.lastDir ? 3 : 0);
      if (sc < bs) { bs = sc; best = { x, z, a: Math.sign(Math.sin(a - base)), flank: camp }; }
    }
    if (best) { m.lastDir = best.a; return best; }
  }
  for (let k = 0; k < 30; k++) {
    const a = Math.random() * TAU, r = Math.random() * BASE_R * 0.65, x = EB.x + Math.cos(a) * r, z = EB.z + Math.sin(a) * r;
    if (H(x, z) <= -0.5 || blocked(x, z, 4, {})) continue;
    const sc = score(x, z); if (sc < bs) { bs = sc; best = { x, z }; }
  }
  return best || { x: EB.x, z: EB.z };
}
function botDest(v) {
  const EB = BASES[1 - v.team];
  for (let k = 0; k < 30; k++) {
    const a = Math.random() * TAU, r = Math.random() * BASE_R * 0.65, x = EB.x + Math.cos(a) * r, z = EB.z + Math.sin(a) * r;
    if (H(x, z) > -0.5 && !blocked(x, z, 4, {})) return { x, z };
  }
  return { x: EB.x, z: EB.z };
}
// the best enemy to fight: in range, in sight; aircraft count as closer for those who can shoot them
function botTarget(v, range, { air = false, ground = true, ships = false, airBonus = 0.6, from = v.pos } = {}) {
  let best = null, bs = Infinity;
  for (const o of vehicles.values()) {
    if (o.team === v.team || !o.alive || o.dead) continue;
    const flying = isAirborne(o);
    if (flying ? !air : o.type === 'ship' ? !ships : !ground) continue;
    if (flying && isB2(o) && v.type !== 'plane') continue;                     // the B-2 is too high and invisible
    const d = o.pos.distanceTo(from); if (d > range) continue;
    const sc = d * (flying ? airBonus : 1);
    if (sc >= bs || !autoSees(v, o)) continue;
    bs = sc; best = o;
  }
  return best;
}
const enemyInBase = team => { const B = BASES[team]; for (const o of vehicles.values()) if (o.team !== team && o.alive && !o.dead && !isAirborne(o) && Math.hypot(o.pos.x - B.x, o.pos.z - B.z) < BASE_R + 40) return o; return null; };
const samNear = (team, x, z, m = 0) => world && world.samSites.some(s => s.team !== team && Math.hypot(s.x - x, s.z - z) < SAM_RANGE + m);
function botDrive(v, dt) {
  if (v.type === 'plane') return isHeli(v) ? botHeli(v, dt) : botJet(v, dt);
  if (v.type === 'drone') return botDrone(v, dt);
  if (v.type === 'ship') return botShip(v, dt);
  if (v.type === 'gunner') return botGunner(v, dt);
  if (!BOT_SPEED[v.type]) return;
  if (!v.ai) { v.autoDest = botObjective(v); v.ai = autoRoute(v); v.ai.reload = 2 + Math.random() * 2; v.ai.parkT = 0; v.ai.obj = v.autoDest; }
  let ai = v.ai;
  const type = v.type, SEE = BOT_SEE[type];
  // ── decisions, twice a second: repair? defend home? what to shoot?
  ai.scanT -= dt;
  if (ai.scanT <= 0) {
    ai.scanT = 0.5;
    const hg = world.hangars && world.hangars.find(h => h.team === v.team && h.hp > 0);
    const rh = room.hangars && room.hangars[v.team];
    if (!ai.repair && hg && (!rh || rh.hp > 0) && v.hp < v.max * 0.35) {          // badly hurt: back to the repair hangar
      v.autoDest = { x: hg.x, z: hg.z }; const keep = { reload: ai.reload }; v.ai = ai = Object.assign(autoRoute(v), keep, { parkT: 0, repair: hg });
    }
    if (ai.repair && v.hp >= v.max) { v.autoDest = botDest(v); const keep = { reload: ai.reload }; v.ai = ai = Object.assign(autoRoute(v), keep, { parkT: 0 }); }
    const home = BASES[v.team], intruder = !ai.repair && enemyInBase(v.team);
    if (intruder && !ai.defend && Math.hypot(v.pos.x - home.x, v.pos.z - home.z) < 900) {   // enemies at home: turn back
      ai.defend = intruder; v.autoDest = { x: intruder.pos.x, z: intruder.pos.z }; const keep = { reload: ai.reload, defend: intruder }; v.ai = ai = Object.assign(autoRoute(v), keep, { parkT: 0 });
    }
    if (ai.defend && (!ai.defend.alive || Math.hypot(ai.defend.pos.x - home.x, ai.defend.pos.z - home.z) > BASE_R + 120)) { ai.defend = null; v.autoDest = botDest(v); const keep = { reload: ai.reload }; v.ai = ai = Object.assign(autoRoute(v), keep, { parkT: 0 }); }
    if (ai.target && (!ai.target.alive || ai.target.dead || ai.target.pos.distanceTo(v.pos) > (isAirborne(ai.target) && type !== 'tank' ? 800 : SEE * 1.35) || (isAirborne(ai.target) && type === 'tank' && !isHeli(ai.target)))) ai.target = null;
    // a tank only fights hovering helicopters and drones in the air; jeeps and motorcycles shoot at anything flying
    // aircraft are seen from further away (the Apache stands off at ~500 m): jeeps and motorcycles drive under them
    // a threat that hit us: turn on it, even before seeing it
    if (ai.hitBy && ai.hitBy.alive && performance.now() - ai.hitAt < 6000 && !ai.target) { ai.target = ai.hitBy; ai.losT = 0; ai.los = false; }
    // an aircraft in reach comes first — overhead it is the biggest danger; one further out only when nothing else is there
    let air = botTarget(v, type === 'tank' ? SEE : 700, { air: true, ground: false });
    if (air && type === 'tank' && !isHeli(air) && air.type !== 'drone') air = null;                 // a tank can't hit a jet
    const gnd = botTarget(v, SEE, { air: false });
    const t2 = air && (air.pos.distanceTo(v.pos) < SEE * 0.9 || !gnd) ? air : gnd;
    if (t2 && (!ai.target || t2 !== ai.target && t2.pos.distanceTo(v.pos) < ai.target.pos.distanceTo(v.pos) * 0.7)) { ai.target = t2; ai.losT = 0; ai.los = true; }
    if (ai.repair && ai.target && ai.target.pos.distanceTo(v.pos) > 120) ai.target = null;   // on the way to repairs: only fight what is close
  }
  // ── where to go
  let gx, gz, cruise = BOT_SPEED[type][0], stopAt = 0;
  const t = ai.target, tAir = t && isAirborne(t);
  if (t && !tAir) {
    gx = t.pos.x; gz = t.pos.z; stopAt = BOT_STOP[type]; cruise = type === 'tank' ? 12 : 20;
    // a tank with the enemy in sight fights from where it is (long range, a smaller target), it doesn't charge in
    if (type === 'tank' && ai.los !== false) stopAt = Math.min(430, Math.max(BOT_STOP.tank, Math.hypot(gx - v.pos.x, gz - v.pos.z)));
  }
  else {
    let wp = ai.pts[ai.i];
    while (wp && Math.hypot(wp.x - v.pos.x, wp.z - v.pos.z) < (ai.i === ai.pts.length - 1 ? 8 : 28)) { ai.i++; ai.stuckN = 0; wp = ai.pts[ai.i]; }
    if (!wp) {
      ai.mode = 'park'; ai.parkT += dt;                                                      // arrived (or in the hangar)
      if (ai.obj && ai.obj.flank && ai.parkT < 25) {                                           // at the firing spot: face the camper and wait for him
        const fl = ai.obj.flank; v.aimYaw = wrap(v.aimYaw + Math.max(-0.9 * dt, Math.min(0.9 * dt, wrap(Math.atan2(fl.x - v.pos.x, fl.z - v.pos.z) - v.aimYaw))));
      } else if (!ai.repair && ai.parkT > (ai.obj && ai.obj.flank ? 0 : 12 + Math.random() * 10)) { ai.obj = null; v.autoDest = botDest(v); const keep = { reload: ai.reload }; v.ai = Object.assign(autoRoute(v), keep, { parkT: 0 }); return; }
    } else { ai.mode = 'go'; gx = wp.x; gz = wp.z; if (ai.i === ai.pts.length - 1) cruise = Math.min(cruise, ai.repair ? 6 : 14); }
    if (tAir) cruise = Math.min(cruise, type === 'tank' ? 0 : 12);                         // slow down to shoot at the aircraft
  }
  if (tAir && type !== 'tank' && Math.hypot(t.pos.x - v.pos.x, t.pos.z - v.pos.z) > SEE * 0.6) { gx = t.pos.x; gz = t.pos.z; cruise = BOT_SPEED[type][0]; stopAt = 0; }   // out of reach: chase it
  // ── steering, around obstacles and water; backing out when stuck
  let thr = 0, steer = 0;
  if (gx !== undefined) {
    const dist = Math.hypot(gx - v.pos.x, gz - v.pos.z);
    let want = Math.atan2(gx - v.pos.x, gz - v.pos.z);
    const probe = (a, d) => autoFree(v.pos.x + Math.sin(a) * d, v.pos.z + Math.cos(a) * d, v);
    if (!probe(want, 9) || !probe(want, 18)) for (const da of [0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6]) if (probe(want + da, 9) && probe(want + da, 16)) { want += da; break; }
    const err = wrap(want - v.h);
    steer = Math.max(-1, Math.min(1, err * 2.2));
    const sharp = Math.abs(err) > 0.8 ? 9 : Math.abs(err) > 0.4 ? 18 : cruise;
    const tgt = Math.min(cruise, sharp, stopAt ? Math.max(0, (dist - stopAt) * 0.5) : Math.max(cruise ? 4 : 0, dist * 0.6));
    thr = v.speed < tgt - 0.5 ? 1 : v.speed > tgt + 1.5 ? -1 : 0;
    if (stopAt && dist < stopAt * 0.5) { thr = -1; steer = -steer; }
    ai.checkT += dt;
    if (ai.checkT > 1.5) {
      if (ai.revT <= 0 && thr > 0 && ai.lastPos.distanceTo(v.pos) < 1.5) {
        ai.revT = 1.8; ai.revS = -Math.sign(steer || 1); ai.stuckN = (ai.stuckN || 0) + 1;
        if (!t && ai.stuckN >= 4 && ai.i < ai.pts.length - 1) { ai.i++; ai.stuckN = 0; }
      }
      ai.lastPos.copy(v.pos); ai.checkT = 0;
    }
    if (ai.revT > 0) { ai.revT -= dt; thr = -1; steer = ai.revS; }
  } else thr = v.speed > 0.5 ? -1 : v.speed < -0.5 ? 1 : 0;
  botPhysics(v, dt, thr, steer);
  if (t) { if (type === 'tank') botTankGun(v, t, dt); else autoShoot(v, t, dt, SEE); }
  else { v.f1 = 0; v.aimYaw = wrap(v.aimYaw + Math.max(-1.5 * dt, Math.min(1.5 * dt, wrap(v.h - v.aimYaw)))); v.aimPitch *= 0.9; }
  updateVis(v, dt);
  botSend(v, dt, ai.mode === 'park' && !t ? 0.4 : 0.08);
}
function botSend(v, dt, every) { v.ai.sendT = (v.ai.sendT || 0) - dt; if (v.ai.sendT <= 0) { v.ai.sendT = every; socket.emit('ast', v.vid, stateOf(v)); } }
function botPhysics(v, dt, thr, steer) {
  const [maxF, maxR, acc, rad] = BOT_SPEED[v.skin] || BOT_SPEED[v.type] || BOT_SPEED.jeep;
  const target = thr > 0 ? maxF : thr < 0 ? -maxR : 0;
  v.speed += Math.max(-acc * 1.5 * dt, Math.min(acc * dt, target - v.speed));
  let turn;
  if (v.type === 'tank') { turn = steer * (1.1 - Math.min(0.5, Math.abs(v.speed) / 40)) * (v.skin === 'kv2' ? 0.5 : 1); v.f2 = steer; }    // tracks: it turns on the spot
  else {
    const L = 3.0, maxD = 0.6 / (1 + Math.abs(v.speed) / 45);
    v.steerA = (v.steerA || 0) + (steer * maxD - (v.steerA || 0)) * Math.min(1, dt * 9);
    const cap = 24 / Math.max(6, Math.abs(v.speed));
    turn = Math.max(-cap, Math.min(cap, v.speed / L * Math.tan(v.steerA))); v.f2 = +v.steerA.toFixed(2);
  }
  const nh = wrap(v.h + turn * dt);
  const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
  if (H(nx, nz) < -1.4) { v.speed = 0; v.h = nh; }
  else if (blocked(nx, nz, rad, v)) { v.speed *= -0.2; v.h = nh; unstick(v, rad, dt); }
  else { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
  slopePhysics(v, dt, rad);
  const gf = groundFollow(v, v.pos.x, v.pos.z, v.type === 'tank' ? 2.6 : 1.45, v.type === 'tank' ? 1.6 : 1.1);
  v.p += (gf.p - v.p) * Math.min(1, dt * 8); v.r += (gf.r - v.r) * Math.min(1, dt * 8);
  v.pos.y = restY(gf, v.p, v.r);
  v.tpos.copy(v.pos); v.th = v.h;
  kvCarry(v);
}
// the tank's gun: turn the turret onto the target (leading it), settle, fire; a shell every ~4–5 s
function botTankGun(v, t, dt) {
  const ai = v.ai;
  v.vis.g.updateMatrixWorld(true);
  const o = v.vis.tip.getWorldPosition(_v3);
  const dist = o.distanceTo(t.pos), lead = dist / SPEC.shell.speed;
  const ax = t.pos.x + Math.sin(t.h) * (t.speed || 0) * lead, az = t.pos.z + Math.cos(t.h) * (t.speed || 0) * lead;
  const want = Math.atan2(ax - o.x, az - o.z), wantP = Math.atan2(t.pos.y + 1.2 - o.y, Math.hypot(ax - o.x, az - o.z));
  const kv = v.skin === 'kv2', tr = kv ? 0.25 : 0.9;
  v.aimYaw = wrap(v.aimYaw + Math.max(-tr * dt, Math.min(tr * dt, wrap(want - v.aimYaw))));
  v.aimPitch += (Math.max(-0.15, Math.min(0.6, wantP)) - v.aimPitch) * Math.min(1, dt * 4);
  ai.reload -= dt; ai.losT += dt;
  if (ai.losT > 0.5) { ai.losT = 0; ai.los = autoSees(v, t); if (!ai.los) ai.blindT = (ai.blindT || 0) + 0.5; else ai.blindT = 0; if (ai.blindT > 5) { ai.target = null; return; } }
  if (ai.reload > 0 || !ai.los || Math.abs(wrap(want - v.aimYaw)) > 0.025 || Math.abs(v.speed) > 4 || wantP > 0.62) return;
  ai.reload = (kv ? 12 : 4) + Math.random() * 1.5;
  const miss = Math.min(0.03, dist / 12000);
  const dir = fwd(v.aimYaw + (Math.random() - .5) * miss, v.aimPitch + (Math.random() - .5) * miss, new THREE.Vector3());
  fireShot(kv ? 'kvshell' : 'shell', o.clone(), dir, { owner: v.vid });
  particles.muzzle(o, dir); audio.at(gunSound(), o, 1.0, kv ? 0.72 : 1, 1400);
}
// machine-gun nest: turns and fires at whatever enemy comes in reach, aircraft first
function botGunner(v, dt) {
  const ai = v.ai || (v.ai = { scanT: 0, losT: 0, los: true, fireAcc: 0 });
  ai.scanT -= dt;
  if (ai.scanT <= 0) { ai.scanT = 0.5; if (ai.target && (!ai.target.alive || ai.target.pos.distanceTo(v.pos) > 380)) ai.target = null; if (!ai.target) ai.target = botTarget(v, 340, { air: true, airBonus: 0.4 }); }
  if (ai.target && v.vis.tip) autoShoot(v, ai.target, dt, 340); else v.f1 = 0;
  updateVis(v, dt); botSend(v, dt, ai.target ? 0.1 : 0.5);
}
// where an aircraft goes hunting: the nearest enemy machine outside the enemy ПВО; when every enemy sits under
// the ПВО umbrella, it goes in anyway (commit) — flares ready — so a match never stalls
function botHunt(v) {
  let best = null, bd = Infinity, bestIn = null, bdIn = Infinity;
  for (const o of vehicles.values()) {
    if (o.team === v.team || !o.alive || o.dead || isAirborne(o)) continue;
    const d = Math.hypot(o.pos.x - v.pos.x, o.pos.z - v.pos.z);
    if (samNear(v.team, o.pos.x, o.pos.z, -80)) { if (d < bdIn) { bdIn = d; bestIn = o; } }
    else if (d < bd) { bd = d; best = o; }
  }
  const o = best || bestIn;
  if (!o) return { x: (Math.random() - .5) * 1200, z: (Math.random() - .5) * 900, commit: false };
  return { x: o.pos.x + (Math.random() - .5) * 200, z: o.pos.z + (Math.random() - .5) * 200, commit: !best };
}
// ── aircraft: shared flight helper. Turns toward a heading, holds a height above the ground, keeps out of enemy ПВО.
function botFly(v, dt, wantH, wantY, wantS, turnRate, climb) {
  // ПВО: steer away from enemy SAM sites (they reach 1.5 km) — unless going in on purpose
  if (!isB2(v) && !v.ai.commit) for (const sm of world.samSites) {
    if (sm.team === v.team) continue;
    const dx = v.pos.x - sm.x, dz = v.pos.z - sm.z, d = Math.hypot(dx, dz);
    if (d < SAM_RANGE + 250) { const away = Math.atan2(dx, dz); const k = Math.min(1, (SAM_RANGE + 250 - d) / 350); wantH = wantH + wrap(away - wantH) * k; }
  }
  const err = wrap(wantH - v.h), yr = Math.max(-turnRate, Math.min(turnRate, err * 1.6));
  v.h = wrap(v.h + yr * dt);
  v.speed += Math.max(-25 * dt, Math.min(18 * dt, wantS - v.speed));
  // ground ahead: look 4 s along the way
  let ground = Math.max(0, H(v.pos.x, v.pos.z));
  for (const s of [1, 2, 4]) ground = Math.max(ground, H(v.pos.x + Math.sin(v.h) * v.speed * s, v.pos.z + Math.cos(v.h) * v.speed * s));
  const ty = Math.max(wantY, ground + 25);
  const vy = Math.max(-climb, Math.min(climb, (ty - v.pos.y) * 0.8));
  v.pos.x += Math.sin(v.h) * v.speed * dt; v.pos.z += Math.cos(v.h) * v.speed * dt; v.pos.y += vy * dt;
  v.p += (Math.atan2(vy, Math.max(20, v.speed)) - v.p) * Math.min(1, dt * 3);
  v.r += (-yr * 0.9 - v.r) * Math.min(1, dt * 3);
  v.tpos.copy(v.pos); v.th = v.h;
  return { err, ground };
}
function botHeli(v, dt) {
  const ai = v.ai || (v.ai = { scanT: 0, gunT: 0, hellT: 2, podT: 0, rearmT: 0, sendT: 0 });
  v.thr = 1; v.f2 = 1;
  const home = BASES[v.team];
  const empty = v.rk <= 0 && v.bombs <= 0;
  // rearm: fly home, set down, wait 30 s
  if (empty || ai.rearming) {
    ai.rearming = true;
    const pad = ai.pad || { x: home.x, z: home.z }, d = Math.hypot(pad.x - v.pos.x, pad.z - v.pos.z);
    if (v.air) {
      const gy = Math.max(0, H(v.pos.x, v.pos.z));
      if (d > 20) botFly(v, dt, Math.atan2(pad.x - v.pos.x, pad.z - v.pos.z), gy + 60, Math.min(60, d * 0.5), 1.2, 10);
      else { v.speed *= 0.9; v.pos.y = Math.max(gy + 1.9, v.pos.y - 6 * dt); v.p *= 0.9; v.r *= 0.9; if (v.pos.y <= gy + 1.95) { v.air = false; v.speed = 0; } }
    } else if ((ai.rearmT += dt) > 30) { v.rk = HELI.HELL; v.bombs = HELI.HYDRA; ai.rearmT = 0; ai.rearming = false; }
    v.f1 = v.air ? 1 : 0; updateVis(v, dt); botSend(v, dt, 0.1); return;
  }
  if (!v.air) { ai.pad = ai.pad || { x: v.pos.x, z: v.pos.z }; v.air = true; v.pos.y += 1; }
  ai.scanT -= dt;
  if (ai.scanT <= 0) {
    ai.scanT = 0.6;
    if (ai.target && (!ai.target.alive || ai.target.dead || ai.target.pos.distanceTo(v.pos) > 1600)) ai.target = null;
    const t2 = botTarget(v, 1300, { air: true, ships: true, airBonus: 0.7 });
    if (t2 && (!ai.target || t2.pos.distanceTo(v.pos) < ai.target.pos.distanceTo(v.pos) * 0.7)) ai.target = t2;
    ai.huntT = (ai.huntT || 0) - 0.6;
    if (!ai.goal || ai.huntT <= 0 || Math.hypot(ai.goal.x - v.pos.x, ai.goal.z - v.pos.z) < 80) { ai.goal = botHunt(v); ai.commit = ai.goal.commit; ai.huntT = 10; }
  }
  const t = ai.target, gy = Math.max(0, H(v.pos.x, v.pos.z));
  let wantH, wantS, wantY = gy + 70;
  if (t) {
    const d = Math.hypot(t.pos.x - v.pos.x, t.pos.z - v.pos.z), stand = isAirborne(t) ? 300 : 500;
    wantH = Math.atan2(t.pos.x - v.pos.x, t.pos.z - v.pos.z);
    wantS = d > stand + 80 ? 55 : d < stand - 120 ? -8 : 4;                                  // stand off and hover
    if (isAirborne(t)) wantY = Math.max(wantY, t.pos.y);
  } else { wantH = Math.atan2(ai.goal.x - v.pos.x, ai.goal.z - v.pos.z); wantS = 55; }
  // the stand-off can mean backing up: botFly only moves forward, so slide back by hand
  const back = wantS < 0 ? -wantS : 0;
  const f = botFly(v, dt, wantH, wantY, Math.max(0, wantS), HELI.YAW, 9);
  if (back) { v.pos.x -= Math.sin(v.h) * back * dt; v.pos.z -= Math.cos(v.h) * back * dt; }
  v.p = Math.max(-0.3, Math.min(0.25, -v.speed / HELI.VF * 0.28));
  // weapons
  ai.gunT -= dt; ai.hellT -= dt; ai.podT -= dt;
  if (t && autoSeesCheap(v, t)) {
    v.vis.g.updateMatrixWorld(true); const M = v.vis.g.matrixWorld;
    const d = t.pos.distanceTo(v.pos);
    if (d < 900 && ai.gunT <= 0) {
      ai.gunT = HELI.GUN_RATE;
      const o = _v1.copy(v.vis.chin).applyMatrix4(M).clone(), tp = t.pos.clone(); tp.y += 1;
      const dir = tp.sub(o).normalize(); dir.x += (Math.random() - .5) * 0.02; dir.y += (Math.random() - .5) * 0.02; dir.z += (Math.random() - .5) * 0.02; dir.normalize();
      v.aimYaw = Math.atan2(dir.x, dir.z); v.aimPitch = Math.asin(dir.y);
      fireShot('chain', o.addScaledVector(dir, 1.6), dir, { owner: v.vid }); if (Math.random() < 0.4) audio.at('shoot', o, 0.4, 1.5, 900);
    }
    if (v.rk > 0 && ai.hellT <= 0 && d < 1800 && Math.abs(f.err) < 0.5) {
      ai.hellT = 3 + Math.random() * 2; v.rk--; v.railSide = 1 - (v.railSide || 0);
      const o = _v1.copy(v.vis.rails[v.railSide]).applyMatrix4(M).clone();
      fireShot('hellfire', o, t.pos.clone().sub(o).normalize(), { owner: v.vid, tv: t.vid }); audio.at('shoot', o, 0.6, 0.5, 1500);
    }
    if (!isAirborne(t) && v.bombs > 0 && ai.podT <= 0 && d < 800 && Math.abs(f.err) < 0.06) {
      ai.podT = 0.35; v.bombs--; v.podSide = 1 - (v.podSide || 0);
      const o = _v1.copy(v.vis.pods[v.podSide]).applyMatrix4(M).clone(), dir = t.pos.clone().sub(o).normalize();
      fireShot('hydra', o, dir, { owner: v.vid }); audio.at('shoot', o, 0.5, 0.7, 1200);
    }
  }
  botFlares(v, dt); v.f1 = 1; updateVis(v, dt); botSend(v, dt, 0.08);
}
const autoSeesCheap = (v, t) => { const now = performance.now(); v.ai.seeC = v.ai.seeC || {}; const c = v.ai.seeC[t.vid]; if (c && now - c.t < 400) return c.ok; const ok = autoSees(v, t); v.ai.seeC[t.vid] = { t: now, ok }; return ok; };
function botJet(v, dt) {
  const ai = v.ai || (v.ai = { scanT: 0, gunT: 0, rkT: 3, bombT: 0, sendT: 0, roll: 0 });
  const b2 = isB2(v);
  // take-off run: straight ahead off the apron and up
  if (!v.air) {
    v.speed = Math.min(80, v.speed + 14 * dt); v.thr = 1;
    v.pos.x += Math.sin(v.h) * v.speed * dt; v.pos.z += Math.cos(v.h) * v.speed * dt;
    const gy = Math.max(0, H(v.pos.x, v.pos.z));
    if (v.speed > 55) { v.air = true; v.pos.y = gy + 3; } else v.pos.y = gy + 1.9;
    v.f1 = v.air ? 1 : 0; updateVis(v, dt); botSend(v, dt, 0.08); return;
  }
  ai.scanT -= dt;
  if (ai.scanT <= 0) {
    ai.scanT = 0.6;
    if (ai.target && (!ai.target.alive || ai.target.dead || ai.target.pos.distanceTo(v.pos) > 3200)) ai.target = null;
    if (!ai.target || ai.target.type === 'ship' || !isAirborne(ai.target)) {
      // fighters go for aircraft first; the bomber wants ground targets outside the enemy ПВО (it is invisible to it, so anywhere)
      const air = b2 ? null : botTarget(v, 2800, { air: true, ground: false, airBonus: 1 });
      const gnd = (b2 ? v.bombs > 0 : true) ? botTarget(v, 2600, { ground: true, ships: true }) : null;
      ai.target = air || (gnd && (b2 || !samNear(v.team, gnd.pos.x, gnd.pos.z, -100)) ? gnd : null) || ai.target;
    }
    ai.huntT = (ai.huntT || 0) - 0.6;
    if (!ai.goal || ai.huntT <= 0 || Math.hypot(ai.goal.x - v.pos.x, ai.goal.z - v.pos.z) < 150) { ai.goal = botHunt(v); ai.commit = ai.goal.commit; ai.huntT = 12; }
  }
  const t = ai.target, gy = Math.max(0, H(v.pos.x, v.pos.z));
  let wantH, wantY = gy + (b2 ? 380 : 180), wantS = b2 ? 110 : 150, attack = false;
  if (t) {
    const flying = isAirborne(t), lead = t.pos.distanceTo(v.pos) / 600;
    const tx = t.pos.x + Math.sin(t.h) * (t.speed || 0) * lead, tz = t.pos.z + Math.cos(t.h) * (t.speed || 0) * lead;
    const dh = Math.hypot(tx - v.pos.x, tz - v.pos.z);
    wantH = Math.atan2(tx - v.pos.x, tz - v.pos.z);
    if (flying) { wantY = t.pos.y; wantS = 165; attack = true; }
    else if (b2) wantY = gy + 380;
    else if (dh < 1600 && dh > 280) { wantY = t.pos.y + Math.max(60, dh * 0.22); attack = true; }   // strafing dive
    else if (dh <= 280) wantY = gy + 200;                                                        // pull up and go round
  } else wantH = Math.atan2(ai.goal.x - v.pos.x, ai.goal.z - v.pos.z);
  const f = botFly(v, dt, wantH, wantY, wantS, b2 ? 0.35 : 0.75, b2 ? 12 : 45);
  ai.gunT -= dt; ai.rkT -= dt; ai.bombT -= dt;
  if (t) {
    const d = t.pos.distanceTo(v.pos);
    const nose = fwd(v.h, v.p, _v4), to = _v5.copy(t.pos).sub(v.pos).normalize(), ang = Math.acos(Math.max(-1, Math.min(1, nose.dot(to))));
    if (!b2 && attack && ang < 0.07 && d < 750 && ai.gunT <= 0) {
      ai.gunT = 0.08; const o = v.pos.clone().addScaledVector(nose, 9);
      const dir = to.clone(); dir.x += (Math.random() - .5) * 0.015; dir.y += (Math.random() - .5) * 0.015; dir.normalize();
      fireShot('cannon', o, dir, { owner: v.vid, inherit: nose.clone().multiplyScalar(v.speed) }); if (Math.random() < 0.3) audio.at('shoot', o, 0.5, 1.6, 1200);
    }
    if (!b2 && v.rk > 0 && ai.rkT <= 0 && ang < 0.2 && d < 1900 && d > 200 && autoSeesCheap(v, t)) {
      ai.rkT = 4 + Math.random() * 2; v.rk--;
      const o = v.pos.clone().addScaledVector(nose, 6); o.y -= 1.2;
      fireShot('rocket', o, to.clone(), { owner: v.vid, tv: t.vid }); audio.at('shoot', o, 0.6, 0.6, 1500);
    }
    // bombs: release when the fall carries them onto the target
    if (!isAirborne(t) && v.bombs > 0 && ai.bombT <= 0) {
      const agl = v.pos.y - Math.max(0, H(t.pos.x, t.pos.z)), fall = Math.sqrt(Math.max(1, 2 * agl / GRAV));
      const lx = v.pos.x + Math.sin(v.h) * v.speed * fall, lz = v.pos.z + Math.cos(v.h) * v.speed * fall;
      if (Math.hypot(lx - t.pos.x, lz - t.pos.z) < (b2 ? 45 : 25)) {
        ai.bombT = b2 ? 0.12 : 0.7; v.bombs--;
        const o = v.pos.clone(); o.y -= 1.6;
        fireShot(b2 ? 'b2bomb' in SPEC ? 'b2bomb' : 'bomb' : 'bomb', o, new THREE.Vector3(0, -1, 0), { owner: v.vid, inherit: fwd(v.h, v.p, new THREE.Vector3()).multiplyScalar(v.speed) });
      }
    }
  }
  if (v.pos.y < Math.max(0, H(v.pos.x, v.pos.z)) + 1.5) { droneBoomAt(v, v.pos.clone()); return; }   // flew into a hill
  botFlares(v, dt); v.f1 = 1; v.thr = 1; updateVis(v, dt); botSend(v, dt, 0.08);
}
function droneBoomAt(v, pt) {
  if (v.type === 'drone') { hitFrom = v.vid; droneBoom(v, pt, null); hitFrom = null; return; }
  if (v.crashSent) return;
  particles.explosion(pt, 2); audio.boom(pt, 1.4); crashMine(v, 'crash');
}
// a bot aircraft with a SAM coming: flares (3 per sortie), like a player would
function botFlares(v, dt) {
  const ai = v.ai; ai.flareCd = (ai.flareCd || 0) - dt; if (ai.flares == null) ai.flares = 3;
  if (ai.flares <= 0 || ai.flareCd > 0) return;
  if (!sams.some(m => m.target === v.vid && !m.decoy && m.pos.distanceTo(v.pos) < 400)) return;
  ai.flares--; ai.flareCd = 2;
  const decoy = launchFlares(v);
  for (const m of sams) if (m.target === v.vid && !m.decoy && Math.random() < 0.75) { m.decoy = { pos: decoy }; }
  for (const sh of shots) if (sh.tv === v.vid && (sh.k === 'rocket' || sh.k === 'hellfire' || sh.hm) && Math.random() < 0.7) { sh.tv = null; sh.target = null; }
}
// FPV: waits at home (no battery spent) until an enemy comes within 1.5 km, then flies at it and blows up on it
function botDrone(v, dt) {
  const ai = v.ai || (v.ai = { scanT: 0, sendT: 0 });
  ai.scanT -= dt;
  if (ai.scanT <= 0) { ai.scanT = 0.5; if (ai.target && (!ai.target.alive || ai.target.dead)) ai.target = null; if (!ai.target) ai.target = botTarget(v, 1500, { ground: true, ships: true, air: true, airBonus: 1.5 }); }
  const t = ai.target;
  if (!t) { if (!v.air) { botSend(v, dt, 0.5); return; } }
  else if (!v.air) { v.air = true; v.pos.y += 1; v.speed = 0; }
  if (!v.air) return;
  v.bat -= dt;
  const tp = t ? t.pos : v.pos, d = t ? Math.hypot(tp.x - v.pos.x, tp.z - v.pos.z) : 0, gy = Math.max(0, H(v.pos.x, v.pos.z));
  const wantH = t ? Math.atan2(tp.x - v.pos.x, tp.z - v.pos.z) : v.h;
  const wantY = v.bat <= 0 ? -50 : t ? (d > 120 ? Math.max(gy + 30, tp.y + 20) : tp.y + 1) : gy + 20;
  v.h = wrap(v.h + Math.max(-2.5 * dt, Math.min(2.5 * dt, wrap(wantH - v.h))));
  v.speed += ((t ? 40 : 0) - v.speed) * Math.min(1, dt * 1.2);
  const vy = Math.max(-14, Math.min(9, (wantY - v.pos.y) * 1.2));
  const step = _v1.set(Math.sin(v.h) * v.speed * dt, vy * dt, Math.cos(v.h) * v.speed * dt), L = step.length();
  if (L > 0.001) {
    _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z; _d3[0] = step.x / L; _d3[1] = step.y / L; _d3[2] = step.z / L;
    const hit = castRay(_o3, _d3, L + 0.9, v.vid, { step: 2, noAnim: true });
    if (hit) { hitFrom = v.vid; droneBoom(v, new THREE.Vector3(_o3[0] + _d3[0] * hit.t, _o3[1] + _d3[1] * hit.t, _o3[2] + _d3[2] * hit.t), hit); hitFrom = null; return; }
  }
  v.pos.add(step);
  if (t && t.pos.distanceTo(v.pos) < 5) { hitFrom = v.vid; droneBoom(v, v.pos.clone(), { kind: 'veh', v: t }); hitFrom = null; return; }
  if (v.pos.y < gy + 0.3) { droneBoomAt(v, v.pos.clone()); return; }
  v.p = Math.atan2(vy, Math.max(4, v.speed)); v.r *= 0.9;
  v.f1 = 1; v.f2 = 1; v.tpos.copy(v.pos); v.th = v.h; updateVis(v, dt); botSend(v, dt, 0.08);
}
// warship: sails along its coast towards the enemy side and back, shelling and firing rocket salvos at what it sees
function botShip(v, dt) {
  const ai = v.ai || (v.ai = { scanT: 0, reload: 3, rkT: 10, sendT: 0, dir: 1, home: v.pos.clone() });
  ai.scanT -= dt;
  if (ai.scanT <= 0) { ai.scanT = 0.8; if (ai.target && (!ai.target.alive || ai.target.dead || ai.target.pos.distanceTo(v.pos) > 1500)) ai.target = null; if (!ai.target) ai.target = botTarget(v, 1300, { ground: true, ships: true, air: true, airBonus: 0.9 }); }
  // patrol line: from home towards the enemy's side of the map, then back
  const goalX = ai.dir > 0 ? -ai.home.x * 0.85 : ai.home.x;
  let wantH = Math.atan2(goalX - v.pos.x, ai.home.z - v.pos.z);
  if (Math.abs(goalX - v.pos.x) < 80) ai.dir = -ai.dir;
  const t = ai.target;
  // keep to deep water: try headings left and right of the wanted one
  const deep = (a, d) => H(v.pos.x + Math.sin(a) * d, v.pos.z + Math.cos(a) * d) < -4;
  if (!deep(wantH, 60) || !deep(wantH, 120)) for (const da of [0.4, -0.4, 0.8, -0.8, 1.3, -1.3, 2, -2, 3]) if (deep(wantH + da, 60) && deep(wantH + da, 110)) { wantH += da; break; }
  const err = wrap(wantH - v.h), yr = Math.max(-0.12, Math.min(0.12, err * 0.5));
  const want = t && t.pos.distanceTo(v.pos) < 700 ? 6 : 16;
  v.speed += Math.max(-1.4 * dt, Math.min(1.0 * dt, want - v.speed));
  const nh = wrap(v.h + yr * dt), nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
  let ok = true; for (const off of [22, 0, -22]) if (H(nx + Math.sin(nh) * off, nz + Math.cos(nh) * off) > -3.5) ok = false;
  for (const o of vehicles.values()) if (o !== v && o.type === 'ship' && o.alive && Math.hypot(nx - o.pos.x, nz - o.pos.z) < 26) ok = false;
  if (ok) { v.pos.x = nx; v.pos.z = nz; v.h = nh; } else { v.speed *= Math.exp(-4 * dt); v.h = wrap(v.h + 0.25 * dt); }
  v.pos.y = 0; v.r += ((-yr * Math.abs(v.speed) * 0.05) - v.r) * (1 - Math.exp(-1.5 * dt)); v.f1 = +(yr / 0.13).toFixed(2);
  v.tpos.copy(v.pos); v.th = v.h;
  ai.reload -= dt; ai.rkT -= dt;
  if (t) {
    const want2 = Math.atan2(t.pos.x - v.pos.x, t.pos.z - v.pos.z), dist = Math.hypot(t.pos.x - v.pos.x, t.pos.z - v.pos.z);
    v.aimYaw = wrap(v.aimYaw + Math.max(-0.7 * dt, Math.min(0.7 * dt, wrap(want2 - v.aimYaw))));
    v.aimPitch += (Math.max(-0.3, Math.min(0.6, Math.atan2(t.pos.y + 1 - 5, dist))) - v.aimPitch) * Math.min(1, dt * 3);
    if (ai.reload <= 0 && Math.abs(wrap(want2 - v.aimYaw)) < 0.03 && autoSeesCheap(v, t)) {
      v.vis.g.updateMatrixWorld(true); let fired = 0;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(wrap(v.aimYaw - v.h - TURRETS[i].rest)) > ARC) continue;
        for (const tip of v.vis.turrets[i].tips) { const o = tip.getWorldPosition(new THREE.Vector3()); const dir = fwd(v.aimYaw + (Math.random() - .5) * 0.02, v.aimPitch + (Math.random() - .5) * 0.015, new THREE.Vector3()); fireShot('navshell', o, dir, { owner: v.vid }); particles.muzzle(o, dir); fired++; }
      }
      if (fired) { ai.reload = 6; audio.at(gunSound(), v.pos, 1.2, 0.85, 2200); }
    }
    if (ai.rkT <= 0 && dist > 150 && autoSeesCheap(v, t)) {
      ai.rkT = 36; v.vis.g.updateMatrixWorld(true);
      for (let i = 0; i < 6; i++) setTimeout(() => {
        if (!v.alive || !t.alive) return;
        const o = _v2.set(-1.05 + (i % 3) * 1.05, 8.3, -7).applyMatrix4(v.vis.g.matrixWorld).clone();
        fireShot('navrocket', o, new THREE.Vector3(Math.sin(v.h) * -0.3, 1, Math.cos(v.h) * -0.3).normalize(), { owner: v.vid, target: t.pos.clone(), tv: t.vid, hm: true });
      }, i * 180);
    }
  }
  updateVis(v, dt); botSend(v, dt, 0.1);
}

// ── P: a big map with a locator — click where the L9 should drive itself
let apPick = null;
const apOk = (x, z) => Math.abs(x) < MAP_X - 60 && z > -MAP_Z + 60 && z < MAP_Z - 20 && H(x, z) > -0.5;
function openApMap(v) {
  if (!v || v.skin !== 'l9' || !v.alive || !mmBase) return;
  apPick = { vid: v.vid, hover: null };
  if (document.pointerLockElement) { quietUnlock = true; document.exitPointerLock(); }
  for (const k in keys) keys[k] = false;
  $('apmap').classList.add('on');
}
function closeApMap(relock) { apPick = null; $('apmap').classList.remove('on'); if (relock) lockPointer(); }
function apWorld(e) {
  const cv = $('apcv'), r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * 2 * MMX - MMX, z: (e.clientY - r.top) / r.height * 2 * MMZ - MMZ };
}
function apGo(dest) {
  const v = apPick && vehicles.get(apPick.vid);
  closeApMap(false);
  if (!v || !v.alive || v.vid !== myVid) return;
  autopilotOn(v, dest);
}
$('apcv').addEventListener('mousemove', e => { if (apPick) apPick.hover = apWorld(e); });
$('apcv').addEventListener('mouseleave', () => { if (apPick) apPick.hover = null; });
$('apcv').addEventListener('mousedown', e => {
  if (!apPick) return; e.preventDefault(); e.stopPropagation();
  if (e.button === 2) { closeApMap(true); return; }
  const p = apWorld(e);
  if (!apOk(p.x, p.z)) { centerMsg('ТУДА НЕ ПРОЕХАТЬ', 'выберите точку на суше', 1200, '#ff7a68'); return; }
  apGo(p);
});
$('apcv').addEventListener('contextmenu', e => e.preventDefault());
$('apBase').onclick = () => apGo(null);
$('apCancel').onclick = () => closeApMap(true);
addEventListener('keydown', e => {
  if (!apPick) return;
  e.stopImmediatePropagation();                       // the car does not drive while the map is open
  if (e.code === 'Escape' || e.code === 'KeyP') closeApMap(e.code === 'KeyP');
  else if (e.code === 'Enter') { e.preventDefault(); apGo(null); }
}, true);
function drawApMap() {
  if (!apPick) return;
  const v = vehicles.get(apPick.vid);
  if (!v || !v.alive || v.vid !== myVid || mode !== 'drive') { closeApMap(false); return; }
  const cv = $('apcv'), c = cv.getContext('2d'), W = cv.width, Hh = cv.height, sx = W / (2 * MMX), sz = Hh / (2 * MMZ);
  const P = (x, z) => [(x + MMX) * sx, (z + MMZ) * sz];
  c.drawImage(mmBase, 0, 0, W, Hh);
  const team = myTeam();
  for (const o of vehicles.values()) {
    if (!o.alive || !o.vis.g.visible) continue;
    if (o.team !== team && !(enemyNear(o) || (o.seen && heatView()))) continue;
    const [x, y] = P(o.pos.x, o.pos.z), me = o.vid === v.vid;
    c.fillStyle = me ? '#fff' : o.team === team ? (o.team ? '#8fb8e0' : '#c2d27a') : '#ff5a46';
    c.beginPath(); c.arc(x, y, me ? 7 : 4, 0, TAU); c.fill();
    if (me) { c.strokeStyle = '#111'; c.lineWidth = 2; c.stroke(); c.fillStyle = '#fff'; c.font = '600 13px system-ui'; c.fillText('Li L9', x + 10, y + 4); }
  }
  // the default target: the back of the enemy base
  const d = autoHideSpot(v.team), [dx, dy] = P(d.x, d.z);
  c.strokeStyle = 'rgba(255,255,255,.55)'; c.setLineDash([4, 4]); c.lineWidth = 1.5; c.beginPath(); c.arc(dx, dy, 10, 0, TAU); c.stroke(); c.setLineDash([]);
  c.fillStyle = 'rgba(255,255,255,.7)'; c.font = '12px system-ui'; c.textAlign = dx > W - 140 ? 'right' : 'left'; c.fillText('тыл врага (Enter)', dx + (dx > W - 140 ? -14 : 13), dy + 4); c.textAlign = 'left';
  // the locator under the mouse
  const h = apPick.hover;
  if (h) {
    const [x, y] = P(h.x, h.z), ok = apOk(h.x, h.z), col = ok ? '#ffb03a' : '#ff5a46', t = performance.now() / 1000;
    c.strokeStyle = col; c.lineWidth = 2;
    c.beginPath(); c.arc(x, y, 14 + Math.sin(t * 6) * 2, 0, TAU); c.stroke();
    c.beginPath(); c.moveTo(x - 24, y); c.lineTo(x - 7, y); c.moveTo(x + 7, y); c.lineTo(x + 24, y); c.moveTo(x, y - 24); c.lineTo(x, y - 7); c.moveTo(x, y + 7); c.lineTo(x, y + 24); c.stroke();
    c.fillStyle = col; c.beginPath(); c.arc(x, y, 2.5, 0, TAU); c.fill();
    c.font = '600 13px system-ui'; c.fillText(ok ? Math.round(Math.hypot(h.x - v.pos.x, h.z - v.pos.z)) + ' м' : 'вода', x + 18, y - 16);
  }
}

// ═══════════ STRATEGIC ORDERS ═══════════
// In the commander view: Ctrl+click machines (or turn on "Стратегия" and click), then click the ground —
// they drive there in a parade formation (1 / 2 / 1+2 / 2+2 / 1+2+2 …), keeping their places on the way.
// They only move: no shooting. Planes taxi on the ground and stop rather than hit anything; ships go by water.
const ORDER_TYPES = ['tank', 'jeep', 'moto', 'icbm', 'plane', 'ship', 'drone'];
const stratSel = new Set();
let stratOn = false, stratGroups = [];
const orderable = v => !!v && v.alive && !v.dead && v.team === myTeam() && !v.driver && ORDER_TYPES.includes(v.type) && !(v.type === 'plane' && v.air) && !isHeli(v) && !isUav(v) && !v.spent && (!v.auto || v.auto === myId);
// footprint: width / length in metres (HITBOX: half sizes)
const foot = v => { const b = (HITBOX[v.skin] || HITBOX[v.type]) || [2, 0, 2, 3]; return [b[0] * 2, b[3] * 2]; };
const ORDER_SPEED = { tank: 14, jeep: 18, moto: 18, icbm: 10, plane: 9, ship: 9 };

// rows from the front: odd → 1 in front, then pairs; even → pairs
function formationRows(n) { const rows = []; let left = n; if (n % 2) { rows.push(1); left--; } while (left > 0) { rows.push(Math.min(2, left)); left -= 2; } return rows; }
function formationSlots(n, w, l) {
  const rows = formationRows(n), out = [];
  rows.forEach((k, r) => { for (let c = 0; c < k; c++) out.push({ back: r * l, side: (c - (k - 1) / 2) * w }); });
  return out;
}
// cost grids for the planner: land (no cliffs, no buildings) and water (deep enough for a ship)
let orderGrids = null;
function orderGrid(kind) {
  if (!orderGrids || orderGrids.world !== world) orderGrids = { world };
  if (orderGrids[kind]) return orderGrids[kind];
  // ships on the island maps sail round the island, partly outside the play area: their grid reaches 360 m further
  const ext = kind === 'water' && ISLE() ? 360 : 0;
  const G = { x0: -MAP_X - ext, z0: -MAP_Z - ext, nx: Math.ceil((MAP_X + ext) * 2 / AG), nz: Math.ceil((MAP_Z + ext) * 2 / AG) };
  const c = new Float32Array(G.nx * G.nz); c.geo = G;
  for (let k = 0; k < G.nz; k++) for (let i = 0; i < G.nx; i++) {
    const x = G.x0 + (i + 0.5) * AG, z = G.z0 + (k + 0.5) * AG, h = H(x, z);
    let cost = 1;
    if (kind === 'water') { if (h > -4 || H(x + 12, z) > -2 || H(x - 12, z) > -2 || H(x, z + 12) > -2 || H(x, z - 12) > -2) cost = Infinity; }
    else {
      if (h < -0.6 || Math.abs(x) > MAP_X - 40 || Math.abs(z) > MAP_Z - 40) cost = Infinity;
      else {
        const sl = Math.max(Math.abs(H(x + 8, z) - H(x - 8, z)), Math.abs(H(x, z + 8) - H(x, z - 8))) / 16;
        const lim = kind === 'plane' ? 0.22 : 0.42;
        if (sl > lim) cost = Infinity; else cost += sl * sl * 14;
        const m = kind === 'plane' ? 14 : 9;
        for (const o of vehicles.values()) if (o.type === 'gunner' && Math.abs(o.pos.x - x) < m + 4 && Math.abs(o.pos.z - z) < m + 4) cost = Infinity;
        if (boxesIn(x - m, z - m, x + m, z + m).some(b => b.y1 > h + 1.5 && Math.abs(x - b.x) < b.hx + m && Math.abs(z - b.z) < b.hz + m)) cost = Infinity;
      }
    }
    c[k * G.nx + i] = cost;
  }
  return (orderGrids[kind] = c);
}
function orderPath(sx, sz, dx, dz, kind) {
  return autoPathOn(sx, sz, dx, dz, orderGrid(kind));
}
// A* on a given grid (same search as the L9 autopilot)
function autoPathOn(sx, sz, dx, dz, c) {
  const GG = c.geo || { x0: -MAP_X, z0: -MAP_Z, nx: AGX, nz: AGZ }, GX = GG.nx, GZ = GG.nz;
  const N = GX * GZ;
  const cell = (x, z) => Math.max(0, Math.min(GZ - 1, Math.floor((z - GG.z0) / AG))) * GX + Math.max(0, Math.min(GX - 1, Math.floor((x - GG.x0) / AG)));
  const s = cell(sx, sz), d = cell(dx, dz);
  const g = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = [], push = (n, f) => { heap.push([f, n]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const hx = d % GX, hz = (d / GX) | 0, heur = n => Math.hypot(n % GX - hx, ((n / GX) | 0) - hz);
  const sxI = s % GX, szI = (s / GX) | 0;
  g[s] = 0; push(s, heur(s));
  const nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
  while (heap.length) {
    const [, n] = pop(); if (done[n]) continue; done[n] = 1; if (n === d) break;
    const ni = n % GX, nk = (n / GX) | 0;
    for (const [di, dk, w] of nb) {
      const i = ni + di, k = nk + dk; if (i < 0 || k < 0 || i >= GX || k >= GZ) continue;
      const m = k * GX + i;
      let cm = c[m];
      if (cm === Infinity && (Math.max(Math.abs(i - sxI), Math.abs(k - szI)) <= 2 || Math.max(Math.abs(i - hx), Math.abs(k - hz)) <= 1)) cm = 6;
      if (cm === Infinity || done[m]) continue;
      const ng = g[n] + w * ((c[n] === Infinity ? 6 : c[n]) + cm) / 2;
      if (ng < g[m]) { g[m] = ng; from[m] = n; push(m, ng + heur(m)); }
    }
  }
  if (from[d] < 0 && d !== s) return null;
  const out = []; for (let n = d; n >= 0 && n !== s; n = from[n]) out.push({ x: GG.x0 + (n % GX + 0.5) * AG, z: GG.z0 + (((n / GX) | 0) + 0.5) * AG });
  out.reverse();
  // smooth: drop points that a straight line skips safely
  const ok = (a, b) => { const L = Math.hypot(b.x - a.x, b.z - a.z); for (let t = 0; t <= L; t += 8) { const x = a.x + (b.x - a.x) * t / L, z = a.z + (b.z - a.z) * t / L; if (c[cell(x, z)] === Infinity || c[cell(x, z)] > 3) return false; } return true; };
  // string-pulling: from each corner jump to the FARTHEST point still in plain sight, so open ground or
  // open sea gives one straight leg instead of the grid's diagonal-then-straight dog-leg
  const sm = []; let a = { x: sx, z: sz };
  for (let i = 0; i < out.length;) {
    let j = out.length - 1;
    while (j > i && !ok(a, out[j])) j--;
    sm.push(out[j]); a = out[j]; i = j + 1;
  }
  return sm;
}
// ── the order
function issueOrder(dest) {
  const all = [...stratSel].map(id => vehicles.get(id)).filter(orderable);
  if (!all.length) { stratSel.clear(); return; }
  const water = H(dest.x, dest.z) < -4;
  const drones = all.filter(v => v.type === 'drone'), ships = all.filter(v => v.type === 'ship'), land = all.filter(v => v.type !== 'ship' && v.type !== 'drone');
  let sent = 0;
  if (drones.length) sent += sendDrones(drones, dest);
  if (land.length) { if (water) logMsg('Наземная техника: точка в воде — выберите сушу'); else sent += makeGroup(land, dest, land.some(v => v.type === 'plane') ? 'plane' : 'land'); }
  if (ships.length) { if (!water) logMsg('Корабли: точка на суше — выберите воду'); else sent += makeGroup(ships, dest, 'water'); }
  if (sent) { audio.tone(880, 0.06, 0.05); logMsg('Приказ: <b>' + sent + '</b> ед. — к точке' + (sent > drones.length ? ', строем' : '')); }
}
function makeGroup(list, dest, kind) {
  // drop them from groups they were in
  for (const g of stratGroups) g.members = g.members.filter(m => !list.includes(m.v));
  const cx = list.reduce((a, v) => a + v.pos.x, 0) / list.length, cz = list.reduce((a, v) => a + v.pos.z, 0) / list.length;
  const path = orderPath(cx, cz, dest.x, dest.z, kind);
  if (!path) { logMsg('Туда не проехать'); return 0; }
  const pts = [{ x: cx, z: cz }, ...path.filter((p, i) => i < path.length - 1 ? true : Math.hypot(p.x - dest.x, p.z - dest.z) > 30), { x: dest.x, z: dest.z }];
  const segL = []; let L = 0; for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); segL.push(d); L += d; }
  // the way they face at the end: along the last 60 m or so of the route
  let bi = pts.length - 2; while (bi > 0 && Math.hypot(pts[bi].x - dest.x, pts[bi].z - dest.z) < 60) bi--;
  const last = pts.length - 1, fdx = pts[last].x - pts[bi].x, fdz = pts[last].z - pts[bi].z, fl = Math.hypot(fdx, fdz) || 1;
  const dir = { x: fdx / fl, z: fdz / fl };
  // spacing: the widest / longest of them + a metre and a half
  const W = Math.max(...list.map(v => foot(v)[0])) + (kind === 'water' ? 12 : 1.5), Ln = Math.max(...list.map(v => foot(v)[1])) + (kind === 'water' ? 14 : 2);
  const slots = formationSlots(list.length, W, Ln);
  // the spot picked is too steep / too tight for the whole column: the nearest one that fits
  {
    const fits = (x, z) => slots.every(q => { const sx = x - dir.x * q.back - dir.z * q.side, sz = z - dir.z * q.back + dir.x * q.side; return (kind === 'water' ? [-24, 0, 24].every(o => H(sx + dir.x * o, sz + dir.z * o) < -4) : freeFor(list[0], sx, sz, { none: 1 }, kind === 'plane' ? 7 : 2.4)) || list.some(v => Math.hypot(v.pos.x - sx, v.pos.z - sz) < 5); });
    if (!fits(dest.x, dest.z)) {
      let best = null;
      for (let r = 10; r <= 160 && !best; r += 10) for (let a = 0; a < 16 && !best; a++) { const x = dest.x + Math.cos(a / 16 * TAU) * r, z = dest.z + Math.sin(a / 16 * TAU) * r; if (fits(x, z)) best = { x, z }; }
      if (best) {
        dest = best;
        while (pts.length > 2 && Math.hypot(pts[pts.length - 2].x - best.x, pts[pts.length - 2].z - best.z) < 30) pts.splice(pts.length - 2, 1);
        pts[pts.length - 1] = best;
        L = 0; segL.length = 0; for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); segL.push(d); L += d; }
        let b2 = pts.length - 2; while (b2 > 0 && Math.hypot(pts[b2].x - best.x, pts[b2].z - best.z) < 60) b2--;
        const ex = best.x - pts[b2].x, ez = best.z - pts[b2].z, el = Math.hypot(ex, ez) || 1; dir.x = ex / el; dir.z = ez / el;
      }
    }
  }
  // front slots to the machines nearest the destination, left/right by where they stand
  const sorted = [...list].sort((a, b) => Math.hypot(a.pos.x - dest.x, a.pos.z - dest.z) - Math.hypot(b.pos.x - dest.x, b.pos.z - dest.z));
  const rows = formationRows(list.length); let k = 0; const members = [];
  for (const n of rows) {
    const rowV = sorted.slice(k, k + n).sort((a, b) => ((a.pos.x - cx) * -dir.z + (a.pos.z - cz) * dir.x) - ((b.pos.x - cx) * -dir.z + (b.pos.z - cz) * dir.x));
    rowV.forEach((v, c) => members.push({ v, slot: slots[k + c], done: false, stuckT: 0, lastPos: v.pos.clone(), checkT: 0, revT: 0 }));
    k += n;
  }
  const speed = Math.min(...list.map(v => ORDER_SPEED[v.type] || 12));
  const g = { kind, pts, segL, L, dir, members, s: Math.max(...members.map(m => m.slot.back)) + 10, speed, done: false, sendT: 0 };
  g.s = Math.min(g.s, g.L);
  stratGroups.push(g);
  socket.emit('order', list.map(v => v.vid));
  for (const v of list) { v.auto = myId; v.ai = null; v.order = g; v.f1 = 0; }
  stratSel.clear();
  return list.length;
}
// a point on the group's route at arc length s, and the direction there
function routeAt(g, s) {
  if (s >= g.L) return { x: g.pts[g.pts.length - 1].x + g.dir.x * (s - g.L), z: g.pts[g.pts.length - 1].z + g.dir.z * (s - g.L), dx: g.dir.x, dz: g.dir.z };
  s = Math.max(0, s);
  for (let i = 0; i < g.segL.length; i++) {
    if (s <= g.segL[i] || i === g.segL.length - 1) {
      const a = g.pts[i], b = g.pts[i + 1], t = g.segL[i] ? Math.min(1, s / g.segL[i]) : 0, L = g.segL[i] || 1;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / L, dz: (b.z - a.z) / L };
    }
    s -= g.segL[i];
  }
}
// where a member should be right now: its place in the column, on the road behind the leader
function slotTarget(g, m) {
  const fin = g.s >= g.L;
  const p = fin ? { x: g.pts[g.pts.length - 1].x, z: g.pts[g.pts.length - 1].z, dx: g.dir.x, dz: g.dir.z } : routeAt(g, g.s - m.slot.back);
  const back = fin ? m.slot.back : 0;
  let x = p.x - p.dx * back + p.dz * -m.slot.side, z = p.z - p.dz * back + -p.dx * -m.slot.side;
  // the side place is in a wall / the water: stay on the route itself; something standing on the route: the next free spot along it
  if (!fin && !freeFor(m.v, x, z, g, 2)) {
    x = p.x; z = p.z;
    for (let e = 6; e <= 36 && !freeFor(m.v, x, z, g, 2); e += 6) { const q = routeAt(g, g.s - m.slot.back + e); x = q.x; z = q.z; }
  }
  return { x, z, dx: p.dx, dz: p.dz, fin };
}
const orderFree = (v, x, z) => v.type === 'ship' ? H(x, z) < -3.5 : H(x, z) > -1 && !blocked(x, z, v.type === 'plane' ? 6 : 1.6, v);
// free ground for a member: buildings, water, and machines that are not in its own column
function freeFor(v, x, z, g, r) {
  if (v.type === 'ship') return H(x, z) < -3.5;
  const h = H(x, z);
  if (h < -1 || Math.abs(x) > MAP_X - 60 || z < -MAP_Z + 60 || z > MAP_Z) return false;
  if (Math.hypot(H(x + 3, z) - H(x - 3, z), H(x, z + 3) - H(x, z - 3)) / 6 > (v.type === 'plane' ? 0.25 : 0.55)) return false;   // too steep to drive up
  for (const b of boxesIn(x - r, z - r, x + r, z + r)) if (Math.abs(x - b.x) < b.hx + r && Math.abs(z - b.z) < b.hz + r && b.y1 > h + 0.5 && b.y0 < h + 4) return false;
  for (const o of vehicles.values()) {
    if (o === v || !o.vis.g.visible || (o.type === 'plane' && o.air) || o.type === 'drone' || o.type === 'soldier' || o.order === g) continue;
    const rr = o.type === 'ship' ? 0 : o.type === 'plane' ? 6 : o.type === 'icbm' ? 6 : o.type === 'tank' ? 2.4 : 1.8;
    if (rr && Math.hypot(x - o.pos.x, z - o.pos.z) < r + rr) return false;
  }
  return true;
}
const lineFree = (v, x0, z0, x1, z1, g, r) => { const L = Math.hypot(x1 - x0, z1 - z0); for (let t = 3; t < L; t += 3) if (!freeFor(v, x0 + (x1 - x0) * t / L, z0 + (z1 - z0) * t / L, g, r)) return false; return true; };
// a fine (4 m) A* around the machine, to get out of a crowded park or round a building to its place
function localPath(v, tx, tz, g, r) {
  const C = 4, x0 = Math.min(v.pos.x, tx) - 50, z0 = Math.min(v.pos.z, tz) - 50;
  const nx = Math.min(110, Math.ceil((Math.abs(tx - v.pos.x) + 100) / C)), nz = Math.min(110, Math.ceil((Math.abs(tz - v.pos.z) + 100) / C));
  const id = (i, k) => k * nx + i, N = nx * nz;
  const free = new Int8Array(N).fill(-1), isFree = n => { if (free[n] < 0) free[n] = freeFor(v, x0 + (n % nx + .5) * C, z0 + (((n / nx) | 0) + .5) * C, g, r) ? 1 : 0; return free[n] === 1; };
  const ci = x => Math.max(0, Math.min(nx - 1, Math.floor((x - x0) / C))), ck = z => Math.max(0, Math.min(nz - 1, Math.floor((z - z0) / C)));
  const s = id(ci(v.pos.x), ck(v.pos.z)), d = id(ci(tx), ck(tz));
  const gs = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1);
  const open = [[0, s]]; gs[s] = 0; let it = 0;
  while (open.length && it++ < 6000) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
    const [, n] = open.splice(bi, 1)[0]; if (n === d) break;
    const ni = n % nx, nk = (n / nx) | 0;
    for (const [di, dk, w] of [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.41], [1, -1, 1.41], [-1, 1, 1.41], [-1, -1, 1.41]]) {
      const i = ni + di, k = nk + dk; if (i < 0 || k < 0 || i >= nx || k >= nz) continue;
      const m = id(i, k); if (m !== d && !isFree(m)) continue;
      const ng = gs[n] + w; if (ng < gs[m]) { gs[m] = ng; from[m] = n; open.push([ng + Math.hypot(i - d % nx, k - ((d / nx) | 0)), m]); }
    }
  }
  if (from[d] < 0) return null;
  const out = []; for (let n = d; n >= 0 && n !== s; n = from[n]) out.push({ x: x0 + (n % nx + .5) * C, z: z0 + (((n / nx) | 0) + .5) * C });
  out.reverse();
  const sm = []; let a = { x: v.pos.x, z: v.pos.z };
  for (let i = 0; i < out.length; i++) if (i === out.length - 1 || !lineFree(v, a.x, a.z, out[i + 1].x, out[i + 1].z, g, r)) { sm.push(out[i]); a = out[i]; }
  return sm;
}
// ── FPV drones under orders: take off, fly straight there ~35 m above the ground (climbing over hills),
// land softly at the point and wait there. They fly on their own battery, the same 100 s as by hand:
// if it runs out on the way, the drone drops and blows up where it falls.
let droneFlights = [];
const DRONE_CRUISE = 38, DRONE_AGL = 35;
function sendDrones(list, dest) {
  socket.emit('order', list.map(v => v.vid));
  list.forEach((v, i) => {
    droneFlights = droneFlights.filter(f => f.v !== v);
    for (const g of stratGroups) g.members = g.members.filter(m => m.v !== v);
    const a = i / list.length * TAU, r = list.length > 1 ? 7 + list.length : 0;            // a few metres apart
    const f = { v, x: dest.x + Math.sin(a) * r, z: dest.z + Math.cos(a) * r, sendT: 0, landed: false };
    v.order = f; v.auto = myId; droneFlights.push(f);
    const need = Math.hypot(f.x - v.pos.x, f.z - v.pos.z) / DRONE_CRUISE + 6;
    if (need > v.bat) logMsg('FPV: до точки ~' + Math.round(need) + ' с полёта, батареи ' + Math.max(0, Math.round(v.bat)) + ' с — не долетит');
  });
  return list.length;
}
function updateDroneFlights(dt) {
  droneFlights = droneFlights.filter(f => {
    const v = f.v;
    if (!v.alive || v.dead || v.order !== f || v.vid === myVid || v.auto !== myId) return false;
    if (!v.air) { v.air = true; v.pos.y += 0.8; v.speed = 0; v.thr = 0.9; }
    const gy = Math.max(H(v.pos.x, v.pos.z), 0), dx = f.x - v.pos.x, dz = f.z - v.pos.z, dist = Math.hypot(dx, dz);
    v.bat -= dt;
    let wantY, wantS;
    if (v.bat <= 0) { wantS = Math.max(v.speed, 18); wantY = -50; }                       // flat battery: it goes down
    else if (dist > 10) {
      // highest ground over the next 120 m along the way
      let top = gy; for (let s = 15; s <= 120; s += 15) { const k = Math.min(s, dist) / dist; top = Math.max(top, H(v.pos.x + dx * k, v.pos.z + dz * k)); }
      wantY = Math.max(top, 0) + DRONE_AGL; wantS = Math.min(DRONE_CRUISE, 8 + dist * 0.6);
      v.h = v.h + Math.max(-2.5 * dt, Math.min(2.5 * dt, wrap(Math.atan2(dx, dz) - v.h)));
    } else { wantS = 0; wantY = gy + 0.1; }                                              // over the point: settle down
    v.speed += (wantS - v.speed) * Math.min(1, 1.5 * dt);
    const vy = Math.max(-7, Math.min(9, (wantY - v.pos.y) * 1.2));
    v.p += (Math.atan2(vy, Math.max(4, v.speed)) - v.p) * Math.min(1, 4 * dt);
    v.r += (0 - v.r) * Math.min(1, 4 * dt);
    const step = _v1.set(Math.sin(v.h) * v.speed * dt, vy * dt, Math.cos(v.h) * v.speed * dt), L = step.length();
    if (L > 0.001 && dist > 10) {
      _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z; _d3[0] = step.x / L; _d3[1] = step.y / L; _d3[2] = step.z / L;
      const hit = castRay(_o3, _d3, L + 0.9, v.vid, { step: 2, noAnim: true });
      if (hit) { droneBoom(v, new THREE.Vector3(_o3[0] + _d3[0] * hit.t, _o3[1] + _d3[1] * hit.t, _o3[2] + _d3[2] * hit.t), hit); return false; }
    }
    v.pos.add(step);
    if (v.bat <= 0 && v.pos.y < gy + 0.4) { droneBoom(v, v.pos.clone(), null); return false; }
    if (dist <= 10 && v.pos.y <= gy + 0.35) {                                            // down: hand it back, waiting with what battery is left
      v.pos.y = gy; v.air = false; v.speed = 0; v.p = 0; v.thr = 0; v.f1 = 0; v.f2 = 0;
      v.order = null; v.auto = null; socket.emit('ast', v.vid, stateOf(v)); socket.emit('unorder', v.vid); v.tpos.copy(v.pos); v.th = v.h;
      logMsg('FPV на месте · батарея ' + Math.max(0, Math.round(v.bat)) + ' с');
      return false;
    }
    v.f1 = 1; v.f2 = v.thr; v.aimYaw = v.h; v.aimPitch = v.p;
    f.sendT -= dt; if (f.sendT <= 0) { f.sendT = 0.08; socket.emit('ast', v.vid, stateOf(v)); }
    return true;
  });
}
// every frame, for the groups I lead
function updateOrders(dt) {
  updateDroneFlights(dt); updateUavOps(dt);
  for (const g of stratGroups) {
    g.members = g.members.filter(m => m.v.alive && !m.v.dead && m.v.auto === myId && m.v.order === g && m.v.vid !== myVid);
    if (!g.members.length) { g.done = true; continue; }
    // the head of the column moves on only while everybody keeps up
    // (a machine still on its way to join the column doesn't hold the others; it catches up)
    let lag = 0, waitT = g.waitT || 0;
    for (const m of g.members) { const t = slotTarget(g, m), d = Math.hypot(t.x - m.v.pos.x, t.z - m.v.pos.z); if (d < 15) m.joined = true; if (m.joined) lag = Math.max(lag, d); }
    const k = lag < 18 ? 1 : lag < 35 ? 0.4 : waitT > 6 ? 0.3 : 0;            // never wait forever for one stuck machine
    g.waitT = lag < 35 ? 0 : waitT + dt;
    if (g.s < g.L) g.s = Math.min(g.L, g.s + g.speed * dt * k);
    let allIn = g.s >= g.L;
    for (const m of g.members) { orderMove(g, m, dt); if (!m.done) allIn = false; }
    if (allIn) {                                   // in place: hand them back (free to take)
      for (const m of g.members) { m.v.order = null; m.v.auto = null; socket.emit('ast', m.v.vid, stateOf(m.v)); socket.emit('unorder', m.v.vid); m.v.tpos.copy(m.v.pos); m.v.th = m.v.h; }
      g.done = true;
    }
  }
  stratGroups = stratGroups.filter(g => !g.done);
}
function orderMove(g, m, dt) {
  const v = m.v, t = slotTarget(g, m);
  const dist = Math.hypot(t.x - v.pos.x, t.z - v.pos.z);
  const ship = v.type === 'ship', plane = v.type === 'plane', tank = v.type === 'tank';
  m.finT = t.fin ? (m.finT || 0) + dt : 0;
  const arrive = (ship ? 30 : plane ? 5 : tank ? 2.5 : 3.5) + (m.finT > 10 ? 6 : 0);     // cars can't shuffle on the spot: close is close enough
  let wantH, wantS;
  if (t.fin && dist < arrive) {                    // in place: face the way of the column, then stand
    wantH = Math.atan2(t.dx, t.dz); wantS = 0;
    if (Math.abs(v.speed) < (m.finT > 10 ? 2 : 0.6) && (!tank || Math.abs(wrap(wantH - v.h)) < 0.08 || m.finT > 14)) m.done = true;
    if (!tank) wantH = v.h;
  } else {
    m.done = false;
    // aim a little ahead along the route when close, so the column flows
    let ax = t.x, az = t.z;
    if (dist < 10 && !t.fin) { ax += t.dx * 10; az += t.dz * 10; }
    // the straight way is blocked (a crowded park, a building): find a way round on a fine grid
    const rr = plane ? 7 : ship ? 0 : tank ? 2.2 : 1.6;
    m.planT = (m.planT || 0) - dt;
    if (!ship && dist > 6) {
      if (m.lp && m.lp.length) { const w = m.lp[0]; if (Math.hypot(w.x - v.pos.x, w.z - v.pos.z) < 4) m.lp.shift(); }
      if (m.planT <= 0) { m.planT = 1.5; m.lp = lineFree(v, v.pos.x, v.pos.z, ax, az, g, rr) ? null : localPath(v, ax, az, g, rr); }
      if (m.lp && m.lp.length) { ax = m.lp[0].x; az = m.lp[0].z; }
    } else m.lp = null;
    wantH = Math.atan2(ax - v.pos.x, az - v.pos.z);
    wantS = Math.min(ORDER_SPEED[v.type] * 1.3, t.fin ? Math.max(2, dist * 0.5) : g.speed + dist * 0.35);
    // obstacles: look ahead, swing round
    const r = plane ? 9 : ship ? 26 : 8;
    const probe = (a, d) => freeFor(v, v.pos.x + Math.sin(a) * d, v.pos.z + Math.cos(a) * d, g, plane ? 7 : ship ? 0 : 1.8);
    if (m.avoidT > 0) { m.avoidT -= dt; if (probe(wantH + m.avoidDa, r)) wantH += m.avoidDa; else m.avoidT = 0; }   // keep going round the obstacle
    else if (!probe(wantH, r) || !probe(wantH, r * 2)) {
      let found = false;
      const order = (m.side || 1) > 0 ? [0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6] : [-0.35, 0.35, -0.7, 0.7, -1.1, 1.1, -1.6, 1.6];
      for (const da of order) if (probe(wantH + da, r) && probe(wantH + da, r * 1.8)) { wantH += da; m.avoidDa = da; m.avoidT = 1.2; m.side = Math.sign(da); found = true; break; }
      if (!found) wantS = plane || ship ? 0 : wantS;      // planes and ships wait instead of pushing on
    }
    const err = Math.abs(wrap(wantH - v.h));
    if (err > 0.9) wantS = Math.min(wantS, tank ? 0 : 6); else if (err > 0.4) wantS = Math.min(wantS, 10);
    // stuck: back up for a moment (not planes: they just wait)
    m.checkT += dt;
    // pushing but not moving for over a second (turning on the spot doesn't count): back up and go round
    if (wantS > 3 && Math.abs(v.speed) < 1 && m.revT <= 0) m.pushT = (m.pushT || 0) + dt; else if (Math.abs(v.speed) > 2) m.pushT = 0;
    if (!plane && !ship && m.pushT > 1.4) { m.pushT = 0; m.revT = 1.3; m.side = -(m.side || 1); m.avoidDa = 0.9 * m.side; m.avoidT = 2.6; }
    if (m.revT > 0) { m.revT -= dt; wantS = -4; wantH = v.h - (m.avoidDa || 0); }
  }
  orderPhysics(v, dt, wantH, wantS);
  v.f1 = 0; v.aimYaw = wrap(v.aimYaw + Math.max(-dt, Math.min(dt, wrap(v.h - v.aimYaw)))); v.aimPitch *= 0.9;
  updateVis(v, dt);
  m.sendT = (m.sendT || 0) - dt;
  if (m.sendT <= 0) { m.sendT = 0.1; socket.emit('ast', v.vid, stateOf(v)); }
}
function orderPhysics(v, dt, wantH, wantS) {
  const ship = v.type === 'ship', plane = v.type === 'plane', tank = v.type === 'tank';
  const acc = ship ? 1.2 : plane ? 3 : tank ? 6 : 10;
  v.speed += Math.max(-acc * 1.5 * dt, Math.min(acc * dt, wantS - v.speed));
  // turning: tanks on the spot, cars and planes need speed, ships slowly
  const err = wrap(wantH - v.h);
  const rate = tank ? 0.75 : ship ? 0.12 * Math.min(1, Math.abs(v.speed) / 5 + 0.15) : plane ? 0.45 * Math.min(1, Math.abs(v.speed) / 3 + 0.1) : 1.2 * Math.min(1, Math.abs(v.speed) / 4 + 0.05);
  const nh = wrap(v.h + Math.max(-rate * dt, Math.min(rate * dt, err)) * (v.speed < -0.3 && !tank ? -1 : 1));
  const nx = v.pos.x + Math.sin(nh) * v.speed * dt, nz = v.pos.z + Math.cos(nh) * v.speed * dt;
  if (ship) {
    const ok = [-22, 0, 22].every(o => H(nx + Math.sin(nh) * o, nz + Math.cos(nh) * o) < -3.5);
    if (ok) { v.pos.x = nx; v.pos.z = nz; } else v.speed = 0;
    v.h = nh; v.pos.y = 0; v.p = 0; v.r *= 0.9;
  } else {
    const r = plane ? 6 : tank ? 1.9 : v.type === 'moto' ? 0.9 : v.type === 'icbm' ? 2.5 : 1.4;
    if (H(nx, nz) < -1.4 || blocked(nx, nz, r, v) || (plane && !freeFor(v, nx, nz, {}, 7))) { v.speed = plane ? 0 : v.speed * -0.2; v.h = nh; }    // a plane never rams anything (wings included)
    else { v.pos.x = nx; v.pos.z = nz; v.h = nh; }
    if (!plane) { unstick(v, r, dt); slopePhysics(v, dt, r); }
    const dims = plane ? [3, 2] : tank ? [3.3, 1.45] : v.type === 'moto' ? [0.9, 0.7] : v.type === 'icbm' ? [5, 1.8] : [1.45, 1.1];
    const gf = groundFollow(v, v.pos.x, v.pos.z, dims[0], dims[1]);
    if (plane) { v.air = false; v.p = gf.p * 0.5; v.r = gf.r * 0.5; v.pos.y = gf.hc + 1.6; }
    else { v.p += (gf.p - v.p) * Math.min(1, dt * 8); v.r += (gf.r - v.r) * Math.min(1, dt * 8); v.pos.y = restY(gf, v.p, v.r); }
  }
  v.tpos.copy(v.pos); v.th = v.h;
}
// ── commander-view controls
function stratClickVehicle(v, add) {
  if (!orderable(v)) { logMsg(v.driver ? 'Этой техникой управляет игрок' : v.type === 'plane' && v.air ? 'Самолёт в воздухе' : 'Эта техника не принимает приказы'); return; }
  if (!add) { const had = stratSel.has(v.vid) && stratSel.size === 1; stratSel.clear(); if (!had) stratSel.add(v.vid); }
  else if (stratSel.has(v.vid)) stratSel.delete(v.vid); else stratSel.add(v.vid);
  audio.tone(stratSel.has(v.vid) ? 700 : 420, 0.04, 0.04);
  renderCmdList();
}
// the ground under the mouse in the commander view
function groundUnderMouse() {
  _ray.setFromCamera(_v2d.set(mouseX / innerWidth * 2 - 1, -(mouseY / innerHeight) * 2 + 1), camera);
  const o = _ray.ray.origin, d = _ray.ray.direction;
  let t = 0, prev = 0;
  for (; t < 6000; t += 6) { const x = o.x + d.x * t, z = o.z + d.z * t, y = o.y + d.y * t; if (y < Math.max(H(x, z), 0)) break; prev = t; }
  if (t >= 6000) return null;
  for (let i = 0; i < 12; i++) { const m = (t + prev) / 2, x = o.x + d.x * m, z = o.z + d.z * m, y = o.y + d.y * m; if (y < Math.max(H(x, z), 0)) t = m; else prev = m; }
  return { x: o.x + d.x * t, z: o.z + d.z * t };
}
const _ray = new THREE.Raycaster(), _v2d = new THREE.Vector2();
// selection rings, the locator and the planned formation, in the commander view
// the way each ordered machine still has to go: from where it is, along the group's route, to its own place at the end
function orderLine(g, m) {
  const v = m.v, out = [{ x: v.pos.x, z: v.pos.z }];
  const s0 = g.s - m.slot.back;
  let acc = 0;
  for (let i = 1; i < g.pts.length - 1; i++) { acc += g.segL[i - 1]; if (acc > s0 + 8) out.push({ x: g.pts[i].x, z: g.pts[i].z }); }
  const e = g.pts[g.pts.length - 1];
  out.push({ x: e.x - g.dir.x * m.slot.back - g.dir.z * m.slot.side, z: e.z - g.dir.z * m.slot.back + g.dir.x * m.slot.side });
  return out;
}
const orderY = (g, x, z) => g.kind === 'water' ? 2 : Math.max(0, H(x, z)) + 1.3;
function drawOrderRoutes(c, dim) {
  const t = performance.now() / 1000;
  c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
  for (const fl of droneFlights) {
    const v = fl.v; if (!v.alive || v.order !== fl) continue;
    const a = project(_v1.copy(v.pos)), b = project(_v2.set(fl.x, Math.max(H(fl.x, fl.z), 0), fl.z)); if (!a || !b) continue;
    c.setLineDash([]); c.strokeStyle = 'rgba(0,0,0,.3)'; c.lineWidth = 2.6; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
    c.setLineDash([8, 7]); c.lineDashOffset = -t * 32; c.strokeStyle = TEAM_CSS[myTeam()]; c.lineWidth = 1.4; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
    c.setLineDash([]); c.fillStyle = TEAM_CSS[myTeam()]; c.beginPath(); c.arc(b[0], b[1], 3, 0, TAU); c.fill();
  }
  for (const g of stratGroups) {
    if (g.done) continue;
    for (const m of g.members) {
      if (m.done || !m.v.alive || m.v.order !== g) continue;
      const pts = orderLine(g, m);
      // follow the ground: a point every 12 m, broken where it goes behind the camera
      const sc = [];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 12));
        for (let k = i === 1 ? 0 : 1; k <= n; k++) { const x = a.x + (b.x - a.x) * k / n, z = a.z + (b.z - a.z) * k / n; sc.push(project(_v1.set(x, orderY(g, x, z), z))); }
      }
      const path = () => { c.beginPath(); let pen = false; for (const p of sc) { if (!p) { pen = false; continue; } if (pen) c.lineTo(p[0], p[1]); else { c.moveTo(p[0], p[1]); pen = true; } } };
      c.setLineDash([]); c.strokeStyle = 'rgba(0,0,0,.3)'; c.lineWidth = 2.6; path(); c.stroke();
      c.setLineDash([8, 7]); c.lineDashOffset = -t * 32;       // the dashes run towards where it's going
      c.strokeStyle = TEAM_CSS[myTeam()]; c.lineWidth = 1.4; path(); c.stroke();
      // its place at the end
      const end = sc[sc.length - 1];
      if (end) { c.setLineDash([]); c.fillStyle = TEAM_CSS[myTeam()]; c.beginPath(); c.arc(end[0], end[1], 3, 0, TAU); c.fill(); }
    }
  }
  c.restore();
}
function drawOrderRoutesMini(c) {
  const t = performance.now() / 1000;
  c.save(); c.setLineDash([4, 4]); c.lineDashOffset = -t * 14; c.lineWidth = 1.2; c.strokeStyle = TEAM_CSS[myTeam()];
  for (const g of stratGroups) {
    if (g.done) continue;
    for (const m of g.members) {
      if (m.done || !m.v.alive || m.v.order !== g) continue;
      const pts = orderLine(g, m); c.beginPath();
      pts.forEach((p, i) => { const [x, y] = mmP(p.x, p.z); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke();
    }
  }
  c.restore();
}
function drawStrat(c) {
  drawOrderRoutes(c);
  for (const id of stratSel) {
    const v = vehicles.get(id); if (!v || !orderable(v)) { stratSel.delete(id); continue; }
    const p = project(_v1.copy(v.pos).setY(v.pos.y + (v.type === 'ship' ? 14 : 4))); if (!p) continue;
    c.strokeStyle = '#ffb03a'; c.lineWidth = 2.5; c.setLineDash([5, 4]); c.beginPath(); c.arc(p[0], p[1], 24, 0, TAU); c.stroke(); c.setLineDash([]);
  }
  // groups on the move: the line to where they're going
  for (const g of stratGroups) {
    const e = g.pts[g.pts.length - 1], pe = project(_v1.set(e.x, Math.max(0, H(e.x, e.z)) + 2, e.z));
    if (pe) { c.strokeStyle = 'rgba(255,176,58,.85)'; c.lineWidth = 2; c.beginPath(); c.arc(pe[0], pe[1], 9, 0, TAU); c.moveTo(pe[0] - 14, pe[1]); c.lineTo(pe[0] + 14, pe[1]); c.moveTo(pe[0], pe[1] - 14); c.lineTo(pe[0], pe[1] + 14); c.stroke(); }
  }
  if (!stratSel.size || cmdHover) return;
  const gp = groundUnderMouse(); if (!gp) return;
  const sel = [...stratSel].map(id => vehicles.get(id)).filter(Boolean);
  const ships = sel.some(v => v.type === 'ship'), land = sel.some(v => v.type !== 'ship'), water = H(gp.x, gp.z) < -4;
  const ok = (water && ships) || (!water && land);
  // preview of the formation, facing from the group to the point
  const cx = sel.reduce((a, v) => a + v.pos.x, 0) / sel.length, cz = sel.reduce((a, v) => a + v.pos.z, 0) / sel.length;
  const dl = Math.hypot(gp.x - cx, gp.z - cz) || 1, dx = (gp.x - cx) / dl, dz = (gp.z - cz) / dl;
  const grp = sel.filter(v => (v.type === 'ship') === water);
  if (grp.length) {
    const W = Math.max(...grp.map(v => foot(v)[0])) + (water ? 12 : 1.5), Ln = Math.max(...grp.map(v => foot(v)[1])) + (water ? 14 : 2);
    c.fillStyle = 'rgba(255,176,58,.55)';
    for (const s of formationSlots(grp.length, W, Ln)) {
      const x = gp.x - dx * s.back - dz * s.side, z = gp.z - dz * s.back + dx * s.side, p = project(_v1.set(x, Math.max(0, H(x, z)) + 1, z));
      if (p) { c.beginPath(); c.arc(p[0], p[1], 4, 0, TAU); c.fill(); }
    }
  }
  const p = [mouseX, mouseY], col = ok ? '#ffb03a' : '#ff5a46', tt = performance.now() / 1000;
  c.strokeStyle = col; c.lineWidth = 2;
  c.beginPath(); c.arc(p[0], p[1], 15 + Math.sin(tt * 6) * 2, 0, TAU); c.stroke();
  c.beginPath(); c.moveTo(p[0] - 26, p[1]); c.lineTo(p[0] - 8, p[1]); c.moveTo(p[0] + 8, p[1]); c.lineTo(p[0] + 26, p[1]); c.moveTo(p[0], p[1] - 26); c.lineTo(p[0], p[1] - 8); c.moveTo(p[0], p[1] + 8); c.lineTo(p[0], p[1] + 26); c.stroke();
  c.font = '700 11px Unbounded'; c.fillStyle = col; c.textAlign = 'left';
  c.fillText(ok ? stratSel.size + ' ед. · клик — сюда строем' : water ? 'вода' : 'суша', p[0] + 20, p[1] - 18);
}
function setStrat(on) {
  stratOn = on; if (!on) stratSel.clear();
  $('stratBtn').classList.toggle('on', on); $('stratBtn').textContent = on ? 'СТРАТЕГИЯ: ВКЛ' : 'СТРАТЕГИЯ';
  renderCmdList();
}
$('stratBtn').onclick = () => setStrat(!stratOn);

// ═══════════ COMMANDER VIEW ═══════════
const cmd = { x: -1200, z: 60, h: 520, tx: -1200, tz: 60, th: 520 };
let cmdDrag = null, cmdHover = null, camTrans = 0, camTransAt = 0, mouseX = 0, mouseY = 0;
const _camFrom = new THREE.Vector3(), _camFromQ = new THREE.Quaternion();
function cmdCenterOn(x, z, h) { cmd.tx = x; cmd.tz = z; if (h) cmd.th = h; }
function cmdMouseMove(e) {
  mouseX = e.clientX; mouseY = e.clientY;
  if (cmdDrag) {
    const k = cmd.h / innerHeight * 1.6;
    cmd.tx -= (e.clientX - cmdDrag.x) * k; cmd.tz -= (e.clientY - cmdDrag.y) * k;
    cmdDrag = { x: e.clientX, y: e.clientY };
  }
}
function cmdMouseDown(e) {
  if (e.button === 2) { cmdDrag = { x: e.clientX, y: e.clientY }; return; }
  if (e.button !== 0) return;
  if (cmdHover) { if (e.ctrlKey || e.metaKey || stratOn) stratClickVehicle(cmdHover, e.ctrlKey || e.metaKey); else requestEnter(cmdHover.vid); return; }
  if (stratSel.size) { const gp = groundUnderMouse(); if (gp) issueOrder(gp); }
}
function cmdWheel(e) { cmd.th = Math.max(180, Math.min(1500, cmd.th * (e.deltaY > 0 ? 1.15 : 0.87))); }
function updateCmd(dt) {
  const s = cmd.h * 1.1 * dt;
  if (!chatOpen) {
    if (keys.KeyW || keys.ArrowUp) cmd.tz -= s;
    if (keys.KeyS || keys.ArrowDown) cmd.tz += s;
    if (keys.KeyA || keys.ArrowLeft) cmd.tx -= s;
    if (keys.KeyD || keys.ArrowRight) cmd.tx += s;
  }
  cmd.tx = Math.max(-MAP_X, Math.min(MAP_X, cmd.tx)); cmd.tz = Math.max(-MAP_Z, Math.min(MAP_Z + 200, cmd.tz));
  const k = 1 - Math.exp(-dt * 6);
  cmd.x += (cmd.tx - cmd.x) * k; cmd.z += (cmd.tz - cmd.z) * k; cmd.h += (cmd.th - cmd.h) * k;
  const gy = Math.max(0, H(cmd.x, cmd.z));
  _v1.set(cmd.x, gy + cmd.h, cmd.z + cmd.h * 0.62);
  camera.fov = 50;
  camera.updateProjectionMatrix();
  if (camTrans > 0) {   // smooth hand-over from the last vehicle camera
    camTrans = Math.max(0, 1 - (performance.now() - camTransAt) / 650);
    const t = 1 - camTrans * camTrans;
    camera.position.lerpVectors(_camFrom, _v1, t);
    _v2.set(cmd.x, gy, cmd.z);
    const q = _q.copy(camera.quaternion);
    camera.lookAt(_v2); const qt = camera.quaternion.clone();
    camera.quaternion.copy(_camFromQ).slerp(qt, t);
  } else { camera.position.copy(_v1); camera.lookAt(cmd.x, gy, cmd.z); }
  setShadowSize(Math.min(600, cmd.h * 0.9));
  placeSun(cmd.x, gy, cmd.z);
  // hover: own vehicle closest to the cursor
  cmdHover = null;
  let best = 46;
  if (room) for (const v of vehicles.values()) {
    if (!v.alive || !v.vis.g.visible || v.team !== myTeam()) continue;
    const p = project(_v3.copy(v.pos).setY(v.pos.y + 2));
    if (!p) continue;
    const d = Math.hypot(p[0] - mouseX, p[1] - mouseY);
    if (d < best) { best = d; cmdHover = v; }
  }
  const tip = $('cmdtip');
  if (cmdHover && !$('pause').classList.contains('on')) {
    tip.style.display = 'block'; tip.style.left = mouseX + 'px'; tip.style.top = mouseY + 'px';
    tip.textContent = vName(cmdHover) + ' · ' + (cmdHover.driver ? (cmdHover.driver === myId ? 'вы' : 'занят: ' + nameOf(cmdHover.driver)) : stratOn ? 'клик — выбрать для приказа' : 'свободен — клик, чтобы сесть · Ctrl+клик — выбрать') + ' · ' + cmdHover.hp + '/' + cmdHover.max;
    canvas.style.cursor = seatFree(cmdHover) ? 'pointer' : 'not-allowed';
  } else { tip.style.display = 'none'; canvas.style.cursor = cmdDrag ? 'grabbing' : 'default'; }
}
const myTeam = () => { const p = me(); return p ? p.team : 0; };
const typeName = v => v.skin === 'kv2' ? 'КВ-2' : v.skin === 'uav' ? 'БПЛА' : v.skin === 'heli' ? 'AH-64 Апач' : v.skin === 'l9' ? 'Li L9' : v.skin === 'harley' ? 'Харлей' : v.skin === 'b2' ? 'B-2 Spirit' : TYPE_NAME[v.type];
const vName = v => v.skin === 'kv2' ? 'КВ-2 №' + v.n : v.skin === 'uav' ? 'БПЛА-' + v.n : v.skin === 'heli' ? 'Апач ' + v.n : v.skin === 'l9' ? 'Li L9' : v.skin === 'harley' ? 'Харлей' : v.skin === 'b2' ? 'B-2 Spirit' : TYPE_NAME[v.type] + ' ' + v.n;
// can I get in? (a motorcycle also has the gunner's seat in its sidecar)
const seatFree = v => !v.driver || v.driver === myId || (v.type === 'moto' && v.skin !== 'harley' && (!v.gunner || v.gunner === myId));
function requestEnter(vid) {
  const v = vehicles.get(vid);
  if (!v || !v.alive) return;
  if (!seatFree(v)) { logMsg('Эта техника занята'); audio.tone(220, 0.1, 0.05); return; }
  socket.emit('enter', vid, r => {
    if (!r || !r.ok) { logMsg(r && r.err ? r.err : 'Не удалось сесть'); return; }
    takeControl(v, r.seat || 0);
  });
}
function takeControl(v, seat) {
  _camFrom.copy(camera.position); _camFromQ.copy(camera.quaternion);
  mySeat = seat ? 1 : 0;
  myVid = v.vid; mode = 'drive'; v.crashSent = false;
  v.order = null; stratSel.delete(v.vid);
  if (mySeat) v.gunner = myId; else { v.driver = myId; v.auto = null; v.ai = null; if (v.gunner === myId) v.gunner = null; v.tpos.copy(v.pos); }
  if (v.type === 'ship') v.tel = 1;
  if (v.type === 'plane') v.thr = 0;
  resetWeaponsFor(v.type);
  camYaw = v.h; camPitch = v.type === 'plane' ? -0.08 : -0.12; camDist = CAM[v.type][2];
  camTrans = 1; camTransAt = performance.now(); sniper = false;
  document.body.classList.remove('cmdv');
  $('cmdtip').style.display = 'none'; canvas.style.cursor = '';
  centerMsg(vName(v).toUpperCase() + (mySeat ? ' · СТРЕЛОК' : ''), mySeat ? 'Мышь — прицел · клик — огонь · колесо вниз — выйти' : isUav(v) ? 'W — тяга · летит за мышью · V — камера · P — автопатруль · H — на базу · X — отдать автопилоту' : v.skin === 'l9' ? 'WASD — ехать · мышь и клик — пулемёт · P — автопилот (точка на карте)' : v.skin === 'harley' ? 'WASD — ехать · мышь — прицел · клик — дробовик (после выстрела — прокрутка)' : v.type === 'moto' ? 'WASD — ехать · мышь и клик — пулемёт · второй игрок может сесть стрелком' : v.skin === 'heli' ? 'Мышь — нос и прицел · W — тяга · S — тормоз · A/D — вбок · E — вверх · R — вниз · клик — пушка · Пробел — Hydra · ПКМ/Q — Hellfire' : v.skin === 'b2' ? 'W — тяга · разгон и мышь вверх · клик / B — серия из 16 бомб · ПВО его не видит' : v.type === 'plane' && MAP_ID === 'mars' ? 'W — тяга: вертикальный взлёт · летит за мышью · тяга 0 — плавная посадка' : v.type === 'plane' ? 'W — тяга · разгон и мышь вверх' : v.type === 'gunner' ? 'Мышь — прицел · клик — огонь · колесо вниз — выйти' : v.type === 'icbm' ? 'WASD — ехать · остановитесь и ПКМ — наведение ракеты' : v.type === 'drone' ? 'W — взлёт · летит за мышью · взрывается при ударе' : v.type === 'soldier' ? 'WASD — идти · Shift — бег · клик — огонь · ПКМ — прицел · R — перезарядка' : 'Колесо вниз — наверх, к выбору техники', 1500);
  lockPointer();
}
function leaveVehicle(force) {
  const v = myVehicle();
  if (isUav(v) && v.alive) { socket.emit('exit'); goCommander(v); uavOrder(v, v.air ? 'patrol' : null); return; }
  if (v && (v.type === 'plane' || v.type === 'drone') && v.air && v.alive) { if (!force) return; crashMine(v, 'abandon'); }
  if (v) v.tmode = false;
  socket.emit('exit');
  goCommander(v);
}
function goCommander(v) {
  _camFrom.copy(camera.position); _camFromQ.copy(camera.quaternion);
  if (v) { if (mySeat) { if (v.gunner === myId) v.gunner = null; } else v.driver = null; cmdCenterOn(v.pos.x, v.pos.z + 40, 360); cmd.x = cmd.tx; cmd.z = cmd.tz; cmd.h = 360; camTrans = 1; camTransAt = performance.now(); }
  myVid = null; mySeat = 0; mode = 'cmd'; sniper = false;
  audio.engineOff();
  document.body.classList.add('cmdv');
  mouseFire = mouseAlt = false;
  quietUnlock = true;
  if (document.pointerLockElement) document.exitPointerLock(); else quietUnlock = false;
  renderCmdList();
}
let cmdListT = 0;
function renderCmdList() {
  if (!room) return;
  const team = myTeam();
  const rows = room.vehicles.filter(d => d.team === team).map(d => {
    const v = vehicles.get(d.vid);
    const vv = vehicles.get(d.vid);
    const st = !d.alive ? 'уничтожен' : d.spent ? 'ракет нет · вне игры' : vv && isUav(vv) && vv.order && vv.order.uav ? (vv.order.mode === 'home' ? 'возвращается на базу' : 'патрулирует') + (d.auto && d.auto !== myId ? ' · ' + nameOf(d.auto) : '') : vv && vv.order ? 'приказ: движение строем' : d.auto ? 'автопилот' + (d.auto === myId ? '' : ' · ' + nameOf(d.auto)) : d.driver ? (d.driver === myId ? 'вы' : nameOf(d.driver)) : 'свободен';
    const off = !d.alive || !seatFree(d);
    const ub = d.skin === 'uav' && d.alive ? `<span class="ub"><button data-u="patrol" title="Взлететь и патрулировать над картой">ПАТРУЛЬ</button><button data-u="home" title="Вернуться и сесть на базе">НА БАЗУ</button><button data-u="view" title="Вид с камеры БПЛА">V</button></span>` : '';
    return `<div class="vr ${off ? 'off' : ''} ${d.driver === myId ? 'mine' : ''} ${stratSel.has(d.vid) ? 'sel' : ''}" data-v="${d.vid}"><span class="ic">${d.skin === 'uav' ? '⌖' : TYPE_ICON[d.type]}</span><span class="nm">${vName(d)}<br><span class="st">${st}</span>${ub}</span><span class="hb"><i style="width:${Math.round(d.hp / d.max * 100)}%"></i></span></div>`;
  }).join('');
  $('cmdlist').innerHTML = rows;
  $('cmdlist').querySelectorAll('.vr').forEach(el => {
    el.onclick = e => {
      const v = vehicles.get(el.dataset.v), ub = e.target.closest && e.target.closest('[data-u]');
      if (ub && v) { e.stopPropagation(); const a = ub.dataset.u; if (a === 'view') toggleUavView(v); else uavOrder(v, a); return; }
      if ((e.ctrlKey || e.metaKey || stratOn) && v) stratClickVehicle(v, e.ctrlKey || e.metaKey); else requestEnter(el.dataset.v);
    };
    el.onmouseenter = () => { const v = vehicles.get(el.dataset.v); if (v && v.alive) cmdCenterOn(v.pos.x, v.pos.z + 40); };
  });
}

// ═══════════ UAV ═══════════
// The reconnaissance UAV: on an order it taxis to the runway, takes off and patrols over the map high up
// (ПВО doesn't see it; an aircraft's radar does, and its rockets can bring it down), or comes back, lands and
// taxis to its place. Any player of the side can order it, or take it over and fly it by hand. V opens its camera:
// greyscale, enemy machines glowing white, no names or health bars, the view drifting slowly as it flies.
const UAV = { TAKEOFF: 36, CRUISE: 52, ALT: 1250, CLEAR: 260, RX: 1150, RZ: 520, Z0: -100 };
const uavOps = new Map();
function uavRunway(team) {
  const inward = team ? -1 : 1;                                  // towards the middle of the map
  return { z: rwyZ(team), inward, farX: -inward * (RWY.x1 - 25), innerX: -inward * (RWY.x0 + 40), upH: Math.atan2(inward, 0), downH: Math.atan2(-inward, 0) };
}
function uavOrder(v, mode) {
  if (!mode || !v || !v.alive || v.dead || v.team !== myTeam()) return;
  if (v.driver && v.driver !== myId) { logMsg(vName(v) + ' ведёт ' + nameOf(v.driver)); return; }
  socket.emit('order', [v.vid]);
  v.auto = myId; v.driver = null; v.ai = null;
  const op = { uav: true, v, mode, phase: v.air ? 'fly' : mode === 'home' ? 'taxiHome' : 'taxi', sendT: 0 };
  v.order = op; uavOps.set(v.vid, op);
  logMsg(vName(v) + ': ' + (mode === 'home' ? 'возврат на базу и посадка' : v.air ? 'патрулирование над картой' : 'взлёт и патрулирование'));
  audio.tone(880, 0.06, 0.05);
  renderCmdList();
}
// one step of flight towards a point at a height and speed: gentle banked turns, a steady climb or descent
function uavFlyTo(v, tx, tz, wantY, spd, dt, maxVy = 10) {
  const dh = wrap(Math.atan2(tx - v.pos.x, tz - v.pos.z) - v.h);
  const yawRate = Math.max(-0.3, Math.min(0.3, dh * 0.9));
  v.h = wrap(v.h + yawRate * dt);
  v.r += (Math.max(-0.55, Math.min(0.55, -yawRate * 2)) - v.r) * (1 - Math.exp(-3 * dt));
  v.speed += (spd - v.speed) * Math.min(1, 0.5 * dt);
  const vy = Math.max(-8, Math.min(maxVy, (wantY - v.pos.y) * 0.3));
  v.p += (Math.atan2(vy, Math.max(20, v.speed)) - v.p) * Math.min(1, 2 * dt);
  v.pos.addScaledVector(fwd(v.h, v.p, _v1), v.speed * dt);
  if (v.air) v.pos.y = Math.max(v.pos.y, Math.max(0, H(v.pos.x, v.pos.z)) + 4);
}
// on the ground: rolls along at a walking pace towards a point, turning on the spot first
function uavTaxi(v, tx, tz, spd, dt) {
  const dx = tx - v.pos.x, dz = tz - v.pos.z, d = Math.hypot(dx, dz), dh = wrap(Math.atan2(dx, dz) - v.h);
  v.h = wrap(v.h + Math.max(-1.1 * dt, Math.min(1.1 * dt, dh)));
  v.speed = Math.abs(dh) > 0.5 ? 0 : Math.min(spd, d);
  v.pos.x += Math.sin(v.h) * v.speed * dt; v.pos.z += Math.cos(v.h) * v.speed * dt;
  v.pos.y = Math.max(H(v.pos.x, v.pos.z), 0) + 1.9; v.p = 0; v.r = 0;
  return d;
}
function uavStep(v, op, dt) {
  const R = uavRunway(v.team), gy = Math.max(0, H(v.pos.x, v.pos.z));
  if (op.phase === 'fly' && op.mode === 'home') op.phase = 'approach';
  switch (op.phase) {
    case 'taxi': {                                               // out of the shelter, along its arm onto the runway, to the far end
      const sh = uavShelter(v.team), wp = [[sh.x, R.z], [R.farX, R.z]], i = op.wi || 0;
      if (uavTaxi(v, wp[i][0], wp[i][1], 8, dt) < 3) { op.wi = i + 1; if (op.wi >= wp.length) { op.wi = 0; op.phase = 'align'; } }
      op.thr = 0.25; break;
    }
    case 'align': { const dh = wrap(R.upH - v.h); v.h = wrap(v.h + Math.max(-0.9 * dt, Math.min(0.9 * dt, dh))); v.speed = 0; if (Math.abs(dh) < 0.02) { v.h = R.upH; op.phase = 'roll'; } op.thr = 0.3; break; }
    case 'roll': {
      v.speed += 5 * dt; v.h = R.upH;
      v.pos.x += Math.sin(v.h) * v.speed * dt; v.pos.z += (R.z - v.pos.z) * Math.min(1, dt);
      v.pos.y = gy + 1.9; v.p = v.speed > UAV.TAKEOFF * 0.8 ? 0.06 : 0; op.thr = 1;
      if (v.speed >= UAV.TAKEOFF) { v.air = true; v.p = 0.12; op.phase = 'fly'; }
      break;
    }
    case 'fly': {
      // round the map on a wide oval, high above everything
      const a = Math.atan2((v.pos.z - UAV.Z0) / UAV.RZ, v.pos.x / UAV.RX) + 0.2;
      const tx = Math.cos(a) * UAV.RX, tz = UAV.Z0 + Math.sin(a) * UAV.RZ;
      let top = gy; for (let s = 100; s <= 600; s += 100) top = Math.max(top, H(v.pos.x + Math.sin(v.h) * s, v.pos.z + Math.cos(v.h) * s));
      uavFlyTo(v, tx, tz, Math.max(UAV.ALT, top + UAV.CLEAR), UAV.CRUISE, dt, v.pos.y < top + 150 ? 30 : 15); op.thr = 0.6;
      break;
    }
    case 'approach': {
      // out over the middle of the map, lined up with the runway, 170 m up
      // (still high: it circles down round that point first)
      const ax = R.innerX + R.inward * 1500, ay = Math.max(0, H(ax, R.z)) + 170, near = Math.hypot(ax - v.pos.x, R.z - v.pos.z);
      if (v.pos.y - ay > 60 && near < 900) {
        const a = Math.atan2(v.pos.z - R.z, v.pos.x - ax) + 0.35;
        uavFlyTo(v, ax + Math.cos(a) * 600, R.z + Math.sin(a) * 600, ay, UAV.CRUISE, dt);
      } else uavFlyTo(v, ax, R.z, ay, UAV.CRUISE, dt);
      op.thr = 0.45;
      if (near < 170 && v.pos.y - ay < 60) op.phase = 'final';
      break;
    }
    case 'final': {
      // down the glide slope (about 6°) to the runway's near end, then along it
      // (aimed a little below the runway, so it really settles onto it)
      const d = (v.pos.x - R.innerX) * R.inward, ty = Math.max(0, H(R.innerX, R.z)) - 2 + Math.max(0, d) * 0.1;
      uavFlyTo(v, v.pos.x - R.inward * 260, R.z, ty, d > 300 ? 42 : 36, dt); op.thr = 0.25;
      if (v.pos.y <= gy + 3 && d < 120) { v.air = false; v.pos.y = gy + 1.9; v.p = 0; v.r = 0; v.h = R.downH; op.phase = 'rollout'; }
      else if (d < -350) op.phase = 'approach';                 // missed the runway: round again
      break;
    }
    case 'rollout': {
      v.speed = Math.max(7, v.speed - 6 * dt); v.h = R.downH;
      v.pos.x += Math.sin(v.h) * v.speed * dt; v.pos.z += (R.z - v.pos.z) * Math.min(1, dt); v.pos.y = gy + 1.9; op.thr = 0.1;
      if (v.speed <= 7.01) op.phase = 'taxiHome';
      break;
    }
    case 'taxiHome': {
      const d0 = room && room.vehicles.find(x => x.vid === v.vid), sp = d0 && d0.spawn;
      if (!sp) { op.phase = 'done'; break; }
      op.thr = 0.2;
      // back along the runway to its arm, down the arm into the shelter (from the ground it goes straight there)
      const wp = Math.abs(v.pos.z - R.z) < 40 ? [[sp.x, R.z], [sp.x, sp.z]] : [[sp.x, sp.z]], i = Math.min(op.wi || 0, wp.length - 1);
      if (uavTaxi(v, wp[i][0], wp[i][1], 7, dt) < 1.5) { op.wi = i + 1; if (op.wi >= wp.length) { op.wi = 0; op.phase = 'park'; } }
      break;
    }
    case 'park': {
      const d0 = room && room.vehicles.find(x => x.vid === v.vid), yaw = d0 && d0.spawn ? d0.spawn.yaw : v.h, dh = wrap(yaw - v.h);
      v.h = wrap(v.h + Math.max(-0.9 * dt, Math.min(0.9 * dt, dh))); v.speed = 0; op.thr = 0;
      if (Math.abs(dh) < 0.02) op.phase = 'done';
      break;
    }
  }
  if (op.phase === 'done') {
    v.speed = 0; v.thr = 0; v.f1 = 0; v.f2 = 0; v.order = null; v.auto = null; uavOps.delete(v.vid);
    socket.emit('ast', v.vid, stateOf(v)); socket.emit('unorder', v.vid); v.tpos.copy(v.pos); v.th = v.h;
    logMsg(vName(v) + ' на стоянке'); renderCmdList();
  }
}
function updateUavOps(dt) {
  for (const v of vehicles.values()) {
    if (!isUav(v) || v.auto !== myId || uavOps.has(v.vid) || !v.alive || v.dead || v.vid === myVid || v.driver) continue;
    const mode = v.air ? 'patrol' : 'home';                  // mine, but nobody flying it: carry on (in the air) or put it away
    const op = { uav: true, v, mode, phase: v.air ? 'fly' : 'taxiHome', sendT: 0, reT: 0 };
    v.order = op; uavOps.set(v.vid, op);
  }
  for (const [vid, op] of uavOps) {
    const v = op.v;
    if (v.order !== op && v.order == null && v.auto !== null && v.auto !== myId) { uavOps.delete(vid); continue; }
    if (!v.alive || v.dead || v.vid === myVid || v.driver || (v.auto && v.auto !== myId)) { uavOps.delete(vid); if (v.order === op) v.order = null; continue; }
    if (v.order !== op) v.order = op;
    if (v.auto !== myId) { v.auto = myId; op.reT = (op.reT || 0) - dt; if (op.reT <= 0) { op.reT = 1; socket.emit('order', [v.vid]); } }
    uavStep(v, op, dt);
    if (!uavOps.has(vid)) continue;
    v.thr = op.thr || 0; v.f1 = v.air ? 1 : 0; v.f2 = v.thr; v.aimYaw = v.h; v.aimPitch = v.p;
    op.sendT -= dt; if (op.sendT <= 0) { op.sendT = 0.08; socket.emit('ast', v.vid, stateOf(v)); }
  }
}
// ── the camera (V)
let uavCam = null, uavNeg = false;          // uavNeg: the negative (black-hot) picture
const UAV_HOT = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
const uavHotMeshes = new Set();
{ const st = document.createElement('style');
  st.textContent = `body.uavv #gl{filter:grayscale(1) contrast(1.35) brightness(1.04)}body.uavv.neg #gl{filter:grayscale(1) invert(1) contrast(1.35) brightness(1.04)}body.uavv #ui>*:not(#log),body.uavv #mute{visibility:hidden!important}
  .vr .ub{display:flex;gap:4px;margin-top:5px}.vr .ub button{font:800 8px Unbounded,system-ui;letter-spacing:.06em;padding:4px 7px;border-radius:5px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:#e8eef0;cursor:pointer}
  .vr .ub button:hover{background:rgba(255,255,255,.2)}`;
  document.head.appendChild(st); }
function uavHot(on) {
  if (!on) { for (const m of uavHotMeshes) if (m.userData._om) { m.material = m.userData._om; delete m.userData._om; } uavHotMeshes.clear(); return; }
  const team = myTeam();
  for (const e of vehicles.values()) {
    const hot = e.team !== team && e.alive && !e.dead;
    e.vis.g.traverse(o => {
      if (!o.isMesh) return;
      if (hot && !o.userData._om) { o.userData._om = o.material; o.material = UAV_HOT; uavHotMeshes.add(o); }
      else if (!hot && o.userData._om) { o.material = o.userData._om; delete o.userData._om; uavHotMeshes.delete(o); }
    });
  }
}
function toggleUavView(u) {
  if (uavCam && (!u || u.vid === uavCam.vid)) {
    const c = uavCam; uavCam = null; uavHot(false); document.body.classList.remove('uavv', 'neg');
    { const o = vehicles.get(c.vid); if (o && o.vis && o.alive) o.vis.g.visible = true; }
    if (world) for (const o of world.clouds) o.visible = true;
    camera.fov = c.fov0; camera.updateProjectionMatrix(); scene.fog.near = c.fogN; scene.fog.far = c.fogF;
    return;
  }
  u = u || [...vehicles.values()].find(o => isUav(o) && o.team === myTeam() && o.alive && !o.dead && o.air) || [...vehicles.values()].find(o => isUav(o) && o.team === myTeam() && o.alive && !o.dead);
  if (!u) { logMsg('БПЛА нет'); return; }
  // on the ground: the camera opens anyway (you watch it roll out and climb); with no order yet, V also sends it up
  if (!u.air && !(u.order && u.order.uav) && !u.driver) uavOrder(u, 'patrol');
  if (uavCam) toggleUavView();
  uavCam = { vid: u.vid, t: 0, ox: 0, oy: 0, drag: false, fov: 30, fov0: camera.fov, fogN: scene.fog.near, fogF: scene.fog.far, look: new THREE.Vector3() };
  document.body.classList.add('uavv'); document.body.classList.toggle('neg', uavNeg); audio.tone(660, 0.05, 0.04);
}
addEventListener('wheel', e => { if (!uavCam) return; uavCam.fov = Math.max(8, Math.min(60, uavCam.fov * (e.deltaY > 0 ? 1.12 : 0.89))); e.stopImmediatePropagation(); e.preventDefault(); }, { capture: true, passive: false });
function updateUavCam(dt) {
  const u = vehicles.get(uavCam.vid);
  const parked = u && !u.air && !(u.order && u.order.uav) && !u.driver;
  if (!u || !u.alive || u.dead || parked) { toggleUavView(); centerMsg('СВЯЗЬ С БПЛА ПОТЕРЯНА', u && u.alive ? 'Он сел' : 'Его сбили', 1800, '#ffb03a'); return; }
  uavCam.t += dt;
  for (const o of world.clouds) o.visible = false;                // the sensor looks through the cloud
  // the gimbal looks ahead and down, sweeping slowly from side to side; low down (rolling out, climbing) it looks
  // ahead along the nose, and eases into the downward sweep as the UAV gains height
  const alt = u.pos.y - Math.max(0, H(u.pos.x, u.pos.z)), k = Math.min(1, Math.max(0, (alt - 2) / 220));
  if (!uavCam.drag) { const f = Math.exp(-4 * dt); uavCam.ox *= f; uavCam.oy *= f; }
  const piloting = u.driver === myId && u.vid === myVid;
  let tr = uavTrack && uavTrack.uav === u.vid ? vehicles.get(uavTrack.vid) : null;
  if (uavTrack && uavTrack.uav === u.vid && (!tr || !tr.alive || tr.dead)) { uavTrack = null; tr = null; }
  // flying it yourself: the camera looks where your mouse steers; on autopilot: the slow sweep. Right mouse adds a look-around
  let yaw, pitch;
  if (tr) {                                                       // locked on: the gimbal keeps it in the middle
    const dx = tr.pos.x - u.pos.x, dz = tr.pos.z - u.pos.z, dy = tr.pos.y + 1 - (u.pos.y - 2);
    yaw = Math.atan2(dx, dz) + uavCam.ox; pitch = Math.max(-1.55, Math.min(0.35, Math.atan2(dy, Math.hypot(dx, dz)) + uavCam.oy));
  } else {
    yaw = (piloting ? camYaw : u.h + Math.sin(uavCam.t * 0.09) * 0.55 * k) + uavCam.ox;
    pitch = Math.max(-1.45, Math.min(0.35, (piloting ? Math.max(-1.2, Math.min(0.25, camPitch)) : -0.1 + (-0.85 + Math.sin(uavCam.t * 0.05 + 1) * 0.12) * k) + uavCam.oy));
  }
  u.vis.g.visible = false;                                         // the sensor doesn't see its own airframe
  camera.position.copy(u.pos).addScaledVector(fwd(u.h, 0, _v1), 1.5 * (1 - k)); camera.position.y -= 0.9 + 1.3 * k;
  const dir = fwd(yaw, pitch, _v2);
  camera.lookAt(_v3.copy(camera.position).add(dir)); camera.updateMatrixWorld();
  camera.fov = uavCam.fov; camera.updateProjectionMatrix();
  scene.fog.near = 2500; scene.fog.far = 7000;
  const t = (camera.position.y - Math.max(0, H(u.pos.x, u.pos.z))) / Math.max(0.2, -dir.y);
  uavCam.look.copy(camera.position).addScaledVector(dir, t);
  setShadowSize(Math.min(900, t * uavCam.fov / 40)); placeSun(uavCam.look.x, Math.max(0, H(uavCam.look.x, uavCam.look.z)), uavCam.look.z);
  uavHot(true);
}
// the camera's on-screen display: thin grey lines and numbers, like a real drone feed
const uavBoxes = [];                                              // last frame's boxes in the feed (screen fractions), for T + click
let uavTrack = null, uavTKey = null;                              // uavTrack: { uav, vid } — the camera follows that machine
function uavRad(o) {
  if (o.vis.rad == null) { const b = new THREE.Box3().setFromObject(o.vis.g); o.vis.rad = b.isEmpty() ? 3 : Math.max(1, b.getSize(_v1).length() / 2 * 0.8); }
  return o.vis.rad;
}
function drawUavBoxes(c, w, h, u) {
  uavBoxes.length = 0;
  const team = myTeam(), right = _v2.setFromMatrixColumn(camera.matrixWorld, 0), up = _v3.setFromMatrixColumn(camera.matrixWorld, 1);
  c.save(); c.lineWidth = 1;
  for (const o of vehicles.values()) {
    if (o === u || !o.alive || o.dead || !o.vis.g.visible || (o.team !== team && !o.seen)) continue;
    const p = _v4.copy(o.pos).project(camera); if (p.z > 1 || p.z < -1 || Math.abs(p.x) > 1.2 || Math.abs(p.y) > 1.2) continue;
    // only what the camera can really see: a mountain, a building or a hangar in between hides it (checked a few times a second)
    const now = performance.now();
    if (!(o.uavLosT > now)) {
      const tx = o.pos.x, ty = o.pos.y + 1.2, tz = o.pos.z, cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
      const dist = Math.hypot(tx - cx, ty - cy, tz - cz), dd = [(tx - cx) / dist, (ty - cy) / dist, (tz - cz) / dist];
      const hit = castRay([cx, cy, cz], dd, dist, null, { noVeh: true, noWater: true, step: 4 });
      o.uavLos = !hit || hit.t > dist - 6; o.uavLosT = now + 200 + Math.random() * 100;
    }
    if (!o.uavLos) continue;
    const r = uavRad(o), q = _v5.copy(o.pos).addScaledVector(right, r).addScaledVector(up, r).project(camera);
    const x = (p.x + 1) / 2 * w, y = (1 - p.y) / 2 * h, hx = Math.max(4, Math.abs(q.x - p.x) / 2 * w), hy = Math.max(4, Math.abs(q.y - p.y) / 2 * h);
    c.strokeStyle = o.team === team ? 'rgba(70,230,110,.95)' : 'rgba(255,55,55,.95)';
    c.strokeRect(Math.round(x - hx) + 0.5, Math.round(y - hy) + 0.5, Math.round(hx * 2), Math.round(hy * 2));
    if (o.team !== team) uavBoxes.push({ vid: o.vid, x: x / w, y: y / h, hx: (hx + 6) / w, hy: (hy + 6) / h });
  }
  c.restore();
}
// T held + click on an enemy box: the camera locks on it; T tapped again (without a click): it lets go
function uavPick(fx, fy) {
  let best = null, bd = 0.06;
  for (const b of uavBoxes) { const inside = Math.abs(fx - b.x) <= b.hx && Math.abs(fy - b.y) <= b.hy, d = inside ? 0 : Math.hypot(fx - b.x, fy - b.y); if (d < bd) { bd = d; best = b; } }
  if (!best || !uavCam) return false;
  uavTrack = { uav: uavCam.vid, vid: best.vid }; audio.tone(990, 0.06, 0.05); return true;
}
function drawUavOsd(c, w, h) {
  const u = uavCam && vehicles.get(uavCam.vid); if (!u) return;
  drawUavBoxes(c, w, h, u);
  c.save(); c.strokeStyle = 'rgba(235,235,235,.85)'; c.fillStyle = 'rgba(235,235,235,.9)'; c.lineWidth = 1.5;
  const cx = w / 2, cy = h / 2, m = 46, L = 34;
  for (const [x, y, sx, sy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) { c.beginPath(); c.moveTo(x, y + sy * L); c.lineTo(x, y); c.lineTo(x + sx * L, y); c.stroke(); }
  c.beginPath(); c.moveTo(cx - 40, cy); c.lineTo(cx - 10, cy); c.moveTo(cx + 10, cy); c.lineTo(cx + 40, cy); c.moveTo(cx, cy - 40); c.lineTo(cx, cy - 10); c.moveTo(cx, cy + 10); c.lineTo(cx, cy + 40); c.stroke();
  c.strokeRect(cx - 70, cy - 52, 140, 104);
  const gy = Math.max(0, H(u.pos.x, u.pos.z)), hdg = ((u.h * 180 / Math.PI) % 360 + 360) % 360;
  const op = u.order && u.order.uav ? u.order : null, mode = u.driver ? 'РУЧНОЕ' : op ? (op.mode === 'home' ? 'ВОЗВРАТ' : 'ПАТРУЛЬ') : 'АВТО';
  const T = new Date(), pad = n => String(n).padStart(2, '0');
  c.font = '600 13px ui-monospace,Menlo,Consolas,monospace'; c.textAlign = 'left';
  c.fillText(vName(u) + '  ' + mode, m + 8, m + 52);
  c.fillText('ВЫС ' + Math.round(u.pos.y - gy) + ' М   СКР ' + Math.round(u.speed * 3.6) + ' КМ/Ч   КУРС ' + pad(Math.round(hdg)).padStart(3, '0') + '°', m + 8, m + 72);
  c.textAlign = 'right';
  c.fillText(pad(T.getHours()) + ':' + pad(T.getMinutes()) + ':' + pad(T.getSeconds()), w - m - 8, m + 52);
  c.fillText('ЗУМ ×' + (60 / uavCam.fov).toFixed(1) + '   ПРОЧН ' + Math.round(u.hp / u.max * 100) + '%', w - m - 8, m + 72);
  c.textAlign = 'center';
  c.fillText('ЦЕЛЬ  X ' + Math.round(uavCam.look.x) + '  Z ' + Math.round(uavCam.look.z) + '   ДАЛЬН ' + Math.round(camera.position.distanceTo(uavCam.look)) + ' М', cx, h - m - 14);
  c.font = '600 11px ui-monospace,Menlo,Consolas,monospace'; c.fillStyle = 'rgba(235,235,235,.6)';
  c.fillText((uavTrack && uavTrack.uav === u.vid ? 'T — ОТПУСТИТЬ   ·   ' : 'T + КЛИК — СОПРОВОЖДАТЬ   ·   ') + 'V / ESC — ВЫХОД   ·   ПКМ — ОБЗОР   ·   N — ' + (uavNeg ? 'ПОЗИТИВ' : 'НЕГАТИВ') + '   ·   КОЛЕСО — ЗУМ', cx, h - m - 34);
  c.restore();
}

// ═══════════ VEHICLE CAMERA ═══════════
function updateDriveCam(dt) {
  const v = myVehicle(); if (!v) return;
  if (v.type === 'drone' && MAP_ID !== 'mars') {   // first-person view through the drone's camera (on Mars: chase view like a plane)
    camera.fov = lerp(camera.fov, 100, 1 - Math.exp(-10 * dt)); camera.updateProjectionMatrix();
    const f = v.air ? fwd(v.h, v.p, _v1) : fwd(camYaw, camPitch, _v1);
    camera.position.copy(v.pos).addScaledVector(f, 0.5); camera.position.y += 0.15;
    camera.lookAt(_v2.copy(camera.position).add(f));
    camera.rotateZ(-v.r * 0.8);
    camTrans = 0; setShadowSize(120); placeSun(v.pos.x, Math.max(0, H(v.pos.x, v.pos.z)), v.pos.z);
    return;
  }
  if (v.tmode) {              // SS-27 targeting: top view over the target point
    const gy = Math.max(0, H(v.tgt.x, v.tgt.z));
    camera.fov = 50; camera.updateProjectionMatrix();
    camera.position.set(v.tgt.x, gy + v.tzoom, v.tgt.z + v.tzoom * 0.45); camera.lookAt(v.tgt.x, gy, v.tgt.z);
    camTrans = 0; setShadowSize(Math.min(600, v.tzoom)); placeSun(v.tgt.x, gy, v.tgt.z);
    return;
  }
  const d = fwd(camYaw, camPitch, _v1);
  if (sniper && v.type === 'tank') {   // gun sight: camera on the gun, narrow view
    const gp = v.vis.gun.getWorldPosition(_v2);
    camera.fov = lerp(camera.fov, 16, 1 - Math.exp(-14 * dt)); camera.updateProjectionMatrix();
    shake = Math.max(0, shake - dt * 1.4); const sk0 = shake * shake * 0.25;
    camera.position.copy(gp).addScaledVector(d, 1.3); camera.position.y += 0.6 + (Math.random() - .5) * sk0; camera.position.x += (Math.random() - .5) * sk0;
    camera.lookAt(_v3.copy(camera.position).add(d));
    camTrans = 0; setShadowSize(120); placeSun(v.pos.x, v.pos.y, v.pos.z);
    return;
  }
  const base = _v4.copy(v.pos); base.y += v.type === 'ship' ? 10 : v.type === 'plane' ? 2.5 : v.type === 'gunner' ? 2.3 : v.type === 'soldier' ? 1.65 : v.type === 'moto' ? 1.5 : v.type === 'drone' ? 0.7 : 2.6;
  const soldier = v.type === 'soldier';
  if (soldier) { base.x -= Math.cos(camYaw) * 0.55; base.z += Math.sin(camYaw) * 0.55; }   // over the right shoulder
  const cp = _v3.copy(base).addScaledVector(d, soldier ? -Math.max(2.2, Math.min(4.2, camDist * 0.3)) : -camDist);
  cp.y += soldier ? 0.15 : camDist * (v.type === 'plane' ? 0.16 : 0.12);
  cp.y = Math.max(cp.y, Math.max(H(cp.x, cp.z), 0) + 1.2);
  camera.fov = lerp(camera.fov, zoom ? (soldier ? 34 : 24) : (v.type === 'plane' ? 68 : 62), 1 - Math.exp(-10 * dt));
  camera.updateProjectionMatrix();
  shake = Math.max(0, shake - dt * 1.4);
  const sk = shake * shake * 0.6;
  cp.x += (Math.random() - .5) * sk; cp.y += (Math.random() - .5) * sk; cp.z += (Math.random() - .5) * sk;
  if (camTrans > 0) {
    camTrans = Math.max(0, 1 - (performance.now() - camTransAt) / 650);
    const t = 1 - camTrans * camTrans;
    camera.position.lerpVectors(_camFrom, cp, t);
    camera.lookAt(_v2.copy(cp).add(d));
    const qt = camera.quaternion.clone();
    camera.quaternion.copy(_camFromQ).slerp(qt, t);
  } else { camera.position.copy(cp); camera.lookAt(_v2.copy(cp).add(d)); }
  setShadowSize(v.type === 'ship' ? 220 : v.type === 'plane' && v.air ? 260 : 120);
  placeSun(v.pos.x, Math.max(0, v.pos.y - (v.type === 'plane' ? v.pos.y - Math.max(0, H(v.pos.x, v.pos.z)) : 0)), v.pos.z);
}

// ═══════════ HUD ═══════════
function project(p) {
  _v5.copy(p).project(camera);
  if (_v5.z > 1) return null;
  return [(_v5.x * .5 + .5) * innerWidth, (-_v5.y * .5 + .5) * innerHeight];
}
function ring(c, x, y, r, col, lw = 2) { c.lineWidth = lw + 2; c.strokeStyle = 'rgba(0,0,0,.4)'; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke(); c.lineWidth = lw; c.strokeStyle = col; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke(); }
// tank aim: a ring of segments that fills while the gun reloads, cross with a gap, centre ring, range chevrons
function tankReticle(c, x, y, k, col, big, label) {
  const R = big ? 118 : 30, seg = big ? 60 : 30;
  c.save(); c.shadowColor = 'rgba(0,0,0,.75)'; c.shadowBlur = 3; c.lineCap = 'butt';
  c.lineWidth = big ? 5 : 3.2;
  for (let i = 0; i < seg; i++) {
    const a0 = -Math.PI / 2 + i / seg * TAU;
    c.strokeStyle = (i + 0.5) / seg <= k ? col : 'rgba(255,255,255,.16)';
    c.beginPath(); c.arc(x, y, R, a0, a0 + TAU / seg * 0.5); c.stroke();
  }
  c.strokeStyle = col; c.lineWidth = big ? 1.6 : 1.4;
  const g0 = big ? 12 : 7, g1 = big ? R - 10 : R - 9, o0 = R + 5, o1 = R + (big ? 70 : 14);
  c.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    c.moveTo(x + dx * o0, y + dy * o0); c.lineTo(x + dx * o1, y + dy * o1);
    if (big || dy) { c.moveTo(x + dx * g0, y + dy * g0); c.lineTo(x + dx * g1, y + dy * g1); }
  }
  c.stroke();
  c.beginPath(); c.arc(x, y, big ? 6 : 4, 0, TAU); c.stroke();
  if (big) {
    // range marks: chevrons along the horizontal line, a graduated arc below
    c.lineWidth = 1.3; c.beginPath();
    for (let i = 1; i <= 4; i++) for (const s of [-1, 1]) { const cx = x + s * (12 + i * 22); c.moveTo(cx - 4, y + 7); c.lineTo(cx, y + 2); c.lineTo(cx + 4, y + 7); }
    const r2 = R * 0.72;
    for (let i = 0; i <= 24; i++) { const a = Math.PI * 0.18 + i / 24 * Math.PI * 0.64, l = i % 6 === 0 ? 9 : i % 3 === 0 ? 6 : 3.5; c.moveTo(x + Math.cos(a) * r2, y + Math.sin(a) * r2); c.lineTo(x + Math.cos(a) * (r2 + l), y + Math.sin(a) * (r2 + l)); }
    c.stroke();
  }
  c.shadowBlur = 0;
  c.font = (big ? '800 12px' : '800 10px') + ' Unbounded'; c.textAlign = 'center'; c.fillStyle = col;
  if (big) { c.textAlign = 'left'; c.fillText(k >= 1 ? '100%' : Math.round(k * 100) + '%', x + R * 0.74 + 6, y - R * 0.74 - 4); c.textAlign = 'center'; }
  else c.fillText(k >= 1 ? '100%' : Math.round(k * 100) + '%', x, y - R - 19);
  if (label) { c.fillStyle = '#f3f1e8'; c.font = '700 ' + (big ? 11 : 9) + 'px Unbounded'; c.fillText(label, x, y + R + (big ? 22 : 16)); }
  c.restore();
}
function drawHud(now, dt) {
  const w = innerWidth, h = innerHeight, c = hctx;
  c.clearRect(0, 0, w, h);
  if (!inGame) return;
  if (uavCam) return drawUavOsd(c, w, h);
  if (mode === 'cmd') return drawCmdHud(c, w, h, now);
  const v = myVehicle(); if (!v || !v.alive) return;
  if (v.type === 'drone' && MAP_ID === 'mars') {
    // chase view: a ring where the nose points, and the flight numbers
    const pn = project(_v1.copy(v.pos).addScaledVector(fwd(v.h, v.p, _v2), 120));
    if (pn) ring(c, pn[0], pn[1], 10, '#f3f1e8', 1.8);
    c.font = '700 12px monospace'; c.fillStyle = '#f3f1e8'; c.textAlign = 'left';
    c.fillText('SPD ' + Math.round(v.speed * 3.6) + ' km/h · ALT ' + Math.round(v.pos.y - Math.max(0, H(v.pos.x, v.pos.z))) + ' m · BAT ' + Math.max(0, Math.ceil(v.bat)) + 's', 24, 96);
  } else if (v.type === 'drone') {
    // FPV goggles: OSD text, crosshair, scan lines
    c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 2; c.beginPath(); c.moveTo(w / 2 - 22, h / 2); c.lineTo(w / 2 - 7, h / 2); c.moveTo(w / 2 + 7, h / 2); c.lineTo(w / 2 + 22, h / 2); c.moveTo(w / 2, h / 2 + 7); c.lineTo(w / 2, h / 2 + 18); c.stroke();
    c.fillStyle = 'rgba(0,0,0,.07)'; for (let y = (now / 30) % 4; y < h; y += 4) c.fillRect(0, y, w, 1);
    const gr = c.createRadialGradient(w / 2, h / 2, h * 0.35, w / 2, h / 2, h * 0.85); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.55)'); c.fillStyle = gr; c.fillRect(0, 0, w, h);
    c.font = '700 13px monospace'; c.fillStyle = '#f3f1e8'; c.textAlign = 'left';
    c.fillText('FPV · ' + (v.air ? 'ARMED' : 'ON GROUND'), 24, 96);
    c.fillText('BAT ' + Math.max(0, Math.ceil(v.bat)) + 's', 24, 116); c.fillText('SPD ' + Math.round(v.speed * 3.6) + ' km/h', 24, 136);
    c.fillText('ALT ' + Math.round(v.pos.y - Math.max(0, H(v.pos.x, v.pos.z))) + ' m', 24, 156); c.fillText('THR ' + Math.round(v.thr * 100) + '%', 24, 176);
    c.fillStyle = v.bat < 20 ? '#ff5a46' : '#9bdc6a'; c.fillRect(24, 184, Math.max(0, v.bat) * 1.2, 5);
    if (Math.random() < 0.04) { c.fillStyle = 'rgba(255,255,255,.08)'; c.fillRect(0, Math.random() * h, w, 6 + Math.random() * 20); }
  } else if (v.type === 'icbm') {
    if (v.tmode) {
      const p = project(_v1.set(v.tgt.x, Math.max(0, H(v.tgt.x, v.tgt.z)), v.tgt.z));
      if (p) {
        const e = project(_v2.set(v.tgt.x + ICBM_R, _v1.y, v.tgt.z)); const r = e ? Math.abs(e[0] - p[0]) : 60;
        c.strokeStyle = '#ff4a36'; c.lineWidth = 2.5; c.beginPath(); c.arc(p[0], p[1], r, 0, TAU); c.stroke();
        c.setLineDash([6, 6]); c.beginPath(); c.arc(p[0], p[1], r * 0.32, 0, TAU); c.stroke(); c.setLineDash([]);
        c.beginPath(); c.moveTo(p[0] - r - 14, p[1]); c.lineTo(p[0] + r + 14, p[1]); c.moveTo(p[0], p[1] - r - 14); c.lineTo(p[0], p[1] + r + 14); c.stroke();
        c.fillStyle = '#ff4a36'; c.font = '800 12px Unbounded'; c.textAlign = 'center';
        c.fillText('ЦЕЛЬ · ' + Math.round(Math.hypot(v.tgt.x - v.pos.x, v.tgt.z - v.pos.z)) + ' м · ракет: ' + v.icbms, p[0], p[1] - r - 22);
      }
      c.fillStyle = 'rgba(243,241,232,.8)'; c.font = '700 10px Unbounded'; c.textAlign = 'center'; c.fillText('Мышь — двигать цель · колесо — масштаб · клик — пуск · ПКМ — выйти', w / 2, h - 130);
    } else { c.fillStyle = 'rgba(243,241,232,.8)'; c.font = '700 10px Unbounded'; c.textAlign = 'center'; c.fillText(v.icbms > 0 ? 'Остановитесь и нажмите ПКМ — наведение ракеты' : 'Ракеты израсходованы', w / 2, h * 0.3); }
  } else if (v.type === 'plane' && isHeli(v)) {
    drawHeliSight(c, v);
  } else if (v.type === 'plane') {
    // mouse-aim circle + where the guns point
    const pa = project(_v1.copy(camera.position).addScaledVector(fwd(camYaw, camPitch, _v2), 600));
    if (pa) ring(c, pa[0], pa[1], 11, 'rgba(255,255,255,.85)', 1.5);
    const pg = project(_v1.copy(v.pos).addScaledVector(fwd(v.h, v.p, _v2), 420));
    if (pg) { c.strokeStyle = '#f3f1e8'; c.lineWidth = 2; c.beginPath(); c.moveTo(pg[0] - 14, pg[1]); c.lineTo(pg[0] - 5, pg[1]); c.moveTo(pg[0] + 5, pg[1]); c.lineTo(pg[0] + 14, pg[1]); c.moveTo(pg[0], pg[1] - 14); c.lineTo(pg[0], pg[1] - 5); c.moveTo(pg[0], pg[1] + 5); c.lineTo(pg[0], pg[1] + 14); c.stroke(); }
    // rocket impact preview (where the nose line meets the ground)
    _o3[0] = v.pos.x; _o3[1] = v.pos.y; _o3[2] = v.pos.z; const fd = fwd(v.h, v.p, _v2); _d3[0] = fd.x; _d3[1] = fd.y; _d3[2] = fd.z;
    const gh = v.air && !isUav(v) ? castRay(_o3, _d3, 1500, myVid, { step: 8 }) : null;
    if (gh && !lockVid) { const pr = project(_v1.set(_o3[0] + fd.x * gh.t, _o3[1] + fd.y * gh.t, _o3[2] + fd.z * gh.t)); if (pr) { c.strokeStyle = '#ffb03a'; c.lineWidth = 2; c.beginPath(); c.rect(pr[0] - 7, pr[1] - 7, 14, 14); c.stroke(); } }
    drawLock(c, v);
    // bomb sight
    if (v.air && v.bombs > 0 && !isUav(v)) {
      const pb = project(bombImpact(v, _v3));
      if (pb) { c.strokeStyle = '#9bff7a'; c.lineWidth = 2; c.beginPath(); c.arc(pb[0], pb[1], 12, 0, TAU); c.moveTo(pb[0] - 18, pb[1]); c.lineTo(pb[0] + 18, pb[1]); c.moveTo(pb[0], pb[1] - 18); c.lineTo(pb[0], pb[1] + 18); c.stroke(); c.fillStyle = '#9bff7a'; c.font = '800 9px Unbounded'; c.textAlign = 'center'; c.fillText(isB2(v) ? 'СЕРИЯ ×' + Math.min(B2.STICK, v.bombs) + ' · ' + v.bombs : 'БОМБА', pb[0], pb[1] + 30); }
    }
  } else {
    c.fillStyle = 'rgba(255,255,255,.75)'; c.fillRect(w / 2 - 1.5, h / 2 - 1.5, 3, 3);
    // where the gun will actually hit
    const ready = reload <= 0;
    const light = v.type === 'jeep' || v.type === 'gunner' || v.type === 'moto';
    if (sniper && v.type === 'tank') {   // scope
      const r = Math.min(w, h) * 0.46;
      c.fillStyle = 'rgba(0,0,0,.84)'; c.beginPath(); c.rect(0, 0, w, h); c.arc(w / 2, h / 2, r, 0, TAU, true); c.fill('evenodd');
      // the lens edge: a dark rim, and the long hairlines out to it
      c.strokeStyle = 'rgba(0,0,0,.9)'; c.lineWidth = 6; c.beginPath(); c.arc(w / 2, h / 2, r, 0, TAU); c.stroke();
      c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 1.2; c.beginPath();
      c.moveTo(w / 2 - r, h / 2); c.lineTo(w / 2 - 190, h / 2); c.moveTo(w / 2 + 190, h / 2); c.lineTo(w / 2 + r, h / 2); c.moveTo(w / 2, h / 2 + 190); c.lineTo(w / 2, h / 2 + r); c.moveTo(w / 2, h / 2 - 190); c.lineTo(w / 2, h / 2 - r); c.stroke();
      c.fillStyle = 'rgba(243,241,232,.75)'; c.font = '700 9px Unbounded'; c.textAlign = 'center'; c.fillText('ПРИЦЕЛ · Shift / ПКМ / колесо вниз — выйти', w / 2, h / 2 + r + 18);
    }
    const tp = v.type === 'ship' ? v.pos.clone().setY(8) : v.pos.clone().setY(v.pos.y + 2.4);
    const dist = Math.hypot(aimPt.x - tp.x, aimPt.z - tp.z);
    const gp = _v1.copy(tp).add(_v2.set(Math.sin(v.aimYaw) * dist, 0, Math.cos(v.aimYaw) * dist)); gp.y = aimPt.y;
    const onEnemy = v.type === 'tank' && markerOnEnemy;
    const p = project(v.type === 'tank' && gunMarker ? gunMarker : gp);
    if (p) {
      const col = onEnemy ? '#ff5a46' : light ? '#f3f1e8' : ready ? '#9bdc6a' : '#e3a53c';
      if (v.type === 'tank') {
        const tk = Math.max(0, Math.min(1, 1 - reload / (v.skin === 'kv2' ? 12 : 4)));
        const rcol = onEnemy ? '#ff5a46' : ready ? '#5fe07a' : '#e3a53c';
        tankReticle(c, p[0], p[1], tk, rcol, sniper, Math.round(dist) + ' м');
      } else ring(c, p[0], p[1], light ? 9 : 14, col);
      if (!light && !ready && v.type !== 'tank') { const tot = v.type === 'tank' ? 4 : 5; c.lineWidth = 3; c.strokeStyle = '#e3a53c'; c.beginPath(); c.arc(p[0], p[1], 20, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - reload / tot)); c.stroke(); }
      if (onEnemy) { c.fillStyle = '#ff5a46'; c.font = '800 11px Unbounded'; c.textAlign = 'center'; c.fillText(vName(onEnemy).toUpperCase() + ' · ' + Math.round(onEnemy.pos.distanceTo(v.pos)) + ' м', p[0], p[1] - (v.type === 'tank' ? (sniper ? 150 : 56) : 26)); }
      else if (v.type !== 'tank' && aimHit && aimHit.kind === 'veh' && aimHit.v.team !== v.team) { c.fillStyle = '#ff5a46'; c.font = '800 11px Unbounded'; c.textAlign = 'center'; c.fillText(vName(aimHit.v).toUpperCase() + ' · ' + Math.round(aimHit.t) + ' м', p[0], p[1] - 24); }
    }
    if (v.type === 'ship') {   // rocket target
      drawLock(c, v);
      const pr = lockVid ? null : project(aimPt);
      if (pr) { c.strokeStyle = reload2 <= 0 ? '#ffb03a' : 'rgba(255,176,58,.35)'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(pr[0] - 18, pr[1]); c.lineTo(pr[0] + 18, pr[1]); c.moveTo(pr[0], pr[1] - 18); c.lineTo(pr[0], pr[1] + 18); c.stroke(); }
    }
  }
  drawThreats(c, w, h, dt);
  if (!locked) { c.font = '700 12px Unbounded'; c.textAlign = 'center'; c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(w / 2 - 170, h * 0.66 - 20, 340, 32); c.fillStyle = '#e3a53c'; c.fillText('КЛИКНИТЕ, ЧТОБЫ УПРАВЛЯТЬ', w / 2, h * 0.66); }
  if (now < matchStartAt) centerMsg(String(Math.ceil((matchStartAt - now) / 1000)), 'К БОЮ', 400);
  const wEl = $('warn');
  wEl.style.display = warnText ? 'block' : 'none';
  if (warnText) wEl.textContent = warnText;
}
// lock-on marker (jet and ship)
function drawLock(c, v) {
    const lt = lockVid && vehicles.get(lockVid);
    if (lt) {
      const pl = project(_v1.copy(lt.pos).setY(lt.pos.y + 1.5));
      if (pl) {
        const k = Math.min(1, lockT / LOCK_TIME), r = 34 - 16 * k, col = k >= 1 ? '#ff4a36' : '#ffd24a';
        c.strokeStyle = col; c.lineWidth = 2.5; c.setLineDash(k >= 1 ? [] : [7, 6]);
        c.beginPath(); c.moveTo(pl[0], pl[1] - r); c.lineTo(pl[0] + r, pl[1]); c.lineTo(pl[0], pl[1] + r); c.lineTo(pl[0] - r, pl[1]); c.closePath(); c.stroke(); c.setLineDash([]);
        c.fillStyle = col; c.font = '800 11px Unbounded'; c.textAlign = 'center';
        c.fillText((k >= 1 ? 'ЗАХВАТ · ПКМ — ПУСК · ' : 'НАВЕДЕНИЕ ' + Math.round(k * 100) + '% · ') + vName(lt).toUpperCase() + ' · ' + Math.round(lt.pos.distanceTo(v.pos)) + ' м', pl[0], pl[1] - r - 8);
      }
    }
}
let warnBeepT = 0, alarmT = 0;
function drawThreats(c, w, h, dt) {
  const el = $('mwarn'), v = myVehicle();
  warnBeepT -= dt;
  const incoming = sams.filter(m => m.target === myVid && !m.decoy && !m.lost && m.age < SAM_HOME);
  const rk = shots.find(s => s.tv === myVid && !s.mine);
  alarmT -= dt;
  const nuke = shots.find(s => s.k === 'icbm' && v && Math.hypot(s.target.x - v.pos.x, s.target.z - v.pos.z) < ICBM_R + 30);
  if (nuke) {
    el.style.display = 'block'; el.className = ''; el.textContent = 'РАКЕТНЫЙ УДАР ПО ВАМ! ' + Math.max(0, Math.ceil(ICBM_T - nuke.age)) + ' с — УХОДИТЕ';
    if (alarmT <= 0) { audio.play('missile_alert', 0.75); alarmT = 2.25; }
  } else if (rk) {
    el.style.display = 'block'; el.className = ''; el.textContent = 'РАКЕТА! ' + Math.round(rk.pos.distanceTo(v.pos)) + ' м' + (v.type === 'plane' ? ' · F — ЛОВУШКИ (' + flares + ')' : '');
    if (alarmT <= 0) { audio.play('missile_alert', 0.75); alarmT = 2.25; }
  } else if (incoming.length) {
    el.style.display = 'block'; el.className = ''; el.textContent = 'РАКЕТА ПВО! F — ЛОВУШКИ (' + flares + ')';
    if (alarmT <= 0) { audio.play('missile_alert', 0.75); alarmT = 2.25; }
  } else if (samLock) {
    el.style.display = 'block'; el.className = 'lock'; el.textContent = samLock === 2 ? 'ПВО: ЗАХВАТ!' : 'ПВО: РАДАР';
    if (warnBeepT <= 0) { audio.tone(samLock === 2 ? 900 : 560, 0.07, 0.04); warnBeepT = samLock === 2 ? 0.2 : 0.6; }
  } else if (samHidden && v.type === 'plane') {
    el.style.display = 'block'; el.className = 'lock'; el.style.opacity = '.75'; el.textContent = 'НИЖЕ ГОР — ПВО НЕ ВИДИТ';
  } else el.style.display = 'none';
  if (!(samHidden && v.type === 'plane') || samLock || incoming.length || rk) el.style.opacity = '';
}
// commander view overlay: icons over every vehicle of my team, spotted enemies in red
function drawCmdHud(c, w, h, now) {
  $('warn').style.display = 'none'; $('mwarn').style.display = 'none';
  const team = myTeam();
  for (const v of vehicles.values()) {
    if (!v.alive || !v.vis.g.visible) continue;
    const mine = v.team === team;
    if (!mine) continue;                    // the commander sees only his own side
    const p = project(_v1.copy(v.pos).setY(v.pos.y + (v.type === 'ship' ? 14 : 4)));
    if (!p) continue;
    const hov = cmdHover === v;
    const r = hov ? 17 : 13;
    c.fillStyle = mine ? (v.driver ? 'rgba(30,34,30,.85)' : 'rgba(20,24,20,.75)') : 'rgba(80,20,15,.8)';
    c.beginPath(); c.arc(p[0], p[1], r, 0, TAU); c.fill();
    c.lineWidth = hov ? 3 : 2; c.strokeStyle = !mine ? '#ff5a46' : v.driver === myId ? '#e3a53c' : v.driver ? '#9aa39a' : TEAM_CSS[team]; c.stroke();
    c.fillStyle = '#f3f1e8'; c.font = `${hov ? 15 : 12}px sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(TYPE_ICON[v.type], p[0], p[1] + 1);
    c.textBaseline = 'alphabetic';
    // hp arc
    c.lineWidth = 3; c.strokeStyle = v.hp / v.max > .5 ? '#9bcf5a' : v.hp / v.max > .25 ? '#e3a53c' : '#e0503f';
    c.beginPath(); c.arc(p[0], p[1], r + 4, -Math.PI / 2, -Math.PI / 2 + TAU * v.hp / v.max); c.stroke();
    if (mine) { c.font = '700 9px Unbounded'; c.fillStyle = v.driver ? '#cfd5cc' : '#f3f1e8'; c.fillText(v.driver ? (v.driver === myId ? 'ВЫ' : nameOf(v.driver)) : v.order ? 'ПРИКАЗ' : v.auto ? 'АВТОПИЛОТ' : vName(v).toUpperCase(), p[0], p[1] + r + 16); }
  }
  drawStrat(c);
  // own repair hangar
  if (world.hangars) for (const hg of world.hangars) {
    if (hg.team !== team) continue;
    const p = project(_v1.set(hg.x, BASE_Y + 20, hg.z)); if (!p) continue;
    c.textAlign = 'center'; c.font = '800 10px Unbounded'; c.fillStyle = hg.hp > 0 ? '#e8c547' : '#ff7a68';
    const bv = hg.busy && vehicles.get(hg.busy);
    c.fillText(hg.hp > 0 ? 'РЕМОНТ · ' + Math.round(hg.hp / hg.max * 100) + '%' + (bv ? ' · ' + vName(bv) + ' ' + Math.round(hg.prog * 100) + '%' : '') : 'АНГАР УНИЧТОЖЕН', p[0], p[1]);
  }
  // own SAM sites
  for (const s of world.samSites) { if (s.team !== team) continue; const p = project(s.top); if (!p) continue; c.fillStyle = TEAM_CSS[team]; c.font = '800 9px Unbounded'; c.textAlign = 'center'; c.fillText('ПВО', p[0], p[1] - 8); }
  if (now < matchStartAt) centerMsg(String(Math.ceil((matchStartAt - now) / 1000)), 'ВЫБЕРИТЕ ТЕХНИКУ', 400);
}
// spotting: enemies near any of my team's vehicles (or under my plane) are visible on map/HUD
let spotT = 0;
function updateSpotting(dt) {
  spotT -= dt; if (spotT > 0) return; spotT = 0.3;
  const team = myTeam();
  const mine = [...vehicles.values()].filter(v => v.team === team && v.alive && (v.vis.g.visible || isUav(v)));
  for (const e of vehicles.values()) {
    if (e.team === team) { e.seen = true; continue; }
    e.seen = false;
    if (!e.alive || !e.vis.g.visible) continue;
    for (const m of mine) {
      const d = isUav(m) && m.air ? Math.hypot(m.pos.x - e.pos.x, m.pos.z - e.pos.z) : m.pos.distanceTo(e.pos);
      const R = isUav(m) && m.air && !isUav(e) ? 2800 : isUav(e) ? (m.type === 'plane' && m.air && !isUav(m) ? 2600 : 0) : isUav(m) ? (m.air ? 950 : 0) : (m.type === 'plane' && m.air) || (e.type === 'plane' && e.air) ? 1100 : e.type === 'ship' ? 900 : 550;
      if (d < R) { e.seen = true; break; }
    }
  }
  for (const s of world.samSites) if (s.team === team) for (const e of vehicles.values()) if (e.team !== team && e.alive && !isB2(e) && !isUav(e) && s.top.distanceTo(e.pos) < SAM_RANGE) e.seen = true;
}
// enemies: only a jet's sensors show them (spotted by the team); everything else has to actually see them,
// and an enemy's name and health appear only while it is under the crosshair
let aimedVid = null, aimedT = 0;
const heatView = () => { const v = myVehicle(); return !!v && v.type === 'plane'; };
// an enemy machine someone is in right now, within 300 m of the machine I'm in: shown on screen and on the minimap
const ENEMY_NEAR = 300;
const enemyNear = o => { const v = myVehicle(); return !!v && !!(o.driver || o.gunner) && o.pos.distanceTo(v.pos) <= ENEMY_NEAR; };
// an enemy machine moving under orders or autopilot (nobody inside) is marked only while you aim at it
const unmarked = o => !!o.auto && !o.driver && !o.gunner;
function updateMarkers() {
  const v = myVehicle(), heat = heatView(), now = performance.now();
  if (aimHit && aimHit.kind === 'veh' && aimHit.v.alive && aimHit.v.team !== myTeam()) { aimedVid = aimHit.v.vid; aimedT = now; }
  else if (now - aimedT > 180) aimedVid = null;
  for (const o of vehicles.values()) {
    const mk = o.marker;
    if (!inGame || mode !== 'drive' || uavCam || o === v || !o.alive || !o.vis.g.visible) { mk.style.display = 'none'; continue; }
    const enemy = o.team !== myTeam();
    const near = enemy && enemyNear(o);
    if (enemy && (unmarked(o) ? o.vid !== aimedVid : !(near || (heat ? o.seen : o.vid === aimedVid)))) { mk.style.display = 'none'; continue; }   // an unmanned mover shows only while you aim at it
    const dist = v ? o.pos.distanceTo(v.pos) : 0;
    if (dist > (enemy ? (near ? ENEMY_NEAR : heat ? 900 : 2600) : 1400)) { mk.style.display = 'none'; continue; }
    let p = project(_v1.copy(o.pos).setY(o.pos.y + (o.type === 'ship' ? 18 : o.type === 'plane' ? 5 : 4.5)));
    let edge = false;
    if (near && (!p || p[0] < 40 || p[0] > innerWidth - 40 || p[1] < 40 || p[1] > innerHeight - 40)) {
      // off screen: a compass pointer on the edge of the view, turned towards it
      _v5.copy(o.pos).applyMatrix4(camera.matrixWorldInverse);
      const ang = Math.atan2(_v5.x, -_v5.z);
      p = [innerWidth / 2 + Math.sin(ang) * (innerWidth / 2 - 70), innerHeight / 2 - Math.cos(ang) * (innerHeight / 2 - 60)];
      mk.style.setProperty('--ang', ang + 'rad'); edge = true;
    }
    if (!p) { mk.style.display = 'none'; continue; }
    mk.style.display = 'block'; mk.className = 'mk ' + (enemy ? 'en' : 'al') + (edge ? ' edge' : '');
    mk.style.left = p[0] + 'px'; mk.style.top = p[1] + 'px';
    mk.firstChild.textContent = (o.driver ? nameOf(o.driver) + ' · ' : '') + typeName(o) + (o.auto ? ' · авто' : '') + (dist > 150 || enemy ? ' · ' + Math.round(dist) + ' м' : '');
    mk.querySelector('i').style.width = Math.round(o.hp / o.max * 100) + '%';
  }
}
function updateBottom() {
  const v = myVehicle(), p = me();
  if (!v) return;
  $('myname').textContent = vName(v).toUpperCase() + (p ? ' · ' + p.name.toUpperCase() : '');
  $('hptxt').textContent = Math.max(0, Math.round(v.hp));
  const k = v.hp / v.max;
  $('hpfill').style.width = Math.max(0, k * 100) + '%';
  $('hpfill').style.background = k > .5 ? 'linear-gradient(90deg,#8fbf55,#b6d35f)' : k > .25 ? 'linear-gradient(90deg,#d29a35,#e3b54a)' : 'linear-gradient(90deg,#c9432f,#e0503f)';
  const set = (i, l, val) => { $('g' + i + 'l').textContent = l; $('g' + i).textContent = val; };
  const bar = (i, l, frac, col) => { $('g' + i + 'l').textContent = l; $('g' + i).style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; $('g' + i).style.background = col; };
  set(1, 'КМ/Ч', Math.round(Math.abs(v.speed) * 3.6));
  if (v.type === 'tank') { set(2, 'ПРИЦЕЛ', aimHit ? Math.round(aimHit.t) + ' м' : '—'); bar(3, v.skin === 'kv2' ? 'ГАУБИЦА' : 'ПУШКА', 1 - reload / (v.skin === 'kv2' ? 12 : 4), reload > 0 ? '#e3a53c' : '#9bdc6a'); bar(4, 'БРОНЯ', k, '#9aa39a'); set(5, 'SHIFT / ПКМ', sniper ? 'ОБЗОР' : 'ПРИЦЕЛ'); }
  else if (v.skin === 'harley') { set(2, 'ПРИЦЕЛ', aimHit ? Math.round(aimHit.t) + ' м' : '—'); bar(3, 'ДРОБОВИК', reload > 0 ? 1 - reload / HARLEY.RELOAD : 1, reload > 0 ? '#e0b050' : '#9bdc6a'); bar(4, 'КОРПУС', k, '#9aa39a'); set(5, 'ЭКИПАЖ', 'ВЫ САМИ'); }
  else if (v.type === 'moto') { set(2, 'ПРИЦЕЛ', aimHit ? Math.round(aimHit.t) + ' м' : '—'); bar(3, 'ПУЛЕМЁТ', 1, '#9bdc6a'); bar(4, 'КОРПУС', k, '#9aa39a'); set(5, mySeat ? 'ВОДИТЕЛЬ' : 'СТРЕЛОК', mySeat ? (v.driver ? nameOf(v.driver) : '—') : (v.gunner && v.gunner !== myId ? nameOf(v.gunner) : 'ВЫ САМИ')); }
  else if (v.type === 'jeep') { set(2, 'ПРИЦЕЛ', aimHit ? Math.round(aimHit.t) + ' м' : '—'); bar(3, 'ПУЛЕМЁТ', 1, '#9bdc6a'); bar(4, 'КОРПУС', k, '#9aa39a'); set(5, 'КЛИК', 'ОГОНЬ'); }
  else if (isUav(v)) { set(2, 'ВЫСОТА', Math.round(v.pos.y - Math.max(0, H(v.pos.x, v.pos.z))) + ' м'); bar(3, 'ТЯГА', v.thr, '#8fc3e8'); bar(4, 'КОРПУС', k, '#9aa39a'); set(5, 'V · P · H', 'КАМЕРА · ПАТРУЛЬ · ДОМОЙ'); }
  else if (isB2(v)) { set(2, 'ВЫСОТА', Math.round(v.pos.y - Math.max(0, H(v.pos.x, v.pos.z))) + ' м'); bar(3, 'ТЯГА', v.thr, '#8fc3e8'); bar(4, 'БОМБЫ ' + v.bombs + ' / 80', v.bombs / B2.BOMBS, '#ffb03a'); set(5, 'СЕРИЙ · КЛИК / B', Math.ceil(v.bombs / B2.STICK) + ' / 5'); }
  else if (isHeli(v)) { set(2, 'ВЫСОТА', Math.round(v.pos.y - 1.9 - Math.max(0, H(v.pos.x, v.pos.z))) + ' м'); bar(3, 'HELLFIRE ' + v.rk + ' · ПКМ', v.rk / HELI.HELL, '#ffb03a'); bar(4, 'HYDRA ' + v.bombs + ' · ПРОБЕЛ', v.bombs / HELI.HYDRA, '#ffd27a'); set(5, 'СКОРОСТЬ', Math.round(v.speed * 3.6) + ' км/ч'); }
  else if (v.type === 'plane') { set(2, 'ВЫСОТА', Math.round(v.pos.y - Math.max(0, H(v.pos.x, v.pos.z))) + ' м'); bar(3, 'ТЯГА', v.thr, '#8fc3e8'); bar(4, 'РАКЕТЫ ' + v.rk + ' · ПКМ', v.rk / 16, '#ffb03a'); set(5, 'БОМБЫ · ПРОБЕЛ', v.bombs + ' / 3'); }
  else if (v.type === 'icbm') { set(2, 'РАКЕТЫ', v.icbms + ' / 2'); bar(3, 'ПОДЪЁМ', v.erect, '#ffb03a'); bar(4, 'ПЕРЕЗАРЯДКА', 1 - v.mload / 90, v.mload > 0 ? '#e3a53c' : '#9bdc6a'); set(5, 'ПКМ', v.tmode ? 'ОТМЕНА' : 'НАВЕДЕНИЕ'); }
  else if (v.type === 'drone') { set(2, 'БАТАРЕЯ', Math.max(0, Math.ceil(v.bat)) + ' с'); bar(3, 'ТЯГА', v.thr, '#8fc3e8'); bar(4, 'ЗАРЯД', v.bat / 100, '#9bdc6a'); set(5, 'УДАР', 'ВЗРЫВ'); }
  else if (v.type === 'soldier') { set(1, 'КМ/Ч', Math.round((v.f2 || 0) * 3.6)); set(2, 'ПАТРОНЫ', akReload > 0 ? '…' : akMag + ' / 30'); bar(3, akReload > 0 ? 'ПЕРЕЗАРЯДКА' : 'АК-47 · R', akReload > 0 ? 1 - akReload / 2.3 : akMag / 30, akReload > 0 ? '#e3a53c' : '#9bdc6a'); bar(4, 'ЗДОРОВЬЕ', k, '#c9432f'); set(5, 'SHIFT · ПКМ', 'БЕГ · ПРИЦЕЛ'); }
  else if (v.type === 'gunner') { set(1, 'ПОСТ', 'ПУЛЕМЁТ'); set(2, 'ПРИЦЕЛ', aimHit ? Math.round(aimHit.t) + ' м' : '—'); bar(3, 'ПУЛЕМЁТ', 1, '#9bdc6a'); bar(4, 'УКРЫТИЕ', k, '#9aa39a'); set(5, 'КЛИК', 'ОГОНЬ'); }
  else { set(2, 'ХОД', SHIP_TEL_TXT[v.tel]); bar(3, 'ОРУДИЯ', 1 - reload / 5, reload > 0 ? '#e3a53c' : '#9bdc6a'); bar(4, 'РАКЕТЫ · ПКМ', 1 - reload2 / 36, reload2 > 0 ? '#e3a53c' : '#ffb03a'); set(5, 'КОРПУС', Math.round(k * 100) + '%'); }
}
function updateTopBar() {
  if (!room) return;
  const left = room.timeLeft != null ? Math.max(0, Math.round((room.timeLeft - (performance.now() - roomRecv)) / 1000)) : 0;
  const mm2 = Math.floor(left / 60), ss = String(left % 60).padStart(2, '0');
  $('top').innerHTML = `<span class="sc tA">${room.tickets[0]}</span><div class="mid">АЛЬФА · БРАВО<br><span style="color:var(--txt)">осталось машин</span></div><span class="sc tB">${room.tickets[1]}</span>`;
}

// ── minimap: the whole battlefield ──
const mm = $('minimap'), mctx = mm.getContext('2d');
let mmBase = null;
const MMW = 520, MMH = 360, MMX = MAP_X + 60, MMZ = MAP_Z + 60;
const mmP = (x, z) => [(x + MMX) / (2 * MMX) * MMW, (z + MMZ) / (2 * MMZ) * MMH];
function buildMinimapBase() {
  mmBase = document.createElement('canvas'); mmBase.width = MMW; mmBase.height = MMH;
  const c = mmBase.getContext('2d'); const img = c.createImageData(MMW, MMH);
  for (let y = 0; y < MMH; y++) for (let x = 0; x < MMW; x++) {
    const wx = x / MMW * 2 * MMX - MMX, wz = y / MMH * 2 * MMZ - MMZ, hh = H(wx, wz), i = (y * MMW + x) * 4;
    if (hh < 0) { img.data[i] = 50; img.data[i + 1] = 92; img.data[i + 2] = 104; }
    else if (MAP_ID === 'storm') { const e = 2 * MMX / MMW, sl = (H(wx + e, wz - e) - hh) / e, k = Math.min(1, hh / 520); img.data[i] = Math.max(20, Math.min(160, 62 + k * 50 + sl * 30)); img.data[i + 1] = Math.max(24, Math.min(170, 78 + k * 40 + sl * 30)); img.data[i + 2] = Math.max(20, Math.min(160, 56 + k * 55 + sl * 30)); }
    else if (MAP_ID === 'ruins') {   // streets and squares light, rubble a little darker; hills beyond the wall
      const e = 2 * MMX / MMW, sl = (H(wx + e, wz - e) - hh) / e, k = Math.min(1, Math.max(0, (hh - 12) / 120));
      const v0 = Math.max(Math.abs(wx) - RUINS_C.WX, Math.abs(wz) - RUINS_C.WZ) > 0 ? 122 - k * 30 + sl * 40 : ruinClear(wx, wz, 8) ? 150 : ruinStreet(wx, wz) ? 132 : 126;
      img.data[i] = v0 + 4; img.data[i + 1] = v0; img.data[i + 2] = v0 - 8;
    }
    else if (MAP_ID === 'canyon') {   // sand, red-brown mesas lit from the north-west
      const e = 2 * MMX / MMW, sl = (H(wx + e, wz - e) - hh) / e, k = Math.min(1, Math.max(0, (hh - 20) / 140));
      img.data[i] = Math.max(60, Math.min(250, 214 - k * 50 + sl * 45)); img.data[i + 1] = Math.max(30, Math.min(220, 170 - k * 80 + sl * 35)); img.data[i + 2] = Math.max(20, Math.min(190, 118 - k * 55 + sl * 25));
    }
    else if (MAP_ID === 'ice') {   // snow, darker with height, rock on the high ground
      const e = 2 * MMX / MMW, sl = (H(wx + e, wz - e) - hh) / e;            // light from the north-west
      const k = Math.min(1, hh / 520), r = hh > 3 ? Math.max(90, Math.min(250, 224 - k * 70 + sl * 40)) : 176;
      img.data[i] = r; img.data[i + 1] = r + 3; img.data[i + 2] = r + 10;
    }
    else { const k = Math.min(1, hh / 160); img.data[i] = 95 + k * 70; img.data[i + 1] = 108 + k * 50; img.data[i + 2] = 62 + k * 60; }
    img.data[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  if (MAP_ID === 'ruins') ruinsMinimap(c);
  if (ISLE()) {                                                   // dirt tracks
    c.strokeStyle = 'rgba(120,98,76,.85)'; c.lineWidth = 1.6;
    for (const line of iceRoadSegs()) { c.beginPath(); line.forEach(([x, z], k) => { const [px, py] = mmP(x, z); k ? c.lineTo(px, py) : c.moveTo(px, py); }); c.stroke(); }
  }
  if (world) {                                                    // buildings and towns
    c.fillStyle = 'rgba(58,56,50,.8)';
    for (const b of world.boxes) { const [x0, y0] = mmP(b.x - b.hx, b.z - b.hz), [x1, y1] = mmP(b.x + b.hx, b.z + b.hz); c.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)); }
  }
  for (const team of [0, 1]) {
    const [bx, by] = mmP(BASES[team].x, BASES[team].z);
    c.strokeStyle = TEAM_CSS[team]; c.lineWidth = 2; c.beginPath(); c.arc(bx, by, BASE_R / (2 * MMX) * MMW, 0, TAU); c.stroke();
    const [r0x, ry] = mmP(teamX(team, -RWY.x0), rwyZ(team)), [r1x] = mmP(teamX(team, -RWY.x1), rwyZ(team));
    c.strokeStyle = '#3a3c3d'; c.lineWidth = 4; c.beginPath(); c.moveTo(r0x, ry); c.lineTo(r1x, ry); c.stroke();
  }
}
function drawMinimap() {
  if (!mmBase || !inGame) return;
  const c = mctx; c.drawImage(mmBase, 0, 0);
  const team = myTeam();
  for (const s of world.samSites) { const [x, y] = mmP(s.x, s.z); c.fillStyle = TEAM_CSS[s.team]; c.beginPath(); c.moveTo(x, y - 6); c.lineTo(x + 5, y + 4); c.lineTo(x - 5, y + 4); c.closePath(); c.fill(); }
  for (const v of vehicles.values()) {
    if (!v.alive || !v.vis.g.visible) continue;
    if (v.team !== team && (unmarked(v) || !(enemyNear(v) || (v.seen && heatView())))) continue;
    const [x, y] = mmP(v.pos.x, v.pos.z);
    c.save(); c.translate(x, y); c.rotate(-v.h + Math.PI);
    c.fillStyle = v.vid === myVid ? '#fff' : v.team === team ? (v.team ? '#8fb8e0' : '#c2d27a') : '#ff5a46';
    if (v.type === 'plane') { c.beginPath(); c.moveTo(0, -8); c.lineTo(6, 6); c.lineTo(-6, 6); c.closePath(); c.fill(); }
    else if (v.type === 'ship') c.fillRect(-3, -9, 6, 18);
    else if (v.type === 'tank') c.fillRect(-4, -5, 8, 10);
    else { c.beginPath(); c.moveTo(0, -5); c.lineTo(4, 0); c.lineTo(0, 5); c.lineTo(-4, 0); c.closePath(); c.fill(); }
    if (v.vid === myVid) { c.strokeStyle = '#111'; c.lineWidth = 1.5; c.stroke(); }
    c.restore();
    if (v.attackedAt && performance.now() - v.attackedAt < 4000 && v.team === team) { const k = ((performance.now() - v.attackedAt) / 700) % 1; c.strokeStyle = `rgba(255,70,50,${1 - k})`; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 5 + k * 12, 0, TAU); c.stroke(); }
  }
  for (const s of shots) if (s.k === 'icbm') { const [x, y] = mmP(s.target.x, s.target.z), [mx, my] = mmP(s.pos.x, s.pos.z); const pr = 8 + (performance.now() / 120) % 14;
    c.strokeStyle = '#ff3a26'; c.lineWidth = 3; c.beginPath(); c.arc(x, y, pr, 0, TAU); c.stroke(); c.fillStyle = '#ff3a26'; c.beginPath(); c.arc(x, y, 4, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.fillRect(mx - 3, my - 3, 6, 6); }
  const tv = myVehicle(); if (tv && tv.tmode) { const [x, y] = mmP(tv.tgt.x, tv.tgt.z); c.strokeStyle = '#ffb03a'; c.lineWidth = 2; c.beginPath(); c.moveTo(x - 9, y); c.lineTo(x + 9, y); c.moveTo(x, y - 9); c.lineTo(x, y + 9); c.stroke(); }
  drawOrderRoutesMini(c);
  // where my autopilot cars are heading
  for (const o of vehicles.values()) if (isAuto(o) && o.ai && o.ai.dest) {
    const [x, y] = mmP(o.ai.dest.x, o.ai.dest.z), [ox, oy] = mmP(o.pos.x, o.pos.z);
    c.strokeStyle = 'rgba(255,176,58,.6)'; c.setLineDash([3, 4]); c.lineWidth = 1.5; c.beginPath(); c.moveTo(ox, oy); c.lineTo(x, y); c.stroke(); c.setLineDash([]);
    c.strokeStyle = '#ffb03a'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 6, 0, TAU); c.moveTo(x - 10, y); c.lineTo(x + 10, y); c.moveTo(x, y - 10); c.lineTo(x, y + 10); c.stroke();
  }
  if (mode === 'cmd') { const [x, y] = mmP(cmd.x, cmd.z); const ww = cmd.h * 1.2 / (2 * MMX) * MMW; c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1.5; c.strokeRect(x - ww, y - ww * 0.7, ww * 2, ww * 1.4); }
}
mm.addEventListener('mousedown', e => {
  if (!inGame || mode !== 'cmd') return;
  const r = mm.getBoundingClientRect();
  cmdCenterOn((e.clientX - r.left) / r.width * 2 * MMX - MMX, (e.clientY - r.top) / r.height * 2 * MMZ - MMZ);
});

// ── messages ──
let centerTimer = 0;
function centerMsg(big, small = '', ms = 1800, color = '') {
  const c = $('center');
  c.innerHTML = `<span style="color:${color}">${esc(big)}</span>${small ? `<small>${esc(small)}</small>` : ''}`;
  c.style.opacity = 1;
  clearTimeout(centerTimer); centerTimer = setTimeout(() => c.style.opacity = 0, ms);
}
function feed(html) { const d = document.createElement('div'); d.innerHTML = html; $('feed').prepend(d); setTimeout(() => d.remove(), 6000); while ($('feed').children.length > 6) $('feed').lastChild.remove(); }
function logMsg(html) { const d = document.createElement('div'); d.innerHTML = html; $('log').prepend(d); setTimeout(() => d.remove(), 5000); while ($('log').children.length > 5) $('log').lastChild.remove(); }
function nameOf(id) { const p = room && room.players.find(q => q.id === id); return p ? esc(p.name) : '???'; }
function floatText(pos, text) {
  const p = project(pos); if (!p) return;
  const d = document.createElement('div'); d.className = 'dmgnum'; d.textContent = text;
  d.style.left = p[0] + 'px'; d.style.top = p[1] + 'px';
  $('markers').appendChild(d); setTimeout(() => d.remove(), 1100);
}
function renderBoard() {
  if (!room) return;
  const head = '<tr><th>БОЕЦ</th><th class="n">УНИЧТОЖИЛ</th><th class="n">УРОН</th><th class="n">ПОТЕРЬ</th></tr>';
  const rows = ps => ps.sort((a, b) => b.kills - a.kills || b.dmg - a.dmg).map(p => `<tr class="${p.id === myId ? 'me' : ''}"><td>${esc(p.name)}${p.vid ? ' <span style="color:var(--dim);font-size:9px">' + TYPE_ICON[(vehicles.get(p.vid) || {}).type] + '</span>' : ''}</td><td class="n">${p.kills}</td><td class="n">${p.dmg}</td><td class="n">${p.deaths}</td></tr>`).join('');
  $('board').innerHTML = [0, 1].map(tm => `<div style="font-size:10px;letter-spacing:.25em;color:${tm ? 'var(--b)' : 'var(--a)'};margin:${tm ? 14 : 0}px 0 4px">${tm ? 'БРАВО' : 'АЛЬФА'} · ${room.tickets[tm]}</div><table>${head}${rows(room.players.filter(p => p.team === tm))}</table>`).join('');
}

// ═══════════ NETWORK EVENTS ═══════════
let roomRecv = 0;
socket.on('room', r => {
  room = r;
  roomRecv = performance.now();
  if (r.state === 'lobby' && !inGame && !$('result').classList.contains('on')) showScreen(myId ? 'lobby' : 'menu');
  if (!myId) return;
  if (resumeAfterLoad) resumeRoom();
  renderLobby();
  if (inGame) {
    syncVehicles(); syncAnimals();
    if (r.hangars) for (const h of r.hangars) applyHangar(h);
    // the server dropped me out of my vehicle (e.g. it was destroyed)
    const p = me();
    if (mode === 'drive' && p && p.vid !== myVid && !(vehicles.get(myVid) || {}).dead) goCommander(myVehicle());
    if (mode === 'cmd') renderCmdList();
  }
  if ($('board').classList.contains('on')) renderBoard();
});
function resumeRoom() {
  if (!resumeAfterLoad || !room || !myId || !me()) return;
  resumeAfterLoad = false;
  if (room.state !== 'playing') { showScreen('lobby'); return; }
  matchStartAt = 0; startPlaying(false);
  const p = me();
  if (p.vid) setTimeout(() => requestEnter(p.vid), 300);    // back into the same vehicle / seat
}
function startPlaying(fromStart) {
  const wk = room.seed + ':' + (room.map || 'valley');
  if (worldSeed !== wk) { applyMap(room.map); buildWorld(room.seed); worldSeed = wk; }
  inGame = true;
  showScreen(null);
  $('ui').classList.add('on');
  clearVehicles(); clearShots(); animKey = null;
  syncVehicles(); setupAnimals();
  try { warmup(); } catch (e) { console.error(e); }
  myVid = null; mode = 'cmd';
  document.body.classList.add('cmdv');
  const b = BASES[myTeam()];
  cmdCenterOn(b.x, b.z - 60, 560); cmd.x = cmd.tx; cmd.z = cmd.tz; cmd.h = 560;
  audio.setMusicVol(0.22);
  renderCmdList();
  centerMsg(fromStart ? 'ВЫБЕРИТЕ ТЕХНИКУ' : 'ВЫ В БОЮ', 'клик по своей технике — сесть в неё', 2600);
}
socket.on('matchStart', d => { matchStartAt = performance.now() + d.startAt; botMemReset(); startPlaying(true); });
socket.on('lateJoin', () => { matchStartAt = 0; startPlaying(false); });
socket.on('vspawn', d => {
  const v = vehicles.get(d.vid); if (!v) return;
  const rv = room.vehicles.find(x => x.vid === d.vid);
  resetVehicle(v, rv || { spawn: { x: v.pos.x, z: v.pos.z, yaw: v.h }, max: v.max });
  v.driver = null; v.crashSent = false;
  if (v.team === myTeam()) logMsg(`${TYPE_ICON[v.type]} ${vName(v)} снова на базе`);
});
const dmgAcc = new Map();
// ── repair hangars ──
function applyHangar(h) {
  const hg = world && world.hangars && world.hangars.find(q => q.team === h.team); if (!hg) return;
  const wasUp = hg.hp > 0;
  hg.hp = h.hp; hg.max = h.max; hg.busy = h.busy; hg.prog = h.prog;
  if (wasUp && hg.hp <= 0) {                 // collapse: roof gone, scorched, smoking
    hg.roof.visible = false;
    hg.g.traverse(o => { if (o.material && o.material.color) { o.material = o.material.clone(); o.material.color.multiplyScalar(0.35); } });
    for (const b of world.boxes) if (b.hangar === hg.team && b.y0 > BASE_Y + 5) b.y1 = b.y0 = -999;
    hg.downAt = performance.now();
    particles.explosion(new THREE.Vector3(hg.x, BASE_Y + 8, hg.z), 3); audio.at('explosion', new THREE.Vector3(hg.x, BASE_Y + 8, hg.z), 2, 0.8, 4000);
  }
}
socket.on('hangar', h => applyHangar(h));
socket.on('hangarDown', d => {
  const mine = d.team === myTeam();
  centerMsg(mine ? 'РЕМОНТНЫЙ АНГАР УНИЧТОЖЕН' : 'ВРАЖЕСКИЙ АНГАР УНИЧТОЖЕН', mine ? 'ремонта больше нет' : (d.by === myId ? 'отличная работа' : ''), 3000, mine ? '#ff7a68' : '#9bff7a');
});
socket.on('heal', d => {
  const v = vehicles.get(d.vid); if (!v) return;
  v.hp = d.hp; const rv = room && room.vehicles.find(x => x.vid === d.vid); if (rv) rv.hp = d.hp;
  v.repairProg = d.prog; v.repairAt = performance.now();
  if (Math.random() < 0.6) { particles.heal(v.pos); particles.spark(_v1.copy(v.pos).setY(v.pos.y + 1.5 + Math.random())); }
});
socket.on('repair', d => {
  const v = vehicles.get(d.vid); if (!v || v.team !== myTeam()) return;
  if (d.state === 'hit') {                      // shot while in the hangar: no repair for a minute from the last hit
    const first = !(v.repairBlock > performance.now());
    v.repairBlock = performance.now() + 60000; v.repairProg = 0;
    if (first && d.vid === myVid) { logMsg('Ремонт остановлен: машина под обстрелом — 60 с'); audio.tone(180, 0.2, 0.06); }
    return;
  }
  if (d.state === 'start') logMsg('Ремонт: <b>' + vName(v) + '</b> — 60 с');
  else if (d.state === 'done') { logMsg('Отремонтирован: <b>' + vName(v) + '</b>'); if (d.vid === myVid) { audio.play('energy', 0.7); centerMsg('РЕМОНТ ЗАВЕРШЁН', '', 1500, '#9bff7a'); } }
  else if (d.state === 'left' && d.vid === myVid) logMsg('Ремонт прерван — машина выехала из ангара');
  if (d.state !== 'start') v.repairProg = 0;
});
socket.on('dmg', d => {
  const v = vehicles.get(d.vid); if (!v) return;
  v.hp = d.hp;
  if (v.bot && d.by && d.dmg > 0 && d.kind !== 'repair') {         // a bot was hit: it knows where from, and so do its friends
    const p = room && room.players.find(q => q.id === d.by), kv = p && vehicles.get(p.vid);
    if (kv && kv.alive && kv.team !== v.team) { if (v.ai) { v.ai.hitBy = kv; v.ai.hitAt = performance.now(); } if (!isAirborne(kv)) botNoteThreat(v.team, kv); }
  }
  const rv = room && room.vehicles.find(x => x.vid === d.vid); if (rv) rv.hp = d.hp;
  if (d.kind === 'repair') { if (d.vid === myVid && Math.random() < 0.3) particles.heal(v.pos); return; }
  const pt = d.pt ? new THREE.Vector3(...d.pt) : v.pos.clone();
  if (d.vid === myVid) {
    shake = Math.max(shake, d.dmg > 10 ? 0.8 : 0.2);
    if (d.dmg > 4) { audio.play('hit', 0.9, 0, 0.8); const f = $('flash'); f.style.transition = 'none'; f.style.boxShadow = 'inset 0 0 160px rgba(220,40,30,.55)'; requestAnimationFrame(() => { f.style.transition = 'box-shadow .5s'; f.style.boxShadow = 'inset 0 0 160px rgba(220,40,30,0)'; }); }
  }
  if (v.team === myTeam() && d.vid !== myVid && !v.driver && d.dmg > 0 && v.type !== 'gunner') {
    const sh = d.by && room && room.players.find(q => q.id === d.by);
    if (!sh || sh.team !== v.team) { const a = ownAcc.get(d.vid) || { n: 0, t: performance.now() }; a.n += d.dmg; ownAcc.set(d.vid, a); }
  }
  if (d.by === myId) { const a = dmgAcc.get(d.vid) || { n: 0, pt, t: performance.now() }; a.n += d.dmg; a.pt = pt; dmgAcc.set(d.vid, a); }
});
const ownAcc = new Map();
let ownAlarmT = 0;
function flushDamage(now) {
  for (const [vid, a] of ownAcc) {
    if (now - a.t < 900) continue;
    const v = vehicles.get(vid); ownAcc.delete(vid);
    if (!v) continue;
    logMsg(`<span style="color:#ff5a46;font-weight:800">⚠ АТАКУЮТ</span> <b>${vName(v)}</b> <span style="color:#ffcf6a">−${a.n}</span> <span style="color:var(--dim)">${Math.max(0, Math.round(v.hp))} HP</span>`);
    if (now - ownAlarmT > 6000) { ownAlarmT = now; audio.play('hit', 0.35, 0, 1.4); }
    v.attackedAt = now;
  }
  for (const [vid, a] of dmgAcc) {
    if (now - a.t < 300) continue;
    const v = vehicles.get(vid);
    floatText(a.pt, '−' + a.n);
    if (a.n >= 5 && v) logMsg(`Попадание: <b style="color:#ff7a68">${vName(v)}</b> <span style="color:#ffcf6a">−${a.n}</span>`);
    dmgAcc.delete(vid);
  }
}
socket.on('vdead', d => {
  const v = vehicles.get(d.vid); if (!v) return;
  botNoteDeath(v, d.by);
  destroyVis(v);
  const mine = d.vid === myVid;
  v.driver = null; v.gunner = null;
  const how = d.how === 'water' ? 'утонул' : d.how === 'abandon' ? 'брошен' : d.how === 'crash' ? 'разбился' : d.how === 'sam' ? 'сбит ПВО' : d.how === 'fpv' ? 'взорвался' : d.how === 'icbm' ? 'ракетный удар' : d.how === 'goose' ? 'гусь-снайпер' : '';
  const vic = `<b style="color:${TEAM_CSS[v.team]}">${TYPE_ICON[v.type]} ${d.driver ? nameOf(d.driver) : vName(v)}</b>`;
  feed(d.by ? `<b style="color:${TEAM_CSS[1 - v.team]}">${nameOf(d.by)}</b><span class="x">✕</span>${vic}` : `${vic}<span class="x">${how || '✕'}</span>`);
  if (d.by === myId) centerMsg('УНИЧТОЖЕН', vName(v).toUpperCase(), 1500, '#ff7a68');
  if (mine) {
    centerMsg(vName(v).toUpperCase() + ' ПОТЕРЯН', d.by ? 'уничтожил ' + nameOf(d.by) : how, 2500, '#ff7a68');
    audio.engineOff();
    setTimeout(() => { if (myVid === d.vid) goCommander(v); }, 2800);
  }
});
socket.on('matchEnd', d => {
  const won = d.winner === myTeam();
  if (won) audio.play('victory', 0.9);
  setTimeout(() => {
    document.exitPointerLock && document.exitPointerLock();
    $('resTitle').textContent = d.winner === -1 ? 'НИЧЬЯ' : won ? 'ПОБЕДА' : 'ПОРАЖЕНИЕ'; $('resTitle').style.color = won ? 'var(--acc)' : '#e0503f';
    $('resSub').textContent = `Осталось машин: АЛЬФА ${d.tickets[0]} · БРАВО ${d.tickets[1]}`;
    const head = '<tr><th>БОЕЦ</th><th class="n">УНИЧТОЖИЛ</th><th class="n">УРОН</th><th class="n">ПОТЕРЬ</th></tr>';
    const rows = [...room.players].sort((a, b) => b.kills - a.kills || b.dmg - a.dmg).map(p => `<tr class="${p.id === myId ? 'me' : ''}"><td style="text-align:left">${esc(p.name)} <span style="color:${p.team ? 'var(--b)' : 'var(--a)'};font-size:9px">${p.team ? 'БРАВО' : 'АЛЬФА'}</span></td><td class="n">${p.kills}</td><td class="n">${p.dmg}</td><td class="n">${p.deaths}</td></tr>`).join('');
    $('resTable').innerHTML = `<table>${head}${rows}</table>`;
    $('resAgain').style.display = $('resLobby').style.display = isHost() ? '' : 'none';
    $('resWait').textContent = isHost() ? '' : 'Ожидание хоста…';
    showScreen('result');
  }, 1500);
});
socket.on('spent', d => { const v = vehicles.get(d.vid); if (v) feed(`<b style="color:${TEAM_CSS[v.team]}">${TYPE_ICON.icbm} SS-27</b><span class="x">без ракет · вне игры</span>`); });
socket.on('lobby', () => { leaveGame(); showScreen('lobby'); renderLobby(); });
socket.on('left', d => { if (inGame) feed(`<span style="color:var(--dim)">${esc(d.name)} вышел</span>`); });
socket.on('chat', d => {
  const el = document.createElement('div');
  el.innerHTML = `<b style="color:${TEAM_CSS[d.team] || 'var(--acc)'}">${esc(d.name)}:</b> ${esc(d.text)}`;
  $('chatlog').appendChild(el);
  while ($('chatlog').children.length > 6) $('chatlog').firstChild.remove();
  setTimeout(() => { el.style.opacity = 0; setTimeout(() => el.remove(), 1000); }, 9000);
});
// ── dropped connection: the game reconnects by itself and takes my place (and my vehicle) back ──
let wasDisconnected = false;
socket.on('disconnect', reason => {
  if (!myId) return;
  wasDisconnected = true;
  if (reason === 'io server disconnect') socket.connect();          // the server closed us: dial again anyway
  centerMsg('СВЯЗЬ ПРЕРВАНА', 'переподключение…', 99999, '#e3a53c');
});
socket.on('connect', () => {
  if (resumeAfterLoad && !myId) {           // the page was reloaded: take my place in the game back
    socket.emit('rejoin', myToken, r => {
      if (!r || !r.ok) { resumeAfterLoad = false; keepToken(null); $('err').textContent = 'Игра ' + urlCode + ' уже закрыта'; return; }
      myId = r.id;
      if (room && room.code === r.code) resumeRoom();
    });
    return;
  }
  if (!wasDisconnected || !myToken) return;
  wasDisconnected = false;
  socket.emit('rejoin', myToken, r => {
    if (!r || !r.ok) { centerMsg('СОЕДИНЕНИЕ ПОТЕРЯНО', 'Игра на сервере закончилась — обновите страницу', 99999, '#ff7a68'); return; }
    const old = myId; myId = r.id;
    for (const v of vehicles.values()) { if (v.driver === old) v.driver = myId; if (v.gunner === old) v.gunner = myId; if (v.auto === old) v.auto = myId; }
    centerMsg('СВЯЗЬ ВОССТАНОВЛЕНА', '', 1500, '#9bff7a');
  });
});
socket.on('away', d => { if (d.id !== myId) logMsg('<b>' + esc(d.name) + '</b> — связь прервана, ждём…'); });
socket.on('rejoined', d => { if (d.id !== myId) logMsg('<b>' + esc(d.name) + '</b> вернулся'); });
function leaveGame() {
  inGame = false; myVid = null; mode = 'cmd';
  $('ui').classList.remove('on'); $('warn').style.display = 'none'; document.body.classList.remove('cmdv');
  clearVehicles(); clearShots(); clearAnimals();
  audio.engineOff(); audio.setMusicVol(0.3);
  quietUnlock = true; document.exitPointerLock && document.exitPointerLock();
}

// ═══════════ MAIN LOOP ═══════════
// ── base alarm: an enemy machine on my side of the map, from the town nearest to my base inwards ──
let baseAlarm = false;
const inMyBase = new Set();
function updateBaseAlarm(now) {
  let n = 0;
  if (inGame && world && room && room.state === 'playing' && now >= matchStartAt) {
    const t = myTeam(), B = BASES[t];
    for (const o of vehicles.values()) {
      if (o.team === t || isUav(o) || !o.alive || o.dead) { inMyBase.delete(o.vid); continue; }   // the UAV comes and goes unannounced
      if ((t ? o.pos.x : -o.pos.x) > ASSAULT_X) n++;
      // inside the base itself — driven by a player, or sent there by a commander's order / the L9 autopilot
      const inside = Math.hypot(o.pos.x - B.x, o.pos.z - B.z) < BASE_R + (inMyBase.has(o.vid) ? 60 : 30);
      if (inside && !inMyBase.has(o.vid)) {
        inMyBase.add(o.vid);
        centerMsg('ВАШУ БАЗУ ЗАХВАТЫВАЮТ!', vName(o) + ' противника въехал на вашу базу', 5000, '#ff5a46');
        logMsg('<b style="color:#ff7a68">' + vName(o) + '</b> противника на вашей базе');
        audio.tone(980, 0.25, 0.08);
      } else if (!inside) inMyBase.delete(o.vid);
    }
  }
  if (n) n += inMyBase.size;
  if (n && !baseAlarm && !inMyBase.size) centerMsg('ВАШУ БАЗУ ЗАХВАТЫВАЮТ!', 'противник на вашей территории', 5000, '#ff5a46');
  baseAlarm = n > 0;
  audio.siren(baseAlarm);
}
let last = performance.now(), menuAngle = 0, listT = 0;
// ── graphics quality: «АВТО» starts from what the graphics card can take and steps down when frames get slow ──
function saveGfx() { try { localStorage.setItem('df_gfx', GFX.auto ? 'auto' : GFX_LEVELS[GFX.level].id); if (GFX.auto) localStorage.setItem('df_gfx_auto', GFX_LEVELS[GFX.level].id); } catch (e) {} }
{
  let want = 'auto', last = null; try { want = localStorage.getItem('df_gfx') || 'auto'; last = localStorage.getItem('df_gfx_auto'); } catch (e) {}
  const byId = id => GFX_LEVELS.findIndex(l => l.id === id);
  let gpu = ''; try { const gl = renderer.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'); gpu = x ? String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)) : ''; } catch (e) {}
  const guess = MOBILE ? 0 : /Intel|Mali|Adreno|PowerVR|Basic Render|SwiftShader|llvmpipe|Radeon\(TM\) Graphics|Vega \d\b/i.test(gpu) ? 1 : 2;
  GFX.onLevel = () => { if (world && world.treeState) for (const im of world.treeState.far) im.castShadow = !!GFX.treeShadow; for (const b of document.querySelectorAll('.gfxq button')) b.classList.toggle('on', b.dataset.q === (GFX.auto ? 'auto' : GFX_LEVELS[GFX.level].id)); };
  const st = document.createElement('style'); st.textContent = `.gfxq{margin-top:16px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}.gfxq b{flex-basis:100%;font-size:10px;letter-spacing:.18em;opacity:.6}.gfxq button{flex:1;padding:9px 6px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.05);color:inherit;font:800 9px Unbounded,system-ui;letter-spacing:.04em;cursor:pointer}.gfxq button:hover{background:rgba(255,255,255,.12)}.gfxq button.on{background:var(--acc);border-color:var(--acc);color:#14160f}`; document.head.appendChild(st);
  for (const sel of ['#pause .card', '#menu .card']) { const card = document.querySelector(sel); if (!card) continue; const d = document.createElement('div'); d.className = 'gfxq';
    d.innerHTML = '<b>ГРАФИКА</b>' + [['auto', 'АВТО'], ...GFX_LEVELS.map(l => [l.id, l.name])].map(([id, n]) => `<button type="button" data-q="${id}">${n}</button>`).join(''); card.appendChild(d);
    d.onclick = e => { const q = e.target.dataset && e.target.dataset.q; if (!q) return; if (q === 'auto') GFX.setLevel(guess, true); else GFX.setLevel(byId(q), false); saveGfx(); }; }
  if (want !== 'auto' && byId(want) >= 0) GFX.setLevel(byId(want), false); else GFX.setLevel(last && byId(last) >= 0 ? Math.min(guess, byId(last)) : guess, true);
}
// keep the frame rate up: if frames get slow, draw fewer pixels (and go back up when there is room)
const RES_STEPS = (MOBILE ? [1, 0.85, 0.72, 0.62, 0.55, 0.5] : [1.5, 1.25, 1, 0.85, 0.72, 0.62]).filter(r => r <= Math.max(1, Math.min(devicePixelRatio, 1.5)) + 1e-6);
let resI = 0, resAcc = 0, resN = 0, resHold = 0;
function adaptRes(dt) {
  if (document.hidden || dt <= 0) return;
  resAcc += dt; resN++; resHold -= dt;
  if (resAcc < 2) return;
  const avg = resAcc / resN; resAcc = 0; resN = 0;
  if (avg > 0.021 && GFX.auto && GFX.level > 0 && RES_STEPS[resI] <= 1) { GFX.setLevel(GFX.level - 1, true); saveGfx(); resHold = 20; return; }   // already at plain resolution: drop to a lighter quality level first
  if (avg > 0.021 && resI < RES_STEPS.length - 1) resI++;                    // under ~48 fps: one step down
  else if (avg < 0.0125 && resI > 0 && resHold <= 0) resI--;                // over 80 fps: one step back up
  else return;
  resHold = 20;
  renderer.setPixelRatio(RES_STEPS[resI]); renderer.setSize(innerWidth, innerHeight, false);
  shadowEvery = resI >= 2 ? 2 : 1;          // two steps down: the shadows are redrawn every other frame
}
// the shadow map costs a second pass over everything near the camera; on a slow computer it is redrawn every other frame
let shadowEvery = 1, shadowN = 0;
renderer.shadowMap.autoUpdate = false;
function shadowTick() { shadowN++; renderer.shadowMap.needsUpdate = shadowEvery === 1 || shadowN % shadowEvery === 0; }
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (inGame) adaptRes(dt);
  if (apPick) drawApMap();
  updateStorm(dt);
  waterUniforms.uTime.value = now / 1000;
  updateBaseAlarm(now);
  if (inGame && world) {
    for (const v of vehicles.values()) { if (isAuto(v)) { if (v.bot) botDrive(v, dt); else if (!v.order && !isUav(v)) autoDrive(v, dt); zoneWall(v); } else if (v.vid !== myVid || mySeat === 1) updateRemote(v, dt, now); }
    updateOrders(dt);
    if (mode === 'drive') { const v = myVehicle(); if (v && v.alive) updateAim(v); }
    updateMe(dt, now);
    for (const v of vehicles.values()) {
      if (!v.vis.g.visible) continue;
      if (v.dead) updateDead(v, dt);
      else if (v.alive && v.hp / v.max < 0.35) { v.smokeT -= dt; if (v.smokeT <= 0) { v.smokeT = 0.25; particles.smoke(_v1.copy(v.pos).setY(v.pos.y + 2.5), true); } }
      if (v.alive && (v.type === 'tank' || v.type === 'jeep' || v.type === 'moto' || v.type === 'icbm') && Math.abs(v.speed) > 3 && Math.random() < Math.min(0.5, Math.abs(v.speed) * 0.03) && v.pos.y < H(v.pos.x, v.pos.z) + 1.5 && v.pos.distanceToSquared(camera.position) < 360000) {
        const b = v.speed > 0 ? -1 : 1, sd = Math.random() < 0.5 ? -1 : 1, L = v.type === 'moto' ? 0.8 : 3, Wd = v.type === 'moto' ? 0 : 1.4, sn = Math.sin(v.h), cs = Math.cos(v.h);
        particles.trackDust(v.pos.x + sn * L * b + cs * Wd * sd, H(v.pos.x, v.pos.z), v.pos.z + cs * L * b - sn * Wd * sd, sn * v.speed * 0.25, cs * v.speed * 0.25, v.type === 'tank' || v.type === 'icbm' ? 1 : 0.55);
      }
      if (v.alive && v.type === 'ship' && Math.abs(v.speed) > 2 && Math.random() < 0.4) particles.wake(_v1.copy(v.pos).addScaledVector(fwd(v.h, 0, _v2), -22), 1.4);
      if (v.alive && (v.type === 'jeep' || v.type === 'gunner' || v.type === 'soldier' || v.type === 'moto') && v.f1 && v.vid !== myVid && Math.random() < 0.5) { v.vis.g.updateMatrixWorld(true); particles.mgflash(v.vis.tip.getWorldPosition(_v1), fwd(v.aimYaw, v.aimPitch, _v2)); }
      updateVis(v, dt);
    }
    updateSamSites(dt, now);
    updateSams(dt);
    updateShots(dt);
    updateAnimals(dt, now);
    updateSpotting(dt);
    updateGrass(); updateTrees(); updateRuins();
    for (const r of world_radars) r.rotation.y += dt * 1.5;
    if (mode === 'drive') updateDriveCam(dt); else updateCmd(dt);
    if (uavCam) updateUavCam(dt);
    updateMarkers(); updateAnimalMarker();
    flushDamage(now);
    updateTopBar(); drawMinimap();
    if (mode === 'drive') updateBottom();
    listT -= dt; if (listT <= 0 && mode === 'cmd') { listT = 1; renderCmdList(); }
  } else {
    menuAngle += dt * 0.04;
    if (!world) { applyMap(MAP_ID); buildWorld(1); worldSeed = null; }
    camera.position.set(-1200 + Math.sin(menuAngle) * 420, 160, 60 + Math.cos(menuAngle) * 420);
    camera.lookAt(-1200, 10, 60);
    setShadowSize(450); placeSun(-1200, 0, 60);
    updateGrass(); updateTrees(); updateRuins();
  }
  particles.update(dt, camera); updateFlares(dt);
  drawHud(now, dt);
  shadowTick();
  GFX.render(dt, now);
}
requestAnimationFrame(frame);

// ═══════════ PHONES AND TABLETS: touch controls, full screen ═══════════
// Left thumb: a floating stick (W/A/S/D). Right thumb: drag anywhere to look and aim (the fire buttons aim too while held).
// Buttons change with the machine. Commander view: drag to pan, pinch to zoom, tap a machine to get in (or to select it
// in «Приказ» mode), tap the ground to send the selected ones there.
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
let tcFullOff = false;
function isFull() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function goFull() {
  const el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!rq || isFull()) return;
  try {
    const p = rq.call(el, { navigationUI: 'hide' });
    const lock = () => { try { const o = screen.orientation; if (o && o.lock) o.lock('landscape').catch(() => {}); } catch (e) {} };
    if (p && p.then) p.then(lock).catch(() => {}); else lock();
  } catch (e) {}
}
function toggleFull() {
  if (isFull()) { tcFullOff = true; (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
  else { tcFullOff = false; goFull(); }
}
const vkey = (code, down) => dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true, cancelable: true }));
// turn the view by a finger's movement (the same as the mouse when it is captured)
function lookBy(dx, dy) {
  const v = myVehicle();
  if (v && v.tmode) { const k = v.tzoom / innerHeight * 1.5; v.tgt.x = Math.max(-MAP_X, Math.min(MAP_X, v.tgt.x + dx * k)); v.tgt.z = Math.max(-MAP_Z, Math.min(MAP_Z + 300, v.tgt.z + dy * k)); return; }
  const s = (sniper ? 0.0016 : zoom ? 0.0018 : 0.0058) * (v && v.type === 'plane' ? 0.8 : 1);
  camYaw -= dx * s;
  camPitch = Math.max(sniper ? -0.45 : -1.2, Math.min(sniper ? 0.4 : 1.2, camPitch - dy * s));
}
if (MOBILE) {
  const tc = document.createElement('div'); tc.id = 'tc'; document.body.appendChild(tc);
  const stick = document.createElement('div'); stick.className = 'tcstick'; stick.innerHTML = '<i></i>'; tc.appendChild(stick);
  const knob = stick.firstChild;
  // buttons: [id, label, where (css class), when shown, press, release, aims while held]
  const T = v => v ? v.type : '', heli = v => isHeli(v);
  const BTN = [
    ['fire', v => T(v) === 'tank' ? 'ОГОНЬ' : T(v) === 'ship' ? 'ЗАЛП' : T(v) === 'icbm' ? 'ПУСК' : T(v) === 'drone' ? 'ВЗРЫВ' : T(v) === 'plane' ? 'ПУШКА' : 'ОГОНЬ', 'big', v => !!v, () => { mouseFire = true; }, () => { mouseFire = false; }, true],
    ['alt', v => T(v) === 'tank' ? (sniper ? 'ОБЗОР' : 'ПРИЦЕЛ') : heli(v) ? 'HELL-FIRE' : 'РАКЕТЫ', 'b2', v => T(v) === 'plane' && v.skin !== 'b2' || T(v) === 'ship' || T(v) === 'tank', () => { const v = myVehicle(); if (v && v.type === 'tank') sniper = !sniper; else mouseAlt = true; }, () => { mouseAlt = false; }, true],
    ['bomb', v => heli(v) ? 'HYDRA' : 'БОМБА', 'b3', v => T(v) === 'plane' && !isUav(v), () => vkey('Space', true), () => vkey('Space', false), true],
    ['flare', () => 'ЛОВУШ-КИ', 'b4', v => T(v) === 'plane' && v.air, () => vkey('KeyF', true), () => vkey('KeyF', false)],
    ['up', () => '▲', 'b5', v => heli(v), () => vkey('KeyE', true), () => vkey('KeyE', false)],
    ['down', () => '▼', 'b6', v => heli(v), () => vkey('KeyR', true), () => vkey('KeyR', false)],
    ['ap', () => 'АВТО-ПИЛОТ', 'b4', v => v && v.skin === 'l9' && !mySeat, () => vkey('KeyP', true), () => vkey('KeyP', false)],
    ['exit', () => 'ВЫЙТИ', 'tl1', v => !!v, () => vkey('KeyX', true), () => vkey('KeyX', false)],
    ['upcmd', () => 'КАРТА', 'tl2', v => !!v && !((T(v) === 'plane' || T(v) === 'drone') && v.air), () => leaveVehicle(false), null],
    ['strat', () => stratOn ? 'ПРИКАЗ ✓' : 'ПРИКАЗ', 'tl1', v => !v && mode === 'cmd', () => setStrat(!stratOn), null],
    ['board', () => 'СЧЁТ', 'tr2', () => true, () => vkey('Tab', true), () => vkey('Tab', false)],
    ['menu', () => '☰', 'tr1', () => true, () => { $('pLobbyBtn').style.display = isHost() ? '' : 'none'; showScreen($('pause').classList.contains('on') ? null : 'pause'); }, null],
    ['full', () => '⛶', 'tr3', () => !STANDALONE && !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen), toggleFull, null],
  ];
  const els = {}, held = new Map();      // pointerId → { kind: 'stick'|'look'|'btn'|'pan', ... }
  for (const [id, , cls] of BTN) { const b = document.createElement('button'); b.className = 'tcb ' + cls; b.dataset.id = id; tc.appendChild(b); els[id] = b; }
  const btnOf = id => BTN.find(b => b[0] === id);
  const tick = () => {
    const v = inGame && mode === 'drive' ? myVehicle() : null;
    tc.classList.toggle('on', inGame); tc.classList.toggle('drive', !!v);
    if (inGame) locked = mode === 'drive';
    for (const [id, label, , when] of BTN) { const show = inGame && when(v); els[id].style.display = show ? '' : 'none'; if (show) { const t = label(v); if (els[id].textContent !== t) els[id].textContent = t; } }
    $('tcRot').classList.toggle('on', inGame && innerHeight > innerWidth * 1.05);
  };
  setInterval(tick, 150);
  const rot = document.createElement('div'); rot.id = 'tcRot'; rot.innerHTML = '<b>⟳</b>Поверните телефон горизонтально'; document.body.appendChild(rot);
  // pointers
  const pinch = () => { const p = [...held.values()].filter(h => h.kind === 'pan'); return p.length >= 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0; };
  tc.addEventListener('pointerdown', e => {
    if (!inGame) return;
    e.preventDefault(); audio.unlock();
    const b = e.target.closest && e.target.closest('.tcb');
    try { tc.setPointerCapture(e.pointerId); } catch (er) {}
    if (b) {
      const def = btnOf(b.dataset.id); b.classList.add('down');
      held.set(e.pointerId, { kind: 'btn', id: def[0], el: b, x: e.clientX, y: e.clientY, aim: !!def[6] });
      def[4] && def[4]();
      return;
    }
    if (mode === 'cmd') {
      held.set(e.pointerId, { kind: 'pan', x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: false });
      const d = pinch(); if (d) for (const h of held.values()) h.pinch0 = d, h.th0 = cmd.th;
      return;
    }
    if (e.clientX < innerWidth * 0.42 && ![...held.values()].some(h => h.kind === 'stick')) {
      held.set(e.pointerId, { kind: 'stick', x0: e.clientX, y0: e.clientY, keys: {} });
      stick.style.display = 'block'; stick.style.left = e.clientX + 'px'; stick.style.top = e.clientY + 'px'; knob.style.transform = '';
    } else held.set(e.pointerId, { kind: 'look', x: e.clientX, y: e.clientY });
  }, { passive: false });
  tc.addEventListener('pointermove', e => {
    const h = held.get(e.pointerId); if (!h) return;
    e.preventDefault();
    if (h.kind === 'stick') {
      const R = 60; let dx = e.clientX - h.x0, dy = e.clientY - h.y0; const L = Math.hypot(dx, dy);
      if (L > R) { dx *= R / L; dy *= R / L; }
      knob.style.transform = `translate(${dx}px,${dy}px)`;
      const want = { KeyW: dy < -R * 0.3, KeyS: dy > R * 0.3, KeyA: dx < -R * 0.32, KeyD: dx > R * 0.32 };
      for (const k in want) if (!!h.keys[k] !== want[k]) { h.keys[k] = want[k]; vkey(k, want[k]); }
    } else if (h.kind === 'look' || (h.kind === 'btn' && h.aim)) {
      lookBy(e.clientX - h.x, e.clientY - h.y); h.x = e.clientX; h.y = e.clientY;
    } else if (h.kind === 'pan') {
      const n = [...held.values()].filter(q => q.kind === 'pan').length;
      if (Math.hypot(e.clientX - h.x0, e.clientY - h.y0) > 10) h.moved = true;
      if (n >= 2) { h.x = e.clientX; h.y = e.clientY; const d = pinch(); if (d && h.pinch0) cmd.th = Math.max(180, Math.min(1500, h.th0 * h.pinch0 / d)); return; }
      const k = cmd.h / innerHeight * 1.6;
      cmd.tx -= (e.clientX - h.x) * k; cmd.tz -= (e.clientY - h.y) * k; h.x = e.clientX; h.y = e.clientY;
    }
  }, { passive: false });
  const release = e => {
    const h = held.get(e.pointerId); if (!h) return;
    held.delete(e.pointerId);
    if (h.kind === 'stick') { for (const k in h.keys) if (h.keys[k]) vkey(k, false); stick.style.display = 'none'; }
    else if (h.kind === 'btn') { h.el.classList.remove('down'); const def = btnOf(h.id); def[5] && def[5](); }
    else if (h.kind === 'pan' && !h.moved && performance.now() - h.t0 < 400 && mode === 'cmd' && held.size === 0) {
      // a tap in the commander view: the nearest own machine under the finger, else the ground
      mouseX = e.clientX; mouseY = e.clientY;
      let best = 52, hit = null;
      for (const v of vehicles.values()) {
        if (!v.alive || !v.vis.g.visible || v.team !== myTeam()) continue;
        const p = project(_v3.copy(v.pos).setY(v.pos.y + 2)); if (!p) continue;
        const d = Math.hypot(p[0] - mouseX, p[1] - mouseY); if (d < best) { best = d; hit = v; }
      }
      if (hit) { if (stratOn) stratClickVehicle(hit, true); else requestEnter(hit.vid); }
      else if (stratSel.size) { const gp = groundUnderMouse(); if (gp) issueOrder(gp); }
    }
  };
  tc.addEventListener('pointerup', release); tc.addEventListener('pointercancel', release);
  tc.addEventListener('contextmenu', e => e.preventDefault());
  // full screen on the first taps that start a game (browsers only allow it from a tap)
  document.addEventListener('pointerup', e => {
    if (tcFullOff || isFull() || STANDALONE) return;
    if (e.target.closest && e.target.closest('#createBtn, #gCreate, #joinBtn, #startBtn, .game, #resumeBtn')) goFull();
  }, true);
  document.addEventListener('fullscreenchange', () => { if (!isFull() && inGame) tcFullOff = true; });
  // iPhone: a real full screen only as an app on the home screen
  if (IOS && !STANDALONE) {
    const hint = document.createElement('div'); hint.className = 'ioshint';
    hint.innerHTML = '<b>iPhone:</b> для полного экрана нажмите «Поделиться» → «На экран «Домой»» и запускайте игру с иконки';
    const card = document.querySelector('#menu .card'); if (card) card.appendChild(hint);
  }
}
