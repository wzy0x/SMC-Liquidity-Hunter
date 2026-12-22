import type { SmcReport } from "@workspace/api-client-react";

/** 各组件通用的周期短标签。 */
export const TF_LABEL_MAP: Record<string, string> = {
  "1m": "M1", "5m": "M5", "15m": "M15",
  "1h": "H1", "4h": "H4", "1d": "D1", "1w": "W1",
};

/** 数值越大周期越高 —— 用于级联排序。 */
export const TF_WEIGHT: Record<string, number> = {
  "1m": 1, "5m": 2, "15m": 3, "1h": 4, "4h": 5, "1d": 6, "1w": 7,
};

export type Market = "crypto" | "forex";
export type Bias = "bullish" | "bearish" | "neutral";

/**
 * 格式化价格用于展示。
 * - 外汇 → 5 位小数
 * - 加密货币 ≥ 10,000 → 千分位逗号，2 位小数
 * - 加密货币 ≥ 1 → 4 位小数
 * - 小于 1 美元 → 6 位小数
 */
export function fmtPrice(p: number, market: Market): string {
  if (market === "forex") return p.toFixed(5);
  if (p >= 10000) return p.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(4);
  return p.toFixed(6);
}

/**
 * 解析报告的主导方向偏好。
 * 优先用结构偏好，缺失时回退到日线偏好。
 */
export function getBias(report: SmcReport): Bias {
  const sb = report.structure.bias;
  const db = report.dailyBias.bias;
  if (sb !== "neutral") return sb as "bullish" | "bearish";
  if (db !== "neutral") return db as "bullish" | "bearish";
  return "neutral";
}

/**
 * 由结构 + 日线偏好合成的置信度评分（0–100）。
 */
export function getConfidence(report: SmcReport): number {
  return Math.round(((report.structure.confidence + report.dailyBias.strength) / 2) * 100);
}

/**
 * 返回价格轴标签应使用的小数位数。
 */
export function priceDecimals(price: number, market: Market): number {
  if (market === "forex") return 5;
  if (price >= 1000) return 2;
  if (price >= 1) return 4;
  return 6;
}

/** 把方向偏好枚举值翻译为中文显示。 */
export function biasLabel(bias: string | null | undefined): string {
  if (bias === "bullish") return "看涨";
  if (bias === "bearish") return "看跌";
  return "中性";
}
