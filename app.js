/* ============================================================
   Fistball Live — 2026 U18 WC & Women's EFA Championship
   Reads results live from the public Google Sheet (gviz CSV)
   and computes standings client-side.
   ============================================================ */

const CONFIG = {
  // The published/shared Google Sheet that holds the results.
  sheetId: "1IWuv2zOZtIJDZCFnItp_z8p546azRGlD8I052jVe8Mk",
  gid: "0",                 // tab that holds the schedule + scores
  refreshMs: 60000,         // auto-refresh interval
};

// gviz CSV endpoint — works for any sheet shared as "anyone with the link can view".
const DATA_URL = `https://docs.google.com/spreadsheets/d/${CONFIG.sheetId}/gviz/tq?tqx=out:csv&gid=${CONFIG.gid}&_=`;
// The Config tab is read by NAME, so the same app works for any event's sheet.
// It drives both the scoring rules AND the disciplinary "Cautions DB" section.
const CONFIG_URL = `https://docs.google.com/spreadsheets/d/${CONFIG.sheetId}/gviz/tq?tqx=out:csv&sheet=Config&_=`;

// Rounds that form a round-robin group stage (used for the Bracket exclusion).
const GROUP_ROUNDS = ["Qualification round", "WEC - Vorrunde"];
// Rounds that get a computed standings table. Includes the P 7-9 placement
// round-robin, which still stays listed in the Bracket.
const TABLE_ROUNDS = [...GROUP_ROUNDS, "Placement 7-9"];
const STATUS_VALUES = ["Not Started", "Starting", "In progress", "Finished"];

// Scoring & tie-break rules — defaults follow the official IFA rule (art. 11):
// win 2 / draw 1 / loss 0, then head-to-head set diff/quotient/point diff,
// then the same across all group matches. Overridden by the sheet's Config tab.
const DEFAULT_TIEBREAKERS = [
  "H2H_SET_DIFF", "H2H_SET_RATIO", "H2H_POINT_DIFF",
  "SET_DIFF", "SET_RATIO", "POINT_DIFF",
];
const DEFAULT_RULES = { pointTable: [], drawPoints: 1, tiebreakers: DEFAULT_TIEBREAKERS.slice() };
const rules = () => state.rules || DEFAULT_RULES;
// Classification rules published by Arena on the event's public doc (PAFA / IFA /
// custom point table). Returns null when the event defines none.
function rulesFromEventInfo() {
  const b = state.eventInfo;
  if (!b || !Array.isArray(b.pointTable) || !b.pointTable.length) return null;
  return {
    pointTable: b.pointTable.map((r) => ({ bestOf: num(r.bestOf), winSets: num(r.winSets), loseSets: num(r.loseSets), winPts: num(r.winPts), losePts: num(r.losePts) })),
    drawPoints: Number.isFinite(b.drawPoints) ? b.drawPoints : 1,
    tiebreakers: (state.rules && state.rules.tiebreakers) || DEFAULT_TIEBREAKERS.slice(),
  };
}

// Category chips are grouped into two rows (Women, then Men) and ordered
// within each row following this list (the order used in the sheet).
const CATEGORY_ORDER = [
  // Women
  "WEC", "U18 W Gold", "U18 W Silver", "U18 Women", "P 7-9 Women",
  // Men
  "U18 M Gold", "U18 M Silver", "U18 Men", "P 7-9 Men",
];
function genderOf(cat) {
  if (cat === "WEC" || /\b(w|women)\b/i.test(cat)) return "women";
  if (/\b(m|men)\b/i.test(cat)) return "men";
  return "other";
}
function orderIndex(cat) {
  const i = CATEGORY_ORDER.indexOf(cat);
  return i === -1 ? 999 : i;
}

// Map of country -> flag emoji (best effort; falls back to none).
const FLAGS = {
  "Austria": "🇦🇹", "Brazil": "🇧🇷", "Brasil": "🇧🇷", "Germany": "🇩🇪", "Switzerland": "🇨🇭",
  "Chile": "🇨🇱", "India": "🇮🇳", "Namibia": "🇳🇦", "Kenya": "🇰🇪",
  "New Zealand": "🇳🇿", "Italy": "🇮🇹", "Czech Republic": "🇨🇿", "Denmark": "🇩🇰",
  "Serbia": "🇷🇸",
  // South America
  "Argentina": "🇦🇷", "Uruguay": "🇺🇾", "Uruguai": "🇺🇾", "Paraguay": "🇵🇾", "Paraguai": "🇵🇾",
  "Colombia": "🇨🇴", "Colômbia": "🇨🇴", "Peru": "🇵🇪", "Perú": "🇵🇪", "Bolivia": "🇧🇴", "Bolívia": "🇧🇴",
  "Ecuador": "🇪🇨", "Equador": "🇪🇨", "Venezuela": "🇻🇪",
  // North & Central America
  "USA": "🇺🇸", "U.S.A.": "🇺🇸", "United States": "🇺🇸", "United States of America": "🇺🇸", "Estados Unidos": "🇺🇸", "EUA": "🇺🇸",
  "Canada": "🇨🇦", "Canadá": "🇨🇦", "Mexico": "🇲🇽", "México": "🇲🇽", "Panama": "🇵🇦", "Panamá": "🇵🇦",
};

const state = {
  matches: [],
  sheetMatches: [],   // parsed from the Google Sheet
  fsResults: {},       // live scoreboard from Firestore (Fistball Arena), keyed by nr
  categories: [],
  activeCategory: localStorage.getItem("fb_category") || null,
  activeView: localStorage.getItem("fb_view") || "standings",
  matchFilter: "all",
  scheduleQuery: "",
  weather: {},
  crossMode: localStorage.getItem("fb_cross") || "sets",
  rules: null,
  cautions: [],
  teamKits: {},        // { ["team · category"]: [{colors:[hex…]}, {colors:[hex…]}] } from Arena
  uniformQuery: "",
  lastUpdated: null,
};

/* ---------------------- CSV parsing ---------------------- */

