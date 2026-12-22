# [项目名称]

_把上面的标题替换为项目名称，并把这一行替换为一句描述本应用为用户做什么的话。_

## 运行与操作

- `pnpm --filter @workspace/api-server run dev` —— 启动 API 服务（端口 5000）
- `pnpm run typecheck` —— 对所有包做完整类型检查
- `pnpm run build` —— 类型检查 + 构建所有包
- `pnpm --filter @workspace/api-spec run codegen` —— 根据 OpenAPI 规范重新生成 API hooks 与 Zod 模式
- `pnpm --filter @workspace/db run push` —— 推送数据库模式变更（仅开发用）
- 必需环境变量：`DATABASE_URL` —— Postgres 连接串

## 技术栈

- pnpm workspaces、Node.js 24、TypeScript 5.9
- API：Express 5
- 数据库：PostgreSQL + Drizzle ORM
- 校验：Zod（`zod/v4`）、`drizzle-zod`
- API 代码生成：Orval（根据 OpenAPI 规范）
- 构建：esbuild（CJS 打包）

## 目录导览

_开发过程中逐步补充 —— 简短的仓库地图，加上数据库模式、API 契约、主题文件等的权威来源文件指引。_

## 架构决策

_开发过程中逐步补充 —— 读者无法从代码推断出的非显而易见选择（3-5 条）。_

## 产品

_功能具备后，描述本应用面向用户的高层能力。_

## 用户偏好

_开发过程中逐步补充 —— 值得跨会话记住的明确用户指令。_

## 注意事项

_开发过程中逐步补充 —— 容易踩的坑、"永远先做 X 再做 Y"之类的规则。_

## 参考指引

- 工作区结构、TypeScript 配置与包详情见 `pnpm-workspace` skill
