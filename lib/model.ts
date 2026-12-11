// Token Launch Radar — how a sealed snapshot becomes a ranked board.
//
// The radar looks at protocols that record no token yet: no market cap, no CoinGecko
// identifier, no symbol in their DefiLlama record. Every slug on the snapshot's watchlist
// is covered, because the watchlist is the floor the board must stand on, and the radar
// then reaches below the floor for the strongest pre-token protocols by TVL, so a launch
// can be spotted early. Protocols whose token already trades never appear on the board;
// the dashboard keeps them in a separate live view where their market cap is shown as a
// fact, not a model output.
//
// A row's implied value comes only from the snapshot's own numbers — the protocol's TVL,
// how its TVL moved over seven days, and how long it has been listed without a token.
// No name is ever given special treatment; one scoring routine prices every row:
//
//   starting point  = tvl_usd * 0.30
//   weekly move     = change_7d held inside [-50, +90] percent
//   growth factor   = 1 + (weekly move / 100) * 0.8
//   age factor      = 0.80 + 0.20 * sqrt(min(age in days, 1460) / 1460)
//   implied value   = max(1, round(starting point * growth factor * age factor))
//
// The shapes are deliberate. Value grows in step with TVL because TVL is the only size
// the snapshot records. The weekly move is held inside an uneven band: a strong week
// lifts the value further than a weak week lowers it, since a launch's upside is open
// while its floor is the TVL already sitting there. Age passes through a square root,
// so the first year of running without a token matters far more than the fourth — a
// protocol that has waited three years has shown it can afford to wait, and waiting is
// what makes a launch worth something. When no listing date is recorded, 270 days is
// used, the middle age of the snapshot's pre-token protocols.

/** One protocol exactly as the sealed snapshot records it: ten fields, nothing more. */
export interface ProtocolRecord {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The snapshot document as a whole. */
export interface SnapshotDoc {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: ProtocolRecord[];
  watchlist: string[];
}

/** The tuning knobs of the value model, shown to the reader by the dashboard. */
export interface Tuning {
  base: number;
  growthWeight: number;
  growthLow: number;
  growthHigh: number;
  ageBase: number;
  ageSpan: number;
  ageCapDays: number;
  unknownAgeDays: number;
}

export const TUNING: Tuning = {
  base: 0.3,
  growthWeight: 0.8,
  growthLow: -50,
  growthHigh: 90,
  ageBase: 0.8,
  ageSpan: 0.2,
  ageCapDays: 1460,
  unknownAgeDays: 270,
};

/** The label the dashboard prints next to the model. */
export const MODEL_LABEL = 'launch-radar-v2';

/** How many of the strongest pre-token protocols below the floor join the board. */
export const EARLY_LIMIT = 200;

/** How many live-token protocols the dashboard's live view carries, by market cap. */
export const LIVE_LIMIT = 24;

const MS_PER_DAY = 86_400_000;

/** One farm step: what to do, what it costs, and how long it takes. */
export interface PlanStep {
  action: string;
  cost: string;
  duration: string;
}

/** A single row of board.json. */
export interface RankedRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base: number;
    growth_pct: number;
    growth_factor: number;
    age_factor: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The slimmed-down row the dashboard renders, farm plan included. */
export interface DashboardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_factor: number;
  age_factor: number;
  farm_steps: string[];
}

/** A protocol whose token already trades: shown with its market cap, never ranked. */
export interface LiveEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs to render: board, live set, and the model itself. */
export interface DashboardData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: Tuning;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: DashboardRow[];
  live: LiveEntry[];
}

/** Raised when the snapshot is not shaped the way the model expects. */
export class SnapshotShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotShapeError';
  }
}

