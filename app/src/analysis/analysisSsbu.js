/**
 * Smash Ultimate Out-of-Shield Analysis
 *
 * Data comes from app/public/data/ssbu/<slug>.json (see
 * scripts/fetch-ssbu-frame-data.js), sourced from dragdown.wiki's
 * SSBU_MoveData Cargo table — a from-scratch rebuild of that table (28
 * columns, one row per real in-game hitbox) that replaced an earlier,
 * much thinner version of the same table this project tried and rolled
 * back (see memory: ssbu-data-status). Unlike the single packed-cell
 * spreadsheet this project used in between, dragdown's rows already
 * arrive pre-split per hitbox — "Forward Air" naturally has separate
 * "Clean"/"Early"/"Late" rows with their own numbers rather than one row
 * with a slash-joined list — so this file's shape mirrors Melee's
 * (analysisMelee.js) and Rivals': one move per logical attack, carrying a
 * `hitboxes: [{ hitbox, shieldSafety: {min,max}|null, stun: {min,max}|null,
 * shieldRaw }]` array, instead of SSBU's previous `{raw, parsed}`
 * slash-array convention and the hitbox-grouping/override machinery that
 * convention needed.
 *
 * OOS (Out of Shield) timing — confirmed directly by the user, matching
 * the dragdown glossary's own documented conventions, unchanged from the
 * prior data source:
 *   Default (everything else)      → SHIELD_DROP_FRAMES (11) + startup
 *   Up Special, Up Smash           → raw startup, no extra delay (these
 *                                     skip putting the shield down first)
 *   Aerials (jump then act)        → AERIAL_OOS_DELAY (6) + startup (base
 *                                     3f jumpsquat-equivalent delay, +3
 *                                     extra frames per the user, 2026-12)
 *   Grab                           → GRAB_OOS_DELAY (4) + startup (grab's
 *                                     own shorter shieldgrab waiting period,
 *                                     not the full shield-drop)
 * Dash Grab/Pivot Grab/Pummel/Throws, Getup/Ledge/Trip Attack (can't be
 * selected on demand from shield) are not "attack options out of shield"
 * in the sense this list means — mirrors Melee/Rivals' own OOS list
 * conventions. Command-grab specials (Bowser's Flying Slam, Wario's
 * Chomp, etc.) ARE kept — they're Specials-category moves, not
 * Grabs/Throws, so they're unaffected by that exclusion.
 *
 * Non-first-hit exclusion: a later, non-selectable stage of a combo string
 * — a numbered tier of a Side Special string (Marth's Dancing Blade,
 * Corrin's Dragon Lunge, generalized to "Side Special 2/3/4" by the
 * scraper's wiki cross-reference the same way "Up Special" itself is
 * detected), a Rapid Jab loop or its finisher — can't be thrown out on its
 * own from neutral; it only becomes available once the earlier hit(s) in
 * the string have already connected. Ordinary multi-hit combos that
 * dragdown nests under ONE attack name instead (Jab 1/2/3 as hitboxes of
 * one "Jab" move, mirroring Melee) don't need this check at all — only
 * the FIRST hitbox's startup ever feeds the OOS list, by construction, the
 * same way Melee's Jab works.
 */

const SHIELD_DROP_FRAMES = 11;
const GRAB_OOS_DELAY = 4;
const AERIAL_OOS_DELAY = 6;
const UP_B_UP_SMASH_OOS_DELAY = 0;
const SAFE_THRESHOLD = -3;

const CATEGORY_ORDER = ['Normals', 'Smashes', 'Aerials', 'Specials', 'Grabs/Throws', 'Getup/Ledge'];

function isGrabMove(moveName) {
  return /^grab$/i.test(moveName.trim());
}

function isUpSmash(moveName) {
  return /^up smash\b/i.test(moveName.trim());
}

// Contains, not startsWith — catches qualifier-prefixed variants too (e.g.
// "True Up Special", "Limit Up Special") which are still fundamentally the
// character's Up Special, just an enhanced form of it.
function isUpSpecial(moveName) {
  return /up special/i.test(moveName);
}

