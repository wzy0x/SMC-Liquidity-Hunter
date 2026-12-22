# ICT / SMC 识别可视化（KLineChart）

一个独立的单页可视化，用来检验仓库中的 SMC 引擎（`artifacts/api-server/src/lib/smc`）
在**币安 USDT-M 永续合约**真实 K 线上能否准确标出 ICT 概念。

浏览器端直接 `import` 仓库里的 `buildReport`，用同一套引擎实时计算，再把结果用
[KLineChart](https://klinecharts.com) 画到 K 线图上。

## 预览

```bash
# 仓库根目录
python -m http.server 8088 --directory ict-visualizer
# 打开 http://127.0.0.1:8088
```

页面支持：

- 品种：`BTCUSDT` / `ETHUSDT`
- 周期：`1m` / `5m` / `15m` / `1h` / `4h` / `1d`
- 图层开关：摆动点（HH/HL/LH/LL）、BOS/CHoCH、订单块 OB、FVG、流动性池（BSL/SSL/EQH/EQL）、SMT
- 右侧面板：报告摘要、结构突破列表、活跃 OB/FVG/流动性池列表（点击行可让图表滚动到对应 K 线）

## 图上标注的 ICT 概念

| 概念 | 判定规则（`artifacts/api-server/src/lib/smc` 当前实现） |
|---|---|
| 摆动点 HH / HL / LH / LL | ±lookback 窗口极值（带 0.5 ATR 噪声带）；高点相对上一个摆动高点标 HH/LH，低点相对上一个摆动低点标 LL/HL |
| BOS / CHoCH | **收盘价**穿越最近一个未被破坏的摆动高/低点；顺势突破 = BOS，逆势突破 = CHoCH。事件时间戳落在确认突破的收盘 K 线上，不使用未来 K 线，不会重绘 |
| 订单块 OB | 脉冲位移前最后一根反向 K 线；要求位移窗口内存在 FVG；区域 = open → 影线远端；只标注 `valid && !isMitigated` 的活跃块 |
| FVG | 三 K 线不重叠（看涨：`prev.high < next.low`；看跌：`prev.low > next.high`）+ 实体占比 ≥ 0.5 + 量能过滤；回补比例按最大回撤深度计算 |
| 流动性池 | 局部极值形成的 BSL/SSL；与另一极值相差 < 0.1% 时标为 EQH/EQL；`wasSwept` 以影线穿越（最高/最低价越过池价位）为准 |
| SMT | 主品种创新高/新低而关联品种（BTC↔ETH）未同步确认；按时间戳对齐 |

## 数据来源

`artifacts/api-server/src/lib/fetchers/binance.ts` 已改为币安 USDT-M 永续数据：

1. 优先 `fapi.binance.com/fapi/v1/klines`（永续实时接口）；
2. 不可达时自动回退币安官方公开归档 `data.binance.vision/data/futures/um/`（月/日 K 线 zip，解析后缓存在
   `artifacts/api-server/.cache/binance-um/`）。

当前环境 `fapi.binance.com` 被 DNS 污染不可达，因此 `ict-visualizer/data/*.json` 是官方永续归档数据
（最新已完结日线为 2026-12-21 UTC）。数据文件内含 500 根 K 线 + 120 根日线，供页面离线复算。

## 重新生成数据 / 重新打包

```bash
# 重新导出 BTC/ETH 永续 K 线 JSON（可选 --tf 1m,5m,15m,1h,4h,1d）
pnpm --filter @workspace/scripts exec tsx ict-visualizer/scripts/export-data.ts

# 重新打包浏览器端 bundle（klinecharts + lib/smc 引擎）
pnpm run build:ict-visualizer
```

## 目录

```
ict-visualizer/
  index.html            页面与样式
  src/main.ts           图表初始化、自定义 overlay、标注与侧边栏
  scripts/export-data.ts 永续数据导出
  data/                 BTC/ETH × 各周期 K 线 JSON
  dist/app.js           打包产物（页面直接引用）
  shots/                预览截图（本地调试用，不纳入版本库）
```