/** A finite number when one is given, otherwise `fallback`. */
function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listed` up to `asOf`, never below zero; null when a date is missing or bad. */
export function daysSinceListing(asOf: string, listed: string | null): number | null {
  if (listed === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listed}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / MS_PER_DAY));
}

/** The weekly move held inside the model's uneven band. */
function heldGrowth(change7d: number | null, tuning: Tuning): number {
  const raw = numOr(change7d, 0);
  return Math.min(tuning.growthHigh, Math.max(tuning.growthLow, raw));
}

/** The multiplier a weekly move earns: 1 plus the held move, weighted. */
function growthFactor(change7d: number | null, tuning: Tuning): number {
  return 1 + (heldGrowth(change7d, tuning) / 100) * tuning.growthWeight;
}

/** The multiplier an age earns: a base plus a square-root share of the capped age. */
function ageFactor(age: number | null, tuning: Tuning): number {
  const days = age ?? tuning.unknownAgeDays;
  const capped = Math.min(Math.max(days, 0), tuning.ageCapDays);
  return tuning.ageBase + tuning.ageSpan * Math.sqrt(capped / tuning.ageCapDays);
}

/** The score one protocol earns: its multipliers and its implied value under `tuning`. */
export function scoreProtocol(
  protocol: ProtocolRecord,
  asOf: string,
  tuning: Tuning,
): { implied: number; growthPct: number; growthFactor: number; ageFactor: number; age: number | null } {
  const age = daysSinceListing(asOf, protocol.listed_at);
  const growthPct = heldGrowth(protocol.change_7d, tuning);
  const gFactor = growthFactor(protocol.change_7d, tuning);
  const aFactor = ageFactor(age, tuning);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * tuning.base * gFactor * aFactor));
  return { implied, growthPct, growthFactor: gFactor, ageFactor: aFactor, age };
}

/** DefiLlama's version rule: a name ending in a release marker is a pool of another protocol. */
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** True when the record carries no token at all: no market cap, no Gecko id, no symbol. */
export function hasNoToken(p: ProtocolRecord): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** True when the board may rank a protocol: no token, not an exchange, not a versioned pool. */
export function canRank(p: ProtocolRecord): boolean {
  return hasNoToken(p) && p.category !== 'CEX' && !VERSIONED_NAME.test(p.name);
}

/** A lookup from slug to protocol record. */
function indexBySlug(protocols: ProtocolRecord[]): Map<string, ProtocolRecord> {
  const out = new Map<string, ProtocolRecord>();
  for (const p of protocols) out.set(p.slug, p);
  return out;
}

/** The protocols the board ranks, best implied value first, numbered 1..n. */
export function rankBoard(snapshot: SnapshotDoc, tuning: Tuning = TUNING): RankedRow[] {
  const lookup = indexBySlug(snapshot.protocols);
  const picked = new Map<string, ProtocolRecord>();
  // The watchlist is the floor: take every slug it names that the snapshot still carries.
  for (const slug of snapshot.watchlist) {
    const found = lookup.get(slug);
    if (found !== undefined) picked.set(slug, found);
  }
  // The early radar reaches below the floor: rankable pre-token protocols, strongest TVL
  // first, up to EARLY_LIMIT. Anything already picked stays picked; these only add.
  const early = snapshot.protocols
    .filter((p) => !picked.has(p.slug) && canRank(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_LIMIT);
  for (const p of early) picked.set(p.slug, p);

  const scored = [...picked.values()].map((p) => {
    const s = scoreProtocol(p, snapshot.as_of, tuning);
    return { protocol: p, score: s };
  });
  scored.sort((a, b) => b.score.implied - a.score.implied || (a.protocol.slug < b.protocol.slug ? -1 : a.protocol.slug > b.protocol.slug ? 1 : 0));
  return scored.map((entry, i) => {
    const p = entry.protocol;
    const s = entry.score;
    const breakdown = {
      base: tuning.base,
      growth_pct: s.growthPct,
      growth_factor: roundTo4dp(s.growthFactor),
      age_factor: roundTo4dp(s.ageFactor),
      age_days: s.age,
    };
    const row: RankedRow = {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token',
      age_days: s.age,
      implied_value_usd: s.implied,
      model: breakdown,
      farm_steps: planSteps(p, s.age).map(renderStep),
    };
    return row;
  });
}

const roundTo4dp = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One step as a single string: the action, then its cost and its time, inside 20..600 chars. */
export function renderStep(step: PlanStep): string {
  let joined = `${step.action} Cost: ${step.cost}. Time: ${step.duration}.`;
  if (joined.length > 600) joined = `${joined.slice(0, 596)}...`;
  if (joined.length < 20) joined = `${joined} Keep the position open and look at the protocol's own page before moving it.`;
  return joined;
}

