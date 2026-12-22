export const SMC_CONFIG = {
  atrPeriod: 14,
  pivotLookback: 5,
  minTouches: 2,
  equalLevelThreshold: 0.001,

  obRequireFvg: true,
  fvgMinBodyRatio: 0.5,

  volumeSpikeMin: {
    crypto: 1.5,
    forex: 0,
  } as Record<string, number>,

  /* 各周期的摆动点回看长度 —— 周期越短，摆动点需要越紧凑 */
  pivotLookbackPerTf: {
    "1m":  2,
    "5m":  2,
    "15m": 3,
    "1h":  5,
    "4h":  5,
    "1d":  5,
    "1w":  5,
  } as Record<string, number>,

  /* 各周期的 ATR 周期 —— 周期越短，反应越快 */
  atrPeriodPerTf: {
    "1m":  6,
    "5m":  8,
    "15m": 10,
    "1h":  14,
    "4h":  14,
    "1d":  14,
    "1w":  14,
  } as Record<string, number>,

  /* 流动性池被计入所需的各周期最小触碰次数 */
  minTouchesPerTf: {
    "1m":  1,
    "5m":  1,
    "15m": 1,
    "1h":  2,
    "4h":  2,
    "1d":  2,
    "1w":  2,
  } as Record<string, number>,

  liquidityHalfLifeBars: {
    "1m":  80,
    "5m":  100,
    "15m": 120,
    "1h":  200,
    "4h":  200,
    "1d":  200,
    "1w":  100,
  } as Record<string, number>,

  sessionWeights: {
    asia:     1.3,
    london:   1.2,
    newYork:  1.2,
    overlap:  1.5,
    offHours: 0.8,
  },

  smaPeriod: 20,
  obLookForward: 3,
  maxCandles: 500,
  maxDailyCandles: 120,
};
