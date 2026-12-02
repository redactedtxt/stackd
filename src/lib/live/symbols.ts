import { ASSET_MAP } from '../../data/assets';

// ---------------------------------------------------------------------------
// Which prices are real? Each symbol on the trade screen gets a source:
//
//   crypto            → Alpaca, always (crypto data needs no API key)
//   US stocks & ETFs  → Alpaca when the user has connected keys, otherwise
//                       the simulator (so the public demo still works)
//   XEQT              → the simulator: it trades on the TSX, which Alpaca
//                       doesn't cover
//   any other ticker  → Alpaca only; without keys there's nothing to price it
//
// The UI badges every quote with its source so real and simulated prices
// are never confused.
// ---------------------------------------------------------------------------

export type QuoteSource = 'alpaca' | 'sim';

/** Stackd assets that aren't listed on a US exchange. */
const NON_US = new Set(['XEQT']);

export function isCrypto(symbol: string): boolean {
  return ASSET_MAP[symbol]?.type === 'crypto';
}

export function isKnownAsset(symbol: string): boolean {
  return symbol in ASSET_MAP;
}

export function sourceFor(symbol: string, hasKeys: boolean): QuoteSource | null {
  if (isCrypto(symbol)) return 'alpaca';
  if (NON_US.has(symbol)) return 'sim';
  if (hasKeys) return 'alpaca';
  return isKnownAsset(symbol) ? 'sim' : null;
}

/** Crypto trades in fractions; stocks in whole shares (like most brokers). */
export function allowsFractional(symbol: string): boolean {
  return isCrypto(symbol);
}

export function assetLabel(symbol: string): string {
  return ASSET_MAP[symbol]?.name ?? symbol;
}

/** Normalise user input: "aapl " → "AAPL"; null if it can't be a ticker. */
export function normalizeTicker(input: string): string | null {
  const s = input.trim().toUpperCase();
  return /^[A-Z][A-Z0-9.]{0,9}$/.test(s) ? s : null;
}