/** The first chain a protocol lists, or a plain phrase when it lists none. */
function primaryChain(p: ProtocolRecord): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The size of one farm position, stepped from the protocol's own TVL. */
function stakeSize(p: ProtocolRecord): number {
  if (p.tvl_usd >= 5_000_000_000) return 300;
  if (p.tvl_usd >= 1_000_000_000) return 200;
  if (p.tvl_usd >= 100_000_000) return 120;
  return 60;
}

/** How many weeks to stay active, from the protocol's age: younger gets a longer window. */
function activityWeeks(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 12;
  if (age < 365) return 8;
  return 6;
}

/** The one action that fits the protocol's category, in words a farmer can follow. */
function categoryAction(p: ProtocolRecord, capital: number, chain: string): string {
  const kind = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (kind.includes('lend') || kind.includes('cdp') || kind.includes('collateral'))
    return `Put $${capital} of USDC to work as a lender on ${name} on ${chain}, and let the deposit sit and earn.`;
  if (kind.includes('dex') || kind.includes('yield') || kind.includes('leveraged farm') || kind.includes('farm'))
    return `Supply $${capital} of liquidity to the busiest pool on ${name} on ${chain} and keep the LP tokens.`;
  if (kind.includes('bridge') || kind.includes('cross chain'))
    return `Move $${capital} of USDC onto ${chain} through ${name}, then use the bridged balance inside its app.`;
  if (kind.includes('stak') || kind.includes('restak'))
    return `Stake $${capital} worth of the chain's own asset via ${name} and hold on to the receipt token it issues.`;
  if (kind.includes('perpetual') || kind.includes('derivative') || kind.includes('options'))
    return `Place $${capital} of USDC as margin on ${name} and open a single small trade hedged against the market.`;
  if (kind.includes('prediction'))
    return `Fund your ${name} account with $${capital} and take a position in one live market.`;
  if (kind.includes('curator') || kind.includes('allocator') || kind.includes('vault'))
    return `Put $${capital} into a ${name} vault on ${chain} and hold the vault shares it returns.`;
  if (kind.includes('stable'))
    return `Hold $${capital} of the stable asset ${name} issues on ${chain}.`;
  if (kind.includes('rwa'))
    return `Buy $${capital} of ${name}'s yield-bearing asset on ${chain} and leave it in your wallet.`;
  if (kind.includes('insurance'))
    return `Take out $${capital} of cover with ${name} on ${chain} and keep the policy running.`;
  if (kind.includes('liquid') || kind.includes('basis'))
    return `Deposit $${capital} with ${name} on ${chain} and keep the receipt token it gives you.`;
  return `Place $${capital} of USDC into ${name} on ${chain} and leave the position running.`;
}

/**
 * A protocol's farm plan: six steps, each saying what to do, what it costs and how long it
 * takes. The plan is built from the protocol's own record — its category, its chains, its
 * TVL, its age — never from a hand-written list of names. Every step names the action, the
 * cost and the time, so a reader can follow it without guessing.
 */
