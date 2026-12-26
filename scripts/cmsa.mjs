// Calgary Minor Soccer Association (youth leagues) on OTTO SPORT widgets.
//
//   calgaryminorsoccer.com/schedule/<age>            -> page holding one or two schedule widgets
//   calgaryminorsoccer.com/_neptune/_widget/<id>     -> loader naming the seasonal_schedule id
//   app.ottosport.ai/_widgets/v1/seasonal_schedule/<wid>             -> divisions ("groupings") and their teams
//   app.ottosport.ai/_widgets/v1/<wid>/groupings/<gid>/schedules?page=N -> that division's games, paged
//
// The league moved here from the Demosphere "elements" pages in December 2026.
// The widget has its own ids and no game keys, so every division, team, venue
// and game is matched back to the previous run (by name, and by game number
// within a division) and keeps the id it already had. Calendar links people
// have subscribed to, favourites and the change log all carry on unbroken.

import { load } from 'cheerio'

const CMSA = 'https://www.calgaryminorsoccer.com'
const APP = 'https://app.ottosport.ai'
const AGE_SLUGS = ['u10', 'u11', 'u12', 'u13', 'u14', 'u15', 'u16', 'u17', 'u18', 'u19']

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pad = (n) => String(n).padStart(2, '0')
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const isCmsaKey = (key) => !String(key).startsWith('c')

async function fetchText(url, tries = 3) {
  let lastErr
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(25000),
        headers: { 'user-agent': 'cmsa-schedule (unofficial parent-made schedule viewer)' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
      return await res.text()
    } catch (e) {
      lastErr = e
      await sleep(600 * (i + 1))
    }
  }
  throw lastErr
}

// ---------- parsing ----------

/** Widget loader paths on a league schedule page. */
export function parseWidgetPaths(html) {
  return [...new Set(html.match(/_neptune\/_widget\/[a-f0-9]+/g) || [])]
}

/** The seasonal_schedule id a widget loader points at, or null for any other kind of widget. */
export function parseWidgetLoader(html) {
  return html.match(/_widgets\/v1\/seasonal_schedule\/([a-f0-9]+)/)?.[1] || null
}

/** "Girls > U11 > Dev > HUITEMA" -> "Girls U11 Dev HUITEMA", the wording the old site used. */
export function divisionName(title) {
  return clean(title).split(/\s*>\s*/).filter(Boolean).join(' ')
}

/** The widget puts the club in front of every team: "MUSC MUSC Phoenix 16" -> "MUSC Phoenix 16". */
export function teamName(raw) {
  const s = clean(raw)
  const m = s.match(/^(.+?) \1(?= |$)/)
  return m ? s.slice(m[1].length + 1) : s
}

/** Divisions and their teams from a widget's front page. */
export function parseGroupings(html) {
  const $ = load(html)
  const league = clean($('.header-title').first().text())
  const groupings = []
  $('.card').each((_, card) => {
    const select = $(card).find('select').first()
    const id = (select.attr('default-href') || '').match(/\/groupings\/([a-f0-9]+)/)?.[1]
    if (!id) return
    const teams = []
    select.find('option').each((_, o) => {
      const tid = ($(o).attr('value') || '').match(/\/teams\/([a-f0-9]+)/)?.[1]
      if (tid) teams.push({ id: tid, raw: clean($(o).text()) })
    })
    groupings.push({ id, name: divisionName($(card).find('.card-title').first().text()), teams })
  })
  return { league, groupings }
}

function parseTime(s) {
  const m = clean(s).match(/(\d{1,2}):(\d{2})\s*(am|pm)/i)
  if (!m) return null
  let h = Number(m[1]) % 12
  if (m[3].toLowerCase() === 'pm') h += 12
  return `${pad(h)}:${m[2]}`
}

