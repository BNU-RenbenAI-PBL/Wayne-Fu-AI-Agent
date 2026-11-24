# ============================================================
# 【S2】完整独立程序：对话记忆
#
# 本文件包含的功能：
#   【S0】读取密钥、创建客户端、发送消息、打印回复
#   【S1】外层循环、退出机制
#   【S2 新增 1】messages 从循环内移到循环外（历史才能累积）
#   【S2 新增 2】每轮把用户的话 append 进历史
#   【S2 新增 3】每轮把模型的回答 append 进历史
#
# 与 s1 的差别只有 messages 的位置和两次 append。
# 模型本身没有记忆，是程序把全部历史每轮重新发过去。
# ============================================================

# ------------------------------------------------------------
# import 区：与 s1 完全相同，五个 import 分工不同
# ------------------------------------------------------------

# 【S2 import 讲解 1/5】load_dotenv
#   读取 .env，把 DEEPSEEK_API_KEY 设置成环境变量。
#   删掉它：getenv 取不到密钥，程序启动就报错。
from dotenv import load_dotenv

# 【S2 import 讲解 2/5】OpenAI
#   客户端库，负责真正与 DeepSeek 通信：发送完整 messages 历史、接收回复。
#   注意：记忆不是它的功能，"带上历史"是我们程序主动做的。
from openai import OpenAI

# 【S2 import 讲解 3/5】os
#   本程序只用 os.getenv() 读取密钥。
from os import getenv

# 【S2 import 讲解 4/5】Path
#   跨平台路径处理，用来定位脚本目录、保证 .env 读得到。
from pathlib import Path

# 【S2 import 讲解 5/5】sys
#   用于 sys.platform 判断系统、sys.stdout.reconfigure 设置 UTF-8。
import sys


# ============================================================
# 【S0-S1】公共准备：路径、编码、客户端
# ============================================================

PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

if sys.platform.startswith("win"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

client = OpenAI(
    api_key=getenv("DEEPSEEK_API_KEY"),
    base_url="https://api.deepseek.com",
)


# 【S1】一次调用封装：与 s0、s1 相同
def ask(messages):
    response = client.chat.completions.create(
        model="deepseek-chat",
        messages=messages,
    )
    return response.choices[0].message.content


# ============================================================
# 【S2 核心新增】messages 定义在循环外面
# 它不再每轮被覆盖，而是一直存在、一直追加 → 历史得以累积
# 对比 s1：只把这一行从循环内移到循环外，行为完全不同
# ============================================================
messages = [
    {"role": "system", "content": "你是一个简洁、友好的中文助手。"}
]

# 【S1】外层循环：运行逻辑在这里
while True:
    user_input = input("\n你：").strip()
    if user_input in {"退出", "quit", "exit"}:
        break

    # 【S2 新增第 1 步】用户的话进历史
    # 删掉它：模型不知道用户刚问过什么
    messages.append({"role": "user", "content": user_input})

    # 【S2 关键变化】请求时带上全部历史（s1 只带当前一句）
    reply = ask(messages)

    # 【S2 新增第 2 步】模型的回答也进历史，下一轮它才"看得见"
    # 删掉它：模型不知道自己刚说过什么，会前后矛盾
    messages.append({"role": "assistant", "content": reply})

    print(f"[AI] {reply}")
