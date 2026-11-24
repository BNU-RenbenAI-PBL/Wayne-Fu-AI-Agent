# ============================================================
# 【S1】完整独立程序：多轮对话（刻意不保存历史）
#
# 本文件包含的功能：
#   【S0】读取密钥、创建客户端、发送消息、打印回复
#   【S1 新增】用 while 循环包住"输入-请求-输出"
#   【S1 新增】退出机制（否则程序永远退不出来）
#
# 这一版故意不保存历史，用来亲手体验"失忆"。
# 对比测试：s1 失忆 → s2 记得住。只差 messages 的位置。
# ============================================================

# ------------------------------------------------------------
# import 区：与 s0 相同，新增 sys 的实际使用
# ------------------------------------------------------------

# 【S1 import 讲解 1/5】load_dotenv
#   读取 .env，把 DEEPSEEK_API_KEY 设置成环境变量，避免密钥写死在代码里。
from dotenv import load_dotenv

# 【S1 import 讲解 2/5】OpenAI
#   客户端库，负责与 DeepSeek 通信；DeepSeek 兼容 OpenAI 接口。
from openai import OpenAI

# 【S1 import 讲解 3/5】os
#   本程序只用 os.getenv() 读取密钥。
from os import getenv

# 【S1 import 讲解 4/5】Path
#   跨平台路径处理，用来定位脚本目录、保证 .env 读得到。
from pathlib import Path

# 【S1 import 讲解 5/5】sys
#   s1 开始实际用到它：
#     sys.platform                → 判断是不是 Windows
#     sys.stdout.reconfigure(...) → 把 Windows 终端设成 UTF-8，避免中文乱码
import sys


# ============================================================
# 【S0-S1】公共准备：路径、编码、客户端
# ============================================================

PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

# 【S1 新增】Windows 终端设置 UTF-8，保证中文正常显示
if sys.platform.startswith("win"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

client = OpenAI(
    api_key=getenv("DEEPSEEK_API_KEY"),
    base_url="https://api.deepseek.com",
)


# ============================================================
# 【S1 新增】把 s0 的一次调用封装成函数，循环里反复使用
# ============================================================
def ask(messages):
    response = client.chat.completions.create(
        model="deepseek-chat",
        messages=messages,
    )
    return response.choices[0].message.content


# ============================================================
# 【S1 核心新增】外层循环：运行逻辑在这里
# ============================================================
while True:
    user_input = input("\n你：").strip()

    # 【S1 新增】退出机制，否则程序无法结束
    if user_input in {"退出", "quit", "exit"}:
        break

    # 【S1 关键设计】messages 定义在循环内部：
    # 每一轮都重新创建，把上一轮的内容丢掉 → 失忆的原因就在这里
    # 与 s2 的唯一区别：这一行在循环内，s2 把它移到了循环外
    messages = [{"role": "user", "content": user_input}]

    reply = ask(messages)
    print(f"[AI] {reply}")