// Matches a later, non-first hit of a combo string the scraper couldn't
// (or shouldn't) fold into one move's hitboxes array — see file header doc.
const NON_FIRST_HIT_PATTERNS = [
  /rapid/i,
  /finisher/i,
  /\(combo w\/ finisher\)/i,
  /(neutral|side|up|down) special\s*[2-9]/i,
];

function isNonFirstHit(moveName) {
  return NON_FIRST_HIT_PATTERNS.some(p => p.test(moveName));
}

// True for moves that belong in the OOS options list at all — mirrors
// Melee/Rivals' own conventions: only plain Grab (not Dash Grab/Pivot
// Grab/Pummel/Throws) is a meaningful punish option from that category,
// Getup/Ledge/Trip Attack can't be selected on demand from shield, and a
// non-first-hit combo continuation can't be thrown out standalone.
// Command-grab specials (see scripts/fetch-ssbu-frame-data.js's
// isExcludedSpecial, e.g. Diddy Kong's Monkey Flip) are excluded too — a
// grab has no "on shield" outcome at all regardless of what data exists.
//
// A move with no real shield-safety OR shieldstun data on ANY of its
// hitboxes is excluded as well — this is what used to need a dedicated
// counter-move-pairing pass (a counter's data-less "stance" half and its
// conditional "retaliation" half were two separate move rows under the
// prior data source); dragdown already nests those as two hitboxes of one
// move, so a move that's genuinely data-less everywhere (every hitbox
// null) falls out here automatically, while one with a real number on
// even one hitbox (Sephiroth's Scintilla, Meta Knight's Dimensional Cape,
// and — now that dragdown's data is more complete — many other
// characters' actual counterattack hitboxes too) correctly stays eligible.
function hasAnyRealData(move) {
  return move.hitboxes.some(h => h.shieldSafety || h.stun);
}

function isEligibleForOOS(move) {
  if (move.isExcludedSpecial) return false;
  if (move.category === 'Getup/Ledge') return false;
  if (move.category === 'Grabs/Throws') return isGrabMove(move.move);
  if (isNonFirstHit(move.move)) return false;
  if (!hasAnyRealData(move)) return false;
  return true;
}

function getOOSDelay(move) {
  if (isGrabMove(move.move)) return GRAB_OOS_DELAY;
  if (move.category === 'Smashes' && isUpSmash(move.move)) return UP_B_UP_SMASH_OOS_DELAY;
  if (move.category === 'Specials' && isUpSpecial(move.move)) return UP_B_UP_SMASH_OOS_DELAY;
  if (move.category === 'Aerials') return AERIAL_OOS_DELAY;
  return SHIELD_DROP_FRAMES;
}

/**
 * Returns the character's OOS (out of shield) options, sorted by effective
 * OOS startup (delay + move startup). Moves with no confidently-parseable
 * startup are skipped rather than guessed.
 */
function getOOSOptions(characterData) {
  const options = [];
  characterData.moves.forEach(function(move) {
    if (!isEligibleForOOS(move)) return;
    if (move.startup == null) return;
    const oosDelay = getOOSDelay(move);
    options.push({
      move: move.move,
      category: move.category,
      isProjectile: Boolean(move.isProjectile),
      startup: move.startup,
      oosDelay,
      oosStartup: move.startup + oosDelay,
    });
  });
  options.sort(function(a, b) { return a.oosStartup - b.oosStartup; });
  return options;
}

/**
 * Returns only the OOS options at 15f or faster — used for a display
 * panel, mirroring Melee/Rivals' own "Fastest OOS Options" convention.
 */
function getDisplayOOSOptions(characterData) {
  return getOOSOptions(characterData).filter(function(o) { return o.oosStartup <= 15; });
}

// A handful of Smash attacks give two genuinely different Advantage numbers
// with no hitbox label at all (e.g. Down Smash "Front"/"Back" are a spatial
// split, not this) but tied to a charge-hold mechanic the "safety" cell's
// tooltip already encodes as a separate "charged" number the scraper
// strips out (see scripts/fetch-ssbu-frame-data.js's parseSafety) — so
// unlike the prior spreadsheet source, charge-hold variance is already
// resolved at the scraper layer and this file never needs to special-case
// it.

