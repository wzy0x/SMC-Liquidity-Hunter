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
- 成交量副图：KLineChart 内置 `VOL`（红涨绿跌成交量柱 + MA5/10/20），主页面与 `/ai/` 都有
- 默认「显著位模式」：按成交量与波动筛选标注（详见下文），右侧每行显示 `量x×·分y`（成交量相对前 20 根均量倍数 · 综合反应分），悬停看完整指标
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
pnpm run export:data

# 重新打包浏览器端 bundle（klinecharts + lib/smc 引擎）
pnpm run build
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

## AI 模型 vs 代码引擎（`/ai/`）

同一个静态服务下打开 `http://127.0.0.1:8088/ai/`（`/ai` 会 301 到 `/ai/`），可以用**同一批 BTCUSDT 5m、500 根 K 线**直接对比：

- **AI 模型**：多模态视觉模型把 5m K 线切段读图，先判断市场叙事/流动性/结构转换，再由 `ai/ai-BTCUSDT-5m.json` 承载标注（摆动点、扫荡、CHoCH/BOS、OB/FVG、流动性池、3 个事后验证的交易案例）。
- **代码引擎**：浏览器内实时调用 `buildReport`，展示引擎原始的摆动点、BOS/CHoCH、活跃 OB、未回补 FVG、流动性池与 SMT。
- **叠加对比**：AI 全部标注 + 引擎 BOS/CHoCH 水平线（引擎标签放下方，避免与 AI 重叠）。
- 侧边栏「核心分歧 / 一致」列出 5 个核对点（13:05 顶部扫荡、14:00 结构反转、07:40 双顶、20:25 底部扫荡、当前关键位），点击卡片会切到叠加模式并定位到对应 K 线。

结论摘要（2026-12-22 视觉读图）：引擎大方向看跌、当前 BSL 45250 / SSL 44834、21:35 与 08:10 两个看跌 FVG 与模型一致；但引擎把 13:05 的 47450 扫荡标成看涨 CHoCH、14:00 反转漏标、20:25 低点仍标看跌 BOS，机械摆动与转折点滞后较明显。模型也存在主观性，且标注是针对这批历史 K 线的静态读图，不是实时信号。

```bash
# 重新打包主页面 + AI 对照页
pnpm run build:ict-visualizer
```

## 标注筛选（显著位模式：成交量 + 波动）

引擎原始输出（`report.orderBlocks / fvg / liquidity / structure`）保持不变，筛选只发生在显示层 `ict-visualizer/src/declutter.ts`（主页面与 `/ai/` 的引擎图层共用）。原则不是“只留最近的”，而是**保留价格反应大的结构 / 区域，忽略成交量小、波动小的次要标注**：

- **逐根 K 线指标 `BarMetrics`**：`volRatio` = 当根成交量 / 前 20 根均量（不含当根）；`bodyAtr` = 实体 / 当根 Wilder ATR14；`rangeAtr` = 全振幅 / 当根 ATR；`score` = `max(实体, 0.65 × 振幅) × (0.55 + 0.45 × 量能系数)`，量能系数 = `clamp(volRatio / 1.5, 0.35, 2)`。
- **显著门槛**：`score ≥ 1.05`，或 `bodyAtr ≥ 1.4`（巨实体但量能一般也算价格反应大），或 `volRatio ≥ 1.8 且 rangeAtr ≥ 1.2`（放量插针 / 扫荡）。
- **结构突破**：看突破确认 K 线及紧邻前后 1–2 根内最强的一根（慢速碎步突破单根很小，但突破前后脉冲显著）；过门槛后按 `score` 取最靠前 6 个，再按时间排序。
- **摆动点**：显著突破引用的结构锚点必留；其余只留在极值 K 线 / 随后 2 根内反应显著的高低点，按显著度取（含锚点合计最多 8 个），不再按“最近 2 高 / 2 低”；与保留流动性池价位重合（±0.02%）的不重复标。
- **订单块 OB**：形成后 3 根内最强脉冲必须显著，区域高度 ≥ 0.3 × 本地 ATR（剔除碎块），按显著度取前 3。
- **FVG**：产生缺口的位移 K 线必须显著，缺口高度 ≥ 0.4 × 本地 ATR，按显著度取前 3。
- **流动性池**：形成该局部极值的 K 线（含影线振幅）必须显著，按显著度取前 4；远处的大级别池只要当时反应大同样保留。
- 图上不叠重复文字：BOS/CHoCH 是一条带价位的水平线，流动性池不再叠“最近 BSL/SSL”标签。

主页图例栏「显著位模式」勾选（默认开启）与侧栏「显示全部 / 切回显著位」可随时切换；侧栏每类计数显示 `图上保留数 / 引擎总数`，并给出已忽略数量。以当前数据为例（引擎全部 → 显著位模式保留）：

| 数据 | 摆动点 | 突破 | 活跃 OB | 未回补 FVG | 活跃池 | 显著 K 线占比 |
|---|---|---|---|---|---|---|
| BTCUSDT 4h | 10 → 7 | 5 → 5 | 4 → 3 | 8 → 3 | 10 → 3 | 85/500 (17%) |
| BTCUSDT 5m | 25 → 7 | 10 → 6 | 5 → 3 | 2 → 2 | 8 → 4 | 64/500 (13%) |
| BTCUSDT 1h | 6 → 5 | 4 → 3 | 2 → 2 | 1 → 0 | 8 → 3 | 75/500 (15%) |
| ETHUSDT 4h | 10 → 7 | 5 → 5 | 3 → 3 | 4 → 3 | 9 → 4 | 73/500 (15%) |

`/ai/` 对照页的引擎模式、叠加模式的引擎 BOS 也使用同一筛选；显著性指标按完整 500 根 K 线对齐（`report.candles` 只是最近 100 根切片，不能用于按 index 取指标）。
