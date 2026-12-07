import { apiClient } from "./client";

/** Kite full quote shape (fields vary by segment). */
export interface Quote {
  instrument_token?: number;
  last_price?: number;
  currency?: string;
  volume?: number;
  mark_price?: number;
  ohlc?: { open: number; high: number; low: number; close: number };
  /** Net change vs previous close (when provided by Kite). */
  net_change?: number;
  /** Sometimes percent change. */
  change?: number;
  [key: string]: unknown;
}

export const getQuote = async (symbol: string) => {
  const res = await apiClient.get<Quote>(`/api/market/quote/${encodeURIComponent(symbol)}`);
  return res.data;
};

export const getQuotesBatch = async (symbols: string[]): Promise<Record<string, Quote>> => {
  if (!symbols.length) return {};
  const res = await apiClient.post<Record<string, Quote>>("/api/market/quotes/batch", symbols);
  return res.data;
};

export interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** All intervals supported by Kite backend */
export type HistoricalInterval =
  | "minute"
  | "3minute"
  | "5minute"
  | "10minute"
  | "15minute"
  | "30minute"
  | "60minute"
  | "day";

export interface SmcZone {
  type: 'bullish' | 'bearish'
  top: number
  bottom: number
  mid?: number
  time?: string
  mitigated?: boolean
  in_zone?: boolean
  fill_pct?: number
  kind?: string
}

export interface SmcAnalysis {
  symbol: string
  interval: string
  candles_analyzed: number
  last_price: number
  last_time?: string
  signal: 'BUY' | 'SELL' | 'WAIT'
  bias: 'bullish' | 'bearish' | 'neutral' | string
  confidence: number
  fair_value_gaps: SmcZone[]
  order_blocks: SmcZone[]
  structure_events: Array<{ type: string; direction: string; time: string; level: number }>
  liquidity_sweeps: Array<{ type: string; time: string; swept_level: number; label?: string }>
  order_flow: {
    bias: string
    cumulative_delta: number
    last_bar_pressure: number
    absorption?: string | null
  }
  premium_discount: { zone: string; equilibrium: number; position_pct?: number }
  confluence: { bull_score: number; bear_score: number; reasons: string[]; entry_zone?: SmcZone | null }
  error?: string
  chart_candles?: Candle[]
  validation?: TradeValidation
}

export interface TradeValidation {
  signal: 'BUY' | 'SELL' | 'WAIT'
  trend: string
  agreement: number
  total_checks: number
  summary: string
  blockers: string[]
  checks: Array<{ id: string; name: string; status: string; value: number | string | null; detail: string; passed?: boolean }>
  quality: { as_of: string | null; stale: boolean; closed_bars: number; required_bars: number; forming_candles: number; invalid_rows: number; recent_gaps: number }
  levels: null | { reference: number; invalidation: number; target: number; risk_reward: number; risk_per_unit: number; next_obstacle: number | null }
}

export const getSmcAnalysis = async (
  symbol: string,
  interval: HistoricalInterval = '5minute',
  days = 180,
): Promise<SmcAnalysis> => {
  const crypto = /DELTA:|BTC|ETH|SOL|XAUT|PAXG|GOLD|XAU/i.test(symbol)
  const route = crypto ? 'crypto/analysis' : 'smc'
  const res = await apiClient.get<SmcAnalysis>(`/api/market/${route}/${encodeURIComponent(symbol)}`, {
    params: { interval, days },
  })
  return res.data
}

export const getHistorical = async (
  symbol: string,
  interval: HistoricalInterval = "day",
  days: number = 30
): Promise<Candle[]> => {
  const crypto = /DELTA:|BTC|ETH|SOL|XAUT|PAXG|GOLD|XAU/i.test(symbol)
  const path = crypto
    ? `/api/market/crypto/candles/${encodeURIComponent(symbol)}`
    : `/api/market/historical/${encodeURIComponent(symbol)}`
  const res = await apiClient.get<{ symbol: string; interval: string; candles: Candle[] }>(path, {
    params: { interval, days },
  })
  return res.data?.candles ?? []
}

export interface CryptoProduct {
  symbol: string
  label: string
  kind: "crypto" | "gold" | string
  description?: string
  contractType?: string
  productId?: number
}

export const getCryptoUniverse = async () => {
  const res = await apiClient.get<{ products: CryptoProduct[] }>("/api/market/crypto/universe")
  return res.data.products || []
}

export const getCryptoTickers = async (symbols?: string[]) => {
  const res = await apiClient.get<Record<string, Quote>>("/api/market/crypto/tickers", {
    params: symbols?.length ? { symbols: symbols.join(",") } : {},
  })
  return res.data
}

export interface SearchResult {
  tradingsymbol: string;
  exchange: string;
  name: string;
  instrument_token: number;
  key?: string;
}

export const searchInstruments = async (query: string, exchange?: string) => {
  const res = await apiClient.get<{ instruments: SearchResult[] }>(
    "/api/market/instruments/search",
    { params: { q: query, exchange } }
  );
  return res.data.instruments || [];
};

export interface InstrumentDetail {
  symbol: string;
  quote: { last_price?: number; volume?: number; ohlc?: { open: number; high: number; low: number; close: number } };
  week_52_high: number | null;
  week_52_low: number | null;
}

