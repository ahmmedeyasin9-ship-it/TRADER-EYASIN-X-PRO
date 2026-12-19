import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  adminActivateMembership,
  adminChangePlan,
  adminExtendMembership,
  adminListPaymentRecords,
  adminRejectPayment,
  adminSearchUsers,
  adminSuspendMembership,
  BOT_EMOJI_SLOTS,
  clearUserSignalsHistory,
  createPaymentRequest,
  deleteBotCustomEmoji,
  deleteSignalChannel,
  extractCustomEmojiId,
  FREE_DAILY_LIMITS,
  getBotCustomEmojis,
  getBotMessageTemplateCatalog,
  getBotSetting,
  getRecentUnsuccessfulSymbols,
  getScannerConfig,
  getSignalChannel,
  getUserByTelegramId,
  getUserDailyQuota,
  getUserPayments,
  getUserSignals,
  getUserStats,
  incrementUserAiScanCount,
  insertSignal,
  listSignalChannels,
  MEMBERSHIP_PLANS,
  resetAllBotMessageTemplates,
  resetBotCustomEmojis,
  resetBotMessageTemplate,
  setBotCustomEmoji,
  setBotMessageTemplate,
  setBotSetting,
  updateScannerConfig,
  updateSignalChannelSettings,
  updateUserPreferences,
  upsertTelegramUser,
  type MembershipPlan,
} from './server/db.ts';
import {
  claimAdminPasscode,
  getAdminClaimStatus,
  requireActiveMembership,
  requireAdminAuth,
  requireSignalAccess,
  requireUserAuth,
  signSessionToken,
  verifyAdminPasscode,
  verifyTelegramInitData,
} from './server/auth.ts';
import {
  analyzeChartScreenshotWithFallback,
  getGeminiDiagnostics,
  isGeminiConfigured,
  testGeminiConnection,
  verifyLiveSignalWithGemini,
} from './server/aiChartScan.ts';
import { getEconomicCalendar } from './server/newsService.ts';
import {
  fetchCandles,
  fetchMarkets,
  fetchMultiCandles,
  isNxeConfigured,
  NxeConfigError,
} from './server/nxeClient.ts';
import {
  analyzeMarketCandles,
  buildSignalScreenshot,
  formatTimeframeLabel,
  getHigherTimeframeSec,
  runDeepMultiPassAnalysis,
  type MarketAnalysisDiagnostics,
} from './server/analyzer.ts';
import {
  addOrVerifyTelegramChannel,
  autoDiscoverAndPopulatePremiumEmojis,
  bumpChannelSessionEpoch,
  closeChannelSession,
  getBotOwnerId,
  getTelegramBotStatus,
  getTelegramWebhookSecret,
  handleTelegramUpdate,
  importCustomEmojiPackFromInput,
  initTelegramBot,
  isBotOwner,
  setBotOwnerId,
  startChannelSession,
  testBotMessageTemplateInTelegram,
  testCustomEmojiInTelegram,
  triggerImmediateChannelSignal,
  verifyTelegramCustomEmoji,
} from './server/telegramBot.ts';
import { verifySignalsForUser } from './server/verifier.ts';

const ALLOWED_TIMEFRAMES = new Set([30, 60, 120, 300, 900, 3600]);

function sanitizeTimeframe(input: unknown): number {
  const num = Number(input);
  if (ALLOWED_TIMEFRAMES.has(num)) return num;
  return 60;
}

function computeNextEntryCandleSec(latestCandleTimeSec: number, tfSec: number, nowSec: number): number {
  const safeTf = Math.max(30, tfSec);
  const fromCandle = latestCandleTimeSec > 0 ? latestCandleTimeSec + safeTf : 0;
  const fromClock = Math.ceil((nowSec + 1) / safeTf) * safeTf;
  let nextOpen = Math.max(fromCandle, fromClock);
  if (nextOpen - nowSec <= 2) {
    nextOpen += safeTf;
  }
  return nextOpen;
}

