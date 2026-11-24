# ============================================================
# 【S6】完整独立程序：领域 Agent（课程导师）
#
# 本文件包含的功能（全部内联，不依赖任何自己写的模块）：
#   【S0-S5】客户端、外层循环、记忆、内层循环、安全护栏、技能字典
#   【S6 新增】技能固定为"课程导师"，不再用命令行选择
#
# S6 想证明的命题：
#   领域 Agent = 通用 Agent + 领域技能。
#   换领域只需换技能字典，运行骨架一行不改。
# ============================================================

# ------------------------------------------------------------
# import 区：与 s5 相同，只少了"解析命令行参数"这一用途
# ------------------------------------------------------------

# 【S6 import 讲解 1/6】load_dotenv
#   读取 .env，把 DEEPSEEK_API_KEY 设置成环境变量。
from dotenv import load_dotenv

# 【S6 import 讲解 2/6】OpenAI
#   客户端库，负责与 DeepSeek 通信；DeepSeek 兼容 OpenAI 接口。
from openai import OpenAI

# 【S6 import 讲解 3/6】os
#   只用来 os.getenv() 取密钥。
import os

# 【S6 import 讲解 4/6】subprocess
#   执行模型给出的命令，让 Agent 能真正操作文件系统。
import subprocess

# 【S6 import 讲解 5/6】sys
#   本程序用到：sys.platform（判断系统）、sys.stdout.reconfigure（UTF-8）。
#   注意 s6 不再用 sys.argv，因为技能已经写死在代码里。
import sys

# 【S6 import 讲解 6/6】Path
#   跨平台路径处理，用于定位脚本所在目录，确保 .env 能被正确读取。
from pathlib import Path

# 【S6 配套】Windows 终端 UTF-8
if sys.platform.startswith("win"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

# 【S0】加载 .env 并创建客户端
load_dotenv()
PROJECT_DIR = Path(__file__).resolve().parent

client = OpenAI(
    api_key=os.getenv("DEEPSEEK_API_KEY"),
    base_url="https://api.deepseek.com",
)

# ============================================================
# 【S6 核心】只保留一个技能：课程导师
# 对比 s5：s5 是"技能库"，s6 只有一个字典，直接固定领域身份
# ============================================================
TUTOR_SKILL = {
    "name": "课程导师",
    "description": "面向课程学习：讲解概念、拆解步骤、出题检测、规划学习路径。",
    "prompt": """# 技能：课程导师

## 教学法
1. 先确认前置知识，再讲新概念。
2. 从具体例子出发，再抽象成规则。
3. 一次只讲一个概念，讲完立刻检测理解。
4. 用"如果……会怎样"制造认知冲突。
5. 让学习者复述、预测、动手改代码，而不是只听。

## 回应模板
- 这个概念解决什么问题？
- 用一个最小例子演示。
- 指出常见误解。
- 给一道刚好超出当前水平的练习题。
- 检查学习者是否真的理解。

## 边界
- 不伪造事实；不确定时明确说不确定。
- 优先引导思考，不直接替学生完成全部作业。""",
}

# 【S6】课程导师 + 输出协议
SYSTEM_PROMPT = f"""{TUTOR_SKILL['prompt']}

## 输出协议（必须遵守）
每次回复只能是下面两种格式之一：
- 需要执行命令：命令:XXX（纯命令，一行，不加解释）
- 任务完成：完成:XXX（简要总结）
"""

# 【S4】安全护栏配置
BLOCKED = ("rm -rf /", "rm -rf ~", "format ", "diskpart", "shutdown", "reboot", "mkfs")
CONFIRM_COMMANDS = True
MAX_STEPS = 10


# 【S0】一次模型调用
def ask(messages):
    response = client.chat.completions.create(
        model="deepseek-chat",
        messages=messages,
    )
    return response.choices[0].message.content


# 【S3】判断是否完成
def is_done(reply):
    return reply.strip().startswith(("完成:", "完成："))


# 【S3】解析命令
def parse_command(reply):
    text = reply.strip()
    for label in ("命令:", "命令：", "command:", "command："):
        if text.startswith(label):
            return text[len(label):].strip() or None
    return None


# 【S4】执行命令：带黑名单、确认、超时
def run_command(command, timeout_seconds=20):
    command = command.strip()
    if not command:
        return False, "命令为空"
    if any(pattern in command.lower() for pattern in BLOCKED):
        return False, f"安全策略拒绝执行高危命令：{command}"

    if CONFIRM_COMMANDS:
        print(f"[待执行] {command}")
        try:
            answer = input("允许执行吗？输入 y 执行，其他键跳过：").strip().lower()
        except EOFError:
            answer = ""
        if answer != "y":
            return False, "用户跳过了这条命令。请调整计划或给出总结。"

    if sys.platform.startswith("win"):
        # 先设置子进程控制台编码，避免中文输出乱码
        wrapped = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command
        argv = ["powershell", "-NoProfile", "-NonInteractive", "-Command", wrapped]
    else:
        argv = ["bash", "-lc", command]

    try:
        completed = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_seconds,
        )
    except FileNotFoundError:
        return False, "找不到命令解释器"
    except subprocess.TimeoutExpired:
        return False, f"命令执行超过 {timeout_seconds} 秒，已终止"

    stdout = (completed.stdout or "").strip()
    stderr = (completed.stderr or "").strip()
    if completed.returncode == 0:
        return True, stdout or "(命令成功，但没有输出)"
    return False, stderr or f"命令退出码：{completed.returncode}"


# ============================================================
# 【S6】主程序：运行骨架与 s5 完全一致
# 唯一区别是提示词从"你"改成"学生"，强化领域感
# ============================================================
print(f"[领域 Agent] {TUTOR_SKILL['name']}")
messages = [{"role": "system", "content": SYSTEM_PROMPT}]

while True:
    user_input = input("\n学生：").strip()      # 【S6 细节】输入提示词换了
    if user_input in {"退出", "quit", "exit"}:
        break

    messages.append({"role": "user", "content": user_input})

    for step in range(1, MAX_STEPS + 1):
        reply = ask(messages)
        messages.append({"role": "assistant", "content": reply})
        print(f"[AI] {reply}")

        if is_done(reply):
            break

        command = parse_command(reply)
        if command is None:
            print("[系统] 模型回复不符合格式，要求重试")
            messages.append({
                "role": "user",
                "content": "格式错误。请只输出 `命令:XXX` 或 `完成:XXX`。",
            })
            continue

        ok, result = run_command(command)
        print(f"[系统] {result}")
        prefix = "执行完毕" if ok else "执行失败"
        messages.append({"role": "user", "content": f"{prefix}:{result}"})
    else:
        messages.append({
            "role": "user",
            "content": f"已达到最大步数 {MAX_STEPS}，请用 `完成:...` 总结进展。",
        })
