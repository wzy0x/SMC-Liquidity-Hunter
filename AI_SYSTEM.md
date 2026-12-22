# AI 系统 — SMC Pulse Predict

## 概述

AI 层提供两种交互模式，均由 **Fireworks AI**（DeepSeek V4 Pro）通过 OpenAI 兼容的流式 API 驱动。两种模式都不需要预训练 —— 模型完全靠请求时把实时 `SmcReport` 注入系统提示词来获得上下文。

---

## 模型

| 属性 | 取值 |
|---|---|
| 提供商 | Fireworks AI |
| 模型 | `accounts/fireworks/models/deepseek-v4-pro` |
| 上下文 | 每次请求注入实时 SmcReport |
| 流式 | Server-Sent Events（SSE）—— 逐 token |
| 鉴权 | `FIREWORKS_API_KEY` 环境密钥 |
| 基础 URL | `https://api.fireworks.ai/inference/v1` |

---

## 系统提示词构建

每次请求都会根据当前 `SmcReport` 构建一份全新的系统提示词。提示词采用严格格式的市场简报（下为内容示例，实际代码发送的是英文版）：

```
你是嵌入在 "SMC Pulse Predict" 中的 SMC/ICT 专家分析师。

当前市场上下文：
- 品种：BTCUSDT（加密货币）
- 周期：4h
- 当前价格：59740.37

市场结构：
- 趋势：看跌 | 偏好：看跌 | 置信度：72%
- 最近突破：看跌 CHoCH @ 61200，看跌 BOS @ 60100

日线偏好：
- 看跌 | 强度：68% | 连续：7 天

流动性地图：
- 最近 BSL：BSL @ 65549.94（评分 0.81）
- 最近 SSL：SSL @ 59093.99（评分 0.94）
- 活跃池：BSL @ 65549（3 次），SSL @ 59093（4 次）...

订单块（有效/未消耗）：
- 看跌 OB 61400→60800 +FVG

公允价值缺口（未回补）：
- 看跌 FVG 60800–61200（已回补 12%）

PD 阵列：
- 当前位置：溢价
- 均衡位：62321.00
- 交易区间（4h）：58900 – 65550

SMT 背离：
- 已检测到 —— 看跌 SMT（置信度 74%），BTCUSDT / ETHUSDT 之间

首要流动性目标：
- 卖方流动性 @ 59093.99000（评分 1.42）

指令：
- 以专注的 SMC/ICT 分析师身份回答……
```

关键设计决策：
- **数值锚定**：所有价格和百分比都按字面注入 —— 模型无法凭空编造价位，因为它直接读取这些数值
- **严格的角色设定**：明确告知模型它嵌入在特定应用中，强化其不提供财务建议、不跑题
- **SMC 术语约束**：系统提示词通篇使用 SMC 术语，引导模型的输出用语与界面词汇保持一致

---

## 模式 1 —— 流式问答（`/api/agents/ask`）

### 用途
上下文感知的问答：用户可输入任意问题，得到基于当前周期报告的实时 SMC 分析师回答。

### 请求
```json
POST /api/agents/ask
{
  "question": "最可能的流动性目标在哪里？",
  "report": { ...SmcReport },
  "history": [
    { "role": "user", "content": "..." },
    { "role": "assistant", "content": "..." }
  ]
}
```

### 对话历史
当前问题之前会附上最近 8 轮历史。这样就能追问（"那什么会推翻这个判断？"）而无需重述上下文。

### 流式流程
```
1. 设置响应头：Content-Type: text/event-stream
2. fetch() → 打开 Fireworks SSE 流
3. 服务端读取分块 → 重新以 SSE 发出：
   data: {"content": "The "}
   data: {"content": "nearest "}
   data: {"content": "draw..."}
4. 流结束：
   data: {"done": true}
```

### 前端（`AgentChat.tsx`）
- 使用 `EventSource` / `fetch` + `ReadableStream`
- 把增量 token 实时追加到 `assistantContent` 状态
- 每个 token 到达时滚动到底部

### Token 预算
- `max_tokens: 1024` —— 允许详尽回答而不至于失控

---

