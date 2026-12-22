import { useState, useMemo, useRef, useEffect } from 'react'
import { useCharacterData } from '../hooks/useMatchupData'
import {
  getDisplayOOSOptions,
  getOOSOptions,
  getSafestOptions,
  analyzeMatchup,
  CATEGORY_ORDER,
} from '../analysis/analysisSsbu'

// Matches the underscore-joined slug convention used for data/icon filenames
// (see scripts/fetch-ssbu-frame-data.js / fetch-ssbu-roster.js).
function nameToSlug(name) {
  return name.replace(/&/g, 'and').replace(/[.]/g, '').replace(/\s+/g, '_')
}

// Characters with an alternate form scraped as its own separate character
// file (see scripts/fetch-ssbu-frame-data.js — Joker's Persona 5 "Arsene"
// awakening state gets its own Arsene_Joker.json, mirroring Rivals of
// Aether 2's Gouie/Big Gouie pattern in MatchupView.jsx). The toggle only
// swaps which data file loads and which name flows into analysis/display —
// routing, icon, and tab-icon slugs stay pinned to the base roster
// character since Arsene Joker isn't a selectable roster entry and has no
// icon of its own.
const CHARACTER_FORMS = {
  Joker: [
    { id: 'normal', label: 'Normal', charName: 'Joker' },
    { id: 'arsene', label: 'Arsene', charName: 'Arsene Joker' },
  ],
}

const SAFE_COLOR = 'var(--safe)'
const RISKY_COLOR = 'var(--risky)'
const PUNISH_COLOR = 'var(--punish)'
const TOOLBAR_H = 'var(--toolbar-h)'

// Mirrors Melee's own OOS_FILTER_GROUPS convention (MeleeMatchupView.jsx),
// itself mirroring Rivals' MatchupView.jsx.
const OOS_FILTER_GROUPS = [...CATEGORY_ORDER, 'Misc']

// Mirrors Melee's own SegmentedToggle exactly (MeleeMatchupView.jsx),
// itself mirroring Rivals' MatchupView.jsx.
function SegmentedToggle({ options, value, onChange, activeColor }) {
  return (
    <div className="segmented-toggle" style={{
      display: 'flex', alignItems: 'stretch', height: TOOLBAR_H,
      border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden',
    }}>
      {options.map((opt, i) => {
        const active = value === opt.value
        return (
          <button
            key={String(opt.value)}
            onClick={() => onChange(opt.value)}
            aria-label={opt.title || opt.label}
            title={opt.title || opt.label}
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
              height: TOOLBAR_H, padding: opt.icon ? '0 12px' : '0 14px',
              border: 'none',
              borderLeft: i > 0 ? '1px solid var(--border)' : 'none',
              background: active ? activeColor + '22' : 'var(--surface)',
              color: active ? activeColor : 'var(--muted)',
              fontSize: '0.72rem', fontWeight: 600, lineHeight: 1,
              cursor: 'pointer', transition: 'all 0.15s',
            }}
          >
            {opt.icon}
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

// A thin vertical rule placed between separate toolbar units. Hidden on mobile,
// where the toolbar stacks vertically instead (see .toolbar-row in index.css).
function ToolbarDivider() {
  return <div className="toolbar-divider" style={{ width: '1px', alignSelf: 'stretch', background: 'var(--border)' }} />
}

function HelpModal({ onClose }) {
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '24px',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius)',
          maxWidth: '560px',
          width: '100%',
          maxHeight: '80vh',
          overflowY: 'auto',
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text)' }}>How to Read This</h2>
          <button
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '1.2rem', lineHeight: 1, padding: '2px 6px' }}
          >✕</button>
        </div>

        <div style={{ position: 'relative', paddingBottom: '56.25%', height: 0, borderRadius: 'var(--radius)', overflow: 'hidden' }}>
          <iframe
            src="https://www.youtube.com/embed/W2QBwcA57y0"
            title="How to read this"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 'none' }}
          />
        </div>

        <div>
          <h3 style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: '8px' }}>
            What is this?
          </h3>
          <p style={{ fontSize: '0.85rem', color: 'var(--text)', lineHeight: 1.6 }}>
            MatchupBuddy shows frame data in a matchup context. The Matchup Overview gives a quick snapshot of each character's safest moves and OOS options. The individual character tabs break down every move's shield safety and who can punish it.
          </p>
        </div>
      </div>
    </div>
  )
}

function TooltipIcon({ text }) {
  const [visible, setVisible] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        onMouseEnter={() => setVisible(true)}
        onMouseLeave={() => setVisible(false)}
        onFocus={() => setVisible(true)}
        onBlur={() => setVisible(false)}
        style={{
          background: 'none', border: '1px solid var(--border)', color: 'var(--muted)',
          borderRadius: '50%', width: '14px', height: '14px',
          fontSize: '0.55rem', fontWeight: 700, cursor: 'default',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          lineHeight: 1, padding: 0, flexShrink: 0,
        }}
      >?</button>
      {visible && (
        <span style={{
          position: 'absolute', left: 0, top: 'calc(100% + 6px)',
          background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: '6px', padding: '6px 10px',
          fontSize: '0.72rem', color: 'var(--muted)', lineHeight: 1.5,
          width: '240px', zIndex: 100, pointerEvents: 'none',
        }}>
          {text}
        </span>
      )}
    </span>
  )
}

