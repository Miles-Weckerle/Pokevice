# Move interactions audit — Battle Sim

Scope: every move in the data (842 after dropping Z-moves, Max moves, Shadow moves). **582 are learnable by at least one Champions Pokémon.**
Counts below were measured by script against the shipped rules with a neutral attacker/target (no ability, item or field), so they show what the pop-up offers by default.
Source: PokeAPI `move_meta` (ailment, chance, flinch, stat changes) + each move's effect text. About 105 Gen 8–9 / Legends Z-A moves have no
structured data upstream at all, so those are patched by hand in [`sim-moves.js`](sim-moves.js) (`PATCH`).

## 1. Built in this change

The pop-up that asks for remaining HP now also asks "what else happened?", driven by the move's data. Rules live in `sim-moves.js`.

| Mechanic | Champions moves | What the sim does now |
|---|---|---|
| **Chance of status / flinch / stat drop on the target** (A below) | 86 | A tick-box per possible effect with its chance (e.g. "Frozen 10%"). Ticking it applies it. |
| 100% effects on the target (Will-O-Wisp, Thunder Wave, Icy Wind, Fake Out…) | 81 | Applied automatically. |
| Stat changes on the user (Swords Dance, Close Combat, Charge Beam…) | 60 | Automatic when certain; a tick-box when chance-based (Charge Beam 70%, Ancient Power 10%…). Fell Stinger only on a KO. |
| Recoil / drain / crash damage | 19 | Optional "user's HP after" box (the real number depends on damage dealt, which the sim doesn't know exactly). |
| HP the user pays (Belly Drum, Substitute, Mind Blown, Steel Beam, Fillet Away, Shed Tail) | 4 in the Champions pool | Applied automatically. |
| User faints (Explosion, Self-Destruct, Memento, Final Gambit, Healing Wish, Misty Explosion) | 6 | Applied automatically. |
| Cures (Wake-Up Slap, Smelling Salts, Sparkling Aria, Heal Bell, Aromatherapy, Refresh, Rest) | 3 via the cure flag (the rest are handled as status-removal side effects) | Applied automatically; Fire moves thaw a frozen target; Flare Blitz etc. thaw a frozen user. |
| Volatile conditions (confusion, Leech Seed, bound) | 23 | Shown as badges on the card; cleared on switch-out. No residual damage yet (see backlog). |

### What blocks an effect (shown as a struck-through chip with the reason, can't be ticked)
Only facts we are **sure** about are used: my own Pokémon's ability/item, and an opponent's ability once it's locked in (or if it only has one).
A guess is never used to block something, so you can always record what you actually saw.

- **Types:** Fire can't be burned · Electric can't be paralyzed · Ice can't be frozen · Poison/Steel can't be poisoned (Corrosion bypasses) · Grass immune to powder moves · Ground immune to Thunder Wave · Grass immune to Leech Seed · Ghost can't be trapped
- **Abilities:** Magma Armor, Water Veil/Bubble, Thermal Exchange, Limber, Immunity, Pastel Veil, Insomnia, Vital Spirit, Sweet Veil, Own Tempo, Comatose, Purifying Salt, Leaf Guard (sun), Shield Dust, Inner Focus, Overcoat, Clear Body / White Smoke / Full Metal Body, Hyper Cutter, Big Pecks, Mirror Armor (reflects), Contrary (reverses), Simple (doubles), Defiant / Competitive (+2 after a drop). Mold Breaker / Teravolt / Turboblaze bypass them.
- **Attacker abilities:** Sheer Force (removes the extra effect), Serene Grace (doubles chances), Stench, Poison Touch, Toxic Chain, Corrosion, Infiltrator
- **Items:** Covert Cloak, Clear Amulet, Safety Goggles, King's Razor Fang / King's Rock (10% flinch), Protective Pads, Life Orb, Rocky Helmet
- **Field:** harsh sunlight stops freezing · Misty Terrain · Electric Terrain (sleep) · Safeguard · Mist · already has a status · a flinch is impossible if the target already moved this turn
- **Reactions when hit** (only for abilities we're sure of): Weak Armor, Stamina, Justified, Rattled, Water Compaction, Steam Engine, Thermal Exchange, Anger Point (on a crit), Gooey, Tangling Hair; Rough Skin / Iron Barbs / Rocky Helmet damage the attacker (applied automatically, and shown in the pop-up)
- **Contact status abilities** (Static, Flame Body, Poison Point, Effect Spore): a tick-box on the attacker. If the opponent's ability isn't known yet, the likely ones show with their usage odds, and ticking one **locks that ability in**.
- **Intimidate** now respects Contrary, Simple, Defiant, Competitive, Rattled, Guard Dog and Mirror Armor.

### Bug fixed on the way
The damage calc treated every move with an upstream "effect chance" as having a secondary effect, so **Sheer Force wrongly boosted Close Combat, Overheat, Draco Meteor, Superpower, Hammer Arm, Leaf Storm…** (their stat drop is on the user, not a secondary effect). Also, binding moves (Fire Spin…) and a few newer moves had the wrong flag. Fixed in both the Calc and the Sim.

## 2. Backlog — interactions not built yet, in suggested order

Counts are Champions-learnable moves. "Effort" is rough.

| # | Mechanic | Moves / examples | What's needed | Effort |
|---|---|---|---|---|
| 1 | ✅ **Absorb abilities on "no effect"** (shipped) | Volt / Water Absorb, Dry Skin, Earth Eater (heal 25%), Lightning Rod, Storm Drain, Motor Drive, Sap Sipper, Well-Baked Body, Wind Rider (boosts), Flash Fire (boost flag that feeds the Damage Calc), Levitate | Ticking "no effect" now offers "Absorbed by …" (the foe's possible abilities that match the move type, with likelihood; a single candidate is pre-picked). Applies the boost / healing and locks the ability. Also offered for status moves like Thunder Wave and Will-O-Wisp. **Still open:** Lightning Rod / Storm Drain *redirect* in doubles (backlog 15) | Done |
| 2 | ✅ **Protect family** (shipped) | Protect, Detect, Spiky Shield, Baneful Bunker, King's Shield, Silk Trap, Burning Bulwark, Obstruct, Endure, Wide Guard, Quick Guard, Mat Block, Crafty Shield, Feint | Using one puts a "protected" badge on the card for the turn; moves aimed at it get a "blocked by …" tick (no damage, no effects). Contact punishments are applied (1/8 HP, poison, burn, Atk −1, Spe −1, Def −2) unless Protective Pads / Long Reach / Magic Guard / a status or stat blocker prevents them. Feint, Phantom Force, Shadow Force and Unseen Fist go through; Feint lifts the protection. A "Protect next: 33%" badge follows (1, 1/3, 1/9…); tick "Failed" if it didn't work | Done |
| 3 | ✅ **Multi-turn locks** (shipped) | Outrage / Thrash / Petal Dance / Raging Fury, Choice Band / Specs / Scarf and Gorilla Tactics, Encore, Taunt, Disable, Torment | Rampage: locked badge, the move picker shows only that move, auto-confusion after the 3rd turn or when you tick "Rampage ended". Choice: locked only when the holder's item is known. Encore (3 turns), Taunt (3), Disable (4), Torment (until switch), Heal Block / Embargo (5), Yawn (sleep after the next turn) get badges with turns left and restrict the move list. A move that breaks a restriction shows a warning but can still be logged. **Not done:** Imprison | Done |
| 4 | **Two-turn & recharge moves** | Fly, Dig, Dive, Phantom Force, Solar Beam/Blade, Meteor Beam, Sky Attack (16) · Hyper Beam, Giga Impact, Blast Burn, Hydro Cannon, Frenzy Plant, Rock Wrecker, Meteor Assault (7) | "Charging" / "must recharge" state: skip next turn's action, semi-invulnerable targets can't be hit | Medium |
| 5 | **Residual volatile damage** | Leech Seed (1/8 + heal the seeder), bound moves (1/8; Binding Band 1/6), Salt Cure, Curse (Ghost), Nightmare, Perish Song counter, Yawn → sleep next turn, Aqua Ring, Ingrain, Future Sight / Doom Desire, Wish | Extend the end-of-turn damage pass (it already does poison / burn / sand / Leftovers…) and add timers | Medium |
| 6 | ✅ **In-turn status mechanics** (shipped) | Sleep (Champions 1–2 turns, mainline 1–3, Rest exactly 2), freeze thaw (25 % + sure on the 3rd attempt / 20 %), full paralysis (12.5 % / 25 %), confusion (snaps out after 1–4 attempts, 1/3 self-hit), Snore / Sleep Talk / Dream Eater only around sleepers | Status badges show the odds for its next move; "Couldn't move" quick buttons (still asleep, still frozen, fully paralyzed, flinched, hurt itself in confusion, snapped out) count the turns; a sleeping / frozen Pokémon that uses a move has woken / thawed; Snore, Sleep Talk and Dream Eater warn when their condition isn't met. **Not done:** Early Bird, Sleep Talk's called move, Hydration / Shed Skin / Natural Cure cures | Done |
| 7 | **Switch moves & switch-out abilities** | U-turn, Volt Switch, Flip-Turn, Parting Shot, Baton Pass (passes boosts), Dragon Tail / Circle Throw / Whirlwind / Roar, Eject Button / Pack / Red Card; Regenerator, Natural Cure, Zero to Hero | "Switches out" prompt after the move; heal 1/3 / cure on switch-out; Baton Pass carries stages | Medium |
| 8 | **Items consumed / moved** | Knock Off, Thief, Covet, Trick, Switcheroo, Fling, Bug Bite, Pluck, Incinerate, Poltergeist; berries (Sitrus ≤50%, Lum, Chesto…), Focus Sash / Sturdy, Weakness Policy, Air Balloon, Booster Energy, White/Mental Herb | Update the foe's known item (set to "used / removed") and apply the trigger (Sitrus heal, Lum cure…) | Medium |
| 9 | **Ability-change moves** | Skill Swap, Worry Seed, Simple Beam, Gastro Acid, Entrainment, Role Play; Mummy, Wandering Spirit, Lingering Aroma on contact; Trace, Imposter on switch-in | An "ability changed to X" event that overrides the locked ability | Small–medium |
| 10 | **Type-changing moves** | Soak, Forest's Curse, Trick-or-Treat, Magic Powder, Burn Up, Double Shock, Reflect Type, Conversion; Protean/Libero | Per-Pokémon type override feeding the calc and the status-blocking rules above | Small–medium |
| 11 | **Stat-stage manipulation** | Haze, Clear Smog, Psych Up, Heart / Guard / Power Swap, Topsy-Turvy, Spectral Thief, Belly Drum ✓, Mirror Herb, Opportunist | Simple state edits | Small |
| 12 | **Damage-dependent HP moves** | Pain Split, Endeavor, Counter / Mirror Coat / Metal Burst, Final Gambit ✓, Substitute (absorbs damage, blocks status), Destiny Bond, False Swipe / Hold Back | Substitute needs HP of its own; the rest are formulas | Medium |
| 13 | **Weather / terrain extras** | Heat/Damp/Smooth/Icy Rock + Terrain Extender (8 turns), Aurora Veil needs snow, Steel Roller / Ice Spinner clear terrain, Psychic Terrain blocks priority, Nature Power / Secret Power | Small tweaks to the timers already in place | Small |
| 14 | **Turn-order tools** | Prankster (and Dark immunity), Gale Wings, Triage, Quick Claw / Custap, After You, Quash, Instruct, Dancer | Feed the speed ladder / "who moved first" inference | Medium |
| 15 | **Doubles targeting** | Follow Me, Rage Powder, Spotlight, Snipe Shot, Lightning Rod / Storm Drain redirect, Ally Switch, Pledge combos, Spread-move 0.75× (calc ✓) | Redirect and combo awareness in the target list | Medium |
| 16 | **Hazards on switch-in** | Toxic Spikes (poison / absorb), Sticky Web (Spe −1), Stealth Rock / Spikes damage (calc has it, sim doesn't apply it to the battle HP) | Apply on the `switch` event | Small |
| 17 | **Accuracy / evasion stages** | Sand Attack, Mud-Slap, Muddy Water, Mirror Shot, Night Daze, Double Team, Minimize, Sweet Scent… | Not tracked at all today (needs two more stage types and a miss-odds note) | Small–medium |

## 3. Assumptions to check
- **Mainline rules are standard Gen 9.** For Champions, research (guide sites, not official patch notes — treat as likely but unconfirmed) found:

  | Rule | Mainline | Champions | In the sim |
  |---|---|---|---|
  | Sleep | 1–3 turns | 1–2 turns of inaction (about 1/3 chance to wake on the 2nd turn, certain on the 3rd) | ✅ odds shown on the status badge |
  | Freeze thaw | 20 % a turn | 25 % a turn, certain on the 3rd turn | ✅ odds shown on the status badge |
  | Full paralysis | 25 % | 12.5 % | ✅ odds shown on the status badge |
  | Confusion | 33 % self-hit, 1–4 turns | sources disagree | ✅ mainline odds used for both (unconfirmed) |
  | Moonblast SpA drop | 30 % | 10 % | ✅ applied in Champions mode |
  | Iron Head flinch | 30 % | 20 % | ✅ applied in Champions mode |
  | Dire Claw status | 50 % | 30 % | ✅ applied in Champions mode |
  | Salt Cure | 1/8 per turn (1/4 vs Steel/Water) | 1/16 (1/8) | needs backlog 5 |
  | Sticky Web | −1 Speed | −2 Speed | needs backlog 16 |
  | Protect, Detect, King's Shield, Spiky Shield, Baneful Bunker PP | per mainline data | 8 each | not tracked (PP isn't tracked) |
  | Unseen Fist vs protection | full damage | ¼ damage | ✅ noted in the composer in Champions mode |
  | Protect's chained-use counter | 1/3 each time | "shorter" (no numbers found) | standard 1/3 shown, flagged as unconfirmed |
  | Freeze-Dry | can freeze | one guide says it no longer freezes | **not** applied (single source) |
  | New abilities | — | Mega Sun, Dragon's Skin, Piercer, Habanero Eruption, Fire Mane, Levitation Boost; Sheer Force / Piercer reported to hit through protection for ¼ | **not** applied: the one article that lists them also has internal contradictions (wrong Mega names), so I want a second source first |
- Electric types are immune to paralysis, and freezing is blocked in sun (Gen 6+ behavior) in every game mode. The sim doesn't model older generations' differences.
- Substitute isn't tracked, so effects land through it. If the target's HP didn't change, you can just not tick the effect.
- If you type the user's own HP after a move (recoil box), that number replaces the automatic Life Orb / Rough Skin / HP-cost damage, so nothing is counted twice.

## 4. Appendix — every Champions move now handled, by family

**A. Status / flinch / stat effects on the target** — ailment code @ chance; `trap` = binding, applied automatically
fire-punch (brn@10), ice-punch (frz@10), thunder-punch (par@10), bind (trap), stomp (flinch@30), headbutt (flinch@30), body-slam (par@30), wrap (trap), bite (flinch@30), ember (brn@10), flamethrower (brn@10), ice-beam (frz@10), blizzard (frz@10), psybeam (conf@10), aurora-beam (Atk−1@10), fire-spin (trap), thunder-shock (par@10), thunderbolt (par@10), thunder (par@30), confusion (conf@10), psychic (SpD−1@10), lick (par@30), fire-blast (brn@10), waterfall (flinch@20), sky-attack (flinch@30), rock-slide (flinch@30), tri-attack (brn/frz/par@20), snore (flinch@30), sludge-bomb (psn@30), zap-cannon (par@100), icy-wind (Spe−1), spark (par@30), dynamic-punch (conf@100), dragon-breath (par@30), iron-tail (Def−1@30), twister (flinch@20), crunch (Def−1@20), rock-smash (Def−1@50), whirlpool (trap), fake-out (flinch), heat-wave (brn@10), luster-purge (SpD−1@50), mist-ball (SpA−1@50), blaze-kick (brn@10), poison-fang (tox@50), crush-claw (Def−1@50), astonish (flinch@30), rock-tomb (Spe−1), extrasensory (flinch@10), sand-tomb (trap), bounce (par@30), mud-shot (Spe−1), poison-tail (psn@10), volt-tackle (par@10), water-pulse (conf@20), flare-blitz (brn@10), poison-jab (psn@30), dark-pulse (flinch@20), air-slash (flinch@30), bug-buzz (SpD−1@10), dragon-rush (flinch@20), focus-blast (SpD−1@10), energy-ball (SpD−1@10), earth-power (SpD−1@10), thunder-fang (par@10, flinch@10), ice-fang (frz@10, flinch@10), fire-fang (brn@10, flinch@10), zen-headbutt (flinch@20), flash-cannon (SpD−1@10), discharge (par@30), lava-plume (brn@30), cross-poison (psn@10), gunk-shot (psn@30), iron-head (flinch@30), magma-storm (trap), sludge-wave (psn@10), low-sweep (Spe−1), acid-spray (SpD−2), scald (brn@30), inferno (brn), struggle-bug (SpA−1), bulldoze (Spe−1), electroweb (Spe−1), razor-shell (Def−1@50), hurricane (conf@30), snarl (SpA−1), icicle-crash (flinch@30), freeze-dry (frz@10), play-rough (Atk−1@10), moonblast (SpA−1@30), mystical-fire (SpA−1), nuzzle (par), infestation (trap), throat-chop (silence, not tracked), lunge (Atk−1), fire-lash (Def−1), trop-kick (Atk−1), liquidation (Def−1@20), zing-zap (flinch@30), drum-beating (Spe−1), snap-trap (trap), pyro-ball (brn@10), breaking-swipe (Atk−1), apple-acid (SpD−1), grav-apple (Def−1), spirit-break (SpA−1), shell-side-arm (psn@20), skitter-smack (SpA−1), burning-jealousy (brn, only if the target's stats rose — tick-box), scorching-sands (brn@30), thunder-cage (trap), dire-claw (psn/par/slp@50), mountain-gale (flinch@30), barb-barrage (psn@50), bitter-malice (Atk−1), triple-arrows (Def−1@50, flinch@30), infernal-parade (brn@30), axe-kick (conf@30), lumina-crash (SpD−2), mortal-spin (psn), pounce (Spe−1), chilling-water (Atk−1), matcha-gotcha (brn@20), syrup-bomb (Spe−1), alluring-voice (conf, only if the target's stats rose — tick-box), upper-hand (flinch)

**B. Stat changes on the user**
swords-dance, growth, agility, harden, defense-curl, amnesia, acid-armor, belly-drum, steel-wing, rapid-spin, metal-claw, ancient-power, stockpile, charge, superpower, meteor-mash, overheat, cosmic-power, iron-defense, howl, bulk-up, calm-mind, dragon-dance, hammer-arm, close-combat, rock-polish, nasty-plot, draco-meteor, leaf-storm, charge-beam, hone-claws, quiver-dance, flame-charge, coil, shell-smash, shift-gear, work-up, cotton-guard, fiery-dance, fell-stinger, magnetic-flux, power-up-punch, ice-hammer, clanging-scales, stuff-cheeks, no-retreat, clangorous-soul, aura-wheel, scale-shot, coaching, psyshield-bash, headlong-rush, shelter, torch-song, aqua-step, make-it-rain, tidy-up, trailblaze, armor-cannon, electro-shot

**C. Status-only moves**
sing, supersonic, disable ✗, leech-seed, poison-powder, stun-spore, sleep-powder, thunder-wave, toxic, hypnosis, confuse-ray, glare, protect ✗, sweet-kiss, perish-song ✗, detect ✗, swagger, attract ✗, torment ✗, flatter, will-o-wisp, ingrain ✗, yawn ✗, teeter-dance, toxic-thread
(✗ = recognised but the effect isn't tracked yet — see backlog 2, 3, 5)

**D. Stat-changing status moves**
tail-whip, leer, growl, string-shot, screech, cotton-spore, scary-face, charm, memento, feather-dance, fake-tears, metal-sound, tickle, noble-roar, parting-shot, confide, aromatic-mist, eerie-impulse, venom-drench, baby-doll-eyes, strength-sap ✗ (also heals), tearful-look, decorate, spicy-extract

**E. Recoil / drain / HP cost / faint / cure**
take-down, double-edge, self-destruct, high-jump-kick, dream-eater, leech-life, explosion, rest, substitute, giga-drain, heal-bell, healing-wish, drain-punch, brave-bird, wood-hammer, head-smash, final-gambit, wild-charge, horn-leech, parabolic-charge, draining-kiss, light-of-ruin, sparkling-aria, steel-beam, misty-explosion, wave-crash, shed-tail, bitter-blade, supercell-slam

**Not yet handled (see backlog):** ~314 Champions moves — of which ~147 are plain damage with nothing extra and ~100 have base-power quirks the Damage Calc already handles (Facade, Hex, Venoshock, Knock Off, Acrobatics, Eruption, Gyro Ball, Electro Ball, Low Kick, Heavy Slam, Weather Ball, Terrain Pulse…).
