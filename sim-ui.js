/* Battle simulator view. Uses globals from app.js, CalcEngine and SimEngine.
   Everything about a battle is an event in S.log; the live state is rebuilt by replaying it, so undo, manual
   overrides and the stat-narrowing all stay consistent with each other. */
(function () {
  'use strict';

  const KEY = 'pokemon-sim-state-v1';
  const STATUS_OPTS = [['', 'Healthy'], ['brn', 'Burned'], ['par', 'Paralyzed'], ['psn', 'Poisoned'], ['tox', 'Badly Poisoned'], ['slp', 'Asleep'], ['frz', 'Frozen']];
  const WEATHER_OPTS = [['', 'Clear'], ['sun', 'Sun'], ['rain', 'Rain'], ['sand', 'Sandstorm'], ['snow', 'Snow'], ['harsh-sun', 'Harsh Sunshine'], ['heavy-rain', 'Heavy Rain'], ['strong-winds', 'Strong Winds']];
  const TERRAIN_OPTS = [['', 'None'], ['electric', 'Electric'], ['grassy', 'Grassy'], ['misty', 'Misty'], ['psychic', 'Psychic']];
  const FIELD_TOGGLES = [['trickRoom', 'Trick Room'], ['gravity', 'Gravity'], ['magicRoom', 'Magic Room'], ['wonderRoom', 'Wonder Room']];
  const SIDE_TOGGLES = [['reflect', 'Reflect'], ['lightScreen', 'Light Screen'], ['auroraVeil', 'Aurora Veil'], ['friendGuard', 'Friend Guard'], ['stealthRock', 'Stealth Rock'], ['tailwind', 'Tailwind'],
    ['helpingHand', 'Helping Hand'], ['charge', 'Charge'], ['battery', 'Battery'], ['powerSpot', 'Power Spot'], ['steelySpirit', 'Steely Spirit'], ['toxicSpikes', 'Toxic Spikes'], ['stickyWeb', 'Sticky Web']];
  const WEATHER_SETTERS = { drought: 'sun', 'orichalcum-pulse': 'sun', drizzle: 'rain', 'sand-stream': 'sand', 'snow-warning': 'snow', 'desolate-land': 'harsh-sun', 'primordial-sea': 'heavy-rain', 'delta-stream': 'strong-winds' };
  const TERRAIN_SETTERS = { 'electric-surge': 'electric', 'hadron-engine': 'electric', 'grassy-surge': 'grassy', 'misty-surge': 'misty', 'psychic-surge': 'psychic' };
  const BOOST_KEYS = ['attack', 'defense', 'special-attack', 'special-defense', 'speed'];
  const SPREAD_TARGETS = new Set(['all-opponents', 'all-other-pokemon']);
  const esc = escapeHtml;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const clone = o => JSON.parse(JSON.stringify(o));
  const emptyBoosts = () => ({ attack: 0, defense: 0, 'special-attack': 0, 'special-defense': 0, speed: 0 });
  const emptyConds = () => ({ reflect: false, lightScreen: false, auroraVeil: false, friendGuard: false, stealthRock: false, spikes: 0, tailwind: false, helpingHand: false, charge: false, battery: false, powerSpot: false, steelySpirit: false, toxicSpikes: 0, stickyWeb: false });
  const typeColor = t => TYPE_COLORS[t] || '#777';

  // ----- moves that change the field, and simple deterministic move effects -----
  // Logging one of these updates the field automatically (with its usual duration); anything unusual can be corrected with an override.
  const WEATHER_MOVES = { 'sunny-day': 'sun', 'rain-dance': 'rain', sandstorm: 'sand', snowscape: 'snow', hail: 'snow', 'chilly-reception': 'snow' };
  const TERRAIN_MOVES = { 'electric-terrain': 'electric', 'grassy-terrain': 'grassy', 'misty-terrain': 'misty', 'psychic-terrain': 'psychic' };
  const ROOM_MOVES = { 'trick-room': 'trickRoom', gravity: 'gravity', 'magic-room': 'magicRoom', 'wonder-room': 'wonderRoom' };
  // slug -> [condition, whose side ('self' = the user's side, 'opp' = the other side), turns it lasts (0 = until changed)]
  const SIDE_MOVES = { tailwind: ['tailwind', 'self', 4], reflect: ['reflect', 'self', 5], 'light-screen': ['lightScreen', 'self', 5], 'aurora-veil': ['auroraVeil', 'self', 5],
    'helping-hand': ['helpingHand', 'self', 1], charge: ['charge', 'self', 0], 'stealth-rock': ['stealthRock', 'opp', 0], 'sticky-web': ['stickyWeb', 'opp', 0] };
  const CLEARS_OWN_HAZARDS = new Set(['rapid-spin', 'mortal-spin', 'tidy-up']);
  const BREAKS_SCREENS = new Set(['brick-break', 'psychic-fangs', 'raging-bull']);
  const isFieldMove = s => !!(WEATHER_MOVES[s] || TERRAIN_MOVES[s] || ROOM_MOVES[s] || SIDE_MOVES[s] || s === 'spikes' || s === 'toxic-spikes' || s === 'defog' || CLEARS_OWN_HAZARDS.has(s));
  // How a move picks its targets, from PokeAPI's move target (falls back to a built-in table when that data isn't loaded).
  function targetMode(slug) {
    if (isFieldMove(slug)) return 'field';
    const fx = SimMoves.get(slug);
    const t = (sim.extras.get(slug) || {}).target;
    if (!t) return fx.statWho === 'self' && !fx.ails.length ? 'self' : 'single';
    if (t === 'selected-pokemon' || t === 'selected-pokemon-me-first' || t === 'random-opponent' || t === 'specific-move' || t === 'user-or-ally') return 'single';
    if (t === 'all-opponents' || t === 'all-other-pokemon') return 'spread';
    if (t === 'ally') return 'ally';
    if (t === 'user') return 'self';
    return 'field';   // users-field, opponents-field, entire-field, user-and-allies, all-allies, all-pokemon, fainting-pokemon
  }

  const defaultState = () => ({ game: CHAMPIONS_VG, format: 'doubles', phase: 'setup', teamId: null, myTeam: [], foe: [0, 1, 2, 3, 4, 5].map(() => ({ name: null })), leadsMine: [], backMine: [], leadsFoe: [], log: [], autoResidual: true });
  let S = defaultState();
  const sim = { ready: false, roster: [], rosterMap: new Map(), extras: new Map(), loading: false, error: null };
  const UI = { open: {}, megaOpen: new Set(), composer: null, cell: null, edit: null, openPicker: null, matrix: null, matrixKey: '', inferCache: null, msg: '' };
  let root = null;

  const isChamp = () => S.game === CHAMPIONS_VG;
  const level = () => (isChamp() ? 50 : (S.format === 'singles' ? 100 : 50));
  const gameGen = () => { const g = GAMES.find(x => x.vg === S.game); return g && typeof g.gen === 'number' ? g.gen : 9; };
  const nActive = () => (S.format === 'singles' ? 1 : 2);
  const rosterMon = name => (name ? sim.rosterMap.get(name) || null : null);

  // ---------- persistence ----------
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* ignore */ } }
  function restore() {
    try {
      const raw = localStorage.getItem(KEY); if (!raw) return;
      const d = JSON.parse(raw);
      S = Object.assign(defaultState(), d);
      if (!Array.isArray(S.foe) || S.foe.length !== 6) S.foe = defaultState().foe;
      if (!GAMES.some(g => g.vg === S.game)) S.game = CHAMPIONS_VG;
    } catch (e) { console.warn('Could not restore battle', e); }
  }

  // ---------- data loading ----------
  async function applyGame(vg, keepBattle) {
    S.game = vg; sim.loading = true; sim.error = null; setStatus('Loading…'); render();
    try {
      const [list] = await Promise.all([getTeamGamePokemon(vg), loadEvolutionGraph(), loadMoveDictionary(), loadAbilityDictionary()]);
      applyEvolutionFlags(list);
      sim.roster = list; sim.rosterMap = new Map(list.map(p => [p.name, p]));
      sim.extras = snapshotMoveExtras() || new Map();
      if (!keepBattle) { S.myTeam = []; S.teamId = null; S.leadsMine = []; S.backMine = []; S.leadsFoe = []; S.log = []; S.foe = defaultState().foe; S.phase = 'setup'; }
      setStatus('');
    } catch (e) { console.error(e); sim.error = e.message; setStatus('Could not load data'); }
    sim.loading = false; UI.matrix = null; UI.inferCache = null;
    save(); render();
  }
  function setStatus(msg) { const e = root && root.querySelector('#sim-status'); if (e) e.textContent = msg; }

  // ---------- engine helpers ----------
  function engMove(slug, opts) {
    const info = moveDetails.get(slug) || {}, ex = sim.extras.get(slug) || {};
    let hits = 1;
    if (ex.minHits) hits = ex.minHits === ex.maxHits ? ex.minHits : 3;
    if (CalcEngine.FIXED_HITS[slug]) hits = CalcEngine.FIXED_HITS[slug];
    return {
      name: slug, label: formatName(slug), type: info.type || 'normal', category: info.damageClass || 'physical', bp: info.power || 0, hits: (opts && opts.hits) || hits,
      crit: !!(opts && opts.crit) || CalcEngine.ALWAYS_CRIT.has(slug), flags: new Set(ex.flags || []), hasSecondary: SimMoves.hasSecondary(slug),
      target: opts && opts.target !== undefined ? opts.target : (ex.target || null),
    };
  }
  const priorsCache = new Map();
  function priorsFor(name) {
    const k = name + '|' + S.format;
    if (!priorsCache.has(k)) priorsCache.set(k, SimEngine.priors(rosterMon(name), S.format));
    return priorsCache.get(k);
  }
  // ----- Mega Evolution -----
  // p.mega is the name of the Mega form a Pokémon has Mega Evolved into, or null/false if it hasn't. Nothing is ever
  // assumed: the user taps "Mega Evolve" (an event in the log) when it happens. Until then, Mega-capable Pokémon get
  // an extra "if it Mega Evolves" set of numbers, and only one Pokémon per side can Mega Evolve per battle.
  function stoneVariant(baseName, itemSlug) {
    if (!itemSlug) return null;
    const it = itemsForGame(S.game).find(x => x.slug === itemSlug);
    return it ? megaVariantForStone(it, baseName, sim.roster) : null;
  }
  const effMega = (side, i, p) => (p && p.mega) || null;
  const megaVariantsOf = base => sim.roster.filter(p => p.name === `${base}-mega` || p.name.startsWith(`${base}-mega-`));
  /** Slug of the Mega Stone that unlocks a given Mega form (used as the held item for what-if numbers). */
  const stoneSlugCache = new Map();
  function stoneSlugFor(baseName, variantName) {
    const k = S.game + '|' + variantName;
    if (!stoneSlugCache.has(k)) {
      const hit = itemsForGame(S.game).find(it => { const v = megaVariantForStone(it, baseName, sim.roster); return !!v && v.name === variantName; });
      stoneSlugCache.set(k, hit ? hit.slug : null);
    }
    return stoneSlugCache.get(k);
  }
  const sideMegaUsed = (st, side) => (side === 'mine' ? st.mine : st.foe).some(p => !!p.mega);
  /** Mega forms this Pokémon could still Mega Evolve into right now (none once its side has used its Mega). */
  function megaChoices(st, side, i) {
    const p = side === 'mine' ? st.mine[i] : st.foe[i];
    if (!p || p.mega || p.fainted || sideMegaUsed(st, side)) return [];
    if (side === 'mine') { const v = stoneVariant(S.myTeam[i].pokemonName, S.myTeam[i].item); return v ? [v] : []; }
    const base = S.foe[i].name; if (!base) return [];
    if (p.know.itemKnown) { const v = stoneVariant(base, p.know.item); return v ? [v] : []; }
    const pri = priorsFor(base);
    const usage = v => { const slug = stoneSlugFor(base, v.name), it = pri && slug ? pri.items.find(x => x.slug === slug) : null; return it ? it.p : 0; };
    return megaVariantsOf(base).sort((a, b) => usage(b) - usage(a));
  }
  const withMega = (p, v) => Object.assign({}, p, { mega: v.name });
  function foePri(i, fs) { const m = effMega('foe', i, fs); return (m && priorsFor(m)) || priorsFor(S.foe[i].name); }

  function engineField(st, attackerSide, fast) {
    const other = attackerSide === 'mine' ? 'foe' : 'mine';
    return {
      format: S.format === 'singles' ? 'singles' : 'doubles', weather: st.field.weather, terrain: st.field.terrain, gravity: st.field.gravity, magicRoom: st.field.magicRoom,
      wonderRoom: st.field.wonderRoom, gen: gameGen(), attackerSide: st.side[attackerSide].conds, defenderSide: st.side[other].conds, fast: !!fast,
    };
  }

  // ----- my side -----
  function mineMonOf(i, ms) { return rosterMon(effMega('mine', i, ms) || S.myTeam[i].pokemonName); }
  function mineSpec(i, ms, conds, fld) {
    const slot = S.myTeam[i], mon = mineMonOf(i, ms), f = fld || UI.curField || {};
    return {
      weather: f.weather, terrain: f.terrain,
      label: slot.nickname || monDisplayName(mon), types: (ms && ms.typeOv) || mon.types, base: mon.stats, level: level(), nature: slot.nature || 'hardy', sp: slot.evs, ivs: isChamp() ? null : slot.ivs,
      ability: ms && ms.abilOv !== undefined ? ms.abilOv : (effMega('mine', i, ms) ? (mon.abilities[0] || {}).name : slot.ability), item: ms && ms.itemOv !== undefined ? ms.itemOv : slot.item, status: ms ? ms.status : '', curHp: ms ? ms.hp : null,
      boosts: ms ? ms.boosts : {}, canEvolve: !mon.isFinalEvolution, weight: mon.weight, tailwind: conds ? conds.tailwind : false, flags: { flashFire: !!(ms && (ms.vol || []).includes('flashfire')) },
    };
  }
  const mineEngine = (i, ms, conds, fld) => SimEngine.toEngineMon(mineSpec(i, ms, conds, fld), isChamp());

  // ----- foe side -----
  function foeMonOf(i, fs) { const base = S.foe[i].name; return rosterMon((fs && effMega('foe', i, fs)) || base); }
  function foeAssumedAbility(i, fs) {
    if (fs.abilOv !== undefined) return fs.abilOv || null;
    if (fs.know.abilityKnown) return fs.know.ability;
    const pri = foePri(i, fs), mon = foeMonOf(i, fs);
    if (effMega('foe', i, fs) && mon.abilities[0]) return mon.abilities[0].name;
    const top = pri ? pri.abilities.slice().sort((a, b) => b.p - a.p)[0] : null;
    if (top && top.p >= 0.6) return top.slug;
    return mon.abilities.length === 1 ? mon.abilities[0].name : null;
  }
  /** scenario: 'likely' | 'maxOff' | 'minBulk' | 'maxBulk' | 'prior' (no inference). key = the stat the scenario is about. */
  function foeSpec(i, fs, conds, infer, scenario, key, fld) {
    const mon = foeMonOf(i, fs), pri = foePri(i, fs), f = fld || UI.curField || {};
    const inf = scenario === 'prior' ? null : infer;
    const know = { itemKnown: fs.know.itemKnown, item: fs.know.item, abilityKnown: fs.know.abilityKnown, ability: fs.know.ability, map: inf && inf.map ? inf.map : null };
    const b = SimEngine.scenarioBuild(mon.stats, pri, know, scenario === 'prior' ? 'likely' : scenario, key, mon, isChamp());
    if (effMega('foe', i, fs) && mon.abilities[0] && !fs.know.abilityKnown) b.ability = mon.abilities[0].name;
    // a Mega always holds its Mega Stone
    if (effMega('foe', i, fs) && !fs.know.itemKnown) b.item = stoneSlugFor(S.foe[i].name, fs.mega) || b.item;
    if (fs.abilOv !== undefined) b.ability = fs.abilOv || null;
    if (fs.itemOv !== undefined) b.item = fs.itemOv;
    const spec = {
      label: monDisplayName(mon), types: (fs && fs.typeOv) || mon.types, base: mon.stats, level: level(), nature: b.nature, sp: b.sp, ability: b.ability, item: b.item, status: fs.status,
      hpPct: fs.hpPct, boosts: fs.boosts, canEvolve: !mon.isFinalEvolution, weight: mon.weight, tailwind: conds ? conds.tailwind : false, flags: { flashFire: (fs.vol || []).includes('flashfire') },
      weather: f.weather, terrain: f.terrain,
    };
    if (inf && inf.ranges && scenario !== 'prior') {
      const ov = {}; const r = inf.ranges, mid = rg => rg.vals[Math.floor(rg.vals.length / 2)];
      const pick = rg => (scenario === 'minBulk' ? rg.min : scenario === 'maxBulk' || scenario === 'maxOff' ? rg.max : (inf.map ? undefined : mid(rg)));
      for (const k of Object.keys(r)) {
        if (!r[k].vals.length) continue;
        const inBulk = k === 'hp' || k === 'defense' || k === 'special-defense';
        if (scenario === 'minBulk' || scenario === 'maxBulk') { if (inBulk && (k === 'hp' || k === key)) ov[k] = pick(r[k]); }
        else if (scenario === 'maxOff') { if (k === key) ov[k] = pick(r[k]); }
        else { const v = pick(r[k]); if (v !== undefined) ov[k] = v; }
      }
      spec.statOverride = ov;
    }
    return spec;
  }
  function foeEngine(spec) {
    const m = SimEngine.toEngineMon(spec, isChamp());
    if (spec.statOverride) { Object.assign(m.stats, spec.statOverride); m.curHp = clamp(Math.round((spec.hpPct == null ? 100 : spec.hpPct) / 100 * m.stats.hp), 1, m.stats.hp); m.speedFinal = Math.floor(SimEngine.effSpeed(m.stats.speed, (spec.boosts || {}).speed, spec.tailwind, spec.status === 'par' && spec.ability !== 'quick-feet', spec.item === 'choice-scarf') * SimEngine.speedAbilityMult(spec.ability, spec.weather, spec.terrain, spec.status)); }
    return m;
  }

  // ---------- battle state: replay of the log ----------
  // Per-Pokémon state that only lasts while it stays in: volatile conditions (+ their turns left / the move they point at), the last move used, Protect, rampage and Choice locks.
  const volReset = () => ({ vol: [], volT: {}, volD: {}, last: null, prot: null, protStreak: 0, protUsed: false, lock: null, choice: null, sTurns: 0, sFor: '', confN: 0, typeOv: null, pDone: false, roost: false, seedBy: null, charging: null, recharge: 0, redirect: null, abilOv: undefined });
  function newMine(i) { const slot = S.myTeam[i]; const m = mineEngine(i, null, null); return Object.assign({ hp: m.stats.hp, status: '', boosts: emptyBoosts(), mega: null, active: S.leadsMine.includes(i), fainted: false }, volReset()); }
  function newFoe() { return Object.assign({ hpPct: 100, status: '', boosts: emptyBoosts(), mega: null, active: false, fainted: false, revealed: [], know: { item: null, itemKnown: false, ability: null, abilityKnown: false } }, volReset()); }
  const abilityOfActive = (st, side, i) => (side === 'mine' ? mineSpec(i, st.mine[i], null).ability : foeAssumedAbility(i, st.foe[i]));
  /** An ability we can rely on: my own, or an opponent's that's locked in or its only possible one. Guesses are never used to block an effect. */
  function sureAbility(st, side, i) {
    if (side === 'mine') return mineSpec(i, st.mine[i], null).ability || null;
    const fs = st.foe[i];
    if (fs.abilOv !== undefined) return fs.abilOv || null;
    if (fs.know.abilityKnown) return fs.know.ability || null;
    const mon = foeMonOf(i, fs);
    if (effMega('foe', i, fs) && mon && mon.abilities[0]) return mon.abilities[0].name;
    return mon && mon.abilities.length === 1 ? mon.abilities[0].name : null;
  }
  /** Plain facts about one Pokémon for SimMoves' rules. */
  function factsOf(st, side, i) {
    const p = side === 'mine' ? st.mine[i] : st.foe[i];
    const mon = side === 'mine' ? mineMonOf(i, p) : foeMonOf(i, p);
    const types = p.typeOv || (mon && mon.types) || [], ability = sureAbility(st, side, i);
    const item = itemOf(side, i, p);
    return { side, i, types, ability, item, status: p.status || '', vol: p.vol || [], last: p.last || null, grounded: !!st.field.gravity || !(types.includes('flying') || ability === 'levitate' || item === 'air-balloon') };
  }
  /** Context a move's effects depend on. */
  function fxEnv(st, actorSide, targetSide, slug, crit) {
    const em = engMove(slug);
    return { weather: st.field.weather, terrain: st.field.terrain, tConds: st.side[targetSide].conds, aConds: st.side[actorSide].conds,
      move: { slug, type: em.type, contact: em.flags.has('contact'), powder: em.flags.has('powder'), physical: em.category === 'physical', crit: !!crit } };
  }
  const bump = (p, changes) => { if (p) for (const [k, v] of Object.entries(changes)) p.boosts[k] = clamp((p.boosts[k] || 0) + v, -6, 6); };
  const addVol = (p, code) => {
    if (!p.vol) p.vol = []; if (!p.volT) p.volT = {}; if (!p.volD) p.volD = {};
    if (!p.vol.includes(code)) { p.vol.push(code); if (code === 'conf') p.confN = 0; }
    if (SimMoves.VOL_TURNS[code]) p.volT[code] = SimMoves.VOL_TURNS[code];
    if ((code === 'encore' || code === 'disable') && p.last) p.volD[code] = p.last;   // the move it points at
  };
  /** End of turn: count down Taunt / Encore / Disable / Yawn…, forget Protect and side guards, drop a rampage lock that wasn't used. */
  function endOfTurnUpkeep(st) {
    for (const side of ['mine', 'foe']) {
      (side === 'mine' ? st.mine : st.foe).forEach((p, i) => {
        if (!p.active || p.fainted || (side === 'foe' && !S.foe[i].name)) return;
        for (const code of Object.keys(p.volT || {})) {
          if (--p.volT[code] > 0) continue;
          delete p.volT[code]; if (p.volD) delete p.volD[code]; p.vol = (p.vol || []).filter(v => v !== code);
          if (code === 'yawn' && !p.status && !SimMoves.statusBlock('slp', factsOf(st, side, i), null, { self: false, weather: st.field.weather, terrain: st.field.terrain, tConds: st.side[side].conds })) p.status = 'slp';
          if (code === 'perish') { if (side === 'mine') p.hp = 0; else p.hpPct = 0; p.fainted = true; p.active = false; return; }
        }
        if (p.roost) { p.typeOv = p.roostPrev || null; p.roost = false; }
        if (p.recharge > 0) p.recharge--;
        if (p.redirect) p.redirect = null;
        if (!p.protUsed) p.protStreak = 0;
        p.prot = null; p.protUsed = false;
        if (p.lock) { if (p.lock.used) p.lock.used = false; else p.lock = null; }
      });
    }
    st.guard = { mine: {}, foe: {} };
  }
  /** After a move is logged: remember it for Encore / Disable / Torment / Choice, start or extend Protect and rampage locks, set up side guards. */
  function recordMoveUse(st, ev) {
    const slug = ev.move, side = ev.actor.s, a = side === 'mine' ? st.mine[ev.actor.i] : st.foe[ev.actor.i];
    if (!a) return;
    a.last = slug; a.choice = slug;
    // two-turn moves: the first turn charges (semi-invulnerable for Fly / Dig / Dive…), the next turn hits
    if (ev.charge) a.charging = { move: slug, semi: SimMoves.CHARGE[slug] === 'semi' };
    else a.charging = null;
    // recharge after Hyper Beam, Giga Impact… (only if it connected)
    const ex = sim.extras.get(slug) || {};
    if ((ex.flags || []).includes('recharge') && !ev.missed && ev.targets.some(t => !t.immune && !t.blocked)) a.recharge = 2;
    else if (a.recharge) a.recharge = 0;
    // switching moves: the next switch of this Pokémon may pass things on (Baton Pass, Shed Tail)
    if (SimMoves.PIVOT.has(slug) && !ev.missed) st.pivot = { side, i: ev.actor.i, slug };
    if (slug !== 'destiny-bond' && a.vol) a.vol = a.vol.filter(v => v !== 'dbond');
    if (slug === 'follow-me' || slug === 'rage-powder') a.redirect = slug;
    if (slug === 'spotlight') ev.targets.forEach(t => { const q = t.s === 'mine' ? st.mine[t.i] : st.foe[t.i]; if (q) q.redirect = slug; });
    // Protean / Libero: becomes the type of the move it uses (once per switch-in)
    const pAb = factsOf(st, side, ev.actor.i).ability;
    if ((pAb === 'protean' || pAb === 'libero') && !a.pDone && !a.typeOv && !a.fainted) { a.typeOv = [engMove(slug).type]; a.pDone = true; }
    // Protect family: works at 1, 1/3, 1/9… if used turn after turn
    if (SimMoves.isProtect(slug) || slug === 'wide-guard' || slug === 'quick-guard') {
      if (ev.missed) a.protStreak = 0;
      else { if (SimMoves.isProtect(slug)) a.prot = slug; else st.guard[side][slug] = true; a.protUsed = true; a.protStreak = (a.protStreak || 0) + 1; }
    } else if (SimMoves.isSideGuard(slug) && !ev.missed) st.guard[side][slug] = true;
    // Outrage / Thrash / Petal Dance / Raging Fury: locked in for 2–3 turns, then confused
    if (SimMoves.RAMPAGE.has(slug)) {
      const n = a.lock && a.lock.move === slug ? a.lock.n + 1 : 1;
      if (ev.rampageEnd || n >= 3) {
        a.lock = null;
        const idx = ev.actor.i;
        if (!SimMoves.statusBlock('conf', factsOf(st, side, idx), null, { self: true, terrain: st.field.terrain, tConds: st.side[side].conds })) addVol(a, 'conf');
      } else a.lock = { move: slug, n, used: true };
    } else a.lock = null;
  }
  /** Rules about which moves this Pokémon may pick right now (Encore, Disable, Torment, Taunt, rampage, Choice). */
  const restrictionsOf = (st, side, i) => SimMoves.restrictions(side === 'mine' ? st.mine[i] : st.foe[i], factsOf(st, side, i));
  function autoField(st, side, i) {
    const ab = abilityOfActive(st, side, i);
    const item = itemOf(side, i, side === 'mine' ? st.mine[i] : st.foe[i]);
    // ability weather / terrain lasts 5 turns (8 with the matching rock / Terrain Extender); the primal weathers last until replaced
    if (WEATHER_SETTERS[ab]) {
      const w = WEATHER_SETTERS[ab], primal = w === 'harsh-sun' || w === 'heavy-rain' || w === 'strong-winds';
      if (primal) { st.field.weather = w; delete st.timers['f:weather']; } else setFieldValue(st, 'weather', w, ROCKS[w] === item ? 8 : 5, `${formatName(w)} weather`);
    }
    if (TERRAIN_SETTERS[ab]) setFieldValue(st, 'terrain', TERRAIN_SETTERS[ab], item === 'terrain-extender' ? 8 : 5, `${formatName(TERRAIN_SETTERS[ab])} Terrain`);
  }
  const ROCKS = { sun: 'heat-rock', rain: 'damp-rock', sand: 'smooth-rock', snow: 'icy-rock' };
  // Intimidate: -1 Attack to every active opponent that doesn't have a blocking ability.
  // Contrary / Simple / Defiant / Competitive / Rattled / Guard Dog / Mirror Armor still react to it.
  const INTIMIDATE_BLOCKERS = new Set(['clear-body', 'white-smoke', 'hyper-cutter', 'inner-focus', 'oblivious', 'own-tempo', 'scrappy', 'full-metal-body']);
  function autoIntimidate(st, side, i) {
    if (abilityOfActive(st, side, i) !== 'intimidate') return;
    const opp = side === 'mine' ? 'foe' : 'mine', list = opp === 'mine' ? st.mine : st.foe;
    const user = side === 'mine' ? st.mine[i] : st.foe[i];
    list.forEach((p, k) => {
      if (!p.active || p.fainted || (opp === 'foe' && !S.foe[k].name)) return;
      const ab = abilityOfActive(st, opp, k);
      if (INTIMIDATE_BLOCKERS.has(ab)) return;
      if (ab === 'guard-dog') { bump(p, { attack: 1 }); return; }
      const res = SimMoves.statChanges([['attack', -1]], { ability: ab }, { ability: null }, null, 'foe', false);
      bump(p, res.applied);
      if (res.triggers.includes('defiant')) bump(p, { attack: 2 });
      if (res.triggers.includes('competitive')) bump(p, { 'special-attack': 2 });
      if (ab === 'rattled') bump(p, { speed: 1 });
      if (Object.keys(res.reflected).length) bump(user, res.reflected);
    });
  }

  // ----- field changes with durations -----
  function setTimer(st, id, left, label, clear) { if (left) st.timers[id] = { left, label, clear }; else delete st.timers[id]; }
  function setFieldValue(st, key, value, turns, label) {
    st.field[key] = value;
    setTimer(st, 'f:' + key, value ? turns : 0, label, { kind: 'field', key, off: key === 'weather' || key === 'terrain' ? '' : false });
  }
  function setCondValue(st, side, key, value, turns, label) {
    st.side[side].conds[key] = value;
    setTimer(st, `c:${side}:${key}`, value ? turns : 0, label, { kind: 'cond', side, key, off: key === 'spikes' ? 0 : false });
  }
  function tickTimers(st) {
    for (const id of Object.keys(st.timers)) {
      const t = st.timers[id]; t.left--;
      if (t.left > 0) continue;
      if (t.clear.kind === 'field') st.field[t.clear.key] = t.clear.off; else st.side[t.clear.side].conds[t.clear.key] = t.clear.off;
      delete st.timers[id];
    }
  }
  /** What a logged move does to the field / the Pokémon involved. */
  function applyMoveEffects(st, ev) {
    const slug = ev.move, me = ev.actor.s, opp = me === 'mine' ? 'foe' : 'mine';
    const who = me === 'mine' ? 'your side' : 'their side', whoOpp = me === 'mine' ? 'their side' : 'your side';
    const userItem = factsOf(st, me, ev.actor.i).item;
    const clearHazards = side => { setCondValue(st, side, 'stealthRock', false, 0, ''); setCondValue(st, side, 'spikes', 0, 0, ''); setCondValue(st, side, 'toxicSpikes', 0, 0, ''); setCondValue(st, side, 'stickyWeb', false, 0, ''); };
    if (WEATHER_MOVES[slug]) setFieldValue(st, 'weather', WEATHER_MOVES[slug], ROCKS[WEATHER_MOVES[slug]] === userItem ? 8 : 5, `${formatName(WEATHER_MOVES[slug])} weather`);
    else if (TERRAIN_MOVES[slug]) setFieldValue(st, 'terrain', TERRAIN_MOVES[slug], userItem === 'terrain-extender' ? 8 : 5, `${formatName(TERRAIN_MOVES[slug])} Terrain`);
    else if (ROOM_MOVES[slug]) { const k = ROOM_MOVES[slug]; setFieldValue(st, k, k === 'trickRoom' && st.field.trickRoom ? false : true, 5, formatName(slug)); }
    else if (SIDE_MOVES[slug]) {
      const [cond, whose, turns0] = SIDE_MOVES[slug]; const side = whose === 'self' ? me : opp;
      const screen = cond === 'reflect' || cond === 'lightScreen' || cond === 'auroraVeil';
      const turns = screen && userItem === 'light-clay' ? 8 : turns0;
      if (!(slug === 'aurora-veil' && SimMoves.fieldBlock(slug, { weather: st.field.weather, terrain: st.field.terrain }))) setCondValue(st, side, cond, true, turns, `${formatName(slug)} (${whose === 'self' ? who : whoOpp})`);
    } else if (slug === 'spikes') setCondValue(st, opp, 'spikes', Math.min(3, (st.side[opp].conds.spikes || 0) + 1), 0, '');
    else if (slug === 'toxic-spikes') setCondValue(st, opp, 'toxicSpikes', Math.min(2, (Number(st.side[opp].conds.toxicSpikes) || 0) + 1), 0, '');
    else if (slug === 'defog') {
      for (const k of ['reflect', 'lightScreen', 'auroraVeil']) setCondValue(st, opp, k, false, 0, '');
      clearHazards('mine'); clearHazards('foe');
    } else if (CLEARS_OWN_HAZARDS.has(slug)) clearHazards(me);
    if (SimMoves.CLEARS_TERRAIN.has(slug) && !ev.missed && ev.targets.some(t => !t.immune && !t.blocked)) setFieldValue(st, 'terrain', '', 0, '');

    const part = (s, i) => (s === 'mine' ? st.mine[i] : st.foe[i]);
    const f = SimMoves.get(slug), em = engMove(slug), actor = part(me, ev.actor.i);
    const aFacts = () => factsOf(st, me, ev.actor.i);
    const maxOf = (s, i) => (s === 'mine' ? maxHpOf(i, st) : 100);
    /** HP (mine) / % (opponent) lost by a Pokémon; a negative amount heals. */
    const lose = (s, i, amount) => {
      const p = part(s, i); if (!p) return;
      if (s === 'mine') p.hp = clamp(Math.round(p.hp - amount), 0, maxHpOf(i, st)); else p.hpPct = clamp(Math.round((p.hpPct - amount) * 10) / 10, 0, 100);
      if ((s === 'mine' ? p.hp : p.hpPct) <= 0) { p.fainted = true; p.active = false; }
    };
    const fracAmount = (s, i, frac, round) => (s === 'mine' ? (round === 'ceil' ? Math.ceil(maxOf(s, i) * frac) : Math.max(1, Math.floor(maxOf(s, i) * frac))) : frac * 100);
    const userGaveHp = !!(ev.self && ev.self.lost != null);   // the user typed its own HP after the move, so don't guess recoil / Life Orb on top of it
    const applyStatItem = (it, p, T, A, env, source) => {
      const res = SimMoves.statChanges(it.changes, T, A, env, source, it.secondary);
      bump(p, res.applied);
      res.triggers.forEach(t => bump(p, t === 'defiant' ? { attack: 2 } : { 'special-attack': 2 }));
      if (Object.keys(res.reflected).length) bump(actor, res.reflected);
    };

    if (actor.status === 'frz' && SimMoves.thawsUser(slug)) actor.status = '';
    // the user's own stat changes
    const finishing = !ev.charge && actor.charging && actor.charging.move === slug;   // the attack turn of a two-turn move
    const CHARGE_BOOST = new Set(['skull-bash', 'meteor-beam', 'electro-shot']);
    const aNow = aFacts(), chosenSelf = new Set(ev.selfFx || []), anyKo = ev.targets.some(t => t.fainted);
    for (const it of SimMoves.selfPlan(slug, aNow, null).items) {
      if (finishing && CHARGE_BOOST.has(slug) && it.setStat === undefined) continue;
      if (it.onKo ? !anyKo : !(it.auto || chosenSelf.has(it.id))) continue;
      if (it.setStat) { actor.boosts[it.changes[0][0]] = aNow.ability === 'contrary' ? -it.changes[0][1] : it.changes[0][1]; continue; }
      bump(actor, SimMoves.statChanges(it.changes, aNow, null, null, 'self', false).applied);
    }
    let lifeOrbDone = false;
    if (ev.charge) { applySpecial(st, ev); return; }   // the charge turn only does the user's own part (Skull Bash's Defense boost…)
    for (const tr of ev.targets) {
      if (tr.s === me && tr.i === ev.actor.i) continue;
      const p = part(tr.s, tr.i); if (!p) continue;
      const damaging = em.category !== 'status';
      const env = fxEnv(st, me, tr.s, slug, ev.crit);
      env.targetMoved = st.moved.has(`${tr.s}:${tr.i}`);
      // "no effect" because of an absorbing ability (Volt Absorb, Sap Sipper, Flash Fire, Lightning Rod…)
      if (tr.immune) {
        const eff = tr.absorb && !p.fainted ? SimMoves.absorbEffect(tr.absorb, factsOf(st, tr.s, tr.i)) : null;
        if (eff) {
          bump(p, eff.boosts);
          if (eff.heal) lose(tr.s, tr.i, -fracAmount(tr.s, tr.i, eff.heal, 'floor'));
          if (eff.vol) addVol(p, eff.vol);
        }
        continue;
      }
      // stopped by Protect / Spiky Shield / Wide Guard…: no damage or effects, but a contact move can be punished
      if (tr.blocked) {
        if (tr.blocked === 'substitute-broke') p.vol = (p.vol || []).filter(v => v !== 'sub');
        if (SimMoves.isProtect(tr.blocked)) {
          for (const pn of SimMoves.protectPunish(tr.blocked, aFacts(), env.move, env)) {
            if (pn.blocked) continue;
            if (pn.kind === 'hp') lose(me, ev.actor.i, fracAmount(me, ev.actor.i, pn.frac, 'floor'));
            else if (pn.kind === 'status') { if (!actor.status) actor.status = pn.code; }
            else if (pn.kind === 'stat') {
              bump(actor, pn.res.applied);
              pn.res.triggers.forEach(t => bump(actor, t === 'defiant' ? { attack: 2 } : { 'special-attack': 2 }));
              if (Object.keys(pn.res.reflected).length) bump(p, pn.res.reflected);
            }
          }
        }
        continue;
      }
      if (slug === 'feint') { p.prot = null; st.guard[tr.s] = {}; }   // Feint lifts the protection
      if (!p.fainted) {
        if (damaging && p.status === 'frz' && SimMoves.thawsTarget(slug, em.type)) p.status = '';           // a Fire move thaws it
        if (f.cures && f.cures.target && f.cures.target.includes(p.status)) p.status = '';                    // Wake-Up Slap, Smelling Salts, ...
        const T = factsOf(st, tr.s, tr.i), A = aFacts(), chosen = new Set(tr.fx || []);
        for (const it of SimMoves.targetPlan(slug, A, T, env).items) {
          if (it.blocked || !(it.auto || chosen.has(it.id))) continue;
          if (it.kind === 'status') { if (!p.status) p.status = it.code; }
          else if (it.kind === 'vol') { addVol(p, it.code); if (it.code === 'seed') p.seedBy = { s: me, i: ev.actor.i }; }
          else if (it.kind === 'stat') applyStatItem(it, p, T, A, env, 'foe');
        }
        if (BREAKS_SCREENS.has(slug) && tr.s !== me && tr.lost > 0) for (const k of ['reflect', 'lightScreen', 'auroraVeil']) setCondValue(st, tr.s, k, false, 0, '');
        // reactions to being hit by a damaging move (Weak Armor, Stamina, Justified, Gooey, ...) — only for abilities we're sure about
        const oh = damaging ? SimMoves.onHit(T.ability, Object.assign({}, env.move, { contact: SimMoves.hasContact(env.move, A) })) : null;
        if (oh && oh.self) bump(p, SimMoves.statChanges(oh.self, T, null, null, 'self', false).applied);
        if (oh && oh.attacker) bump(actor, SimMoves.statChanges(oh.attacker, A, T, null, 'foe', false).applied);
        // a contact ability paralysed / burned / poisoned the attacker (ticked by the user)
        for (const id of (tr.react || [])) {
          const [, ab, code] = id.split(':'), A2 = aFacts();
          if (!actor.status && !SimMoves.statusBlock(code, A2, null, Object.assign({}, env, { self: false, powder: ab === 'effect-spore', tConds: st.side[me].conds }))) actor.status = code;
        }
      }
      // what touching or hitting it costs the user (Life Orb, Rough Skin, Iron Barbs, Rocky Helmet)
      if (!userGaveHp && damaging) {
        for (const c of SimMoves.attackerHpCosts(slug, aFacts(), factsOf(st, tr.s, tr.i), env, true)) {
          if (c.label === 'Life Orb') { if (lifeOrbDone) continue; lifeOrbDone = true; }
          lose(me, ev.actor.i, fracAmount(me, ev.actor.i, c.frac, c.round));
        }
      }
    }
    // cures that aren't aimed at a target
    if (f.cures && f.cures.self && f.cures.self.includes(actor.status)) actor.status = '';
    if (f.cures && f.cures.party) (me === 'mine' ? st.mine : st.foe).forEach(p => { p.status = ''; });
    if (f.restSelf) { actor.status = 'slp'; actor.restSleep = true; actor.sTurns = 0; actor.sFor = 'slp'; if (me === 'mine') actor.hp = maxHpOf(ev.actor.i, st); else actor.hpPct = 100; }
    // paying HP to use the move (Belly Drum, Substitute, Mind Blown, ...) and moves that make the user faint
    const cost = userGaveHp ? null : SimMoves.selfCost(slug, aFacts());
    if (cost) lose(me, ev.actor.i, fracAmount(me, ev.actor.i, cost.frac, cost.round));
    if (f.faints) { if (me === 'mine') actor.hp = 0; else actor.hpPct = 0; actor.fainted = true; actor.active = false; }
    applyItemAbility(st, ev);
    applySpecial(st, ev);
  }
  /** Moves with bespoke effects: stage manipulation, type changes, Curse, Perish Song, Aqua Ring / Ingrain, Wish, Future Sight, Substitute. */
  function applySpecial(st, ev) {
    const slug = ev.move, me = ev.actor.s, ai = ev.actor.i;
    const part = (s, i) => (s === 'mine' ? st.mine[i] : st.foe[i]);
    const actor = part(me, ai);
    const hit = ev.targets.filter(t => !t.immune && !t.blocked && !(t.s === me && t.i === ai)).map(t => ({ t, p: part(t.s, t.i) })).filter(x => x.p);
    const allActive = () => ['mine', 'foe'].flatMap(s => (s === 'mine' ? st.mine : st.foe).map((p, i) => ({ s, i, p })).filter(x => x.p.active && !x.p.fainted && (x.s === 'mine' || S.foe[x.i].name)));
    const typesNow = (s, i) => factsOf(st, s, i).types;
    const ALL = BOOST_KEYS.concat(['accuracy', 'evasion']);
    const swapKeys = (a, b, keys) => keys.forEach(k => { const x = a.boosts[k] || 0; a.boosts[k] = b.boosts[k] || 0; b.boosts[k] = x; });
    const retype = (p, s, i, add) => { const cur = typesNow(s, i); p.typeOv = cur.includes(add) ? cur.slice() : cur.concat(add); };
    switch (slug) {
      // stat stages
      case 'haze': allActive().forEach(x => { x.p.boosts = emptyBoosts(); }); break;
      case 'clear-smog': hit.forEach(({ p }) => { p.boosts = emptyBoosts(); }); break;
      case 'psych-up': if (hit[0]) actor.boosts = Object.assign(emptyBoosts(), clone(hit[0].p.boosts)); break;
      case 'heart-swap': if (hit[0]) swapKeys(actor, hit[0].p, ALL); break;
      case 'guard-swap': if (hit[0]) swapKeys(actor, hit[0].p, ['defense', 'special-defense']); break;
      case 'power-swap': if (hit[0]) swapKeys(actor, hit[0].p, ['attack', 'special-attack']); break;
      case 'topsy-turvy': hit.forEach(({ p }) => ALL.forEach(k => { if (p.boosts[k]) p.boosts[k] = -p.boosts[k]; })); break;
      case 'spectral-thief': hit.forEach(({ p }) => ALL.forEach(k => { const v = p.boosts[k] || 0; if (v > 0) { actor.boosts[k] = clamp((actor.boosts[k] || 0) + v, -6, 6); p.boosts[k] = 0; } })); break;
      // types
      case 'soak': hit.forEach(({ p }) => { p.typeOv = ['water']; }); break;
      case 'magic-powder': hit.forEach(({ p }) => { p.typeOv = ['psychic']; }); break;
      case 'forests-curse': hit.forEach(({ t, p }) => retype(p, t.s, t.i, 'grass')); break;
      case 'trick-or-treat': hit.forEach(({ t, p }) => retype(p, t.s, t.i, 'ghost')); break;
      case 'burn-up': if (hit.length) actor.typeOv = typesNow(me, ai).filter(t => t !== 'fire'); break;
      case 'double-shock': if (hit.length) actor.typeOv = typesNow(me, ai).filter(t => t !== 'electric'); break;
      case 'reflect-type': if (hit[0]) actor.typeOv = typesNow(hit[0].t.s, hit[0].t.i).slice(); break;
      case 'conversion': { const m0 = me === 'mine' ? (S.myTeam[ai].moves || []).filter(Boolean)[0] : null; if (m0) actor.typeOv = [engMove(m0).type]; break; }
      case 'roost': { const cur = typesNow(me, ai); if (cur.includes('flying')) { actor.roostPrev = actor.typeOv || null; actor.roost = true; actor.typeOv = cur.filter(t => t !== 'flying'); } break; }
      // lingering conditions
      case 'curse': {
        if (typesNow(me, ai).includes('ghost')) {
          if (me === 'mine') actor.hp = Math.max(0, actor.hp - Math.floor(maxHpOf(ai, st) / 2)); else actor.hpPct = Math.max(0, actor.hpPct - 50);
          if (me === 'mine' ? actor.hp <= 0 : actor.hpPct <= 0) { actor.fainted = true; actor.active = false; }
          hit.forEach(({ p }) => addVol(p, 'curse'));
        } else bump(actor, { attack: 1, defense: 1, speed: -1 });
        break;
      }
      case 'perish-song': allActive().forEach(x => { if (!x.p.vol.includes('perish') && sureAbility(st, x.s, x.i) !== 'soundproof') addVol(x.p, 'perish'); }); break;
      case 'aqua-ring': addVol(actor, 'aqua-ring'); break;
      case 'ingrain': addVol(actor, 'ingrain'); break;
      case 'wish': st.wish.push({ side: me, i: ai, left: 2 }); break;
      case 'future-sight': case 'doom-desire': if (hit[0]) st.future.push({ side: hit[0].t.s, i: hit[0].t.i, left: 3, move: slug }); break;
      case 'substitute': addVol(actor, 'sub'); break;
      case 'destiny-bond': addVol(actor, 'dbond'); break;
      default: break;
    }
  }
  // ----- end-of-turn damage / healing -----
  // Poison (1/8), Toxic (n/16), burn (1/16; 1/8 before Gen 7), Sandstorm (and Hail before Gen 9), Leftovers / Black Sludge, Grassy Terrain, plus the
  // weather abilities that matter (Poison Heal, Dry Skin, Solar Power, Rain Dish, Ice Body). Opponents only use what's known: their item must be
  // locked in, and their ability counts when it's locked or overwhelmingly likely. Switch it off with "Apply end-of-turn damage" if it guesses wrong.
  const SAND_SAFE = new Set(['rock', 'ground', 'steel']), HAIL_SAFE = new Set(['ice']);
  const SAND_SAFE_AB = new Set(['sand-veil', 'sand-rush', 'sand-force', 'overcoat', 'magic-guard']);
  const HAIL_SAFE_AB = new Set(['ice-body', 'snow-cloak', 'slush-rush', 'overcoat', 'magic-guard']);
  // ---------- held items and ability changes during the battle ----------
  // p.itemOv: undefined = unchanged, null = no item any more (Knocked Off, eaten, flung…), or the item it holds now (Trick, Thief…).
  // p.abilOv: undefined = unchanged, '' = suppressed (Gastro Acid), or the ability it has now (Worry Seed, Skill Swap…); reverts when it switches out.
  const itemOf = (side, i, p) => { if (p.itemOv !== undefined) return p.itemOv || null; return side === 'mine' ? (S.myTeam[i].item || null) : (p.know.itemKnown ? p.know.item : null); };
  const itemKnown = (side, i, p) => p.itemOv !== undefined || side === 'mine' || !!p.know.itemKnown;
  const MEGA_STONE = /ite(-[xyz])?$/, isStone = it => !!it && MEGA_STONE.test(it) && it !== 'eviolite' && it !== 'leftovers';
  const isBerry = it => !!it && /-berry$/.test(it);
  const UNSWAPPABLE = new Set(['multitype', 'stance-change', 'schooling', 'comatose', 'shields-down', 'disguise', 'rks-system', 'battle-bond', 'power-construct', 'zen-mode', 'gulp-missile', 'ice-face', 'as-one-glastrier', 'as-one-spectrier', 'zero-to-hero', 'commander', 'terashell', 'tera-shift', 'teraform-zero']);
  const STATUS_BERRY = { 'cheri-berry': ['par'], 'chesto-berry': ['slp'], 'pecha-berry': ['psn', 'tox'], 'rawst-berry': ['brn'], 'aspear-berry': ['frz'] };

  /** Moves that take, swap, burn or use up held items, and moves that change abilities. Only acts on facts we're sure of. */
  function applyItemAbility(st, ev) {
    const slug = ev.move, me = ev.actor.s, ai = ev.actor.i, notes = [];
    const part = (s, i) => (s === 'mine' ? st.mine[i] : st.foe[i]), actor = part(me, ai), nm = (s, i) => monName(st, s, i);
    const itemName = (s, i) => { const it = itemOf(s, i, part(s, i)); return it ? formatName(it) : 'item'; };
    const hit = ev.missed ? [] : ev.targets.filter(t => !(t.s === me && t.i === ai) && !t.immune && !t.blocked);
    const removable = t => { const p = part(t.s, t.i); return !t.fainted && !p.fainted && sureAbility(st, t.s, t.i) !== 'sticky-hold' && !isStone(itemOf(t.s, t.i, p)); };
    const change = (t, ab, label) => {
      const cur = sureAbility(st, t.s, t.i);
      if (cur && UNSWAPPABLE.has(cur)) { notes.push(`${nm(t.s, t.i)}’s ${formatName(cur)} can’t be changed`); return; }
      part(t.s, t.i).abilOv = ab; notes.push(`${nm(t.s, t.i)} ${label}`);
    };
    if (slug === 'knock-off') hit.forEach(t => { if (!removable(t)) return; const p = part(t.s, t.i), had = itemOf(t.s, t.i, p); if (had || !itemKnown(t.s, t.i, p)) { notes.push(`${nm(t.s, t.i)} lost its ${itemName(t.s, t.i)}`); p.itemOv = null; } });
    else if (slug === 'thief' || slug === 'covet') hit.forEach(t => {
      const p = part(t.s, t.i), its = itemOf(t.s, t.i, p);
      if (!removable(t) || !its || !itemKnown(me, ai, actor) || itemOf(me, ai, actor)) return;
      actor.itemOv = its; p.itemOv = null; notes.push(`${nm(me, ai)} stole ${formatName(its)}`);
    });
    else if (slug === 'trick' || slug === 'switcheroo') hit.forEach(t => {
      const p = part(t.s, t.i); if (!removable(t) || isStone(itemOf(me, ai, actor))) return;
      if (!itemKnown(me, ai, actor) || !itemKnown(t.s, t.i, p)) { notes.push('items swapped — lock the opponent’s item to track it'); return; }
      const a = itemOf(me, ai, actor), b = itemOf(t.s, t.i, p); actor.itemOv = b; p.itemOv = a; notes.push(`items swapped (${nm(me, ai)} now holds ${b ? formatName(b) : 'nothing'}, ${nm(t.s, t.i)} ${a ? formatName(a) : 'nothing'})`);
    });
    else if (slug === 'bug-bite' || slug === 'pluck' || slug === 'incinerate') hit.forEach(t => {
      const p = part(t.s, t.i), it = itemOf(t.s, t.i, p);
      if (removable(t) && it && (isBerry(it) || (slug === 'incinerate' && /-gem$/.test(it)))) { p.itemOv = null; notes.push(`${nm(t.s, t.i)}’s ${formatName(it)} was ${slug === 'incinerate' ? 'burnt up' : 'eaten'}`); }
    });
    else if (slug === 'fling' && !ev.missed) { const it = itemOf(me, ai, actor); if (it) { actor.itemOv = null; notes.push(`${formatName(it)} was flung`); } }
    else if (slug === 'worry-seed') hit.forEach(t => change(t, 'insomnia', 'now has Insomnia'));
    else if (slug === 'simple-beam') hit.forEach(t => change(t, 'simple', 'now has Simple'));
    else if (slug === 'gastro-acid') hit.forEach(t => change(t, '', 'has its ability suppressed'));
    else if (slug === 'entrainment') hit.forEach(t => { const mine = sureAbility(st, me, ai); if (mine && !UNSWAPPABLE.has(mine)) change(t, mine, `now has ${formatName(mine)}`); });
    else if (slug === 'role-play') hit.forEach(t => { const theirs = sureAbility(st, t.s, t.i); if (theirs && !UNSWAPPABLE.has(theirs)) { actor.abilOv = theirs; notes.push(`${nm(me, ai)} copied ${formatName(theirs)}`); } });
    else if (slug === 'skill-swap') hit.forEach(t => {
      const a = sureAbility(st, me, ai), b = sureAbility(st, t.s, t.i);
      if (!a || !b) { notes.push('abilities swapped — lock the opponent’s ability to track it'); return; }
      if (UNSWAPPABLE.has(a) || UNSWAPPABLE.has(b)) { notes.push('it failed (an ability that can’t be swapped)'); return; }
      actor.abilOv = b; part(t.s, t.i).abilOv = a; notes.push(`abilities swapped (${nm(me, ai)} has ${formatName(b)}, ${nm(t.s, t.i)} has ${formatName(a)})`);
    });
    // Mummy / Lingering Aroma: touching the holder gives the attacker that ability
    if (!ev.missed && engMove(slug).category !== 'status') hit.forEach(t => {
      const T = factsOf(st, t.s, t.i), A = factsOf(st, me, ai), oh = SimMoves.onHit(T.ability, { slug, contact: SimMoves.hasContact({ slug, contact: engMove(slug).flags.has('contact') }, A) });
      if (oh && oh.attackerAbility && A.ability !== oh.attackerAbility && !UNSWAPPABLE.has(A.ability || '') && A.ability !== 'long-reach') { actor.abilOv = oh.attackerAbility; notes.push(`${nm(me, ai)} caught ${formatName(oh.attackerAbility)}`); }
    });
    // Power Herb: skipping the charge turn uses it up
    if (!ev.charge && SimMoves.CHARGE[slug] !== undefined && !(actor.charging && actor.charging.move === slug) && SimMoves.chargeSkip(slug, st.field.weather, itemOf(me, ai, actor)) === 'Power Herb') { actor.itemOv = null; notes.push('Power Herb used up'); }
    // Air Balloon pops when its holder is hit by a damaging move
    if (!ev.missed && engMove(slug).category !== 'status') hit.forEach(t => { const p = part(t.s, t.i); if (itemOf(t.s, t.i, p) === 'air-balloon') { p.itemOv = null; notes.push(`${nm(t.s, t.i)}'s Air Balloon popped`); } });
    if (notes.length) st.fxNotes.set(ev, (st.fxNotes.get(ev) || []).concat(notes));
  }

  /** Berries / herbs that go off once their condition is met (only for items we're sure of). Run after every event. */
  function triggerItems(st, ev) {
    const notes = [];
    for (const side of ['mine', 'foe']) {
      const list = side === 'mine' ? st.mine : st.foe;
      list.forEach((p, i) => {
        if (!p.active || p.fainted || (side === 'foe' && !S.foe[i].name)) return;
        const it = itemOf(side, i, p); if (!it) return;
        const max = side === 'mine' ? maxHpOf(i, st) : 100, cur = side === 'mine' ? p.hp : p.hpPct, ab = sureAbility(st, side, i);
        const heal = amt => { if (side === 'mine') p.hp = Math.min(max, p.hp + Math.floor(amt)); else p.hpPct = Math.min(100, Math.round((p.hpPct + amt) * 10) / 10); };
        const eat = (txt) => { p.itemOv = null; notes.push(`${monName(st, side, i)} ate its ${formatName(it)}${txt ? ' — ' + txt : ''}`); };
        const low = cur <= max * 0.5;
        if (it === 'sitrus-berry' && low) { heal(max / 4); eat('restored 25% HP'); }
        else if (it === 'oran-berry' && low && side === 'mine') { heal(10); eat('restored 10 HP'); }
        else if (it === 'lum-berry' && (p.status || (p.vol || []).includes('conf'))) { p.status = ''; p.vol = (p.vol || []).filter(v => v !== 'conf'); eat('cured its status'); }
        else if (STATUS_BERRY[it] && STATUS_BERRY[it].includes(p.status)) { p.status = ''; eat('cured its status'); }
        else if (it === 'persim-berry' && (p.vol || []).includes('conf')) { p.vol = p.vol.filter(v => v !== 'conf'); eat('cured its confusion'); }
        else if (it === 'white-herb' && Object.values(p.boosts).some(v => v < 0)) { for (const k of Object.keys(p.boosts)) if (p.boosts[k] < 0) p.boosts[k] = 0; p.itemOv = null; notes.push(`${monName(st, side, i)}’s White Herb restored its lowered stats`); }
        else if (it === 'mental-herb' && ['taunt', 'encore', 'torment', 'disable', 'heal-block'].some(v => (p.vol || []).includes(v))) { p.vol = p.vol.filter(v => !['taunt', 'encore', 'torment', 'disable', 'heal-block'].includes(v)); p.itemOv = null; notes.push(`${monName(st, side, i)}’s Mental Herb shook off the move restriction`); }
      });
    }
    if (notes.length) st.fxNotes.set(ev, (st.fxNotes.get(ev) || []).concat(notes));
  }
  function pokeFacts(st, side, i) {
    const p = side === 'mine' ? st.mine[i] : st.foe[i];
    if (side === 'mine') return { p, types: p.typeOv || mineMonOf(i, p).types || [], ability: abilityOfActive(st, 'mine', i), item: itemOf(side, i, p) };
    return { p, types: p.typeOv || foeMonOf(i, p).types || [], ability: foeAssumedAbility(i, p), item: itemOf(side, i, p) };
  }
  function applyResiduals(st) {
    const notes = [], gen = gameGen(), leech = [];
    for (const side of ['mine', 'foe']) {
      (side === 'mine' ? st.mine : st.foe).forEach((p, i) => {
        if (!p.active || p.fainted || (side === 'foe' && !S.foe[i].name)) return;
        const f = pokeFacts(st, side, i), types = f.types, ab = f.ability, item = f.item, w = st.field.weather;
        const guard = ab === 'magic-guard';
        const maxHp = side === 'mine' ? maxHpOf(i, st) : 100;
        let net = 0; const why = [];
        // fraction of max HP: positive = damage, negative = healing
        const add = (frac, label) => { if (!frac) return; const amt = side === 'mine' ? Math.max(1, Math.floor(maxHp * Math.abs(frac))) : Math.abs(frac) * 100; net += Math.sign(frac) * amt; why.push(label); };
        if (w === 'sand' && !guard && !types.some(t => SAND_SAFE.has(t)) && !SAND_SAFE_AB.has(ab) && item !== 'safety-goggles') add(1 / 16, 'sandstorm');
        if (w === 'snow' && gen <= 8 && !guard && !types.some(t => HAIL_SAFE.has(t)) && !HAIL_SAFE_AB.has(ab) && item !== 'safety-goggles') add(1 / 16, 'hail');
        if (!guard) {
          if ((w === 'sun' || w === 'harsh-sun') && (ab === 'solar-power' || ab === 'dry-skin')) add(ab === 'dry-skin' ? 1 / 8 : 1 / 8, ab === 'dry-skin' ? 'Dry Skin' : 'Solar Power');
        }
        if (w === 'rain' || w === 'heavy-rain') { if (ab === 'dry-skin') add(-1 / 8, 'Dry Skin'); else if (ab === 'rain-dish') add(-1 / 16, 'Rain Dish'); }
        if (w === 'snow' && ab === 'ice-body') add(-1 / 16, 'Ice Body');
        const grounded = !types.includes('flying') && ab !== 'levitate';
        if (st.field.terrain === 'grassy' && grounded) add(-1 / 16, 'Grassy Terrain');
        if (item === 'leftovers') add(-1 / 16, 'Leftovers');
        if (item === 'black-sludge') { if (types.includes('poison')) add(-1 / 16, 'Black Sludge'); else if (!guard) add(1 / 8, 'Black Sludge'); }
        if (p.status === 'tox') p.toxN = (p.toxN || 0) + 1; else p.toxN = 0;
        if (p.status === 'psn' || p.status === 'tox') {
          if (ab === 'poison-heal') add(-1 / 8, 'Poison Heal');
          else if (!guard) add(p.status === 'tox' ? Math.min(15, p.toxN) / 16 : 1 / 8, p.status === 'tox' ? `Toxic ×${p.toxN}` : 'poison');
        }
        if (p.status === 'brn' && !guard) add((gen >= 7 ? 1 / 16 : 1 / 8) / (ab === 'heatproof' ? 2 : 1), 'burn');
        // lingering conditions: Leech Seed, binding moves, Salt Cure, Nightmare, Curse, Aqua Ring, Ingrain
        const vols = p.vol || [];
        if (p.status !== 'slp' && vols.includes('nightmare')) p.vol = vols.filter(v => v !== 'nightmare');
        if (!guard) {
          if (vols.includes('seed')) { add(1 / 8, 'Leech Seed'); leech.push({ from: p.seedBy }); }
          if (vols.includes('trap')) add(1 / 8, 'binding');
          if (vols.includes('saltcure')) add((types.includes('water') || types.includes('steel') ? 1 / 4 : 1 / 8) / (isChamp() ? 2 : 1), 'Salt Cure');
          if (vols.includes('nightmare') && p.status === 'slp') add(1 / 4, 'Nightmare');
          if (vols.includes('curse')) add(1 / 4, 'Curse');
        }
        if (vols.includes('aqua-ring')) add(-1 / 16, 'Aqua Ring');
        if (vols.includes('ingrain')) add(-1 / 16, 'Ingrain');
        if (!net) return;
        const name = side === 'mine' ? (S.myTeam[i].nickname || monDisplayName(mineMonOf(i, p))) : monDisplayName(foeMonOf(i, p));
        if (side === 'mine') p.hp = clamp(Math.round(p.hp - net), 0, maxHp); else p.hpPct = clamp(Math.round((p.hpPct - net) * 10) / 10, 0, 100);
        const gone = side === 'mine' ? p.hp <= 0 : p.hpPct <= 0;
        if (gone) { p.fainted = true; p.active = false; }
        const mag = Math.round(Math.abs(net) * 10) / 10;
        notes.push(`${name} ${net < 0 ? '+' : '−'}${mag}${side === 'mine' ? ' HP' : '%'} (${why.join(', ')})${gone ? ' — fainted' : ''}`);
      });
    }
    // Leech Seed heals the Pokémon that planted it (about 1/8 of its own max HP; the exact amount is 1/8 of the victim's)
    leech.forEach(l => {
      const s = l.from; if (!s) return;
      const q = s.s === 'mine' ? st.mine[s.i] : st.foe[s.i];
      if (!q || !q.active || q.fainted) return;
      if (s.s === 'mine') q.hp = clamp(q.hp + Math.floor(maxHpOf(s.i, st) / 8), 0, maxHpOf(s.i, st)); else q.hpPct = clamp(q.hpPct + 12.5, 0, 100);
      notes.push(`${monName(st, s.s, s.i)} recovers HP (Leech Seed, approx.)`);
    });
    return notes;
  }
  const monName = (st, s, i) => (s === 'mine' ? (S.myTeam[i].nickname || monDisplayName(mineMonOf(i, st.mine[i]))) : monDisplayName(foeMonOf(i, st.foe[i])));
  /** Wish heals and Future Sight / Doom Desire hits that land at the end of this turn. */
  function applyDelayed(st) {
    const notes = [];
    st.wish = st.wish.filter(w => {
      if (--w.left > 0) return true;
      const p = w.side === 'mine' ? st.mine[w.i] : st.foe[w.i];
      if (p && p.active && !p.fainted) {
        if (w.side === 'mine') p.hp = clamp(p.hp + Math.floor(maxHpOf(w.i, st) / 2), 0, maxHpOf(w.i, st)); else p.hpPct = clamp(p.hpPct + 50, 0, 100);
        notes.push(`${monName(st, w.side, w.i)} is healed by Wish`);
      }
      return false;
    });
    st.future = st.future.filter(f => {
      if (--f.left > 0) return true;
      notes.push(`${formatName(f.move)} hits ${monName(st, f.side, f.i)} — enter the HP it has left with an override`);
      return false;
    });
    return notes;
  }
  /** Entry hazards hit a Pokémon as it switches in (Stealth Rock, Spikes, Toxic Spikes, Sticky Web). Opponents are assumed not to hold Heavy-Duty Boots unless it's known. */
  function applyHazards(st, ev, side, i) {
    const p = side === 'mine' ? st.mine[i] : st.foe[i], conds = st.side[side].conds;
    if (!p || p.fainted || !(conds.stealthRock || conds.spikes || conds.toxicSpikes || conds.stickyWeb)) return;
    const F = factsOf(st, side, i);
    const plan = SimMoves.hazardPlan(F, conds, { rockEff: CalcEngine.typeEffectiveness('rock', F.types, gameGen()) });
    const notes = [];
    if (plan.boots && !plan.absorb) { notes.push('Heavy-Duty Boots'); st.hazNotes.set(ev, notes); return; }
    if (plan.frac) {
      const amt = side === 'mine' ? Math.max(1, Math.floor(maxHpOf(i, st) * plan.frac)) : Math.round(plan.frac * 1000) / 10;
      if (side === 'mine') p.hp = clamp(p.hp - amt, 0, maxHpOf(i, st)); else p.hpPct = clamp(Math.round((p.hpPct - amt) * 10) / 10, 0, 100);
      notes.push(`−${amt}${side === 'mine' ? ' HP' : '%'} (${plan.parts.filter(x => /Rock|Spikes ×/.test(x)).join(', ')})`);
      if (side === 'mine' ? p.hp <= 0 : p.hpPct <= 0) { p.fainted = true; p.active = false; notes.push('fainted'); }
    }
    if (plan.absorb) { setCondValue(st, side, 'toxicSpikes', 0, 0, ''); notes.push('absorbed the Toxic Spikes'); }
    if (plan.status && !p.fainted && !p.status) { p.status = plan.status; notes.push(plan.status === 'tox' ? 'badly poisoned' : 'poisoned'); }
    if (plan.speed && !p.fainted) { bump(p, plan.speed.applied); const sp = plan.speed.applied.speed; if (sp) notes.push(`Speed ${sp > 0 ? '+' : '−'}${Math.abs(sp)} (Sticky Web)`); }
    if (notes.length) st.hazNotes.set(ev, notes);
  }
  function initialState() {
    const st = { turn: 1, moved: new Set(), resNotes: new Map(), fxNotes: new Map(), field: { weather: '', terrain: '', trickRoom: false, gravity: false, magicRoom: false, wonderRoom: false }, side: { mine: { conds: emptyConds() }, foe: { conds: emptyConds() } }, mine: [], foe: [], timers: {}, guard: { mine: {}, foe: {} }, talk: new Set(), wish: [], future: [], hazNotes: new Map() };
    S.myTeam.forEach((_, i) => st.mine.push(newMine(i)));
    S.foe.forEach((f, i) => { const fs = newFoe(); fs.active = S.leadsFoe.includes(i); st.foe.push(fs); });
    S.leadsMine.forEach(i => autoField(st, 'mine', i));
    S.leadsFoe.forEach(i => { if (S.foe[i].name) autoField(st, 'foe', i); });
    S.leadsMine.forEach(i => autoIntimidate(st, 'mine', i));
    S.leadsFoe.forEach(i => { if (S.foe[i].name) autoIntimidate(st, 'foe', i); });
    return st;
  }
  function maxHpOf(i, st) { return mineEngine(i, st.mine[i], null).stats.hp; }
  function applyEvent(st, ev) {
    const part = (s, i) => (s === 'mine' ? st.mine[i] : st.foe[i]);
    switch (ev.t) {
      case 'turn': {
        if (S.autoResidual !== false) { const notes = applyResiduals(st).concat(applyDelayed(st)); if (notes.length) st.resNotes.set(ev, notes); }
        endOfTurnUpkeep(st); st.talk.clear(); st.pivot = null;
        st.turn++; st.moved.clear(); tickTimers(st); break;
      }
      case 'move': {
        if (ev.actor.s === 'foe' && ev.move && !st.foe[ev.actor.i].revealed.includes(ev.move)) st.foe[ev.actor.i].revealed.push(ev.move);
        for (const tr of ev.targets) {
          const p = part(tr.s, tr.i); if (!p || tr.immune || tr.blocked) continue;
          if (tr.s === 'mine') {
            p.hp = tr.fainted ? 0 : clamp(p.hp - (tr.lost || 0), 0, maxHpOf(tr.i, st));
          } else p.hpPct = tr.fainted ? 0 : clamp(p.hpPct - (tr.lost || 0), 0, 100);
          if (tr.fainted || (tr.s === 'mine' ? p.hp <= 0 : p.hpPct <= 0)) { p.fainted = true; p.active = false; }
        }
        // the user's own HP after recoil / drain / crash damage, as typed in
        if (ev.self && ev.self.lost != null) {
          const a = part(ev.actor.s, ev.actor.i);
          if (ev.actor.s === 'mine') a.hp = clamp(Math.round(a.hp - ev.self.lost), 0, maxHpOf(ev.actor.i, st)); else a.hpPct = clamp(Math.round((a.hpPct - ev.self.lost) * 10) / 10, 0, 100);
          if (ev.actor.s === 'mine' ? a.hp <= 0 : a.hpPct <= 0) { a.fainted = true; a.active = false; }
        }
        // a Pokémon that gets to use a move has thawed / woken up (Snore and Sleep Talk work while asleep); confusion counts every attempt
        {
          const act = part(ev.actor.s, ev.actor.i), key = `${ev.actor.s}:${ev.actor.i}`;
          if (ev.move === 'sleep-talk') st.talk.add(key);
          if (act.status === 'frz') { act.status = ''; }
          else if (act.status === 'slp' && !SimMoves.SLEEP_USABLE.has(ev.move) && !st.talk.has(key)) { act.status = ''; act.restSleep = false; }
          if ((act.vol || []).includes('conf')) act.confN = (act.confN || 0) + 1;
        }
        if (!ev.missed) applyMoveEffects(st, ev);
        // Destiny Bond: knocking out its holder with a damaging move takes the attacker down too
        if (!ev.missed && !ev.charge && engMove(ev.move).category !== 'status') {
          const atk = part(ev.actor.s, ev.actor.i);
          if (atk && !atk.fainted && ev.targets.some(tr => { const q = part(tr.s, tr.i); return q && tr.fainted && !tr.immune && !tr.blocked && (q.vol || []).includes('dbond') && !(tr.s === ev.actor.s && tr.i === ev.actor.i); })) { if (ev.actor.s === 'mine') atk.hp = 0; else atk.hpPct = 0; atk.fainted = true; atk.active = false; }
        }
        recordMoveUse(st, ev);
        st.moved.add(`${ev.actor.s}:${ev.actor.i}`);
        break;
      }
      case 'cant': {
        // it couldn't act (asleep, frozen, fully paralyzed, flinched, hurt itself in confusion), or a condition ended without it moving
        const p = part(ev.side, ev.i); if (!p) break;
        const key = `${ev.side}:${ev.i}`;
        if (ev.why !== 'recharge') p.charging = null; else p.recharge = 0;
        if (ev.why === 'slp' || ev.why === 'frz') p.sTurns = (p.sTurns || 0) + 1;
        if (ev.why === 'conf') {
          p.confN = (p.confN || 0) + 1;
          if (ev.lost != null) { if (ev.side === 'mine') p.hp = clamp(Math.round(p.hp - ev.lost), 0, maxHpOf(ev.i, st)); else p.hpPct = clamp(Math.round((p.hpPct - ev.lost) * 10) / 10, 0, 100); if (ev.side === 'mine' ? p.hp <= 0 : p.hpPct <= 0) { p.fainted = true; p.active = false; } }
        }
        if (ev.why === 'snap') { p.vol = (p.vol || []).filter(v => v !== 'conf'); p.confN = 0; }
        else if (ev.why === 'wake' || ev.why === 'thaw') { p.status = ''; p.restSleep = false; p.sTurns = 0; p.sFor = ''; }
        else st.moved.add(key);
        break;
      }
      case 'set': {
        const p = ev.side ? part(ev.side, ev.i) : null;
        if (ev.what === 'hp') { if (ev.side === 'mine') { p.hp = clamp(ev.value, 0, maxHpOf(ev.i, st)); } else p.hpPct = clamp(ev.value, 0, 100); p.fainted = (ev.side === 'mine' ? p.hp : p.hpPct) <= 0; if (p.fainted) p.active = false; }
        else if (ev.what === 'status') { p.status = ev.value; p.restSleep = false; p.sTurns = 0; p.sFor = ''; }
        else if (ev.what === 'boost') p.boosts[ev.key] = clamp(ev.value, -6, 6);
        else if (ev.what === 'mega') {
          const before = p.active ? abilityOfActive(st, ev.side, ev.i) : null;
          p.mega = ev.value || null;
          // Mega abilities (Drought, Intimidate, ...) trigger as it Mega Evolves
          if (p.mega && p.active && abilityOfActive(st, ev.side, ev.i) !== before) { autoField(st, ev.side, ev.i); autoIntimidate(st, ev.side, ev.i); }
        }
        else if (ev.what === 'field') { st.field[ev.key] = ev.value; delete st.timers['f:' + ev.key]; }
        else if (ev.what === 'cond') { st.side[ev.side].conds[ev.key] = ev.value; delete st.timers[`c:${ev.side}:${ev.key}`]; }
        else if (ev.what === 'revive') { p.fainted = false; }
        break;
      }
      case 'know': { const k = st.foe[ev.i].know; if (ev.what === 'item') { k.item = ev.value; k.itemKnown = ev.value !== undefined && ev.locked !== false; } else { k.ability = ev.value; k.abilityKnown = ev.locked !== false; } break; }
      case 'switch': {
        const side = ev.side, out = part(side, ev.out), inn = part(side, ev.in);
        const pv = st.pivot && st.pivot.side === side && st.pivot.i === ev.out ? st.pivot : null; st.pivot = null;
        let carry = null;
        if (out) {
          // abilities that act on the way out (only when we're sure of them) and what Baton Pass / Shed Tail hand over
          const outAb = out.fainted ? null : sureAbility(st, side, ev.out);
          const swNotes = [];
          if (outAb === 'natural-cure') { if (out.status) swNotes.push(`${monName(st, side, ev.out)}'s Natural Cure cured its status`); out.status = ''; out.restSleep = false; }
          if (outAb === 'regenerator') { swNotes.push(`${monName(st, side, ev.out)}'s Regenerator restored 1/3 HP`); if (side === 'mine') out.hp = Math.min(maxHpOf(ev.out, st), out.hp + Math.floor(maxHpOf(ev.out, st) / 3)); else out.hpPct = Math.min(100, Math.round((out.hpPct + 100 / 3) * 10) / 10); }
          if (pv && pv.slug === 'baton-pass') carry = { boosts: Object.assign({}, out.boosts), vol: (out.vol || []).filter(v => SimMoves.BATON_VOL.has(v)), volT: Object.assign({}, out.volT), seedBy: out.seedBy };
          else if (pv && pv.slug === 'shed-tail') carry = { boosts: null, vol: ['sub'], volT: {} };
          out.active = false; out.boosts = emptyBoosts(); out.toxN = 0; Object.assign(out, volReset());
          if (swNotes.length) st.fxNotes.set(ev, swNotes);
        }
        if (inn) {
          inn.active = true; inn.fainted = false;
          if (carry) {
            if (carry.boosts) inn.boosts = carry.boosts;
            carry.vol.forEach(v => addVol(inn, v));
            Object.keys(carry.volT).forEach(k => { if (inn.vol.includes(k)) inn.volT[k] = carry.volT[k]; });
            if (carry.seedBy) inn.seedBy = carry.seedBy;
          }
          applyHazards(st, ev, side, ev.in);
        }
        if (inn && inn.fainted) break;
        autoField(st, side, ev.in);
        autoIntimidate(st, side, ev.in);
        break;
      }
      default: break;
    }
    syncStatus(st); triggerItems(st, ev);
  }
  /** A status that just changed starts counting its turns from zero; Rest's two-turn sleep ends with the sleep. */
  function syncStatus(st) {
    for (const p of st.mine.concat(st.foe)) {
      if ((p._st || '') !== (p.status || '')) { p._st = p.status || ''; p.sTurns = 0; }
      if (!p.status) p.restSleep = false;
    }
  }
  function replay() {
    SimMoves.setRuleset(isChamp() ? 'champions' : 'mainline');
    const st = initialState();
    for (const ev of S.log) applyEvent(st, ev);
    UI.curField = st.field;
    return st;
  }
  function pushEvent(ev) { S.log.push(ev); UI.inferCache = null; save(); }

  // ---------- observations & inference ----------
  function buildObs(st) {
    const byFoe = new Map();
    const add = (i, o) => { if (!byFoe.has(i)) byFoe.set(i, []); byFoe.get(i).push(o); };
    const moves = S.log.filter(e => e.t === 'move');
    moves.forEach(ev => {
      if (!ev.snap || ev.missed) return;
      const info = moveDetails.get(ev.move) || {};
      const nDmgTargets = ev.targets.filter(t => t.lost != null).length;
      const mv = engMove(ev.move, { crit: ev.crit, hits: ev.hits || undefined, target: nDmgTargets >= 2 ? undefined : 'selected-pokemon' });
      if (mv.category === 'status') return;
      ev.targets.forEach((tr, k) => {
        if (!ev.snap.targets[k]) return;
        const t0 = ev.snap.targets[k];
        // "It had no effect" on a Pokémon that this type should normally hit: only an ability (Levitate, Flash Fire, ...) explains it.
        if (tr.immune && ev.actor.s === 'mine' && tr.s === 'foe') {
          const fs = st.foe[tr.i];
          const attacker = mineEngine(ev.actor.i, ev.snap.actor, ev.snap.conds.mine, ev.snap.field);
          const defender = foeEngine(foeSpec(tr.i, Object.assign({}, fs, { mega: t0.mega, status: t0.status, boosts: t0.boosts, hpPct: t0.hpPct, itemOv: t0.itemOv, abilOv: t0.abilOv, typeOv: t0.typeOv }), ev.snap.conds.foe, null, 'prior', 'defense', ev.snap.field));
          const field = engineFieldFromSnap(ev.snap, 'mine');
          const byTypeAlone = CalcEngine.calc(attacker, Object.assign({}, defender, { ability: null }), mv, field);
          if (!byTypeAlone.immune) add(tr.i, { kind: 'immune', form: effMega('foe', tr.i, Object.assign({}, fs, { mega: t0.mega })) || S.foe[tr.i].name, attacker, defender, move: mv, field });
          return;
        }
        if (tr.lost == null || tr.lost <= 0) return;
        if (ev.actor.s === 'foe' && tr.s === 'mine') {
          const fs = st.foe[ev.actor.i];
          if (!foeMonOf(ev.actor.i, { mega: ev.snap.actor.mega })) return;
          const attacker = foeEngine(foeSpec(ev.actor.i, Object.assign({}, fs, { mega: ev.snap.actor.mega, status: ev.snap.actor.status, boosts: ev.snap.actor.boosts, hpPct: ev.snap.actor.hpPct, itemOv: ev.snap.actor.itemOv, abilOv: ev.snap.actor.abilOv, typeOv: ev.snap.actor.typeOv }), ev.snap.conds.foe, null, 'prior', 'attack', ev.snap.field));
          const defender = mineEngine(tr.i, t0, ev.snap.conds.mine, ev.snap.field);
          add(ev.actor.i, { kind: 'offense', form: effMega('foe', ev.actor.i, Object.assign({}, fs, { mega: ev.snap.actor.mega })) || S.foe[ev.actor.i].name, attacker, defender, move: mv, field: Object.assign(engineFieldFromSnap(ev.snap, 'foe'), {}), dmg: tr.lost, ko: !!tr.fainted, remaining: t0.hp });
        } else if (ev.actor.s === 'mine' && tr.s === 'foe') {
          const fs = st.foe[tr.i];
          const attacker = mineEngine(ev.actor.i, ev.snap.actor, ev.snap.conds.mine, ev.snap.field);
          const defender = foeEngine(foeSpec(tr.i, Object.assign({}, fs, { mega: t0.mega, status: t0.status, boosts: t0.boosts, hpPct: t0.hpPct, itemOv: t0.itemOv, abilOv: t0.abilOv, typeOv: t0.typeOv }), ev.snap.conds.foe, null, 'prior', 'defense', ev.snap.field));
          add(tr.i, { kind: 'bulk', form: effMega('foe', tr.i, Object.assign({}, fs, { mega: t0.mega })) || S.foe[tr.i].name, attacker, defender, move: mv, field: engineFieldFromSnap(ev.snap, 'mine'), dropPct: tr.lost, beforePct: t0.hpPct, ko: !!tr.fainted });
        }
      });
    });
    // turn-order observations
    // Effective priority of a logged move, counting ability boosts (Prankster, Gale Wings, Triage). null = can't tell, so the pair says nothing about speed.
    const SLOW_MAKERS = new Set(['lagging-tail', 'full-incense', 'quick-claw', 'custap-berry']);
    const evPri = ev => {
      const em = engMove(ev.move), base = (moveDetails.get(ev.move) || {}).priority || 0, i = ev.actor.i;
      const m = { type: em.type, status: em.category === 'status', heal: em.flags.has('heal') || ((sim.extras.get(ev.move) || {}).drain || 0) > 0 };
      if (ev.actor.s === 'mine') {
        const spec = mineSpec(i, ev.snap.actor, null), mx = maxHpOf(i, st);
        if (SLOW_MAKERS.has(spec.item) || spec.ability === 'stall' || spec.ability === 'mycelium-might') return null;
        m.full = ev.snap.actor.hp >= mx;
        return base + SimMoves.prioAdj(spec.ability, m);
      }
      const fs = st.foe[i], mon = foeMonOf(i, { mega: ev.snap.actor.mega }); if (!mon) return null;
      const known = fs.know.abilityKnown ? [fs.know.ability] : (effMega('foe', i, { mega: ev.snap.actor.mega }) && mon.abilities[0] ? [mon.abilities[0].name] : mon.abilities.map(x => x.name));
      m.full = (ev.snap.actor.hpPct || 100) >= 100;
      const adjs = new Set(known.map(ab => SimMoves.prioAdj(ab, m)));
      if (adjs.size > 1 || known.includes('stall') || known.includes('mycelium-might')) return null;
      if (fs.know.itemKnown && SLOW_MAKERS.has(fs.know.item)) return null;
      return base + [...adjs][0];
    };
    const tainted = new Set(moves.filter(e => SimMoves.ORDER_TAINT.has(e.move)).map(e => e.turn));
    for (let k = 0; k + 1 < moves.length; k++) {
      const a = moves[k], b = moves[k + 1];
      if (a.turn !== b.turn || a.actor.s === b.actor.s || !a.snap || !b.snap) continue;
      if (tainted.has(a.turn)) continue;
      const pa = evPri(a), pb = evPri(b);
      if (pa == null || pb == null || pa !== pb) continue;
      const foeEv = a.actor.s === 'foe' ? a : b, mineEv = a.actor.s === 'mine' ? a : b;
      const mySpeed = mineEngine(mineEv.actor.i, mineEv.snap.actor, mineEv.snap.conds.mine, mineEv.snap.field).speedFinal;
      add(foeEv.actor.i, { kind: 'order', form: effMega('foe', foeEv.actor.i, Object.assign({}, st.foe[foeEv.actor.i], { mega: foeEv.snap.actor.mega })) || S.foe[foeEv.actor.i].name, mySpeed, foeFirst: a.actor.s === 'foe', trickRoom: !!a.snap.field.trickRoom,
        foeBoost: foeEv.snap.actor.boosts.speed || 0, foeTailwind: !!foeEv.snap.conds.foe.tailwind, foePar: foeEv.snap.actor.status === 'par',
        foeStatus: foeEv.snap.actor.status, weather: a.snap.field.weather, terrain: a.snap.field.terrain });
    }
    return byFoe;
  }
  function engineFieldFromSnap(snap, attackerSide) {
    const other = attackerSide === 'mine' ? 'foe' : 'mine';
    return { format: S.format === 'singles' ? 'singles' : 'doubles', weather: snap.field.weather, terrain: snap.field.terrain, gravity: snap.field.gravity, magicRoom: snap.field.magicRoom, wonderRoom: snap.field.wonderRoom,
      gen: gameGen(), attackerSide: snap.conds[attackerSide], defenderSide: snap.conds[other], fast: true };
  }
  function inferAll(st) {
    if (UI.inferCache && UI.inferCache.len === S.log.length) return UI.inferCache.res;
    const res = {}; const t0 = performance.now();
    let obsMap;
    try { obsMap = buildObs(st); } catch (e) { console.error('observation build failed', e); obsMap = new Map(); }
    for (const [i, list] of obsMap) {
      const fs = st.foe[i], mon = foeMonOf(i, fs); if (!mon) continue;
      const current = effMega('foe', i, fs) || S.foe[i].name;
      const usable = list.filter(o => o.form === current);
      if (!usable.length) continue;
      try {
        const know = { itemKnown: fs.know.itemKnown, item: fs.know.item, abilityKnown: fs.know.abilityKnown, ability: fs.know.ability };
        const pri = foePri(i, fs);
        res[i] = SimEngine.inferFoe({ base: mon.stats, canEvolve: !mon.isFinalEvolution }, usable, { champ: isChamp(), level: level(), pri, know,
          abilities: SimEngine.abilityCandidates(mon, pri, know) });
      } catch (e) { console.error('inference failed', e); }
    }
    UI.inferCache = { len: S.log.length, res, ms: Math.round(performance.now() - t0) };
    return res;
  }

  // ---------- matchup matrix (team preview) ----------
  function computeMatrix() {
    const key = [S.game, S.format, S.teamId, S.foe.map(f => f.name).join(','), S.myTeam.length].join('|');
    if (UI.matrix && UI.matrixKey === key) return UI.matrix;
    const st0 = { field: { weather: '', terrain: '', gravity: false, magicRoom: false, wonderRoom: false }, side: { mine: { conds: emptyConds() }, foe: { conds: emptyConds() } } };
    const field = Object.assign(engineField(st0, 'mine', true));
    const cells = S.myTeam.map((slot, i) => {
      const mineM = mineEngine(i, null, null);
      const mineMoves = (slot.moves || []).filter(Boolean).map(s => ({ slug: s, engine: engMove(s) })).filter(m => m.engine.category !== 'status');
      return S.foe.map((f, j) => {
        if (!f.name) return null;
        const fs = newFoe(), mon = foeMonOf(j, fs); if (!mon) return null;
        const foeM = foeEngine(foeSpec(j, fs, null, null, 'prior', 'attack'));
        const fm = SimEngine.foeMoveList(mon, foePri(j, fs), [], 6).map(m => ({ slug: m.slug, engine: engMove(m.slug) }));
        const r = SimEngine.matchup(mineM, mineMoves, foeM, fm, field);
        return r;
      });
    });
    UI.matrix = cells; UI.matrixKey = key;
    return cells;
  }

  // ---------- rendering ----------
  const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
  const tbadge = t => `<span class="tbadge" style="background:${typeColor(t)}">${esc(formatName(t))}</span>`;
  const sprite = (mon, cls) => (mon ? `<img class="${cls || 'sm-sprite'}" src="${spriteUrl(mon.spriteId || mon.id)}" alt="" onerror="this.onerror=null;this.src='${spriteFallbackUrl(mon.spriteId || mon.id)}';this.onerror=function(){this.src='${PLACEHOLDER_SPRITE}'};">` : '');
  const fmtPct = n => (Math.round(n * 10) / 10);

  function render() {
    if (!root) return;
    root.querySelector('#sim-steps').innerHTML = [['setup', '1 · Setup'], ['matchups', '2 · Matchups'], ['battle', '3 · Battle']].map(([k, l]) => `<button type="button" class="${S.phase === k ? 'active' : ''}" data-act="phase" data-phase="${k}">${l}</button>`).join('');
    root.querySelector('#sim-format').innerHTML = [['doubles', isChamp() ? 'VGC (Doubles)' : 'Doubles'], ['singles', 'Singles']].map(([k, l]) => `<button type="button" class="${S.format === k ? 'active' : ''}" data-act="format" data-format="${k}">${l}</button>`).join('');
    const body = root.querySelector('#sim-body');
    if (sim.loading) { body.innerHTML = '<div class="sm-empty">Loading Pokémon data…</div>'; return; }
    if (sim.error) { body.innerHTML = `<div class="sm-empty">Couldn't load Pokémon data: ${esc(sim.error)}<br><button type="button" class="reset-btn" data-act="retry">Retry</button></div>`; return; }
    try {
      if (S.phase === 'setup') body.innerHTML = setupHtml();
      else if (S.phase === 'matchups') body.innerHTML = matchupsHtml();
      else body.innerHTML = battleHtml();
    } catch (e) { console.error(e); body.innerHTML = `<div class="sm-empty">Something went wrong drawing this screen (${esc(e.message)}).<br><button type="button" class="reset-btn" data-act="phase" data-phase="setup">Back to setup</button></div>`; }
  }

  // ----- setup -----
  function setupHtml() {
    const teamOpts = (typeof teams !== 'undefined' ? teams : []).map(t => {
      const g = GAMES.find(x => x.vg === t.game);
      return opt(t.id, `${t.name} — ${t.game === CHAMPIONS_VG ? 'Champions' : (g ? g.label : t.game)}`, t.id === S.teamId);
    }).join('');
    const mineCards = S.myTeam.length ? S.myTeam.map(sl => {
      const mon = rosterMon(sl.pokemonName);
      return `<div class="sm-mini">${sprite(mon)}<div><b>${esc(sl.nickname || sl.displayName)}</b><div class="sm-dim">${esc(sl.item ? formatName(sl.item) : 'no item')} · ${(sl.moves || []).filter(Boolean).map(formatName).join(', ') || 'no moves'}</div></div></div>`;
    }).join('') : `<div class="sm-dim">${(typeof teams !== 'undefined' ? teams : []).length ? 'Choose one of your saved teams.' : 'No saved teams yet — build one in the Team Builder first.'}</div>`;
    const foeRows = S.foe.map((f, i) => {
      const mon = rosterMon(f.name);
      return `<div class="sm-foe-row">${mon ? sprite(mon, 'sm-sprite-s') : '<span class="sm-sprite-s"></span>'}<div class="calc-picker"><input type="text" data-picker="foe" data-i="${i}" placeholder="Opponent Pokémon ${i + 1}…" value="${esc(mon ? monDisplayName(mon) : '')}" autocomplete="off"><div class="option-dropdown"></div></div>${mon ? `<span class="sm-types">${mon.types.map(tbadge).join('')}</span>` : ''}</div>`;
    }).join('');
    const ready = S.myTeam.length && S.foe.filter(f => f.name).length;
    return `<div class="sm-setup">
      <section class="sm-card side-a"><h3>Your team</h3>
        <select data-f="team"><option value="">Choose a saved team…</option>${teamOpts}</select>
        <div class="sm-mini-list">${mineCards}</div></section>
      <section class="sm-card side-b"><h3>Opponent's team</h3>
        <div class="sm-foe-list">${foeRows}</div>
        <details class="sm-paste"><summary>Paste the opponent's team instead</summary>
          <textarea id="sim-paste" placeholder="One Pokémon per line, or a full Pokepaste export…"></textarea>
          <button type="button" class="reset-btn" data-act="fill-paste">Fill from paste</button></details>
        <div class="sm-dim" id="sim-msg">${esc(UI.msg)}</div></section>
      <div class="sm-setup-foot"><button type="button" class="sm-go" data-act="phase" data-phase="matchups"${ready ? '' : ' disabled'}>Analyze matchups →</button>
        <span class="sm-dim">${isChamp() ? 'Opponent sets come from real Champions usage data.' : 'No usage data outside Champions — opponents are assumed to be uninvested, with worst-case ranges shown.'}</span></div>
    </div>`;
  }

  // ----- matchups -----
  function scoreColor(score) {
    const t = (clamp(score, -1, 1) + 1) / 2;
    const r = Math.round(200 - 150 * t), g = Math.round(70 + 120 * t), b = 80;
    return `rgba(${r},${g},${b},.55)`;
  }
  function matchupsHtml() {
    if (!S.myTeam.length || !S.foe.some(f => f.name)) return `<div class="sm-empty">Add your team and the opponent's Pokémon first.<br><button type="button" class="reset-btn" data-act="phase" data-phase="setup">Go to setup</button></div>`;
    const M = computeMatrix();
    const head = S.foe.map(f => { const mon = rosterMon(f.name); return `<th>${mon ? sprite(mon, 'sm-sprite-s') + `<div>${esc(monDisplayName(mon))}</div>` : ''}</th>`; }).join('');
    const rowAvg = M.map(row => { const v = row.filter(Boolean).map(c => c.score); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
    const colAvg = S.foe.map((_, j) => { const v = M.map(r => r[j]).filter(Boolean).map(c => c.score); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
    const rows = S.myTeam.map((slot, i) => {
      const mon = rosterMon(slot.pokemonName);
      const role = S.leadsMine.includes(i) ? 'front' : S.backMine.includes(i) ? 'back' : '';
      const cells = M[i].map((c, j) => {
        if (!c) return '<td class="sm-cell none">—</td>';
        const m = c.mine.best, f = c.foe.best;
        const sel = UI.cell && UI.cell.i === i && UI.cell.j === j ? ' sel' : '';
        return `<td class="sm-cell${sel}" data-act="cell" data-i="${i}" data-j="${j}" style="background:${scoreColor(c.score)}" title="${esc(c.label)}">
          <div class="sm-cell-main">${c.score > 0.05 ? '+' : ''}${Math.round(c.score * 100)}</div>
          <div class="sm-cell-sub">${m ? Math.round(m.avg) : 0}% / ${f ? Math.round(f.avg) : 0}%</div>
          <div class="sm-cell-spd">${c.speed > 0 ? 'faster' : c.speed < 0 ? 'slower' : 'tie'}</div></td>`;
      }).join('');
      return `<tr><th class="sm-rowhead ${role}" data-act="role" data-i="${i}" title="Click to set Front / Back / Bench">${sprite(mon, 'sm-sprite-s')}<div><b>${esc(slot.nickname || monDisplayName(mon))}</b><div class="sm-dim">${role ? role.toUpperCase() : 'bench'}</div></div></th>${cells}
        <td class="sm-total"><div class="sm-bar"><i style="width:${Math.round((rowAvg[i] + 1) / 2 * 100)}%;background:${scoreColor(rowAvg[i])}"></i></div><span>${rowAvg[i] > 0 ? '+' : ''}${Math.round(rowAvg[i] * 100)}</span></td></tr>`;
    }).join('');
    const foot = `<tr class="sm-colfoot"><th>Threat to you</th>${colAvg.map(v => `<td><div class="sm-bar"><i style="width:${Math.round((-v + 1) / 2 * 100)}%;background:${scoreColor(-v)}"></i></div></td>`).join('')}<td></td></tr>`;
    const ranked = S.myTeam.map((s, i) => ({ i, v: rowAvg[i] })).sort((a, b) => b.v - a.v);
    const threats = S.foe.map((f, j) => ({ j, v: colAvg[j] })).filter(x => S.foe[x.j].name).sort((a, b) => a.v - b.v);
    const detail = UI.cell ? cellDetailHtml(M[UI.cell.i][UI.cell.j], UI.cell.i, UI.cell.j) : '<div class="sm-dim">Click a cell for the full breakdown.</div>';
    return `<div class="sm-matchups">
      <div class="sm-matrix-wrap"><table class="sm-matrix"><thead><tr><th></th>${head}<th>Overall</th></tr></thead><tbody>${rows}${foot}</tbody></table>
        <div class="sm-legend">Each cell: score (−100…+100), then <b>your best move % / their best move %</b> on the other, and who outspeeds. Green favors you.</div></div>
      <div class="sm-side">
        <section class="sm-card"><h3>Best picks into this team</h3>${ranked.slice(0, 4).map((x, n) => `<div class="sm-rank"><span>${n + 1}</span>${sprite(rosterMon(S.myTeam[x.i].pokemonName), 'sm-sprite-s')}<b>${esc(S.myTeam[x.i].nickname || S.myTeam[x.i].displayName)}</b><em>${x.v > 0 ? '+' : ''}${Math.round(x.v * 100)}</em></div>`).join('')}</section>
        <section class="sm-card"><h3>Biggest threats</h3>${threats.slice(0, 3).map(x => `<div class="sm-rank">${sprite(rosterMon(S.foe[x.j].name), 'sm-sprite-s')}<b>${esc(monDisplayName(rosterMon(S.foe[x.j].name)))}</b><em>${Math.round(-x.v * 100)}</em></div>`).join('')}</section>
        <section class="sm-card"><h3>Pick your four</h3>
          <div class="sm-dim">Click a row name to cycle Front → Back → Bench (${nActive()} front, up to ${S.format === 'singles' ? 2 : 2} back).</div>
          <h4>Opponent's leads</h4>
          <div class="sm-chips">${S.foe.map((f, j) => (f.name ? `<button type="button" class="sm-chip${S.leadsFoe.includes(j) ? ' on' : ''}" data-act="foe-lead" data-j="${j}">${esc(monDisplayName(rosterMon(f.name)))}</button>` : '')).join('')}</div>
          <button type="button" class="sm-go" data-act="start"${S.leadsMine.length ? '' : ' disabled'}>Start battle →</button></section>
      </div>
      <section class="sm-card sm-detail">${detail}</section></div>`;
  }
  function cellDetailHtml(c, i, j) {
    if (!c) return '';
    const slot = S.myTeam[i], fmon = rosterMon(S.foe[j].name);
    const line = (r, who) => `<div class="sm-dline"><span class="mvchip" style="background:${typeColor(r.move.engine.type)}">${esc(formatName(r.move.slug))}</span><b>${fmtPct(r.pctMin)}–${fmtPct(r.pctMax)}%</b><span class="sm-dim">${r.immune ? 'no effect' : r.hits <= 1 ? 'OHKO' : r.hits + 'HKO'}</span></div>`;
    return `<h3>${esc(slot.nickname || slot.displayName)} vs ${esc(monDisplayName(fmon))} <span class="sm-verdict">${esc(c.label)}</span></h3>
      <div class="sm-two"><div><h4>Your moves</h4>${c.mine.all.map(r => line(r)).join('') || '<div class="sm-dim">No damaging moves.</div>'}</div>
      <div><h4>Their likely moves</h4>${c.foe.all.map(r => line(r)).join('') || '<div class="sm-dim">No data.</div>'}</div></div>
      <div class="sm-dim">Speed: yours ${c.mineSpeed} vs theirs ~${c.foeSpeed} (${c.speed > 0 ? 'you outspeed' : c.speed < 0 ? 'they outspeed' : 'speed tie'}). Their stats use the most common spread and item from usage data.</div>`;
  }

  // ----- battle -----
  function koBadge(res, remPct) {
    if (!res || res.immune) return { t: 'no effect', cls: 'none' };
    if (res.noDamage) return { t: '—', cls: 'none' };
    if (res.pctMin >= remPct) return { t: 'KO', cls: 'ko1' };
    if (res.pctMax >= remPct) return { t: 'KO chance', cls: 'ko1p' };
    const h = Math.ceil(remPct / Math.max(0.1, res.avg));
    return { t: h + 'HKO', cls: h <= 2 ? 'ko2' : 'none' };
  }
  const hpPctOfMine = (i, st) => { const m = mineEngine(i, st.mine[i], null); return st.mine[i].hp / m.stats.hp * 100; };

  function battleHtml() {
    const st = replay(), infer = inferAll(st);
    const actM = S.myTeam.map((_, i) => i).filter(i => st.mine[i].active);
    const actF = S.foe.map((_, i) => i).filter(i => st.foe[i].active && S.foe[i].name);
    const mineCards = actM.map(i => mineCardHtml(i, st, infer, actF)).join('') || '<div class="sm-dim sm-pad">No active Pokémon. Use the bench below to send one in.</div>';
    const foeCards = actF.map(j => foeCardHtml(j, st, infer, actM)).join('') || '<div class="sm-dim sm-pad">Pick which opponent Pokémon are out from their bench below.</div>';
    const benchM = S.myTeam.map((_, i) => i).filter(i => !st.mine[i].active && (S.leadsMine.includes(i) || S.backMine.includes(i))).map(i => benchChip('mine', i, st)).join('');
    const benchF = S.foe.map((f, j) => j).filter(j => S.foe[j].name && !st.foe[j].active).map(j => benchChip('foe', j, st)).join('');
    return `<div class="sm-battle">
      <div class="sm-col side-a"><h3 class="sm-coltitle">Your side</h3>${mineCards}<div class="sm-bench">${benchM}</div></div>
      <div class="sm-center">${centerHtml(st, actM, actF)}${speedLadderHtml(st, infer, actM, actF)}</div>
      <div class="sm-col side-b"><h3 class="sm-coltitle">Opponent</h3>${foeCards}<div class="sm-bench">${benchF}</div></div></div>`;
  }
  function benchChip(side, i, st) {
    const mon = side === 'mine' ? rosterMon(S.myTeam[i].pokemonName) : rosterMon(S.foe[i].name);
    const p = side === 'mine' ? st.mine[i] : st.foe[i];
    const hp = side === 'mine' ? Math.round(hpPctOfMine(i, st)) : Math.round(p.hpPct);
    const activeCount = (side === 'mine' ? st.mine : st.foe).filter((x, k) => x.active && (side === 'mine' || S.foe[k].name)).length;
    return `<button type="button" class="sm-bench-chip${p.fainted ? ' fainted' : ''}" data-act="sendout" data-side="${side}" data-i="${i}" title="${p.fainted ? 'Fainted' : activeCount >= nActive() ? 'Switch in (choose who leaves)' : 'Send out'}">${sprite(mon, 'sm-sprite-s')}<span>${esc(side === 'mine' ? (S.myTeam[i].nickname || monDisplayName(mon)) : monDisplayName(mon))}</span><i>${p.fainted ? 'KO' : hp + '%'}</i></button>`;
  }

  function stagesHtml(side, i, boosts) {
    return BOOST_KEYS.concat(['accuracy', 'evasion']).map(k => { const v = boosts[k] || 0; return v ? `<span class="sm-stage ${v > 0 ? 'up' : 'down'}">${STAT_LABELS[k] || (k === 'accuracy' ? 'Acc' : 'Eva')} ${v > 0 ? '+' : ''}${v}</span>` : ''; }).join('');
  }
  /** Status badge; sleep / freeze / paralysis also show what to expect on its next move (Champions and mainline differ). */
  function statusChip(s, p) {
    if (!s) return '';
    const od = p ? SimMoves.statusOdds(s, p.sTurns, p.restSleep) : null;
    return `<span class="sm-stage down"${od ? ` title="${esc(od.title)}"` : ''}>${esc(STATUS_OPTS.find(o => o[0] === s)[1])}${od ? ` · ${esc(od.label)}` : ''}</span>`;
  }
  /** Badges for volatile conditions (with turns left / the move they point at), Protect, rampage and Choice locks. */
  function volChips(p, F) {
    const out = (p.vol || []).map(k => {
      let t = SimMoves.VOL_LABEL[k] || k, title = '';
      if (p.volD && p.volD[k]) t += `: ${formatName(p.volD[k])}`;
      if (p.volT && p.volT[k]) t += ` · ${p.volT[k]} left`;
      if (k === 'conf') { const od = SimMoves.statusOdds('conf', p.confN); if (od) { t += ` · ${od.label}`; title = od.title; } }
      return `<span class="sm-stage down"${title ? ` title="${esc(title)}"` : ''}>${esc(t)}</span>`;
    });
    if (p.typeOv) out.push(`<span class="sm-stage down" title="Its type was changed">Type: ${esc(p.typeOv.length ? p.typeOv.map(formatName).join('/') : 'none')}</span>`);
    if (p.prot) out.push(`<span class="sm-stage up" title="Moves aimed at it this turn are blocked unless they get through protection">${esc(formatName(p.prot))}</span>`);
    if (p.lock) out.push(`<span class="sm-stage down" title="Locked in for 2–3 turns, then it becomes confused">Locked: ${esc(formatName(p.lock.move))} · turn ${p.lock.n} of 2–3</span>`);
    else if (p.choice && F && SimMoves.isChoice(F) && !(p.vol || []).includes('encore')) out.push(`<span class="sm-stage down" title="Choice item: stuck with this move until it switches out">Locked: ${esc(formatName(p.choice))}</span>`);
    if (p.protStreak > 0 && !p.prot) out.push(`<span class="sm-stage" title="Protect-style moves get less likely to work when used turn after turn">Protect next: ${Math.round(SimMoves.protectChance(p.protStreak) * 100)}%</span>`);
    if (p.charging) out.push(`<span class="sm-stage up" title="${p.charging.semi ? 'Semi-invulnerable: most moves miss it this turn' : 'Charging up — it attacks next turn'}">${p.charging.semi ? 'Out of reach' : 'Charging'}: ${esc(formatName(p.charging.move))}</span>`);
    if (p.recharge) out.push(`<span class="sm-stage down" title="It can’t move next turn">Must recharge</span>`);
    if (p.redirect) out.push(`<span class="sm-stage up" title="Single-target moves aimed at its side go to it this turn">${esc(formatName(p.redirect))}</span>`);
    return out.join('');
  }

  function mineCardHtml(i, st, infer, actF) {
    const slot = S.myTeam[i], ms = st.mine[i], mon = mineMonOf(i, ms), m = mineEngine(i, ms, st.side.mine.conds);
    const pct = ms.hp / m.stats.hp * 100;
    const editing = UI.edit && UI.edit.side === 'mine' && UI.edit.i === i;
    // rows of "my move → each opposing Pokémon" for a given attacker form; foeMega adds the numbers vs. an opponent that could still Mega Evolve
    const moveRowsFor = (m, foeMega) => (slot.moves || []).filter(Boolean).map(slug => {
      const em = engMove(slug); if (em.category === 'status') return `<div class="sm-move"><span class="mvchip" style="background:${typeColor(em.type)}">${esc(formatName(slug))}</span><span class="sm-dim">status</span></div>`;
      const cols = actF.map(j => {
        const fs = st.foe[j], key = em.category === 'physical' ? 'defense' : 'special-defense';
        const likely = SimEngine.moveResult(m, foeEngine(foeSpec(j, fs, st.side.foe.conds, infer[j], 'likely', key)), em, engineField(st, 'mine'));
        const lo = SimEngine.moveResult(m, foeEngine(foeSpec(j, fs, st.side.foe.conds, infer[j], 'minBulk', key)), em, engineField(st, 'mine', true));
        const hi = SimEngine.moveResult(m, foeEngine(foeSpec(j, fs, st.side.foe.conds, infer[j], 'maxBulk', key)), em, engineField(st, 'mine', true));
        const b = koBadge(likely, fs.hpPct);
        const tgt = monDisplayName(foeMonOf(j, fs));
        // if one of their possible abilities would make this move do nothing (Levitate vs Ground, Flash Fire vs Fire, ...), say so
        const risks = fs.know.abilityKnown ? [] : SimEngine.immunityRisks(foeAbilityOdds(j, fs, infer[j]), em.type);
        const riskTxt = risks.length ? `<small class="sm-risk" title="Possible ability that would make this move do nothing">immune if ${risks.map(r => `${esc(formatName(r.slug))} ${Math.round(r.p * 100)}%`).join(' / ')}</small>` : '';
        // if that opponent could still Mega Evolve, its bulk (and so these numbers) would change
        const megaTxt = !foeMega ? '' : megaChoices(st, 'foe', j).map(v => {
          const mi = infer[j] ? { map: infer[j].map } : null;
          const r = SimEngine.moveResult(m, foeEngine(foeSpec(j, withMega(fs, v), st.side.foe.conds, mi, 'likely', key)), em, engineField(st, 'mine'));
          const mb = koBadge(r, fs.hpPct);
          return `<small class="sm-mega-line" title="If it Mega Evolves into ${esc(monDisplayName(v))}">vs ${esc(monDisplayName(v))} <b>${fmtPct(r.pctMin)}–${fmtPct(r.pctMax)}%</b> <i class="${mb.cls}">${mb.t}</i></small>`;
        }).join('');
        return `<span class="sm-res" title="vs ${esc(tgt)}: likely ${fmtPct(likely.pctMin)}–${fmtPct(likely.pctMax)}%, no investment up to ${fmtPct(lo.pctMax)}%, max bulk down to ${fmtPct(hi.pctMin)}%"><em class="sm-tg tf">${esc(tgt)}</em><b>${fmtPct(likely.pctMin)}–${fmtPct(likely.pctMax)}%</b><i class="${b.cls}">${b.t}</i><small>${fmtPct(hi.pctMin)}–${fmtPct(lo.pctMax)}%</small>${riskTxt}${megaTxt}</span>`;
      }).join('');
      return `<div class="sm-move"><span class="mvchip" style="background:${typeColor(em.type)}">${esc(formatName(slug))}</span>${cols || '<span class="sm-dim">no target</span>'}</div>`;
    }).join('');
    const moveRows = moveRowsFor(m, true);
    // what-if: the same moves if this Pokémon Mega Evolves (only while its side still can)
    const megaBoxes = megaChoices(st, 'mine', i).map(v => {
      const mM = mineEngine(i, withMega(ms, v), st.side.mine.conds), key = `mine:${i}:${v.name}`, closed = !UI.megaOpen.has(key);
      return `<div class="sm-megabox"><div class="sm-mega-head"><b>Mega Evolve → ${esc(monDisplayName(v))}</b>
        <span class="sm-types">${v.types.map(tbadge).join('')}</span>
        <span class="sm-dim">${esc(formatName(mM.ability || '—'))} · Spe ${mM.speedFinal} <small>(now ${m.speedFinal})</small></span>
        <span class="sm-mega-actions"><button type="button" class="sm-go sm-mega-btn" data-act="mega" data-side="mine" data-i="${i}" data-mega="${esc(v.name)}">Mega Evolve</button>
        <button type="button" class="sm-linkbtn" data-act="mega-toggle" data-key="${esc(key)}">${closed ? 'Show numbers' : 'Hide numbers'}</button></span></div>
        ${closed ? '' : `<div class="sm-moves"><div class="sm-dim">Your moves as ${esc(monDisplayName(v))}</div>${moveRowsFor(mM, false) || '<div class="sm-dim">No moves on this set.</div>'}</div>`}</div>`;
    }).join('');
    const stone = (() => { const it = slot.item ? itemsForGame(S.game).find(x => x.slug === slot.item) : null; return it ? megaVariantForStone(it, slot.pokemonName, sim.roster) : null; })();
    return `<div class="sm-mon side-a${ms.fainted ? ' fainted' : ''}">
      <div class="sm-mon-head" data-act="actor" data-side="mine" data-i="${i}" title="Click to log this Pokémon's move">${sprite(mon, 'sm-sprite-l')}
        <div><b>${esc(slot.nickname || monDisplayName(mon))}</b><div class="sm-types">${mon.types.map(tbadge).join('')}</div>
        <div class="sm-dim">${esc(formatName(m.ability || '—'))} · ${esc(slot.item ? formatName(slot.item) : 'no item')}</div></div></div>
      <div class="sm-hp"><div class="hp-track"><div class="hp-fill ${pct <= 20 ? 'low' : pct <= 50 ? 'mid' : 'ok'}" style="width:${pct}%"></div></div><span>${ms.hp} / ${m.stats.hp} HP (${Math.round(pct)}%)</span></div>
      <div class="sm-stagerow">${stagesHtml('mine', i, ms.boosts)}${statusChip(ms.status, ms)}${volChips(ms, factsOf(st, 'mine', i))}${ms.mega ? '<span class="sm-stage up">Mega Evolved</span>' : ''}<span class="sm-dim">Spe ${m.speedFinal}</span></div>
      <div class="sm-moves"><div class="sm-dim">Your moves — damage to each opposing Pokémon <small>(likely · range across possible bulk)</small></div>${moveRows || '<div class="sm-dim">No moves on this set.</div>'}</div>
      ${megaBoxes}
      <button type="button" class="sm-linkbtn" data-act="edit" data-side="mine" data-i="${i}">${editing ? 'Close overrides' : 'Override…'}</button>${editing ? overrideHtml('mine', i, st, stone) : ''}</div>`;
  }

  /** Odds for each ability a foe could have: narrowed by what's been logged if anything was, otherwise from usage data. */
  function foeAbilityOdds(j, fs, inf) {
    const mon = foeMonOf(j, fs), pri = foePri(j, fs);
    const know = { abilityKnown: fs.know.abilityKnown, ability: fs.know.ability };
    if (!fs.know.abilityKnown && inf && inf.abilities && inf.abilities.length && inf.abilities.every(a => a.slug)) return inf.abilities;
    return SimEngine.abilityCandidates(mon, pri, know);
  }

  function foeCardHtml(j, st, infer, actM) {
    const fs = st.foe[j], mon = foeMonOf(j, fs), pri = foePri(j, fs), inf = infer[j];
    const abOdds = foeAbilityOdds(j, fs, inf);
    const abLocked = fs.know.abilityKnown, abNarrowed = !!(inf && inf.abilities && inf.abilities.length && inf.n);
    const abTop = abOdds[0];
    const ab = abLocked ? fs.know.ability : (abOdds.length === 1 || (abTop && abTop.p >= 0.6) ? abTop.slug : null);
    // Ability / item: one dropdown each. Closed, it reads out the odds; opening it lets you lock one in (or unlock).
    const pctTxt = list => list.map(a => `${formatName(a.slug)} ${Math.round(a.p * 100)}%`).join(' / ');
    const abSelect = abOdds.length > 1 || abLocked ? `<label class="sm-sel"><span>Ability</span><select data-ov="ability" data-i="${j}" title="Odds from usage data${abNarrowed ? ', updated from what you logged' : ''}. Pick one to lock it in.">
      <option value=""${abLocked ? '' : ' selected'}>${abLocked ? 'Unlock (use odds)' : esc(pctTxt(abOdds.filter(a => a.slug).slice(0, 3)))}</option>
      ${abOdds.filter(a => a.slug).map(a => `<option value="${esc(a.slug)}"${abLocked && fs.know.ability === a.slug ? ' selected' : ''}>${abLocked && fs.know.ability === a.slug ? '🔒 ' : 'Lock: '}${esc(formatName(a.slug))} (${Math.round(a.p * 100)}%)</option>`).join('')}</select></label>` : '';
    const items = (inf && inf.items && inf.items.length ? inf.items : (pri ? pri.items.slice().sort((a, b) => b.p - a.p) : [])).filter(x => x.slug && (x.p >= 0.01 || (fs.know.itemKnown && fs.know.item === x.slug))).slice(0, 8);
    const itemLocked = fs.know.itemKnown;
    const itemSelect = `<label class="sm-sel"><span>Item</span><select data-ov="item" data-i="${j}" title="Odds from usage data. Pick one to lock it in.">
      <option value=""${itemLocked ? '' : ' selected'}>${itemLocked ? 'Unlock (use odds)' : esc(pctTxt(items.slice(0, 3)) || 'unknown')}</option>
      ${items.map(x => `<option value="${esc(x.slug)}"${itemLocked && fs.know.item === x.slug ? ' selected' : ''}>${itemLocked && fs.know.item === x.slug ? '🔒 ' : 'Lock: '}${esc(formatName(x.slug))} (${Math.round(x.p * 100)}%)</option>`).join('')}
      <option value="__none"${itemLocked && !fs.know.item ? ' selected' : ''}>${itemLocked && !fs.know.item ? '🔒 ' : 'Lock: '}no item</option></select></label>`;
    const revealed = fs.revealed.map(s => `<span class="mvchip" style="background:${typeColor((moveDetails.get(s) || {}).type)}">${esc(formatName(s))}</span>`).join('');
    const moveRowsHtml = (arr, key) => (!arr.length ? '<div class="sm-dim">No damaging moves known.</div>'
      : arr.slice(0, 4).join('') + (arr.length > 4 ? det(key, `<span class="sm-dim">${arr.length - 4} more move${arr.length > 5 ? 's' : ''}</span>`, `<div class="sm-moves">${arr.slice(4).join('')}</div>`, false) : ''));
    // rows of "their move → each of my active Pokémon" for a given form of this opponent; myMega adds the numbers vs. one of mine that could still Mega Evolve
    const threatRowsFor = (fsF, infF, monF, myMega) => SimEngine.foeMoveList(monF, foePri(j, fsF), fs.revealed, 6).map(mv => {
      const em = engMove(mv.slug);
      const key = em.category === 'physical' ? 'attack' : 'special-attack';
      const cols = actM.map(i => {
        const ms = st.mine[i], defM = mineEngine(i, ms, st.side.mine.conds);
        const likelyM = foeEngine(foeSpec(j, fsF, st.side.foe.conds, infF, 'likely', key));
        const worstM = foeEngine(foeSpec(j, fsF, st.side.foe.conds, infF, 'maxOff', key));
        const rl = SimEngine.moveResult(likelyM, defM, em, engineField(st, 'foe'));
        const rw = SimEngine.moveResult(worstM, defM, em, engineField(st, 'foe', true));
        const rem = ms.hp / defM.stats.hp * 100;
        const b = koBadge(rl, rem), bw = koBadge(rw, rem);
        const show = b.cls !== 'none' ? b : (bw.cls === 'ko1' || bw.cls === 'ko1p' ? { t: 'KO with max', cls: 'ko1p' } : b);
        const tgt = S.myTeam[i].nickname || monDisplayName(mineMonOf(i, ms));
        // one of mine could still Mega Evolve: its bulk changes
        const megaTxt = !myMega ? '' : megaChoices(st, 'mine', i).map(v => {
          const dM = mineEngine(i, withMega(ms, v), st.side.mine.conds);
          const r = SimEngine.moveResult(likelyM, dM, em, engineField(st, 'foe'));
          const mb = koBadge(r, ms.hp / dM.stats.hp * 100);
          return `<small class="sm-mega-line" title="If your ${esc(tgt)} Mega Evolves into ${esc(monDisplayName(v))}">if ${esc(monDisplayName(v))} <b>${fmtPct(r.pctMin)}–${fmtPct(r.pctMax)}%</b> <i class="${mb.cls}">${mb.t}</i></small>`;
        }).join('');
        return `<span class="sm-res"><em class="sm-tg tm">${esc(tgt)}</em><b>${fmtPct(rl.pctMin)}–${fmtPct(rl.pctMax)}%</b><i class="${show.cls}">${show.t}</i><small>max ${fmtPct(rw.pctMax)}%</small>${megaTxt}</span>`;
      }).join('');
      return `<div class="sm-move"><span class="mvchip" style="background:${typeColor(em.type)}">${esc(formatName(mv.slug))}${mv.p ? `<em>${Math.round(mv.p * 100)}%</em>` : ''}</span>${cols}</div>`;
    });
    const threats = moveRowsHtml(threatRowsFor(fs, inf, mon, true), `more:foe:${j}`);
    // what-if: this opponent after Mega Evolving (only while its side still can). Observed stats don't carry over (a Mega's stats differ),
    // so it uses the most likely build narrowed so far.
    const megaBoxes = megaChoices(st, 'foe', j).map(v => {
      const fsM = withMega(fs, v), mi = inf ? { map: inf.map } : null, mMon = rosterMon(v.name), key = `foe:${j}:${v.name}`, closed = !UI.megaOpen.has(key);
      const spdM = foeEngine(foeSpec(j, fsM, st.side.foe.conds, mi, 'likely', 'speed'));
      return `<div class="sm-megabox"><div class="sm-mega-head"><b>If it Mega Evolves → ${esc(monDisplayName(v))}</b>
        <span class="sm-types">${v.types.map(tbadge).join('')}</span>
        <span class="sm-dim">${esc(formatName(spdM.ability || '—'))} · Spe ~${spdM.speedFinal}</span>
        <span class="sm-mega-actions"><button type="button" class="sm-go sm-mega-btn" data-act="mega" data-side="foe" data-i="${j}" data-mega="${esc(v.name)}">It Mega Evolved</button>
        <button type="button" class="sm-linkbtn" data-act="mega-toggle" data-key="${esc(key)}">${closed ? 'Show numbers' : 'Hide numbers'}</button></span></div>
        ${closed ? '' : `<div class="sm-moves"><div class="sm-dim">What ${esc(monDisplayName(v))} threatens</div>${moveRowsHtml(threatRowsFor(fsM, mi, mMon, false), `more:foe:${j}:${v.name}`)}</div>`}</div>`;
    }).join('');
    const editing = UI.edit && UI.edit.side === 'foe' && UI.edit.i === j;
    const megas = sim.roster.filter(p => p.name === `${S.foe[j].name}-mega` || p.name.startsWith(`${S.foe[j].name}-mega-`));
    return `<div class="sm-mon side-b${fs.fainted ? ' fainted' : ''}">
      <div class="sm-mon-head" data-act="actor" data-side="foe" data-i="${j}" title="Click to log this Pokémon's move">${sprite(mon, 'sm-sprite-l')}
        <div><b>${esc(monDisplayName(mon))}</b><div class="sm-types">${mon.types.map(tbadge).join('')}</div>
        <div class="sm-dim">${ab ? esc(formatName(ab)) + (abLocked ? ' (locked)' : abOdds.length > 1 ? (abNarrowed ? ' (narrowed)' : ' (likely)') : '') : 'ability unknown'}</div></div></div>
      <div class="sm-hp"><div class="hp-track"><div class="hp-fill ${fs.hpPct <= 20 ? 'low' : fs.hpPct <= 50 ? 'mid' : 'ok'}" style="width:${fs.hpPct}%"></div></div><span>${fmtPct(fs.hpPct)}% HP</span></div>
      <div class="sm-stagerow">${stagesHtml('foe', j, fs.boosts)}${statusChip(fs.status, fs)}${volChips(fs, factsOf(st, 'foe', j))}${fs.mega ? '<span class="sm-stage up">Mega Evolved</span>' : ''}</div>
      <div class="sm-selrow">${abSelect}${itemSelect}</div>
      ${revealed ? `<div class="sm-seen"><span class="sm-dim">Seen</span> ${revealed}</div>` : ''}
      <div class="sm-moves"><div class="sm-dim">What they threaten <small>(likely · max-investment)</small></div>${threats}</div>
      ${megaBoxes}
      ${narrowHtml(j, inf, mon)}
      <button type="button" class="sm-linkbtn" data-act="edit" data-side="foe" data-i="${j}">${editing ? 'Close overrides' : 'Override…'}</button>${editing ? overrideHtml('foe', j, st, megas) : ''}</div>`;
  }

  function narrowHtml(j, inf, mon) {
    if (!inf || !inf.n) return `<div class="sm-narrow-hint sm-dim">Log their attacks and your hits to narrow down their stats.</div>`;
    // Only what has actually been narrowed is shown: a stat that could still be anything is left out (Speed lives in the Speed tiers panel).
    const champ = isChamp(), lv = level();
    const isTight = k => { const r = inf.ranges[k]; return !!r && r.vals.length > 0 && r.vals.length < SimEngine.statCandidates(mon.stats[k], k, champ, lv).length; };
    const rng = k => { const r = inf.ranges[k]; return r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`; };
    const rows = [];
    for (const k of ['attack', 'special-attack']) if (isTight(k)) rows.push(`<div class="sm-stat"><span>${STAT_LABELS[k]}</span><b>${rng(k)}</b></div>`);
    // How bulky it could be: HP × defence relative to the whole legal range (uninvested → max). Shown even when HP and Def alone are each wide open,
    // because a big HP with little Def and the reverse can give the same bulk.
    const bulkRow = (k, label) => {
      const b = inf.bulk && inf.bulk[k]; if (!b || !isFinite(b.min) || !(b.fullMax > b.fullMin)) return '';
      const span = b.fullMax - b.fullMin, lo = clamp((b.min - b.fullMin) / span, 0, 1), hi = clamp((b.max - b.fullMin) / span, 0, 1);
      if (lo <= 0.02 && hi >= 0.98) return '';
      const mid = (lo + hi) / 2, word = hi - lo > 0.6 ? 'not pinned down' : mid >= 0.8 ? 'very bulky' : mid >= 0.55 ? 'bulky' : mid >= 0.3 ? 'average' : 'frail';
      const parts = []; if (isTight('hp')) parts.push(`HP ${rng('hp')}`); if (isTight(k)) parts.push(`${STAT_LABELS[k]} ${rng(k)}`);
      return `<div class="sm-bulk" title="${label}: HP × ${STAT_LABELS[k]} could be anywhere from ${Math.round(lo * 100)}% to ${Math.round(hi * 100)}% of the way between an uninvested and a fully invested build">
        <div class="sm-bulk-top"><span>${label}</span><b>${word}</b></div>
        <div class="sm-bulk-track"><i style="left:${(lo * 100).toFixed(1)}%;width:${Math.max(2, (hi - lo) * 100).toFixed(1)}%"></i></div>
        <div class="sm-bulk-ends"><span>uninvested</span><span>max</span></div>${parts.length ? `<div class="sm-dim">${parts.join(' · ')}</div>` : ''}</div>`;
    };
    rows.push(bulkRow('defense', 'Physical bulk'), bulkRow('special-defense', 'Special bulk'));
    const ruledOut = mon.abilities.length > 1 && inf.abilities && inf.abilities.length === 1 && inf.abilities[0].slug ? formatName(inf.abilities[0].slug) : '';
    const empties = Object.entries(inf.ranges).filter(([, r]) => !r.vals.length).map(([k]) => k);
    const why = [];
    if (empties.includes('speed')) why.push('their Speed can\'t match the move order you logged (Choice Scarf, Tailwind, Trick Room or a priority move?)');
    if (empties.some(k => k === 'attack' || k === 'special-attack')) why.push('no attacking stat produces the damage you entered (check the number, crit, stat changes, or an unrevealed item or ability)');
    if (empties.some(k => k === 'hp' || k === 'defense' || k === 'special-defense')) why.push('no HP/defence combination gives that percentage (check the % and any stat changes)');
    const body = `${inf.impossible ? `<div><b class="bad">Nothing fits:</b> ${esc(why.join('; ') || 'the logged results contradict each other')}.</div>` : ''}${rows.join('')}
      ${ruledOut ? `<div class="sm-dim">Everything else ruled out — it must be <b>${esc(ruledOut)}</b>.</div>` : ''}
      ${!rows.join('').trim() && !inf.impossible && !ruledOut ? '<div class="sm-dim">Nothing ruled out yet — every stat is still possible.</div>' : ''}`;
    return `<div class="sm-narrow">${det(`narrow:${j}`, `<b>Learned so far</b> <span class="sm-dim">${inf.n} log${inf.n > 1 ? 's' : ''}</span>`, `<div class="sm-narrow-body">${body}</div>`, true)}</div>`;
  }

  function overrideHtml(side, i, st, extra) {
    const p = side === 'mine' ? st.mine[i] : st.foe[i];
    const hpInput = side === 'mine'
      ? `<label>HP <input type="number" min="0" data-ov="hp" data-side="mine" data-i="${i}" value="${p.hp}"></label>`
      : `<label>HP % <input type="number" min="0" max="100" step="0.5" data-ov="hp" data-side="foe" data-i="${i}" value="${fmtPct(p.hpPct)}"></label>`;
    const boosts = BOOST_KEYS.map(k => `<label>${STAT_LABELS[k]}<select data-ov="boost" data-side="${side}" data-i="${i}" data-key="${k}">${[6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6].map(b => opt(b, b === 0 ? '--' : (b > 0 ? '+' + b : b), (p.boosts[k] || 0) === b)).join('')}</select></label>`).join('');
    let megaSel = '';
    const variants = side === 'foe' ? extra : (extra ? [extra] : []);
    if (variants && variants.length) megaSel = `<label>Mega<select data-ov="mega" data-side="${side}" data-i="${i}">${opt('none', 'Not Mega Evolved', !p.mega)}${variants.map(v => opt(v.name, monDisplayName(v), p.mega === v.name)).join('')}</select></label>`;
    let foeKnow = '';
    if (side === 'foe') {
      const mon = foeMonOf(i, p);
      foeKnow = `<label>Ability<select data-ov="ability" data-i="${i}"><option value="">Unknown (assume)</option>${mon.abilities.map(a => opt(a.name, formatName(a.name), p.know.abilityKnown && p.know.ability === a.name)).join('')}</select></label>`;
    }
    return `<div class="sm-override">${hpInput}
      <label>Status<select data-ov="status" data-side="${side}" data-i="${i}">${STATUS_OPTS.map(([v, l]) => opt(v, l, v === p.status)).join('')}</select></label>
      ${megaSel}${foeKnow}<div class="sm-ov-boosts">${boosts}</div>
      ${p.fainted ? `<button type="button" class="reset-btn" data-act="revive" data-side="${side}" data-i="${i}">Mark as not fainted</button>` : ''}</div>`;
  }

  // ----- center column: log, composer, field -----
  function fieldHtml(st) {
    const f = st.field;
    const dd = (side, label) => { const c = st.side[side].conds; const n = SIDE_TOGGLES.filter(([k]) => c[k]).length + (c.spikes > 0 ? 1 : 0);
      return `<details class="calc-dd"><summary>${label}${n ? ' · ' + n : ''}</summary><div class="calc-dd-body">${SIDE_TOGGLES.map(([k, l]) => `<label class="chk"><input type="checkbox" data-ov="cond" data-side="${side}" data-key="${k}"${c[k] ? ' checked' : ''}> ${l}</label>`).join('')}
        <div class="sub"><span>Spikes layers</span><select data-ov="spikes" data-side="${side}">${[0, 1, 2, 3].map(n => opt(n, n, n === c.spikes)).join('')}</select></div></div></details>`; };
    const nF = FIELD_TOGGLES.filter(([k]) => f[k]).length;
    return `<div class="sm-field">
      <div class="sm-field-grid">
        <div class="sm-fld"><span>Weather</span><select data-ov="field" data-key="weather">${WEATHER_OPTS.map(([v, l]) => opt(v, l, v === f.weather)).join('')}</select></div>
        <div class="sm-fld"><span>Terrain</span><select data-ov="field" data-key="terrain">${TERRAIN_OPTS.map(([v, l]) => opt(v, l, v === f.terrain)).join('')}</select></div>
        <div class="sm-fld"><span>Field</span><details class="calc-dd"><summary>Field effects${nF ? ' · ' + nF : ''}</summary><div class="calc-dd-body">${FIELD_TOGGLES.map(([k, l]) => `<label class="chk"><input type="checkbox" data-ov="field-t" data-key="${k}"${f[k] ? ' checked' : ''}> ${l}</label>`).join('')}</div></details></div>
        <div class="sm-fld"><span>Your side</span>${dd('mine', 'Conditions')}</div><div class="sm-fld"><span>Their side</span>${dd('foe', 'Conditions')}</div>
      </div>
      <label class="chk sm-resid"><input type="checkbox" data-ov="residual"${S.autoResidual !== false ? ' checked' : ''}> Apply end-of-turn damage <span class="sm-dim">(poison, burn, sand, Leftovers…)</span></label>
      ${Object.keys(st.timers).length ? `<div class="sm-timers">${Object.values(st.timers).filter(t => t.label).map(t => `<span class="sm-chip"><b>${esc(t.label)}</b> <i>${t.left} more turn${t.left > 1 ? 's' : ''}</i></span>`).join('')}</div>` : ''}
      </div>`;
  }

  /** Short note appended to a logged move saying what it changed besides damage. */
  function fieldMoveNote(ev) {
    const slug = ev.move;
    if (isFieldMove(slug)) return fieldMoveSummary(slug, ev.actor.s).replace(/\.$/, '');
    const p = effectPreview(slug, ev.actor.s);
    return p ? p.replace(/^Applied automatically — /, '').replace(/\.$/, '') : '';
  }

  function logLine(ev, st) {
    const who = (s, i) => (s === 'mine' ? (S.myTeam[i] ? (S.myTeam[i].nickname || monDisplayName(mineMonOf(i, st.mine[i]))) : '?') : (S.foe[i] && S.foe[i].name ? monDisplayName(foeMonOf(i, st.foe[i])) : '?'));
    if (ev.t === 'move') {
      const tr = ev.targets.map((t, k) => {
        const before = ev.snap && ev.snap.targets[k] ? (t.s === 'mine' ? ev.snap.targets[k].hp : ev.snap.targets[k].hpPct) : null;
        const left = t.lost != null && before != null ? Math.max(0, Math.round((before - t.lost) * 10) / 10) : null;
        const what = t.blocked ? `blocked it with ${formatName(t.blocked)}` : t.immune ? (t.absorb ? `absorbed it (${formatName(t.absorb)})` : 'was unaffected') : t.fainted ? 'fainted' : left == null ? '' : `${left}${t.s === 'foe' ? '% left' : ' HP left'}${t.lost < 0 ? ' (healed)' : ''}`;
        return `${who(t.s, t.i)} ${what}`.trim();
      }).join(', ');
      const note = ev.missed ? '' : fieldMoveNote(ev);
      // effects the user ticked: status, flinch, stat changes, contact reactions
      const mf = SimMoves.get(ev.move), eff = [];
      if (!ev.missed) {
        ev.targets.forEach(t => {
          const bits = (t.fx || []).map(id => id === 'flinch' ? 'flinched' : id === 'stat:target' ? SimMoves.changesLabel(mf.stats) : (SimMoves.STATUS_LABEL[id.split(':')[1]] || SimMoves.VOL_LABEL[id.split(':')[1]] || id).toLowerCase());
          (t.react || []).forEach(id => eff.push(`${who(ev.actor.s, ev.actor.i)} ${(SimMoves.STATUS_LABEL[id.split(':')[2]] || '').toLowerCase()} by ${formatName(id.split(':')[1])}`));
          if (bits.length) eff.push(`${who(t.s, t.i)} ${bits.join(', ')}`);
        });
        if ((ev.selfFx || []).length) eff.push(`user ${SimMoves.changesLabel(mf.stats)}`);
      }
      (st.fxNotes.get(ev) || []).forEach(n => eff.push(n));
      if (ev.rampageEnd) eff.push('rampage ended — user is confused');
      if (ev.self && ev.self.lost != null) eff.push(`user ${ev.self.lost < 0 ? 'healed' : 'lost'} ${Math.abs(ev.self.lost)}${ev.actor.s === 'mine' ? ' HP' : '%'}`);
      return `<b>${esc(who(ev.actor.s, ev.actor.i))}</b> used ${esc(formatName(ev.move))}${ev.crit ? ' (crit)' : ''}${ev.missed ? ' — missed' : ''}${ev.charge ? ' — charging up' : ''}${tr ? ' → ' + esc(tr) : ''}${note ? ` <span class="sm-dim">· ${esc(note)}</span>` : ''}${eff.length ? ` <span class="sm-fxlog">· ${esc(eff.join('; '))}</span>` : ''}`;
    }
    if (ev.t === 'cant') {
      const why = { slp: 'is fast asleep', frz: 'is frozen solid', par: 'is fully paralyzed', flinch: 'flinched', conf: 'hurt itself in its confusion', snap: 'snapped out of its confusion', recharge: 'has to recharge' }[ev.why] || ev.why;
      return `<b>${esc(who(ev.side, ev.i))}</b> ${why}${ev.lost != null ? ` <span class="sm-dim">· lost ${Math.abs(ev.lost)}${ev.side === 'mine' ? ' HP' : '%'}</span>` : ''}${(st.fxNotes.get(ev) || []).length ? ` <span class="sm-fxlog">· ${esc(st.fxNotes.get(ev).join('; '))}</span>` : ''}`;
    }
    if (ev.t === 'switch') return `${esc(who(ev.side, ev.out))} → ${esc(who(ev.side, ev.in))} switched in${(st.hazNotes.get(ev) || []).length ? ` <span class="sm-fxlog">· ${esc(st.hazNotes.get(ev).join('; '))}</span>` : ''}${(st.fxNotes.get(ev) || []).length ? ` <span class="sm-fxlog">· ${esc(st.fxNotes.get(ev).join('; '))}</span>` : ''}`;
    if (ev.t === 'turn') return `<i>Turn ${ev.n} begins</i>`;
    if (ev.t === 'set' && ev.what === 'mega') {
      const baseNm = ev.side === 'mine' ? (S.myTeam[ev.i] ? (S.myTeam[ev.i].nickname || monDisplayName(rosterMon(S.myTeam[ev.i].pokemonName))) : '?') : (S.foe[ev.i] && S.foe[ev.i].name ? monDisplayName(rosterMon(S.foe[ev.i].name)) : '?');
      const into = ev.value && rosterMon(ev.value);
      return ev.value ? `<b>${esc(baseNm)}</b> Mega Evolved${into ? ' into ' + esc(monDisplayName(into)) : ''}` : `<span class="sm-dim">Override: ${esc(baseNm)} is not Mega Evolved</span>`;
    }
    if (ev.t === 'set') {
      const sub = ev.i != null ? ' (' + who(ev.side, ev.i) + ')' : ev.side ? ' (' + (ev.side === 'mine' ? 'your side' : 'their side') + ')' : '';
      return `<span class="sm-dim">Override: ${esc(ev.what)}${esc(sub)}${ev.key ? ' ' + esc(ev.key) : ''} = ${esc(String(ev.value))}</span>`;
    }
    if (ev.t === 'know') return `<span class="sm-dim">Locked ${esc(ev.what)} for ${esc(who('foe', ev.i))}: ${esc(ev.value ? formatName(ev.value) : 'none')}</span>`;
    return '';
  }

  /** Abilities a Pokémon could have, for contact reactions: [{ability, p}] (p = 1 when we're sure). Opponents we're unsure about list their likely ones. */
  function abilityCandidates(st, side, i) {
    const sure = sureAbility(st, side, i);
    if (sure) return [{ ability: sure, p: 1 }];
    if (side === 'mine') return [];
    const pri = foePri(i, st.foe[i]);
    return pri ? pri.abilities.filter(x => x.p >= 0.2).map(x => ({ ability: x.slug, p: x.p })) : [];
  }
  /** Abilities that could have absorbed this move on this target: [{ability, p}]. A sure ability is used as is; an unknown opponent lists its possible ones. */
  function absorbOptions(st, c, a) {
    const em = engMove(c.move), all = SimMoves.absorbers(c.move, em.type);
    if (!all.length) return [];
    const sure = sureAbility(st, a.s, a.i);
    if (sure) return all.includes(sure) ? [{ ability: sure, p: 1 }] : [];
    if (a.s === 'mine') return [];
    const fs = st.foe[a.i], names = (foeMonOf(a.i, fs).abilities || []).map(x => x.name), pri = foePri(a.i, fs);
    const pOf = ab => { const x = pri && pri.abilities.find(y => y.slug === ab); return x ? x.p : 0; };
    return all.filter(ab => names.includes(ab)).map(ab => ({ ability: ab, p: pOf(ab) })).sort((x, y) => y.p - x.p);
  }
  /** "Absorbed by …" picker shown once "no effect" is ticked, plus what the ability does. */
  function absorbHtml(st, a, t, opts) {
    const eff = t.absorb ? SimMoves.absorbEffect(t.absorb, factsOf(st, a.s, a.i)) : null;
    return `<div class="sm-fx"><label class="sm-absorb">Absorbed by <select data-cmp="absorb" data-s="${a.s}" data-i="${a.i}"><option value="">not sure</option>${opts.map(o => `<option value="${o.ability}"${t.absorb === o.ability ? ' selected' : ''}>${esc(formatName(o.ability))}${o.p && o.p < 1 ? ` · ${Math.round(o.p * 100)}% likely` : ''}</option>`).join('')}</select></label>
      ${eff ? `<span class="sm-fxauto">→ ${esc(eff.label)}</span>` : '<small class="sm-dim">Pick the ability to apply its boost or healing (and lock it in for the opponent).</small>'}</div>`;
  }
  /** Protection that could have stopped this move on this target: { opts: [protect / guard slug], notes } */
  function blockOptions(st, c, a, isStatus, mode) {
    const out = { opts: [], notes: [] }, p = a.s === 'mine' ? st.mine[a.i] : st.foe[a.i];
    if (!p || !c.move) return out;
    const em = engMove(c.move), A = factsOf(st, c.side, c.i), contact = em.flags.has('contact');
    if (p.prot) {
      const chk = SimMoves.protectCheck(p.prot, { slug: c.move, damaging: !isStatus, contact }, A);
      if (chk.blocks) out.opts.push(p.prot); else if (chk.note) out.notes.push(chk.note);
    }
    const prio = (moveDetails.get(c.move) || {}).priority || 0;
    if (st.field.terrain === 'psychic' && prio > 0 && a.s !== c.side && factsOf(st, a.s, a.i).grounded) out.opts.push('psychic-terrain');
    Object.keys((st.guard && st.guard[a.s]) || {}).forEach(g => { if (SimMoves.guardBlocks(g, { damaging: !isStatus, spread: mode === 'spread', priority: prio })) out.opts.push(g); });
    // Prankster-boosted status moves don't affect Dark-type opponents
    if (isStatus && A.ability === 'prankster' && a.s !== c.side && mode !== 'field' && factsOf(st, a.s, a.i).types.includes('dark')) out.opts.push('prankster');
    // Substitute soaks up moves from the other side unless they're sound-based or the attacker has Infiltrator
    if (p.vol && p.vol.includes('sub') && a.s !== c.side && !em.flags.has('sound') && A.ability !== 'infiltrator' && mode !== 'field') { out.opts.push('substitute', 'substitute-broke'); }
    // a target in the middle of Fly / Dig / Dive / Phantom Force can't be hit by most moves
    if (p.charging && p.charging.semi && a.s !== c.side && !SimMoves.hitsSemi(p.charging.move, c.move)) {
      if (A.ability === 'no-guard' || sureAbility(st, a.s, a.i) === 'no-guard') out.notes.push(`${formatName(p.charging.move)} has it out of reach, but No Guard means the move still connects.`);
      else out.opts.push('out-of-reach');
    }
    return out;
  }
  const BLOCK_LABEL = { substitute: 'Substitute (absorbed it)', 'substitute-broke': 'Substitute (it broke)', 'out-of-reach': 'being out of reach', prankster: 'Dark type (Prankster)' };
  /** What a blocked contact move costs the attacker (Spiky Shield, Baneful Bunker, King's Shield…). */
  function blockedHtml(st, c, a, t) {
    if (!SimMoves.isProtect(t.blocked)) return '';
    const A = factsOf(st, c.side, c.i), env = fxEnv(st, c.side, a.s, c.move, c.crit);
    const items = SimMoves.protectPunish(t.blocked, A, env.move, env);
    return items.length ? `<div class="sm-fx">${items.map(it => it.blocked ? `<span class="sm-fxno" title="${esc(it.blocked)}">${esc(it.label)} ✕ <small>${esc(it.blocked)}</small></span>` : `<span class="sm-fxauto">→ attacker: ${esc(it.label.replace(/^[^:]+: /, ''))}</span>`).join('')}</div>` : '';
  }
  const fxChance = it => `${Math.round(it.chance * 10) / 10}%${it.oneOf ? ' (one of)' : ''}${it.source ? ' · ' + esc(it.source) : ''}`;
  const fxBox = (attrs, checked, label, chance, title) => `<label class="chk sm-fxc"${title ? ` title="${esc(title)}"` : ''}><input type="checkbox" ${attrs}${checked ? ' checked' : ''}> ${esc(label)} <small>${chance}</small></label>`;
  /** The "what else did it do?" checkboxes under one target: status / flinch / stat changes from the move, and contact reactions on the attacker. */
  function targetFxHtml(st, c, a, t) {
    const A = factsOf(st, c.side, c.i), T = factsOf(st, a.s, a.i), env = fxEnv(st, c.side, a.s, c.move, c.crit);
    env.targetMoved = st.moved.has(`${a.s}:${a.i}`);
    const plan = SimMoves.targetPlan(c.move, A, T, env), out = [];
    if (SimMoves.targetNeeds(c.move) === 'slp' && T.status !== 'slp') plan.notes.push(`${formatName(c.move)} only works on a sleeping target.`);
    const at = `data-cmp="fx" data-s="${a.s}" data-i="${a.i}"`;
    plan.items.forEach(it => {
      if (it.blocked) out.push(`<span class="sm-fxno" title="${esc(it.blocked)}">${esc(it.label)} ✕ <small>${esc(it.blocked)}</small></span>`);
      else if (it.auto) out.push(`<span class="sm-fxauto">→ ${esc(it.label)}${it.note ? ` <small>${esc(it.note)}</small>` : ''}</span>`);
      else out.push(fxBox(`${at} data-fx="${it.id}"`, (t.fx || []).includes(it.id), it.label, fxChance(it), it.conditional || it.note || ''));
    });
    if (em0(c.move).category !== 'status') {
      const reacts = SimMoves.reactivePlan(env.move, A, abilityCandidates(st, a.s, a.i), env);
      reacts.forEach(r => {
        const who = c.side === 'mine' ? (S.myTeam[c.i].nickname || 'yours') : 'attacker';
        if (r.blocked) out.push(`<span class="sm-fxno" title="${esc(r.blocked)}">${esc(who)} ${esc(r.label.toLowerCase())} ✕ <small>${esc(r.blocked)}</small></span>`);
        else out.push(fxBox(`data-cmp="react" data-s="${a.s}" data-i="${a.i}" data-fx="${r.id}"`, (t.react || []).includes(r.id), `Attacker ${r.label.toLowerCase()}`, `${esc(formatName(r.ability))} ${r.oneOf ? '(one of) ' : ''}${SimMoves.CONTACT_CHANCE}%${r.p < 1 ? ` · ${Math.round(r.p * 100)}% likely ability` : ''}`));
      });
    }
    return out.length || plan.notes.length ? `<div class="sm-fx">${out.join('')}${plan.notes.map(n => `<small class="sm-dim">${esc(n)}</small>`).join('')}</div>` : '';
  }
  const em0 = slug => engMove(slug);
  /** Effects on the user (stat changes with a chance, costs, fainting) plus the optional recoil / drain HP box. */
  function selfFxHtml(st, c) {
    const A = factsOf(st, c.side, c.i), f = SimMoves.get(c.move), sp = SimMoves.selfPlan(c.move, A, null), out = [];
    if (c.missed) sp.items.length = 0;   // a missed move does nothing to the user (except crash damage, handled by the HP box below)
    sp.items.forEach(it => {
      if (it.onKo) out.push(`<span class="sm-fxauto">→ user ${esc(it.label)} <small>if it KOs</small></span>`);
      else if (it.auto) out.push(`<span class="sm-fxauto">→ user ${esc(it.label)}</span>`);
      else out.push(fxBox(`data-cmp="selffx" data-fx="${it.id}"`, (c.selfFx || []).includes(it.id), `User ${it.label}`, `${it.chance}%`));
    });
    const me = c.side === 'mine' ? st.mine[c.i] : st.foe[c.i];
    // Protect-style moves get less reliable when chained
    if (SimMoves.isProtect(c.move) || c.move === 'wide-guard' || c.move === 'quick-guard') {
      const n = me.protStreak || 0;
      out.push(`<small class="sm-dim">${n ? `Used ${n} turn${n > 1 ? 's' : ''} in a row, so it works about ${Math.round(SimMoves.protectChance(n) * 100)}% of the time — tick “Failed / missed” if it didn’t.` : 'Works if it isn’t chained: used again next turn it works about 33% of the time.'}${isChamp() ? ' (Champions’ counter may be shorter — not confirmed.)' : ''}</small>`);
    }
    // rampage moves lock the user in for 2–3 turns, then confuse it
    if (SimMoves.RAMPAGE.has(c.move)) {
      const n = me.lock && me.lock.move === c.move ? me.lock.n + 1 : 1;
      if (n === 1) out.push('<small class="sm-dim">Locks it into this move for 2–3 turns, then it becomes confused.</small>');
      else if (n === 2) out.push(fxBox('data-cmp="rampend"', !!c.rampEnd, 'Rampage ended here — now confused', '', 'It lasts 2 or 3 turns in total; tick this if it stopped after this attack'));
      else out.push('<span class="sm-fxauto">→ rampage ends, user becomes confused</span>');
    }
    const cost = c.missed ? null : SimMoves.selfCost(c.move, A);
    if (cost) out.push(`<span class="sm-fxauto">→ user loses ${Math.round(cost.frac * 100)}% max HP</span>`);
    if (f.faints && !c.missed) out.push('<span class="sm-fxauto">→ user faints</span>');
    // damage the user will take for hitting / touching the target (Life Orb, Rough Skin, Iron Barbs, Rocky Helmet): applied automatically unless the user types its own HP
    if (!c.missed && em0(c.move).category !== 'status' && (c.selfLeft === '' || c.selfLeft == null)) {
      const seen = new Set();
      c.targets.filter(t => !t.immune && !t.blocked && !(t.s === c.side && t.i === c.i)).forEach(t => {
        SimMoves.attackerHpCosts(c.move, A, factsOf(st, t.s, t.i), fxEnv(st, c.side, t.s, c.move, c.crit), true).forEach(cost => {
          const key = cost.label === 'Life Orb' ? 'Life Orb' : `${cost.label}:${t.s}:${t.i}`;
          if (!seen.has(key)) { seen.add(key); out.push(`<span class="sm-fxauto">→ user loses ${Math.round(cost.frac * 1000) / 10}% max HP <small>${esc(cost.label)}</small></span>`); }
        });
      });
    }
    const noHit = c.missed || (c.targets.length > 0 && c.targets.every(t => t.blocked || t.immune));   // nothing was damaged: no recoil, but crash damage
    const reasons = SimMoves.selfHpReasons(c.move, noHit);
    const mine = c.side === 'mine', cur = mine ? st.mine[c.i].hp : fmtPct(st.foe[c.i].hpPct);
    const hp = reasons.length ? `<span class="sm-lost"><input type="number" min="0" step="${mine ? 1 : 0.5}" data-cmp="selfleft" placeholder="${mine ? `HP left (now ${cur})` : `% left (now ${cur})`}" value="${esc(c.selfLeft ?? '')}"><small>user’s ${mine ? 'HP' : '%'} after ${reasons.join(' / ')} (optional)</small></span>` : '';
    sp.notes.forEach(n => out.push(`<small class="sm-dim">${esc(n)}</small>`));
    return out.length || hp ? `<div class="sm-fx sm-fx-self">${out.join('')}${hp}</div>` : '';
  }

  /** Two-turn moves: is this the charge turn, the attack turn, or was the charge skipped (sun, rain, Power Herb)? null for ordinary moves. */
  function chargeInfo(st, c) {
    const slug = c && c.move, em = slug ? engMove(slug) : null;
    if (!em || !(em.flags.has('charge') || SimMoves.CHARGE[slug] !== undefined)) return null;
    const p = c.side === 'mine' ? st.mine[c.i] : st.foe[c.i];
    const finishing = !!(p.charging && p.charging.move === slug);
    const skip = finishing ? null : SimMoves.chargeSkip(slug, st.field.weather, factsOf(st, c.side, c.i).item);
    return { finishing, skip, charging: c.charge != null ? !!c.charge : (!finishing && !skip) };
  }
  /** One-line heads-ups about the move itself: switching, charging, redirection. */
  function moveNotes(st, c) {
    const out = [], slug = c.move; if (!slug) return out;
    const ci = chargeInfo(st, c);
    if (ci) out.push(ci.finishing ? `${formatName(slug)} — attack turn (it charged last turn).` : ci.skip ? `${formatName(slug)} skips its charge thanks to ${ci.skip}.` : ci.charging ? `${formatName(slug)} — charging this turn; it attacks next turn${SimMoves.CHARGE[slug] === 'semi' ? ' and can’t be hit by most moves meanwhile' : ''}.` : '');
    if (slug === 'false-swipe') out.push('Leaves the target with at least 1 HP — it can’t be knocked out by this.');
    if (slug === 'poltergeist') c.targets.forEach(t => { const q = t.s === 'mine' ? st.mine[t.i] : st.foe[t.i]; if (itemKnown(t.s, t.i, q) && !itemOf(t.s, t.i, q)) out.push(`${monName(st, t.s, t.i)} has no item, so Poltergeist fails against it.`); });
    if (slug === 'baton-pass') out.push('Passes its stat changes and some conditions on to whoever comes in — log the switch right after.');
    else if (slug === 'shed-tail') out.push('Pays half its HP to leave a Substitute for the Pokémon that comes in — log the switch right after.');
    else if (SimMoves.PIVOT.has(slug)) out.push('The user switches out after the move — log the switch next.');
    if (SimMoves.FORCE_SWITCH.has(slug)) {
      const bad = c.targets.filter(t => { const q = t.s === 'mine' ? st.mine[t.i] : st.foe[t.i]; return sureAbility(st, t.s, t.i) === 'suction-cups' || (q.vol || []).includes('ingrain'); });
      out.push(bad.length ? 'The target is rooted (Suction Cups / Ingrain), so it isn’t forced out.' : 'The target is forced out — log the switch it was dragged into.');
    }
    // Follow Me / Rage Powder / Spotlight and Lightning Rod / Storm Drain pull single-target attacks
    if (targetMode(slug) === 'single') {
      const opp = c.side === 'mine' ? 'foe' : 'mine', em = engMove(slug);
      activeIdx(st, opp).forEach(k => {
        const q = opp === 'mine' ? st.mine[k] : st.foe[k], nm = monName(st, opp, k);
        if (q.redirect) out.push(`${nm} used ${formatName(q.redirect)} — single-target moves aimed at its side go to it (Stalwart / Propeller Tail / Snipe Shot ignore that).`);
        else { const ab = sureAbility(st, opp, k); if ((ab === 'lightning-rod' && em.type === 'electric') || (ab === 'storm-drain' && em.type === 'water')) out.push(`${nm}’s ${formatName(ab)} draws ${em.type} moves to itself.`); }
      });
    }
    return out.filter(Boolean);
  }
  function composerHtml(st) {
    const c = UI.composer; if (!c) return `<div class="sm-dim">Click a Pokémon's name to log what it did this turn, in the order moves happened.</div>`;
    const { side, i } = c;
    const actorMon = side === 'mine' ? mineMonOf(i, st.mine[i]) : foeMonOf(i, st.foe[i]);
    const actorLabel = side === 'mine' ? (S.myTeam[i].nickname || monDisplayName(actorMon)) : monDisplayName(actorMon);
    let moveOpts;
    // moves it may not use right now: locked in (rampage / Choice / Encore), Disabled, Tormented, Taunted
    const R = restrictionsOf(st, side, i);
    const isStatusMove = s => { try { return engMove(s).category === 'status'; } catch (e) { return false; } };
    const allowed = s => !(R.only && s !== R.only) && !R.ban[s] && !(R.noStatus && isStatusMove(s));
    if (side === 'mine') { moveOpts = (S.myTeam[i].moves || []).filter(Boolean); const ok = moveOpts.filter(allowed); if (ok.length) moveOpts = ok; }
    else { const pri = foePri(i, st.foe[i]); moveOpts = [...new Set([...(R.only ? [R.only] : []), ...st.foe[i].revealed, ...(pri ? pri.moves.slice().sort((a, b) => b.p - a.p).map(m => m.slug) : [])])].filter(s => moveDetails.has(s) && allowed(s)); }
    // things that stop it acting this turn: quick buttons that log "couldn't move"
    const ap = side === 'mine' ? st.mine[i] : st.foe[i], cant = [];
    if (ap.status === 'slp') cant.push(['slp', 'Still asleep']); if (ap.status === 'frz') cant.push(['frz', 'Still frozen']); if (ap.status === 'par') cant.push(['par', 'Fully paralyzed']);
    cant.push(['flinch', 'Flinched']);
    if (ap.recharge) cant.unshift(['recharge', 'Recharging']);
    if ((ap.vol || []).includes('conf')) cant.push(['conf', 'Hurt itself in confusion'], ['snap', 'Snapped out of confusion']);
    const cantHtml = `<div class="sm-cant"><span class="sm-dim">Couldn’t move:</span> ${cant.map(([w, l]) => `<button type="button" class="sm-chip" data-act="cant" data-why="${w}">${l}</button>`).join('')}</div>`;
    const userNote = c.move ? (SimMoves.userBlock(c.move, factsOf(st, side, i)) || SimMoves.fieldBlock(c.move, { weather: st.field.weather, terrain: st.field.terrain })) : null;
    const restrictNote = R.why.length ? `<div class="sm-fx"><span class="sm-fxno">${R.why.map(esc).join(' · ')}</span></div>` : '';
    const breaksRule = !!c.move && !allowed(c.move);
    const dl = side === 'foe' ? `<datalist id="sim-moves">${Array.from(actorMon.allMoveNames).filter(s => moveDetails.has(s)).map(s => `<option value="${esc(formatName(s))}">`).join('')}</datalist>` : '';
    const sel = c.move || '';
    const ci = chargeInfo(st, c), noTargets = !!(ci && ci.charging);
    const em = sel ? engMove(sel) : null;
    const mode = sel ? targetMode(sel) : null;
    const isStatus = !!em && em.category === 'status';
    const heals = !!sel && ((sim.extras.get(sel) || {}).flags || []).includes('heal');
    const actives = [];
    S.myTeam.forEach((_, k) => { if (st.mine[k].active) actives.push({ s: 'mine', i: k }); });
    S.foe.forEach((f, k) => { if (f.name && st.foe[k].active) actives.push({ s: 'foe', i: k }); });
    let pool = [];
    if (mode === 'self') pool = heals ? [{ s: side, i }] : [];
    else if (mode === 'ally') pool = actives.filter(a => a.s === side && a.i !== i);
    else if (mode === 'single' || mode === 'spread') pool = actives.filter(a => !(a.s === side && a.i === i));
    // HP numbers are only asked for when the move can change HP: damaging moves, healing moves, and moves aimed at an ally
    const showHp = !isStatus || mode === 'self' || mode === 'ally' || !!(sel && SimMoves.get(sel).hpEntry);
    const rows = pool.map(a => {
      const t = c.targets.find(x => x.s === a.s && x.i === a.i), isOn = !!t;
      const lab = a.s === 'mine' ? (S.myTeam[a.i].nickname || S.myTeam[a.i].displayName) : monDisplayName(foeMonOf(a.i, st.foe[a.i]));
      const mine = a.s === 'mine', forced = pool.length === 1 && (mode === 'self' || mode === 'ally');
      const absorbOpts = a.s !== side ? absorbOptions(st, c, a) : [];
      const canImmune = a.s !== side && (!isStatus || absorbOpts.length > 0);
      const blockOpts = !(a.s === side && a.i === i) ? blockOptions(st, c, a, isStatus, mode) : { opts: [], notes: [] };
      const blocked = !!(t && t.blocked);
      // KO: one click selects this target, marks it knocked out by the move, and logs the action
      const koBtn = isStatus ? '' : `<button type="button" class="sm-ko${t && t.fainted ? ' on' : ''}" data-act="ko-target" data-s="${a.s}" data-i="${a.i}" title="${t && t.fainted ? 'Marked as knocked out (click to undo)' : 'This move knocks it out — logs the action right away'}">${t && t.fainted ? 'KO’d ✓' : 'KO'}</button>`;
      const fainted = !!(t && t.fainted);
      return `<div class="sm-trow${isOn ? ' on' : ''}"><div class="sm-trow-top">${forced ? `<span class="${mine ? 'tm' : 'tf'}">${esc(lab)}</span>`
        : `<label class="chk"><input type="${mode === 'single' ? 'radio' : 'checkbox'}" name="sim-target" data-cmp="target" data-s="${a.s}" data-i="${a.i}"${isOn ? ' checked' : ''}> <span class="${mine ? 'tm' : 'tf'}">${esc(lab)}</span></label>`}${koBtn}</div>
        ${isOn && (showHp || canImmune || blockOpts.opts.length) ? `<span class="sm-lost">${showHp && !(t && t.immune) && !blocked && !fainted ? `<input type="number" min="0" step="${mine ? 1 : 0.5}" data-cmp="left" data-s="${a.s}" data-i="${a.i}" placeholder="${mine ? `HP left (now ${st.mine[a.i].hp})` : `% left (now ${fmtPct(st.foe[a.i].hpPct)})`}" value="${t.left ?? ''}"><small>${mine ? 'HP after the move' : '% after the move'}</small>` : fainted ? '<small>Knocked out by this move.</small>' : ''}
          ${canImmune && !fainted && !blocked ? `<label class="chk" title="It didn't affect the target — reveals an immunity ability like Levitate or Flash Fire"><input type="checkbox" data-cmp="immune" data-s="${a.s}" data-i="${a.i}"${t.immune ? ' checked' : ''}> no effect</label>` : ''}
          ${blockOpts.opts.filter(() => !fainted && !(t && t.immune)).map(b => `<label class="chk" title="The move was stopped before it reached the target, so it did nothing to it"><input type="checkbox" data-cmp="blocked" data-s="${a.s}" data-i="${a.i}" data-by="${b}"${t.blocked === b ? ' checked' : ''}> blocked by ${esc(BLOCK_LABEL[b] || formatName(b))}</label>`).join('')}</span>
          ${t.immune && absorbOpts.length ? absorbHtml(st, a, t, absorbOpts) : ''}
          ${blocked ? blockedHtml(st, c, a, t) : ''}
          ${blockOpts.notes.map(n => `<div class="sm-fx"><small class="sm-dim">${esc(n)}</small></div>`).join('')}` : ''}
        ${isOn && !fainted && !t.immune && !blocked && !c.missed && !(a.s === side && a.i === i) ? targetFxHtml(st, c, a, t) : ''}</div>`;
    }).join('');
    const prompt = !sel ? '' : mode === 'field' && !isFieldMove(sel) ? '<div class="sm-dim">It affects the user’s side or the whole field — no target needed.</div>'
      : mode === 'field' ? `<div class="sm-dim">${esc(fieldMoveSummary(sel, side))} No target needed.</div>`
      : mode === 'self' ? `<div class="sm-dim">${heals ? 'It heals itself — enter the HP it has now.' : 'It only affects the user — nothing to enter.'}</div>`
      : mode === 'ally' ? `<div class="sm-dim">Aimed at an ally.</div>`
      : `<div class="sm-dim">${mode === 'spread' ? 'Hits several Pokémon — untick any it missed.' : 'On whom?'}${showHp ? ` Then enter ${side === 'foe' ? 'the HP your Pokémon has left' : 'the % the opponent has left'}.` : ' Known stat and status changes are applied automatically.'}</div>`;
    // chance the move connects (accuracy and evasion stages, abilities, weather)
    let hitNote = '';
    if (sel) {
      const acc0 = (moveDetails.get(sel) || {}).accuracy, tg0 = c.targets.find(x => x.s !== side), tp = tg0 ? (tg0.s === 'mine' ? st.mine[tg0.i] : st.foe[tg0.i]) : null;
      let acc = acc0;
      if (acc && (sel === 'thunder' || sel === 'hurricane')) acc = st.field.weather === 'rain' || st.field.weather === 'heavy-rain' ? 0 : (st.field.weather === 'sun' || st.field.weather === 'harsh-sun' ? 50 : acc);
      if (acc && sel === 'blizzard' && st.field.weather === 'snow') acc = 0;
      const pc = SimMoves.hitChance(acc, Object.assign({}, factsOf(st, side, i), { boosts: ap.boosts }), tp ? Object.assign({}, factsOf(st, tg0.s, tg0.i), { boosts: tp.boosts }) : null, { weather: st.field.weather, physical: !!em && em.category === 'physical' });
      if (pc != null && pc < 100) hitNote = `Hits about ${pc}% of the time.`;
    }
    const effNote = sel ? esc(effectPreview(sel, side)) : '';
    const hitOpts = em && (sim.extras.get(sel) || {}).maxHits > (sim.extras.get(sel) || {}).minHits ? (() => { const x = sim.extras.get(sel); const o = []; for (let n = x.minHits; n <= x.maxHits; n++) o.push(n); return o; })() : null;
    return `<div class="sm-composer"><div class="sm-comp-title">Turn ${st.turn} · <b class="${side === 'mine' ? 'tm' : 'tf'}">${esc(actorLabel)}</b> used</div>
      ${dl}<div class="sm-comp-move">
        ${side === 'mine' ? `<select data-cmp="move">${opt('', 'Choose a move…', !sel)}${moveOpts.map(s => opt(s, formatName(s), s === sel)).join('')}</select>`
          : `<input type="text" list="sim-moves" data-cmp="move-text" placeholder="Move name…" value="${sel ? esc(formatName(sel)) : ''}">${moveOpts.length ? `<div class="sm-chips">${moveOpts.slice(0, 8).map(s => `<button type="button" class="sm-chip${s === sel ? ' on' : ''}" data-act="pick-move" data-move="${esc(s)}">${esc(formatName(s))}</button>`).join('')}</div>` : ''}`}
      </div>
      ${cantHtml}${restrictNote}${userNote ? `<div class="sm-fx"><span class="sm-fxno">⚠ ${esc(formatName(sel))} ${esc(userNote)}</span></div>` : ''}${breaksRule ?`<div class="sm-fx"><span class="sm-fxno">⚠ ${esc(formatName(sel))} isn’t normally possible right now — log it anyway if that’s what you saw.</span></div>` : ''}
      ${sel ? `${noTargets ? '' : prompt}${rows && !noTargets ? `<div class="sm-targets">${rows}</div>` : ''}
        ${moveNotes(st, c).map(n => `<div class="sm-fx"><small class="sm-dim">${esc(n)}</small></div>`).join('')}
        ${selfFxHtml(st, c)}
        ${hitNote ? `<div class="sm-effect"><small class="sm-dim">${esc(hitNote)}</small></div>` : ''}
        ${effNote ? `<div class="sm-effect">${effNote}</div>` : ''}
        <div class="sm-comp-opts">${isStatus ? '' : `<label class="chk"><input type="checkbox" data-cmp="crit"${c.crit ? ' checked' : ''}> Critical hit</label>`}<label class="chk"><input type="checkbox" data-cmp="missed"${c.missed ? ' checked' : ''}> ${isStatus ? 'Failed / missed' : 'Missed'}</label>
          ${ci ? `<label class="chk" title="Two-turn move: tick on the turn it charges up (no damage yet)"><input type="checkbox" data-cmp="charge"${ci.charging ? ' checked' : ''}> Charging this turn</label>` : ''}
          ${hitOpts ? `<label>Hits <select data-cmp="hits">${hitOpts.map(n => opt(n, n, n === (c.hits || 0))).join('')}</select></label>` : ''}</div>
        <div class="sm-comp-actions"><button type="button" class="sm-go" data-act="add-action">Add to turn</button><button type="button" class="reset-btn" data-act="cancel-composer">Cancel</button></div>` : ''}</div>`;
  }

  /** One-line description of what a field-changing move will do. */
  function fieldMoveSummary(slug, side) {
    const who = side === 'mine' ? 'your' : 'their', opp = side === 'mine' ? 'their' : 'your';
    if (WEATHER_MOVES[slug]) return `Sets ${formatName(WEATHER_MOVES[slug])} for 5 turns.`;
    if (TERRAIN_MOVES[slug]) return `Sets ${formatName(TERRAIN_MOVES[slug])} Terrain for 5 turns.`;
    if (ROOM_MOVES[slug]) return `${formatName(slug)} for 5 turns (using it again while active ends it).`;
    if (SIDE_MOVES[slug]) { const [, whose, turns] = SIDE_MOVES[slug]; return `Sets ${formatName(slug)} on ${whose === 'self' ? who : opp} side${turns ? ` for ${turns} turn${turns > 1 ? 's' : ''}` : ''}.`; }
    if (slug === 'spikes') return `Adds a layer of Spikes on ${opp} side.`;
    if (slug === 'defog') return 'Clears screens and hazards.';
    return 'Clears hazards on the user\'s side.';
  }
  /** Stat / status effects a move will apply automatically, for the composer and log. */
  function effectPreview(slug, side) {
    const f = SimMoves.get(slug), parts = [];
    const certain = f.statChance >= 100 && !f.onKo;
    if (f.stats.length && certain && f.statWho === 'self') parts.push(`user: ${SimMoves.changesLabel(f.stats)}`);
    if (f.stats.length && certain && f.statWho === 'target') parts.push(`target: ${SimMoves.changesLabel(f.stats)}`);
    if (f.ails.length === 1 && f.ailChance >= 100 && !f.conditional) { const L = SimMoves.STATUS_LABEL[f.ails[0]] || SimMoves.VOL_LABEL[f.ails[0]]; if (L) parts.push(`target is ${L.toLowerCase()}`); }
    if (f.selfHp) parts.push(`user loses ${Math.round(f.selfHp.frac * 100)}% of its max HP`);
    if (f.faints) parts.push('user faints');
    if (f.cures) parts.push(f.cures.party ? 'cures its whole team' : 'cures a status');
    if (f.restSelf) parts.push('user falls asleep and heals fully');
    return parts.length ? `Applied automatically — ${parts.join('; ')}.` : '';
  }

  /** A collapsible section whose open/closed state survives re-renders. */
  const det = (key, summary, body, defOpen) => `<details class="sm-det" data-keep="${key}"${(UI.open[key] === undefined ? defOpen : UI.open[key]) ? ' open' : ''}><summary>${summary}</summary>${body}</details>`;
  function fieldSummary(st) {
    const f = st.field, bits = [];
    const w = WEATHER_OPTS.find(o => o[0] === f.weather), t = TERRAIN_OPTS.find(o => o[0] === f.terrain);
    if (w && w[0]) bits.push(w[1]); if (t && t[0]) bits.push(t[1] + ' Terrain');
    FIELD_TOGGLES.forEach(([k, l]) => { if (f[k]) bits.push(l); });
    for (const [side, who] of [['mine', 'yours'], ['foe', 'theirs']]) {
      const c = st.side[side].conds, on = SIDE_TOGGLES.filter(([k]) => c[k]).map(([, l]) => l); if (c.spikes > 0) on.push('Spikes');
      if (on.length) bits.push(`${on.join(', ')} (${who})`);
    }
    return bits.length ? bits.join(' · ') : 'nothing active';
  }
  function centerHtml(st, actM, actF) {
    const lines = [];
    const last = S.log.length ? S.log[S.log.length - 1] : null;
    S.log.forEach(ev => {
      if (ev.t === 'turn') (st.resNotes.get(ev) || []).forEach(n => lines.push(`<div class="sm-log-line t-res">End of turn · ${esc(n)}</div>`));
      lines.push(`<div class="sm-log-line t-${ev.t}">${logLine(ev, st)}</div>`);
    });
    // the log shows the newest entries first-visible: scroll position is kept at the bottom by the CSS (column-reverse)
    const logs = lines.length ? lines.reverse().join('') : '<div class="sm-dim">Nothing logged yet.</div>';
    return `<section class="sm-card sm-turncard"><div class="sm-turnbar"><b>Turn ${st.turn}</b>
        <button type="button" class="reset-btn" data-act="next-turn">End turn →</button><button type="button" class="reset-btn" data-act="undo"${S.log.length ? '' : ' disabled'}>Undo</button></div>
      ${composerHtml(st)}</section>
      <section class="sm-card sm-fieldcard">${det('field', `<b>Field &amp; overrides</b> <span class="sm-dim">${esc(fieldSummary(st))}</span>`, fieldHtml(st), false)}</section>
      <section class="sm-card sm-logcard">${det('log', `<b>Battle log</b> <span class="sm-dim">${S.log.length ? S.log.length + ' entries · newest first' : 'empty'}</span>`, `<div class="sm-log">${logs}</div>`, true)}</section>`;
  }

  function speedLadderHtml(st, infer, actM, actF) {
    const rows = [];
    actM.forEach(i => {
      const m = mineEngine(i, st.mine[i], st.side.mine.conds); rows.push({ side: 'mine', label: S.myTeam[i].nickname || monDisplayName(mineMonOf(i, st.mine[i])), lo: m.speedFinal, hi: m.speedFinal, likely: m.speedFinal });
      megaChoices(st, 'mine', i).forEach(v => { const mM = mineEngine(i, withMega(st.mine[i], v), st.side.mine.conds); rows.push({ side: 'mine', mega: true, label: monDisplayName(v), lo: mM.speedFinal, hi: mM.speedFinal, likely: mM.speedFinal }); });
    });
    actF.forEach(j => {
      const fs = st.foe[j], mon = foeMonOf(j, fs), inf = infer[j], pri = foePri(j, fs);
      // Mega what-if: the speed stat is re-derived from every Speed value still possible for the current form (same nature + investment, Mega base Speed)
      megaChoices(st, 'foe', j).forEach(v => {
        const fsM = withMega(fs, v), likelyMega = foeEngine(foeSpec(j, fsM, st.side.foe.conds, inf ? { map: inf.map } : null, 'likely', 'speed'));
        const cands = SimEngine.statCandidates(mon.stats.speed, 'speed', isChamp(), level());
        const ok = inf && inf.ranges.speed && inf.ranges.speed.vals.length ? new Set(inf.ranges.speed.vals) : null;
        const vals = cands.filter(c => !ok || ok.has(c.val)).map(c => SimEngine.statFromMod(v.stats.speed, 'speed', c.sp, c.mod, isChamp(), level()));
        if (!vals.length) return;
        const modM = x => SimEngine.effSpeed(x, fs.boosts.speed, st.side.foe.conds.tailwind, fs.status === 'par', false);
        rows.push({ side: 'foe', mega: true, label: monDisplayName(v), lo: modM(Math.min(...vals)), hi: modM(Math.max(...vals)), likely: likelyMega.speedFinal, scarf: null });
      });
      const likelyM = foeEngine(foeSpec(j, fs, st.side.foe.conds, inf, 'likely', 'speed'));
      let lo, hi;
      if (inf && inf.ranges.speed && inf.ranges.speed.vals.length) { lo = inf.ranges.speed.min; hi = inf.ranges.speed.max; }
      else { const c = SimEngine.statCandidates(mon.stats.speed, 'speed', isChamp(), level()); lo = c[0].val; hi = c[c.length - 1].val; }
      const mod = x => SimEngine.effSpeed(x, fs.boosts.speed, st.side.foe.conds.tailwind, fs.status === 'par', false);
      const scarfP = pri ? (pri.items.find(i => i.slug === 'choice-scarf') || { p: 0 }).p : 0;
      rows.push({ side: 'foe', label: monDisplayName(mon), lo: mod(lo), hi: mod(hi), likely: likelyM.speedFinal, scarf: !fs.know.itemKnown && scarfP >= SimEngine.SCARF_MIN ? { hi: Math.floor(mod(hi) * 1.5), lo: Math.floor(mod(lo) * 1.5), p: scarfP } : (fs.know.itemKnown && fs.know.item === 'choice-scarf' ? { lo: Math.floor(mod(lo) * 1.5), hi: Math.floor(mod(hi) * 1.5), p: 1 } : null) });
    });
    if (!rows.length) return '';
    const max = Math.max(...rows.map(r => (r.scarf ? r.scarf.hi : r.hi)), 1) * 1.05;
    const pos = v => (v / max * 100).toFixed(1);
    const order = rows.slice().sort((a, b) => b.likely - a.likely);
    const tr = st.field.trickRoom;
    return `<section class="sm-card sm-speedcard">${det('speed', `<b>Speed tiers</b> ${tr ? '<span class="sm-stage down">Trick Room</span>' : ''}`, speedBody(order, pos, tr), true)}</section>`;
  }
  function speedBody(order, pos, tr) {
    return `${order.map(r => `<div class="sm-spd${r.mega ? ' mega' : ''}"><span class="sm-spd-name ${r.side === 'mine' ? 'tm' : 'tf'}">${r.mega ? 'If ' : ''}${esc(r.label)}</span>
        <div class="sm-spd-track">${r.side === 'foe' ? `<div class="sm-spd-range" style="left:${pos(r.lo)}%;width:${Math.max(0.8, pos(r.hi) - pos(r.lo))}%"></div>${r.scarf ? `<div class="sm-spd-scarf" style="left:${pos(r.scarf.lo)}%;width:${Math.max(0.8, pos(r.scarf.hi) - pos(r.scarf.lo))}%" title="If Choice Scarf (${Math.round(r.scarf.p * 100)}% usage)"></div>` : ''}` : ''}<div class="sm-spd-tick" style="left:${pos(r.likely)}%"></div></div>
        <span class="sm-spd-val">${r.side === 'mine' || r.lo === r.hi ? r.likely : `${r.lo}–${r.hi}`}</span></div>`).join('')}
      <div class="sm-dim sm-foot">Bar = possible Speed (stages, Tailwind, paralysis applied) · tick = most likely · hatched = Choice Scarf · faded "If …" = after Mega Evolving.</div>`;
  }

  // ---------- actions ----------
  function captureSnap(st, actor, targets) {
    const part = (s, i) => clone(s === 'mine' ? st.mine[i] : st.foe[i]);
    return { field: clone(st.field), conds: { mine: clone(st.side.mine.conds), foe: clone(st.side.foe.conds) }, actor: part(actor.s, actor.i), targets: targets.map(t => part(t.s, t.i)) };
  }
  function addAction() {
    const c = UI.composer; if (!c || !c.move) return;
    const st = replay();
    // The user enters what's LEFT (what the game shows); the event stores the change, which is what the narrowing needs.
    const targets = c.targets.map(t => {
      const r = { s: t.s, i: t.i, lost: null, fainted: !!t.fainted && !t.immune && !t.blocked, immune: !!t.immune };
      if (r.immune && t.absorb) r.absorb = t.absorb;
      if (t.blocked && !r.immune) r.blocked = t.blocked;
      if (r.immune || r.blocked || r.fainted || t.left === '' || t.left == null) return r;
      const before = t.s === 'mine' ? st.mine[t.i].hp : st.foe[t.i].hpPct;
      r.lost = Math.round((before - Number(t.left)) * 10) / 10;
      return r;
    });
    // what else happened to each target (status, flinch, stat drops) and to the attacker (contact abilities), as ticked
    targets.forEach((r, k) => {
      const t = c.targets[k];
      if (t.fx && t.fx.length && !r.immune && !r.fainted && !r.blocked) r.fx = t.fx.slice();
      if (t.react && t.react.length && !r.immune && !r.blocked) r.react = t.react.slice();
    });
    const ev = { t: 'move', turn: st.turn, actor: { s: c.side, i: c.i }, move: c.move, crit: !!c.crit, missed: !!c.missed, hits: c.hits || 0, targets, snap: captureSnap(st, { s: c.side, i: c.i }, targets) };
    if (c.selfFx && c.selfFx.length) ev.selfFx = c.selfFx.slice();
    if (c.rampEnd && SimMoves.RAMPAGE.has(c.move)) ev.rampageEnd = true;
    { const ci = chargeInfo(st, c); if (ci && ci.charging) { ev.charge = true; ev.targets = []; } }
    if (c.selfLeft !== '' && c.selfLeft != null) {
      const before = c.side === 'mine' ? st.mine[c.i].hp : st.foe[c.i].hpPct;
      ev.self = { lost: Math.round((before - Number(c.selfLeft)) * 10) / 10 };
    }
    pushEvent(ev);
    // a contact ability that fired proves the opponent has it — lock it in
    targets.forEach(r => (r.react || []).forEach(id => {
      const ab = id.split(':')[1];
      if (r.s === 'foe' && !st.foe[r.i].know.abilityKnown) pushEvent({ t: 'know', i: r.i, what: 'ability', value: ab, locked: true });
    }));
    // an absorbed move proves the ability too
    targets.forEach(r => { if (r.absorb && r.s === 'foe' && !st.foe[r.i].know.abilityKnown) pushEvent({ t: 'know', i: r.i, what: 'ability', value: r.absorb, locked: true }); });
    UI.composer = null; render();
  }
  /** "KO" button on a target row: select that target, mark it knocked out by this move, and log the action straight away. */
  function koTarget(s, i) {
    const c = UI.composer; if (!c || !c.move) return;
    const mode = targetMode(c.move);
    let t = c.targets.find(x => x.s === s && x.i === i);
    if (!t) { t = { s, i, left: '' }; c.targets = mode === 'single' ? [t] : c.targets.concat(t); }
    if (t.fainted) { t.fainted = false; render(); return; }   // second click undoes it
    t.fainted = true; t.left = ''; t.immune = false; t.blocked = null; t.absorb = null;
    // log right away unless another selected target still needs its HP entered (spread moves)
    const pending = c.targets.some(x => x !== t && !x.fainted && !x.immune && !x.blocked && (x.left === '' || x.left == null));
    if (pending) { render(); return; }
    addAction();
  }
  function openComposer(side, i) {
    UI.composer = { side, i, move: null, targets: [], crit: false, missed: false, hits: 0 };
    render();
  }
  const activeIdx = (st, s) => (s === 'mine' ? S.myTeam.map((_, k) => k).filter(k => st.mine[k].active) : S.foe.map((f, k) => k).filter(k => S.foe[k].name && st.foe[k].active));
  /** Picks the targets a move implies: none for field/self moves, the single opponent if there's only one, everyone hit for spread moves. */
  function setMove(slug) {
    const c = UI.composer; if (!c) return;
    c.move = slug || null; c.targets = []; c.selfFx = []; c.selfLeft = ''; c.rampEnd = false; c.charge = null;
    if (slug) {
      const st = replay(), mode = targetMode(slug), opp = c.side === 'mine' ? 'foe' : 'mine', ex = sim.extras.get(slug) || {};
      const opps = activeIdx(st, opp), allies = activeIdx(st, c.side).filter(k => k !== c.i), mk = (s, k) => ({ s, i: k, left: '' });
      if (mode === 'self') c.targets = (ex.flags || []).includes('heal') ? [mk(c.side, c.i)] : [];
      else if (mode === 'ally') c.targets = allies.length === 1 ? [mk(c.side, allies[0])] : [];
      else if (mode === 'spread') { c.targets = opps.map(k => mk(opp, k)); if (ex.target === 'all-other-pokemon') allies.forEach(k => c.targets.push(mk(c.side, k))); }
      else if (mode === 'single') c.targets = opps.length === 1 ? [mk(opp, opps[0])] : [];
    }
    render();
  }

  // ---------- events ----------
  function openPicker(input) {
    const i = +input.dataset.i, dd = input.parentElement.querySelector('.option-dropdown');
    root.querySelectorAll('.option-dropdown.open').forEach(d => { if (d !== dd) d.classList.remove('open'); });
    const all = sim.roster.filter(p => !/-mega(-[a-z])?$/.test(p.name)).map(p => ({ value: p.name, label: monDisplayName(p) }));
    const q = input.value.trim().toLowerCase();
    const list = (!q || input.value === input.defaultValue ? all : all.filter(o => o.label.toLowerCase().includes(q))).slice(0, 80);
    UI.openPicker = { i, list };
    dd.innerHTML = list.length ? list.map((o, k) => `<div data-pick="${k}"><div class="option-name">${esc(o.label)}</div></div>`).join('') : '<div style="color:var(--text-dim)">No matches</div>';
    dd.classList.add('open');
  }

  function onClick(e) {
    const pick = e.target.closest('[data-pick]');
    if (pick && UI.openPicker) { const o = UI.openPicker.list[+pick.dataset.pick]; if (o) { S.foe[UI.openPicker.i] = { name: o.value }; UI.matrix = null; UI.openPicker = null; save(); render(); } return; }
    const a = e.target.closest('[data-act]'); if (!a) return;
    const d = a.dataset, i = d.i != null ? +d.i : null, j = d.j != null ? +d.j : null;
    switch (d.act) {
      case 'phase': S.phase = d.phase; UI.composer = null; save(); render(); break;
      case 'cant': {
        // "couldn't move": asleep / frozen / fully paralyzed / flinched / hurt itself in confusion, or snapped out of confusion
        const c = UI.composer; if (!c) break;
        const st = replay(), ev = { t: 'cant', turn: st.turn, side: c.side, i: c.i, why: d.why };
        if (d.why === 'conf') {
          const ans = prompt(`HP left after it hurt itself${c.side === 'foe' ? ' (as a %)' : ''}? Leave blank to skip.`, '');
          if (ans === null) break;
          if (ans.trim() !== '' && !isNaN(Number(ans))) { const before = c.side === 'mine' ? st.mine[c.i].hp : st.foe[c.i].hpPct; ev.lost = Math.round((before - Number(ans)) * 10) / 10; }
        }
        pushEvent(ev); UI.composer = null; render(); break;
      }
      case 'format': S.format = d.format; UI.matrix = null; S.leadsMine = S.leadsMine.slice(0, nActive()); S.leadsFoe = S.leadsFoe.slice(0, nActive()); save(); render(); break;
      case 'retry': applyGame(S.game, true); break;
      case 'new': if (confirm('Start a new battle? This clears the current teams and log.')) { const g = S.game, f = S.format; S = defaultState(); S.game = g; S.format = f; UI.composer = null; UI.matrix = null; UI.inferCache = null; save(); render(); } break;
      case 'fill-paste': fillFromPaste(); break;
      case 'cell': UI.cell = { i, j }; render(); break;
      case 'role': {
        const front = S.leadsMine.includes(i), back = S.backMine.includes(i);
        S.leadsMine = S.leadsMine.filter(x => x !== i); S.backMine = S.backMine.filter(x => x !== i);
        if (!front && !back) { if (S.leadsMine.length < nActive()) S.leadsMine.push(i); else if (S.backMine.length < 2) S.backMine.push(i); }
        else if (front) { if (S.backMine.length < 2) S.backMine.push(i); }
        save(); render(); break;
      }
      case 'foe-lead': if (S.leadsFoe.includes(j)) S.leadsFoe = S.leadsFoe.filter(x => x !== j); else if (S.leadsFoe.length < nActive()) S.leadsFoe.push(j); save(); render(); break;
      case 'start': S.phase = 'battle'; S.log = []; UI.composer = null; UI.inferCache = null; save(); render(); break;
      case 'actor': openComposer(d.side, i); break;
      case 'cancel-composer': UI.composer = null; render(); break;
      case 'pick-move': setMove(d.move); break;
      case 'add-action': addAction(); break;
      case 'ko-target': koTarget(d.s, +d.i); break;
      case 'next-turn': { const st = replay(); pushEvent({ t: 'turn', n: st.turn + 1 }); UI.composer = null; render(); break; }
      case 'undo': S.log.pop(); UI.inferCache = null; save(); render(); break;
      case 'edit': UI.edit = UI.edit && UI.edit.side === d.side && UI.edit.i === i ? null : { side: d.side, i }; render(); break;
      case 'lock-item': {
        const fs = replay().foe[i], same = fs.know.itemKnown && (fs.know.item || '') === (d.item || '');
        pushEvent({ t: 'know', i, what: 'item', value: same ? null : (d.item || null), locked: !same }); render(); break;
      }
      case 'lock-ability': {
        const fs = replay().foe[i], same = fs.know.abilityKnown && fs.know.ability === d.ab;
        pushEvent({ t: 'know', i, what: 'ability', value: same ? null : d.ab, locked: !same }); render(); break;
      }
      case 'mega': pushEvent({ t: 'set', what: 'mega', side: d.side, i, value: d.mega }); render(); break;
      case 'mega-toggle': if (UI.megaOpen.has(d.key)) UI.megaOpen.delete(d.key); else UI.megaOpen.add(d.key); render(); break;
      case 'revive': pushEvent({ t: 'set', what: 'revive', side: d.side, i }); render(); break;
      case 'sendout': sendOut(d.side, i); break;
    }
  }

  function sendOut(side, i) {
    const st = replay(); const list = side === 'mine' ? st.mine : st.foe;
    if (list[i].fainted) return;
    const actives = list.map((p, k) => k).filter(k => list[k].active && (side === 'mine' || S.foe[k].name));
    if (actives.length < nActive()) { pushEvent({ t: 'switch', side, out: -1, in: i }); }
    else {
      const names = actives.map(k => (side === 'mine' ? (S.myTeam[k].nickname || S.myTeam[k].displayName) : monDisplayName(rosterMon(S.foe[k].name))));
      let which = 0;
      if (actives.length > 1) { const ans = prompt(`Switch in for which Pokémon?\n${names.map((n, k) => `${k + 1}: ${n}`).join('\n')}`, '1'); if (ans === null) return; which = clamp((parseInt(ans, 10) || 1) - 1, 0, actives.length - 1); }
      pushEvent({ t: 'switch', side, out: actives[which], in: i });
    }
    render();
  }

  function onChange(e) {
    const t = e.target;
    if (t.dataset.f === 'team') { chooseTeam(t.value); return; }
    if (t.dataset.cmp) { composerChange(t); return; }
    const ov = t.dataset.ov; if (!ov) return;
    const side = t.dataset.side, i = t.dataset.i != null ? +t.dataset.i : null, key = t.dataset.key;
    switch (ov) {
      case 'hp': pushEvent({ t: 'set', what: 'hp', side, i, value: Number(t.value) }); break;
      case 'status': pushEvent({ t: 'set', what: 'status', side, i, value: t.value }); break;
      case 'boost': pushEvent({ t: 'set', what: 'boost', side, i, key, value: Number(t.value) }); break;
      case 'mega': pushEvent({ t: 'set', what: 'mega', side, i, value: t.value === 'none' || t.value === 'auto' ? null : t.value }); break;
      case 'ability': pushEvent({ t: 'know', i, what: 'ability', value: t.value || null, locked: !!t.value }); break;      case 'field': pushEvent({ t: 'set', what: 'field', key, value: t.value }); break;
      case 'field-t': pushEvent({ t: 'set', what: 'field', key, value: t.checked }); break;
      case 'cond': pushEvent({ t: 'set', what: 'cond', side, key, value: t.checked }); break;
      case 'spikes': pushEvent({ t: 'set', what: 'cond', side, key: 'spikes', value: Number(t.value) }); break;
      case 'residual': S.autoResidual = t.checked; UI.inferCache = null; save(); break;
      case 'item': { const v = t.value; pushEvent({ t: 'know', i, what: 'item', value: v === '' || v === '__none' ? null : v, locked: v !== '' }); break; }
      default: return;
    }
    // keep any open checklist dropdowns open across the re-render (their structure is identical, so index order is stable)
    const wasOpen = [...root.querySelectorAll('details.calc-dd')].map(d => d.open);
    render();
    root.querySelectorAll('details.calc-dd').forEach((d, k) => { if (wasOpen[k]) d.open = true; });
  }

  function composerChange(t) {
    const c = UI.composer; if (!c) return;
    const k = t.dataset.cmp;
    if (k === 'move') setMove(t.value);
    else if (k === 'move-text') {
      const slug = slugify(t.value); if (moveDetails.has(slug)) setMove(slug);
    } else if (k === 'target') {
      const nt = { s: t.dataset.s, i: +t.dataset.i, left: '' };
      if (t.checked) { if (targetMode(c.move) === 'single') c.targets = [nt]; else c.targets.push(nt); }
      else c.targets = c.targets.filter(x => !(x.s === t.dataset.s && x.i === +t.dataset.i));
      render();
    } else if (k === 'immune') {
      const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i);
      if (tg) {
        tg.immune = t.checked; tg.absorb = null;
        if (t.checked) {
          tg.left = ''; tg.fainted = false; tg.blocked = null; tg.fx = []; tg.react = [];
          // one possible absorbing ability: pick it
          const opts = absorbOptions(replay(), c, tg); if (opts.length === 1) tg.absorb = opts[0].ability;
        }
      }
      render();
    } else if (k === 'absorb') { const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i); if (tg) tg.absorb = t.value || null; render(); }
    else if (k === 'blocked') {
      const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i);
      if (tg) { tg.blocked = t.checked ? t.dataset.by : null; if (t.checked) { tg.left = ''; tg.fainted = false; tg.immune = false; tg.absorb = null; tg.fx = []; tg.react = []; } }
      render();
    } else if (k === 'rampend') { c.rampEnd = t.checked; render(); }
    else if (k === 'left') { const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i); if (tg) tg.left = t.value; }
    else if (k === 'faint') { const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i); if (tg) tg.fainted = t.checked; }
    else if (k === 'fx' || k === 'react') {
      const tg = c.targets.find(x => x.s === t.dataset.s && x.i === +t.dataset.i), key = k === 'fx' ? 'fx' : 'react';
      if (tg) { const set = new Set(tg[key] || []); if (t.checked) set.add(t.dataset.fx); else set.delete(t.dataset.fx); tg[key] = [...set]; }
      render();
    } else if (k === 'selffx') { const set = new Set(c.selfFx || []); if (t.checked) set.add(t.dataset.fx); else set.delete(t.dataset.fx); c.selfFx = [...set]; render(); }
    else if (k === 'selfleft') c.selfLeft = t.value;
    else if (k === 'charge') { c.charge = t.checked; render(); }
    else if (k === 'crit') c.crit = t.checked;
    else if (k === 'missed') c.missed = t.checked;
    else if (k === 'hits') c.hits = +t.value;
  }
  function onInput(e) {
    const t = e.target;
    if (t.matches('[data-picker="foe"]')) { openPicker(t); return; }
    if (t.dataset.cmp === 'left' || t.dataset.cmp === 'selfleft') composerChange(t);
    if (t.dataset.cmp === 'move-text') { const slug = slugify(t.value); if (moveDetails.has(slug) && UI.composer && UI.composer.move !== slug) { setMove(slug); } }
  }

  function chooseTeam(id) {
    const t = (typeof teams !== 'undefined' ? teams : []).find(x => x.id === id);
    if (!t) { S.teamId = null; S.myTeam = []; save(); render(); return; }
    const adopt = () => { S.teamId = t.id; S.myTeam = t.slots.filter(Boolean).map(sl => clone(sl)); S.leadsMine = []; S.backMine = []; S.log = []; UI.matrix = null; UI.inferCache = null; save(); render(); };
    if (t.game !== S.game) { S.game = t.game; applyGame(t.game, false).then(adopt); setModeToggle(); } else adopt();
  }
  function fillFromPaste() {
    const text = root.querySelector('#sim-paste').value;
    const names = [];
    const blocks = splitPokepasteBlocks(text);
    const lines = blocks.length > 1 || /@|Ability:|^- /m.test(text) ? blocks.map(b => parsePokepasteBlock(b)).filter(Boolean).map(p => p.speciesRaw) : text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    let missed = 0;
    lines.slice(0, 6).forEach(raw => { const r = resolveSpeciesFromPokepaste(raw, sim.roster.filter(p => !/-mega(-[a-z])?$/.test(p.name))); if (r) names.push(r.mon.name); else missed++; });
    S.foe = [0, 1, 2, 3, 4, 5].map(k => ({ name: names[k] || null }));
    UI.msg = `Filled ${names.length} Pokémon${missed ? `; ${missed} not recognised` : ''}.`; UI.matrix = null; save(); render();
  }

  function setModeToggle() { if (!root) return; setModeToggleState(root.querySelector('#sim-mode-toggle'), root.querySelector('#sim-game-select'), S.game); }

  function buildShell() {
    root.innerHTML = `
      <div class="sim-toolbar"><h2>Battle Simulator</h2>
        <div class="game-select-wrap"><label>Game</label>
          <nav class="mode-toggle" id="sim-mode-toggle"><button type="button" class="view-nav-btn" data-mode="champions">Champions</button><button type="button" class="view-nav-btn" data-mode="mainline">Mainline</button></nav>
          <select id="sim-game-select"></select></div>
        <div class="calc-seg" id="sim-format"></div>
        <div class="calc-seg" id="sim-steps"></div>
        <button type="button" class="reset-btn" data-act="new">New battle</button>
        <span class="calc-status" id="sim-status"></span></div>
      <div id="sim-body"></div>`;
    populateMainlineSelect(root.querySelector('#sim-game-select'));
    wireModeToggle(root.querySelector('#sim-mode-toggle'), root.querySelector('#sim-game-select'), vg => applyGame(vg, false));
    root.querySelector('#sim-game-select').addEventListener('change', e => applyGame(e.target.value, false));
  }

  /** If the chosen team was edited in the Team Builder (same Pokémon, new items/moves/spreads), pick the changes up. */
  function syncTeam() {
    const t = S.teamId && (typeof teams !== 'undefined' ? teams : []).find(x => x.id === S.teamId); if (!t) return;
    const fresh = t.slots.filter(Boolean).map(sl => clone(sl));
    if (fresh.length !== S.myTeam.length || !fresh.every((sl, k) => sl.pokemonName === S.myTeam[k].pokemonName)) return;
    if (JSON.stringify(fresh) === JSON.stringify(S.myTeam)) return;
    S.myTeam = fresh; UI.matrix = null; UI.inferCache = null; save();
  }
  async function onShown() {
    if (sim.ready) { syncTeam(); render(); return; }
    sim.ready = true;
    root = document.getElementById('sim-view');
    buildShell(); restore(); setModeToggle();
    root.addEventListener('click', onClick); root.addEventListener('change', onChange); root.addEventListener('input', onInput);
    // remember which collapsible sections are open (toggle doesn't bubble, so listen in the capture phase)
    root.addEventListener('toggle', e => { const d = e.target; if (d && d.dataset && d.dataset.keep) UI.open[d.dataset.keep] = d.open; }, true);
    root.addEventListener('focusin', e => { if (e.target.matches && e.target.matches('[data-picker="foe"]')) { e.target.select(); openPicker(e.target); } });
    document.addEventListener('click', e => { if (root && !e.target.closest('.calc-picker')) root.querySelectorAll('.option-dropdown.open').forEach(d => d.classList.remove('open')); });
    await applyGame(S.game, true);
    syncTeam(); render();
  }

  window.onSimViewShown = onShown;
  window.__sim = { get S() { return S; }, set S(v) { S = v; }, sim, UI, replay, inferAll, buildObs, computeMatrix, render, applyGame, foeSpec, foeEngine, mineEngine, engMove, pushEvent, defaultState, captureSnap };
})();
