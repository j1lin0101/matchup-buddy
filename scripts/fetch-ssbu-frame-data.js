'use strict';
/**
 * fetch-ssbu-frame-data.js
 * Parses dragdown.wiki's SSBU_MoveData Cargo table into per-character JSON
 * files under app/public/data/ssbu/, mirroring the shape of
 * app/public/data/ssbm/*.json (see scripts/fetch-melee-data.js) — one move
 * per logical attack, carrying a `hitboxes: [{ hitbox, shieldSafety, stun,
 * shieldRaw }]` array.
 *
 * This project tried dragdown once before (see memory: ssbu-data-status)
 * and rolled it back: at the time, SSBU_MoveData was a thin 5-field table
 * (chara/attack/name/active/safety as a single tooltip-mangled text cell)
 * that didn't hold up to scrutiny. dragdown has since rebuilt the table
 * from scratch — 28 columns, ~5,500 rows, one row per real in-game hitbox,
 * each with its own damage/startup/total-frames/landing-lag/shield-lag/
 * shield-stun/precomputed-safety — which is what this scraper now reads.
 * Spot-checked against known-correct numbers before trusting it: Mario's
 * Super Jump Punch "Initial Hit" active=3-6 (startup 3, matches the
 * verified Up Special OOS=3f), Marth's Dolphin Slash active=5-6 (startup
 * 5, matches the verified OOS=5f).
 *
 * Unlike the spreadsheet this project used in between (one row per move,
 * multiple hitbox values packed into a single "/"-joined cell), dragdown's
 * rows already arrive pre-split per hitbox — "Forward Air" naturally has
 * separate "Clean"/"Early"/"Late" rows with their own numbers — so this
 * scraper's output shape mirrors Melee's and Rivals' (one move, a
 * `hitboxes[]` array) instead of SSBU's previous `{raw, parsed}`
 * slash-array convention, and this file no longer needs the
 * hitbox-grouping override table that convention required.
 *
 * PARSING PHILOSOPHY, unchanged from every prior scraper in this project:
 * a wrong silent parse is worse than no parse. A cell that isn't
 * confidently machine-parseable (an unrecognized sentinel, a shape this
 * scraper doesn't understand) comes out null rather than guessed.
 */

const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const CARGO_BASE = 'https://dragdown.wiki/wiki/Special:CargoExport';
const SSBWIKI_API = 'https://www.ssbwiki.com/api.php';
const UA = 'MatchupBuddy/1.0 (https://matchupbuddy.gg)';
const OUT_DIR = path.join(__dirname, '../app/public/data/ssbu');
const ROSTER_JSON = path.join(__dirname, '../app/public/data/ssbu/characters.json');

async function withRetry(fn, label, attempts = 3) {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts) throw new Error(`${label} failed after ${attempts} attempts: ${err.message}`);
      await new Promise(r => setTimeout(r, i * 1000));
    }
  }
}

function decodeEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

/* ── Cargo fetch ──────────────────────────────────────────────────────── */

const MOVE_FIELDS = 'chara,attack,name,damage,active,total,safety,landlag,stun,shieldLag,notes';

