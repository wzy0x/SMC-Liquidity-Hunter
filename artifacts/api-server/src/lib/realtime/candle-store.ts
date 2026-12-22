import { EventEmitter } from "events";
import { logger } from "../logger.js";
import type { Candle } from "../smc/types.js";

// ── 类型 ────────────────────────────────────────────────────────────────────────

export interface CandleUpdate {
  symbol: string;
  timeframe: string;
  time: number;       // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed: boolean;  // true = kline finalized, false = still forming
}

export interface CandleSnapshot {
  symbol: string;
  timeframe: string;
  candles: Candle[];           // closed candles + current forming candle
  currentCandle: Candle | null; // the currently-forming candle (same as last if isClosed=false)
  updatedAt: number;           // unix ms
}

type StoreKey = string; // `${symbol}|${timeframe}`

// ── 存储 ────────────────────────────────────────────────────────────────────────

class CandleStore extends EventEmitter {
  /** 每个 symbol|timeframe 的已收盘 K 线（按时间升序） */
  private closed: Map<StoreKey, Candle[]> = new Map();

  /** 每个 symbol|timeframe 当前正在形成的（未收盘）K 线 */
  private openCandle: Map<StoreKey, Candle> = new Map();

  /** 每个流最多保留的已收盘 K 线数 */
  private maxCandles = 500;

  /** 记录活跃品种用于状态报告 */
  private activeSymbols: Set<string> = new Set();

  // ── 应用来自 WebSocket 的更新 ────────────────────────────────────────────────

  applyUpdate(update: CandleUpdate): void {
    const key = this.key(update.symbol, update.timeframe);
    const candle = this.toCandle(update);
    this.activeSymbols.add(update.symbol);

    if (update.isClosed) {
      // K 线已定型 —— 从 open 移到 closed
      this.openCandle.delete(key);

      const closedList = this.closed.get(key) ?? [];
      // 替换或追加
      const existingIdx = closedList.findIndex((c) => c.time === candle.time);
      if (existingIdx >= 0) {
        closedList[existingIdx] = candle;
      } else {
        closedList.push(candle);
        // 保持有序
        closedList.sort((a, b) => a.time - b.time);
        // 裁剪
        while (closedList.length > this.maxCandles) closedList.shift();
      }
      this.closed.set(key, closedList);

      this.emit("candleClosed", { symbol: update.symbol, timeframe: update.timeframe, candle });
    } else {
      // K 线仍在形成
      this.openCandle.set(key, candle);
      this.emit("candleUpdate", { symbol: update.symbol, timeframe: update.timeframe, candle });
    }
  }

  // ── 查询 ─────────────────────────────────────────────────────────────────────

  /** 获取某品种/周期的全部 K 线（已收盘 + 当前未收盘） */
  getCandles(symbol: string, timeframe: string): Candle[] {
    const key = this.key(symbol, timeframe);
    const closed = this.closed.get(key) ?? [];
    const open = this.openCandle.get(key);

    if (open) {
      // 检查未收盘 K 线是否已在已收盘列表中
      const lastClosed = closed[closed.length - 1];
      if (lastClosed && lastClosed.time === open.time) {
        // 已在已收盘列表中，直接返回已收盘列表
        return closed;
      }
      return [...closed, open];
    }
    return closed;
  }

  /** 获取某品种/周期的完整快照 */
  getSnapshot(symbol: string, timeframe: string): CandleSnapshot {
    const key = this.key(symbol, timeframe);
    return {
      symbol,
      timeframe,
      candles: this.getCandles(symbol, timeframe),
      currentCandle: this.openCandle.get(key) ?? null,
      updatedAt: Date.now(),
    };
  }

  /** 获取当前跟踪的所有活跃品种 */
  getActiveSymbols(): string[] {
    return [...this.activeSymbols];
  }

  /** 检查某品种是否有任何数据 */
  hasData(symbol: string): boolean {
    for (const [key] of this.closed) {
      if (key.startsWith(`${symbol}|`)) return true;
    }
    for (const [key] of this.openCandle) {
      if (key.startsWith(`${symbol}|`)) return true;
    }
    return false;
  }

  /** 清空某品种的全部数据（如切换品种时） */
  clearSymbol(symbol: string): void {
    const prefix = `${symbol}|`;
    for (const key of this.closed.keys()) {
      if (key.startsWith(prefix)) this.closed.delete(key);
    }
    for (const key of this.openCandle.keys()) {
      if (key.startsWith(prefix)) this.openCandle.delete(key);
    }
    this.activeSymbols.delete(symbol);
  }

  /**
   * 批量加载某品种/周期的历史已收盘 K 线。
   * 用于在 WebSocket 流开始之前从 REST API 回补数据。
   * 按时间与现有 K 线去重。
   */
  seedCandles(symbol: string, timeframe: string, candles: Candle[]): void {
    if (candles.length === 0) return;

    const key = this.key(symbol, timeframe);
    const existing = this.closed.get(key) ?? [];
    const existingTimes = new Set(existing.map((c) => c.time));

    // 合并：加入尚未存在的 K 线
    const merged = [...existing];
    for (const c of candles) {
      if (!existingTimes.has(c.time)) {
        merged.push(c);
      }
    }

    // 排序并裁剪
    merged.sort((a, b) => a.time - b.time);
    while (merged.length > this.maxCandles) merged.shift();

    this.closed.set(key, merged);
    this.activeSymbols.add(symbol);

    logger.info({
      symbol,
      timeframe,
      added: merged.length - existing.length,
      total: merged.length,
    }, "Candle store seeded from historical backfill");
  }

  /** 返回当前跟踪情况的报告 */
  getStatus(): Record<string, { closedCount: number; hasOpen: boolean; latestTime?: number }> {
    const status: Record<string, { closedCount: number; hasOpen: boolean; latestTime?: number }> = {};
    const allKeys = new Set([...this.closed.keys(), ...this.openCandle.keys()]);
    for (const key of allKeys) {
      const closed = this.closed.get(key) ?? [];
      const open = this.openCandle.get(key);
      status[key] = {
        closedCount: closed.length,
        hasOpen: !!open,
        latestTime: open?.time ?? closed[closed.length - 1]?.time,
      };
    }
    return status;
  }

  // ── 辅助函数 ─────────────────────────────────────────────────────────────────

  private key(symbol: string, timeframe: string): StoreKey {
    return `${symbol}|${timeframe}`;
  }

  private toCandle(u: CandleUpdate): Candle {
    return {
      time: u.time,
      open: u.open,
      high: u.high,
      low: u.low,
      close: u.close,
      volume: u.volume,
    };
  }
}

// ── 单例 ────────────────────────────────────────────────────────────────────────

export const candleStore = new CandleStore();