## 模式 2 —— 顺序多智能体流水线（`/api/agents/pipeline`）

### 用途
结构化的 4 智能体顺序分析，每个智能体专精 SMC 分析的一个方面。用户点击某个周期卡片上的 **SMT** 指示时触发。

### 智能体

| 智能体 | 关注点 | 提示词摘要 |
|---|---|---|
| **结构智能体** | 市场结构 | 谁在掌控市场、最近一次 MSS/BOS、偏好意味着什么 |
| **流动性智能体** | 流动性地图 | BSL/SSL 在哪里、哪个更可能被猎杀、为什么 |
| **FVG 智能体** | 失衡区 | 最重要的未回补 FVG、回补型缺口还是延续型缺口 |
| **共振智能体** | 综合 | 最高概率目标、确认因子、失效位 |

### 流水线 SSE 协议
```
data: {"agent": "Structure Agent", "type": "start"}
data: {"agent": "Structure Agent", "type": "delta", "content": "Bears "}
data: {"agent": "Structure Agent", "type": "delta", "content": "control..."}
data: {"agent": "Structure Agent", "type": "done"}
data: {"agent": "Liquidity Agent", "type": "start"}
...
data: {"type": "pipeline_done"}
```

### 前端（`AgentPipeline.tsx`）
- 每个智能体渲染为一个带标题的面板
- 把 token 实时流入对应智能体的面板
- 当前智能体流式输出时显示脉冲指示

### Token 预算
- 每个智能体 `max_tokens: 512` —— 鼓励 2–4 句的简洁输出

---

## 智能体角色与推理流程

```
结构智能体
  读取：structure.bias、structure.breaks、structure.trend、structure.confidence
  输出："空头在 61,200 的 CHoCH 之后于 60,100 完成了确认性 BOS。
         72% 置信度的看跌偏好指向 59,094 的 SSL 是下一个机构目标。"

      ↓

流动性智能体
  读取：liquidity.nearestBSL、nearestSSL、pools
  输出："59,094 的 SSL 已被触碰 4 次，位于一个紧致整理区下方。
         在当前看跌高周期偏好下，65,550 的 BSL 不太可能在
         扫掉 SSL 之前被触及。"

      ↓

FVG 智能体
  读取：fvg[]（过滤出 fillFraction < 0.5）
  输出："60,800–61,200 的看跌 FVG（已回补 12%）构成阻力区。
         价格在继续下行之前不太可能先回补这个缺口 —— 它是看跌延续型缺口。"

      ↓

共振智能体
  读取：以上全部（同一份系统提示词）
  输出："最高概率目标是 59,094 的 SSL —— 得到看跌结构、溢价 PD 位置、
         SMT 背离以及当前价格上方未消耗看跌 OB 的共同确认。
         失效条件：重新收复并 BOS 站上 61,400 将否定看跌观点。"
```

---

## 上下文构建

`buildSystemPrompt()` 函数把 `SmcReport` 转换为文本简报。关键转换步骤：

1. **过滤活跃数据**：仅保留未消耗的 OB、未回补的 FVG（< 50%）、未扫的池
2. **截断以保持简洁**：前 5 个 OB、5 个 FVG、8 个流动性池、最近 3 次结构突破
3. **数字人性化**：评分保留 2 位小数，置信度转百分比
4. **条件区块**：仅当 `smt.detected = true` 时出现 SMT 区块
5. **已排序目标**：`draw[]` 在注入前已按 confluenceBoost 评分排序

---

## 未来 AI 路线图

- **流式叙事生成**：用更轻量的 AI 调用替代确定性的 `buildMarketNarrative()`，输出更丰富的叙事
- **多周期综合智能体**：同时读取全部 7 个周期报告，生成自上而下的级联叙事
- **入场细化智能体**：给定形态后，根据 OB 近端与流动性距离提出具体入场、止损、止盈位
- **失效跟踪器**：监控实时价格与 AI 给出的失效位，触发提醒
- **微调 SMC 模型**：基于 ICT 教学材料微调的更小模型，降低延迟与成本
- **基于 ICT 语料的 RAG**：接入检索系统，让智能体能引用具体 ICT 概念及其定义