function Section({ title, accent, subtitle, tooltip, children }) {
  return (
    <div style={{
      background: 'var(--surface)', border: '1px solid var(--border)',
      borderRadius: 'var(--radius)', overflow: 'hidden',
      display: 'flex', flexDirection: 'column',
    }}>
      <div style={{
        padding: '12px 16px', minHeight: '44px', borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: subtitle ? 'flex-start' : 'center',
        flexDirection: subtitle ? 'column' : 'row',
        gap: '2px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: accent }}>
            {title}
          </span>
          {tooltip && <TooltipIcon text={tooltip} />}
        </div>
        {subtitle && (
          <span style={{ fontSize: '0.6rem', color: 'var(--muted)', opacity: 0.7 }}>{subtitle}</span>
        )}
      </div>
      <div>{children}</div>
    </div>
  )
}

function CharColumnHeader({ name, accent, iconName }) {
  const slug = nameToSlug(iconName || name)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 4px' }}>
      <img
        src={`${import.meta.env.BASE_URL}icons/ssbu/${slug}.png`}
        alt={name}
        style={{ width: '32px', height: '32px', objectFit: 'contain', flexShrink: 0 }}
      />
      <span style={{ fontSize: '1rem', fontWeight: 700, color: accent, letterSpacing: '0.02em' }}>
        {name}
      </span>
    </div>
  )
}

// Normal/Arsene form toggle for characters with an alternate form (currently
// just Joker — see CHARACTER_FORMS). Reused both under CharColumnHeader on
// the Overview tab and as an extra toolbar line on the Attacking tabs.
function FormToggle({ forms, value, onChange, accent, baseChar, style }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', ...style }}>
      <span style={{ fontSize: '0.65rem', fontWeight: 700, color: accent, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {baseChar}:
      </span>
      <SegmentedToggle
        activeColor={accent}
        value={value}
        onChange={onChange}
        options={forms.map(f => ({ value: f.id, label: f.label }))}
      />
    </div>
  )
}

function EmptyNote({ children }) {
  return <p style={{ color: 'var(--muted)', fontSize: '0.85rem', padding: '10px 16px' }}>{children}</p>
}

// Formats a { min, max } range (from analysisSsbu's per-hitbox
// shieldSafety/stun — dragdown's own "safety"/"stun" cell occasionally
// gives a real range for one hitbox, e.g. a charge-hold move's released-
// early-vs-late window) as a badge label: "+3" when min===max, "-16/-15"
// otherwise. Mirrors MeleeMatchupView.jsx's ShieldBadge exactly.
function formatAdvantage({ min, max }) {
  const fmt = v => `${v > 0 ? '+' : ''}${v}`
  return min === max ? fmt(max) : `${fmt(min)}/${fmt(max)}`
}

function advantageColor(worst) {
  if (worst > 0) return SAFE_COLOR
  if (worst >= -3) return RISKY_COLOR
  return PUNISH_COLOR
}

// Mirrors Melee's own ProjectileBadge (MeleeMatchupView.jsx) exactly — a
// move that detaches from the character and travels to the shield doesn't
// have a meaningful +/- on-shield frame advantage (the attacker isn't
// standing there when it lands), so it's never given a sign or compared
// against the defender's OOS options; the raw Shieldstun value(s) are
// shown instead. See analysisSsbu.js's analyzeMatchup for how this row
// gets built (always 0 punishes, by design, not because it's genuinely
// unpunishable).
const PROJECTILE_COLOR = '#7B68EE'
const PROJ_TOOLTIP = "This hitbox is flagged as a projectile by the game and wiki, though it may not behave like a traditional projectile. Distance greatly impacts safety and follow-up potential, so we show raw shield stun instead of a frame advantage."

// Formats a { min, max } Shieldstun range the same way formatAdvantage
// does, but without the +/- sign (stun is always a plain frame count).
function formatStun({ min, max }) {
  return min === max ? String(max) : `${min}/${max}`
}

// Used in the breakdown table's "On Shield" glance stat, replacing
// AdvantageValue entirely for projectile rows.
function ProjectileStunValue({ stun }) {
  const [visible, setVisible] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-block', cursor: 'help' }}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      <div className="move-tile-stat-val" style={{ color: PROJECTILE_COLOR }}>
        <span style={{ fontSize: '0.65rem', opacity: 0.8, marginRight: '4px' }}>PROJ</span>{formatStun(stun)}
      </div>
      {visible && (
        <span style={{
          position: 'absolute', bottom: 'calc(100% + 6px)', left: '0',
          background: 'var(--bg)', color: 'var(--text)', border: `1px solid ${PROJECTILE_COLOR}66`,
          borderRadius: '6px', padding: '8px 10px', fontSize: '0.7rem', lineHeight: 1.45,
          width: '240px', whiteSpace: 'normal', zIndex: 1000, pointerEvents: 'none',
          boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
        }}>
          {PROJ_TOOLTIP}
        </span>
      )}
    </span>
  )
}

// Mirrors Rivals' own StunValue (MatchupView.jsx) — for a non-projectile
// move whose Advantage cell wasn't a confidently-parseable single number
// (a range, a "shieldbreak"/"N/A" sentinel, a multi-line or character-
// state-variant cell), same treatment as Rivals gives moves like
// Zetterburn's Shine: rather than drop the move from the table entirely,
// show its raw Shieldstun instead — a different color from the projectile
// badge (orange, matching Rivals' STUN_COLOR) since the reason is
// different (unreliable source data, not a detached hitbox).
const STUN_COLOR = '#E69F00'
const STUN_TOOLTIP = "This move has special properties (e.g. active for many frames while falling, can be jump-cancelled, hits during landing, or has a unique hitbox) that make a fixed shield safety value unreliable. We show raw shield stun so you can assess the situation yourself."

function StunValue({ stun }) {
  const [visible, setVisible] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-block', cursor: 'help' }}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      <div className="move-tile-stat-val" style={{ color: STUN_COLOR }}>
        <span style={{ fontSize: '0.65rem', opacity: 0.8, marginRight: '4px' }}>STUN</span>{formatStun(stun)}
      </div>
      {visible && (
        <span style={{
          position: 'absolute', bottom: 'calc(100% + 6px)', left: '0',
          background: 'var(--bg)', color: 'var(--text)', border: `1px solid ${STUN_COLOR}66`,
          borderRadius: '6px', padding: '8px 10px', fontSize: '0.7rem', lineHeight: 1.45,
          width: '240px', whiteSpace: 'normal', zIndex: 1000, pointerEvents: 'none',
          boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
        }}>
          {STUN_TOOLTIP}
        </span>
      )}
    </span>
  )
}