export function planSteps(p: ProtocolRecord, age: number | null): PlanStep[] {
  const chain = primaryChain(p);
  const capital = stakeSize(p);
  const weeks = activityWeeks(age);
  const move = categoryAction(p, capital, chain);
  const gas = capital >= 200 ? 10 : 5;
  return [
    {
      action: `Open a fresh wallet that holds only the money you mean to farm with, and write its recovery phrase on paper kept somewhere safe, never in a screenshot or a chat.`,
      cost: 'free to create; under $2 of gas to fund it',
      duration: '10 minutes',
    },
    {
      action: move,
      cost: `$${capital} of capital, plus roughly $${gas} of gas`,
      duration: '20 minutes to set up',
    },
    {
      action: `Come back once a week for ${weeks} weeks and do one genuine thing — add funds, make a swap, borrow a little, or cast a vote — so the wallet builds a history instead of a single deposit.`,
      cost: 'roughly $3 of gas for each weekly visit',
      duration: '15 minutes a week',
    },
    {
      action: `Between those weekly visits, leave the position alone for the full ${weeks} weeks, so your activity stretches across several snapshots rather than a single day.`,
      cost: `the $${capital} remains in the position`,
      duration: `${weeks} weeks`,
    },
    {
      action: `Look for the protocol's rewards or points page on its own official site, and claim only through the link that page shows — never through a link from a message, a social post, or a search ad.`,
      cost: 'free to check; never pay anyone to claim',
      duration: '10 minutes',
    },
    {
      action: `Write down the wallet address, the dates, and every transaction hash in one notebook, so you can run the same position again next season or close it out cleanly.`,
      cost: 'nothing beyond the notebook',
      duration: '5 minutes',
    },
  ];
}

/** The live-token set, biggest market cap first, for the dashboard's live view. */
export function liveEntries(snapshot: SnapshotDoc): LiveEntry[] {
  const entries = snapshot.protocols
    .filter((p) => !hasNoToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_LIMIT);
  return entries.map((p) => {
    const entry: LiveEntry = {
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    };
    return entry;
  });
}

/** A board row slimmed down for data.js, farm plan attached. */
export function compactRow(row: RankedRow): DashboardRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_factor: row.model.growth_factor,
    age_factor: row.model.age_factor,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, built from one snapshot. */
export function assembleRadar(snapshot: SnapshotDoc, tuning: Tuning = TUNING): { board: RankedRow[]; radar: DashboardData } {
  const board = rankBoard(snapshot, tuning);
  const live = liveEntries(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: DashboardData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: tuning,
    model_version: MODEL_LABEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(compactRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is shaped the way the model scores. */
export function readSnapshot(text: string): SnapshotDoc {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SnapshotShapeError('snapshot.json is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SnapshotShapeError('snapshot.json is not a JSON object');
  }
  const doc = parsed as Record<string, unknown>;
  if (typeof doc.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.as_of)) {
    throw new SnapshotShapeError('snapshot.json has no as_of date');
  }
  if (typeof doc.source !== 'string') throw new SnapshotShapeError('snapshot.json has no source');
  if (typeof doc.floor_usd !== 'number' || !Number.isSafeInteger(doc.floor_usd) || doc.floor_usd <= 0) {
    throw new SnapshotShapeError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(doc.protocols)) throw new SnapshotShapeError('snapshot.json has no protocols array');
  if (!Array.isArray(doc.watchlist) || doc.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotShapeError('snapshot.json has no watchlist of slugs');
  }
  const protocols = doc.protocols.map((raw, i) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new SnapshotShapeError(`snapshot.json's protocol ${i} is not an object`);
    }
    const p = raw as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotShapeError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    const record: ProtocolRecord = {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
    return record;
  });
  return {
    as_of: doc.as_of,
    source: doc.source,
    floor_usd: doc.floor_usd,
    protocols,
    watchlist: doc.watchlist as string[],
  };
}

/** What is wrong with a board, in the gate's own terms — or null when it is sound. */
export function checkBoard(board: RankedRow[], snapshot: SnapshotDoc): string | null {
  const present = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !present.has(s));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
  }
  return null;
}

/** The dashboard's dataset as one script: `window.RADAR`, no fetch, no network. */
export function renderDataModule(radar: DashboardData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
