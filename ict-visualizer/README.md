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
- **默认只显示流动性位置**：突然放量的波段顶底（缠论笔端点，附笔连线）、EQH/EQL、多触点平缓趋势线；其余 BSL/SSL、摆动点 HH/HL/LH/LL、BOS/CHoCH、OB、FVG、SMT 默认关闭，可在图例栏勾选
- 成交量副图：KLineChart 内置 `VOL`（仅红涨绿跌成交量柱，`calcParams: []` 去掉 MA5/10/20），主页面与 `/ai/` 都有
- 右侧面板：放量高低点、EQH/EQL、多触点平缓趋势线在上，其余引擎输出折叠在下方（点击行可让图表滚动到对应 K 线）

## 图上标注的 ICT 概念

| 概念 | 判定规则（`artifacts/api-server/src/lib/smc` 当前实现） |
|---|---|
| 摆动点 HH / HL / LH / LL | ±lookback 窗口极值（带 0.5 ATR 噪声带）；高点相对上一个摆动高点标 HH/LH，低点相对上一个摆动低点标 LL/HL |
| BOS / CHoCH | **收盘价**穿越最近一个未被破坏的摆动高/低点；顺势突破 = BOS，逆势突破 = CHoCH。事件时间戳落在确认突破的收盘 K 线上，不使用未来 K 线，不会重绘 |
| 订单块 OB | 脉冲位移前最后一根反向 K 线；要求位移窗口内存在 FVG；区域 = open → 影线远端；只标注 `valid && !isMitigated` 的活跃块 |
| FVG | 三 K 线不重叠（看涨：`prev.high < next.low`；看跌：`prev.low > next.high`）+ 实体占比 ≥ 0.5 + 量能过滤；回补比例按最大回撤深度计算 |
| 流动性池 | 局部极值形成的 BSL/SSL；与另一极值相差 < 0.1% 时标为 EQH/EQL；`wasSwept` 以影线穿越（最高/最低价越过池价位）为准 |
| 放量波段顶底（缠论笔端点） | `chanlun.ts`：K 线包含处理（向上取高高/高低、向下取低高/低低）→ 顶/底分型（右侧 K 线确认）→ 笔（方向交替、间隔 ≥5 根合并 K 线、幅度 ≥0.8 ATR）；只取已确认笔端点且端点附近成交量 ≥1.8× 前 20 根均量，标的是**一小波的顶/底**而非单根 K 线影线；同侧 0.3% 或相邻 4 根去重，按显著度取前 8（已扫过者降权 · 0.6）。旧的单根极值版本保留在 `volume-liquidity.ts` 供对照 |
| 趋势线（斜） | 连接两个依次抬高的摆动低点（上升支撑线）或依次降低的摆动高点（下降阻力线）；两锚点之间影线不得有效穿越连线；≥3 触；倾斜角 3°–45°（按 0.5 × 中位数 ATR/bar = 45° 归一化，排除快速下探的陡线）；收盘价越过连线超出容差记为已破线（虚线）；支撑 / 阻力各取最优一条 |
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

## 标注显示（流动性优先）

默认只画与流动性位置直接相关的三类标注，避免事无巨细的 PD Array 淹没价格反应：

1. `report.volumeLiquidity`：缠论笔端点 + 放量的一小波顶 / 底（详见上表），并画出 `report.chanStrokes` 笔连线供核对
2. `report.liquidity.pools` 中的 `EQH` / `EQL`
3. `report.trendlines`：≥3 触、3°–45° 的多触点平缓趋势线

其余 BSL/SSL、摆动点、BOS/CHoCH、OB、FVG、SMT 均可在图例栏勾选开启；`/ai/` 的引擎图层保持完整输出以便与 AI 读图对照。成交量副图已去掉 MA 线，仅保留红涨绿跌柱。`report.candles` 仍只是最近 100 根切片，按 index 对齐需使用完整 500 根 K 线。

社区标注思路（缠论笔/分型替代 ZigZag、Volume Profile、流动性扫荡等）见 `docs/annotation-research/README.md`。
