import type { Response } from "express";
import { logger } from "../logger.js";
import { candleStore, type CandleUpdate, type CandleSnapshot } from "./candle-store.js";
import type { SmcReport } from "../smc/types.js";

// ── 类型 ────────────────────────────────────────────────────────────────────────

interface SseClient {
  id: string;
  res: Response;
  symbol: string;
  timeframes: string[];
  connectedAt: number;
}

interface SseEvent {
  type: "candle_update" | "candle_closed" | "report_update" | "connected" | "error";
  symbol: string;
  timeframe?: string;
  data?: unknown;
}

// ── 管理器 ──────────────────────────────────────────────────────────────────────

class SseManager {
  /** clientId → SseClient 的映射 */
  private clients: Map<string, SseClient> = new Map();
  private idCounter = 0;

  constructor() {
    // 监听 K 线存储事件并广播给客户端
    candleStore.on("candleUpdate", (evt: { symbol: string; timeframe: string; candle: CandleUpdate }) => {
      this.broadcast({
        type: "candle_update",
        symbol: evt.symbol,
        timeframe: evt.timeframe,
        data: evt.candle,
      });
    });

    candleStore.on("candleClosed", (evt: { symbol: string; timeframe: string; candle: CandleUpdate }) => {
      this.broadcast({
        type: "candle_closed",
        symbol: evt.symbol,
        timeframe: evt.timeframe,
        data: evt.candle,
      });
    });
  }

  // ── 客户端生命周期 ──────────────────────────────────────────────────────────

  /** 注册一个新的 SSE 客户端。返回该 SSE 流的客户端 ID。 */
  addClient(res: Response, symbol: string, timeframes: string[]): string {
    const id = `sse_${++this.idCounter}`;
    const client: SseClient = {
      id,
      res,
      symbol: symbol.toUpperCase(),
      timeframes,
      connectedAt: Date.now(),
    };

    this.clients.set(id, client);

    // 设置 SSE 响应头
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    // 发送带当前快照的初始 connected 事件
    this.sendToClient(client, {
      type: "connected",
      symbol: client.symbol,
      data: {
        clientId: id,
        symbol: client.symbol,
        timeframes: client.timeframes,
        snapshots: this.buildInitialSnapshots(client.symbol, client.timeframes),
      },
    });

    // 客户端断开时清理
    res.on("close", () => {
      this.clients.delete(id);
      logger.info({ clientId: id, symbol: client.symbol }, "SSE client disconnected");
    });

    logger.info({ clientId: id, symbol: client.symbol, tfs: timeframes }, "SSE client connected");
    return id;
  }

  /** 按 ID 移除客户端 */
  removeClient(id: string): void {
    const client = this.clients.get(id);
    if (client) {
      client.res.end();
      this.clients.delete(id);
    }
  }

  // ── 广播 ────────────────────────────────────────────────────────────────────

  /** 向订阅了指定品种的所有客户端广播事件 */
  broadcast(event: SseEvent): void {
    const clientsForSymbol = [...this.clients.values()].filter(
      (c) => c.symbol === event.symbol.toUpperCase(),
    );

    for (const client of clientsForSymbol) {
      // 若指定了周期则按周期过滤
      if (event.timeframe && !client.timeframes.includes(event.timeframe)) {
        continue;
      }
      this.sendToClient(client, event);
    }
  }

  /**
   * 广播完整的 SMC 报告更新（服务端在 K 线收盘后重算分析时调用）。
   */
  broadcastReport(symbol: string, timeframe: string, report: SmcReport): void {
    this.broadcast({
      type: "report_update",
      symbol,
      timeframe,
      data: report,
    });
  }

  /** 获取已连接客户端数量 */
  getClientCount(): number {
    return this.clients.size;
  }

  /** 获取已连接客户端摘要 */
  getStatus(): Array<{ id: string; symbol: string; timeframes: string[]; connectedAt: number }> {
    return [...this.clients.values()].map((c) => ({
      id: c.id,
      symbol: c.symbol,
      timeframes: c.timeframes,
      connectedAt: c.connectedAt,
    }));
  }

  // ── 辅助函数 ─────────────────────────────────────────────────────────────────

  private sendToClient(client: SseClient, event: SseEvent): void {
    try {
      client.res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      // 客户端已断开 —— 会在 'close' 事件中清理
    }
  }

  private buildInitialSnapshots(symbol: string, timeframes: string[]): Record<string, CandleSnapshot> {
    const snapshots: Record<string, CandleSnapshot> = {};
    for (const tf of timeframes) {
      snapshots[tf] = candleStore.getSnapshot(symbol, tf);
    }
    return snapshots;
  }
}

// ── 单例 ────────────────────────────────────────────────────────────────────────

export const sseManager = new SseManager();
