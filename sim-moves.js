/* Move effects and their interactions with types, abilities, items, weather, terrain and side conditions, for the battle simulator.
   Pure rules, no DOM and no battle state: sim-ui.js hands in plain "facts" about each Pokémon and gets back what a move can do.

   Facts about a Pokémon (what sim-ui passes in):
     { types:[], ability:'x'|null  (only when SURE: my own, or a locked/only ability),  item:'x'|null (only when known),
       status:'', vol:[], grounded:bool }
   Anything unsure is simply not used to block an effect, so the user can always record what they actually saw. */
(function () {
  'use strict';

  const STATUS_LABEL = { par: 'Paralyzed', slp: 'Asleep', frz: 'Frozen', brn: 'Burned', psn: 'Poisoned', tox: 'Badly poisoned' };
  const VOL_LABEL = { conf: 'Confused', seed: 'Leech Seed', trap: 'Trapped', taunt: 'Taunted', encore: 'Encored', disable: 'Disabled', torment: 'Tormented', 'heal-block': 'Heal Block', embargo: 'Embargo', yawn: 'Drowsy', nightmare: 'Nightmare', flashfire: 'Flash Fire boost', saltcure: 'Salt Cure', curse: 'Cursed', perish: 'Perish Song', 'aqua-ring': 'Aqua Ring', ingrain: 'Ingrained', sub: 'Substitute', dbond: 'Destiny Bond' };
  const MAJOR = new Set(['par', 'slp', 'frz', 'brn', 'psn', 'tox']);
  const AIL_CODE = { paralysis: 'par', sleep: 'slp', freeze: 'frz', burn: 'brn', poison: 'psn', confusion: 'conf', 'leech-seed': 'seed', trap: 'trap',
    disable: 'disable', torment: 'torment', 'heal-block': 'heal-block', embargo: 'embargo', yawn: 'yawn', nightmare: 'nightmare' };
  // turns a volatile condition lasts (counted down at the end of each turn); Torment, Nightmare, Leech Seed and the like last until the Pokémon switches out
  const VOL_TURNS = { taunt: 3, encore: 3, disable: 4, 'heal-block': 5, embargo: 5, yawn: 2, trap: 5, perish: 4 };
  const TOXIC_MOVES = new Set(['toxic', 'poison-fang', 'malignant-chain']);
  const STAT_SHORT = { attack: 'Atk', defense: 'Def', 'special-attack': 'SpA', 'special-defense': 'SpD', speed: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
  const TRACKED = new Set(Object.keys(STAT_SHORT));
  const SELF_TARGETS = new Set(['user', 'users-field', 'user-and-allies', 'all-allies', 'user-or-ally']);
  const IGNORES_ABILITY = new Set(['mold-breaker', 'teravolt', 'turboblaze']);

  // ---------- hand-written data for moves PokeAPI's move_meta table doesn't cover (Gen 8-9, Legends Z-A) and corrections ----------
  // ails: possible ailments (one happens), ailChance: % (default 100), flinch: %, stats: [[stat, change]], statChance: %, statWho: 'self' | 'target',
  // drain: % of damage dealt (negative = recoil), selfHp: {frac, round} of max HP lost by the user, faints: user faints, crash: user takes damage if it misses,
  // cures: {target: [status..]} | {self: [..]} | {party: true}, onKo: stat change only if the target was KO'd, conditional: effect only under some condition.
  const PATCH = {
    'dire-claw': { ails: ['psn', 'par', 'slp'], ailChance: 50 },
    'tri-attack': { ails: ['brn', 'frz', 'par'], ailChance: 20 },
    'secret-power': { ails: ['par'], ailChance: 30, terrain: { electric: { ails: ['par'] }, grassy: { ails: ['slp'] }, misty: { ails: [], stats: [['special-attack', -1]], statWho: 'target', statChance: 30 }, psychic: { ails: [], stats: [['speed', -1]], statWho: 'target', statChance: 30 } } },
    'psyshield-bash': { stats: [['defense', 1]], statWho: 'self' },
    'springtide-storm': { stats: [['attack', -1]], statChance: 30, statWho: 'target' },
    'mystical-power': { stats: [['special-attack', 1]], statWho: 'self' },
    'wave-crash': { drain: -33 }, 'chloroblast': { selfHp: { frac: 0.5, round: 'ceil' } },
    'mountain-gale': { flinch: 30 },
    'victory-dance': { stats: [['attack', 1], ['defense', 1], ['speed', 1]], statWho: 'self' },
    'headlong-rush': { stats: [['defense', -1], ['special-defense', -1]], statWho: 'self' },
    'barb-barrage': { ails: ['psn'], ailChance: 50 },
    'esper-wing': { stats: [['speed', 1]], statWho: 'self' },
    'bitter-malice': { stats: [['attack', -1]], statWho: 'target' },
    'shelter': { stats: [['defense', 2]], statWho: 'self' },
    'triple-arrows': { stats: [['defense', -1]], statChance: 50, statWho: 'target', flinch: 30 },
    'infernal-parade': { ails: ['brn'], ailChance: 30 },
    'bleakwind-storm': { stats: [['speed', -1]], statChance: 30, statWho: 'target' },
    'wildbolt-storm': { ails: ['par'], ailChance: 20 },
    'sandsear-storm': { ails: ['brn'], ailChance: 20 },
    'take-heart': { stats: [['special-attack', 1], ['special-defense', 1]], statWho: 'self', cures: { self: ['par', 'brn', 'psn', 'tox', 'slp', 'frz'] } },
    'axe-kick': { ails: ['conf'], ailChance: 30, crash: true },
    'lumina-crash': { stats: [['special-defense', -2]], statWho: 'target' },
    'spicy-extract': { stats: [['attack', 2], ['defense', -2]], statWho: 'target' },
    'spin-out': { stats: [['speed', -2]], statWho: 'self' },
    'fillet-away': { stats: [['attack', 2], ['special-attack', 2], ['speed', 2]], statWho: 'self', selfHp: { frac: 0.5, round: 'floor' } },
    'torch-song': { stats: [['special-attack', 1]], statWho: 'self' },
    'aqua-step': { stats: [['speed', 1]], statWho: 'self' },
    'make-it-rain': { stats: [['special-attack', -1]], statWho: 'self' },
    'mortal-spin': { ails: ['psn'] },
    'pounce': { stats: [['speed', -1]], statWho: 'target' },
    'trailblaze': { stats: [['speed', 1]], statWho: 'self' },
    'chilling-water': { stats: [['attack', -1]], statWho: 'target' },
    'armor-cannon': { stats: [['defense', -1], ['special-defense', -1]], statWho: 'self' },
    'bitter-blade': { drain: 50 },
    'blazing-torque': { ails: ['brn'], ailChance: 30 }, 'wicked-torque': { ails: ['slp'], ailChance: 10 }, 'noxious-torque': { ails: ['psn'], ailChance: 30 },
    'combat-torque': { ails: ['par'], ailChance: 30 }, 'magical-torque': { ails: ['conf'], ailChance: 30 },
    'matcha-gotcha': { ails: ['brn'], ailChance: 20, drain: 50 },
    'electro-shot': { stats: [['special-attack', 1]], statWho: 'self' },
    'tidy-up': { stats: [['attack', 1], ['speed', 1]], statWho: 'self' },
    'malignant-chain': { ails: ['tox'], ailChance: 50 },
    'upper-hand': { flinch: 100 },
    'alluring-voice': { ails: ['conf'], conditional: 'only if the target’s stats were raised this turn' },
    'burning-jealousy': { ails: ['brn'], conditional: 'only if the target’s stats were raised this turn' },
    'fell-stinger': { stats: [['attack', 3]], statWho: 'self', onKo: true },
    'scale-shot': { stats: [['speed', 1], ['defense', -1]], statWho: 'self' },
    'supercell-slam': { crash: true }, 'jump-kick': { crash: true }, 'high-jump-kick': { crash: true },
    // costs the user HP
    'belly-drum': { stats: [['attack', 6]], statWho: 'self', setStat: true, selfHp: { frac: 0.5, round: 'floor' } },
    'mind-blown': { selfHp: { frac: 0.5, round: 'ceil' } }, 'steel-beam': { selfHp: { frac: 0.5, round: 'ceil' } },
    'substitute': { selfHp: { frac: 0.25, round: 'floor' } }, 'shed-tail': { selfHp: { frac: 0.5, round: 'floor' } },
    // the user faints
    'explosion': { faints: true }, 'self-destruct': { faints: true }, 'misty-explosion': { faints: true }, 'memento': { faints: true }, 'final-gambit': { faints: true },
    'healing-wish': { faints: true }, 'lunar-dance': { faints: true },
    // cures
    'wake-up-slap': { cures: { target: ['slp'] } }, 'smelling-salts': { cures: { target: ['par'] } }, 'sparkling-aria': { cures: { target: ['brn'] } },
    'heal-bell': { cures: { party: true } }, 'aromatherapy': { cures: { party: true } }, 'jungle-healing': { cures: { party: true } }, 'lunar-blessing': { cures: { party: true } },
    'refresh': { cures: { self: ['par', 'brn', 'psn', 'tox'] } }, 'purify': { cures: { target: ['par', 'brn', 'psn', 'tox', 'slp', 'frz'] } },
    'rest': { restSelf: true },
    // PokeAPI has no ailment for these
    'taunt': { ails: ['taunt'] }, 'encore': { ails: ['encore'] }, 'salt-cure': { ails: ['saltcure'] },
    'parting-shot': { stats: [['attack', -1], ['special-attack', -1]], statWho: 'target' }, 'curse': { stats: [] },
    'pain-split': { hpEntry: true }, 'strength-sap': { hpEntry: true },
  };
  // Pokémon Champions changes some secondary-effect chances (Moonblast 30 → 10 %, Iron Head 30 → 20 %, Dire Claw 50 → 30 %). Sources: Playnews / Game8 guides,
  // not official patch notes. Salt Cure (1/16 a turn) and Sticky Web (−2 Speed) are changed too but those aren't simulated yet.
  const PATCH_CHAMPIONS = { 'moonblast': { statChance: 10 }, 'iron-head': { flinch: 20 }, 'dire-claw': { ailChance: 30 } };
  let ruleset = 'mainline';
  function setRuleset(r) { if (r !== ruleset) { ruleset = r; cache.clear(); } }
  // Fire-type damage thaws a frozen target; these non-Fire moves do too.
  const THAWS_TARGET = new Set(['scald', 'steam-eruption', 'scorching-sands', 'matcha-gotcha']);
  // These moves thaw a frozen user so it can use them.
  const THAWS_USER = new Set(['flame-wheel', 'sacred-fire', 'flare-blitz', 'fusion-flare', 'scald', 'steam-eruption', 'burn-up', 'scorching-sands', 'pyro-ball', 'matcha-gotcha', 'sizzly-slide', 'burning-bulwark']);

  // ---------- normalised move data ----------
  const cache = new Map();
  function core() { return window.SNAPSHOT_CORE || {}; }
  function get(slug) {
    if (cache.has(slug)) return cache.get(slug);
    const C = core(), row = C.moveFx && C.moveFx[slug], mv = C.moves && C.moves[slug];
    const f = { ails: [], ailChance: 100, flinch: 0, statChance: 100, stats: [], statWho: null, category: '', conditional: null, drain: mv ? (mv[11] || 0) : 0, damaging: !!mv && mv[2] !== 'status', target: mv ? mv[8] : null };
    if (row) {
      const [ail, aCh, flinch, sCh, sc, , , , , cat] = row;
      f.category = cat || '';
      const code = AIL_CODE[ail];
      if (code) f.ails = [code === 'psn' && TOXIC_MOVES.has(slug) ? 'tox' : code]; else if (ail) f.otherSecondary = true;   // e.g. Throat Chop's silence
      f.ailChance = aCh || 100; f.flinch = flinch || 0; f.statChance = sCh || 100;
      f.stats = (sc || []).filter(x => TRACKED.has(x[0])).map(x => [x[0], x[1]]);
      if (f.stats.length) {
        if (cat === 'damage-raise') f.statWho = 'self';
        else if (cat === 'damage-lower' || cat === 'swagger' || cat === 'ailment') f.statWho = 'target';
        else f.statWho = SELF_TARGETS.has(f.target) ? 'self' : 'target';
      }
    }
    const p = PATCH[slug];
    if (p) Object.assign(f, p);
    if (ruleset === 'champions' && PATCH_CHAMPIONS[slug]) Object.assign(f, PATCH_CHAMPIONS[slug]);
    if (!f.statWho && f.stats.length) f.statWho = 'target';
    // whether the extra effect counts as a "secondary effect" (Sheer Force removes it, Shield Dust / Covert Cloak block it)
    const selfDrops = f.statWho === 'self' && f.stats.length && f.stats.every(s => s[1] < 0) && f.statChance >= 100;
    f.targetSecondary = f.damaging && (f.ails.some(c => c !== 'trap' && c !== 'saltcure') || !!f.otherSecondary || f.flinch > 0 || (f.statWho === 'target' && f.stats.length > 0));   // binding (Fire Spin...) is a primary effect
    f.selfSecondary = f.damaging && f.statWho === 'self' && f.stats.length > 0 && !selfDrops && !f.setStat;
    f.secondary = f.targetSecondary || f.selfSecondary;
    cache.set(slug, f);
    return f;
  }
  /** Sheer Force boosts moves with a secondary effect. Self-inflicted drops (Close Combat, Overheat, ...) are not secondary effects. */
  const hasSecondary = slug => get(slug).secondary;
  const thawsUser = slug => THAWS_USER.has(slug);
  const thawsTarget = (slug, moveType) => moveType === 'fire' || THAWS_TARGET.has(slug);

  // ---------- blocking rules ----------
  const ignoresAbility = A => !!(A && A.ability && IGNORES_ABILITY.has(A.ability));
  const titleCase = s => String(s).replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const abName = ab => titleCase(ab);

  /** Why a status / volatile condition can't be inflicted on T, or null. env: { weather, terrain, tConds (target side conditions), self: bool, powder: bool, thunderWave: bool } */
  function statusBlock(code, T, A, env) {
    const types = T.types || [], ab = ignoresAbility(A) && !env.self ? null : T.ability;
    if (code === 'yawn') { if ((T.vol || []).includes('yawn')) return 'already drowsy'; return statusBlock('slp', T, A, env); }
    if (code === 'taunt' || code === 'encore' || code === 'disable' || code === 'torment' || code === 'heal-block' || code === 'embargo' || code === 'nightmare' || code === 'saltcure') {
      if ((T.vol || []).includes(code)) return `already ${VOL_LABEL[code].toLowerCase()}`;
      if (ab === 'aroma-veil') return 'Aroma Veil';
      if (code === 'taunt' && ab === 'oblivious') return 'Oblivious';
      if ((code === 'encore' || code === 'disable') && !T.last) return 'it hasn’t used a move yet';
      if (code === 'nightmare' && T.status !== 'slp') return 'only works on a sleeping target';
      return null;
    }
    if (MAJOR.has(code)) {
      if (T.status) return `already ${STATUS_LABEL[T.status].toLowerCase()}`;
      if (ab === 'comatose') return 'Comatose';
      if (ab === 'purifying-salt') return 'Purifying Salt';
      if (ab === 'leaf-guard' && (env.weather === 'sun' || env.weather === 'harsh-sun')) return 'Leaf Guard in sun';
    } else if (code === 'conf') {
      if ((T.vol || []).includes('conf')) return 'already confused';
      if (ab === 'own-tempo') return 'Own Tempo';
    } else if (code === 'seed') {
      if (types.includes('grass')) return 'Grass types are immune to Leech Seed';
      if ((T.vol || []).includes('seed')) return 'already seeded';
    } else if (code === 'trap') {
      if (types.includes('ghost')) return 'Ghost types can’t be trapped';
      if ((T.vol || []).includes('trap')) return 'already trapped';
    }
    if (code === 'brn') { if (types.includes('fire')) return 'Fire types can’t be burned'; if (['water-veil', 'water-bubble', 'thermal-exchange'].includes(ab)) return abName(ab); }
    if (code === 'par') { if (types.includes('electric')) return 'Electric types can’t be paralyzed'; if (ab === 'limber') return 'Limber'; }
    if (code === 'frz') {
      if (types.includes('ice')) return 'Ice types can’t be frozen';
      if (ab === 'magma-armor') return 'Magma Armor';
      if (env.weather === 'sun' || env.weather === 'harsh-sun') return 'harsh sunlight prevents freezing';
    }
    if (code === 'psn' || code === 'tox') {
      if ((types.includes('poison') || types.includes('steel')) && !(A && A.ability === 'corrosion' && !env.self)) return `${types.includes('poison') ? 'Poison' : 'Steel'} types can’t be poisoned`;
      if (ab === 'immunity' || ab === 'pastel-veil') return abName(ab);
    }
    if (code === 'slp') {
      if (['insomnia', 'vital-spirit', 'sweet-veil'].includes(ab)) return abName(ab);
      if (T.grounded && env.terrain === 'electric') return 'Electric Terrain';
    }
    if ((MAJOR.has(code) || code === 'conf') && T.grounded && env.terrain === 'misty') return 'Misty Terrain';
    if ((MAJOR.has(code) || code === 'conf') && env.tConds && env.tConds.safeguard && !env.self && !(A && A.ability === 'infiltrator')) return 'Safeguard';
    if (env.powder && !env.self) { if (types.includes('grass')) return 'Grass types are immune to powder moves'; if (ab === 'overcoat') return 'Overcoat'; if (T.item === 'safety-goggles') return 'Safety Goggles'; }
    if (env.thunderWave && types.includes('ground')) return 'Ground types are immune to Thunder Wave';
    return null;
  }

  /** Sort out stat changes aimed at `owner`. source: 'self' (the owner's own move/ability) or 'foe' (an opponent's).
      Returns { applied:{stat:delta}, reflected:{stat:delta}, blocked:[reasons], triggers:['defiant'|'competitive'] } */
  function statChanges(changes, owner, attacker, env, source, secondary) {
    const out = { applied: {}, reflected: {}, blocked: [], triggers: [] };
    const foe = source === 'foe', ab = foe && ignoresAbility(attacker) ? null : owner.ability;
    for (const [stat, d0] of changes) {
      let d = d0;
      if (foe && d < 0) {
        if (secondary && (ab === 'shield-dust')) { out.blocked.push('Shield Dust'); continue; }
        if (secondary && owner.item === 'covert-cloak') { out.blocked.push('Covert Cloak'); continue; }
        if (['clear-body', 'white-smoke', 'full-metal-body'].includes(ab)) { out.blocked.push(abName(ab)); continue; }
        if (ab === 'hyper-cutter' && stat === 'attack') { out.blocked.push('Hyper Cutter'); continue; }
        if (ab === 'big-pecks' && stat === 'defense') { out.blocked.push('Big Pecks'); continue; }
        if (ab === 'keen-eye' && stat === 'accuracy') { out.blocked.push('Keen Eye'); continue; }
        if (ab === 'mirror-armor') { out.reflected[stat] = (out.reflected[stat] || 0) + d; continue; }
        if (owner.item === 'clear-amulet') { out.blocked.push('Clear Amulet'); continue; }
        if (env && env.tConds && env.tConds.mist && !(attacker && attacker.ability === 'infiltrator')) { out.blocked.push('Mist'); continue; }
      }
      if (owner.ability === 'contrary') d = -d; else if (owner.ability === 'simple') d *= 2;
      out.applied[stat] = (out.applied[stat] || 0) + d;
      if (foe && d < 0) { if (owner.ability === 'defiant') out.triggers.push('defiant'); else if (owner.ability === 'competitive') out.triggers.push('competitive'); }
    }
    return out;
  }
  const stageLabel = (stat, d) => `${d > 0 ? '+' : '−'}${Math.abs(d)} ${STAT_SHORT[stat]}`;
  const changesLabel = changes => changes.map(([s, d]) => stageLabel(s, d)).join(', ');

  // ---------- what a move can do to one target ----------
  /** A = attacker facts, T = target facts (null for a move with no target), env = { weather, terrain, tConds, move: {slug, type, contact, powder, flags}, targetMoved: bool, selfTarget: bool }.
      Returns { items: [{ id, kind, code, label, chance, auto, blocked, secondary, oneOf }], notes: [] }
      kind: 'status' | 'vol' | 'flinch' | 'stat'. auto = certain (100%) and not blocked; otherwise it's a checkbox the user ticks if it happened. */
  function targetPlan(slug, A, T, env) {
    const f0 = get(slug), items = [], notes = [];
    let f = f0;
    if (f0.terrain && env.terrain && f0.terrain[env.terrain]) f = Object.assign({}, f0, f0.terrain[env.terrain]);
    if (!T) return { items, notes, move: f };
    const sf = A && A.ability === 'sheer-force' && f.secondary, sere = A && A.ability === 'serene-grace';
    const ch = (base, secondary) => (sere && secondary && base < 100 ? Math.min(100, base * 2) : base);
    const add = it => { it.auto = !it.blocked && !f.conditional && it.chance >= 100; items.push(it); };
    const common = { powder: !!(env.move && env.move.powder), thunderWave: slug === 'thunder-wave', weather: env.weather, terrain: env.terrain, tConds: env.tConds };
    if (sf) {
      notes.push('Sheer Force removes this move’s extra effect.');
    } else {
      const secBlock = () => {
        if (!f.targetSecondary) return null;
        if (!ignoresAbility(A) && T.ability === 'shield-dust') return 'Shield Dust';
        if (T.item === 'covert-cloak') return 'Covert Cloak';
        return null;
      };
      // ailments
      f.ails.forEach(code => {
        const sec = f.targetSecondary;
        const blocked = secBlock() || statusBlock(code, T, A, common);
        const isMajor = MAJOR.has(code);
        add({ id: (isMajor ? 'status:' : 'vol:') + code, kind: isMajor ? 'status' : 'vol', code, label: isMajor ? STATUS_LABEL[code] : VOL_LABEL[code], chance: ch(f.ailChance, sec), secondary: sec, blocked, oneOf: f.ails.length > 1, conditional: f.conditional });
      });
      // flinch
      if (f.flinch > 0) {
        let blocked = secBlock();
        if (!blocked && !ignoresAbility(A) && T.ability === 'inner-focus') blocked = 'Inner Focus';
        if (!blocked && env.targetMoved && slug !== 'upper-hand') blocked = 'it already moved this turn';
        add({ id: 'flinch', kind: 'flinch', code: 'flinch', label: 'Flinched', chance: ch(f.flinch, true), secondary: true, blocked });
      } else if (f.damaging && A && !(env.move && env.move.noExtras)) {
        // King's Rock / Razor Fang / Stench: 10% flinch on moves that don't already have a flinch chance
        if (A.item === 'kings-rock' || A.item === 'razor-fang' || A.ability === 'stench') {
          let blocked = secBlock() || null;
          if (!blocked && !ignoresAbility(A) && T.ability === 'inner-focus') blocked = 'Inner Focus';
          if (!blocked && env.targetMoved) blocked = 'it already moved this turn';
          add({ id: 'flinch', kind: 'flinch', code: 'flinch', label: 'Flinched', chance: ch(10, true), secondary: true, blocked, source: A.ability === 'stench' ? 'Stench' : titleCase(A.item) });
        }
      }
      // attacker abilities that poison on hit
      if (f.damaging && A && (A.ability === 'toxic-chain' || (A.ability === 'poison-touch' && env.move && env.move.contact && A.item !== 'protective-pads'))) {
        const code = A.ability === 'toxic-chain' ? 'tox' : 'psn';
        add({ id: 'status:' + code, kind: 'status', code, label: STATUS_LABEL[code], chance: 30, secondary: false, blocked: statusBlock(code, T, A, common), source: abName(A.ability) });
      }
      // stat changes on the target (never the user)
      if (f.stats.length && f.statWho === 'target' && !env.selfTarget) {
        const sec = f.targetSecondary;
        const blockedAll = secBlock();
        const res = statChanges(f.stats, T, A, env, 'foe', sec);
        const none = !Object.keys(res.applied).length && !Object.keys(res.reflected).length;
        add({ id: 'stat:target', kind: 'stat', who: 'target', changes: f.stats, label: changesLabel(f.stats), chance: ch(f.statChance, sec), secondary: sec,
          blocked: blockedAll || (none ? [...new Set(res.blocked)].join(', ') || null : null), note: Object.keys(res.reflected).length ? 'Mirror Armor reflects it' : (T.ability === 'contrary' ? 'Contrary reverses it' : null) });
      }
    }
    return { items, notes, move: f };
  }

  /** Effects on the user (once per move): stat changes, HP cost, fainting. Returns { items, notes }. */
  function selfPlan(slug, A, env) {
    const f = get(slug), items = [], notes = [];
    if (f.stats.length && f.statWho === 'self') {
      const sf = A && A.ability === 'sheer-force' && f.selfSecondary;
      if (sf) notes.push('Sheer Force removes the user’s stat change.');
      else {
        const chance = (A && A.ability === 'serene-grace' && f.selfSecondary && f.statChance < 100) ? Math.min(100, f.statChance * 2) : f.statChance;
        items.push({ id: 'stat:self', kind: 'stat', who: 'self', changes: f.stats, label: changesLabel(f.stats), chance, auto: chance >= 100 && !f.onKo, secondary: f.selfSecondary, onKo: !!f.onKo, setStat: !!f.setStat });
      }
    }
    return { items, notes, move: f };
  }

  // ---------- reactions when a Pokémon is hit ----------
  // Only used when the holder's ability is SURE. 'self' changes the holder's stages, 'attacker' changes the attacker's.
  const ON_HIT = {
    'weak-armor': m => (m.physical ? { self: [['defense', -1], ['speed', 2]] } : null),
    'stamina': () => ({ self: [['defense', 1]] }),
    'justified': m => (m.type === 'dark' ? { self: [['attack', 1]] } : null),
    'rattled': m => (['bug', 'ghost', 'dark'].includes(m.type) ? { self: [['speed', 1]] } : null),
    'water-compaction': m => (m.type === 'water' ? { self: [['defense', 2]] } : null),
    'steam-engine': m => (m.type === 'fire' || m.type === 'water' ? { self: [['speed', 6]] } : null),
    'thermal-exchange': m => (m.type === 'fire' ? { self: [['attack', 1]] } : null),
    'anger-point': m => (m.crit ? { self: [['attack', 6]] } : null),
    'gooey': m => (m.contact ? { attacker: [['speed', -1]] } : null),
    'tangling-hair': m => (m.contact ? { attacker: [['speed', -1]] } : null),
    'mummy': m => (m.contact ? { attackerAbility: 'mummy' } : null),
    'lingering-aroma': m => (m.contact ? { attackerAbility: 'lingering-aroma' } : null),
  };
  const onHit = (ability, m) => { const fn = ON_HIT[ability]; return fn ? fn(m) : null; };
  // Contact abilities that can inflict a status on the attacker: [[status, total chance]] (Effect Spore picks one of three).
  const CONTACT_STATUS = { static: [['par']], 'flame-body': [['brn']], 'poison-point': [['psn']], 'effect-spore': [['par', 'psn', 'slp']] };
  const CONTACT_CHANCE = 30;
  const hasContact = (move, A) => !!(move && move.contact) && !(A && (A.item === 'protective-pads' || A.ability === 'long-reach'));
  /** Reactive status options (the attacker may get a status from touching the target). cand = [{ ability, p }] the target could have. */
  function reactivePlan(move, A, candidates, env) {
    const out = [];
    if (!hasContact(move, A) || !A) return out;
    candidates.forEach(c => {
      const def = CONTACT_STATUS[c.ability]; if (!def) return;
      def[0].forEach(code => {
        const blocked = statusBlock(code, A, null, Object.assign({}, env, { self: false, powder: c.ability === 'effect-spore', tConds: env.aConds }));
        out.push({ id: 'react:' + c.ability + ':' + code, kind: 'react', ability: c.ability, code, label: STATUS_LABEL[code], chance: CONTACT_CHANCE, p: c.p, blocked, oneOf: def[0].length > 1 });
      });
    });
    return out;
  }
  /** HP the attacker loses for touching / hitting the target or just using the move: [{frac, label}]. T = target facts. */
  function attackerHpCosts(slug, A, T, env, hit) {
    const out = [], f = get(slug);
    if (!A || !hit || !f.damaging) return out;
    const guard = A.ability === 'magic-guard';
    const sheer = A.ability === 'sheer-force' && f.secondary;
    if (A.item === 'life-orb' && !guard && !sheer) out.push({ frac: 0.1, label: 'Life Orb', round: 'floor' });
    if (hasContact(env.move, A) && T && !guard) {
      if (T.ability === 'rough-skin' || T.ability === 'iron-barbs') out.push({ frac: 1 / 8, label: abName(T.ability), round: 'floor' });
      if (T.item === 'rocky-helmet') out.push({ frac: 1 / 6, label: 'Rocky Helmet', round: 'floor' });
    }
    return out;
  }
  function selfCost(slug, A) {
    const c = get(slug).selfHp; if (!c) return null;
    if (A && A.ability === 'magic-guard' && (slug === 'mind-blown' || slug === 'steel-beam')) return null;
    return c;
  }
  /** Why the user's HP after the move is worth asking for (recoil / drain / crash / a Struggle). Empty when nothing applies. */
  function selfHpReasons(slug, missed) {
    const f = get(slug), r = [];
    if (!missed) { if (f.drain < 0) r.push('recoil'); else if (f.drain > 0) r.push('drain'); }
    if (f.crash && missed) r.push('crash damage');
    if (slug === 'struggle' && !missed) r.push('recoil');
    if (f.hpEntry && !missed) r.push('the HP split');
    return r;
  }

  // ---------- abilities that absorb a move ("it had no effect") ----------
  // type: the move type absorbed. heal: fraction of max HP restored. boost: stat changes for the holder. vol: a volatile flag (Flash Fire's boost). none: only prevents the move.
  const ABSORB = {
    'volt-absorb': { type: 'electric', heal: 0.25 }, 'water-absorb': { type: 'water', heal: 0.25 }, 'dry-skin': { type: 'water', heal: 0.25 }, 'earth-eater': { type: 'ground', heal: 0.25 },
    'lightning-rod': { type: 'electric', boost: [['special-attack', 1]] }, 'storm-drain': { type: 'water', boost: [['special-attack', 1]] },
    'motor-drive': { type: 'electric', boost: [['speed', 1]] }, 'sap-sipper': { type: 'grass', boost: [['attack', 1]] },
    'well-baked-body': { type: 'fire', boost: [['defense', 2]] }, 'flash-fire': { type: 'fire', vol: 'flashfire' },
    'wind-rider': { wind: true, boost: [['attack', 1]] }, 'levitate': { type: 'ground', none: true },
  };
  const WIND_MOVES = new Set(['aeroblast', 'air-cutter', 'bleakwind-storm', 'blizzard', 'fairy-wind', 'gust', 'heat-wave', 'hurricane', 'icy-wind', 'petal-blizzard', 'sandsear-storm', 'springtide-storm', 'twister', 'wildbolt-storm', 'razor-wind', 'whirlwind', 'tailwind']);
  /** Abilities that would make a move of this type do nothing. */
  const absorbers = (slug, type) => Object.keys(ABSORB).filter(a => (ABSORB[a].type && ABSORB[a].type === type) || (ABSORB[a].wind && WIND_MOVES.has(slug)));
  /** What an absorbing ability does for its holder: { boosts, heal (fraction), vol, label }. */
  function absorbEffect(ability, owner) {
    const d = ABSORB[ability]; if (!d) return null;
    const out = { boosts: {}, heal: d.heal || 0, vol: d.vol || null, label: '' };
    if (d.boost) { out.boosts = statChanges(d.boost, Object.assign({}, owner, { ability }), null, null, 'self', false).applied; out.label = changesLabel(Object.entries(out.boosts)); }
    else if (d.heal) out.label = `heals ${Math.round(d.heal * 100)}%`;
    else if (d.vol) out.label = 'fire moves get stronger';
    else out.label = 'no effect';
    return out;
  }

  // ---------- protection ----------
  // punish: what touching the protector does to a contact attacker.
  const PROTECT = {
    'protect': {}, 'detect': {}, 'max-guard': {}, 'endure': { endure: true },
    'spiky-shield': { punish: { hp: 1 / 8 } }, 'baneful-bunker': { punish: { status: 'psn' } }, 'burning-bulwark': { punish: { status: 'brn' } },
    'kings-shield': { damagingOnly: true, punish: { stat: [['attack', -1]] } }, 'silk-trap': { damagingOnly: true, punish: { stat: [['speed', -1]] } },
    'obstruct': { damagingOnly: true, punish: { stat: [['defense', -2]] } },
  };
  const SIDE_GUARD = { 'wide-guard': 'blocks spread moves', 'quick-guard': 'blocks priority moves', 'mat-block': 'blocks damaging moves', 'crafty-shield': 'blocks status moves' };
  const BYPASS_PROTECT = new Set(['feint', 'phantom-force', 'shadow-force', 'hyperspace-fury', 'hyperspace-hole']);
  const protName = s => (s === 'kings-shield' ? 'King’s Shield' : titleCase(s));
  const isProtect = slug => !!PROTECT[slug];
  const isSideGuard = slug => !!SIDE_GUARD[slug];
  /** Can the move get past this protection? move: { slug, damaging, contact }. Returns { blocks, note }. */
  function protectCheck(protSlug, move, A) {
    const d = PROTECT[protSlug];
    if (!d || d.endure) return { blocks: false, note: d && d.endure ? 'Endure leaves it on at least 1 HP' : null };
    if (BYPASS_PROTECT.has(move.slug)) return { blocks: false, note: `${titleCase(move.slug)} goes through protection` };
    if (d.damagingOnly && !move.damaging) return { blocks: false, note: null };
    if (A && A.ability === 'unseen-fist' && move.contact) return { blocks: false, note: `Unseen Fist goes through protection${ruleset === 'champions' ? ' (only ¼ damage in Champions)' : ''}` };
    return { blocks: true, note: null };
  }
  /** Whether a side-wide guard (Wide Guard, Quick Guard, Mat Block, Crafty Shield) stops this move. move: { damaging, spread, priority }. */
  function guardBlocks(guard, move) {
    if (guard === 'wide-guard') return !!move.spread && move.damaging;
    if (guard === 'quick-guard') return move.priority > 0;
    if (guard === 'mat-block') return move.damaging;
    if (guard === 'crafty-shield') return !move.damaging;
    return false;
  }
  /** What a contact attacker suffers for touching a protecting Pokémon: [{ kind:'hp'|'status'|'stat', ... , blocked }]. */
  function protectPunish(protSlug, A, move, env) {
    const d = PROTECT[protSlug], out = [];
    if (!d || !d.punish || !A || !hasContact(move, A)) return out;
    const p = d.punish;
    if (p.hp && A.ability !== 'magic-guard') out.push({ kind: 'hp', frac: p.hp, label: `${protName(protSlug)}: loses ${Math.round(p.hp * 1000) / 10}% HP` });
    if (p.status) {
      const blocked = statusBlock(p.status, A, null, { self: false, tConds: env && env.aConds, weather: env && env.weather, terrain: env && env.terrain });
      out.push({ kind: 'status', code: p.status, blocked, label: `${protName(protSlug)}: ${STATUS_LABEL[p.status].toLowerCase()}` });
    }
    if (p.stat) {
      const res = statChanges(p.stat, A, { ability: null }, { tConds: env && env.aConds }, 'foe', false);
      out.push({ kind: 'stat', changes: p.stat, res, blocked: !Object.keys(res.applied).length && !Object.keys(res.reflected).length ? ([...new Set(res.blocked)].join(', ') || null) : null, label: `${protName(protSlug)}: ${changesLabel(p.stat)}` });
    }
    return out;
  }
  /** Chance that Protect works when it has been used successfully `streak` turns in a row (standard rules: 1, 1/3, 1/9, ...). */
  const protectChance = streak => (streak > 0 ? Math.pow(1 / 3, Math.min(streak, 6)) : 1);

  // ---------- moves a Pokémon is locked into or barred from ----------
  const RAMPAGE = new Set(['outrage', 'thrash', 'petal-dance', 'raging-fury']);   // locked in for 2–3 turns, then confused
  const CHOICE_ITEMS = new Set(['choice-band', 'choice-specs', 'choice-scarf']);
  const isChoice = F => !!F && (CHOICE_ITEMS.has(F.item) || F.ability === 'gorilla-tactics');
  /** p: battle-state part { last, vol, volD, lock:{move,n}, choice }, F: facts (item, ability). movesInfo(slug) → {status:boolean}.
      Returns { only: slug|null, onlyWhy, ban: {slug: why}, noStatus: bool, why: [labels for the card] } */
  function restrictions(p, F) {
    const r = { only: null, onlyWhy: '', ban: {}, noStatus: false, cantMove: false, why: [] };
    if (!p) return r;
    const vol = p.vol || [], D = p.volD || {};
    if (p.recharge) { r.cantMove = true; r.why.push('must recharge — it can’t move this turn'); }
    if (p.charging && p.charging.move) { r.only = p.charging.move; r.onlyWhy = 'charging'; }
    else if (p.lock && p.lock.move) { r.only = p.lock.move; r.onlyWhy = `rampage, turn ${p.lock.n} of 2–3`; }
    else if (vol.includes('encore') && D.encore) { r.only = D.encore; r.onlyWhy = 'Encore'; }
    else if (p.choice && isChoice(F)) { r.only = p.choice; r.onlyWhy = F.ability === 'gorilla-tactics' ? 'Gorilla Tactics' : titleCase(F.item); }
    if (vol.includes('disable') && D.disable) r.ban[D.disable] = 'Disable';
    if (vol.includes('torment') && p.last) r.ban[p.last] = 'Torment';
    if (vol.includes('taunt')) r.noStatus = true;
    if (r.only) r.why.push(`must use ${titleCase(r.only)} (${r.onlyWhy})`);
    if (vol.includes('taunt')) r.why.push('can’t use status moves (Taunt)');
    Object.entries(r.ban).forEach(([m, w]) => r.why.push(`can’t use ${titleCase(m)} (${w})`));
    return r;
  }

  // ---------- how long sleep / freeze / confusion last, and how often paralysis stops a move ----------
  // Chance, at the Nth action attempt (1-based; the last entry repeats), that the condition ends. Mainline Gen 9: sleep is 1–3 turns of inaction,
  // freeze thaws 20 % a turn, confusion lasts 1–4 attempts with a 1/3 self-hit, full paralysis is 25 %.
  // Champions (guide sites, unconfirmed): sleep 1–2 turns, freeze 25 % with a sure thaw on the 3rd attempt, full paralysis 12.5 %. Confusion odds are unconfirmed, so mainline's are used.
  const ODDS = {
    mainline: { slp: [0, 1 / 3, 1 / 2, 1], frz: [0.2], par: 0.25, conf: [0, 1 / 4, 1 / 3, 1 / 2, 1], selfHit: 1 / 3 },
    champions: { slp: [0, 1 / 3, 1], frz: [0.25, 0.25, 1], par: 0.125, conf: [0, 1 / 4, 1 / 3, 1 / 2, 1], selfHit: 1 / 3 },
  };
  const REST_WAKE = [0, 0, 1];   // Rest: exactly two turns asleep
  const pct = x => `${Math.round(x * 1000) / 10}%`;
  /** What to expect from a status on the Pokémon's next action. tries = action attempts already lost to it (sleep / freeze) or spent confused. Returns { chance (it ends), stuck (can't act), hit (self-hit), label, title } or null. */
  function statusOdds(code, tries, rest) {
    const o = ODDS[ruleset] || ODDS.mainline, n = tries || 0;
    const at = (tbl, k) => tbl[Math.min(k, tbl.length - 1)];
    if (code === 'slp') {
      const w = at(rest ? REST_WAKE : o.slp, n);
      return { chance: w, stuck: 1 - w, label: w >= 1 ? 'wakes next turn' : w === 0 ? 'stays asleep' : `wakes ${pct(w)}`, title: `Asleep for ${n} turn${n === 1 ? '' : 's'} so far. Chance it wakes up when it next tries to move: ${pct(w)}${rest ? ' (Rest: exactly 2 turns)' : ''}.` };
    }
    if (code === 'frz') {
      const w = at(o.frz, n);
      return { chance: w, stuck: 1 - w, label: w >= 1 ? 'thaws next turn' : `thaws ${pct(w)}`, title: `Frozen for ${n} turn${n === 1 ? '' : 's'} so far. Chance it thaws when it next tries to move: ${pct(w)}.` };
    }
    if (code === 'par') return { chance: 0, stuck: o.par, label: `can’t move ${pct(o.par)}`, title: `Chance a paralyzed Pokémon is fully paralyzed on a turn: ${pct(o.par)}.` };
    if (code === 'conf') {
      const w = at(o.conf, n), hit = (1 - w) * o.selfHit;
      return { chance: w, hit, stuck: hit, label: w >= 1 ? 'snaps out next turn' : `snaps out ${pct(w)} · self-hit ${pct(hit)}`, title: `Confused for ${n} attempt${n === 1 ? '' : 's'}. Next attempt: it snaps out ${pct(w)}, hits itself ${pct(hit)}.` };
    }
    return null;
  }
  // ---------- entry hazards ----------
  /** What the hazards on a side do to a Pokémon switching in. F = its facts, conds = { stealthRock, spikes, toxicSpikes, stickyWeb }, o = { rockEff }.
      Returns { frac, parts, status, absorb, speed (stat changes result), boots } */
  function hazardPlan(F, conds, o) {
    const out = { frac: 0, parts: [], status: null, absorb: false, speed: null, boots: false };
    if (F.item === 'heavy-duty-boots') { out.boots = true; if (!(F.types || []).includes('poison') || !F.grounded) return out; }
    const guard = F.ability === 'magic-guard', boots = out.boots;
    if (!boots && conds.stealthRock && !guard) { out.frac += (o.rockEff || 1) / 8; out.parts.push('Stealth Rock'); }
    const spikes = Number(conds.spikes) || 0, tox = Number(conds.toxicSpikes) || 0;
    if (!boots && spikes > 0 && F.grounded && !guard) { out.frac += 1 / [8, 6, 4][Math.min(spikes, 3) - 1]; out.parts.push(`Spikes ×${spikes}`); }
    if (tox > 0 && F.grounded) {
      if ((F.types || []).includes('poison')) out.absorb = true;   // a grounded Poison type soaks them up, boots or not
      else if (!boots && !(F.types || []).includes('steel') && !statusBlock(tox >= 2 ? 'tox' : 'psn', F, null, { self: false })) { out.status = tox >= 2 ? 'tox' : 'psn'; out.parts.push('Toxic Spikes'); }
    }
    if (!boots && conds.stickyWeb && F.grounded) { out.speed = statChanges([['speed', ruleset === 'champions' ? -2 : -1]], F, { ability: null }, {}, 'foe', false); out.parts.push('Sticky Web'); }
    return out;
  }
  /** Why a field-dependent move does nothing right now (Aurora Veil without snow, Steel Roller without terrain), or null. */
  function fieldBlock(slug, env) {
    if (slug === 'aurora-veil' && env.weather !== 'snow') return 'only works in snow';
    if (slug === 'steel-roller' && !env.terrain) return 'fails when there is no terrain';
    return null;
  }
  /** Chance (%) that a move hits, or null if it never misses. A / T = { ability, item, boosts:{accuracy, evasion}, vol } , env = { weather, physical } */
  function hitChance(acc, A, T, env) {
    if (!acc) return null;
    if ((A && A.ability === 'no-guard') || (T && T.ability === 'no-guard')) return null;
    const stage = Math.max(-6, Math.min(6, ((A && A.boosts && A.boosts.accuracy) || 0) - ((T && T.boosts && T.boosts.evasion) || 0)));
    let p = acc * (stage >= 0 ? (3 + stage) / 3 : 3 / (3 - stage));
    if (A && A.ability === 'compound-eyes') p *= 1.3;
    if (A && A.ability === 'hustle' && env.physical) p *= 0.8;
    if (A && A.item === 'wide-lens') p *= 1.1;
    if (T && T.item === 'bright-powder') p *= 0.9;
    if (T && ((T.ability === 'sand-veil' && env.weather === 'sand') || (T.ability === 'snow-cloak' && env.weather === 'snow'))) p *= 0.8;
    return Math.min(100, Math.round(p * 10) / 10);
  }
  const CLEARS_TERRAIN = new Set(['steel-roller', 'ice-spinner']);

  // ---------- two-turn and recharge moves ----------
  // 'semi' = semi-invulnerable while charging; 'sun' / 'rain' = skips the charge in that weather
  const CHARGE = { fly: 'semi', bounce: 'semi', dig: 'semi', dive: 'semi', 'phantom-force': 'semi', 'shadow-force': 'semi', 'sky-drop': 'semi',
    'solar-beam': 'sun', 'solar-blade': 'sun', 'electro-shot': 'rain', 'meteor-beam': '', 'sky-attack': '', 'skull-bash': '', 'razor-wind': '', 'freeze-shock': '', 'ice-burn': '', geomancy: '' };
  // moves that still hit a Pokémon that is up in the air / underground / underwater
  const HITS_SEMI = { fly: ['gust', 'twister', 'thunder', 'hurricane', 'sky-uppercut', 'smack-down', 'thousand-arrows'], bounce: ['gust', 'twister', 'thunder', 'hurricane', 'sky-uppercut', 'smack-down', 'thousand-arrows'],
    dig: ['earthquake', 'magnitude', 'fissure'], dive: ['surf', 'whirlpool'], 'sky-drop': [] };
  /** Does the charge turn get skipped (sun for Solar Beam, rain for Electro Shot, Power Herb)? Returns the reason or null. */
  function chargeSkip(slug, weather, item) {
    const k = CHARGE[slug];
    if (k === 'sun' && (weather === 'sun' || weather === 'harsh-sun')) return 'harsh sunlight';
    if (k === 'rain' && (weather === 'rain' || weather === 'heavy-rain')) return 'rain';
    if (item === 'power-herb') return 'Power Herb';
    return null;
  }
  /** Can this move still hit a Pokémon in the middle of a charge move? */
  const hitsSemi = (chargeSlug, slug) => CHARGE[chargeSlug] !== 'semi' ? true : (HITS_SEMI[chargeSlug] || []).includes(slug);

  // ---------- switching moves ----------
  /** Volatile conditions that Baton Pass hands to the next Pokémon. */
  const BATON_VOL = new Set(['conf', 'seed', 'perish', 'aqua-ring', 'ingrain', 'sub', 'curse', 'embargo', 'heal-block', 'nightmare']);
  const PIVOT = new Set(['u-turn', 'volt-switch', 'flip-turn', 'parting-shot', 'baton-pass', 'teleport', 'chilly-reception', 'shed-tail']);
  const FORCE_SWITCH = new Set(['dragon-tail', 'circle-throw', 'whirlwind', 'roar']);
  // ---------- turn order ----------
  /** Priority change from an ability (Prankster, Gale Wings, Triage); m = { type, status: bool, heal: bool, full: bool (user at full HP) }. */
  function prioAdj(ability, m) {
    if (ability === 'prankster' && m.status) return 1;
    if (ability === 'gale-wings' && m.type === 'flying' && m.full) return 1;
    if (ability === 'triage' && m.heal) return 3;
    return 0;
  }
  const PRIO_ABILITIES = new Set(['prankster', 'gale-wings', 'triage']);
  const ORDER_TAINT = new Set(['after-you', 'quash', 'instruct']);   // moves that make "who moved first" meaningless that turn

  const NEEDS_USER_ASLEEP =new Set(['snore', 'sleep-talk']);
  const NEEDS_TARGET_ASLEEP = new Set(['dream-eater']);
  /** Why the user can't use this move right now (it only works under a condition), or null. F = user facts. */
  const userBlock = (slug, F) => (NEEDS_USER_ASLEEP.has(slug) && F && F.status !== 'slp' ? 'only works while the user is asleep' : null);
  /** Condition the target must be in for the move to do anything ('slp'), or null. */
  const targetNeeds = slug => (NEEDS_TARGET_ASLEEP.has(slug) ? 'slp' : null);
  const SLEEP_USABLE = NEEDS_USER_ASLEEP;   // moves a sleeping Pokémon can still use

  window.SimMoves = { BATON_VOL, CHARGE, chargeSkip, hitsSemi, PIVOT, FORCE_SWITCH, prioAdj, PRIO_ABILITIES, ORDER_TAINT, hazardPlan, fieldBlock, hitChance, CLEARS_TERRAIN, statusOdds, userBlock, targetNeeds, SLEEP_USABLE, get, hasSecondary, thawsUser, thawsTarget, statusBlock, statChanges, targetPlan, selfPlan, onHit, reactivePlan, attackerHpCosts, selfCost, selfHpReasons, hasContact,
    absorbers, absorbEffect, ABSORB, isProtect, isSideGuard, protectCheck, protectPunish, protectChance, guardBlocks, PROTECT, SIDE_GUARD, RAMPAGE, restrictions, isChoice, setRuleset, VOL_TURNS,
    changesLabel, stageLabel, STATUS_LABEL, VOL_LABEL, MAJOR, PATCH, CONTACT_CHANCE };
})();
