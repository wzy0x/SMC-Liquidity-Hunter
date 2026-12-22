export { binanceWs } from "./binance-ws.js";
export { forexWs } from "./forex-ws.js";
export { candleStore } from "./candle-store.js";
export type { CandleUpdate, CandleSnapshot } from "./candle-store.js";
export { sseManager } from "./sse-manager.js";
// 副作用导入：把 candleClosed 事件 → SMC 引擎 → 缓存 → SSE 广播 串起来
import "./analysis-bridge.js";
