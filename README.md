# SMC Liquidity Hunter · ICT/SMC 识别引擎与可视化

基于上游仓库 [wzy0x/SMC-Liquidity-Hunter](https://github.com/wzy0x/SMC-Liquidity-Hunter) 的分支 `feat/ict-visualizer`，只保留我们实际使用的部分：

- **SMC/ICT 引擎**：BOS / CHoCH、订单块 OB、FVG、流动性池 BSL/SSL/EQH/EQL、斜向趋势线、PD Array、日线偏好、SMT
- **数据源**：币安 USDT-M 永续（BTCUSDT / ETHUSDT），优先 `fapi` 实时接口，不可达时回退 `data.binance.vision` 官方归档
- **可视化**：KLineChart v10 页面（`ict-visualizer/`），显示引擎全部标注、成交量副图、斜向趋势线、多品种/多周期切换、AI 读图对照页 `/ai/`
- **审计**：SMC 识别准确性核对脚本与报告（`docs/smc-audit/`）

原项目的 React 前端、Express/MCP 服务、数据库、交易账本、部署脚本、`claude-code-proxy`、设计稿等均已在本分支移除（需要时可在 `main` 或上游仓库查看）。

## 目录结构

```
artifacts/api-server/src/
  lib/smc/                    SMC/ICT 引擎与单元测试（核心）
  lib/fetchers/binance.ts     币安 USDT-M 永续 K 线抓取（fapi + 归档回退 + 本地缓存）
  scripts/verify-smc.ts       识别准确性审计脚本
ict-visualizer/
  index.html                  主可视化页面（引擎标注）
  ai/                         AI 读图对照页（/ai/）
  src/                        页面源码（main.ts / ai.ts）
  scripts/export-data.ts      导出多周期 K 线到 data/
  data/                       已导出的永续 K 线（BTCUSDT / ETHUSDT，1m–1d）
  README.md                   页面说明与精简规则
docs/smc-audit/               审计摘要 SUMMARY.md 与 audit-latest.json
```

## 快速开始

```bash
pnpm install
pnpm run build                 # 打包主页面与 /ai/ 页面
cd ict-visualizer && python -m http.server 8088 --bind 127.0.0.1
```

- 主页面：<http://127.0.0.1:8088/>
- AI 对照页：<http://127.0.0.1:8088/ai/>

> `ict-visualizer/dist/` 与 `ict-visualizer/ai/ai.js` 为构建产物；改动 `src/` 后重新执行 `pnpm run build`。

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm run build` | 打包主页面与 `/ai/` 页面到 `ict-visualizer/` |
| `pnpm run test:smc` | 运行 SMC 引擎 7 组单元测试 |
| `pnpm run typecheck` | TypeScript 类型检查 |
| `pnpm run export:data` | 重新导出币安永续多周期 K 线（可加 `BTCUSDT --tf 5m,4h`） |
| `pnpm run audit:smc` | 运行识别准确性审计（默认 BTCUSDT/ETHUSDT × 4h,1h,15m） |

## 数据与网络说明

- 实时接口 `fapi.binance.com` 在部分网络环境被 DNS 污染，抓取器会自动回退到币安官方归档 `data.binance.vision`；抓取结果缓存在 `artifacts/api-server/.cache/binance-um/`。
- 页面内 `ict-visualizer/data/*.json` 为静态快照（当前截至 2026-12-21 UTC），不是实时行情。
- `/ai/` 页的模型标注是视觉模型对固定 500 根 5m K 线的历史读图结果（`ai/ai-BTCUSDT-5m.json`），非实时信号。

## 研究分支

- `research/self-evolving-trader`：参考 [wtiaw/self-evolving-trader](https://github.com/wtiaw/self-evolving-trader) 的闭环思路，把「脚本候选 → AI 有界参数 → 确定性风控 → 模拟盘 → 自动复盘经验卡」接入现有 SMC 引擎。详见 `research/self-evolving/README.md`。

## 许可

MIT（见 `LICENSE`），保留上游版权。
