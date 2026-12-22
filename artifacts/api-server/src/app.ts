import express, { type Express } from "express";
import compression from "compression";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

// 对所有响应做 gzip/brotli 压缩。放在中间件栈靠前的位置（路由之前），
// 让每个 JSON 负载 —— 分析、台账、绩效矩阵 —— 在传输时都被压缩。
// 阈值设置让很小的响应（healthz、确认类）不必承担压缩开销。
// 过滤器会跳过 Server-Sent Events（text/event-stream）——
// 压缩它们会缓冲响应，破坏 /agents 和 /stream 的 SSE 实时 token 增量。
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      const contentType = String(res.getHeader("Content-Type") ?? "");
      if (contentType.includes("text/event-stream")) return false;
      return compression.filter(req, res);
    },
  }),
);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// CORS —— 由 CORS_ORIGINS 环境变量控制（逗号分隔的白名单，
// "*" 表示任意来源）。开发环境默认放开；生产环境请收紧。
// in production.
const corsOrigins = (process.env.CORS_ORIGINS || "*")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use(
  cors({
    origin:
      corsOrigins.length === 0 || corsOrigins[0] === "*"
        ? "*"
        : corsOrigins,
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

export default app;