// Small inline tag used where there's no on-shield number being shown at
// all (e.g. the Fastest OOS Options list, which only ever shows startup
// frames) — just a heads-up, not a value replacement like ProjectileStunValue.
function ProjectileTag() {
  const [visible, setVisible] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <span
        onMouseEnter={() => setVisible(true)}
        onMouseLeave={() => setVisible(false)}
        style={{
          display: 'inline-flex', alignItems: 'center',
          padding: '1px 6px', borderRadius: '4px', marginLeft: '6px',
          background: PROJECTILE_COLOR + '22', color: PROJECTILE_COLOR,
          border: `1px solid ${PROJECTILE_COLOR}44`,
          fontSize: '0.65rem', fontWeight: 700, whiteSpace: 'nowrap', cursor: 'help',
        }}
      >Projectile</span>
      {visible && (
        <span style={{
          position: 'absolute', left: 0, top: 'calc(100% + 6px)',
          background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: '6px', padding: '6px 10px',
          fontSize: '0.72rem', color: 'var(--muted)', lineHeight: 1.5,
          width: '240px', zIndex: 100, pointerEvents: 'none',
        }}>
          {PROJ_TOOLTIP}
        </span>
      )}
    </span>
  )
}

function AdvantageValue({ advantage }) {
  const color = advantageColor(advantage.min)
  return <div className="move-tile-stat-val" style={{ color }}>{formatAdvantage(advantage)}</div>
}

function OOSList({ charData, accent }) {
  const options = useMemo(() => getDisplayOOSOptions(charData), [charData])
  if (!options.length) return <EmptyNote>No OOS data.</EmptyNote>
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {options.map((o, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span style={{ fontWeight: 600 }}>{o.move}</span>
            <span style={{ color: 'var(--muted)', fontSize: '0.72rem', marginLeft: '6px' }}>{o.category}</span>
            {o.isProjectile && <ProjectileTag />}
          </div>
          <span style={{
            display: 'inline-block', padding: '2px 8px', borderRadius: '4px',
            background: accent + '22', color: accent, border: `1px solid ${accent}44`,
            fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0,
          }}>{o.oosStartup}f</span>
        </div>
      ))}
    </div>
  )
}

function SafestOptionsList({ charData, defenderOOSOptions }) {
  const options = useMemo(
    () => getSafestOptions(charData, defenderOOSOptions).filter(o => o.advantage.min > 0 || (o.punishCount ?? 0) === 0),
    [charData, defenderOOSOptions]
  )
  if (!options.length) return <EmptyNote>No safe moves found.</EmptyNote>
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {options.map((o, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>{o.move}</span>
            {o.hitbox && <span className="hitbox-label" style={{ color: 'var(--muted)', marginLeft: '6px', fontSize: '0.75rem' }}>[{o.hitbox}]</span>}
          </div>
          <AdvantageValue advantage={o.advantage} />
        </div>
      ))}
    </div>
  )
}

