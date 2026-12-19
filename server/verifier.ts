import {
  getPendingSignals,
  getScannerConfig,
  getSignalChannel,
  getUserByTelegramId,
  updateSignalOutcome,
  type SignalRow,
  type SignalStatus,
} from './db.ts';
import { fetchCandles, isNxeConfigured } from './nxeClient.ts';

async function verifySignalBatch(telegramId?: string): Promise<{
  verifiedCount: number;
  results: Array<{ id: string; market_name: string; direction: string; status: SignalStatus }>;
}> {
  const pending = getPendingSignals(telegramId);
  if (pending.length === 0 || !isNxeConfigured()) {
    return { verifiedCount: 0, results: [] };
  }

  const config = getScannerConfig();
  const nowSec = Math.floor(Date.now() / 1000);
  // expiry_candle_time is the exact close timestamp of the entered candle (entry_candle_time + tfSec)
  const dueSignals = pending.filter((s) => nowSec >= s.expiry_candle_time);
  if (dueSignals.length === 0) {
    return { verifiedCount: 0, results: [] };
  }

  let verifiedCount = 0;
  const results: Array<{ id: string; market_name: string; direction: string; status: SignalStatus }> = [];
  const userMtgCache = new Map<string, boolean>();
  const channelMtgCache = new Map<string, boolean>();

  const isMtgEnabledForSignal = (sig: SignalRow): boolean => {
    if (config.allow_mtg1 !== 1) return false;
    if (sig.channel_id) {
      const chCached = channelMtgCache.get(sig.channel_id);
      if (chCached !== undefined) return chCached;
      const ch = getSignalChannel(sig.channel_id);
      const chEnabled = (ch?.allow_mtg ?? 1) === 1;
      channelMtgCache.set(sig.channel_id, chEnabled);
      return chEnabled;
    }
    const cached = userMtgCache.get(sig.telegram_id);
    if (cached !== undefined) return cached;
    const u = getUserByTelegramId(sig.telegram_id);
    const enabled = (u?.preferred_mtg ?? 1) === 1;
    userMtgCache.set(sig.telegram_id, enabled);
    return enabled;
  };

  const grouped = new Map<string, typeof dueSignals>();
  for (const sig of dueSignals) {
    const key = `${sig.market_symbol}::${sig.timeframe_sec}`;
    const list = grouped.get(key) || [];
    list.push(sig);
    grouped.set(key, list);
  }

  for (const [, sigList] of grouped.entries()) {
    const sample = sigList[0];
    try {
      const candleResp = await fetchCandles(sample.market_symbol, sample.timeframe_sec, 80);
      const candles = candleResp.candles;
      if (!candles || candles.length === 0) continue;

      for (const sig of sigList) {
        // Locate the actual entered candle (open time >= entry_candle_time)
        const tradeIdx = candles.findIndex((c) => c.time >= sig.entry_candle_time);
        if (tradeIdx === -1) continue;

        const tradeCandle = candles[tradeIdx];
        if (nowSec < tradeCandle.time + sig.timeframe_sec) continue;

        const closePrice = tradeCandle.close;
        const entryPrice = tradeCandle.open;

        let finalStatus: SignalStatus | null = null;
        let mtg1Used = 0;
        let mtg1Price: number | null = null;

        if (closePrice === entryPrice) {
          finalStatus = 'DRAW';
        } else if (
          (sig.direction === 'CALL' && closePrice > entryPrice) ||
          (sig.direction === 'PUT' && closePrice < entryPrice)
        ) {
          finalStatus = 'ACCURATE';
        } else if (isMtgEnabledForSignal(sig)) {
          const mtgCandle = candles[tradeIdx + 1];
          if (!mtgCandle || nowSec < mtgCandle.time + sig.timeframe_sec) {
            continue;
          }
          mtg1Used = 1;
          mtg1Price = mtgCandle.close;
          if (mtgCandle.close === mtgCandle.open) {
            finalStatus = 'DRAW';
          } else if (
            (sig.direction === 'CALL' && mtgCandle.close > mtgCandle.open) ||
            (sig.direction === 'PUT' && mtgCandle.close < mtgCandle.open)
          ) {
            finalStatus = 'MTG_1_ACCURATE';
          } else {
            finalStatus = 'UNSUCCESSFUL';
          }
        } else {
          finalStatus = 'UNSUCCESSFUL';
        }

        if (finalStatus) {
          updateSignalOutcome({
            id: sig.id,
            status: finalStatus,
            settlement_price: closePrice,
            mtg_1_used: mtg1Used,
            mtg_1_price: mtg1Price,
          });
          verifiedCount += 1;
          results.push({
            id: sig.id,
            market_name: sig.market_name,
            direction: sig.direction,
            status: finalStatus,
          });
        }
      }
    } catch {
      // Skip batch on transient upstream error
    }
  }

  return { verifiedCount, results };
}

export async function verifySignalsForUser(telegramId: string) {
  return verifySignalBatch(telegramId);
}

export async function verifyAllPendingSignals() {
  return verifySignalBatch(undefined);
}
