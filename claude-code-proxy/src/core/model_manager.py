from src.core.config import config

class ModelManager:
    def __init__(self, config):
        self.config = config
    
    def map_claude_model_to_openai(self, claude_model: str) -> str:
        """按 BIG/SMALL 模式把 Claude 模型名映射为 OpenAI 模型名"""
        # 如果本身已是 OpenAI 模型，原样返回
        if claude_model.startswith("gpt-") or claude_model.startswith("o1-"):
            return claude_model

        # 如果是其他受支持的模型（ARK/Doubao/DeepSeek），原样返回
        if (claude_model.startswith("ep-") or claude_model.startswith("doubao-") or 
            claude_model.startswith("deepseek-")):
            return claude_model
        
        # 按模型命名模式映射
        model_lower = claude_model.lower()
        if 'haiku' in model_lower:
            return self.config.small_model
        elif 'sonnet' in model_lower:
            return self.config.middle_model
        elif 'opus' in model_lower:
            return self.config.big_model
        else:
            # 未知模型默认用 big 模型
            return self.config.big_model

model_manager = ModelManager(config)