// Same idea as analysisMelee.js's isGenericHitboxName — a handful of
// hitbox labels dragdown gives are placeholders rather than real
// distinguishing names (a move with exactly one hitbox still gets a
// `name` value matching its own attack, e.g. Joker's "Back Air" hitbox on
// his own "Back Air" move) — shown as no label at all rather than an
// uninformative repeat of the move's own name.
const GENERIC_HITBOX_NAMES = new Set(['none', 'hitbox', 'throw']);

function isGenericHitboxName(moveName, hitboxName) {
  if (!hitboxName) return true;
  const norm = s => String(s).trim().toLowerCase();
  if (GENERIC_HITBOX_NAMES.has(norm(hitboxName))) return true;
  if (norm(hitboxName) === norm(moveName)) return true;
  return false;
}

// Collapses exact duplicates (same move, same label, same shield safety)
// and numbers any remaining same-move-same-label rows that still carry
// genuinely different values ("Hit 1"/"Hit 2") — mirrors
// analysisMelee.js's dedupeAndLabelHitboxes, needed here only for the rare
// case where a single dragdown row's own safety/stun cell still packs more
// than one value with no further hitbox-name distinction (see the
// scraper's splitPackedHitbox).
function dedupeAndLabelHitboxes(moveName, hitboxes) {
  const exactSeen = new Set();
  const deduped = [];
  hitboxes.forEach(function(h) {
    const label = isGenericHitboxName(moveName, h.hitbox) ? null : h.hitbox;
    const safetyKey = h.shieldSafety ? `${h.shieldSafety.min}|${h.shieldSafety.max}` : 'null';
    const stunKey = h.stun ? `${h.stun.min}|${h.stun.max}` : 'null';
    const key = `${label || ''}|${safetyKey}|${stunKey}`;
    if (exactSeen.has(key)) return;
    exactSeen.add(key);
    deduped.push({ ...h, hitbox: label });
  });

  const groups = new Map();
  deduped.forEach(function(h) {
    const key = h.hitbox || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  });

  const results = [];
  groups.forEach(function(group) {
    if (group.length === 1) { results.push(group[0]); return; }
    const sorted = [...group].sort(function(a, b) {
      const av = a.shieldSafety ? a.shieldSafety.max : (a.stun ? -a.stun.max : -Infinity);
      const bv = b.shieldSafety ? b.shieldSafety.max : (b.stun ? -b.stun.max : -Infinity);
      return bv - av;
    });
    sorted.forEach(function(h, i) {
      const label = h.hitbox ? `${h.hitbox} (${i + 1})` : `Hit ${i + 1}`;
      results.push({ ...h, hitbox: label });
    });
  });
  return results;
}

// True whenever a hitbox should be judged by its raw Shieldstun instead of
// a +/- Advantage number: always for projectiles (see analyzeMatchup's
// file doc), and — mirroring Rivals' own cargo-scrape.js treatment of
// moves like Zetterburn's Shine — also for any non-projectile hitbox whose
// shieldSafety wasn't confidently parseable but whose stun was.
function usesStunDisplay(move, hitbox) {
  if (move.isProjectile) return true;
  return !hitbox.shieldSafety && Boolean(hitbox.stun);
}

/**
 * Matchup analysis: given attacker and defender character data, returns a
 * breakdown of each attacker move+hitbox as safe/risky/punishable on
 * shield, using dragdown's own precomputed per-hitbox "safety" number
 * directly — there's no raw-ingredient formula to re-derive and get
 * subtly wrong, same as the spreadsheet source before it.
 *
 * Projectile hitboxes always show their raw Shieldstun via
 * ProjectileStunBadge, never with a +/- sign — and they're always treated
 * as unpunishable (0 punishes) rather than compared against the
 * defender's OOS options, since there's no real number to compare. The
 * same raw-stun treatment also covers non-projectile hitboxes whose
 * Advantage cell wasn't confidently parseable — these get `isStun: true`
 * (but not `isProjectile`), shown via the UI's differently-colored
 * StunBadge.
 */
