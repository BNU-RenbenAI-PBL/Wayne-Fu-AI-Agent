# ============================================================
# 【S0-S3】能力全部保留
# 【S4 新增】system 提示词不再硬编码，而是从 agent.md 读取
# 效果：改行为只改 Markdown，不动 Python
# ============================================================

from config import DEFAULT_MODEL, build_client
from agent_runtime import load_system_prompt, run_task

# 【S4 核心新增】这一行替代了 s3 里的 SYSTEM_PROMPT 字符串
system_prompt = load_system_prompt("agent.md")

with build_client() as client:       # 【S4 新增】客户端用上下文管理器，用完自动关闭
    messages = [{"role": "system", "content": system_prompt}]

    while True:                      # 【S1】外层循环
        user_input = input("\n你：").strip()
        if user_input in {"退出", "quit", "exit"}:
            break

        messages.append({"role": "user", "content": user_input})

        # 【S3】内层循环 → 现在封装成 run_task
        # 对比 s3：主程序从 80 行缩短到十几行，逻辑没变
        run_task(client, messages, model=DEFAULT_MODEL, auto_confirm=False)