// A horizontally-scrolling strip of move tiles. Mirrors Melee's own
// MoveTileStrip exactly (MeleeMatchupView.jsx), itself mirroring Rivals'
// MatchupView.jsx.
function MoveTileStrip({ tiles }) {
  const [focusedKey, setFocusedKey] = useState(null)
  const stripRef = useRef(null)
  const [fade, setFade] = useState({ left: false, right: false })

  function updateFade() {
    const el = stripRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setFade({ left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 })
  }

  useEffect(() => { updateFade() }, [tiles.length])

  useEffect(() => {
    function handleOutside(e) {
      if (stripRef.current && !stripRef.current.contains(e.target)) setFocusedKey(null)
    }
    document.addEventListener('click', handleOutside)
    return () => document.removeEventListener('click', handleOutside)
  }, [])

  function toggleFocus(key, el) {
    setFocusedKey(prev => {
      const next = prev === key ? null : key
      if (next && el) {
        requestAnimationFrame(() => el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }))
      }
      return next
    })
  }

  return (
    <div className="move-tile-strip-wrap">
      <div className="move-tile-strip" ref={stripRef} onScroll={updateFade}>
        {tiles.map(t => {
          const isFocused = focusedKey === t.key
          const isDimmed = focusedKey !== null && !isFocused
          return (
            <div
              key={t.key}
              className={`move-tile${isFocused ? ' focused' : ''}${isDimmed ? ' dimmed' : ''}`}
              onClick={e => toggleFocus(t.key, e.currentTarget)}
            >
              <div className="move-tile-move">
                <span style={{ color: t.color }}>{t.moveLabel}</span>
                {t.hitbox && (
                  <span className="hitbox-label" style={{ color: 'var(--muted)', marginLeft: '6px', fontSize: '0.7rem' }}>
                    [{t.hitbox}]
                  </span>
                )}
              </div>
              <div className="move-tile-glance">{t.glance}</div>
              <div className="move-tile-detail">
                <div className="move-tile-detail-label">{t.punishLabel}</div>
                {t.punishes.length > 0 ? (
                  <div className="move-tile-chips">
                    {t.punishes.map((p, i) => (
                      <span key={i} className="move-tile-chip">{p.label} <span style={{ color: 'var(--muted)' }}>{p.frame}f</span></span>
                    ))}
                  </div>
                ) : t.emptyPunishMsg ? (
                  <div style={{ color: 'var(--muted)', fontSize: '0.72rem', marginTop: '4px' }}>{t.emptyPunishMsg}</div>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
      <div className={`move-tile-fade move-tile-fade-left${fade.left ? ' show' : ''}`} />
      <div className={`move-tile-fade move-tile-fade-right${fade.right ? ' show' : ''}`} />
    </div>
  )
}

function CategoryAccordion({ category, rows, oosFilter }) {
  const [open, setOpen] = useState(true)
  const [sortBy, setSortBy] = useState('shield')   // 'move' | 'shield'
  const [sortDir, setSortDir] = useState(-1)       // -1 = safest (highest) first

  const safe = rows.filter(r => r.isSafe).length
  const risky = rows.filter(r => r.isRisky).length
  const punishable = rows.filter(r => r.isPunishable).length

  function handleSort(col) {
    if (sortBy === col) {
      setSortDir(d => -d)
    } else {
      setSortBy(col)
      setSortDir(col === 'shield' ? -1 : 1)
    }
  }

  const sorted = useMemo(() => {
    return [...rows].sort((a, b) => {
      let cmp = 0
      if (sortBy === 'move') cmp = a.move.localeCompare(b.move)
      else if (sortBy === 'shield') cmp = a.advantage.min - b.advantage.min
      return cmp * sortDir
    })
  }, [rows, sortBy, sortDir])

  function SortButton({ col, label }) {
    const active = sortBy === col
    const arrow = active ? (sortDir > 0 ? ' ▲' : ' ▼') : ' ↕'
    return (
      <button className={active ? 'active' : ''} onClick={() => handleSort(col)}>
        {label}<span style={{ opacity: active ? 1 : 0.45 }}>{arrow}</span>
      </button>
    )
  }

  const tiles = useMemo(() => sorted.map((row, i) => {
    const statusColor = row.isStun ? SAFE_COLOR : advantageColor(row.advantage.min)
    const glance = (
      <div>
        <div className="move-tile-stat-label">On Shield</div>
        {row.isProjectile
          ? <ProjectileStunValue stun={row.advantage} />
          : row.isStun
            ? <StunValue stun={row.advantage} />
            : <AdvantageValue advantage={row.advantage} />}
      </div>
    )
    const punishes = (oosFilter && oosFilter.size > 0
      ? row.punishes.filter(p => oosFilter.has(p.move))
      : row.punishes
    ).map(p => ({ label: p.move, frame: p.oosStartup }))
    return {
      key: `${row.move}-${row.hitbox}-${i}`,
      moveLabel: row.move,
      hitbox: row.hitbox,
      color: statusColor,
      glance,
      punishLabel: 'Punish Options',
      punishes,
      emptyPunishMsg: row.isPunishable ? 'No OOS option fast enough' : null,
    }
  }), [sorted, oosFilter])

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: '12px',
          padding: '10px 16px', background: 'var(--surface)', border: 'none',
          borderBottom: open ? '1px solid var(--border)' : 'none', cursor: 'pointer', textAlign: 'left',
        }}
      >
        <span style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--text)', flex: 1 }}>
          {category}
        </span>
        <div className="accordion-counts">
          <div className="accordion-counts-row">
            <span style={{ color: SAFE_COLOR, fontSize: '0.72rem' }}>{safe} safe</span>
            <span style={{ color: RISKY_COLOR, fontSize: '0.72rem' }}>{risky} risky</span>
            <span style={{ color: PUNISH_COLOR, fontSize: '0.72rem' }}>{punishable} punishable</span>
          </div>
        </div>
        <span style={{ color: 'var(--muted)', fontSize: '0.7rem', marginLeft: '4px', flexShrink: 0 }}>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div style={{ background: 'var(--surface)' }}>
          <div className="move-tile-sort" style={{ padding: '8px 16px 0' }}>
            <SortButton col="move" label="Move" />
            <SortButton col="shield" label="On Shield" />
          </div>
          <MoveTileStrip tiles={tiles} />
        </div>
      )}
    </div>
  )
}