function handleApiError(res: express.Response, err: unknown): void {
  if (err instanceof NxeConfigError) {
    res.status(503).json({
      ok: false,
      error: err.message,
      code: err.code,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({ ok: false, error: msg });
}

function serializeDiagnostics(d: MarketAnalysisDiagnostics) {
  return {
    symbol: d.symbol,
    name: d.name,
    marketType: d.marketType,
    payout: d.payout,
    price: d.price,
    precision: d.precision,
    timeframeSec: d.timeframeSec,
    timeframeLabel: d.timeframeLabel,
    direction: d.direction,
    score: d.score,
    directionalMargin: d.directionalMargin,
    category: d.category,
    qualified: d.qualified,
    rejectionReasons: d.rejectionReasons,
    freshness: d.freshness,
    completeness: d.completeness,
    breakdown: d.breakdown,
    indicators: d.indicators,
    strategyMatrix: d.strategyMatrix,
    supportingEvidence: d.supportingEvidence,
  };
}

async function createServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '12mb' }));

  // Public system configuration & plans
  app.get('/api/config', (_req, res) => {
    const cfg = getScannerConfig();
    res.json({
      ok: true,
      brand: 'TRADER EYASIN X PRO',
      developer: '@tradereyasin7',
      nxeConfigured: isNxeConfigured(),
      geminiConfigured: isGeminiConfigured(),
      gemini: getGeminiDiagnostics(),
      telegramBot: getTelegramBotStatus(),
      plans: MEMBERSHIP_PLANS,
      freeLimits: FREE_DAILY_LIMITS,
      scannerConfig: {
        minScore: cfg.min_score,
        sureShotMinScore: cfg.sure_shot_min_score,
        minPayout: cfg.min_payout,
        minCandles: cfg.min_candles,
        allowMtg1: cfg.allow_mtg1 === 1,
        otcStrictMode: cfg.otc_strict_mode === 1,
        lossCooldownMin: cfg.loss_cooldown_min,
        paymentGatewayMode: cfg.payment_gateway_mode,
      },
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      gemini: getGeminiDiagnostics(),
      telegramBot: getTelegramBotStatus(),
    });
  });

  app.post('/api/telegram/webhook', async (req, res) => {
    try {
      const expectedSecret = getTelegramWebhookSecret();
      const gotSecret = req.headers['x-telegram-bot-api-secret-token'];
      if (process.env.TELEGRAM_WEBHOOK_URL?.trim() && expectedSecret && gotSecret !== expectedSecret) {
        res.status(401).json({ ok: false });
        return;
      }
      await handleTelegramUpdate(req.body || {});
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // Telegram Mini App / Web Profile Auth
  app.post('/api/auth/telegram', (req, res) => {
    try {
      const { initData, telegram_id, username, first_name, last_name, photo_url } = req.body || {};

      let resolvedUser: {
        telegram_id: string;
        username?: string | null;
        first_name?: string | null;
        last_name?: string | null;
        photo_url?: string | null;
      };

      if (typeof initData === 'string' && initData.trim().length > 0) {
        const verified = verifyTelegramInitData(initData);
        if (!verified.valid || !verified.user) {
          res.status(401).json({ ok: false, error: 'Invalid Telegram WebApp signature' });
          return;
        }
        resolvedUser = {
          telegram_id: String(verified.user.id),
          username: verified.user.username ?? null,
          first_name: verified.user.first_name ?? null,
          last_name: verified.user.last_name ?? null,
          photo_url: verified.user.photo_url ?? null,
        };
      } else {
        const cleanId = typeof telegram_id === 'string' ? telegram_id.trim() : String(telegram_id ?? '').trim();
        if (!/^\d{4,18}$/.test(cleanId)) {
          res.status(400).json({
            ok: false,
            error: 'Valid numeric Telegram User ID (4-18 digits) is required.',
          });
          return;
        }
        const cleanUsername =
          typeof username === 'string' && username.trim().length > 0
            ? username.trim().replace(/^@+/, '').slice(0, 48)
            : null;
        const cleanFirst =
          typeof first_name === 'string' && first_name.trim().length > 0
            ? first_name.trim().slice(0, 64)
            : null;

        resolvedUser = {
          telegram_id: cleanId,
          username: cleanUsername,
          first_name: cleanFirst,
          last_name: typeof last_name === 'string' ? last_name.trim().slice(0, 64) : null,
          photo_url: typeof photo_url === 'string' && /^https?:\/\//.test(photo_url) ? photo_url.slice(0, 300) : null,
        };
      }

      const user = upsertTelegramUser(resolvedUser);
      const token = signSessionToken(user.telegram_id, 'user');
      const stats = getUserStats(user.telegram_id);
      const payments = getUserPayments(user.telegram_id);
      const quota = getUserDailyQuota(user);

      res.json({
        ok: true,
        token,
        user: { ...user, isAdmin: isBotOwner(user.telegram_id) },
        stats,
        payments,
        quota,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // User Profile & Live Stats
  app.get('/api/profile', requireUserAuth, async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      await verifySignalsForUser(userId);
      const user = getUserByTelegramId(userId);
      if (!user) {
        res.status(404).json({ ok: false, error: 'User not found' });
        return;
      }
      const stats = getUserStats(userId);
      const payments = getUserPayments(userId);
      const signals = getUserSignals(userId, 50);
      const quota = getUserDailyQuota(user);
      res.json({
        ok: true,
        user: { ...user, isAdmin: isBotOwner(user.telegram_id) },
        stats,
        payments,
        signals,
        quota,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // User Preferences (Gemini AI Engine ON/OFF, language, timeframe)
  app.put('/api/user/preferences', requireUserAuth, (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const body = req.body || {};
      const updated = updateUserPreferences(userId, {
        preferred_lang: body.preferred_lang === 'bn' ? 'bn' : body.preferred_lang === 'en' ? 'en' : undefined,
        preferred_tf: typeof body.preferred_tf === 'number' ? body.preferred_tf : undefined,
        preferred_market_filter:
          body.preferred_market_filter === 'OTC' || body.preferred_market_filter === 'REAL' || body.preferred_market_filter === 'ALL'
            ? body.preferred_market_filter
            : undefined,
        preferred_mtg: typeof body.preferred_mtg === 'number' ? body.preferred_mtg : undefined,
        gemini_enabled:
          typeof body.gemini_enabled === 'boolean'
            ? body.gemini_enabled
              ? 1
              : 0
            : typeof body.gemini_enabled === 'number'
              ? body.gemini_enabled
              : undefined,
      });
      if (!updated) {
        res.status(404).json({ ok: false, error: 'User not found' });
        return;
      }
      res.json({
        ok: true,
        user: { ...updated, isAdmin: isBotOwner(updated.telegram_id) },
        gemini: getGeminiDiagnostics(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // User-accessible AI Engine Connection Check (Never exposes any keys)
  app.post('/api/user/gemini-test', requireUserAuth, async (_req, res) => {
    try {
      const result = await testGeminiConnection();
      res.json({ ...result, gemini: getGeminiDiagnostics() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Live Market List (available OTC & Real pairs + payouts)
  app.get('/api/markets', requireUserAuth, async (_req, res) => {
    try {
      const data = await fetchMarkets();
      res.json({ ok: true, activeAsset: data.activeAsset, markets: data.markets });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Live Candlestick Stream for Real Chart View (no signal quota consumed)
  app.get('/api/candles', requireUserAuth, async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
      const tfSec = sanitizeTimeframe(req.query.tf || 60);
      const limit = Math.max(30, Math.min(120, Number(req.query.limit || 70)));
      const { activeAsset, markets } = await fetchMarkets();
      const targetMarket =
        (symbol ? markets.find((m) => m.symbol === symbol) : null) ??
        markets.find((m) => m.symbol === activeAsset) ??
        markets.slice().sort((a, b) => b.payout - a.payout)[0];

      if (!targetMarket) {
        res.status(404).json({ ok: false, error: 'No markets currently available from feed.' });
        return;
      }

      const candleResp = await fetchCandles(targetMarket.symbol, tfSec, limit);
      const config = getScannerConfig();
      const analysis = analyzeMarketCandles({
        market: targetMarket,
        candles: candleResp.candles,
        precision: candleResp.precision,
        currentPrice: candleResp.price,
        tfSec,
        config,
      });

      const latest = analysis.candles[analysis.candles.length - 1];
      const nowSec = Math.floor(Date.now() / 1000);
      const rawServerSec =
        typeof candleResp.server_time === 'number' && Number.isFinite(candleResp.server_time)
          ? candleResp.server_time
          : nowSec;
      const serverSec = Math.abs(rawServerSec - nowSec) <= 300 ? Math.floor(rawServerSec) : nowSec;
      const remainingSec =
        typeof candleResp.remaining_sec === 'number' && Number.isFinite(candleResp.remaining_sec)
          ? Math.max(0, Math.min(tfSec, Math.round(candleResp.remaining_sec)))
          : latest && serverSec >= latest.time && serverSec < latest.time + tfSec
            ? Math.max(0, Math.round(latest.time + tfSec - serverSec))
            : tfSec - (serverSec % tfSec);
      const candleEndSec = serverSec + remainingSec;

      res.json({
        ok: true,
        market: targetMarket,
        timeframeSec: tfSec,
        timeframeLabel: formatTimeframeLabel(tfSec),
        precision: candleResp.precision,
        price: candleResp.price || latest?.close || 0,
        remainingSec,
        serverTimeSec: serverSec,
        candleEndSec,
        fresh: analysis.freshness.fresh,
        lagSeconds: analysis.freshness.lagSeconds,
        candles: analysis.candles,
        ema9Series: analysis.ema9Series,
        ema21Series: analysis.ema21Series,
        supportLevel: analysis.indicators.supportLevel,
        resistanceLevel: analysis.indicators.resistanceLevel,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Live Economic Calendar News (ForexFactory real data, BD UTC+6 times)
  app.get('/api/news', async (req, res) => {
    try {
      const refresh = req.query.refresh === '1';
      const calendar = await getEconomicCalendar(refresh);
      res.json({ ok: true, ...calendar });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Hybrid Chart Screenshot Analysis (Gemini Vision AI + Built-in Local Quant Engine Fallback)
  app.post('/api/scanner/ai-scan', requireUserAuth, requireActiveMembership, async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/png';
      const engineMode = req.body?.engineMode === 'LOCAL' ? 'LOCAL' : 'AUTO';
      const optionalSymbol = typeof req.body?.optionalSymbol === 'string' ? req.body.optionalSymbol.trim() : undefined;
      const optionalTfSec = typeof req.body?.optionalTfSec === 'number' ? req.body.optionalTfSec : undefined;
      const localMetrics = req.body?.localMetrics && typeof req.body.localMetrics === 'object' ? req.body.localMetrics : undefined;

      if (!imageBase64) {
        res.status(400).json({ ok: false, error: 'Chart screenshot image is required.' });
        return;
      }
      const reqUser = getUserByTelegramId(userId);
      const userGeminiEnabled = reqUser?.gemini_enabled === 1;
      const analysis = await analyzeChartScreenshotWithFallback({
        base64Data: imageBase64,
        mimeType,
        engineMode,
        geminiEnabled: userGeminiEnabled,
        optionalSymbol,
        optionalTfSec,
        localMetrics,
      });
      incrementUserAiScanCount(userId);
      const userRow = getUserByTelegramId(userId);
      const stats = getUserStats(userId);
      res.json({
        ok: true,
        analysis,
        stats,
        quota: userRow ? getUserDailyQuota(userRow) : undefined,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Submit Manual Membership Activation Request (No fake instant payment confirmation)
  app.post('/api/membership/request', requireUserAuth, (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const { plan, reference_code, notes } = req.body || {};
      if (plan !== 'WEEKLY' && plan !== 'MONTHLY') {
        res.status(400).json({ ok: false, error: 'Plan must be WEEKLY ($7) or MONTHLY ($15).' });
        return;
      }
      const cleanRef =
        typeof reference_code === 'string' && reference_code.trim().length > 0
          ? reference_code.trim().slice(0, 80)
          : null;
      const cleanNotes =
        typeof notes === 'string' && notes.trim().length > 0 ? notes.trim().slice(0, 240) : null;

      const record = createPaymentRequest({
        telegram_id: userId,
        plan,
        reference_code: cleanRef,
        notes: cleanNotes,
        provider: getScannerConfig().payment_gateway_mode,
      });

      res.json({
        ok: true,
        payment: record,
        message:
          'Activation request logged as PENDING_VERIFICATION. Contact @tradereyasin7 with your Telegram User ID and payment reference for manual activation.',
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Multi-Market Auto Scanner (Free Plan: 5 Live/day, Paid: Unlimited)
  app.post('/api/scanner/auto', requireUserAuth, requireSignalAccess('LIVE'), async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const tfSec = sanitizeTimeframe(req.body?.tfSec);
      const marketFilter = req.body?.marketFilter === 'OTC' || req.body?.marketFilter === 'REAL' ? req.body.marketFilter : 'ALL';
      const recordTopSignal = req.body?.recordTopSignal !== false;

      const config = getScannerConfig();
      const { markets } = await fetchMarkets();
      const filteredMarkets = markets
        .filter((m) => (marketFilter === 'ALL' ? true : m.marketType === marketFilter))
        .sort((a, b) => b.payout - a.payout);

      if (filteredMarkets.length === 0) {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          scannedCount: 0,
          qualifiedCount: 0,
          selectedSignal: null,
          screenshotSvg: null,
          candles: [],
          candidates: [],
          reason: `No ${marketFilter} markets are currently available from the feed.`,
        });
        return;
      }

      const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
      const analyses = await runDeepMultiPassAnalysis({
        markets: filteredMarkets,
        tfSec,
        config,
        fetchMultiCandlesFn: fetchMultiCandles,
        recentLossMap,
        candleLimit: 150,
        htfShortlistCount: 10,
      });

      const qualifiedList = analyses.filter((a) => a.qualified && a.direction !== 'NEUTRAL');
      const fallbackBest =
        qualifiedList[0] ??
        (config.otc_strict_mode === 1
          ? null
          : analyses.find(
              (a) =>
                !recentLossMap.has(a.symbol) &&
                a.direction !== 'NEUTRAL' &&
                a.freshness.fresh &&
                a.completeness.valid &&
                a.indicators.volatilityRegime !== 'DEAD_FLAT' &&
                a.indicators.atrRatio <= 2.8 &&
                a.directionalMargin >= 8 &&
                a.payout >= Math.max(40, config.min_payout - 10) &&
                a.score >= Math.max(60, config.min_score - 12),
            ) ?? null);
      const best = fallbackBest;

      if (!best || best.direction === 'NEUTRAL') {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          scannedCount: analyses.length,
          qualifiedCount: 0,
          selectedSignal: null,
          screenshotSvg: null,
          candles: [],
          candidates: analyses.slice(0, 15).map(serializeDiagnostics),
          reason:
            'No market passed all 75-strategy, real-HTF, consensus, and OTC-algorithm quality gates right now.',
        });
        return;
      }

      const autoUser = getUserByTelegramId(userId);
      let selectedBest = best;
      const aiCheck1 = await verifyLiveSignalWithGemini(selectedBest, 'AUTO', {
        geminiEnabled: autoUser?.gemini_enabled === 1,
      });
      if (aiCheck1.contradicted && qualifiedList.length > 1) {
        const backupCandidate = qualifiedList[1];
        if (backupCandidate && backupCandidate.direction !== 'NEUTRAL') {
          const aiCheck2 = await verifyLiveSignalWithGemini(backupCandidate, 'AUTO', {
            geminiEnabled: autoUser?.gemini_enabled === 1,
          });
          if (!aiCheck2.contradicted) {
            selectedBest = backupCandidate;
          }
        }
      }

      if (selectedBest.direction === 'NEUTRAL') {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          scannedCount: analyses.length,
          qualifiedCount: 0,
          selectedSignal: null,
          screenshotSvg: null,
          candles: [],
          candidates: analyses.slice(0, 15).map(serializeDiagnostics),
          reason: 'No market passed all 75-strategy, real-HTF, consensus, and OTC-algorithm quality gates right now.',
        });
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const entryTime = computeNextEntryCandleSec(selectedBest.freshness.latestCandleTime || 0, tfSec, nowSec);
      const signalId = `SIG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const screenshotSvg = buildSignalScreenshot(selectedBest, signalId, entryTime);

      let signalRecord = null;
      if (recordTopSignal) {
        signalRecord = insertSignal({
          id: signalId,
          telegram_id: userId,
          mode: 'AUTO',
          market_symbol: selectedBest.symbol,
          market_name: selectedBest.name,
          market_type: selectedBest.marketType,
          direction: selectedBest.direction,
          timeframe_sec: tfSec,
          timeframe_label: selectedBest.timeframeLabel,
          reference_price: selectedBest.price,
          precision: selectedBest.precision,
          payout: selectedBest.payout,
          score: selectedBest.score,
          category: selectedBest.category,
          indicators_json: JSON.stringify({
            breakdown: selectedBest.breakdown,
            indicators: selectedBest.indicators,
            supportingEvidence: selectedBest.supportingEvidence,
            freshness: selectedBest.freshness,
            completeness: selectedBest.completeness,
          }),
          screenshot_svg: screenshotSvg,
          entry_candle_time: entryTime,
          expiry_candle_time: entryTime + tfSec,
          status: 'PENDING_VERIFICATION',
          created_at: Date.now(),
        });
      }

      const userRow = getUserByTelegramId(userId);
      res.json({
        ok: true,
        status: 'SIGNAL_FOUND',
        scannedCount: analyses.length,
        qualifiedCount: qualifiedList.length,
        entryCandleTime: entryTime,
        serverTimeSec: nowSec,
        selectedSignal: serializeDiagnostics(selectedBest),
        screenshotSvg,
        candles: selectedBest.candles,
        ema9Series: selectedBest.ema9Series,
        ema21Series: selectedBest.ema21Series,
        signalRecord,
        quota: userRow ? getUserDailyQuota(userRow) : undefined,
        candidates: analyses.slice(0, 15).map(serializeDiagnostics),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Manual Pair Analysis (Free Plan: 5 Live/day, Paid: Unlimited)
  app.post('/api/scanner/manual', requireUserAuth, requireSignalAccess('LIVE'), async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : '';
      if (!symbol) {
        res.status(400).json({ ok: false, error: 'Market symbol is required' });
        return;
      }
      const tfSec = sanitizeTimeframe(req.body?.tfSec);
      const recordSignal = req.body?.recordSignal !== false;
      const config = getScannerConfig();

      const { markets } = await fetchMarkets();
      const market = markets.find((m) => m.symbol === symbol);
      if (!market) {
        res.status(404).json({ ok: false, error: `Market ${symbol} not found in live feed.` });
        return;
      }

      const higherTf = getHigherTimeframeSec(tfSec);
      const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
      const [candleResp, htfResp] = await Promise.all([
        fetchCandles(symbol, tfSec, 150),
        fetchCandles(symbol, higherTf, 70).catch(() => null),
      ]);
      const analysis = analyzeMarketCandles({
        market,
        candles: candleResp.candles,
        precision: candleResp.precision,
        currentPrice: candleResp.price,
        tfSec,
        config,
        higherTfCandles: htfResp?.candles,
        cooldownLossAtMs: recentLossMap.get(symbol),
      });

      const nowSec = Math.floor(Date.now() / 1000);
      const entryTime = computeNextEntryCandleSec(analysis.freshness.latestCandleTime || 0, tfSec, nowSec);
      const signalId = `MAN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const screenshotSvg = analysis.direction !== 'NEUTRAL' ? buildSignalScreenshot(analysis, signalId, entryTime) : null;

      if (!analysis.qualified || analysis.direction === 'NEUTRAL') {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          serverTimeSec: nowSec,
          selectedSignal: serializeDiagnostics(analysis),
          screenshotSvg,
          candles: analysis.candles,
          ema9Series: analysis.ema9Series,
          ema21Series: analysis.ema21Series,
          signalRecord: null,
          reason: analysis.rejectionReasons.join(' · ') || 'No clear directional edge.',
        });
        return;
      }

      const manualUser = getUserByTelegramId(userId);
      await verifyLiveSignalWithGemini(analysis, 'MANUAL', { geminiEnabled: manualUser?.gemini_enabled === 1 });

      const finalNowSec = Math.floor(Date.now() / 1000);
      const finalEntryTime = computeNextEntryCandleSec(analysis.freshness.latestCandleTime || 0, tfSec, finalNowSec);
      const finalScreenshotSvg = buildSignalScreenshot(analysis, signalId, finalEntryTime);
      let signalRecord = null;
      if (recordSignal) {
        signalRecord = insertSignal({
          id: signalId,
          telegram_id: userId,
          mode: 'MANUAL',
          market_symbol: analysis.symbol,
          market_name: analysis.name,
          market_type: analysis.marketType,
          direction: analysis.direction,
          timeframe_sec: tfSec,
          timeframe_label: analysis.timeframeLabel,
          reference_price: analysis.price,
          precision: analysis.precision,
          payout: analysis.payout,
          score: analysis.score,
          category: analysis.category,
          indicators_json: JSON.stringify({
            breakdown: analysis.breakdown,
            indicators: analysis.indicators,
            supportingEvidence: analysis.supportingEvidence,
            freshness: analysis.freshness,
            completeness: analysis.completeness,
          }),
          screenshot_svg: finalScreenshotSvg,
          entry_candle_time: finalEntryTime,
          expiry_candle_time: finalEntryTime + tfSec,
          status: 'PENDING_VERIFICATION',
          created_at: Date.now(),
        });
      }

      const userRow = getUserByTelegramId(userId);
      res.json({
        ok: true,
        status: 'SIGNAL_FOUND',
        entryCandleTime: finalEntryTime,
        serverTimeSec: finalNowSec,
        selectedSignal: serializeDiagnostics(analysis),
        screenshotSvg: finalScreenshotSvg,
        candles: analysis.candles,
        ema9Series: analysis.ema9Series,
        ema21Series: analysis.ema21Series,
        signalRecord,
        quota: userRow ? getUserDailyQuota(userRow) : undefined,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Future Multi-Timeframe Confluence Analysis (Free Plan: 2 Future/day, Paid: Unlimited)
  app.post('/api/scanner/future', requireUserAuth, requireSignalAccess('FUTURE'), async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const tfSec = sanitizeTimeframe(req.body?.tfSec || 60);
      const higherTf = tfSec >= 900 ? 3600 : tfSec >= 300 ? 900 : 300;
      const marketFilter = req.body?.marketFilter === 'OTC' || req.body?.marketFilter === 'REAL' ? req.body.marketFilter : 'ALL';
      const symbolFilter = typeof req.body?.symbol === 'string' && req.body.symbol.trim() ? req.body.symbol.trim() : null;
      const recordSignal = req.body?.recordSignal !== false;

      const config = getScannerConfig();
      const { markets } = await fetchMarkets();
      const targetMarkets = symbolFilter
        ? markets.filter((m) => m.symbol === symbolFilter)
        : markets
            .filter((m) => (marketFilter === 'ALL' ? true : m.marketType === marketFilter))
            .sort((a, b) => b.payout - a.payout)
            .slice(0, 24);

      if (targetMarkets.length === 0) {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          scannedCount: 0,
          selectedSignal: null,
          reason: 'No matching markets found for future confluence analysis.',
        });
        return;
      }

      const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
      const symbols = targetMarkets.map((m) => m.symbol);
      const [baseMap, htfMap] = await Promise.all([
        fetchMultiCandles(symbols, tfSec, 150),
        fetchMultiCandles(symbols, higherTf, 70),
      ]);

      const analyses: MarketAnalysisDiagnostics[] = [];
      for (const m of targetMarkets) {
        const base = baseMap.get(m.symbol);
        if (!base) continue;
        const htf = htfMap.get(m.symbol);
        analyses.push(
          analyzeMarketCandles({
            market: m,
            candles: base.candles,
            precision: base.precision,
            currentPrice: base.price,
            tfSec,
            config,
            higherTfCandles: htf?.candles,
            cooldownLossAtMs: recentLossMap.get(m.symbol),
          }),
        );
      }

      analyses.sort((a, b) => {
        if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
        if (a.freshness.fresh !== b.freshness.fresh) return a.freshness.fresh ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return b.indicators.consensusPct - a.indicators.consensusPct;
      });

      const best =
        analyses.find((a) => a.qualified && a.direction !== 'NEUTRAL') ??
        (config.otc_strict_mode === 1
          ? null
          : analyses.find(
              (a) =>
                !recentLossMap.has(a.symbol) &&
                a.direction !== 'NEUTRAL' &&
                a.freshness.fresh &&
                a.completeness.valid &&
                a.indicators.volatilityRegime !== 'DEAD_FLAT' &&
                a.directionalMargin >= 8 &&
                a.payout >= Math.max(40, config.min_payout - 10) &&
                a.score >= Math.max(60, config.min_score - 12),
            ) ?? null);
      if (!best || best.direction === 'NEUTRAL') {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          scannedCount: analyses.length,
          higherTimeframeLabel: formatTimeframeLabel(higherTf),
          selectedSignal: null,
          candidates: analyses.slice(0, 10).map(serializeDiagnostics),
          reason: 'No pair achieved multi-timeframe future confluence above threshold.',
        });
        return;
      }

      const futureUser = getUserByTelegramId(userId);
      await verifyLiveSignalWithGemini(best, 'FUTURE', { geminiEnabled: futureUser?.gemini_enabled === 1 });

      const nowSec = Math.floor(Date.now() / 1000);
      const nextCandleEntry = computeNextEntryCandleSec(best.freshness.latestCandleTime || 0, tfSec, nowSec);
      const signalId = `FUT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const screenshotSvg = buildSignalScreenshot(best, signalId, nextCandleEntry);

      let signalRecord = null;
      if (recordSignal) {
        signalRecord = insertSignal({
          id: signalId,
          telegram_id: userId,
          mode: 'FUTURE',
          market_symbol: best.symbol,
          market_name: best.name,
          market_type: best.marketType,
          direction: best.direction,
          timeframe_sec: tfSec,
          timeframe_label: `${best.timeframeLabel} + ${formatTimeframeLabel(higherTf)} HTF`,
          reference_price: best.price,
          precision: best.precision,
          payout: best.payout,
          score: best.score,
          category: best.category,
          indicators_json: JSON.stringify({
            breakdown: best.breakdown,
            indicators: best.indicators,
            supportingEvidence: [...best.supportingEvidence, `Higher TF Alignment: ${formatTimeframeLabel(higherTf)}`],
            freshness: best.freshness,
            completeness: best.completeness,
          }),
          screenshot_svg: screenshotSvg,
          entry_candle_time: nextCandleEntry,
          expiry_candle_time: nextCandleEntry + tfSec,
          status: 'PENDING_VERIFICATION',
          created_at: Date.now(),
        });
      }

      const userRow = getUserByTelegramId(userId);
      res.json({
        ok: true,
        status: 'SIGNAL_FOUND',
        scannedCount: analyses.length,
        higherTimeframeLabel: formatTimeframeLabel(higherTf),
        entryCandleTime: nextCandleEntry,
        serverTimeSec: nowSec,
        selectedSignal: serializeDiagnostics(best),
        screenshotSvg,
        candles: best.candles,
        ema9Series: best.ema9Series,
        ema21Series: best.ema21Series,
        signalRecord,
        quota: userRow ? getUserDailyQuota(userRow) : undefined,
        candidates: analyses.slice(0, 10).map(serializeDiagnostics),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Future Batch Signal List Generator (1 Future quota per generated list)
  app.post('/api/scanner/future-batch', requireUserAuth, requireSignalAccess('FUTURE'), async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const userRowBefore = getUserByTelegramId(userId);
      const quotaBefore = userRowBefore ? getUserDailyQuota(userRowBefore) : null;
      const isPaid = Boolean(quotaBefore?.isPaid);

      const tfSec = sanitizeTimeframe(req.body?.tfSec || 60);
      const higherTf = tfSec >= 900 ? 3600 : tfSec >= 300 ? 900 : 300;
      const rawCount = Number(req.body?.count || 3);
      const maxAllowed = isPaid ? 10 : 3;
      const requestedCount = Math.max(1, Math.min(maxAllowed, Number.isFinite(rawCount) ? Math.round(rawCount) : 3));
      const gapMode =
        req.body?.gap === 'TIGHT' || req.body?.gap === 'WIDE' ? (req.body.gap as 'TIGHT' | 'WIDE') : 'BALANCED';
      const marketFilter = req.body?.marketFilter === 'OTC' || req.body?.marketFilter === 'REAL' ? req.body.marketFilter : 'ALL';

      const config = getScannerConfig();
      const { markets } = await fetchMarkets();
      const targetMarkets = markets
        .filter((m) => (marketFilter === 'ALL' ? true : m.marketType === marketFilter))
        .sort((a, b) => b.payout - a.payout)
        .slice(0, 22);

      if (targetMarkets.length === 0) {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          activeList: [],
          reason: 'No active markets found in live feed.',
        });
        return;
      }

      const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
      const symbols = targetMarkets.map((m) => m.symbol);
      const [baseMap, htfMap] = await Promise.all([
        fetchMultiCandles(symbols, tfSec, 150),
        fetchMultiCandles(symbols, higherTf, 70),
      ]);

      const analyses: MarketAnalysisDiagnostics[] = [];
      for (const m of targetMarkets) {
        const base = baseMap.get(m.symbol);
        if (!base) continue;
        const htf = htfMap.get(m.symbol);
        analyses.push(
          analyzeMarketCandles({
            market: m,
            candles: base.candles,
            precision: base.precision,
            currentPrice: base.price,
            tfSec,
            config,
            higherTfCandles: htf?.candles,
            cooldownLossAtMs: recentLossMap.get(m.symbol),
          }),
        );
      }

      analyses.sort((a, b) => {
        if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return b.indicators.consensusPct - a.indicators.consensusPct;
      });

      const directionalCandidates = analyses.filter(
        (a) => !recentLossMap.has(a.symbol) && a.direction !== 'NEUTRAL' && a.freshness.fresh && a.completeness.valid,
      );
      const qualifiedCandidates = directionalCandidates.filter((a) => a.qualified);
      const pool = qualifiedCandidates.length >= requestedCount ? qualifiedCandidates : directionalCandidates;

      if (pool.length === 0) {
        res.json({
          ok: true,
          status: 'NO_VALID_SIGNAL',
          activeList: [],
          scannedCount: analyses.length,
          reason: 'No markets currently have a clear directional bias.',
        });
        return;
      }

      const selected = pool.slice(0, requestedCount);
      const stepRange = gapMode === 'TIGHT' ? [4, 6] : gapMode === 'WIDE' ? [10, 14] : [6, 9];
      const nowSec = Math.floor(Date.now() / 1000);
      const alignedBase = Math.ceil((nowSec + Math.max(tfSec, 120)) / 60) * 60;

      let cursorSec = alignedBase + stepRange[0] * 60;
      const activeList = selected.map((item, idx) => {
        if (idx > 0) {
          const offsetMin = stepRange[0] + (idx % (stepRange[1] - stepRange[0] + 1));
          cursorSec += offsetMin * 60;
        }
        const entryBd = new Date(cursorSec * 1000 + 6 * 3600 * 1000);
        const hhmm = `${String(entryBd.getUTCHours()).padStart(2, '0')}:${String(entryBd.getUTCMinutes()).padStart(2, '0')}`;
        const displayPair =
          item.marketType === 'OTC'
            ? item.name.replace(/\s*\(OTC\)/i, '-OTC').replace(/[\s/]+/g, '')
            : item.name.replace(/[\s/]+/g, '');
        return {
          symbol: item.symbol,
          name: item.name,
          displayPair: displayPair.toUpperCase(),
          direction: item.direction as 'CALL' | 'PUT',
          entryTimeSec: cursorSec,
          entryTimeBd: hhmm,
          inMinutes: Math.max(1, Math.round((cursorSec - nowSec) / 60)),
          score: item.score,
          payout: item.payout,
          timeframeLabel: formatTimeframeLabel(tfSec).toUpperCase(),
        };
      });

      const primary = selected[0];
      const firstEntry = activeList[0];
      const signalId = `FUT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const screenshotSvg = buildSignalScreenshot(primary, signalId, firstEntry.entryTimeSec);

      insertSignal({
        id: signalId,
        telegram_id: userId,
        mode: 'FUTURE',
        market_symbol: primary.symbol,
        market_name: primary.name,
        market_type: primary.marketType,
        direction: primary.direction as 'CALL' | 'PUT',
        timeframe_sec: tfSec,
        timeframe_label: `${primary.timeframeLabel} + ${formatTimeframeLabel(higherTf)} HTF`,
        reference_price: primary.price,
        precision: primary.precision,
        payout: primary.payout,
        score: primary.score,
        category: primary.category,
        indicators_json: JSON.stringify({
          batchCount: activeList.length,
          gapMode,
          entries: activeList,
          supportingEvidence: primary.supportingEvidence,
        }),
        screenshot_svg: screenshotSvg,
        entry_candle_time: firstEntry.entryTimeSec,
        expiry_candle_time: firstEntry.entryTimeSec + tfSec,
        status: 'PENDING_VERIFICATION',
        created_at: Date.now(),
      });

      const userAfter = getUserByTelegramId(userId);
      res.json({
        ok: true,
        status: 'SIGNAL_FOUND',
        scannedCount: analyses.length,
        timeframeLabel: formatTimeframeLabel(tfSec).toUpperCase(),
        generatedAt: Date.now(),
        serverTimeSec: nowSec,
        gapMode,
        activeList,
        quota: userAfter ? getUserDailyQuota(userAfter) : undefined,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Result Checker: Parse pasted signal list & verify against historical NxE candles (BD UTC+6, 1-step MTG)
  app.post('/api/scanner/check-list', requireUserAuth, async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
      const dateMode: 'AUTO' | 'TODAY' | 'YESTERDAY' =
        req.body?.dateMode === 'TODAY' || req.body?.dateMode === 'YESTERDAY' ? req.body.dateMode : 'AUTO';

      const lines: string[] = rawText
        .split(/\r?\n/)
        .map((l: string) => l.trim())
        .filter((l: string) => l.length > 0)
        .slice(0, 40);

      if (lines.length === 0) {
        res.status(400).json({ ok: false, error: 'Paste at least one signal line (e.g. EUR/USD-OTC > 10:42 > CALL).' });
        return;
      }

      const normalizePairKey = (s: string) =>
        s
          .toUpperCase()
          .replace(/\(OTC\)/g, 'OTC')
          .replace(/[^A-Z0-9]/g, '');

      const { markets } = await fetchMarkets();
      const marketLookup = new Map<string, (typeof markets)[number]>();
      for (const m of markets) {
        marketLookup.set(normalizePairKey(m.symbol), m);
        marketLookup.set(normalizePairKey(m.name), m);
      }

      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      const bdNow = new Date(nowMs + 6 * 3600 * 1000);
      const bdYear = bdNow.getUTCFullYear();
      const bdMonth = bdNow.getUTCMonth();
      const bdDay = bdNow.getUTCDate();

      interface ParsedRow {
        raw: string;
        pairLabel: string;
        timeStr: string;
        direction: 'CALL' | 'PUT';
        targetSec: number;
        market: (typeof markets)[number] | null;
      }

      const parsedRows: ParsedRow[] = [];
      for (const line of lines) {
        const timeMatch = line.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
        const dirMatch = line.match(/\b(CALL|PUT|UP|DOWN|BUY|SELL)\b/i);
        if (!timeMatch || !dirMatch) continue;

        const hh = Number(timeMatch[1]);
        const mm = Number(timeMatch[2]);
        const dirRaw = dirMatch[1].toUpperCase();
        const direction: 'CALL' | 'PUT' = dirRaw === 'PUT' || dirRaw === 'DOWN' || dirRaw === 'SELL' ? 'PUT' : 'CALL';

        const beforeTime = line.slice(0, timeMatch.index).replace(/[>|,;•\-]+$/g, '').trim();
        const pairToken = beforeTime.split(/\s+/)[0] || beforeTime;
        const cleanPair = pairToken.trim();
        const normKey = normalizePairKey(cleanPair);

        let matched = marketLookup.get(normKey) ?? null;
        if (!matched) {
          for (const m of markets) {
            const ms = normalizePairKey(m.symbol);
            const mn = normalizePairKey(m.name);
            if (ms === normKey || mn === normKey || (normKey.length >= 6 && (ms.includes(normKey) || mn.includes(normKey)))) {
              matched = m;
              break;
            }
          }
        }

        const bdUtcMs = Date.UTC(bdYear, bdMonth, bdDay, hh, mm, 0) - 6 * 3600 * 1000;
        let targetSec = Math.floor(bdUtcMs / 1000);
        if (dateMode === 'YESTERDAY') {
          targetSec -= 86400;
        } else if (dateMode === 'AUTO' && targetSec > nowSec + 120) {
          targetSec -= 86400;
        }

        parsedRows.push({
          raw: line,
          pairLabel: cleanPair.toUpperCase(),
          timeStr: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
          direction,
          targetSec,
          market: matched,
        });
      }

      if (parsedRows.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'Could not parse any valid lines. Use format like: EUR/USD-OTC > 10:42 > CALL',
        });
        return;
      }

      const uniqueSymbols = Array.from(new Set(parsedRows.map((r) => r.market?.symbol).filter((s): s is string => Boolean(s))));
      const candleMap =
        uniqueSymbols.length > 0
          ? await fetchMultiCandles(uniqueSymbols, 60, 480)
          : new Map<string, { precision: number; price: number; candles: Array<{ time: number; open: number; high: number; low: number; close: number }> }>();

      let wins = 0;
      let mtgWins = 0;
      let losses = 0;
      let draws = 0;

      const results = parsedRows.map((row) => {
        if (!row.market) {
          return {
            pair: row.pairLabel,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'NOT_FOUND' as const,
            note: 'Pair not found in live feed',
          };
        }
        const feed = candleMap.get(row.market.symbol);
        const candles = feed?.candles ?? [];
        if (candles.length === 0) {
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'NOT_FOUND' as const,
            note: 'No candle history available',
          };
        }

        if (row.targetSec + 60 > nowSec) {
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'PENDING' as const,
            note: 'Candle has not closed yet',
          };
        }

        const idx = candles.findIndex((c) => Math.abs(c.time - row.targetSec) <= 30);
        if (idx === -1) {
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'OUT_OF_RANGE' as const,
            note: 'Outside recent candle history window',
          };
        }

        const c0 = candles[idx];
        const precision = feed?.precision ?? 5;
        if (c0.close === c0.open) {
          draws += 1;
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'DRAW' as const,
            entryPrice: c0.open.toFixed(precision),
            closePrice: c0.close.toFixed(precision),
            note: 'Doji / exact tie',
          };
        }

        const directWin =
          (row.direction === 'CALL' && c0.close > c0.open) ||
          (row.direction === 'PUT' && c0.close < c0.open);

        if (directWin) {
          wins += 1;
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'WIN' as const,
            entryPrice: c0.open.toFixed(precision),
            closePrice: c0.close.toFixed(precision),
            note: 'Direct Sureshot Win',
          };
        }

        const c1 = candles[idx + 1];
        if (!c1 || row.targetSec + 120 > nowSec) {
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'PENDING' as const,
            entryPrice: c0.open.toFixed(precision),
            closePrice: c0.close.toFixed(precision),
            note: 'Awaiting 1-step MTG candle close',
          };
        }

        const mtgWin =
          (row.direction === 'CALL' && c1.close > c1.open) ||
          (row.direction === 'PUT' && c1.close < c1.open);

        if (mtgWin) {
          mtgWins += 1;
          return {
            pair: row.market.name,
            time: row.timeStr,
            direction: row.direction,
            outcome: 'MTG_WIN' as const,
            entryPrice: c0.open.toFixed(precision),
            closePrice: c1.close.toFixed(precision),
            note: 'Won on 1-Step MTG',
          };
        }

        losses += 1;
        return {
          pair: row.market.name,
          time: row.timeStr,
          direction: row.direction,
          outcome: 'LOSS' as const,
          entryPrice: c0.open.toFixed(precision),
          closePrice: c1.close.toFixed(precision),
          note: 'Lost direct & MTG 1',
        };
      });

      const decided = wins + mtgWins + losses;
      const winRatePct = decided > 0 ? Math.round(((wins + mtgWins) / decided) * 100) : null;

      res.json({
        ok: true,
        summary: {
          totalParsed: results.length,
          wins,
          mtgWins,
          losses,
          draws,
          winRatePct,
        },
        results,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Signal History & Real Outcome Verification
  app.get('/api/signals', requireUserAuth, async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      await verifySignalsForUser(userId);
      const signals = getUserSignals(userId, 60);
      const stats = getUserStats(userId);
      res.json({ ok: true, signals, stats });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/signals/verify', requireUserAuth, async (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      const { verifiedCount } = await verifySignalsForUser(userId);
      const signals = getUserSignals(userId, 60);
      const stats = getUserStats(userId);
      res.json({ ok: true, verifiedCount, signals, stats });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/signals', requireUserAuth, (req, res) => {
    try {
      const userId = (req as express.Request & { authUserId: string }).authUserId;
      clearUserSignalsHistory(userId);
      const signals = getUserSignals(userId, 60);
      const stats = getUserStats(userId);
      res.json({ ok: true, signals, stats });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Admin Auth & Claim Flow
  app.get('/api/admin/status', (_req, res) => {
    res.json({ ok: true, ...getAdminClaimStatus() });
  });

  app.post('/api/admin/claim', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6) {
      res.status(400).json({ ok: false, error: 'Admin passcode must be at least 6 characters.' });
      return;
    }
    const ok = claimAdminPasscode(passcode);
    if (!ok) {
      res.status(403).json({ ok: false, error: 'Admin passcode is already claimed or configured via environment.' });
      return;
    }
    const token = signSessionToken('admin', 'admin', 12 * 60 * 60 * 1000);
    res.json({ ok: true, token });
  });

  app.post('/api/admin/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode || !verifyAdminPasscode(passcode)) {
      res.status(401).json({ ok: false, error: 'Invalid admin passcode.' });
      return;
    }
    const token = signSessionToken('admin', 'admin', 12 * 60 * 60 * 1000);
    res.json({ ok: true, token });
  });

  app.post('/api/admin/telegram-session', requireUserAuth, (req, res) => {
    const userId = (req as express.Request & { authUserId: string }).authUserId;
    if (!isBotOwner(userId)) {
      res.status(403).json({ ok: false, error: 'Admin access restricted to bot owner.' });
      return;
    }
    const token = signSessionToken('admin', 'admin', 12 * 60 * 60 * 1000);
    res.json({ ok: true, token });
  });

  // Admin Membership Management Routes
  app.get('/api/admin/users', requireAdminAuth, (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const users = adminSearchUsers(q, status).map((u) => ({
      ...u,
      stats: getUserStats(u.telegram_id),
    }));
    res.json({ ok: true, users });
  });

  app.post('/api/admin/users/:telegramId/activate', requireAdminAuth, (req, res) => {
    try {
      const { telegramId } = req.params;
      const { plan, duration_days, reference_code, notes, payment_id } = req.body || {};
      if (plan !== 'WEEKLY' && plan !== 'MONTHLY') {
        res.status(400).json({ ok: false, error: 'Plan must be WEEKLY or MONTHLY.' });
        return;
      }
      const result = adminActivateMembership({
        telegram_id: telegramId,
        plan,
        duration_days: typeof duration_days === 'number' ? duration_days : undefined,
        reference_code: typeof reference_code === 'string' ? reference_code.slice(0, 80) : null,
        notes: typeof notes === 'string' ? notes.slice(0, 240) : null,
        processed_by: 'admin',
        payment_id: typeof payment_id === 'number' ? payment_id : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/users/:telegramId/extend', requireAdminAuth, (req, res) => {
    try {
      const { telegramId } = req.params;
      const addDays = Number(req.body?.add_days);
      if (!Number.isFinite(addDays) || addDays < 1 || addDays > 365) {
        res.status(400).json({ ok: false, error: 'add_days must be between 1 and 365.' });
        return;
      }
      const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 240) : null;
      const result = adminExtendMembership({
        telegram_id: telegramId,
        add_days: addDays,
        notes,
        processed_by: 'admin',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/users/:telegramId/suspend', requireAdminAuth, (req, res) => {
    try {
      const { telegramId } = req.params;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : null;
      const user = adminSuspendMembership({ telegram_id: telegramId, reason });
      res.json({ ok: true, user });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/users/:telegramId/plan', requireAdminAuth, (req, res) => {
    try {
      const { telegramId } = req.params;
      const plan = req.body?.plan as MembershipPlan;
      if (plan !== 'NONE' && plan !== 'WEEKLY' && plan !== 'MONTHLY') {
        res.status(400).json({ ok: false, error: 'Invalid plan.' });
        return;
      }
      const user = adminChangePlan({ telegram_id: telegramId, plan });
      res.json({ ok: true, user });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/admin/payments', requireAdminAuth, (_req, res) => {
    const payments = adminListPaymentRecords(150);
    res.json({ ok: true, payments });
  });

  app.post('/api/admin/payments/:id/reject', requireAdminAuth, (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ ok: false, error: 'Invalid payment ID.' });
        return;
      }
      const payment = adminRejectPayment(id, 'admin');
      res.json({ ok: true, payment });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/admin/config', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, config: getScannerConfig(), gemini: getGeminiDiagnostics() });
  });

  app.put('/api/admin/config', requireAdminAuth, (req, res) => {
    const config = updateScannerConfig(req.body || {});
    res.json({ ok: true, config, gemini: getGeminiDiagnostics() });
  });

  app.post('/api/admin/gemini-test', requireAdminAuth, async (_req, res) => {
    try {
      const result = await testGeminiConnection();
      res.json({ ...result, gemini: getGeminiDiagnostics() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/admin/custom-emojis', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      ownerTelegramId: getBotOwnerId() || '',
      channelButtonCustomIcons: getBotSetting('channel_button_custom_icons') === '1',
      lastEmojiError: getTelegramBotStatus().lastEmojiError,
      slots: BOT_EMOJI_SLOTS,
      emojis: getBotCustomEmojis(),
    });
  });

  app.post('/api/admin/custom-emojis/channel-icons', requireAdminAuth, (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    setBotSetting('channel_button_custom_icons', enabled ? '1' : '0');
    res.json({ ok: true, channelButtonCustomIcons: enabled });
  });

  app.post('/api/admin/custom-emojis/owner', requireAdminAuth, async (req, res) => {
    const tgId = typeof req.body?.telegram_id === 'string' ? req.body.telegram_id.trim() : '';
    if (!/^\d{4,20}$/.test(tgId)) {
      res.status(400).json({ ok: false, error: 'Valid numeric Telegram ID is required.' });
      return;
    }
    await setBotOwnerId(tgId);
    res.json({ ok: true, ownerTelegramId: tgId });
  });

  app.put('/api/admin/custom-emojis/:slot', requireAdminAuth, async (req, res) => {
    try {
      const { slot } = req.params;
      const slotMeta = BOT_EMOJI_SLOTS.find((s) => s.slot === slot);
      if (!slotMeta) {
        res.status(400).json({ ok: false, error: 'Unknown emoji slot.' });
        return;
      }
      const rawEmojiId = typeof req.body?.emoji_id === 'string' ? req.body.emoji_id.trim() : '';
      const rawFallback = typeof req.body?.fallback === 'string' ? req.body.fallback.trim() : '';
      const forceManual = Boolean(req.body?.force_manual);
      const shouldClear = Boolean(req.body?.clear);
      const fallback = rawFallback || slotMeta.defaultFallback;

      if (shouldClear || (!rawEmojiId && (!rawFallback || rawFallback === slotMeta.defaultFallback))) {
        deleteBotCustomEmoji(slot);
        res.json({
          ok: true,
          cleared: true,
          emojis: getBotCustomEmojis(),
          lastEmojiError: getTelegramBotStatus().lastEmojiError,
        });
        return;
      }

      // Manual normal emoji override without a Telegram Premium ID
      if (!rawEmojiId) {
        setBotCustomEmoji(slot, '', fallback);
        res.json({
          ok: true,
          manualFallbackSaved: true,
          verifiedEmoji: fallback,
          lastEmojiError: getTelegramBotStatus().lastEmojiError,
          emojis: getBotCustomEmojis(),
        });
        return;
      }

      const cleanId = extractCustomEmojiId(rawEmojiId);
      if (!cleanId) {
        res.status(400).json({
          ok: false,
          error: 'Invalid custom_emoji_id. Paste the 17–19 digit ID or <tg-emoji emoji-id="..."> tag.',
        });
        return;
      }

      let verifiedEmoji: string | null = null;
      let setName: string | null = null;
      let verified = false;

      if (!forceManual) {
        const check = await verifyTelegramCustomEmoji(cleanId);
        if (!check.valid) {
          res.status(400).json({
            ok: false,
            canForceSave: true,
            cleanId,
            error: check.error || 'Telegram could not find this custom_emoji_id. You can still Force Save Manual ID if you copied it manually.',
          });
          return;
        }
        verified = true;
        verifiedEmoji = check.emoji ?? null;
        setName = check.setName ?? null;
      }

      const resolvedFallback = rawFallback && rawFallback !== slotMeta.defaultFallback
        ? rawFallback
        : (verifiedEmoji || fallback || '✨');
      setBotCustomEmoji(slot, cleanId, resolvedFallback);
      res.json({
        ok: true,
        cleanId,
        verified,
        verifiedEmoji: resolvedFallback,
        setName,
        lastEmojiError: getTelegramBotStatus().lastEmojiError,
        emojis: getBotCustomEmojis(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/custom-emojis/import-pack', requireAdminAuth, async (req, res) => {
    try {
      const packInput = typeof req.body?.pack_url === 'string' ? req.body.pack_url.trim() : '';
      if (!packInput) {
        res.status(400).json({ ok: false, error: 'Enter a pack name or t.me/addemoji/PackName link.' });
        return;
      }
      const result = await importCustomEmojiPackFromInput(packInput);
      res.json({ ok: true, ...result, lastEmojiError: getTelegramBotStatus().lastEmojiError });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/custom-emojis/test', requireAdminAuth, async (req, res) => {
    try {
      const slot = typeof req.body?.slot === 'string' ? req.body.slot.trim() : undefined;
      const result = await testCustomEmojiInTelegram(slot);
      res.json({
        ...result,
        lastEmojiError: getTelegramBotStatus().lastEmojiError,
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/custom-emojis/auto-fill', requireAdminAuth, async (req, res) => {
    try {
      const onlyEmptySlots = Boolean(req.body?.only_empty);
      const result = await autoDiscoverAndPopulatePremiumEmojis({ onlyEmptySlots });
      res.json({ ok: true, ...result, lastEmojiError: getTelegramBotStatus().lastEmojiError });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/custom-emojis/reset', requireAdminAuth, (_req, res) => {
    resetBotCustomEmojis();
    res.json({ ok: true, emojis: getBotCustomEmojis(), lastEmojiError: null });
  });

  // A-to-Z Bot Message Templates Admin Routes
  app.get('/api/admin/bot-messages', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      ownerTelegramId: getBotOwnerId() || '',
      templates: getBotMessageTemplateCatalog(),
      emojiSlots: BOT_EMOJI_SLOTS,
    });
  });

  app.put('/api/admin/bot-messages/:key', requireAdminAuth, (req, res) => {
    try {
      const { key } = req.params;
      const textEn = typeof req.body?.text_en === 'string' ? req.body.text_en : '';
      const textBn = typeof req.body?.text_bn === 'string' ? req.body.text_bn : '';
      const template = setBotMessageTemplate(key, textEn, textBn);
      res.json({ ok: true, template, templates: getBotMessageTemplateCatalog() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/bot-messages/reset', requireAdminAuth, (req, res) => {
    try {
      const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
      if (key) {
        resetBotMessageTemplate(key);
      } else {
        resetAllBotMessageTemplates();
      }
      res.json({ ok: true, templates: getBotMessageTemplateCatalog() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/bot-messages/:key/test', requireAdminAuth, async (req, res) => {
    try {
      const { key } = req.params;
      const lang = req.body?.lang === 'bn' ? 'bn' : 'en';
      const result = await testBotMessageTemplateInTelegram(key, lang);
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Admin Channel Auto Signal Routes
  app.get('/api/admin/channels', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      botUsername: getTelegramBotStatus().botUsername,
      channels: listSignalChannels(),
    });
  });

  app.post('/api/admin/channels', requireAdminAuth, async (req, res) => {
    try {
      const channelInput = typeof req.body?.channel_input === 'string' ? req.body.channel_input.trim() : '';
      if (!channelInput) {
        res.status(400).json({ ok: false, error: 'Channel @username, t.me link, or -100chat_id is required.' });
        return;
      }
      const result = await addOrVerifyTelegramChannel(channelInput, 'web_admin');
      if (!result.ok || !result.channel) {
        res.status(400).json({ ok: false, error: result.error || 'Could not add channel.' });
        return;
      }
      res.json({
        ok: true,
        channel: result.channel,
        newlyActivated: Boolean(result.newlyActivated),
        channels: listSignalChannels(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.put('/api/admin/channels/:chatId', requireAdminAuth, (req, res) => {
    try {
      const chatId = decodeURIComponent(req.params.chatId);
      const existing = getSignalChannel(chatId);
      if (!existing) {
        res.status(404).json({ ok: false, error: 'Channel not found.' });
        return;
      }
      const body = req.body || {};
      const nextEnabled =
        typeof body.enabled === 'number'
          ? body.enabled
          : typeof body.enabled === 'boolean'
            ? body.enabled
              ? 1
              : 0
            : undefined;
      if (nextEnabled !== undefined) {
        bumpChannelSessionEpoch(chatId);
      }
      const updated = updateSignalChannelSettings(chatId, {
        enabled: nextEnabled,
        session_started_at:
          nextEnabled === 0
            ? null
            : nextEnabled === 1
              ? (existing.session_started_at ?? Date.now())
              : undefined,
        tf_sec: typeof body.tf_sec === 'number' ? body.tf_sec : undefined,
        market_filter: body.market_filter === 'OTC' || body.market_filter === 'REAL' || body.market_filter === 'ALL' ? body.market_filter : undefined,
        interval_min: typeof body.interval_min === 'number' ? body.interval_min : undefined,
        allow_mtg: typeof body.allow_mtg === 'number' ? body.allow_mtg : typeof body.allow_mtg === 'boolean' ? (body.allow_mtg ? 1 : 0) : undefined,
        post_results: typeof body.post_results === 'number' ? body.post_results : typeof body.post_results === 'boolean' ? (body.post_results ? 1 : 0) : undefined,
      });
      res.json({ ok: true, channel: updated, channels: listSignalChannels() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/channels/:chatId/start-session', requireAdminAuth, async (req, res) => {
    try {
      const chatId = decodeURIComponent(req.params.chatId);
      const result = await startChannelSession(chatId);
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.message });
        return;
      }
      res.json({ ok: true, message: result.message, channels: listSignalChannels() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/channels/:chatId/close-session', requireAdminAuth, async (req, res) => {
    try {
      const chatId = decodeURIComponent(req.params.chatId);
      const result = await closeChannelSession(chatId);
      res.json({ ok: result.ok, message: result.message, channels: listSignalChannels() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/channels/:chatId/verify', requireAdminAuth, async (req, res) => {
    try {
      const chatId = decodeURIComponent(req.params.chatId);
      const result = await addOrVerifyTelegramChannel(chatId, 'web_admin');
      if (!result.ok || !result.channel) {
        res.status(400).json({ ok: false, error: result.error || 'Channel verification failed.' });
        return;
      }
      res.json({ ok: true, channel: result.channel, newlyActivated: Boolean(result.newlyActivated), channels: listSignalChannels() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/admin/channels/:chatId/send-now', requireAdminAuth, async (req, res) => {
    try {
      const chatId = decodeURIComponent(req.params.chatId);
      const result = await triggerImmediateChannelSignal(chatId);
      res.json({
        ok: true,
        sent: result.ok,
        status: result.status,
        message: result.message,
        channels: listSignalChannels(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/admin/channels/:chatId', requireAdminAuth, (req, res) => {
    const chatId = decodeURIComponent(req.params.chatId);
    bumpChannelSessionEpoch(chatId);
    const deleted = deleteSignalChannel(chatId);
    if (!deleted) {
      res.status(404).json({ ok: false, error: 'Channel not found.' });
      return;
    }
    res.json({ ok: true, channels: listSignalChannels() });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = isProd ? Number(process.env.PORT || 3000) : 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`TRADER EYASIN X PRO server running on port ${port}`);
    void initTelegramBot();
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