/** "https://www.google.com/maps/place/830%2059%20Avenue%20Southeast%2C%2CBurns...%2CCanada" -> a postal address. */
function addressFromMapLink(href) {
  const tail = (href || '').match(/\/maps\/place\/([^?#]+)/)?.[1]
  if (!tail) return null
  let parts
  try {
    parts = decodeURIComponent(tail).split(',').map(clean).filter(Boolean)
  } catch {
    return null
  }
  if (parts[parts.length - 1] === 'Canada') parts.pop()
  if (parts.length < 2) return parts[0] || null
  const postal = /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i.test(parts[parts.length - 1]) ? parts.pop() : null
  return parts.join(', ') + (postal ? ` ${postal}` : '')
}

/** One page of a division's games, plus how many pages there are. */
export function parseSchedulePage(html) {
  const $ = load(html)
  const games = []
  $('.sched-month').each((_, block) => {
    const head = clean($(block).find('.section-subheader').first().text()).match(/([A-Za-z]+)\s+(\d{4})/)
    const month = head && MONTHS[head[1].toLowerCase()]
    if (!month) return
    $(block).find('.sched-game').each((_, el) => {
      const $g = $(el)
      const code = clean($g.find('.number').first().text())
      const day = Number(clean($g.find('.date .day').first().text()))
      if (!code || !day) return
      const loc = $g.find('a.location').first()
      const surf = $g.find('a.surface').first()
      const box = $g.find('.score .box > div').map((_, d) => clean($(d).text())).get().filter((t) => /^\d+$/.test(t))
      const status = clean($g.attr('data-event-status')).toLowerCase()
      const g = {
        code,
        date: `${head[2]}-${pad(month)}-${pad(day)}`,
        time: parseTime($g.find('.score .time').first().text()),
        homeRaw: clean($g.find('.home .name').first().text()),
        awayRaw: clean($g.find('.away .name').first().text()),
        locationId: (loc.attr('href') || '').match(/\/locations\/([a-f0-9]+)/)?.[1] || null,
        locationName: clean(loc.text()) || null,
        surface: clean(surf.text()) || null,
        address: addressFromMapLink($g.find('a.map').first().attr('href')),
      }
      if (box.length === 2) g.result = `${box[0]}-${box[1]}`
      if (status && status !== 'active') g.label = status[0].toUpperCase() + status.slice(1)
      games.push(g)
    })
  })
  let pages = 1
  for (const m of html.matchAll(/schedules\?page=(\d+)/g)) pages = Math.max(pages, Number(m[1]))
  return { games, pages }
}

/** Points table from the scores on the schedule (3 for a win, 1 for a tie), in the shape the old site's table had. */
export function computeStandings(teamIds, games) {
  const rows = new Map(teamIds.map((id) => [id, { teamId: id, gp: 0, w: 0, t: 0, l: 0, pts: 0, gf: 0, ga: 0, gd: 0 }]))
  let played = 0
  for (const g of games) {
    const m = g.result?.match(/^(\d+)-(\d+)$/)
    if (!m) continue
    played++
    const sides = [[rows.get(g.homeId), Number(m[1]), Number(m[2])], [rows.get(g.awayId), Number(m[2]), Number(m[1])]]
    for (const [row, f, a] of sides) {
      if (!row) continue
      row.gp++
      row.gf += f
      row.ga += a
      row.gd += f - a
      if (f > a) { row.w++; row.pts += 3 } else if (f === a) { row.t++; row.pts += 1 } else row.l++
    }
  }
  return played ? [...rows.values()] : null
}

// ---------- fetching ----------

async function fetchGroupingGames(widgetId, groupingId) {
  const url = (n) => `${APP}/_widgets/v1/${widgetId}/groupings/${groupingId}/schedules?page=${n}`
  const first = parseSchedulePage(await fetchText(url(1)))
  const games = [...first.games]
  // A page that fails fails the whole division: half a schedule would be logged as cancelled games.
  for (let n = 2; n <= first.pages; n++) games.push(...parseSchedulePage(await fetchText(url(n))).games)
  return games
}

async function discover(previous) {
  const groups = []
  const seen = new Set()
  for (const slug of AGE_SLUGS) {
    try {
      const page = await fetchText(`${CMSA}/schedule/${slug}`)
      const widgetIds = []
      for (const p of parseWidgetPaths(page)) {
        const wid = parseWidgetLoader(await fetchText(`${CMSA}/${p}`))
        if (wid && !widgetIds.includes(wid)) widgetIds.push(wid)
      }
      if (!widgetIds.length) throw new Error('no schedule widget on page')
      const groupings = []
      for (const wid of widgetIds) {
        const { league, groupings: list } = parseGroupings(await fetchText(`${APP}/_widgets/v1/seasonal_schedule/${wid}`))
        for (const g of list) {
          if (seen.has(g.id)) continue
          seen.add(g.id)
          groupings.push({ ...g, widgetId: wid, league, ageSlug: slug })
        }
      }
      if (!groupings.length) throw new Error('schedule widget lists no divisions')
      groups.push({ slug, label: slug.toUpperCase(), groupings })
      log(`age ${slug}: ${groupings.length} divisions`)
    } catch (e) {
      const prev = previous?.ageGroups?.find((g) => g.slug === slug && g.org !== 'CUSA')
      if (prev) {
        log(`age ${slug}: page unavailable (${e.message}); reusing previous data`)
        groups.push({ slug, label: prev.label, stale: prev })
      } else {
        log(`age ${slug}: skipped (${e.message})`)
      }
    }
  }
  return groups
}

// ---------- matching to the previous run ----------

/** Pair each new thing with the old id most of its games voted for, strongest pairs first, one old id each. */
function settleVotes(votes) {
  const pairs = []
  for (const [from, tally] of votes) for (const [to, n] of tally) pairs.push([n, from, to])
  pairs.sort((a, b) => b[0] - a[0])
  const out = new Map()
  const taken = new Set()
  for (const [, from, to] of pairs) {
    if (out.has(from) || taken.has(to)) continue
    out.set(from, to)
    taken.add(to)
  }
  return out
}

function vote(votes, from, to) {
  if (!from || !to) return
  if (!votes.has(from)) votes.set(from, new Map())
  const tally = votes.get(from)
  tally.set(to, (tally.get(to) || 0) + 1)
}

/** Everything the previous run knew about one division, marked stale. */
function staleDivision(previous, id) {
  const d = previous?.divisions?.[id]
  if (!d) return null
  return {
    division: { ...d, stale: true },
    teams: d.teamIds.map((tid) => previous.teams[tid]).filter(Boolean),
    games: previous.games.filter((g) => g.divisionId === id),
  }
}

export async function scrapeCmsa({ previous, pMap }) {
  const groups = await discover(previous)
  const jobs = groups.flatMap((g) => g.groupings || [])
  log(`scraping ${jobs.length} divisions`)
  await pMap(jobs, async (job) => {
    try {
      job.games = await fetchGroupingGames(job.widgetId, job.id)
    } catch (e) {
      job.error = e.message
    }
  })

  // Game numbers repeat between leagues, so a game is the same game only within its division.
  const prevGames = (previous?.games || []).filter((g) => isCmsaKey(g.key))
  const prevByCode = new Map(prevGames.map((g) => [`${g.divisionId}|${g.code}`, g]))
  const prevDivisions = Object.values(previous?.divisions || {}).filter((d) => d.org !== 'CUSA')
  const prevVenues = Object.values(previous?.venues || {})

  // Divisions: the one with the same name last run keeps its id; any other is new.
  const divisionIdOf = new Map()
  const usedDivisionIds = new Set()
  for (const job of jobs) {
    const hit = prevDivisions.find((d) => d.name === job.name && !usedDivisionIds.has(d.id))
    divisionIdOf.set(job.id, hit ? hit.id : job.id)
    if (hit) usedDivisionIds.add(hit.id)
  }
  const prevGame = (job, g) => prevByCode.get(`${divisionIdOf.get(job.id)}|${g.code}`)

  // Teams. Game rows name teams without ids, so a name is resolved through the
  // division's own team list, then the whole league's. Friendlies name teams
  // from outside the league (or nobody yet); those get an id made from the name.
  const listed = jobs.flatMap((job) => job.teams.map((t) => ({ ...t, name: teamName(t.raw), divisionId: divisionIdOf.get(job.id) })))
  const unique = (key) => {
    const seen = new Map()
    for (const t of listed) seen.set(t[key], seen.has(t[key]) ? null : t.id)
    return seen
  }
  const byRaw = unique('raw')
  const byName = unique('name')
  const widgetTeamId = (job, raw) => {
    if (!raw) return null
    return job.teams.find((t) => t.raw === raw)?.id || byRaw.get(raw) || byName.get(teamName(raw)) || `n-${slugify(raw)}`
  }
  for (const job of jobs) {
    for (const g of job.games || []) {
      g.homeWid = widgetTeamId(job, g.homeRaw)
      g.awayWid = widgetTeamId(job, g.awayRaw)
    }
  }

  // A team keeps the id it had last run. Same name first: a team that moved to
  // another division is still that team. Failing that, the team that used to
  // play its games, but only within the same club, so a renamed team carries
  // on while a team that took over another's fixtures does not inherit its id.
  const prevTeams = Object.values(previous?.teams || {}).filter((t) => t.org !== 'CUSA')
  const teamIdOf = new Map()
  const takenTeamIds = new Set()
  const claim = (wid, id) => {
    teamIdOf.set(wid, id)
    takenTeamIds.add(id)
  }
  for (const t of listed) {
    if (teamIdOf.has(t.id)) continue
    const named = prevTeams.filter((p) => p.name === t.name && !takenTeamIds.has(p.id))
    const regular = named.filter((p) => !p.guest)
    const hit = regular.find((p) => p.divisionId === t.divisionId) || (regular.length === 1 ? regular[0] : null) || (named.length === 1 ? named[0] : null)
    if (hit) claim(t.id, hit.id)
  }
  const club = (name) => clean(name).split(' ')[0].toLowerCase()
  const nameOf = new Map(listed.map((t) => [t.id, t.name]))
  const teamVotes = new Map()
  for (const job of jobs) {
    for (const g of job.games || []) {
      const p = prevGame(job, g)
      if (!p) continue
      for (const [wid, oldId] of [[g.homeWid, p.homeId], [g.awayWid, p.awayId]]) {
        const old = previous.teams[oldId]
        if (!wid || !old || teamIdOf.has(wid) || takenTeamIds.has(oldId) || !nameOf.has(wid)) continue
        if (club(nameOf.get(wid)) === club(old.name)) vote(teamVotes, wid, oldId)
      }
    }
  }
  for (const [wid, oldId] of settleVotes(teamVotes)) claim(wid, oldId)
  const teamId = (wid) => (wid ? teamIdOf.get(wid) || wid : null)

  // Venues: by name, so the notes and short names collected for a venue stay with it.
  const venueIdOf = (g) => prevVenues.find((v) => v.name === g.locationName)?.id || g.locationId

  const ageGroups = []
  const divisions = {}
  const teams = {}
  const venues = {}
  const games = []
  const usedKeys = new Set()
  let failed = 0

  const addStale = (id, why) => {
    const prev = staleDivision(previous, id)
    if (!prev) return false
    divisions[id] = prev.division
    for (const t of prev.teams) teams[t.id] = t
    for (const g of prev.games) {
      games.push(g)
      usedKeys.add(g.key)
      for (const tid of [g.homeId, g.awayId]) if (tid && !teams[tid] && previous.teams[tid]) teams[tid] = previous.teams[tid]
      if (g.venueId && previous.venues?.[g.venueId]) venues[g.venueId] = previous.venues[g.venueId]
    }
    if (why) log(`division ${prev.division.name}: FAILED ${why}; kept previous data`)
    return true
  }

  for (const group of groups) {
    if (group.stale) {
      const ids = group.stale.divisionIds.filter((id) => addStale(id))
      ageGroups.push({ ...group.stale, divisionIds: ids, org: 'CMSA' })
      continue
    }
    const divisionIds = []
    for (const job of group.groupings) {
      const id = divisionIdOf.get(job.id)
      if (job.error) {
        failed++
        if (addStale(id, job.error)) divisionIds.push(id)
        else log(`division ${job.name}: FAILED ${job.error}`)
        continue
      }
      divisionIds.push(id)
      const teamIds = []
      for (const t of job.teams) {
        const tid = teamId(t.id)
        teamIds.push(tid)
        teams[tid] = { id: tid, name: teamName(t.raw), tag: previous?.teams?.[tid]?.tag ?? null, divisionId: id }
      }
      const mine = []
      for (const g of job.games) {
        let key = prevGame(job, g)?.key || `g${job.id}-${g.code}`
        while (usedKeys.has(key)) key += 'x'
        usedKeys.add(key)
        const venueId = g.locationName ? venueIdOf(g) : null
        if (venueId && !venues[venueId]) {
          venues[venueId] = previous?.venues?.[venueId] || {
            id: venueId,
            name: g.locationName,
            address: g.address,
            notes: [],
            mapsUrl: g.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(g.locationName + ', ' + g.address)}` : null,
          }
        }
        const game = {
          key,
          code: g.code,
          divisionId: id,
          date: g.date,
          time: g.time,
          homeId: teamId(g.homeWid),
          awayId: teamId(g.awayWid),
          venueId,
          field: [g.locationName, g.surface].filter(Boolean).join(' ') || null,
        }
        if (g.result) game.result = g.result
        if (g.label) game.label = g.label
        game.names = {}
        if (game.homeId) game.names[game.homeId] = g.homeRaw
        if (game.awayId) game.names[game.awayId] = g.awayRaw
        mine.push(game)
      }
      divisions[id] = { id, name: job.name, league: job.league, ageSlug: job.ageSlug, teamIds, standings: computeStandings(teamIds, mine), stale: false, org: 'CMSA' }
      games.push(...mine)
      log(`${job.ageSlug} ${job.name}: ${teamIds.length} teams, ${mine.length} games`)
    }
    ageGroups.push({ slug: group.slug, label: group.label, divisionIds, org: 'CMSA' })
  }

  // Teams that only appear in someone else's division (crossover games).
  for (const g of games) {
    for (const tid of [g.homeId, g.awayId]) {
      if (tid && !teams[tid]) {
        teams[tid] = previous?.teams?.[tid] || { id: tid, name: g.names?.[tid] ? teamName(g.names[tid]) : `Team ${tid}`, tag: null, divisionId: g.divisionId, guest: true }
      }
    }
    delete g.names
  }

  if (failed === jobs.length) throw new Error(jobs.length ? 'every division failed to load' : 'no schedule page could be read')
  return { ageGroups, divisions, teams, games, venues }
}
