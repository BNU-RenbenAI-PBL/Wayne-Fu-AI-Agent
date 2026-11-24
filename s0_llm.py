# ============================================================
# 【S0】完整独立程序：一次请求，一次回复
#
# 本文件包含的功能：
#   【S0】读取密钥 → 创建客户端 → 发送一次消息 → 打印回复
#
# 这一版不是 Agent，只是"会说话的模型调用"，但它是一切的地基。
# 后面的 s1-s7 全部建立在这套调用方式之上。
# ============================================================

# ------------------------------------------------------------
# import 区：每个 import 是什么、干什么、删掉会怎样
# ------------------------------------------------------------

# 【S0 import 讲解 1/5】load_dotenv
#   来自 python-dotenv 包（不是 Python 自带的，需要 pip 安装）。
#   功能：读取 .env 文本文件，把里面的 KEY=VALUE 设置成环境变量。
#   为什么需要：密钥不该写死在代码里，否则代码一旦上传或分享就泄露了。
#   删掉它：下面的 os.getenv(...) 会读到 None，程序启动即报错。
from dotenv import load_dotenv

# 【S0 import 讲解 2/5】OpenAI
#   来自 openai 包，是 OpenAI 官方客户端库。
#   DeepSeek 的接口兼容 OpenAI 格式，所以复用这个客户端，
#   只要把 base_url 指向 DeepSeek 的地址即可。
#   它负责：发送 messages、接收 response、处理网络请求与重试。
#   删掉它：没有任何东西能替你发请求。
from openai import OpenAI

# 【S0 import 讲解 3/5】os
#   与操作系统交互的标准库。
#   本程序只用它一个函数：os.getenv("DEEPSEEK_API_KEY")，取环境变量。
from os import getenv

# 【S0 import 讲解 4/5】Path
#   来自 pathlib，是跨平台的路径处理工具。
#   本程序用它定位 .env：不管你在哪个目录启动脚本，都能找对文件。
#   它比用字符串拼路径安全，能自动处理 Windows 的反斜杠。
from pathlib import Path

# 【S0 import 讲解 5/5】sys（本版本尚未使用，保留给后续版本）
#   sys 是与 Python 解释器、操作系统环境打交道的标准库。
#   s0 只做一次调用，不需要它；
#   到 s1 引入 while 循环后，才用它设置 Windows 终端 UTF-8 编码。
#   这里先列出来，是为了让 s1 的注释可以对照阅读。
import sys


# ============================================================
# 【S0】运行逻辑
# ============================================================

# 【S0】用 Path 定位脚本所在目录，并从该目录读取 .env
PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

# 【S0】创建客户端：DeepSeek 地址 + 从环境变量取密钥
client = OpenAI(
    api_key=getenv("DEEPSEEK_API_KEY"),
    base_url="https://api.deepseek.com",
)

# 【S0 核心】唯一一次模型调用
response = client.chat.completions.create(
    model="deepseek-chat",      # 【S0】DeepSeek 对话模型
    messages=[                  # 【S0】messages 是列表，每项是 role + content
        {"role": "user", "content": "用一句话解释什么是大语言模型。"}
    ],
)

# 【S0 核心】从返回结构里取出文本
# response.choices[0] 取第一个候选回答，.message.content 取文本内容
print(response.choices[0].message.content)