function BreakdownTable({ matchup, categoryFilter, oosFilter }) {
  const visibleCategories = (categoryFilter && categoryFilter !== 'All') ? [categoryFilter] : CATEGORY_ORDER
  const byCategory = visibleCategories
    .map(category => {
      let rows = matchup.breakdown.filter(r => r.category === category)
      if (oosFilter && oosFilter.size > 0) {
        rows = rows.filter(r => Array.isArray(r.punishes) && r.punishes.some(p => oosFilter.has(p.move)))
      }
      return { category, rows }
    })
    .filter(g => g.rows.length > 0)

  if (!byCategory.length) {
    return <EmptyNote>{categoryFilter !== 'All' || (oosFilter && oosFilter.size > 0) ? 'No moves match the current filters.' : 'No move data.'}</EmptyNote>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {byCategory.map(g => <CategoryAccordion key={g.category} category={g.category} rows={g.rows} oosFilter={oosFilter} />)}
    </div>
  )
}

// Mirrors Melee's own FilterModal exactly (MeleeMatchupView.jsx), itself
// mirroring Rivals' MatchupView.jsx — lets the user narrow the breakdown
// table to one attack category and/or a chosen subset of the defender's
// OOS options.
function FilterModal({
  attackerName, attackerColor,
  defenderName, defenderColor,
  categoryTabs, categoryFilter, setCategoryFilter,
  defenderOOS, oosFilter, setOosFilter, relevantOOSMoves,
  onClose,
}) {
  const [tab, setTab] = useState('attacks')
  const modalRef = useRef(null)

  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = '' }
  }, [])

  useEffect(() => {
    function handleClick(e) {
      if (modalRef.current && !modalRef.current.contains(e.target)) onClose()
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [onClose])

  function toggleOOS(moveName) {
    setOosFilter(prev => {
      const next = new Set(prev)
      if (next.has(moveName)) next.delete(moveName)
      else next.add(moveName)
      return next
    })
  }

  const grouped = useMemo(() => {
    const map = {}
    OOS_FILTER_GROUPS.forEach(g => { map[g] = [] })
    defenderOOS.forEach(opt => {
      const cat = opt.category
      if (map[cat]) map[cat].push(opt)
      else map['Misc'].push(opt)
    })
    return map
  }, [defenderOOS])

  const atkActive = categoryFilter !== 'All'
  const oosActive = oosFilter.size

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
      <div ref={modalRef} style={{ background: 'var(--surface)', borderRadius: '12px', width: '100%', maxWidth: '480px', maxHeight: '80vh', display: 'flex', flexDirection: 'column', border: '1px solid var(--border)' }}>

        {/* Modal header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <span style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--muted)' }}>Filters</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: '1.1rem', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        {/* Inner tabs */}
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {[
            { id: 'attacks', label: `${attackerName}'s Attacks`, color: attackerColor, badge: atkActive ? 1 : 0 },
            { id: 'punish', label: `${defenderName}'s Punish Options`, color: defenderColor, badge: oosActive },
          ].map(t => {
            const isActive = tab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                style={{
                  flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                  padding: '10px 16px', background: 'none', border: 'none',
                  borderBottom: `2px solid ${isActive ? t.color : 'transparent'}`,
                  color: isActive ? t.color : 'var(--muted)',
                  fontWeight: isActive ? 700 : 400, fontSize: '0.78rem',
                  cursor: 'pointer', transition: 'all 0.15s',
                }}
              >
                {t.label}
                {t.badge > 0 && (
                  <span style={{ background: t.color, color: '#0e0e12', borderRadius: '10px', padding: '1px 7px', fontSize: '0.65rem', fontWeight: 700 }}>
                    {t.badge}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Tab content */}
        <div className="filter-modal-content" style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
          {tab === 'attacks' && (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {categoryTabs.map(c => {
                const isActive = categoryFilter === c
                return (
                  <button
                    key={c}
                    onClick={() => setCategoryFilter(c)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '12px',
                      padding: '12px 20px', background: 'none', border: 'none',
                      borderLeft: `3px solid ${isActive ? attackerColor : 'transparent'}`,
                      borderBottom: '1px solid var(--border)',
                      cursor: 'pointer', textAlign: 'left', width: '100%',
                      transition: 'background 0.1s',
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.03)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'none'}
                  >
                    <span style={{
                      width: '16px', height: '16px', borderRadius: '50%', flexShrink: 0,
                      border: `2px solid ${isActive ? attackerColor : 'var(--muted)'}`,
                      background: isActive ? attackerColor : 'transparent',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      {isActive && <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#0e0e12' }} />}
                    </span>
                    <span style={{ fontSize: '0.88rem', color: isActive ? attackerColor : 'var(--text)', fontWeight: isActive ? 700 : 400 }}>
                      {c}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
          {tab === 'punish' && (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {oosActive > 0 && (
                <button onClick={() => setOosFilter(new Set())} style={{ alignSelf: 'flex-start', margin: '8px 20px', fontSize: '0.72rem', color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
                  Clear all ({oosActive})
                </button>
              )}
              {OOS_FILTER_GROUPS.map(g => {
                const opts = (grouped[g] || []).filter(o => !relevantOOSMoves || relevantOOSMoves.has(o.move))
                if (!opts.length) return null
                return (
                  <div key={g}>
                    <div style={{ fontSize: '0.65rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: 'var(--muted)', padding: '10px 20px 4px' }}>{g}</div>
                    {opts.map(opt => {
                      const active = oosFilter.has(opt.move)
                      return (
                        <button
                          key={opt.move}
                          onClick={() => toggleOOS(opt.move)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: '12px',
                            padding: '11px 20px', background: 'none', border: 'none',
                            borderLeft: `3px solid ${active ? defenderColor : 'transparent'}`,
                            borderBottom: '1px solid var(--border)',
                            cursor: 'pointer', width: '100%', textAlign: 'left',
                            transition: 'background 0.1s',
                          }}
                          onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.03)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'none'}
                        >
                          <span style={{
                            width: '16px', height: '16px', borderRadius: '4px', flexShrink: 0,
                            border: `2px solid ${active ? defenderColor : 'var(--muted)'}`,
                            background: active ? defenderColor : 'transparent',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                          }}>
                            {active && <span style={{ fontSize: '0.7rem', color: '#0e0e12', fontWeight: 900, lineHeight: 1 }}>✓</span>}
                          </span>
                          <span style={{ flex: 1, fontSize: '0.88rem', color: active ? defenderColor : 'var(--text)', fontWeight: active ? 600 : 400 }}>{opt.move}</span>
                          <span style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 600 }}>{opt.oosStartup}f</span>
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Apply button */}
        <div style={{ padding: '12px 20px 16px', borderTop: '1px solid var(--border)', flexShrink: 0 }}>
          <button
            onClick={onClose}
            style={{ width: '100%', padding: '11px', borderRadius: '8px', background: tab === 'punish' ? defenderColor : attackerColor, border: 'none', color: '#0e0e12', fontSize: '0.88rem', fontWeight: 700, cursor: 'pointer', letterSpacing: '0.04em' }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}

// Owns the category/OOS filter state for one attacking direction (mirrors
// Melee's own AttackingView, itself mirroring Rivals' BreakdownSection).
// SSBU doesn't have On Hit or Powershield analysis yet, so — unlike Melee's
// equivalent — there's no sub-tab row above the toolbar, just the view-mode
// toggle and the Filters button.
function AttackingView({
  attackerData, defenderData, attackerName, attackerColor, defenderName, defenderColor,
  myForms, oppForms, myFormId, oppFormId, setMyFormId, setOppFormId, myBaseChar, oppBaseChar,
}) {
  const [categoryFilter, setCategoryFilter] = useState('All')
  const [oosFilter, setOosFilter] = useState(new Set())
  const [filterModalOpen, setFilterModalOpen] = useState(false)

  const defenderOOS = useMemo(() => getOOSOptions(defenderData), [defenderData])
  const matchup = useMemo(() => analyzeMatchup(attackerData, defenderData), [attackerData, defenderData])

  const categoryTabs = ['All', ...CATEGORY_ORDER]

  // OOS moves that actually appear as punishes in the selected category's rows
  const relevantOOSMoves = useMemo(() => {
    const rows = categoryFilter === 'All'
      ? matchup.breakdown
      : matchup.breakdown.filter(r => r.category === categoryFilter)
    const moves = new Set()
    rows.forEach(r => (r.punishes || []).forEach(p => moves.add(p.move)))
    return moves
  }, [matchup, categoryFilter])

  const atkActive = categoryFilter !== 'All' ? 1 : 0
  const oosActive = oosFilter.size
  const anyActive = atkActive > 0 || oosActive > 0

  return (
    <div>
      <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden', marginBottom: '16px', background: 'var(--surface)' }}>
        <div className="toolbar-row" style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', padding: '10px 16px' }}>
          <button
            onClick={() => setFilterModalOpen(true)}
            className="toolbar-filters-btn"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              height: TOOLBAR_H, padding: '0 16px', borderRadius: 'var(--radius)',
              border: `1px solid ${anyActive ? 'var(--text)' : 'var(--border)'}`,
              background: anyActive ? attackerColor + '18' : 'var(--surface)',
              color: 'var(--text)',
              fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer',
              letterSpacing: '0.02em',
            }}
          >
            <span>⚙ Filters</span>
            {atkActive > 0 && (
              <span style={{
                width: '18px', height: '18px', borderRadius: '50%',
                background: attackerColor, color: '#0e0e12',
                fontSize: '0.65rem', fontWeight: 800,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {atkActive}
              </span>
            )}
            {oosActive > 0 && (
              <span style={{
                width: '18px', height: '18px', borderRadius: '50%',
                background: defenderColor, color: '#0e0e12',
                fontSize: '0.65rem', fontWeight: 800,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {oosActive}
              </span>
            )}
          </button>
        </div>

        {/* Form toggle(s) — own line(s), shown for either side that has an
            alternate form (currently just Joker). Shown regardless of which
            side is attacking in this view: a defender's form can change
            their own OOS options and shield/tumble numbers just as much as
            an attacker's form changes their own move data. */}
        {(myForms || oppForms) && (
          <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {myForms && (
              <FormToggle forms={myForms} value={myFormId} onChange={setMyFormId} accent="var(--accent)" baseChar={myBaseChar} />
            )}
            {oppForms && (
              <FormToggle forms={oppForms} value={oppFormId} onChange={setOppFormId} accent="var(--accent2)" baseChar={oppBaseChar} />
            )}
          </div>
        )}
      </div>

      {filterModalOpen && (
        <FilterModal
          attackerName={attackerName} attackerColor={attackerColor}
          defenderName={defenderName} defenderColor={defenderColor}
          categoryTabs={categoryTabs} categoryFilter={categoryFilter}
          setCategoryFilter={v => { setCategoryFilter(v); setOosFilter(new Set()) }}
          defenderOOS={defenderOOS} oosFilter={oosFilter} setOosFilter={setOosFilter}
          relevantOOSMoves={relevantOOSMoves}
          onClose={() => setFilterModalOpen(false)}
        />
      )}

      <BreakdownTable matchup={matchup} categoryFilter={categoryFilter} oosFilter={oosFilter} />
    </div>
  )
}

export default function SsbuMatchupView({ myChar, oppChar, onBack }) {
  const [helpOpen, setHelpOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('overview')

  // Form toggle (currently just Joker/Arsene Joker) — myChar/oppChar
  // themselves never change, so routing/icons stay pinned to the base
  // roster character; only the *effective* name used for data-fetching and
  // analysis/display swaps between forms.
  const [myFormId, setMyFormId] = useState('normal')
  const [oppFormId, setOppFormId] = useState('normal')
  const myForms = CHARACTER_FORMS[myChar] || null
  const oppForms = CHARACTER_FORMS[oppChar] || null
  const myCharEffective = myForms ? myForms.find(f => f.id === myFormId).charName : myChar
  const oppCharEffective = oppForms ? oppForms.find(f => f.id === oppFormId).charName : oppChar

  const { data: myData, loading: myLoading } = useCharacterData(myCharEffective, 'ssbu')
  const { data: oppData, loading: oppLoading } = useCharacterData(oppCharEffective, 'ssbu')

  const loading = myLoading || oppLoading

  const myOOS = useMemo(() => myData ? getOOSOptions(myData) : [], [myData])
  const oppOOS = useMemo(() => oppData ? getOOSOptions(oppData) : [], [oppData])

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: 'var(--muted)' }}>
      Loading frame data...
    </div>
  )

  const mySlug = nameToSlug(myChar)
  const oppSlug = nameToSlug(oppChar)

  const tabs = [
    { id: 'overview', label: 'Matchup Overview' },
    { id: 'me', label: `${myCharEffective} Attacking`, icon: `${import.meta.env.BASE_URL}icons/ssbu/${mySlug}.png`, color: 'var(--accent)' },
    { id: 'opp', label: `${oppCharEffective} Attacking`, icon: `${import.meta.env.BASE_URL}icons/ssbu/${oppSlug}.png`, color: 'var(--accent2)' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', overflowX: 'hidden' }}>
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}

      <header className="page-header">
        <button onClick={onBack} style={{
          background: 'none', border: '1px solid var(--border)', color: 'var(--muted)',
          borderRadius: 'var(--radius)', padding: '6px 10px', cursor: 'pointer', fontSize: '1rem',
          flexShrink: 0, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>←</button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 style={{ fontSize: 'clamp(0.72rem, 3.8vw, 1.1rem)', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <span style={{ color: 'var(--accent)' }}>{myCharEffective}</span>
            <span style={{ color: 'var(--muted)', margin: '0 8px' }}>vs</span>
            <span style={{ color: 'var(--accent2)' }}>{oppCharEffective}</span>
          </h1>
          <p style={{ color: 'var(--muted)', fontSize: '0.72rem', marginTop: '2px', lineHeight: 1.6 }}>
            Shield safety &amp; punish analysis
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <a
            href="https://ko-fi.com/boi_jiro"
            target="_blank"
            rel="noopener noreferrer"
            title="Support me on Ko-Fi!"
            style={{
              background: 'none', border: '1px solid var(--border)', color: 'var(--muted)',
              borderRadius: '6px', height: '26px', padding: '0 8px', fontSize: '1rem', lineHeight: 1,
              display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none',
            }}
          >☕</a>
          <button
            onClick={() => setHelpOpen(true)}
            title="How to read this"
            style={{
              background: 'none', border: '1px solid var(--border)', color: 'var(--text)',
              borderRadius: '6px', height: '26px', padding: '0 10px', cursor: 'pointer',
              fontSize: '0.72rem', fontWeight: 700, lineHeight: 1,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >Demo</button>
        </div>
      </header>

      <nav className="matchup-tabs" style={{ display: 'flex', borderBottom: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0 }}>
        {tabs.map(tab => {
          const isActive = activeTab === tab.id
          const color = tab.color || 'var(--text)'
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                padding: '12px 20px', background: 'none', border: 'none',
                borderBottom: `2px solid ${isActive ? color : 'transparent'}`,
                color: isActive ? color : 'var(--muted)', fontWeight: isActive ? 700 : 400,
                fontSize: '0.82rem', cursor: 'pointer', letterSpacing: '0.02em',
                transition: 'color 0.15s, border-color 0.15s', flex: 1,
              }}
            >
              {tab.icon && <img src={tab.icon} alt="" style={{ width: '20px', height: '20px', objectFit: 'contain', opacity: isActive ? 1 : 0.5 }} />}
              {tab.label}
            </button>
          )
        })}
      </nav>

      <main className="page-main">
        {activeTab === 'overview' && (
          <div className="top-panels-grid">
            <div className="char-col-header-my">
              <CharColumnHeader name={myCharEffective} iconName={myChar} accent="var(--accent)" />
              {myForms && <FormToggle forms={myForms} value={myFormId} onChange={setMyFormId} accent="var(--accent)" baseChar={myChar} style={{ marginTop: '2px', marginLeft: '4px' }} />}
            </div>
            <div className="char-col-header-opp">
              <CharColumnHeader name={oppCharEffective} iconName={oppChar} accent="var(--accent2)" />
              {oppForms && <FormToggle forms={oppForms} value={oppFormId} onChange={setOppFormId} accent="var(--accent2)" baseChar={oppChar} style={{ marginTop: '2px', marginLeft: '4px' }} />}
            </div>

            <div className="char-panel-safe-my">
              <Section
                title="Safest Options"
                accent="var(--accent)"
                tooltip="Moves with the fewest OOS punish options available to the opponent in this matchup. Positive = attacker acts first. Negative = defender acts first."
              >
                {myData && oppData ? <SafestOptionsList charData={myData} defenderOOSOptions={oppOOS} /> : <EmptyNote>No data.</EmptyNote>}
              </Section>
            </div>
            <div className="char-panel-safe-opp">
              <Section
                title="Safest Options"
                accent="var(--accent2)"
                tooltip="Moves with the fewest OOS punish options available to the opponent in this matchup. Positive = attacker acts first. Negative = defender acts first."
              >
                {myData && oppData ? <SafestOptionsList charData={oppData} defenderOOSOptions={myOOS} /> : <EmptyNote>No data.</EmptyNote>}
              </Section>
            </div>

            <div className="char-panel-oos-my">
              <Section
                title="Fastest OOS Options"
                accent="var(--accent)"
                tooltip="Options available out of shield, sorted by total frames from shield drop to the move hitting. Default shield-drop delay is 11f; Up Special and Up Smash skip it entirely; aerials cost 3f (jump first); grab costs 4f (its own shorter shieldgrab window)."
              >
                {myData ? <OOSList charData={myData} accent="var(--accent)" /> : <EmptyNote>No data.</EmptyNote>}
              </Section>
            </div>
            <div className="char-panel-oos-opp">
              <Section
                title="Fastest OOS Options"
                accent="var(--accent2)"
                tooltip="Options available out of shield, sorted by total frames from shield drop to the move hitting. Default shield-drop delay is 11f; Up Special and Up Smash skip it entirely; aerials cost 3f (jump first); grab costs 4f (its own shorter shieldgrab window)."
              >
                {oppData ? <OOSList charData={oppData} accent="var(--accent2)" /> : <EmptyNote>No data.</EmptyNote>}
              </Section>
            </div>
          </div>
        )}

        {activeTab === 'me' && myData && oppData && (
          <AttackingView
            attackerData={myData} defenderData={oppData}
            attackerName={myCharEffective} attackerColor="var(--accent)"
            defenderName={oppCharEffective} defenderColor="var(--accent2)"
            myForms={myForms} oppForms={oppForms} myFormId={myFormId} oppFormId={oppFormId}
            setMyFormId={setMyFormId} setOppFormId={setOppFormId}
            myBaseChar={myChar} oppBaseChar={oppChar}
          />
        )}
        {activeTab === 'opp' && myData && oppData && (
          <AttackingView
            attackerData={oppData} defenderData={myData}
            attackerName={oppCharEffective} attackerColor="var(--accent2)"
            defenderName={myCharEffective} defenderColor="var(--accent)"
            myForms={myForms} oppForms={oppForms} myFormId={myFormId} oppFormId={oppFormId}
            setMyFormId={setMyFormId} setOppFormId={setOppFormId}
            myBaseChar={myChar} oppBaseChar={oppChar}
          />
        )}
      </main>
    </div>
  )
}
