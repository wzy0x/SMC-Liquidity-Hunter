import os
import sys

# 配置
class Config:
    def __init__(self):
        self.openai_api_key = os.environ.get("OPENAI_API_KEY")
        if not self.openai_api_key:
            raise ValueError("OPENAI_API_KEY not found in environment variables")
        
        # 添加用于客户端校验的 Anthropic API 密钥
        self.anthropic_api_key = os.environ.get("ANTHROPIC_API_KEY")
        if not self.anthropic_api_key:
            print("Warning: ANTHROPIC_API_KEY not set. Client API key validation will be disabled.")
        
        self.openai_base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
        self.azure_api_version = os.environ.get("AZURE_API_VERSION")  # For Azure OpenAI
        self.host = os.environ.get("HOST", "0.0.0.0")
        self.port = int(os.environ.get("PORT", "8082"))
        self.log_level = os.environ.get("LOG_LEVEL", "INFO")
        self.max_tokens_limit = int(os.environ.get("MAX_TOKENS_LIMIT", "4096"))
        self.min_tokens_limit = int(os.environ.get("MIN_TOKENS_LIMIT", "100"))
        
        # 连接设置
        self.request_timeout = int(os.environ.get("REQUEST_TIMEOUT", "90"))
        self.max_retries = int(os.environ.get("MAX_RETRIES", "2"))
        
        # 模型设置 —— BIG 与 SMALL 模型
        self.big_model = os.environ.get("BIG_MODEL", "gpt-4o")
        self.middle_model = os.environ.get("MIDDLE_MODEL", self.big_model)
        self.small_model = os.environ.get("SMALL_MODEL", "gpt-4o-mini")
        
    def validate_api_key(self):
        """基础 API 密钥校验"""
        if not self.openai_api_key:
            return False
        # OpenAI API 密钥的基本格式检查
        if not self.openai_api_key.startswith('sk-'):
            return False
        return True
        
    def validate_client_api_key(self, client_api_key):
        """校验客户端的 Anthropic API 密钥"""
        # 环境变量中未设置 ANTHROPIC_API_KEY 时跳过校验
        if not self.anthropic_api_key:
            return True
            
        # 检查客户端提供的 API 密钥是否与预期值一致
        return client_api_key == self.anthropic_api_key
    
    def get_custom_headers(self):
        """从环境变量读取自定义请求头"""
        custom_headers = {}
        
        # 获取全部环境变量
        env_vars = dict(os.environ)
        
        # 查找 CUSTOM_HEADER_* 环境变量
        for env_key, env_value in env_vars.items():
            if env_key.startswith('CUSTOM_HEADER_'):
                # 把 CUSTOM_HEADER_KEY 转换为 Header-Key
                # 去掉 'CUSTOM_HEADER_' 前缀并转为请求头格式
                header_name = env_key[14:]  # Remove 'CUSTOM_HEADER_' prefix
                
                if header_name:  # Make sure it's not empty
                    # 下划线转连字符，符合 HTTP 请求头格式
                    header_name = header_name.replace('_', '-')
                    custom_headers[header_name] = env_value
        
        return custom_headers

try:
    config = Config()
    print(f" Configuration loaded: API_KEY={'*' * 20}..., BASE_URL='{config.openai_base_url}'")
except Exception as e:
    print(f"=4 Configuration Error: {e}")
    sys.exit(1)
