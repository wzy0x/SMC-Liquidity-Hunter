---
name: Lightweight Charts v5 API
description: lightweight-charts v5 相对 v4 的破坏性 API 变更 —— 序列创建与标记。
---

## 已安装版本
`lightweight-charts@5.2.0`（pnpm，位于 artifacts/liquidity-hunter）

## v4 → v5 的破坏性变更

### 序列创建
```ts
// v4（在 v5 中已失效）
const series = chart.addCandlestickSeries({ upColor: '...' });

// v5（正确写法）
import { CandlestickSeries } from 'lightweight-charts';
const series = chart.addSeries(CandlestickSeries, { upColor: '...' });
```

### 标记
```ts
// v4（在 v5 中已失效）
series.setMarkers(markers);

// v5（正确写法）
import { createSeriesMarkers } from 'lightweight-charts';
createSeriesMarkers(series, markers);
```

### 没有变化的 API
- `createChart(container, options)` —— 不变
- `ColorType`、`LineStyle`、`CrosshairMode` —— 不变
- `series.createPriceLine(options)` —— 不变
- `series.priceToCoordinate(price)` —— 不变
- `chart.timeScale().timeToCoordinate(time)` —— 不变
- `chart.timeScale().subscribeVisibleTimeRangeChange(cb)` —— 不变
- `series.setData(data)` —— 不变

**原因：** v5 引入了基于插件的序列架构，序列类型成为一等公民的导出定义，而不再是图表上的方法。这样自定义序列类型也能遵循同一套 API。

**如何应用：** 在本项目中使用 lightweight-charts 时，始终导入序列定义（如 `CandlestickSeries`、`LineSeries`），然后调用 `chart.addSeries(定义, 选项)`。绝不要用 `chart.addCandlestickSeries()` 之类的旧方法。
