import WebSocket from "ws";
import { logger } from "../logger.js";
import { candleStore, type CandleUpdate } from "./candle-store.js";
import { fetchBinanceCandles } from "../fetchers/binance.js";

// ── 类型 ────────────────────────────────────────────────────────────────────────

interface BinanceKlineEvent {
  e: "kline";
  E: number;
  s: string;  // symbol, uppercase
  k: {
    t: number;   // kline start time (ms)
    T: number;   // kline close time (ms)
    s: string;   // symbol
    i: string;   // interval
    o: string;   // open
    c: string;   // close
    h: string;   // high
    l: string;   // low
    v: string;   // base asset volume
    n: number;   // number of trades
    x: boolean;  // is the kline closed (final)?
  };
}

/** 组合流的消息包装：{ stream: "btcusdt@kline_1m", data: {...} } */
interface CombinedStreamMessage {
  stream?: string;
  data?: BinanceKlineEvent;
}

// Binance USDT-M 永续合约实时行情端点（fstream）
const WS_ENDPOINTS = ["wss://fstream.binance.com"];

const TF_TO_BINANCE: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m",
  "1h": "1h", "4h": "4h",
  "1d": "1d", "1w": "1w",
};

// ── 管理器 ──────────────────────────────────────────────────────────────────────

class BinanceWsManager {
  private ws: WebSocket | null = null;
  /** 所有活跃品种及其周期。Key = 大写品种代码。 */
  private activeSymbols: Map<string, Set<string>> = new Map();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private maxReconnectDelay = 30_000;
  private isShutdown = false;
  private endpointIndex = 0;
  /** fstream 多次连接失败后暂停重连，避免日志刷屏（REST/归档仍可工作） */
  private consecutiveFailures = 0;
  private pausedUntil = 0;

  /**
   * 为某个品种 + 周期集合订阅实时 kline 数据。
   * 多个品种通过组合流共享单个 WebSocket 连接。
   * 首次订阅某品种时触发历史回补。
   */
  subscribe(symbol: string, timeframes: string[]): void {
    if (this.isShutdown) return;

    const sym = symbol.toUpperCase();
    const existing = this.activeSymbols.get(sym);
    const isNew = !existing || existing.size === 0;

    if (!existing) {
      this.activeSymbols.set(sym, new Set(timeframes));
    } else {
      for (const tf of timeframes) existing.add(tf);
    }

    this.reconnectDelay = 100;
    this.connect();

    // 为新品种回补历史 K 线（走统一的永续数据源：fapi → 官方归档）
    if (isNew) {
      for (const tf of timeframes) {
        fetchBinanceCandles(sym, tf)
          .then((candles) => {
            if (candles.length > 0) candleStore.seedCandles(sym, tf, candles);
          })
          .catch((err) => {
            logger.warn({ err, symbol: sym, tf }, "Backfill failed, continuing with WS data only");
          });
      }
    }
  }

  /** 取消订阅某品种（如该品种的最后一个 SSE 客户端断开时）。 */
  unsubscribe(symbol: string): void {
    const sym = symbol.toUpperCase();
    this.activeSymbols.delete(sym);

    if (this.activeSymbols.size === 0) {
      this.disconnect();
    } else {
      this.connect();
    }
  }

  private connect(): void {
    if (this.isShutdown) return;
    if (Date.now() < this.pausedUntil) return;

    const streams: string[] = [];
    for (const [symbol, tfs] of this.activeSymbols) {
      for (const tf of tfs) {
        if (TF_TO_BINANCE[tf]) {
          streams.push(`${symbol.toLowerCase()}@kline_${TF_TO_BINANCE[tf]}`);
        }
      }
    }

    if (streams.length === 0) {
      logger.debug("No active streams, skipping WS connect");
      return;
    }

    const base = WS_ENDPOINTS[this.endpointIndex % WS_ENDPOINTS.length];
    const url = `${base}/stream?streams=${streams.join("/")}`;
    const symbols = [...this.activeSymbols.keys()];

    logger.info({ url, symbols, streamCount: streams.length }, "Binance Futures WS connecting");

    this.disconnect();

    this.ws = new WebSocket(url);

    this.ws.on("open", () => {
      logger.info({ symbols, endpoint: base }, "Binance Futures WS connected");
      this.reconnectDelay = 1000;
      this.consecutiveFailures = 0;
    });

    this.ws.on("message", (data: WebSocket.Data) => {
      try {
        const msg = JSON.parse(data.toString()) as CombinedStreamMessage | BinanceKlineEvent;
        const raw = ("data" in msg && msg.data ? msg.data : msg) as BinanceKlineEvent;
        if (raw.e !== "kline") return;

        const k = raw.k;
        const tf = this.binanceTfToApp(k.i);
        if (!tf) return;

        const update: CandleUpdate = {
          symbol: k.s.toUpperCase(),
          timeframe: tf,
          time: Math.floor(k.t / 1000),
          open: parseFloat(k.o),
          high: parseFloat(k.h),
          low: parseFloat(k.l),
          close: parseFloat(k.c),
          volume: parseFloat(k.v),
          isClosed: k.x,
        };

        candleStore.applyUpdate(update);
      } catch {
        // 跳过格式错误的消息
      }
    });

    this.ws.on("close", (code, reason) => {
      logger.warn({ code, reason: reason.toString() }, "Binance Futures WS closed");
      this.ws = null;
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= 3) {
        // 连续失败：暂停 10 分钟，避免在受限网络里无限重连刷屏
        this.pausedUntil = Date.now() + 10 * 60_000;
        logger.warn({ pausedUntil: new Date(this.pausedUntil).toISOString() }, "Binance Futures WS paused after repeated failures (REST/archive fallback still active)");
      }
      this.scheduleReconnect();
    });

    this.ws.on("error", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err: msg, endpoint: base }, "Binance Futures WS error");
      this.ws?.close();
    });
  }

  /** 优雅关闭 */
  shutdown(): void {
    this.isShutdown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.disconnect();
    logger.info("Binance WS manager shut down");
  }

  private disconnect(): void {
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.isShutdown || this.activeSymbols.size === 0) return;
    if (this.reconnectTimer) return;

    logger.info({ delay: this.reconnectDelay }, "Scheduling Binance Futures WS reconnect");

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isShutdown && this.activeSymbols.size > 0) {
        this.connect();
      }
    }, this.reconnectDelay);

    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
  }

  private binanceTfToApp(interval: string): string | null {
    for (const [appTf, binTf] of Object.entries(TF_TO_BINANCE)) {
      if (binTf === interval) return appTf;
    }
    return null;
  }
}

// ── 单例 ────────────────────────────────────────────────────────────────────────

export const binanceWs = new BinanceWsManager();