// SSBU_MoveData has ~5,485 rows; the server caps a single CargoExport
// response at 5000, so page through with offset until a short page
// signals the end.
async function fetchAllMoveRows() {
  const rows = [];
  const pageSize = 5000;
  let offset = 0;
  for (;;) {
    const params = new URLSearchParams({
      tables: 'SSBU_MoveData',
      fields: MOVE_FIELDS,
      where: 'chara IS NOT NULL',
      format: 'json',
      limit: String(pageSize),
      offset: String(offset),
    });
    const page = await withRetry(async () => {
      const res = await fetch(`${CARGO_BASE}?${params}`, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }, `Fetching SSBU_MoveData rows ${offset}-${offset + pageSize}`);
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

/* ── Cell parsing ─────────────────────────────────────────────────────── */

// dragdown wraps a charge-hold/held-longer variant as a tooltip on the base
// (uncharged / released-immediately) number, e.g.
// `<span class="tooltip">-36 to -35<span class="tooltiptext">-32 to -31
// charged</span></span>` — this project only ever shows the base number
// (consistent with how every other charge-hold move in this project is
// handled: the worst/soonest-released case, never a guessed "charged"
// alternative), so the inner tooltiptext is dropped entirely and the
// outer wrapper unwrapped down to its own text.
function stripTooltip(raw) {
  let s = decodeEntities(String(raw));
  s = s.replace(/<span[^>]*class="tooltiptext"[^>]*>[\s\S]*?<\/span>/gi, '');
  s = s.replace(/<[^>]+>/g, '');
  return s.trim();
}

const SENTINELS = new Set(['', 'n/a', 'na', 'nan', '-', '?', '??', 'none']);

// Parses one bare-number-or-range segment ("−32", "-32 to -12") into
// {min,max}, or null if it's a sentinel / not confidently parseable.
function parseRangeSegment(segment) {
  const s = segment.trim();
  if (SENTINELS.has(s.toLowerCase())) return null;
  const range = s.match(/^(-?\d+(?:\.\d+)?)\s*to\s*(-?\d+(?:\.\d+)?)$/i);
  if (range) {
    const a = parseFloat(range[1]);
    const b = parseFloat(range[2]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const single = s.match(/^-?\d+(?:\.\d+)?$/);
  if (single) {
    const v = parseFloat(s);
    return { min: v, max: v };
  }
  return null;
}

// Parses a full cell (Advantage/"safety", or Shieldstun/"stun") into an
// array of {min,max} — one entry per "/"-separated sub-hit a single
// dragdown row still packs together with no further hitbox-name
// distinction (e.g. Sephiroth's charged Flare tiers' Shieldstun "9/7").
// Most cells have exactly one entry. Returns null (not an empty array)
// if the cell is a bare sentinel, or if ANY sub-segment fails to parse —
// a wrong silent parse is worse than no parse, so a cell that's partly
// garbage is treated as entirely unparseable rather than guessed at.
function parseMultiRange(raw) {
  if (raw == null) return null;
  const cleaned = stripTooltip(raw);
  if (cleaned === '' || SENTINELS.has(cleaned.toLowerCase())) return null;
  const segments = cleaned.split('/').map(s => s.trim()).filter(s => s !== '');
  if (segments.length === 0) return null;
  const parsed = segments.map(parseRangeSegment);
  if (parsed.some(v => v === null)) return null;
  return parsed;
}

// "active" -> startup: first integer found after stripping any tooltip
// wrapper ("8-9" -> 8, "12, 37, 62" -> 12, "10,17,24,31" -> 10,
// "2 + 19 Charging" -> 2). Returns null if none (e.g. "None").
function parseStartup(raw) {
  if (raw == null) return null;
  const s = stripTooltip(raw);
  const m = s.match(/-?\d+/);
  return m ? parseInt(m[0], 10) : null;
}

// "Landing"/"Descent"/"Falling" hitboxes fire during a later, separate
// phase of a move (landing lag, or the fall-back-down half of a
// rise-then-fall recovery) and are not when the move is first thrown out
// — excluded when computing a move's own startup. Mirrors the equivalent
// check from this project's very first (now-retired) dragdown attempt.
function isLatePhaseHitbox(name) {
  return Boolean(name) && /landing|descent|\bfalling\b/i.test(name);
}

/* ── Category classification ─────────────────────────────────────────── */

// Anchored to the start of the attack name — a plain substring match isn't
// safe here (e.g. a Special move's own flavor name could coincidentally
// contain "smash" or "throw"). Covers both the common full-word spelling
// ("Forward Smash") and the per-character abbreviated spelling a handful
// of wiki contributors used instead ("FSmash") — confirmed these
// abbreviations are scoped to Kazuya/Ken/Ryu/Luigi/Samus/Toon Link/Young
// Link/Zero Suit Samus by directly scanning every attack name on the
// table before writing these patterns, not assumed.
const JAB_PATTERN = /^(jab|rapid jab|cjab)/i;
// Unanchored (unlike the other patterns here) — a handful of characters
// put a qualifier BEFORE the direction word (Ridley's "Downward Forward
// Tilt", an input-angled F-tilt variant) or a material-tier prefix before
// the whole name (Steve's "Diamond: Up Tilt"). "Tilt" as a whole word is
// distinctive enough on its own not to need anchoring the way "smash"
// isn't either (see SMASH_PATTERN) — confirmed by scanning every
// Specials-bucketed move across the whole roster for a stray "tilt"
// before relying on this.
const TILT_PATTERN = /\btilt\b/i;
const DASH_ATTACK_PATTERN = /^(dash attack|da)\b/i;
const SMASH_PATTERN = /smash/i;
const AERIAL_PATTERN = /^(neutral|forward|back(ward)?|up|down|[nfbud])\s*a(ir|erial)\b/i;
const ZAIR_PATTERN = /^z-?air$/i;
const THROW_PATTERN = /^(cargo\s+)?(forward|back(ward)?|up(ward)?|down(ward)?|[fbud])\s*throw$/i;
const GRAB_PATTERN = /^(dash\s+|pivot\s+|standing\s+)?grab$/i;
const PUMMEL_PATTERN = /^pummel$/i;
const GETUP_LEDGE_PATTERN = /^(getup attack|facedown[: ]|faceup[: ]|ledge attack|trip attack)/i;

function classifyAttack(name) {
  if (JAB_PATTERN.test(name)) return 'Normals';
  if (TILT_PATTERN.test(name)) return 'Normals';
  if (DASH_ATTACK_PATTERN.test(name)) return 'Normals';
  if (SMASH_PATTERN.test(name)) return 'Smashes';
  if (AERIAL_PATTERN.test(name) || ZAIR_PATTERN.test(name)) return 'Aerials';
  if (THROW_PATTERN.test(name)) return 'Grabs/Throws';
  if (GRAB_PATTERN.test(name) || PUMMEL_PATTERN.test(name)) return 'Grabs/Throws';
  if (GETUP_LEDGE_PATTERN.test(name)) return 'Getup/Ledge';
  return 'Specials';
}

/* ── Special-move name generalization (unchanged from the spreadsheet-era
 * scraper — see that file's git history for the original design doc).
 * The sheet labels each Specials-category move with the character's own
 * flavor name (e.g. Mario's "Super Jump Punch") rather than a generic
 * "Neutral/Side/Up/Down Special" label — cross-referenced against
 * ssbwiki.com's {{MovesetTable}} template, which names each of the four
 * special-move slots per character via nsname/ssname/usname/dsname params.
 */
const SPECIAL_DIRECTIONS = [
  ['neutral', 'nsname', 'Neutral Special'],
  ['side',    'ssname', 'Side Special'],
  ['up',      'usname', 'Up Special'],
  ['down',    'dsname', 'Down Special'],
];

// Echo pairs and near-echoes whose ssbwiki special-name lookup should use
// a DIFFERENT character's page — full echoes with no flavor-name identity
// of their own on ssbwiki either.
const WIKI_NAME_SOURCE_OVERRIDES = {
  Daisy: 'Peach',
  Nana: 'Ice Climbers',
  Popo: 'Ice Climbers',
};

// Mii Fighters have no wiki param for this at all (customizable movesets,
// 3 selectable options per Neutral/Side/Up slot, 2-3 for Down) — hand-
// grouped directly from dragdown's own attack names instead, verified
// against each Mii's actual generated Specials list before use.
const MII_SPECIAL_GROUPS = {
  Mii_Brawler: {
    neutral: ['Shot Put', 'Flashing Mach Punch', 'Exploding Side Kick'],
    side:    ['Onslaught', 'Burning Dropkick', 'Suplex'],
    up:      ['Soaring Axe Kick', 'Helicopter Kick', 'Thrust Uppercut'],
    down:    ['Head-On Assault', 'Feint Jump'],
  },
  Mii_Swordfighter: {
    neutral: ['Gale Strike', 'Shuriken of Light', 'Blurring Blade'],
    side:    ['Airborne Assault', 'Gale Stab', 'Chakram'],
    up:      ['Stone Scabbard', 'Skyward Slash Dash', "Hero's Spin"],
    down:    ['Blade Counter', 'Reversal Slash', 'Power Thrust'],
  },
  Mii_Gunner: {
    neutral: ['Charge Blast', 'Laser Blaze', 'Grenade Launch'],
    side:    ['Flame Pillar', 'Stealth Burst', 'Gunner Missile'],
    up:      ['Lunar Launch', 'Cannon Jump Kick', 'Arm Rocket'],
    down:    ['Echo Reflector', 'Bomb Drop', 'Absorbing Vortex'],
  },
};

// A handful of ssbwiki flavor names differ from dragdown's own attack-name
// text in ways that plain accent/punctuation normalization doesn't cover.
const SPECIAL_NAME_CORRECTIONS = {
  // ssbwiki's own nsname for Pit is "Palutena Bow" (missing both the
  // apostrophe AND the "'s" entirely) — corrected straight to dragdown's
  // own spelling ("Palutenas Bow", 's' attached with no apostrophe) rather
  // than to the "proper" "Palutena's Bow", so the match is an exact
  // string match and never needs apostrophe-insensitive comparison (which
  // breaks matchOneAlternative's slice-based suffix extraction whenever
  // normalization removes characters — confirmed the hard way via a
  // mangled "Up Speciald" label before this correction was fixed).
  'Palutena Bow': 'Palutenas Bow',
  // ssbwiki's nsname for Link (and the two Links' own pages) is "Bow and
  // Arrows", while dragdown's own attack name is "Hero's Bow".
  'Bow and Arrows': "Hero's Bow",
};

function normalizeForMatch(s) {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/!/g, '')
    .replace(/[‘’]/g, "'")
    .trim()
    .toLowerCase();
}

function correctFlavorName(name) {
  return SPECIAL_NAME_CORRECTIONS[name] || name;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Fetches ssbwiki.com's "<Name> (SSBU)" page for every character and parses
// the {{MovesetTable}} template's four special-move name params into
// { characterName -> { neutral, side, up, down } flavor names }.
async function fetchSpecialNames(characterNames) {
  const result = new Map();
  const batchSize = 20;
  for (let i = 0; i < characterNames.length; i += batchSize) {
    const batch = characterNames.slice(i, i + batchSize);
    const titles = batch.map(n => `${n} (SSBU)`).join('|');
    const params = new URLSearchParams({
      action: 'query', titles, prop: 'revisions', rvprop: 'content', format: 'json',
    });
    const data = await withRetry(async () => {
      const res = await fetch(`${SSBWIKI_API}?${params}`, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }, `Fetching special names batch ${i / batchSize + 1}`);

    Object.values(data.query.pages).forEach(page => {
      if (page.missing !== undefined || !page.revisions) return;
      const name = page.title.replace(/ \(SSBU\)$/, '');
      const content = page.revisions[0]['*'];
      const flavorNames = {};
      SPECIAL_DIRECTIONS.forEach(([key, param]) => {
        const m = content.match(new RegExp(`\\|${param}\\s*=\\s*([^\\n|]+)`, 'i'));
        if (!m) return;
        flavorNames[key] = m[1].trim().replace(/\{\{!\}\}/g, '|').replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1').trim();
      });
      result.set(name, flavorNames);
    });
  }
  return result;
}

function matchOneAlternative(name, alt, label, keepOriginalName) {
  const normName = normalizeForMatch(name);
  const normAlt = normalizeForMatch(alt);
  if (!normAlt) return null;
  if (normName === normAlt) {
    return keepOriginalName ? `${label} (${name})` : label;
  }
  const prefixMatch = normName.match(new RegExp(`^${escapeRegExp(normAlt)}(\\s|/|\\()`));
  if (prefixMatch) {
    const suffix = name.slice(normAlt.length);
    return keepOriginalName ? `${label} (${name})` : label + suffix;
  }
  const suffixMatch = normName.match(new RegExp(`(\\s)${escapeRegExp(normAlt)}$`));
  if (suffixMatch) {
    const qualifier = name.slice(0, name.length - normAlt.length).trim();
    return keepOriginalName ? `${label} (${name})` : `${qualifier} ${label}`;
  }
  return null;
}

function applyDirectionSpecialNameFromOneSource(name, flavorNames, keepOriginalName) {
  if (!flavorNames) return name;
  for (const [key, , label] of SPECIAL_DIRECTIONS) {
    const rawFlavor = flavorNames[key];
    if (!rawFlavor) continue;
    const alternatives = rawFlavor.split('/').map(s => s.trim()).map(correctFlavorName);
    const sorted = [...alternatives].sort((a, b) => b.length - a.length);

    if (name.includes('/')) {
      const qualifierMatch = name.match(/\s*(\([^)]*\))\s*$/);
      const qualifier = qualifierMatch ? qualifierMatch[1] : '';
      const base = qualifierMatch ? name.slice(0, qualifierMatch.index) : name;
      const segments = base.split('/').map(s => s.trim());
      const resolvedSegments = segments.map(seg => {
        for (const alt of sorted) {
          const result = matchOneAlternative(seg, alt, label, false);
          if (result) return result;
        }
        return seg;
      });
      const changed = resolvedSegments.some((r, i) => r !== segments[i]);
      if (changed) {
        const deduped = resolvedSegments.filter((r, i) => i === 0 || r !== resolvedSegments[i - 1]);
        const rejoined = deduped.join('/') + (qualifier ? ` ${qualifier}` : '');
        return keepOriginalName ? `${label} (${name})` : rejoined;
      }
    }

    for (const alt of sorted) {
      const result = matchOneAlternative(name, alt, label, keepOriginalName);
      if (result) return result;
    }
  }
  return name;
}

function applyDirectionSpecialName(name, flavorNameSources, keepOriginalName) {
  for (const flavorNames of flavorNameSources || []) {
    const renamed = applyDirectionSpecialNameFromOneSource(name, flavorNames, keepOriginalName);
    if (renamed !== name) return renamed;
  }
  return name;
}

/* ── Projectile flagging (unchanged table from the spreadsheet-era
 * scraper — cross-referenced against ssbwiki.com/Projectile, see that
 * file's git history for the full per-entry verification notes). Matched
 * by exact string, or as a prefix of the move name followed by a space or
 * open-paren (so a renamed variant row like "Neutral Special (Dash
 * Forward)" still counts).
 */
const PROJECTILE_MOVES = {
  Banjo_and_Kazooie:  ['Neutral Special', 'Up Special', 'Down Special'],
  Bayonetta:          ['Neutral Special'],
  Bowser:             ['Neutral Special'],
  Bowser_Jr:          ['Neutral Special', 'Up Special', 'Down Special'],
  Byleth:             ['Neutral Special'],
  Charizard:          ['Neutral Special'],
  Cloud:              ['Neutral Special'],
  Corrin:             ['Neutral Special'],
  Daisy:              ['Neutral Special', 'Down Special'],
  Dark_Pit:           ['Neutral Special'],
  Dark_Samus:         ['Neutral Special', 'Side Special', 'Down Special'],
  Diddy_Kong:         ['Neutral Special', 'Up Special', 'Down Special'],
  Dr_Mario:           ['Neutral Special'],
  Duck_Hunt:          ['Neutral Special', 'Side Special', 'Down Special'],
  Falco:              ['Neutral Special'],
  Fox:                ['Neutral Special'],
  Greninja:           ['Neutral Special', 'Up Special'],
  Hero:               ['Neutral Special', 'Up Special', 'Down Special'],
  Inkling:            ['Neutral Special', 'Down Special'],
  Isabelle:           ['Dash Attack', 'Forward Air', 'Back Air', 'Down Special'],
  Ivysaur:            ['Neutral Special', 'Side Special'],
  Joker:              ['Neutral Special', 'Side Special', 'Up Special'],
  Kazuya:             ['Neutral Special'],
  Ken:                ['Neutral Special'],
  King_Dedede:        ['Neutral Special', 'Side Special', 'Up Special'],
  King_K_Rool:        ['Neutral Special', 'Side Special'],
  Kirby:              ['Neutral Special', 'Up Special'],
  Link:               ['Forward Smash', 'Neutral Special', 'Side Special', 'Down Special'],
  Lucario:            ['Neutral Special', 'Side Special'],
  Lucas:              ['Neutral Special', 'Side Special', 'Up Special'],
  Luigi:              ['Neutral Special'],
  Mario:              ['Neutral Special', 'Down Special'],
  Mega_Man:           ['Buster', 'Forward Tilt', 'Neutral Air', 'Forward Smash', 'Up Air', 'Down Air', 'Neutral Special', 'Side Special', 'Down Special'],
  Mewtwo:             ['Neutral Special', 'Down Special'],
  Mii_Brawler:        ['Neutral Special (Shot Put)'],
  Mii_Gunner:         ['Forward Air', 'Neutral Special (Charge Blast)', 'Neutral Special (Laser Blaze)', 'Neutral Special (Grenade Launch)', 'Side Special (Flame Pillar)', 'Side Special (Stealth Burst)', 'Side Special (Gunner Missile (homing))', 'Side Special (Gunner Missile (super))', 'Up Special (Lunar Launch)', 'Down Special (Bomb Drop)'],
  Mii_Swordfighter:   ['Neutral Special (Gale Strike)', 'Neutral Special (Shuriken of Light)', 'Side Special (Chakram)'],
  Mr_Game_and_Watch:  ['Neutral Special', 'Forward Air', 'Up Air'],
  Mythra:             ['Up Special'],
  Ness:               ['Neutral Special', 'Side Special', 'Up Special'],
  Olimar:             ['Forward Smash', 'Up Smash', 'Down Smash', 'Side Special'],
  'Pac-Man':          ['Neutral Special', 'Down Special'],
  Palutena:           ['Neutral Special', 'Side Special'],
  Peach:              ['Neutral Special', 'Down Special'],
  Pichu:              ['Neutral Special', 'Down Special'],
  Pikachu:            ['Neutral Special', 'Down Special'],
  Piranha_Plant:      ['Neutral Special', 'Side Special'],
  Pit:                ['Neutral Special'],
  Pyra:               ['Side Special'],
  ROB:                ['Neutral Special', 'Side Special'],
  Richter:            ['Neutral Special', 'Side Special', 'Down Special'],
  Ridley:             ['Neutral Special'],
  Robin:              ['Neutral Special', 'Side Special', 'Up Special'],
  Rosalina_and_Luma:  ['Neutral Special', 'Side Special'],
  Ryu:                ['Neutral Special'],
  Samus:              ['Neutral Special', 'Side Special', 'Down Special'],
  Sephiroth:          ['Neutral Special', 'Side Special', 'Down Special'],
  Sheik:              ['Neutral Special', 'Side Special', 'Up Special'],
  Simon:              ['Neutral Special', 'Side Special', 'Down Special'],
  Snake:              ['Neutral Special', 'Side Special', 'Up Special', 'Down Special', 'Up Smash'],
  Sonic:              ['Up Special'],
  Sora:               ['Neutral Special'],
  Squirtle:           ['Neutral Special'],
  Steve:              ['Side Special', 'Down Special', 'Down Tilt', 'Down Smash', 'Down Air'],
  Terry:              ['Neutral Special'],
  Toon_Link:          ['Neutral Special', 'Side Special', 'Down Special'],
  Villager:           ['Dash Attack', 'Forward Smash', 'Forward Air', 'Back Air', 'Side Special', 'Down Special'],
  Wii_Fit_Trainer:    ['Neutral Special', 'Side Special'],
  Wolf:               ['Neutral Special'],
  Yoshi:              ['Up Special', 'Down Special'],
  Young_Link:         ['Neutral Special', 'Side Special', 'Down Special'],
  Zelda:              ['Side Special', 'Down Special'],
  Zero_Suit_Samus:    ['Neutral Special'],
};

function isProjectileMove(slug, moveName) {
  const entries = PROJECTILE_MOVES[slug] || [];
  return entries.some(entry =>
    moveName === entry || moveName.startsWith(entry + ' ') || moveName.startsWith(entry + '('));
}

/* ── Counter moves, and other non-selectable Specials ────────────────────
 * Under the spreadsheet-era data source, a counter was two SEPARATE move
 * rows — a stance with no hitbox of its own and a conditional retaliation
 * strike — so a dedicated pairing+exclusion pass was needed to hide
 * "stance" and "(attack)" rows that, together, carried no real number at
 * all. dragdown's data already nests a counter's stance and its
 * retaliation strike as two HITBOXES of one move (e.g. Joker's "Down
 * Special (Rebel's Guard)" has a data-less "Guard" hitbox and a
 * "Counterattack" hitbox that — for many characters, not just Sephiroth's
 * Scintilla and Meta Knight's Dimensional Cape — DOES carry a real
 * shield-safety number), so no pairing step is needed any more: a hitbox
 * with no real data already contributes nothing to the Attacking
 * breakdown on its own (see buildHitboxEntries + analysisSsbu.js), and
 * analysisSsbu.js's getOOSOptions additionally skips offering a move as an
 * OOS option at all when NONE of its hitboxes have real data — the exact
 * same "only exclude when truly data-less" rule as before, just applied
 * per-hitbox instead of needing an explicit base/child pairing.
 *
 * Command-grab specials (Diddy Kong's Monkey Flip, etc.) are a different
 * case: a grab has no "on shield" outcome at all regardless of whether
 * dragdown happens to give one of its sub-hitboxes a number, so these are
 * still hand-excluded entirely.
 */
const GRAB_TYPE_SPECIALS = {
  Diddy_Kong: ['Side Special'],
};

// Joker's Arsene state is inconsistently tagged on dragdown: most of his
// Arsene-exclusive attacks get an explicit "(Arsene)" suffix on their own
// name (e.g. "Gun (Arsene)"), but these three — his Persona's own named
// abilities, which happen to have no non-Arsene counterpart sharing a raw
// attack name at all — don't. Confirmed by direct inspection of every one
// of Joker's raw attack names rather than assumed.
const JOKER_ARSENE_EXCLUSIVE_RAW = new Set(['Eigaon', 'Tetrakarn / Makarakarn', 'Wings of Rebellion']);

function isGrabTypeSpecial(slug, moveName) {
  const bases = GRAB_TYPE_SPECIALS[slug] || [];
  return bases.some(base => moveName === base || moveName.startsWith(base + ' ') || moveName.startsWith(base + '('));
}

function flagExcludedSpecials(slug, moves) {
  return moves.map(m =>
    (m.category === 'Specials' && isGrabTypeSpecial(slug, m.move)) ? { ...m, isExcludedSpecial: true } : m);
}

/* ── Grouping dragdown rows into moves ───────────────────────────────── */

// Within one character's rows, pools every grab-connect attack (plain
// "Grab" and, on characters whose data splits them out as their own
// top-level attacks instead of nesting them as hitboxes of one "Grab",
// "Dash Grab"/"Pivot Grab") into a single "Grab" move — the app only ever
// shows one universal "Grab" OOS option, matching Melee/Rivals'
// convention. "Pummel" is split back out as its own small Grabs/Throws
// move (it has a real, distinct shield-safety number of its own and isn't
// a selectable OOS option either way, since it only exists once a grab
// has already connected).
const GRAB_FAMILY_PATTERN = /^(dash\s+|pivot\s+|standing\s+)?grab$/i;

function isPummelHitbox(name) {
  return Boolean(name) && /pummel/i.test(name);
}

function isGrabReleaseHitbox(name) {
  return Boolean(name) && /release/i.test(name);
}

// Builds one raw hitbox entry per sub-value a row's safety/stun cells
// parse into (see parseMultiRange's doc — almost always exactly one).
function buildHitboxEntries(row) {
  const safetyList = parseMultiRange(row.safety);
  const stunList = parseMultiRange(row.stun);
  const count = Math.max(safetyList ? safetyList.length : 0, stunList ? stunList.length : 0, 1);
  const entries = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      hitbox: row.name ? decodeEntities(row.name) : null,
      shieldSafety: safetyList ? (safetyList[i] || safetyList[safetyList.length - 1]) : null,
      stun: stunList ? (stunList[i] || stunList[stunList.length - 1]) : null,
      shieldRaw: row.safety != null ? stripTooltip(row.safety) : null,
    });
  }
  return entries;
}

// Groups one character's raw Cargo rows into moves: { move: <raw attack
// name>, category, startup, hitboxes[] }. Category and startup are
// derived once per group; Specials renaming and projectile/counter
// flagging happen afterward, once the final generalized name is known.
function groupRowsIntoMoves(rows) {
  const order = [];
  const byAttack = new Map();
  rows.forEach(row => {
    const attack = decodeEntities(row.attack);
    if (!byAttack.has(attack)) {
      byAttack.set(attack, []);
      order.push(attack);
    }
    byAttack.get(attack).push(row);
  });

  // Pool the grab family into one "Grab" bucket (see GRAB_FAMILY_PATTERN's
  // doc), peeling Pummel/Release sub-hitboxes out into their own entries.
  const grabRows = [];
  const pummelRows = [];
  for (const attack of [...order]) {
    if (!GRAB_FAMILY_PATTERN.test(attack)) continue;
    const rowsForAttack = byAttack.get(attack);
    rowsForAttack.forEach(row => {
      if (isPummelHitbox(row.name)) pummelRows.push(row);
      else if (!isGrabReleaseHitbox(row.name)) grabRows.push(row);
    });
    byAttack.delete(attack);
    order.splice(order.indexOf(attack), 1);
  }
  if (grabRows.length) { byAttack.set('Grab', grabRows); order.push('Grab'); }
  if (pummelRows.length) { byAttack.set('Pummel', pummelRows); order.push('Pummel'); }

  const moves = [];
  order.forEach(attack => {
    const attackRows = byAttack.get(attack);
    const category = classifyAttack(attack);

    let startup = null;
    attackRows.forEach(row => {
      if (isLatePhaseHitbox(row.name)) return;
      const s = parseStartup(row.active);
      if (s != null && (startup == null || s < startup)) startup = s;
    });

    const hitboxes = [];
    attackRows.forEach(row => hitboxes.push(...buildHitboxEntries(row)));

    moves.push({ move: attack, category, startup, hitboxes });
  });
  return moves;
}

/* ── Echo / shared-data character mapping ────────────────────────────── */

// Maps our roster slug -> the dragdown `chara` value(s) to pull rows from.
// Most characters are 1:1 (roster display name === chara, modulo HTML
// entity decoding, which happens after the lookup). The exceptions:
//   - R.O.B. is stored as "ROB" (no periods).
//   - Nana/Popo share one combined "Ice Climbers" entry.
//   - Rosalina & Luma's kit is split across TWO chara values on dragdown:
//     "Rosalina" (her own solo Normals/Smashes/Aerials — the numbers that
//     matter for her own shield safety) and "Rosalina & Luma" (Grab/
//     Throws/Specials, the moves where they act as one unit). Luma's own
//     separate simultaneous hitbox ("Luma" chara) isn't incorporated —
//     out of scope, same call this project has made before for Olimar's
//     Pikmin-as-hitbox.
//   - Dark Pit/Dark Samus/Richter are near-echoes: dragdown gives them
//     only their OWN distinctly-named moves (2/5/1 attacks respectively)
//     and expects everything else to come from their base character.
const CHARA_SOURCES = {
  ROB: ['ROB'],
  Nana: ['Ice Climbers'],
  Popo: ['Ice Climbers'],
  Rosalina_and_Luma: ['Rosalina', 'Rosalina & Luma'],
  // Daisy has no chara rows of her own on dragdown at all (a full echo,
  // unlike Dark Pit/Dark Samus/Richter below, which have a handful of
  // genuinely distinct moves) — she uses 100% of Peach's data, matching
  // WIKI_NAME_SOURCE_OVERRIDES' equivalent treatment of her special names.
  Daisy: ['Peach'],
};

const ECHO_OVERRIDE_BASE = {
  Dark_Pit: 'Pit',
  Dark_Samus: 'Samus',
  Richter: 'Simon',
  // Lucina has her own distinct Normals/Smashes/Aerials/Jab/Grab rows (no
  // tipper sourspot/sweetspot mechanic, unlike Marth) but no Specials,
  // Throws, Getup/Ledge/Trip rows of her own at all — those come
  // entirely from Marth's base data.
  Lucina: 'Marth',
};

function charaSourcesForSlug(slug, displayName) {
  if (CHARA_SOURCES[slug]) return CHARA_SOURCES[slug];
  return [displayName];
}

// Two different raw attacks occasionally generalize to the exact same
// bare label — e.g. Sephiroth's "Flare"/"Megaflare"/"Gigaflare" (his
// neutral special's three HP-threshold tiers) all have ssbwiki nsname
// alternatives that don't share a common prefix/suffix with each other,
// so none of them get a distinguishing qualifier from
// applyDirectionSpecialName. Shown plain, two rows both labeled "Neutral
// Special" would be indistinguishable in the UI — so any Specials-category
// moves that collide on their generalized label get dragdown's own raw
// attack name appended in parens, the same way Mii Fighters' three
// options per slot are always kept distinguishable.
// Zelda's own "Farore's Wind (Aerial, Disappearing" attack name is
// missing its closing paren on dragdown's own page (a wiki typo, not
// something this scraper introduced) — closed back up here rather than
// left dangling in the generalized name.
function closeDanglingParen(name) {
  if (name.includes('(') && !name.includes(')')) return `${name})`;
  return name;
}

function disambiguateCollidingLabels(moves) {
  const countByLabel = new Map();
  moves.forEach(m => {
    if (m.category !== 'Specials') return;
    countByLabel.set(m.move, (countByLabel.get(m.move) || 0) + 1);
  });
  return moves.map(m => {
    if (m.category === 'Specials' && countByLabel.get(m.move) > 1 && m.rawAttack && m.rawAttack !== m.move) {
      return { ...m, move: `${m.move} (${m.rawAttack})` };
    }
    return m;
  });
}

/* ── Main ─────────────────────────────────────────────────────────────── */

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const roster = JSON.parse(fs.readFileSync(ROSTER_JSON, 'utf8')).characters;
  const slugToDisplayName = new Map(roster.map(c => [c.slug, c.name]));

  console.log('Fetching SSBU_MoveData from dragdown.wiki...');
  const allRows = await fetchAllMoveRows();
  console.log(`  ${allRows.length} rows fetched.`);

  const rowsByChara = new Map();
  allRows.forEach(row => {
    const chara = decodeEntities(row.chara);
    if (!rowsByChara.has(chara)) rowsByChara.set(chara, []);
    rowsByChara.get(chara).push(row);
  });

  console.log('Fetching special move names from ssbwiki.com...');
  const wikiLookupNames = roster.map(c => WIKI_NAME_SOURCE_OVERRIDES[c.slug] || c.name);
  const specialNames = await fetchSpecialNames([...new Set(wikiLookupNames)]);

  function flavorNamesForSlug(slug, displayName) {
    if (MII_SPECIAL_GROUPS[slug]) {
      const g = MII_SPECIAL_GROUPS[slug];
      return [{ neutral: g.neutral.join('/'), side: g.side.join('/'), up: g.up.join('/'), down: g.down.join('/') }];
    }
    const lookupName = WIKI_NAME_SOURCE_OVERRIDES[slug] || displayName;
    const flavorNames = specialNames.get(lookupName);
    return flavorNames ? [flavorNames] : [];
  }

  const missingData = [];
  const missingWikiNames = [];
  let written = 0;

  for (const { name: displayName, slug } of roster) {
    const sources = charaSourcesForSlug(slug, displayName);
    const rawRows = sources.flatMap(s => rowsByChara.get(s) || []);
    if (!rawRows.length) { missingData.push(displayName); continue; }

    const isMii = Boolean(MII_SPECIAL_GROUPS[slug]);
    const flavorNames = flavorNamesForSlug(slug, displayName);
    if (!isMii && !flavorNames.length) missingWikiNames.push(displayName);

    const groupedMoves = groupRowsIntoMoves(rawRows).map(m => ({
      ...m,
      isArseneRaw: slug === 'Joker' && JOKER_ARSENE_EXCLUSIVE_RAW.has(m.move),
    }));
    const renameOne = (m, names) => {
      const renamed = closeDanglingParen(m.category === 'Specials' ? applyDirectionSpecialName(m.move, names, isMii) : m.move);
      return { ...m, rawAttack: m.move, move: renamed, isProjectile: isProjectileMove(slug, renamed) };
    };
    let renamedMoves = groupedMoves.map(m => renameOne(m, flavorNames));

    // Near-echo override: layer the echo's own distinctly-named moves
    // (already renamed, using ITS OWN flavor names) on top of the base
    // character's full moveset (see ECHO_OVERRIDE_BASE). A base move is
    // dropped from the merge if the echo already has a replacement for it
    // — either the exact same raw attack name (Dark Samus's own "Dash
    // Attack" replacing Samus's) or, for Specials, the same generalized
    // direction slot (Dark Pit's "Silver Bow" replacing Pit's own neutral
    // special under a completely different flavor name).
    const echoBaseSlug = ECHO_OVERRIDE_BASE[slug];
    if (echoBaseSlug) {
      const baseDisplayName = slugToDisplayName.get(echoBaseSlug) || echoBaseSlug;
      const baseRows = charaSourcesForSlug(echoBaseSlug, baseDisplayName).flatMap(s => rowsByChara.get(s) || []);
      const baseFlavorNames = flavorNamesForSlug(echoBaseSlug, baseDisplayName);
      const baseGrouped = groupRowsIntoMoves(baseRows);

      // Exact-name exclusion must compare RAW attack names (Dark Samus's
      // own "Super Missile" vs. Samus's own "Super Missile") — comparing
      // post-rename names here would miss it entirely, since renaming
      // happens identically on both sides and never collides by accident.
      const ownRawNames = new Set(groupedMoves.map(m => m.move));
      const ownDirectionSlots = new Set(
        renamedMoves.filter(m => m.category === 'Specials').map(m => m.move.match(/^(Neutral|Side|Up|Down) Special/i)?.[0]).filter(Boolean)
      );
      const filteredBase = baseGrouped
        .filter(raw => !ownRawNames.has(raw.move))
        .map(m => renameOne(m, baseFlavorNames))
        .filter(m => {
          if (m.category !== 'Specials') return true;
          const slot = m.move.match(/^(Neutral|Side|Up|Down) Special/i)?.[0];
          return !(slot && ownDirectionSlots.has(slot));
        });
      renamedMoves = [...filteredBase, ...renamedMoves];
    }

    renamedMoves = disambiguateCollidingLabels(renamedMoves);

    if (slug === 'Joker') {
      // Only moves that actually change under Arsene (every physical, most
      // Specials) get their own "(Arsene)" row on dragdown — Grab/Throws,
      // Getup/Ledge/Trip Attack don't change state at all and have no
      // Arsene-tagged counterpart. Those are shared identically into both
      // output files rather than left out of Arsene Joker's file entirely
      // (which would otherwise leave him with no Grab OOS option, etc.).
      const base = [];
      const arsene = [];
      const arseneBaseNames = new Set();
      renamedMoves.forEach(m => {
        const arseneMatch = m.move.match(/^(.*)\s*\(Arsene\)$/i);
        if (arseneMatch) arseneBaseNames.add(arseneMatch[1].trim());
        else if (m.isArseneRaw) arseneBaseNames.add(m.move);
      });
      renamedMoves.forEach(m => {
        const arseneMatch = m.move.match(/^(.*)\s*\(Arsene\)$/i);
        if (arseneMatch) {
          arsene.push({ ...m, move: arseneMatch[1].trim() });
        } else if (m.isArseneRaw) {
          arsene.push(m);
        } else {
          base.push(m);
          if (!arseneBaseNames.has(m.move)) arsene.push(m);
        }
      });
      writeCharacterFile('Joker', flagExcludedSpecials('Joker', base), displayName);
      writeCharacterFile('Arsene_Joker', flagExcludedSpecials('Joker', arsene), 'Arsene Joker');
      written += 2;
      continue;
    }

    writeCharacterFile(slug, flagExcludedSpecials(slug, renamedMoves), displayName);
    written++;
  }

  console.log(`\nWrote ${written} character files to ${OUT_DIR}`);
  if (missingData.length) console.log(`  WARNING: no SSBU_MoveData rows found for: ${missingData.join(', ')}`);
  if (missingWikiNames.length) console.log(`  No ssbwiki special-name data for: ${missingWikiNames.join(', ')} (their Specials keep dragdown's own flavor names)`);
}

function writeCharacterFile(slug, moves, character) {
  const out = {
    character,
    slug,
    source: 'dragdown.wiki SSBU_MoveData',
    scrapedAt: new Date().toISOString(),
    moves,
  };
  fs.writeFileSync(path.join(OUT_DIR, `${slug}.json`), JSON.stringify(out, null, 2) + '\n');
}

main().catch(err => { console.error(err); process.exit(1); });