export const getInstrumentDetail = async (symbol: string) => {
  const res = await apiClient.get<InstrumentDetail>(`/api/market/detail/${encodeURIComponent(symbol)}`);
  return res.data;
};

export interface OptionChainResult {
  tradingsymbol: string;
  exchange: string;
  name: string;
  strike: number | null;
  instrument_type: "CE" | "PE";
  expiry: string;
  key: string;
  ltp?: number;
  moneyness?: "ITM" | "ATM" | "OTM";
}

/* ---------- Technical Snapshot ---------- */

export interface TechnicalIndicator {
  name: string;
  signal: "bullish" | "bearish" | "neutral";
  value: string;
}

export interface CandlePattern {
  name: string;
  time: string;
  type: "bullish" | "bearish" | "neutral";
}

export interface TechnicalSnapshot {
  symbol: string;
  ltp: number;
  change: number;
  change_pct: number;
  pivots: { pp: number; r1: number; r2: number; r3: number; s1: number; s2: number; s3: number };
  sentiment: { bullish: number; bearish: number; neutral: number; indicators: TechnicalIndicator[] };
  patterns: CandlePattern[];
  sma_crossover: {
    short_term: { status: string; sma5: number | null; sma20: number | null };
    long_term: { status: string; sma20: number | null; sma50: number | null };
  };
  rsi: { value: number | null; signal: string };
}

export const getTechnicals = async (symbol: string) => {
  const res = await apiClient.get<TechnicalSnapshot>(`/api/market/technicals/${encodeURIComponent(symbol)}`);
  return res.data;
};

export const searchOptionChain = async (
  q: string,
  underlying?: string,
  limit?: number
): Promise<{ options: OptionChainResult[]; underlying_ltp: number | null }> => {
  const params: Record<string, string | number> = { q };
  if (underlying) params.underlying = underlying;
  if (limit) params.limit = limit;
  const res = await apiClient.get<{ options: OptionChainResult[]; underlying_ltp: number | null }>(
    "/api/market/option-chain/search",
    { params }
  );
  return res.data;
};

/* ---------- Option Chain Table ---------- */

export interface OptionChainStrike {
  strike: number;
  is_atm: boolean;
  ce_ltp?: number | null;
  ce_oi?: number | null;
  ce_key?: string | null;
  ce_tradingsymbol?: string | null;
  ce_exchange?: string | null;
  ce_change?: number | null;
  pe_ltp?: number | null;
  pe_oi?: number | null;
  pe_key?: string | null;
  pe_tradingsymbol?: string | null;
  pe_exchange?: string | null;
  pe_change?: number | null;
}

export interface OptionChainTableResponse {
  underlying: string;
  spot: number | null;
  expiries: string[];
  expiry: string | null;
  strikes: OptionChainStrike[];
  lot_size: number;
}

export const getOptionChainTable = async (
  underlying: string,
  expiry?: string,
  maxStrikes = 20,
): Promise<OptionChainTableResponse> => {
  const params: Record<string, string | number> = { max_strikes: maxStrikes };
  if (expiry) params.expiry = expiry;
  const res = await apiClient.get<OptionChainTableResponse>(
    `/api/market/option-chain-table/${encodeURIComponent(underlying)}`,
    { params },
  );
  return res.data;
};

/* ---------- Option Legs Resolver ---------- */

export interface ResolvedLeg {
  tradingsymbol: string | null;
  exchange: string | null;
  key: string | null;
  strike: number;
  type: "CE" | "PE";
  quantity: number;
  expiry: string | null;
  lot_size: number;
  ltp: number | null;
}

export interface ResolveLegsResponse {
  underlying: string;
  spot: number;
  atm_strike: number;
  strike_interval: number;
  lot_size: number;
  nearest_expiry: string | null;
  legs: ResolvedLeg[];
}

export const resolveOptionLegs = async (
  underlying: string,
  legs: Array<{ type: string; strike_offset: number; quantity: number }>
): Promise<ResolveLegsResponse> => {
  const res = await apiClient.post<ResolveLegsResponse>("/api/market/option-legs/resolve", {
    underlying,
    legs,
  });
  return res.data;
};

export interface DeltaOrderTicket {
  symbol: string
  tickSize: string
  contractValue: number
  contractUnitCurrency: string | null
  quoteCurrency: string
  settlementCurrency: string | null
  linear: boolean
  tradable: boolean
  fresh: boolean
  lastPrice: number | null
  bid: number | null
  ask: number | null
}

export interface BookLevel { price: number; size: number; total: number }
export interface BookTrade { price: number; size: number; side: "BUY" | "SELL"; time: number }
export interface OrderBook {
  symbol: string
  bids: BookLevel[]
  asks: BookLevel[]
  trades: BookTrade[]
  updated_at: number | null
}

export const getCryptoOrderBook = async (symbol: string, depth = 12) =>
  (await apiClient.get<OrderBook>(`/api/market/crypto/book/${encodeURIComponent(symbol)}`, { params: { depth } })).data

export const getDeltaOrderTicket = async (symbol: string) =>
  (await apiClient.get<DeltaOrderTicket>(`/api/market/crypto/order-ticket/${encodeURIComponent(symbol)}`)).data
