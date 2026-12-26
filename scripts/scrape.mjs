#!/usr/bin/env node
// Scrapes the Calgary youth (CMSA) and adult (CUSA) league schedules into
// public/data/season.json plus one subscribable .ics per team and division.
// Each league has its own module: scripts/cmsa.mjs and scripts/cusa.mjs.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIcs, gameToEvent, trainingToEvent } from '../src/lib/ics.js'
import { scrapeCmsa } from './cmsa.mjs'
import { scrapeCusa } from './cusa.mjs'
import { mergeExtraVenues, applyTeamShortNames } from '../src/lib/venues.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(ROOT, 'public', 'data')
const ICS_DIR = path.join(ROOT, 'public', 'ics')
const SEASON_FILE = path.join(DATA_DIR, 'season.json')

const CMSA = 'https://www.calgaryminorsoccer.com'
const CONCURRENCY = 4
const MAX_CHANGES = 500
const SITE_URL = process.env.SITE_URL || ''

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

async function pMap(items, fn, limit = CONCURRENCY) {
  const out = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return {}
  }
}

// ---------- change log ----------

const FIELDS = ['date', 'time', 'homeId', 'awayId', 'venueId', 'field']

function snapshot(g) {
  return Object.fromEntries(FIELDS.map((f) => [f, g[f] ?? null]))
}

function diffGames(prevGames, games, at, sameTeam = (a, b) => a === b) {
  const changes = []
  const prev = new Map((prevGames || []).map((g) => [g.key, g]))
  const now = new Map(games.map((g) => [g.key, g]))
  // A division seen for the first time (a new league or age group) is an import, not a change.
  const knownDivisions = new Set((prevGames || []).map((g) => g.divisionId))
  for (const g of games) {
    const p = prev.get(g.key)
    if (!p) {
      if (knownDivisions.has(g.divisionId)) changes.push({ at, type: 'added', key: g.key, code: g.code, divisionId: g.divisionId, after: snapshot(g) })
      continue
    }
    const changed = FIELDS.filter((f) => (p[f] ?? null) !== (g[f] ?? null) && !(f.endsWith('Id') && f !== 'venueId' && sameTeam(p[f], g[f])))
    if (changed.length) changes.push({ at, type: 'moved', key: g.key, code: g.code, divisionId: g.divisionId, fields: changed, before: snapshot(p), after: snapshot(g) })
  }
  for (const p of prev.values()) {
    if (!now.has(p.key)) changes.push({ at, type: 'removed', key: p.key, code: p.code, divisionId: p.divisionId, before: snapshot(p) })
  }
  return changes
}

// ---------- main ----------

