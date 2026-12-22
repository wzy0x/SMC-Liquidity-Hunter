FROM ghcr.io/astral-sh/uv:bookworm-slim

# 把项目复制进镜像
ADD . /app

# 在全新环境中同步项目依赖，同时校验 lockfile 是最新的
WORKDIR /app
RUN uv sync --locked

CMD ["uv", "run", "start_proxy.py"]