function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c === "\r") { /* ignore */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/* ---------------------- Match model ---------------------- */

const num = (v) => {
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? n : 0;
};

// Strip the trailing " - <Category>" suffix from a team name.
function cleanTeam(name, category) {
  if (!name) return name;
  let n = name.trim();
  if (category && n.endsWith(" - " + category)) {
    n = n.slice(0, -(" - " + category).length);
  } else {
    // fall back: drop suffix after last " - " if it looks like a category tag
    const m = n.match(/^(.*?) - (U18 .*|WEC)$/);
    if (m) n = m[1];
  }
  return n.trim();
}

// A team is a real entrant (not a bracket placeholder). Placeholders are seed
// labels like "1st Group A", "Winner SF1", "Loser SF2", "Gold 3rd", "5th Silver".
// We match those patterns specifically — a bare digit is NOT enough, because real
// club teams legitimately carry numbers (e.g. "SSV Bozen 2", "Faustball Widnau 1").
function isPlaceholderTeam(name) {
  const n = String(name || "").trim();
  if (!n) return true;
  return /(winner|loser)/i.test(n)          // Winner/Loser SF1, QF3…
      || /\b\d+(st|nd|rd|th)\b/i.test(n)     // ordinals: 1st/2nd/3rd/5th (Group A, Silver…)
      || /\b(sf|qf)\s*\d/i.test(n);          // bare SF1 / QF2 round codes
}
function isRealTeam(name) {
  return !!String(name || "").trim() && !isPlaceholderTeam(name);
}

function flagFor(team) {
  return FLAGS[team] || "";
}

// Build a match object from one CSV data row.
function rowToMatch(r) {
  const nr = num(r[2]);
  const teamA = (r[4] || "").trim();
  const teamB = (r[5] || "").trim();
  const category = (r[7] || "").trim();
  if (!nr || !teamA || !teamB || !category) return null;

  const setsA = num(r[9]);
  const setsB = num(r[11]);

  // Status: find a cell matching a known status value.
  let status = "Not Started";
  for (const cell of r) {
    const t = (cell || "").trim();
    if (STATUS_VALUES.includes(t)) { status = t; break; }
  }

  // Total points: located around the "|" separator token.
  let pointsA = 0, pointsB = 0;
  const pipeIdx = r.findIndex((c) => (c || "").trim() === "|");
  if (pipeIdx > 0) { pointsA = num(r[pipeIdx - 1]); pointsB = num(r[pipeIdx + 1]); }

  // Per-set scores: triplets (a, "x", b) sitting between Total Sets (col 11) and the "|".
  const sets = [];
  const setEnd = pipeIdx > 13 ? pipeIdx : r.length;
  for (let i = 12; i + 2 < setEnd; i += 3) {
    if ((r[i + 1] || "").trim() !== "x") break;
    const a = num(r[i]), b = num(r[i + 2]);
    if (a === 0 && b === 0) continue;
    sets.push([a, b]);
  }

  return {
    day: (r[0] || "").trim(),
    time: (r[1] || "").trim(),
    nr,
    court: (r[3] || "").trim(),
    teamARaw: teamA,
    teamBRaw: teamB,
    teamA: cleanTeam(teamA, category),
    teamB: cleanTeam(teamB, category),
    round: (r[6] || "").trim(),
    category,
    bestOf: num(r[8]),
    setsA, setsB,
    pointsA, pointsB,
    sets,
    status,
  };
}

function statusClass(s) {
  return s.toLowerCase().replace(/[^a-z]/g, "");
}
function isFinished(m) { return m.status === "Finished"; }
function isLive(m) { return m.status === "In progress" || m.status === "Starting"; }

/* ---------------------- Standings ---------------------- */

// Tournament points a team earns from one finished match, via the Point Table.
function matchPointsFor(m, mySets, oppSets) {
  if (mySets === oppSets) return rules().drawPoints;          // draw
  const win = mySets > oppSets;
  const winSets = Math.max(mySets, oppSets), loseSets = Math.min(mySets, oppSets);
  const row = rules().pointTable.find(
    (t) => t.bestOf === m.bestOf && t.winSets === winSets && t.loseSets === loseSets);
  if (row) return win ? row.winPts : row.losePts;
  return win ? 2 : 0;                                          // fallback if table has no row
}

// Per-team set/ball-point stats over the given matches. A team's stats count
// every match it appears in (the caller pre-filters to head-to-head matches
// when a criterion is head-to-head only).
function aggregate(teams, matches) {
  const s = new Map(teams.map((t) => [t, { sw: 0, sl: 0, pf: 0, pa: 0, wins: 0 }]));
  for (const m of matches) {
    if (s.has(m.teamA)) {
      const a = s.get(m.teamA);
      a.sw += m.setsA; a.sl += m.setsB; a.pf += m.pointsA; a.pa += m.pointsB;
      if (m.setsA > m.setsB) a.wins++;
    }
    if (s.has(m.teamB)) {
      const b = s.get(m.teamB);
      b.sw += m.setsB; b.sl += m.setsA; b.pf += m.pointsB; b.pa += m.pointsA;
      if (m.setsB > m.setsA) b.wins++;
    }
  }
  return s;
}

// Per-team value of one tie-break criterion (higher = better).
function criterionValues(key, teams, games) {
  const h2h = key.startsWith("H2H_");
  const matches = h2h
    ? games.filter((m) => teams.includes(m.teamA) && teams.includes(m.teamB))
    : games;
  const s = aggregate(teams, matches);
  const ratio = (a, b) => (b > 0 ? a / b : a > 0 ? Infinity : 0);
  const out = new Map();
  for (const t of teams) {
    const st = s.get(t);
    let v = 0;
    switch (key) {
      case "H2H_SET_DIFF": case "SET_DIFF": v = st.sw - st.sl; break;
      case "H2H_SET_RATIO": case "SET_RATIO": v = ratio(st.sw, st.sl); break;
      case "H2H_POINT_DIFF": case "POINT_DIFF": v = st.pf - st.pa; break;
      case "H2H_POINT_RATIO": case "POINT_RATIO": v = ratio(st.pf, st.pa); break;
      case "WINS": v = st.wins; break;
    }
    out.set(t, v);
  }
  return out;
}

// Order teams tied on points using the criteria chain. Head-to-head criteria
// are recomputed among whatever subset is still tied: when a criterion splits
// the group, each subgroup restarts the chain (so "between the teams concerned"
// always means the current subset). Terminates — subgroups strictly shrink.
function breakTies(teams, chain, games) {
  if (teams.length <= 1) return teams.slice();
  for (const key of chain) {
    const vals = criterionValues(key, teams, games);
    const distinct = new Set([...vals.values()]);
    if (distinct.size === 1) continue;                        // doesn't separate
    const sorted = [...teams].sort((a, b) => vals.get(b) - vals.get(a) || a.localeCompare(b));
    const out = [];
    for (let i = 0; i < sorted.length;) {
      let j = i + 1;
      while (j < sorted.length && vals.get(sorted[j]) === vals.get(sorted[i])) j++;
      const cluster = sorted.slice(i, j);
      out.push(...(cluster.length > 1 ? breakTies(cluster, chain, games) : cluster));
      i = j;
    }
    return out;
  }
  return [...teams].sort((a, b) => a.localeCompare(b));        // fully tied → lots (stable)
}

// Distinct non-empty group labels (A/B/…) within a category's group stage.
// Present when a schedule was generated with multiple groups; absent (empty)
// for sheet-imported events, which keep a single category-wide table.
function groupsInCategory(category) {
  const set = new Set();
  for (const m of state.matches) {
    if (m.category === category && TABLE_ROUNDS.includes(m.round) && (m.group || "").trim())
      set.add(m.group.trim());
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function computeStandings(category, group = null) {
  const inGroup = (m) => !group || (m.group || "").trim() === group;
  const allGames = state.matches.filter(
    (m) => m.category === category && inGroup(m) &&
      TABLE_ROUNDS.includes(m.round) &&
      isRealTeam(m.teamA) && isRealTeam(m.teamB)
  );
  if (!allGames.length) return null;
  const games = allGames.filter(isFinished);

  const tbl = new Map();
  const ensure = (name) => {
    if (!tbl.has(name)) tbl.set(name, {
      team: name, played: 0, wins: 0, draws: 0, losses: 0,
      setsWon: 0, setsLost: 0, pointsFor: 0, pointsAgainst: 0, pts: 0,
    });
    return tbl.get(name);
  };
  for (const g of allGames) { ensure(g.teamA); ensure(g.teamB); }

  for (const g of games) {
    const a = ensure(g.teamA), b = ensure(g.teamB);
    a.played++; b.played++;
    a.setsWon += g.setsA; a.setsLost += g.setsB;
    b.setsWon += g.setsB; b.setsLost += g.setsA;
    a.pointsFor += g.pointsA; a.pointsAgainst += g.pointsB;
    b.pointsFor += g.pointsB; b.pointsAgainst += g.pointsA;
    a.pts += matchPointsFor(g, g.setsA, g.setsB);
    b.pts += matchPointsFor(g, g.setsB, g.setsA);
    if (g.setsA > g.setsB) { a.wins++; b.losses++; }
    else if (g.setsB > g.setsA) { b.wins++; a.losses++; }
    else { a.draws++; b.draws++; }
  }

  // Primary order by points; equal-points clusters resolved by the chain.
  const byName = new Map([...tbl.values()].map((r) => [r.team, r]));
  const order = [...tbl.values()].sort((x, y) => y.pts - x.pts || x.team.localeCompare(y.team));
  const result = [];
  for (let i = 0; i < order.length;) {
    let j = i + 1;
    while (j < order.length && order[j].pts === order[i].pts) j++;
    const cluster = order.slice(i, j).map((r) => r.team);
    const ranked = cluster.length > 1 ? breakTies(cluster, rules().tiebreakers, games) : cluster;
    for (const name of ranked) result.push(byName.get(name));
    i = j;
  }
  return result;
}

/* ---------------------- Rendering ---------------------- */

const $ = (id) => document.getElementById(id);
const { tRound, tSlot, tStatus } = window.I18N;
const loc = () => window.I18N.locale();

function renderCategories() {
  const wrap = $("categoryPills");
  wrap.innerHTML = "";
  const groups = ["women", "men", "other"]
    .map((g) => [g, state.categories.filter((c) => genderOf(c) === g)]);
  for (const [g, cats] of groups) {
    if (!cats.length) continue;
    const row = document.createElement("div");
    row.className = "cat-row";
    const pills = document.createElement("div");
    pills.className = "cat-row-pills";
    for (const cat of cats) {
      const b = document.createElement("button");
      b.className = `pill pill--${g}` + (cat === state.activeCategory ? " is-active" : "");
      b.textContent = cat;
      b.onclick = () => { setCategory(cat); };
      pills.appendChild(b);
    }
    row.appendChild(pills);
    wrap.appendChild(row);
  }
}

// One standings table (+ its head-to-head grid) for a category, optionally
// scoped to a single group. `title` is the heading suffix (e.g. "Group A").
function standingsBlock(category, group, title) {
  const rows = computeStandings(category, group);
  if (!rows) return "";
  const anyPlayed = rows.some((r) => r.played > 0);
  const showDraws = rows.some((r) => r.draws > 0);
  const isPlacement = /7-9|7–9/.test(category);
  const qualifyCount = isPlacement ? 0 : Math.min(2, rows.length); // highlight top 2 (not for placement)

  let html = `<p class="section-title">${esc(category)} · ${esc(title)}</p>`;
  html += `<div class="table-wrap"><table class="standings">
    <thead><tr>
      <th>#</th><th class="team">${t("Team")}</th><th>${t("M")}</th><th>${t("W")}</th>${showDraws ? `<th>${t("D")}</th>` : ""}<th>${t("L")}</th>
      <th>${t("Sets")}</th><th>±</th><th>${t("Pts")}</th>
    </tr></thead><tbody>`;
  rows.forEach((r, i) => {
    const setDiff = r.setsWon - r.setsLost;
    const qualified = i < qualifyCount;
    html += `<tr class="${qualified ? "qualified" : ""}">
      <td><span class="pos">${i + 1}</span></td>
      <td class="team"><span class="team-name"><span class="flag">${flagFor(r.team)}</span>${esc(r.team)}</span></td>
      <td>${r.played}</td>
      <td>${r.wins}</td>
      ${showDraws ? `<td>${r.draws}</td>` : ""}
      <td>${r.losses}</td>
      <td class="dim">${r.setsWon}-${r.setsLost}</td>
      <td class="${setDiff > 0 ? "" : "dim"}">${setDiff > 0 ? "+" : ""}${setDiff}</td>
      <td class="pts-col">${r.pts}</td>
    </tr>`;
  });
  html += `</tbody></table></div>`;
  if (!anyPlayed) {
    html += `<div class="empty">${t("No matches completed yet — standings will fill in as results come in.")}</div>`;
  }
  html += renderCrossTable(category, group);
  return html;
}

function renderStandings() {
  const host = $("standings");
  const category = state.activeCategory;
  const isPlacement = /7-9|7–9/.test(category);
  const named = groupsInCategory(category); // ["A","B",…] when multi-group
  let html = "";

  if (named.length) {
    html = named.map((g) => standingsBlock(category, g, t("Group {g}", { g }))).join("");
  } else {
    html = standingsBlock(category, null, t(isPlacement ? "Places 7–9 ranking" : "Group standings"));
  }

  if (!html) {
    const ko = knockoutMatches(category).length > 0;
    html = ko
      ? `<div class="empty">${t("This category is a knock-out stage — no group table.<br>See the <b>Bracket</b> tab.")}</div>`
      : `<div class="empty">${t("No data for this category yet — check the <b>Matches</b> tab.")}</div>`;
  }

  host.innerHTML = html;

  host.querySelectorAll(".cross-toggle .chip").forEach((b) => {
    b.onclick = () => {
      state.crossMode = b.dataset.mode;
      localStorage.setItem("fb_cross", b.dataset.mode);
      renderStandings();
    };
  });
}

// Short codes for the cross-table column headers.
const CODES = {
  Austria: "AUT", Brazil: "BRA", Germany: "GER", Switzerland: "SUI", Chile: "CHI",
  India: "IND", Namibia: "NAM", Kenya: "KEN", "New Zealand": "NZL", Italy: "ITA",
  "Czech Republic": "CZE", Denmark: "DEN", Serbia: "SRB",
};
const codeFor = (t) => CODES[t] || t.slice(0, 3).toUpperCase();

function groupTeams(category, group = null) {
  const inGroup = (m) => !group || (m.group || "").trim() === group;
  const set = new Set();
  for (const m of state.matches) {
    if (m.category === category && inGroup(m) && TABLE_ROUNDS.includes(m.round) &&
        isRealTeam(m.teamA) && isRealTeam(m.teamB)) {
      set.add(m.teamA); set.add(m.teamB);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// The head-to-head match between two teams in a category's group stage.
function headToHead(category, t1, t2) {
  return state.matches.find((m) =>
    m.category === category && TABLE_ROUNDS.includes(m.round) &&
    ((m.teamA === t1 && m.teamB === t2) || (m.teamA === t2 && m.teamB === t1)));
}

// The cross / head-to-head grid (mirrors the spreadsheet's results matrix).
function renderCrossTable(category, group = null) {
  const teams = groupTeams(category, group);
  if (teams.length < 2) return "";
  const mode = state.crossMode === "points" ? "points" : "sets";

  let html = `<div class="cross-bar">
      <p class="section-title">${t("Head-to-head")} · ${t(mode === "points" ? "points" : "sets")}</p>
      <div class="cross-toggle">
        <button class="chip ${mode === "sets" ? "is-active" : ""}" data-mode="sets">${t("Sets")}</button>
        <button class="chip ${mode === "points" ? "is-active" : ""}" data-mode="points">${t("Points")}</button>
      </div>
    </div>`;

  html += `<div class="cross-wrap"><table class="cross"><thead><tr><th class="corner"></th>`;
  for (const c of teams) {
    html += `<th title="${esc(c)}"><span class="flag">${flagFor(c)}</span><br>${codeFor(c)}</th>`;
  }
  html += `</tr></thead><tbody>`;

  for (const r of teams) {
    html += `<tr><th class="rowhead" title="${esc(r)}"><span class="flag">${flagFor(r)}</span>${esc(r)}</th>`;
    for (const c of teams) {
      if (r === c) { html += `<td class="self"></td>`; continue; }
      const m = headToHead(category, r, c);
      let cls = "np", txt = "–", dot = "";
      if (m) {
        const rowIsA = m.teamA === r;
        const rs = rowIsA ? m.setsA : m.setsB;
        const os = rowIsA ? m.setsB : m.setsA;
        const rp = rowIsA ? m.pointsA : m.pointsB;
        const op = rowIsA ? m.pointsB : m.pointsA;
        if (isFinished(m) || rs + os > 0) {
          txt = mode === "points" ? `${rp}:${op}` : `${rs}:${os}`;
          if (!isFinished(m)) {
            // game still in progress — show as live, not a final win/loss
            cls = "live";
            dot = `<span class="cell-dot" title="${t("Live")}"></span>`;
          } else {
            cls = rs > os ? "win" : os > rs ? "loss" : "np";
          }
        }
      }
      html += `<td class="${cls}">${txt}${dot}</td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody></table></div>`;
  return html;
}

/* ---------------------- Knockout / bracket ---------------------- */

function knockoutMatches(category) {
  return state.matches.filter((m) =>
    m.category === category && !GROUP_ROUNDS.includes(m.round));
}

// Classify a knockout round into a tree stage (medal path) or a list stage.
function knockoutStage(round) {
  const r = round.toLowerCase();
  // President's Cup (places 9-16) and the 5th-place qualifier are separate
  // lists, never part of the medal tree (even "Quarterfinals President's Cup").
  if (r.includes("president")) {
    if (/quarter|quater/.test(r)) return { group: "list", title: `President's Cup · ${t("Quarterfinals")}`, order: 3.085 };
    const pc = r.match(/(\d+)\s*[-–]\s*(\d+)/);
    return { group: "list", title: pc ? `President's Cup ${pc[1]}–${pc[2]}` : "President's Cup", order: pc ? 3 + Number(pc[1]) / 100 : 3.085 };
  }
  if (/qualifikation\s*p\s*\d/.test(r)) return { group: "list", title: round.replace(/\s*\(\d+\)\s*$/, ""), order: 3.045 };
  if (r.includes("4tr final") || r.includes("quarter")) return { group: "tree", key: "qf", title: t("Quarterfinals") };
  if (r.includes("semi") || r.includes("halbfinale")) return { group: "tree", key: "sf", title: t("Semifinals") };
  if (r.includes("bronze")) return { group: "tree", key: "bronze", title: t("Bronze") };
  if (r.includes("gold medal") || r.includes("gold medal match")) return { group: "tree", key: "final", title: t("Final") };
  if (r.includes("hoffnung")) return { group: "list", title: t("Repechage"), order: 1 };
  if (r.includes("intermediate") || r.includes("zwischenrunde")) return { group: "list", title: t("Intermediate round"), order: 2 };
  if (r.includes("round of 16") || r.includes("achtelfinal")) return { group: "list", title: t("Round of 16"), order: 2.5 };
  // Placement ranges: derive the label from the actual round (e.g. "Placement
  // 7-8" → "Places 7–8", "7-9" → "Places 7–9") instead of assuming 7–9.
  const range = r.match(/(?:placement|places?|p)\s*(\d+)\s*[-–]\s*(\d+)/);
  if (range) return { group: "list", title: t("Places {a}–{b}", { a: range[1], b: range[2] }), order: 3 + Number(range[1]) / 100 };
  const single = r.match(/placement\s*(\d+)\b/);
  if (single) return { group: "list", title: t("Place {n}", { n: single[1] }), order: 3 + Number(single[1]) / 100 };
  return { group: "list", title: tRound(round), order: 5 };
}

// Compact bracket node (keeps the sheet's slot labels, e.g. "Winner SF1").
function bracketNode(m) {
  if (!m) return `<div class="bmatch empty">—</div>`;
  const played = isFinished(m) || m.setsA + m.setsB > 0;
  const aWin = isFinished(m) && m.setsA > m.setsB;
  const bWin = isFinished(m) && m.setsB > m.setsA;
  const live = isLive(m);
  const side = (name, sets, pts, win) =>
    `<div class="bteam ${win ? "win" : ""}">
       <span class="bn">${esc(tSlot(name))}</span>
       <span class="bsc"><span class="bs">${played ? sets : ""}</span><span class="bp">${played ? pts : ""}</span></span>
     </div>`;
  const tag = [tRound(m.round), m.nr ? "#" + m.nr : ""].filter(Boolean).join(" · ");
  return `<div class="bmatch ${live ? "live" : ""}">
      ${tag ? `<div class="btag">${esc(tag)}</div>` : ""}
      ${side(m.teamA, m.setsA, m.pointsA, aWin)}
      ${side(m.teamB, m.setsB, m.pointsB, bWin)}
    </div>`;
}

function renderKnockout(category) {
  const ms = knockoutMatches(category);
  if (!ms.length) return "";

  const tree = { qf: [], sf: [], bronze: [], final: [] };
  const lists = new Map();
  for (const m of ms) {
    const st = knockoutStage(m.round);
    if (st.group === "tree") tree[st.key].push(m);
    else {
      if (!lists.has(st.title)) lists.set(st.title, { order: st.order, items: [] });
      lists.get(st.title).items.push(m);
    }
  }

  // Rounds before the quarterfinals (order < 3: repechage, intermediate round,
  // round of 16) are listed above the medal tree; placements below it.
  const ordered = [...lists.entries()].sort((a, b) => (a[1].order || 9) - (b[1].order || 9));
  const listHtml = (entries) => entries.map(([title, obj]) =>
    `<p class="section-title sub">${esc(title)}</p>` + obj.items.map(matchCard).join("")).join("");
  let html = listHtml(ordered.filter(([, o]) => (o.order || 9) < 3));

  // "Flat" bracket: each semifinal is fed by at most one quarterfinal winner
  // (the rest are seed byes), so QF→SF are straight 1:1 lines, not merged pairs.
  const flat = tree.qf.length > 0 && tree.qf.length <= tree.sf.length;
  // Align the QF column with the SF each one feeds (by the "Winner <QF round>"
  // label), padding with null where a semifinal is a seed bye.
  let qfCol = tree.qf;
  if (flat) {
    const mapped = tree.sf.map((sf) => {
      const names = [sf.teamA, sf.teamB].map((x) => String(x || "").toLowerCase());
      return tree.qf.find((qf) => { const rd = String(qf.round || "").toLowerCase(); return rd && names.some((nm) => nm.includes("winner") && nm.includes(rd)); }) || null;
    });
    if (mapped.some(Boolean)) qfCol = mapped;
  } else if (tree.qf.length && tree.sf.length) {
    // Pairs: order the QFs by the semifinal each feeds (e.g. SF1 = QF1 × QF3,
    // SF2 = QF2 × QF4), so the connector lines join the right games.
    const feeds = (label, qf) => {
      const nm = String(label || "").trim().toLowerCase();
      const rd = String(qf.round || "").trim().toLowerCase();
      if (rd && /^(winner|loser)\s+/.test(nm) && nm.replace(/^(winner|loser)\s+(of\s+)?/, "") === rd) return true;
      // Already resolved: the semifinal shows the team that came from this QF.
      return !!nm && !/^(winner|loser)\b/.test(nm) && [qf.teamA, qf.teamB].some((t) => String(t || "").trim().toLowerCase() === nm);
    };
    const ordered = [];
    for (const sf of tree.sf) {
      for (const lab of [sf.teamA, sf.teamB]) {
        const qf = tree.qf.find((q) => !ordered.includes(q) && feeds(lab, q));
        if (qf) ordered.push(qf);
      }
    }
    if (ordered.length === tree.qf.length) qfCol = ordered;
  }

  // Medal-path tree
  const cols = [];
  if (tree.qf.length) cols.push([t("Quarterfinals"), qfCol]);
  if (tree.sf.length) cols.push([t("Semifinals"), tree.sf]);
  if (tree.final.length || tree.bronze.length) cols.push([t("Final"), tree.final, tree.bronze]);
  if (cols.length) {
    html += `<div class="bracket ${flat ? "bracket--flat" : ""}">`;
    for (const [title, items, bronze] of cols) {
      if (bronze !== undefined) {
        // Final column: final centred (level with the SF midpoint), bronze just below.
        // An invisible clone of the bronze block above the final keeps it symmetric
        // (so the final stays centred) while everything stays in normal flow — no overflow.
        const goldLabel = `<div class="bround-title gold-title">${t("Gold")}</div>`;
        const bronzeInner = bronze.length
          ? `<div class="bround-title bronze-title">${t("Bronze")}</div>${bronze.map(bracketNode).join("")}`
          : "";
        // Stack is symmetric about the final match so it stays centred:
        // [invisible bronze][Gold + final][Bronze + bronze][invisible Gold]
        html += `<div class="bround"><div class="bround-title">${title}</div>
          <div class="bround-cards bround-cards--final">
            ${bronzeInner ? `<div class="bronze-block bronze-spacer" aria-hidden="true">${bronzeInner}</div>` : ""}
            <div class="gold-block">${goldLabel}${items.map(bracketNode).join("")}</div>
            ${bronzeInner ? `<div class="bronze-block">${bronzeInner}</div>` : ""}
            ${bronzeInner ? `<div class="gold-spacer" aria-hidden="true">${goldLabel}</div>` : ""}
          </div></div>`;
      } else {
        html += `<div class="bround"><div class="bround-title">${title}</div>
          <div class="bround-cards">${items.map((m) => m ? `<div class="bslot">${bracketNode(m)}</div>` : `<div class="bslot bslot--pad" aria-hidden="true"></div>`).join("")}</div></div>`;
      }
    }
    html += `</div>`;
  }

  // Placement / other rounds as cards
  html += listHtml(ordered.filter(([, o]) => (o.order || 9) >= 3));
  return html;
}

function renderMatchFilter() {
  const host = $("matchFilter");
  const filters = [
    ["all", t("All")], ["live", t("Live")], ["finished", t("Finished")], ["upcoming", t("Upcoming")],
  ];
  host.innerHTML = filters.map(([k, label]) =>
    `<button class="chip ${state.matchFilter === k ? "is-active" : ""}" data-f="${k}">${label}</button>`
  ).join("");
  host.querySelectorAll(".chip").forEach((c) => {
    c.onclick = () => { state.matchFilter = c.dataset.f; renderMatches(); };
  });
}

function matchPassesFilter(m) {
  switch (state.matchFilter) {
    case "live": return isLive(m);
    case "finished": return isFinished(m);
    case "upcoming": return m.status === "Not Started";
    default: return true;
  }
}

function renderMatches() {
  renderMatchFilter();
  const host = $("matches");
  const list = state.matches
    .filter((m) => m.category === state.activeCategory && matchPassesFilter(m));
  if (!list.length) {
    host.innerHTML = `<div class="empty">${t("No matches to show for this filter.")}</div>`;
    return;
  }

  // group by day, preserving sheet order
  const groups = [];
  const idx = new Map();
  for (const m of list) {
    const key = m.day || "—";
    if (!idx.has(key)) { idx.set(key, groups.length); groups.push({ day: key, items: [] }); }
    groups[idx.get(key)].items.push(m);
  }

  host.innerHTML = groups.map((g) => `
    <div class="day-group">
      <div class="day-head">${esc(dayLabelLong(g.day))}</div>
      ${g.items.map(matchCard).join("")}
    </div>`).join("");
}

function matchCard(m) {
  const aWin = isFinished(m) && m.setsA > m.setsB;
  const bWin = isFinished(m) && m.setsB > m.setsA;
  const live = isLive(m);
  const showSets = (m.setsA + m.setsB > 0) || m.sets.length > 0 || !!m.cur;
  const curPts = (v) => (m.cur ? `<div class="cur-pts" title="${t("Current set")}">${v}</div>` : "");

  const setBadges = m.sets.length
    ? `<div class="setline"><div class="set-scores">${m.sets.map(([a, b]) =>
        `<span class="s ${a > b ? "won" : ""}">${a}</span><span class="s dim">:</span><span class="s ${b > a ? "won" : ""}">${b}</span>`
      ).join('<span class="s dim">·</span>')}</div></div>`
    : "";

  return `
  <div class="match ${live ? "live" : ""}">
    <div class="match-top">
      <div class="match-meta">
        <span>${esc(m.time)}</span>
        ${m.court ? `<span class="tag">${t("Court {c}", { c: esc(m.court) })}</span>` : ""}
        <span class="tag">#${m.nr}</span>
        <span class="tag">${esc(tRound(m.round))}</span>
      </div>
      <span class="status ${statusClass(m.status)}">${esc(tStatus(m.status))}</span>
    </div>
    <div class="match-row ${aWin ? "winner" : ""}">
      <div class="side"><span class="flag">${flagFor(m.teamA)}</span><span class="name">${esc(teamLabel(m.teamA, m.teamAShort))}</span></div>
      ${showSets ? `<div class="big-sets ${aWin ? "win" : ""}">${m.setsA}</div>` : ""}${curPts(m.cur && m.cur[0])}
    </div>
    <div class="match-divider"></div>
    <div class="match-row ${bWin ? "winner" : ""}">
      <div class="side"><span class="flag">${flagFor(m.teamB)}</span><span class="name">${esc(teamLabel(m.teamB, m.teamBShort))}</span></div>
      ${showSets ? `<div class="big-sets ${bWin ? "win" : ""}">${m.setsB}</div>` : ""}${curPts(m.cur && m.cur[1])}
    </div>
    ${setBadges}
    ${tickerLink(m)}
  </div>`;
}

// Game page (game.html): point by point once started; before that, the
// starting five as soon as the referee has filled it in.
function tickerLink(m) {
  const eid = state.livePointer && state.livePointer.eventId;
  if (!eid || !m.id) return "";
  const href = `game.html?event=${encodeURIComponent(eid)}&game=${encodeURIComponent(m.id)}`;
  if (m.status !== "Not Started") return `<a class="ticker-link" href="${href}">${t("Point by point ›")}</a>`;
  return ""; // starting fives are internal (Arena only)
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/* ---------------------- View switching ---------------------- */

function setCategory(cat) {
  state.activeCategory = cat;
  localStorage.setItem("fb_category", cat);
  renderCategories();
  renderActiveView();
}

function setView(view) {
  state.activeView = view;
  localStorage.setItem("fb_view", view);
  $("tabStandings").classList.toggle("is-active", view === "standings");
  $("tabBracket").classList.toggle("is-active", view === "bracket");
  $("tabMatches").classList.toggle("is-active", view === "matches");
  $("tabSchedule").classList.toggle("is-active", view === "schedule");
  $("tabCards").classList.toggle("is-active", view === "cards");
  $("tabUniforms").classList.toggle("is-active", view === "uniforms");
  $("tabTraining").classList.toggle("is-active", view === "training");
  $("tabReferees").classList.toggle("is-active", view === "referees");
  $("tabRanking").classList.toggle("is-active", view === "ranking");
  $("tabVenueMap").classList.toggle("is-active", view === "venuemap");
  $("standingsView").hidden = view !== "standings";
  $("bracketView").hidden = view !== "bracket";
  $("matchesView").hidden = view !== "matches";
  $("scheduleView").hidden = view !== "schedule";
  $("cardsView").hidden = view !== "cards";
  $("uniformsView").hidden = view !== "uniforms";
  $("trainingView").hidden = view !== "training";
  $("refereesView").hidden = view !== "referees";
  $("rankingView").hidden = view !== "ranking";
  $("venueMapView").hidden = view !== "venuemap";
  const activeTab = document.querySelector(".view-tab.is-active");
  if (activeTab && activeTab.scrollIntoView) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  renderActiveView();
}

function renderActiveView() {
  renderWeatherStrip(); // header forecast, shown on every tab
  renderVenue();
  if (state.activeView === "cards") return renderCards();       // tournament-wide
  if (state.activeView === "uniforms") return renderUniforms(); // tournament-wide
  if (state.activeView === "training") return renderTraining(); // tournament-wide
  if (state.activeView === "referees") return renderReferees(); // tournament-wide
  if (state.activeView === "ranking") return renderRanking();   // tournament-wide
  if (state.activeView === "venuemap") return renderVenueMap(); // tournament-wide
  if (state.activeView === "schedule") return renderSchedule(); // tournament-wide, by time
  if (!state.activeCategory) return;
  if (state.activeView === "standings") renderStandings();
  else if (state.activeView === "bracket") renderBracket();
  else renderMatches();
}

// Full event timetable: every category's matches, ordered by day → time → court.
function scheduleMatchesQuery(m) {
  const q = (state.scheduleQuery || "").trim().toLowerCase();
  if (!q) return true;
  const num = q.replace(/^#/, ""); // allow "#6" as well as "6"
  return (num && String(m.nr || "").includes(num))
    || String(m.teamA || "").toLowerCase().includes(q)
    || String(m.teamB || "").toLowerCase().includes(q)
    || String(m.category || "").toLowerCase().includes(q)
    || String(m.label || "").toLowerCase().includes(q);
}

// "dd/mm/yy" (or ISO) day strictly before today's local date.
function isPastDay(day) {
  const s = String(day || "");
  let y, m, d;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) [y, m, d] = s.slice(0, 10).split("-").map(Number);
  else { [d, m, y] = s.split("/").map(Number); if (y < 100) y += 2000; }
  if (!y || !m || !d) return false;
  const t = new Date();
  return y * 10000 + m * 100 + d < t.getFullYear() * 10000 + (t.getMonth() + 1) * 100 + t.getDate();
}
function renderSchedule() {
  const host = $("schedule");
  const games = state.matches.filter((m) => m.teamA && m.teamB && scheduleMatchesQuery(m));
  // Non-game entries (ceremonies, breaks) from the event's public doc.
  const blocks = ((state.eventInfo && state.eventInfo.scheduleBlocks) || [])
    .filter((b) => b && (b.time || b.date))
    .map((b) => ({ isBlock: true, day: b.date || "", time: b.time || "", court: b.court || "", label: b.label || "" }))
    .filter(scheduleMatchesQuery);
  const all = [...games, ...blocks];
  if (!all.length) {
    const q = (state.scheduleQuery || "").trim();
    host.innerHTML = `<div class="empty">${q ? t("No matches for “{q}”.", { q: esc(q) }) : t("No matches scheduled yet.")}</div>`;
    return;
  }
  const sorted = [...all].sort((a, b) =>
    (matchStartMs(a) || 0) - (matchStartMs(b) || 0)
    || String(a.court).localeCompare(String(b.court), undefined, { numeric: true })
    || (num(a.nr) - num(b.nr)));

  // group by day (in chronological order)
  const groups = [];
  const idx = new Map();
  for (const m of sorted) {
    const key = m.day || "—";
    if (!idx.has(key)) { idx.set(key, groups.length); groups.push({ day: key, items: [] }); }
    groups[idx.get(key)].items.push(m);
  }

  // Days already played (before today, or every game finished) fold into one
  // tap-to-open line — a game left "Not Started" doesn't keep yesterday open,
  // so the schedule opens on what's ahead. Not while searching.
  const searching = !!(state.scheduleQuery || "").trim();
  if (!state.openPastDays) state.openPastDays = new Set();
  host.innerHTML = groups.map((g) => {
    const w = state.weather[g.day];
    const wx = w ? ` <span class="day-wx">${wmoIcon(w.code)} ${w.tmin}°–${w.tmax}°${w.precip != null ? ` · 💧${w.precip}%` : ""}</span>` : "";
    const gameItems = g.items.filter((it) => !it.isBlock);
    const rows = g.items.map((it) => (it.isBlock ? blockRow(it) : scheduleRow(it))).join("");
    if (!searching && gameItems.length && (isPastDay(g.day) || gameItems.every(isFinished))) {
      const open = state.openPastDays.has(g.day) ? " open" : "";
      return `
    <details class="day-group day-past" data-day="${esc(g.day)}"${open}>
      <summary class="day-head">${esc(dayLabelLong(g.day))} <span class="day-done">· ${gameItems.length === 1 ? t("1 game") : t("{n} games", { n: gameItems.length })}${gameItems.every(isFinished) ? " " + t("played") : ""}</span></summary>
      ${rows}
    </details>`;
    }
    return `
    <div class="day-group">
      <div class="day-head">${esc(dayLabelLong(g.day))}${wx}</div>
      ${rows}
    </div>`;
  }).join("");
  host.querySelectorAll("details.day-past").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) state.openPastDays.add(d.dataset.day); else state.openPastDays.delete(d.dataset.day);
  }));
}

// Weather (Open-Meteo, free/keyless). Geocodes the event place, then shows a
// daily forecast per schedule day (only ~16 days out; silently absent otherwise).
function wmoIcon(code) {
  const c = Number(code);
  if (c === 0) return "☀️";
  if (c <= 2) return "🌤️";
  if (c === 3) return "☁️";
  if (c <= 48) return "🌫️";
  if (c <= 67) return "🌧️";
  if (c <= 77) return "🌨️";
  if (c <= 82) return "🌦️";
  if (c <= 86) return "🌨️";
  if (c >= 95) return "⛈️";
  return "🌡️";
}
// The place may be a venue name ("Club Gimnástico Alemán de Llanquihue") that
// the geocoder doesn't know — try each part of the place, then of the address
// ("Camino Totoral s/n, Llanquihue, Los Lagos, Chile"), preferring a hit in the
// address's country. Weather of the previous event is dropped right away.
async function loadWeather() {
  try {
    const info = state.eventInfo || {};
    const place = info.place || (state.livePointer && state.livePointer.place) || "";
    const address = info.address || "";
    const key = `${place}|${address}`;
    if (state._weatherKey === key) return;
    state._weatherKey = key;
    state.weather = {};
    state.weatherCity = "";
    renderWeatherStrip();
    if (!place && !address) return;
    const parts = (t) => String(t).split(/[·,\-–|/]/).map((x) => x.trim()).filter((x) => x && !/\d|s\/n/i.test(x));
    const addr = parts(address);
    const country = addr.length > 1 ? addr[addr.length - 1].toLowerCase() : "";
    const tries = [...new Set([...addr.slice(0, -1), ...parts(place), ...addr])];
    let loc = null;
    for (const name of tries) {
      const g = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`).then((r) => r.json());
      const res = (g && g.results) || [];
      loc = (country && res.find((r) => String(r.country || "").toLowerCase() === country)) || (!country && res[0]) || null;
      if (loc) break;
    }
    if (!loc || state._weatherKey !== key) return;
    const w = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=16`).then((r) => r.json());
    const d = w && w.daily;
    if (!d || !d.time || state._weatherKey !== key) return;
    const map = {};
    d.time.forEach((iso, i) => {
      const [y, m, dd] = iso.split("-");
      map[`${dd}/${m}/${y.slice(2)}`] = { code: d.weather_code[i], tmax: Math.round(d.temperature_2m_max[i]), tmin: Math.round(d.temperature_2m_min[i]), precip: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null };
    });
    state.weather = map;
    state.weatherCity = loc.name;
    renderWeatherStrip();
    if (state.activeView === "schedule") renderSchedule();
  } catch (_) { /* weather is best-effort */ }
}

// The event's calendar days as dd/mm/yy — from the start/end dates when known,
// otherwise the distinct game days.
function eventDays() {
  const s = state.eventInfo && state.eventInfo.startsAt;
  const e = (state.eventInfo && state.eventInfo.endsAt) || s;
  if (s) {
    const [sy, sm, sd] = String(s).split("-").map(Number);
    const [ey, em, ed] = String(e).split("-").map(Number);
    const out = []; const end = new Date(ey, em - 1, ed);
    for (let c = new Date(sy, sm - 1, sd); c <= end; c.setDate(c.getDate() + 1))
      out.push(`${String(c.getDate()).padStart(2, "0")}/${String(c.getMonth() + 1).padStart(2, "0")}/${String(c.getFullYear()).slice(2)}`);
    return out;
  }
  return [...new Set((state.games || []).map((g) => g.day).filter(Boolean))];
}
function weekdayShort(day) {
  const [d, m, y] = String(day).split("/").map(Number);
  return new Date(2000 + y, m - 1, d).toLocaleDateString(loc(), { weekday: "short", day: "numeric", month: "short" });
}
// Compact forecast strip for the event location, shown under the header.
function renderWeatherStrip() {
  const el = document.getElementById("weather");
  if (!el) return;
  const items = eventDays().map((d) => ({ d, w: state.weather && state.weather[d] })).filter((x) => x.w);
  if (!items.length) { el.hidden = true; el.innerHTML = ""; return; }
  const city = state.weatherCity || "";
  el.hidden = false;
  el.innerHTML =
    `<div class="wx-head">${t("Forecast")}${city ? ` · ${esc(city)}` : ""}</div>` +
    `<div class="wx-days">` +
    items.map((x) =>
      `<div class="wx-day"><span class="wx-wd">${esc(weekdayShort(x.d))}</span>` +
      `<span class="wx-ic">${wmoIcon(x.w.code)}</span>` +
      `<span class="wx-t">${x.w.tmin}°–${x.w.tmax}°</span>` +
      `${x.w.precip != null ? `<span class="wx-p">💧${x.w.precip}%</span>` : ""}</div>`
    ).join("") +
    `</div>`;
}

function blockRow(b) {
  return `
  <div class="sch-row sch-block">
    <div class="sch-when"><span class="sch-time">${esc(b.time || "")}</span>${b.court ? `<span class="sch-court">${esc(b.court)}</span>` : ""}</div>
    <div class="sch-mid"><div class="sch-block-label">🏆 ${esc(b.label || t("Ceremony"))}</div></div>
  </div>`;
}

function dayLabelLong(day) {
  const [d, m, y] = String(day).split("/").map(Number);
  if (!d) return day;
  const dt = new Date(2000 + (y || 0), (m || 1) - 1, d);
  return dt.toLocaleDateString(loc(), { weekday: "short", day: "numeric", month: "short" });
}

// A stable, distinct colour per category (so men/women rows with identical team
// names are easy to tell apart in the whole-event timetable).
const CAT_PALETTE = ["#6c5ce7", "#e84393", "#00b894", "#0984e3", "#e17055", "#00cec9", "#d63031", "#a29bfe", "#fdcb6e", "#636e72"];
function categoryColor(cat) {
  let i = (state.categories || []).indexOf(cat);
  if (i < 0) { let h = 0; for (const c of String(cat)) h = (h * 31 + c.charCodeAt(0)) >>> 0; i = h % CAT_PALETTE.length; }
  return CAT_PALETTE[i % CAT_PALETTE.length];
}

// Prefer the team's short/display name (set in Arena) when present.
/* ---------------------- Uniforms ---------------------- */
// Arena stores per game which of the team's (up to two) uniforms it wears: a
// number into state.teamKits, or — older events — a plain shirt colour.
// Uniforms are keyed by team + category (a club's men's and women's teams
// differ); older events keyed them by team name only.
function resolveKit(value, teamRaw, category) {
  if (!value) return null;
  if (typeof value === "string") return { colors: [value] };
  const kits = state.teamKits[`${teamRaw} · ${category || ""}`] || state.teamKits[teamRaw] || [];
  const k = kits[value - 1];
  // Jersey colours (up to 3); older uniforms were { shirt, shorts } — shorts unused.
  const colors = k ? (Array.isArray(k.colors) ? k.colors.filter(Boolean) : k.shirt ? [k.shirt] : []) : [];
  return colors.length ? { colors, n: value } : null;
}
function kitSwatch(kit) {
  if (!kit) return "";
  return `<span class="kit-sw" aria-hidden="true">${kit.colors.map((c) => `<span style="background:${esc(c)}"></span>`).join("")}</span>`;
}
function kitTeam(m, side) {
  const raw = side === "A" ? m.teamARaw : m.teamBRaw;
  const kit = resolveKit(side === "A" ? m.kitA : m.kitB, raw, m.category);
  const name = side === "A" ? teamLabel(m.teamA, m.teamAShort) : teamLabel(m.teamB, m.teamBShort);
  return `<span class="uni-team">${kitSwatch(kit)}<span class="flag">${flagFor(side === "A" ? m.teamA : m.teamB)}</span>${esc(name)}${kit && kit.n ? `<span class="uni-n">${t("Uniform {n}", { n: kit.n })}</span>` : ""}</span>`;
}
function renderUniforms() {
  const host = $("uniforms");
  const q = (state.uniformQuery || "").trim().toLowerCase();
  const games = state.matches
    .filter((m) => m.teamA && m.teamB && (m.kitA || m.kitB))
    .filter((m) => !q || String(m.teamA).toLowerCase().includes(q) || String(m.teamB).toLowerCase().includes(q) || String(m.nr).includes(q.replace(/^#/, "")))
    .sort((a, b) => (matchStartMs(a) || 0) - (matchStartMs(b) || 0) || String(a.court).localeCompare(String(b.court), undefined, { numeric: true }) || num(a.nr) - num(b.nr));
  if (!games.length) {
    host.innerHTML = `<div class="empty">${q ? t("No uniforms for “{q}”.", { q: esc(state.uniformQuery.trim()) }) : t("Uniforms haven't been assigned yet.")}</div>`;
    return;
  }
  const groups = [];
  const idx = new Map();
  for (const m of games) {
    const key = m.day || "—";
    if (!idx.has(key)) { idx.set(key, groups.length); groups.push({ day: key, items: [] }); }
    groups[idx.get(key)].items.push(m);
  }
  host.innerHTML = groups.map((g) => `
    <div class="day-group">
      <div class="day-head">${esc(dayLabelLong(g.day))}</div>
      ${g.items.map((m) => {
        const col = categoryColor(m.category);
        return `
        <div class="sch-row uni-row" style="border-left-color:${col}">
          <div class="sch-when"><span class="sch-time">${esc(m.time || "")}</span>${m.court ? `<span class="sch-court">${esc(m.court)}</span>` : ""}</div>
          <div class="sch-mid">
            <div class="sch-cat" style="color:${col}"><span class="sch-dot" style="background:${col}"></span>#${esc(m.nr)} · ${esc(m.category)} · ${esc(tRound(m.round))}</div>
            <div class="uni-teams">${kitTeam(m, "A")}${kitTeam(m, "B")}</div>
          </div>
        </div>`;
      }).join("")}
    </div>`).join("");
}

/* ---------------------- Referees ---------------------- */
// Who referees each game — so teams know when and where their referee is
// needed. Only the round being played and the ones still to come: a round
// (day + time) drops off once all its games are finished.
const hasReferees = () => state.matches.some((m) => m.ref1 || m.ref2);
function refreshRefereesTab() {
  const on = hasReferees();
  $("tabReferees").hidden = !on && state.activeView !== "referees";
}
function renderReferees() {
  const host = $("referees");
  const q = (state.refereeQuery || "").trim().toLowerCase();
  const all = state.matches.filter((m) => m.teamA && m.teamB)
    .sort((a, b) => (matchStartMs(a) || 0) - (matchStartMs(b) || 0) || String(a.court).localeCompare(String(b.court), undefined, { numeric: true }) || num(a.nr) - num(b.nr));
  const rounds = [];
  const idx = new Map();
  for (const m of all) {
    const key = `${m.day}|${m.time}`;
    if (!idx.has(key)) { idx.set(key, rounds.length); rounds.push({ day: m.day, time: m.time, items: [] }); }
    rounds[idx.get(key)].items.push(m);
  }
  const open = rounds.filter((r) => r.items.some((m) => !isFinished(m)));
  const ahead = open.map((r) => ({
    ...r,
    items: r.items.filter((m) => !q || [m.teamA, m.teamB, m.ref1, m.ref2, m.category].some((x) => String(x || "").toLowerCase().includes(q)) || String(m.nr).includes(q.replace(/^#/, ""))),
  })).filter((r) => r.items.length);
  if (!ahead.length) {
    host.innerHTML = `<div class="empty">${q ? t("Nothing for “{q}”.", { q: esc(state.refereeQuery.trim()) }) : t(!open.length ? "All games have been played." : "No referees assigned yet.")}</div>`;
    return;
  }
  let lastDay = null;
  host.innerHTML = ahead.map((r) => {
    const dayHead = r.day !== lastDay ? `<div class="day-head">${esc(dayLabelLong(r.day))}</div>` : "";
    lastDay = r.day;
    const now = r.items.some(isLive);
    return `${dayHead}
    <div class="ref-round">
      <div class="ref-round-head">${esc(r.time || "")}${now ? ` <span class="ref-now">● ${t("now")}</span>` : ""}</div>
      ${r.items.map((m) => {
        const col = categoryColor(m.category);
        const refs = [m.ref1, m.ref2].filter(Boolean);
        return `
        <div class="sch-row ref-row ${isLive(m) ? "live" : ""}" style="border-left-color:${col}">
          <div class="sch-when"><span class="sch-time">#${esc(m.nr)}</span>${m.court ? `<span class="sch-court">${esc(m.court)}</span>` : ""}</div>
          <div class="sch-mid">
            <div class="sch-cat" style="color:${col}"><span class="sch-dot" style="background:${col}"></span>${esc(m.category)} · ${esc(tRound(m.round))}${m.bestOf ? ` · ${t("Best of {n}", { n: esc(m.bestOf) })}` : ""}</div>
            <div class="sch-teams">
              <span class="sch-team"><span class="flag">${flagFor(m.teamA)}</span>${esc(teamLabel(m.teamA, m.teamAShort))}</span>
              <span class="sch-vs">${t("vs")}</span>
              <span class="sch-team"><span class="flag">${flagFor(m.teamB)}</span>${esc(teamLabel(m.teamB, m.teamBShort))}</span>
            </div>
            <div class="ref-names">🧑‍⚖️ ${refs.length ? refs.map((n, k) => `<b>${esc(n)}</b>${refs.length > 1 ? ` <span class="muted">(R${k + 1})</span>` : ""}`).join(" · ") : `<span class="muted">${t("to be confirmed")}</span>`}</div>
          </div>
          ${isFinished(m) || isLive(m) ? `<span class="status ${statusClass(m.status)}">${esc(tStatus(m.status))}</span>` : ""}
        </div>`;
      }).join("")}
    </div>`;
  }).join("");
}

/* ---------------------- Final ranking ---------------------- */
// Final classification per category. Each finished place-deciding game (gold,
// bronze, "Placement 5-6"…) fixes its winner's and loser's places; teams out
// earlier take the remaining places — a deeper knockout run first, then their
// group position and record.
function placeOfRound(round) {
  const r = String(round || "").toLowerCase();
  if (/semi|halbfinal|quarter|viertel|4tr|repechage|hoffnung|intermediate/.test(r)) return null;
  if (/gold medal|^\s*finale?\s*$|platz 1\b/.test(r)) return 1;
  if (/bronze|3rd|third|platz 3\b/.test(r)) return 3;
  const range = r.match(/(?:placement|places?|platz|p)\s*(\d+)\s*[-–\/]\s*(\d+)/);
  if (range) return Number(range[2]) === Number(range[1]) + 1 ? Number(range[1]) : null;
  const single = r.match(/(?:placement|platz)\s*(\d+)\b/);
  return single ? Number(single[1]) : null;
}
function finalRanking(category) {
  const ms = state.matches.filter((m) => m.category === category);
  const teams = new Set();
  ms.forEach((m) => [m.teamA, m.teamB].forEach((t) => { if (isRealTeam(t)) teams.add(t); }));
  if (!teams.size) return null;
  const place = new Map();
  let decided = false;
  for (const m of ms) {
    const p = placeOfRound(m.round);
    if (!p || !isFinished(m) || m.setsA === m.setsB || !isRealTeam(m.teamA) || !isRealTeam(m.teamB)) continue;
    const [w, l] = m.setsA > m.setsB ? [m.teamA, m.teamB] : [m.teamB, m.teamA];
    place.set(w, p); place.set(l, p + 1);
    if (p === 1) decided = true;
  }
  const koRun = (t) => ms.filter((m) => !TABLE_ROUNDS.includes(m.round) && isFinished(m) && (m.teamA === t || m.teamB === t)).length;
  const grp = new Map();
  const groups = groupsInCategory(category);
  (groups.length ? groups : [null]).forEach((g) => (computeStandings(category, g) || []).forEach((r, i) => grp.set(r.team, { i, r })));
  const g = (t) => grp.get(t) || { i: 99, r: { pts: 0, setsWon: 0, setsLost: 0, pointsFor: 0, pointsAgainst: 0 } };
  const rest = [...teams].filter((t) => !place.has(t)).sort((a, b) =>
    koRun(b) - koRun(a) || g(a).i - g(b).i || g(b).r.pts - g(a).r.pts
    || (g(b).r.setsWon - g(b).r.setsLost) - (g(a).r.setsWon - g(a).r.setsLost)
    || (g(b).r.pointsFor - g(b).r.pointsAgainst) - (g(a).r.pointsFor - g(a).r.pointsAgainst)
    || a.localeCompare(b));
  const taken = new Set(place.values());
  let next = 1;
  for (const t of rest) { while (taken.has(next)) next++; place.set(t, next); taken.add(next); }
  const rows = [...place].map(([team, pos]) => ({ team, pos })).sort((a, b) => a.pos - b.pos);
  // A never-played group game doesn't make the ranking provisional.
  return { rows, decided, complete: ms.filter((m) => !TABLE_ROUNDS.includes(m.round)).every(isFinished) };
}
const hasRanking = () => state.categories.some((c) => (finalRanking(c) || {}).decided);
function refreshRankingTab() {
  $("tabRanking").hidden = !hasRanking() && state.activeView !== "ranking";
}
const MEDAL = { 1: "🥇", 2: "🥈", 3: "🥉" };
function renderRanking() {
  const host = $("ranking");
  const cats = state.categories.map((c) => [c, finalRanking(c)]).filter(([, r]) => r && r.decided);
  if (!cats.length) { host.innerHTML = `<div class="empty">${t("The final ranking appears here once a category's final has been played.")}</div>`; return; }
  const title = { women: t("Women"), men: t("Men"), other: t("Other") };
  host.innerHTML = ["women", "men", "other"].map((gen) => {
    const list = cats.filter(([c]) => genderOf(c) === gen);
    if (!list.length) return "";
    return `<div class="day-head">${title[gen]}</div>` + list.map(([c, r]) => `
      <p class="section-title">${esc(c)} · ${t("Final ranking")}${r.complete ? "" : ` <span class="muted">(${t("provisional")})</span>`}</p>
      <div class="table-wrap"><table class="standings ranking">
        <tbody>${r.rows.map((x) => `<tr class="${x.pos <= 3 ? "podium" : ""}">
          <td><span class="pos">${MEDAL[x.pos] || x.pos}</span></td>
          <td class="team"><span class="team-name"><span class="flag">${flagFor(x.team)}</span>${esc(x.team)}</span></td>
        </tr>`).join("")}</tbody>
      </table></div>`).join("");
  }).join("");
}

/* ---------------------- Training & venue map ---------------------- */
// Training slots come from Arena (events/{eid}/training); anyone books a free
// one by typing the team name. The venue map is an image or PDF (data URL).
state.training = [];
state.venueMap = null;
function trainingDayLabel(iso) {
  const d = new Date(iso + "T12:00:00");
  return isNaN(d) ? iso : d.toLocaleDateString(loc(), { weekday: "long", day: "numeric", month: "long" });
}
function renderTraining() {
  const host = $("training");
  const slots = [...state.training].sort((a, b) => `${a.date} ${a.start} ${a.place}`.localeCompare(`${b.date} ${b.start} ${b.place}`, undefined, { numeric: true }));
  if (!slots.length) { host.innerHTML = `<div class="empty">${t("No training times published yet.")}</div>`; return; }
  const days = [];
  for (const s of slots) {
    if (!days.length || days[days.length - 1].date !== s.date) days.push({ date: s.date, items: [] });
    days[days.length - 1].items.push(s);
  }
  host.innerHTML = `<p class="tr-hint">${t("Tap <b>Book</b> on a free time and enter your team name.")}</p>` + days.map((g) => `
    <div class="day-group">
      <div class="day-head">${esc(trainingDayLabel(g.date))}</div>
      ${g.items.map((s) => `
        <div class="sch-row tr-row ${s.team ? "is-booked" : ""}">
          <div class="sch-when"><span class="sch-time">${esc(s.start)}–${esc(s.end)}</span>${s.place ? `<span class="sch-court">${esc(s.place)}</span>` : ""}</div>
          <div class="sch-mid">${s.team
            ? `<span class="tr-team"><span class="flag">${flagFor(s.team)}</span>${esc(s.team)}</span>`
            : `<span class="tr-free">${t("Free")}</span>`}</div>
          ${s.team ? "" : `<button class="tr-book" data-slot="${esc(s.id)}">${t("Book")}</button>`}
        </div>`).join("")}
    </div>`).join("");
  host.querySelectorAll(".tr-book").forEach((b) => (b.onclick = () => bookSlot(b.dataset.slot)));
}
async function bookSlot(id) {
  const s = state.training.find((x) => x.id === id);
  if (!s || !window.bookTraining) return;
  const team = (window.prompt(`${t("Book {slot}", { slot: `${s.start}–${s.end}${s.place ? " · " + s.place : ""} (${trainingDayLabel(s.date)})` })}\n\n${t("Team name:")}`, localStorage.getItem("fb_training_team") || "") || "").trim().slice(0, 60);
  if (!team) return;
  try {
    await window.bookTraining(id, team);
    localStorage.setItem("fb_training_team", team);
  } catch (e) {
    alert(t("Sorry — this time was just booked by another team. Please pick another one."));
  }
}
function renderVenueMap() {
  const host = $("venueMap");
  const m = state.venueMap;
  if (!m || !m.data) { host.innerHTML = `<div class="empty">${t("No venue map published yet.")}</div>`; return; }
  if (m.kind === "pdf") {
    if (!state.venueMapUrl) {
      try {
        const bin = atob(m.data.split(",")[1] || "");
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        state.venueMapUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      } catch (_) { state.venueMapUrl = ""; }
    }
    host.innerHTML = `<a class="vm-open" href="${state.venueMapUrl}" target="_blank" rel="noopener">${t("Open venue map (PDF) ↗")}</a>
      <iframe class="vm-pdf" src="${state.venueMapUrl}" title="${t("Venue map")}"></iframe>`;
    return;
  }
  host.innerHTML = `<a href="${m.data}" target="_blank" rel="noopener" class="vm-img-link"><img class="vm-img" src="${m.data}" alt="${t("Venue map")}" /></a>
    <p class="tr-hint">${t("Tap the map to open it full size and zoom.")}</p>`;
  // Data-URL links are blocked as top-level navigation in some browsers — open a blob instead.
  const a = host.querySelector(".vm-img-link");
  a.onclick = (e) => {
    e.preventDefault();
    const w = window.open();
    if (w) { w.document.title = t("Venue map"); w.document.body.style.margin = "0"; w.document.body.innerHTML = `<img src="${m.data}" style="width:100%;height:auto;display:block">`; }
  };
}
/* ---------------------- Extra tabs (+ / −) ---------------------- */
// Spectators see Standings · Bracket · Matches · Schedule. The more technical
// tabs stay hidden until the viewer adds them with "+" (remembered on this
// device); "−" appears once all are shown and hides them again.
const EXTRA_TABS = [
  { view: "cards", id: "tabCards", label: "Cards", avail: () => true },
  { view: "uniforms", id: "tabUniforms", label: "Uniforms", avail: () => true },
  { view: "training", id: "tabTraining", label: "Training", avail: () => state.training.length > 0 },
  { view: "venuemap", id: "tabVenueMap", label: "Venue Map", avail: () => !!state.venueMap },
];
state.extraTabs = (() => { try { return JSON.parse(localStorage.getItem("fb_extra_tabs") || "[]"); } catch (_) { return []; } })();
function saveExtraTabs() { try { localStorage.setItem("fb_extra_tabs", JSON.stringify(state.extraTabs)); } catch (_) {} }
function refreshTabs() {
  const avail = EXTRA_TABS.filter((t) => t.avail());
  for (const t of EXTRA_TABS) $(t.id).hidden = !(t.avail() && state.extraTabs.includes(t.view));
  const hiddenOnes = avail.filter((t) => !state.extraTabs.includes(t.view));
  const more = $("tabMore");
  more.hidden = !avail.length;
  more.textContent = hiddenOnes.length ? "+" : "−";
  more.title = t(hiddenOnes.length ? "Show more tabs" : "Hide the extra tabs");
}
function closeMoreMenu() { const m = $("moreMenu"); if (m) m.remove(); }
function enableExtra(view) {
  if (!state.extraTabs.includes(view)) state.extraTabs.push(view);
  saveExtraTabs(); closeMoreMenu(); refreshTabs(); setView(view);
}
$("tabMore").onclick = (e) => {
  e.stopPropagation();
  if ($("moreMenu")) return closeMoreMenu();
  const hiddenOnes = EXTRA_TABS.filter((t) => t.avail() && !state.extraTabs.includes(t.view));
  if (!hiddenOnes.length) {
    state.extraTabs = []; saveExtraTabs(); refreshTabs();
    if (EXTRA_TABS.some((t) => t.view === state.activeView)) setView("standings");
    return;
  }
  if (hiddenOnes.length === 1) return enableExtra(hiddenOnes[0].view);
  const r = $("tabMore").getBoundingClientRect();
  const menu = document.createElement("div");
  menu.id = "moreMenu";
  menu.className = "more-menu";
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  menu.innerHTML = hiddenOnes.map((x) => `<button data-view="${x.view}">+ ${esc(t(x.label))}</button>`).join("")
    + (hiddenOnes.length > 1 ? `<button data-view="*" class="mm-all">${t("Show all")}</button>` : "");
  menu.onclick = (ev) => {
    const v = ev.target.dataset && ev.target.dataset.view;
    if (!v) return;
    if (v === "*") { hiddenOnes.forEach((t) => state.extraTabs.includes(t.view) || state.extraTabs.push(t.view)); saveExtraTabs(); closeMoreMenu(); refreshTabs(); return; }
    enableExtra(v);
  };
  document.body.appendChild(menu);
};
document.addEventListener("click", (e) => { if (!e.target.closest || !e.target.closest("#moreMenu")) closeMoreMenu(); });
window.addEventListener("scroll", closeMoreMenu, { passive: true });

window.applyTraining = function (list) {
  state.training = list || [];
  refreshTabs();
  if (state.activeView === "training") renderTraining();
};
window.applyVenueMap = function (m) {
  if (state.venueMapUrl) { URL.revokeObjectURL(state.venueMapUrl); state.venueMapUrl = null; }
  state.venueMap = m && m.data ? m : null;
  refreshTabs();
  if (state.activeView === "venuemap") renderVenueMap();
};

// Called by the Firestore subscription (see index.html) with the team uniforms.
window.applyTeamKits = function (kits) {
  state.teamKits = kits || {};
  if (state.activeView === "uniforms") renderUniforms();
};

/* ---------------------- Venue + directions ---------------------- */
function renderVenue() {
  const el = $("venue");
  if (!el) return;
  const address = String((state.eventInfo && state.eventInfo.address) || "").trim();
  el.hidden = !address;
  if (!address) { el.innerHTML = ""; return; }
  const maps = (mode) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=${mode}`;
  el.innerHTML = `
    <span class="venue-addr">📍 ${esc(address)}</span>
    <span class="venue-links">
      <a class="venue-btn" href="${maps("driving")}" target="_blank" rel="noopener">🚗 ${t("By car")}</a>
      <a class="venue-btn" href="${maps("transit")}" target="_blank" rel="noopener">🚌 ${t("Public transport")}</a>
    </span>`;
}

function teamLabel(name, short) { return (short && String(short).trim()) ? String(short).trim() : isPlaceholderTeam(name) ? tSlot(name) : name; }

function scheduleRow(m) {
  const aWin = isFinished(m) && m.setsA > m.setsB;
  const bWin = isFinished(m) && m.setsB > m.setsA;
  const score = (m.setsA + m.setsB > 0) ? `${m.setsA}–${m.setsB}` : "";
  const col = categoryColor(m.category);
  return `
  <div class="sch-row ${isLive(m) ? "live" : ""}" style="border-left-color:${col}">
    <div class="sch-when"><span class="sch-time">${esc(m.time || "")}</span>${m.court ? `<span class="sch-court">${esc(m.court)}</span>` : ""}</div>
    <div class="sch-mid">
      <div class="sch-cat" style="color:${col}"><span class="sch-dot" style="background:${col}"></span>${esc(m.category)} · ${esc(tRound(m.round))}</div>
      <div class="sch-teams">
        <span class="sch-team ${aWin ? "win" : ""}"><span class="flag">${flagFor(m.teamA)}</span>${esc(teamLabel(m.teamA, m.teamAShort))}</span>
        <span class="sch-vs">${score || t("vs")}</span>
        <span class="sch-team ${bWin ? "win" : ""}"><span class="flag">${flagFor(m.teamB)}</span>${esc(teamLabel(m.teamB, m.teamBShort))}</span>
      </div>
    </div>
    <span class="status ${statusClass(m.status)}">${esc(tStatus(m.status))}</span>
  </div>`;
}

function renderBracket() {
  const host = $("bracket");
  const html = renderKnockout(state.activeCategory);
  host.innerHTML = html ||
    `<div class="empty">${t("No knockout stage for this category.<br>Check <b>Standings</b> or <b>Matches</b>.")}</div>`;
}

/* ---------------------- Cards (cautions) ---------------------- */

// Parse the master "Cautions DB" (a section of the Config tab). We anchor on
// the "Cautions" (type) header; the DB columns are contiguous:
//   Nr | Name | First Name | Cautions | Game | Team
function parseCautions(csvText) {
  let rows;
  try { rows = parseCSV(csvText); } catch (_) { return []; }
  const up = (s) => String(s || "").trim().toUpperCase();

  let hdr = -1, cType = -1;
  for (let r = 0; r < rows.length && hdr < 0; r++) {
    const i = rows[r].findIndex((c) => up(c) === "CAUTIONS" || up(c) === "CAUTION");
    if (i >= 3) { hdr = r; cType = i; }   // need room for Nr/Name/First to the left
  }
  if (hdr < 0) return [];
  const cNr = cType - 3, cName = cType - 2, cFirst = cType - 1, cGame = cType + 1, cTeam = cType + 2;

  const players = new Map();
  const ensure = (team, nr, name, first) => {
    const key = `${team}|${nr}|${name}|${first}`;
    if (!players.has(key)) {
      const i = team.indexOf(" - ");
      players.set(key, {
        team, teamName: i >= 0 ? team.slice(0, i) : team,
        category: i >= 0 ? team.slice(i + 3) : "",
        nr, name, first, y: 0, yr: 0, r: 0, events: [],
      });
    }
    return players.get(key);
  };
  const TYPES = ["Y", "YR", "R"];
  for (let r = hdr + 1; r < rows.length; r++) {
    const row = rows[r];
    const team = (row[cTeam] || "").trim();
    const type = up(row[cType]);
    if (!team || !TYPES.includes(type)) continue;
    const p = ensure(team, (row[cNr] || "").trim(), (row[cName] || "").trim(), (row[cFirst] || "").trim());
    p[type.toLowerCase()]++;
    p.events.push({ game: (row[cGame] || "").trim(), type });
  }
  return [...players.values()];
}

// Event mode: cards come from the database, not the sheet. Two sources:
//  - each Firestore result carries a `cards` array (live scoring in Arena),
//  - the public event doc carries a `cautions` array (imported past events).
// Both fold into the same per-player shape the Cards tab renders.
function cautionKey(team, nr, name, first) { return `${team}|${nr}|${name}|${first}`; }
function ensureCautionPlayer(map, team, nr, name, first, category) {
  const key = cautionKey(team, nr, name, first);
  if (!map.has(key)) {
    const i = team.indexOf(" - ");
    map.set(key, {
      team, teamName: i >= 0 ? team.slice(0, i) : team,
      category: category || (i >= 0 ? team.slice(i + 3) : ""),
      nr, name, first, y: 0, yr: 0, r: 0, events: [],
    });
  }
  return map.get(key);
}
function buildCautions(fsList, imported) {
  const map = new Map();
  // From live results.
  for (const d of fsList || []) {
    const game = String(d.nr || "");
    for (const c of d.cards || []) {
      const team = (c.team || "").trim();
      if (!team) continue;
      const p = ensureCautionPlayer(map, team, (c.nr || "").toString().trim(), (c.name || "").trim(), (c.first || "").trim(), c.category);
      if (c.y) { p.y += c.y; p.events.push({ game, type: "Y" }); }
      if (c.yr) { p.yr += c.yr; p.events.push({ game, type: "YR" }); }
      if (c.r) { p.r += c.r; p.events.push({ game, type: "R" }); }
    }
  }
  // From an imported event doc (already per-player aggregated).
  for (const c of imported || []) {
    const team = (c.team || "").trim();
    if (!team) continue;
    const p = ensureCautionPlayer(map, team, (c.nr || "").toString().trim(), (c.name || "").trim(), (c.first || "").trim(), c.category);
    p.y += c.y || 0; p.yr += c.yr || 0; p.r += c.r || 0;
    for (const e of c.events || []) p.events.push(e);
  }
  return [...map.values()].filter((p) => p.y || p.yr || p.r);
}

function cautionBadge(kind, n) {
  if (!n) return "";
  const label = { y: "Y", yr: "YR", r: "R" }[kind];
  return `<span class="badge ${kind}">${label}${n > 1 ? " ×" + n : ""}</span>`;
}

function renderCards() {
  const host = $("cards");
  const players = state.cautions || [];
  if (!players.length) {
    host.innerHTML = `<div class="empty">${t("No cautions recorded yet — cards will appear here as referees log them.")}</div>`;
    return;
  }
  // Group only by gender (Women / Men), then by team within each.
  const GENDER_LABEL = { women: t("Women"), men: t("Men"), other: t("Other") };
  const byGender = new Map();
  for (const p of players) {
    const g = genderOf(p.category);
    if (!byGender.has(g)) byGender.set(g, new Map());
    const teams = byGender.get(g);
    if (!teams.has(p.team)) teams.set(p.team, []);
    teams.get(p.team).push(p);
  }

  let html = "";
  for (const g of ["women", "men", "other"]) {
    if (!byGender.has(g)) continue;
    html += `<p class="section-title">${GENDER_LABEL[g]}</p>`;
    const teams = [...byGender.get(g).entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [, ps] of teams) {
      const name = ps[0].teamName;
      ps.sort((a, b) => (b.r - a.r) || (b.yr - a.yr) || (b.y - a.y) || a.name.localeCompare(b.name));
      html += `<div class="card-team"><div class="card-team-head"><span class="flag">${flagFor(name)}</span>${esc(name)}</div>`;
      for (const p of ps) {
        const games = p.events.length
          ? `<div class="cp-games dim">${p.events.map((e) => `${e.type}${e.game ? " · " + t("game {n}", { n: esc(e.game) }) : ""}`).join(" &nbsp;·&nbsp; ")}</div>`
          : "";
        html += `<div class="card-player">
          <span class="cp-name">${esc(((p.first ? p.first + " " : "") + p.name).trim() || "—")} ${p.nr ? `<span class="dim">#${esc(p.nr)}</span>` : ""}${games}</span>
          <span class="cp-badges">${cautionBadge("y", p.y)}${cautionBadge("yr", p.yr)}${cautionBadge("r", p.r)}</span>
        </div>`;
      }
      html += `</div>`;
    }
  }
  host.innerHTML = html;
}

/* ---------------------- Rules from the Config tab ---------------------- */

const TIEBREAK_ALIASES = {
  H2H_SET_DIFF: "H2H_SET_DIFF", H2H_SET_DIFFERENCE: "H2H_SET_DIFF",
  H2H_SET_RATIO: "H2H_SET_RATIO", H2H_SET_QUOTIENT: "H2H_SET_RATIO",
  H2H_POINT_DIFF: "H2H_POINT_DIFF", H2H_POINT_DIFFERENCE: "H2H_POINT_DIFF",
  H2H_POINT_RATIO: "H2H_POINT_RATIO", H2H_POINT_QUOTIENT: "H2H_POINT_RATIO",
  SET_DIFF: "SET_DIFF", SET_DIFFERENCE: "SET_DIFF",
  SET_RATIO: "SET_RATIO", SET_QUOTIENT: "SET_RATIO",
  POINT_DIFF: "POINT_DIFF", POINT_DIFFERENCE: "POINT_DIFF",
  POINT_RATIO: "POINT_RATIO", POINT_QUOTIENT: "POINT_RATIO",
  WINS: "WINS",
};
const tbKey = (raw) => TIEBREAK_ALIASES[String(raw).trim().toUpperCase().replace(/[\s.\-]+/g, "_")] || null;

// Parse the Config tab by scanning for labels (robust to layout changes).
function parseRules(csvText) {
  const out = { pointTable: [], drawPoints: 1, tiebreakers: DEFAULT_TIEBREAKERS.slice() };
  let rows;
  try { rows = parseCSV(csvText); } catch (_) { return out; }
  const up = (s) => String(s || "").trim().toUpperCase().replace(/[\s.]+/g, "_");

  // Point Table — find the BEST_OF header, read columns by name, rows until non-numeric.
  for (let r = 0; r < rows.length; r++) {
    const hdr = rows[r];
    if (hdr.findIndex((c) => up(c) === "BEST_OF") === -1) continue;
    const col = (...names) => hdr.findIndex((c) => names.includes(up(c)));
    const cB = col("BEST_OF");
    const cSV = col("SETS_VENCEDOR", "WINNER_SETS", "SETS_VENC");
    const cSP = col("SETS_PERDEDOR", "LOSER_SETS", "SETS_PERD");
    const cPV = col("PTS_VENCEDOR", "WINNER_PTS", "PTS_VENC", "POINTS_WINNER");
    const cPP = col("PTS_PERDEDOR", "LOSER_PTS", "PTS_PERD", "POINTS_LOSER");
    if (cSV < 0 || cSP < 0 || cPV < 0 || cPP < 0) break;
    for (let k = r + 1; k < rows.length; k++) {
      const bo = parseInt(String(rows[k][cB]).trim(), 10);
      if (!Number.isFinite(bo)) break;
      out.pointTable.push({
        bestOf: bo, winSets: num(rows[k][cSV]), loseSets: num(rows[k][cSP]),
        winPts: num(rows[k][cPV]), losePts: num(rows[k][cPP]),
      });
    }
    break;
  }

  // DRAW_POINTS — labelled cell, value to its right.
  for (let r = 0; r < rows.length && out.drawPoints === 1; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (["DRAW_POINTS", "DRAW", "EMPATE", "PONTOS_EMPATE"].includes(up(rows[r][c]))) {
        for (let c2 = c + 1; c2 < rows[r].length; c2++) {
          const v = String(rows[r][c2]).trim();
          if (v !== "") { const n = parseFloat(v); if (Number.isFinite(n)) out.drawPoints = n; break; }
        }
      }
    }
  }

  // TIEBREAKERS — labelled cell, ordered list read downward in the same column.
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].findIndex((x) => ["TIEBREAKERS", "TIEBREAKER", "DESEMPATE", "DESEMPATES"].includes(up(x)));
    if (c === -1) continue;
    const list = [];
    for (let k = r + 1; k < rows.length; k++) {
      const raw = String(rows[k][c]).trim();
      if (raw === "") break;
      const key = tbKey(raw);
      if (key) list.push(key);
    }
    if (list.length) out.tiebreakers = list;
    break;
  }
  return out;
}

/* ---------------------- Data loading ---------------------- */

async function load(showSpin) {
  const btn = $("refreshBtn");
  if (showSpin) btn.classList.add("spin");
  try {
    const [resR, cfgR] = await Promise.allSettled([
      fetch(DATA_URL + Date.now(), { cache: "no-store" }),
      fetch(CONFIG_URL + Date.now(), { cache: "no-store" }),
    ]);
    // Config is optional — it drives both the rules and the cautions DB.
    if (cfgR.status === "fulfilled" && cfgR.value.ok) {
      const cfgText = await cfgR.value.text();
      state.rules = parseRules(cfgText);
      state.cautions = parseCautions(cfgText);
      try { localStorage.setItem("fb_rules", cfgText); } catch (_) {}
    } else {
      const cachedCfg = localStorage.getItem("fb_rules");
      if (cachedCfg) {
        if (!state.rules) state.rules = parseRules(cachedCfg);
        if (!state.cautions.length) state.cautions = parseCautions(cachedCfg);
      } else if (!state.rules) {
        state.rules = DEFAULT_RULES;
      }
    }
    if (resR.status !== "fulfilled" || !resR.value.ok) throw new Error("results fetch failed");
    const text = await resR.value.text();
    applyData(text);
    cacheData(text);
    $("banner").hidden = true;
  } catch (err) {
    console.warn("Live fetch failed:", err);
    if (!state.rules) state.rules = DEFAULT_RULES;
    const cached = localStorage.getItem("fb_cache");
    if (cached && !state.matches.length) applyData(cached);
    showBanner(t("Couldn't reach the live sheet — showing the last data loaded. Pull to refresh when back online."));
  } finally {
    btn.classList.remove("spin");
  }
}

function applyData(csvText) {
  const rows = parseCSV(csvText);
  const matches = rows.map(rowToMatch).filter(Boolean);
  if (!matches.length) return;
  state.sheetMatches = matches;
  // While a live event is set, the DB is the source — don't let the sheet render.
  if (state.livePointer) return;
  remerge();
}

// Build one match object from a Firestore `results` doc (Fistball Arena).
// A fistball set ends at 11 with a 2-point lead, or at 15.
const setOver = ([a, b]) => (Math.max(a, b) >= 11 && Math.abs(a - b) >= 2) || Math.max(a, b) >= 15;

function fsRowToMatch(d) {
  if (!d || !d.nr || !d.teamA || !d.teamB || !d.category) return null;
  // While a game is on, the set being played is NOT counted as won: it's split
  // off as `cur` (shown as live points, like the broadcast overlay).
  let sets = Array.isArray(d.sets) ? d.sets.map((p) => Array.isArray(p) ? [num(p[0]), num(p[1])] : [num(p.a), num(p.b)]) : [];
  const status = d.status || "Not Started";
  let setsA = num(d.setsA), setsB = num(d.setsB), cur = null;
  if (status !== "Finished" && sets.length) {
    if (!setOver(sets[sets.length - 1])) cur = sets.pop();
    setsA = sets.filter(([a, b]) => a > b).length;
    setsB = sets.filter(([a, b]) => b > a).length;
  }
  return {
    id: d.id || "",
    day: d.date || "", time: d.time || "", nr: num(d.nr), court: d.court || "",
    teamARaw: d.teamA, teamBRaw: d.teamB,
    teamA: cleanTeam(d.teamA, d.category), teamB: cleanTeam(d.teamB, d.category),
    teamAShort: (d.teamAShort || "").trim(), teamBShort: (d.teamBShort || "").trim(),
    round: d.round || "", category: d.category, group: (d.group || "").toString().trim(), bestOf: num(d.bestOf),
    setsA, setsB, cur,
    pointsA: num(d.pointsA), pointsB: num(d.pointsB),
    sets, status,
    cards: Array.isArray(d.cards) ? d.cards : [],
    kitA: (d.kit && d.kit.A) || "", kitB: (d.kit && d.kit.B) || "",
    ref1: String((d.referees && d.referees.r1) || "").trim(), ref2: String((d.referees && d.referees.r2) || "").trim(),
  };
}

// Called by the Firestore subscription (see index.html) with the live list.
window.applyFsResults = function (list) {
  const map = {};
  for (const d of list || []) {
    const m = fsRowToMatch(d);
    if (m) map[m.nr] = m;
  }
  state.fsResults = map;
  remerge();
};

// The live-event pointer from Fistball Arena ({eventId,name,startsAt,...} or null).
// When set, the Live is in "event mode" (uses the DB, shows a countdown) even
// before any games exist.
window.applyLivePointer = function (p) {
  state.livePointer = p || null;
  if (p && p.name) { const n = document.querySelector(".event-name"); if (n) n.textContent = p.name; }
  remerge();
};

// Event picker, shown when more than one event is on Fistball Live.
window.renderEventSwitcher = function (events, currentId) {
  const el = $("eventSwitch");
  if (!el) return;
  const list = events || [];
  el.hidden = list.length < 2;
  el.innerHTML = list.length < 2 ? "" : list.map((e) =>
    `<button class="event-pill ${e.eventId === currentId ? "is-active" : ""}" data-eid="${esc(e.eventId)}">${esc(e.name || t("Event"))}${e.dates ? `<span class="event-pill-sub">${esc(e.dates)}</span>` : ""}</button>`).join("");
  el.querySelectorAll(".event-pill").forEach((b) => { b.onclick = () => window.selectLiveEvent && window.selectLiveEvent(b.dataset.eid); });
};

// Public event info from Arena: name, place, dates, startsAt, logos.
window.applyEventInfo = function (b) {
  state.eventInfo = b || null;
  if (b) {
    const nameEl = document.querySelector(".event-name");
    const subEl = document.querySelector(".event-sub");
    if (nameEl && b.name) nameEl.textContent = b.name;
    if (subEl) { const s = [b.place, b.dates].filter(Boolean).join(" · "); if (s) subEl.textContent = s; }
    const logosEl = document.getElementById("eventLogos");
    if (logosEl) {
      const urls = [];
      if (b.eventLogo && b.eventLogo.dataUrl) urls.push(b.eventLogo.dataUrl);
      for (const p of b.promoters || []) if (p && p.dataUrl) urls.push(p.dataUrl);
      logosEl.innerHTML = urls.map((u) => '<img src="' + u + '" alt="" />').join("");
    }
    // Event-defined classification point table (IFA / PAFA / custom). Empty →
    // matchPointsFor falls back to win 2 / loss 0.
    state.rules = rulesFromEventInfo() || state.rules;
  }
  // Re-render so imported cautions (b.cautions) reach the Cards tab; remerge
  // also refreshes the countdown from the new start date.
  remerge();
  loadWeather();
};

function isoToMs(iso) {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0).getTime() : null;
}
function eventStartMs() {
  // Ignore event info left over from the previously selected event (it is
  // replaced a moment after switching) — use the selected event's own date.
  const info = state.eventInfo && (!state.livePointer || !state.eventInfo.eventId || state.eventInfo.eventId === state.livePointer.eventId) ? state.eventInfo : null;
  const iso = (info && info.startsAt) || (state.livePointer && state.livePointer.startsAt);
  const fromInfo = isoToMs(iso);
  if (fromInfo) return fromInfo;
  const starts = state.matches.map(matchStartMs).filter((t) => t != null);
  return starts.length ? Math.min(...starts) : null;
}

// Merge the sheet matches with the live Firestore results (Firestore wins per
// match number), then recompute categories and re-render. Keeps sheet order,
// with any Firestore-only matches appended.
function remerge() {
  // Event mode: when Arena set a live event, the database is the source (full
  // fixture + live scores + countdown), even before any games exist. Otherwise
  // fall back to the sheet.
  const fsList = Object.values(state.fsResults);
  state.eventDriven = !!state.livePointer || fsList.length > 0;

  let matches;
  if (state.eventDriven) {
    matches = fsList;
    // Use the event's published point table (PAFA/IFA/custom); default only if none.
    state.rules = rulesFromEventInfo() || DEFAULT_RULES;
    // Cards come from the DB: live result cards + any imported cautions.
    state.cautions = buildCautions(fsList, state.eventInfo && state.eventInfo.cautions);
  } else {
    const byNr = new Map();
    for (const m of state.sheetMatches) byNr.set(m.nr, m);
    matches = [...byNr.values()];
  }
  // In event mode we render even with no games yet (countdown / empty state).
  if (!state.eventDriven && !matches.length) return;
  state.matches = matches;
  refreshRefereesTab();

  // Event set but no fixture yet → clear the views and show only the countdown.
  if (!matches.length) {
    state.categories = [];
    renderCategories();
    ["standings", "bracket", "matches", "cards"].forEach((id) => { const e = $(id); if (e) e.innerHTML = ""; });
    $("loading").hidden = true;
    $("updated").textContent = t("Not started");
    updateCountdown();
    return;
  }

  // Distinct categories in sheet order.
  const seen = new Set();
  const cats = [];
  for (const m of matches) if (!seen.has(m.category)) { seen.add(m.category); cats.push(m.category); }
  // Order by the defined category order, unknowns last (alphabetical).
  cats.sort((a, b) => orderIndex(a) - orderIndex(b) || a.localeCompare(b));
  state.categories = cats;
  refreshRankingTab();

  if (!state.activeCategory || !cats.includes(state.activeCategory)) {
    state.activeCategory = cats[0];
    localStorage.setItem("fb_category", state.activeCategory);
  }

  state.lastUpdated = new Date();
  $("updated").textContent = t("Updated {time}", { time: state.lastUpdated.toLocaleTimeString(loc(), { hour: "2-digit", minute: "2-digit" }) });
  $("loading").hidden = true;

  renderCategories();
  renderActiveView();
  updateCountdown();
}

/* ---------------------- Countdown (event not started yet) ---------------------- */
function matchStartMs(m) {
  const [dd, mm, yy] = String(m.day || "").split("/").map(Number);
  if (!dd) return null;
  const [h, mi] = String(m.time || "0:0").split(":").map(Number);
  return new Date(2000 + (yy || 0), (mm || 1) - 1, dd, h || 0, mi || 0).getTime();
}
let countdownTimer = null;
function updateCountdown() {
  const el = $("countdown");
  if (!el) return;
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; } // reset any prior clock
  const first = eventStartMs(); // event start date if set, else earliest game
  // Never count down once games have been played (e.g. a wrong start date).
  const started = state.matches.some((m) => m.status && m.status !== "Not Started");
  if (!(state.eventDriven && first && Date.now() < first) || started) { el.hidden = true; return; }
  const tick = () => {
    const diff = first - Date.now();
    if (diff <= 0) {
      el.hidden = true;
      if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
      renderActiveView();
      return;
    }
    const s = Math.floor(diff / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    el.innerHTML = `<span class="cd-label">${t("Event starts in")}</span>` +
      `<span class="cd-clock">${d}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s</span>`;
  };
  el.hidden = false;
  tick();
  countdownTimer = setInterval(tick, 1000);
}

function cacheData(text) {
  try { localStorage.setItem("fb_cache", text); } catch (_) {}
}

function showBanner(msg) {
  const b = $("banner");
  b.textContent = msg;
  b.hidden = false;
}

/* ---------------------- PWA install ---------------------- */

let deferredPrompt = null;
const isEmbedded = () => document.body.classList.contains("embedded");
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
const installDismissed = () => localStorage.getItem("fb_install_dismissed") === "1";

function showInstallModal(mode) { // mode: "prompt" | "ios"
  const m = $("installModal");
  if (!m || isEmbedded()) return;
  const go = $("installGo"), msg = $("installMsg");
  if (mode === "ios") {
    go.hidden = true;
    msg.innerHTML = t("Tap the <b>Share</b> button, then <b>“Add to Home Screen”</b> to install.");
  } else {
    go.hidden = false;
    msg.textContent = t("Install the app for one-tap access to live scores, standings, bracket and cards.");
  }
  m.hidden = false;
}
function hideInstallModal() { const m = $("installModal"); if (m) m.hidden = true; }

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $("installBtn").hidden = false;
  // Auto-invite once, unless already installed, dismissed, or embedded in Arena.
  if (!isStandalone() && !installDismissed() && !isEmbedded()) {
    setTimeout(() => showInstallModal("prompt"), 1200);
  }
});

// Header button re-opens the invite (native prompt if available, else iOS hint).
$("installBtn").onclick = () => showInstallModal(deferredPrompt ? "prompt" : (isIOS() ? "ios" : "prompt"));

$("installGo").onclick = async () => {
  hideInstallModal();
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $("installBtn").hidden = true;
};
$("installLater").onclick = () => { hideInstallModal(); localStorage.setItem("fb_install_dismissed", "1"); };
$("installBackdrop").onclick = () => hideInstallModal();

window.addEventListener("appinstalled", () => {
  hideInstallModal();
  $("installBtn").hidden = true;
  localStorage.setItem("fb_install_dismissed", "1");
});

// iOS Safari never fires beforeinstallprompt — invite once on first visit.
if (isIOS() && !isStandalone() && !installDismissed() && !isEmbedded()) {
  window.addEventListener("load", () => setTimeout(() => showInstallModal("ios"), 1500));
}

// --- Service worker: PROMPT to update ----------------------------------
// A new worker installs but waits. We show a "New version" toast; tapping it
// tells the worker to skipWaiting, then controllerchange reloads once.
function showUpdateToast(worker) {
  const el = document.getElementById("updateToast");
  if (!el || !worker) return;
  el.hidden = false;
  const btn = document.getElementById("updateBtn");
  if (btn) btn.onclick = async () => {
    btn.disabled = true;
    try { worker.postMessage("SKIP_WAITING"); } catch (_) {}
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
      if (window.caches) { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); }
    } catch (_) {}
    location.reload();
  };
}
if ("serviceWorker" in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register("sw.js");
      setInterval(() => reg.update().catch(() => {}), 60 * 1000); // learn about deploys while open
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateToast(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener("statechange", () => {
          if (nw.state === "installed" && navigator.serviceWorker.controller) showUpdateToast(reg.waiting || nw);
        });
      });
    } catch (_) { /* SW unavailable */ }
  });
}

/* ---------------------- Boot ---------------------- */

$("tabStandings").onclick = () => setView("standings");
$("tabBracket").onclick = () => setView("bracket");
$("tabMatches").onclick = () => setView("matches");
$("tabSchedule").onclick = () => setView("schedule");
{
  const ss = $("scheduleSearch");
  if (ss) ss.oninput = (e) => { state.scheduleQuery = e.target.value; renderSchedule(); };
}
$("tabCards").onclick = () => setView("cards");
$("tabUniforms").onclick = () => setView("uniforms");
$("tabTraining").onclick = () => setView("training");
$("tabReferees").onclick = () => setView("referees");
$("tabRanking").onclick = () => setView("ranking");
{
  const rs = $("refereeSearch");
  if (rs) rs.oninput = (e) => { state.refereeQuery = e.target.value; renderReferees(); };
}
$("tabVenueMap").onclick = () => setView("venuemap");
{
  const us = $("uniformSearch");
  if (us) us.oninput = (e) => { state.uniformQuery = e.target.value; renderUniforms(); };
}
$("refreshBtn").onclick = () => load(true);
window.I18N.applyStatic();
window.I18N.mountPicker($("langSel"), () => {
  refreshTabs();
  if (state.lastUpdated) $("updated").textContent = t("Updated {time}", { time: state.lastUpdated.toLocaleTimeString(loc(), { hour: "2-digit", minute: "2-digit" }) });
  renderCategories();
  renderActiveView();
  updateCountdown();
});
refreshTabs();
// A hidden extra tab saved as the last view → back to the spectator tabs.
if (EXTRA_TABS.some((t) => t.view === state.activeView && !state.extraTabs.includes(t.view))) state.activeView = "standings";
setView(state.activeView);

// initial cache paint for instant load, then network
const boot = localStorage.getItem("fb_cache");
if (boot) try { applyData(boot); } catch (_) {}
load(true);
setInterval(() => { if (!document.hidden) load(false); }, CONFIG.refreshMs);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(false); });
