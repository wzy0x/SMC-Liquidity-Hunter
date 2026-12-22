import logging
from src.core.config import config

# 解析日志级别 —— 只取第一个词，兼容带注释的写法
log_level = config.log_level.split()[0].upper()

# 校验，无效则设默认值
valid_levels = ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL']
if log_level not in valid_levels:
    log_level = 'INFO'

# 日志配置
logging.basicConfig(
    level=getattr(logging, log_level),
    format='%(asctime)s - %(levelname)s - %(message)s',
)
logger = logging.getLogger(__name__)

# 让 uvicorn 的日志安静一些
for uvicorn_logger in ["uvicorn", "uvicorn.access", "uvicorn.error"]:
    logging.getLogger(uvicorn_logger).setLevel(logging.WARNING)