async function main() {
  await mkdir(DATA_DIR, { recursive: true })
  await mkdir(ICS_DIR, { recursive: true })
  let previous = null
  try {
    previous = JSON.parse(await readFile(SEASON_FILE, 'utf8'))
  } catch {
    log('no previous season.json; this run starts the change log')
  }

  // Youth leagues from CMSA. If the league site cannot be read at all, carry
  // the last run forward and fail at the end so the outage is noticed.
  let cmsaError = null
  let cmsa
  try {
    cmsa = await scrapeCmsa({ previous, pMap })
  } catch (e) {
    cmsaError = e
    log(`cmsa: FAILED ${e.message}; keeping previous CMSA data`)
    const keep = (x) => x.org !== 'CUSA'
    const prevDivisions = Object.values(previous?.divisions || {}).filter(keep)
    cmsa = {
      ageGroups: (previous?.ageGroups || []).filter(keep),
      divisions: Object.fromEntries(prevDivisions.map((d) => [d.id, { ...d, stale: true }])),
      teams: Object.fromEntries(Object.values(previous?.teams || {}).filter(keep).map((t) => [t.id, t])),
      games: (previous?.games || []).filter((g) => !g.key.startsWith('c')),
      venues: Object.fromEntries(Object.values(previous?.venues || {}).filter((v) => !v.manual).map((v) => [v.id, v])),
    }
  }
  const { ageGroups, divisions, teams, games, venues } = cmsa
  log(`${Object.keys(divisions).length} divisions, ${Object.keys(teams).length} teams, ${games.length} games, ${Object.keys(venues).length} venues`)
  const extraVenues = await readJson(path.join(DATA_DIR, 'venues.json'))
  mergeExtraVenues(venues, extraVenues)

  // Adult leagues from CUSA, folded into the same shape.
  try {
    const cusa = await scrapeCusa({ previous, venues, arenaAliases: extraVenues.arenaAliases, pMap })
    ageGroups.push(...cusa.groups)
    Object.assign(divisions, cusa.divisions)
    Object.assign(teams, cusa.teams)
    games.push(...cusa.games)
    if (cusa.unknownFields.length) log(`cusa: no known venue for ${cusa.unknownFields.join('; ')}`)
  } catch (e) {
    log(`cusa: FAILED ${e.message}; keeping previous CUSA data`)
    for (const g of previous?.ageGroups?.filter((x) => x.org === 'CUSA') || []) ageGroups.push(g)
    for (const d of Object.values(previous?.divisions || {}).filter((x) => x.org === 'CUSA')) divisions[d.id] = { ...d, stale: true }
    for (const t of Object.values(previous?.teams || {}).filter((x) => x.org === 'CUSA')) teams[t.id] = t
    games.push(...(previous?.games?.filter((x) => x.key.startsWith('c')) || []))
  }

  applyTeamShortNames(teams, await readJson(path.join(DATA_DIR, 'teams.json')))

  games.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')) || String(a.code || a.key).localeCompare(String(b.code || b.key), undefined, { numeric: true }))

  const generatedAt = new Date().toISOString()
  // The same team under a new id (two entries for one team, merged at the source) is not a schedule change.
  const sameTeam = (a, b) => a === b || (!!a && !!b && !!teams[b]?.name && previous?.teams?.[a]?.name === teams[b].name)
  const newChanges = diffGames(previous?.games, games, generatedAt, sameTeam)
  const changes = [...newChanges, ...(previous?.changes || [])].slice(0, MAX_CHANGES)
  if (newChanges.length) log(`${newChanges.length} schedule changes since last run`)

  const season = {
    generatedAt,
    trackingSince: previous?.trackingSince || generatedAt,
    sources: [`${CMSA}/schedule`, 'https://www.cusa.ab.ca'],
    ageGroups,
    divisions,
    teams,
    venues,
    games,
    changes,
  }
  await writeFile(SEASON_FILE, JSON.stringify(season))
  log(`wrote ${path.relative(ROOT, SEASON_FILE)} (${(JSON.stringify(season).length / 1024).toFixed(0)} KB)`)

  // One subscribable calendar per team and per division.
  const ctx = { teams, venues, divisions, siteUrl: SITE_URL }
  const now = new Date(generatedAt)
  let training = {}
  try {
    training = JSON.parse(await readFile(path.join(DATA_DIR, 'training.json'), 'utf8'))
  } catch {
    log('no training.json; calendars hold games only')
  }
  let written = 0
  for (const t of Object.values(teams)) {
    const mine = games.filter((g) => g.homeId === t.id || g.awayId === t.id)
    if (!mine.length) continue
    const events = mine.map((g) => gameToEvent(g, { ...ctx, teamId: t.id }))
    for (const [i, session] of (Array.isArray(training[t.id]) ? training[t.id] : []).entries()) {
      const venue = Object.values(venues).find((v) => v.name === session.venue) || null
      events.push(trainingToEvent(session, t, i, SITE_URL, venue, divisions))
    }
    const ics = buildIcs({ name: `${t.name} (${t.org || 'CMSA'})`, now, events })
    await writeFile(path.join(ICS_DIR, `team-${t.id}.ics`), ics)
    written++
  }
  for (const d of Object.values(divisions)) {
    const mine = games.filter((g) => g.divisionId === d.id)
    const ics = buildIcs({ name: `${d.name} (${d.org || 'CMSA'})`, now, events: mine.map((g) => gameToEvent(g, ctx)) })
    await writeFile(path.join(ICS_DIR, `division-${d.id}.ics`), ics)
    written++
  }
  log(`wrote ${written} calendar files`)
  if (cmsaError) throw new Error(`CMSA schedule could not be read (${cmsaError.message}); the last good data was kept`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