function analyzeMatchup(attackerData, defenderData) {
  const defenderOOSOptions = getOOSOptions(defenderData);
  const results = [];

  attackerData.moves.forEach(function(move) {
    if (move.category === 'Getup/Ledge') return;
    if (move.isExcludedSpecial) return;

    const labeled = dedupeAndLabelHitboxes(move.move, move.hitboxes);
    labeled.forEach(function(h) {
      if (usesStunDisplay(move, h)) {
        if (!h.stun) return;
        const worstStun = h.stun.max;
        results.push({
          move: move.move,
          category: move.category,
          isProjectile: Boolean(move.isProjectile),
          isStun: true,
          hitbox: h.hitbox,
          advantage: h.stun,
          isSafe: true,
          isRisky: false,
          isPunishable: false,
          punishCount: 0,
          defenderFrameAdv: -worstStun,
          punishes: [],
        });
        return;
      }

      if (!h.shieldSafety) return;
      const worst = h.shieldSafety.min;
      const defenderFrameAdv = -worst;
      const punishes = defenderOOSOptions.filter(function(opt) { return opt.oosStartup <= defenderFrameAdv; });

      const isSafe = punishes.length === 0;
      const isRisky = punishes.length >= 1 && punishes.length <= 3;
      const isPunishable = punishes.length >= 4;

      results.push({
        move: move.move,
        category: move.category,
        isProjectile: false,
        isStun: false,
        hitbox: h.hitbox,
        advantage: h.shieldSafety,
        isSafe,
        isRisky,
        isPunishable,
        punishCount: punishes.length,
        defenderFrameAdv,
        punishes,
      });
    });
  });

  results.sort(function(a, b) {
    if (a.punishCount !== b.punishCount) return a.punishCount - b.punishCount;
    return b.advantage.min - a.advantage.min;
  });

  return {
    attacker: attackerData.character,
    defender: defenderData.character,
    safeThreshold: SAFE_THRESHOLD,
    breakdown: results,
  };
}

/**
 * Returns the character's safest moves on shield. When defenderOOSOptions
 * is provided (matchup context), "safest" means 0-3 punish options
 * available against that specific opponent; without it, falls back to a
 * flat threshold — mirrors Melee/Rivals' own getSafestOptions convention.
 *
 * Projectiles and Zetterburn-Shine-style stun fallbacks (see
 * usesStunDisplay) are excluded entirely (mirrors analysisMelee.js's own
 * getSafestOptions) — "safe" isn't a meaningful classification for a move
 * with no real on-shield frame advantage; they still appear in
 * analyzeMatchup's breakdown with a raw-stun badge instead.
 */
function getSafestOptions(characterData, defenderOOSOptions) {
  const results = [];
  characterData.moves.forEach(function(move) {
    if (move.category === 'Getup/Ledge') return;
    if (move.isExcludedSpecial) return;

    const labeled = dedupeAndLabelHitboxes(move.move, move.hitboxes);
    labeled.forEach(function(h) {
      if (usesStunDisplay(move, h)) return;
      if (!h.shieldSafety) return;
      const worst = h.shieldSafety.min;

      let punishCount = null;
      if (defenderOOSOptions) {
        const defenderFrameAdv = -worst;
        punishCount = defenderOOSOptions.filter(function(opt) { return opt.oosStartup <= defenderFrameAdv; }).length;
        if (punishCount > 3) return;
      } else if (worst < SAFE_THRESHOLD) {
        return;
      }

      results.push({
        move: move.move,
        category: move.category,
        isProjectile: false,
        hitbox: h.hitbox,
        advantage: h.shieldSafety,
        punishCount,
      });
    });
  });
  results.sort(function(a, b) {
    if (a.punishCount !== b.punishCount) return (a.punishCount ?? 0) - (b.punishCount ?? 0);
    return b.advantage.min - a.advantage.min;
  });
  return results;
}

export {
  SHIELD_DROP_FRAMES,
  GRAB_OOS_DELAY,
  AERIAL_OOS_DELAY,
  UP_B_UP_SMASH_OOS_DELAY,
  CATEGORY_ORDER,
  SAFE_THRESHOLD,
  getOOSOptions,
  getDisplayOOSOptions,
  analyzeMatchup,
  getSafestOptions,
};
