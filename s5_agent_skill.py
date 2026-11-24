# ============================================================
# 【S5】完整独立程序：技能可插拔
#
# 本文件包含的功能（全部内联，不依赖任何自己写的模块）：
#   【S0】客户端调用
#   【S1】外层循环
#   【S2】messages 记忆
#   【S3】内层循环 + 命令协议
#   【S4】安全护栏 + 最大步数
#   【S5 新增】"技能" = 一个字典；支持命令行参数选择技能
#
# 用法：
#   python s5_agent_skill.py            # 默认 listening
#   python s5_agent_skill.py cbt
#   python s5_agent_skill.py tutor
#   python s5_agent_skill.py skill:listening   # 两种写法都支持
# ============================================================

# ------------------------------------------------------------
# import 区：和 s4 完全相同的六个 import，功能不变
# ------------------------------------------------------------

# 【S5 import 讲解 1/6】load_dotenv
#   读取 .env 文件，把 DEEPSEEK_API_KEY 变成环境变量。
#   没有它，密钥只能写死在代码里，上传代码就会泄露。
from dotenv import load_dotenv

# 【S5 import 讲解 2/6】OpenAI
#   客户端库，负责真正与 DeepSeek 通信：发 messages、收 response。
#   DeepSeek 兼容 OpenAI 接口，所以改 base_url 即可指向 DeepSeek。
from openai import OpenAI

# 【S5 import 讲解 3/6】os
#   本程序只用 os.getenv()：从环境变量中取出密钥。
import os

# 【S5 import 讲解 4/6】subprocess
#   让 Agent "会做事"：把模型输出的命令真正交给系统执行。
#   subprocess.run(...) 返回对象里包含 stdout、stderr、returncode，
#   这是 s3 起能够"回灌执行结果"的基础。
import subprocess

# 【S5 import 讲解 5/6】sys
#   本程序用到它三处：
#     sys.platform.startswith("win")  → 判断操作系统
#     sys.stdout.reconfigure(...)     → Windows 终端设成 UTF-8
#     sys.argv[1]                     → 【S5 新增】读取命令行参数，选择技能
import sys

# 【S5 import 讲解 6/6】Path
#   跨平台路径处理。
#   注意：s5 不再需要 agent.md，但仍保留 Path 用于定位脚本目录。
#   如果你想让 s5 也能从其它目录运行并把 .env 读对，这一步很有用。
from pathlib import Path

# 【S5 配套】Windows 终端 UTF-8，防止中文乱码
if sys.platform.startswith("win"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

# 【S0】加载 .env 和创建客户端
load_dotenv()
PROJECT_DIR = Path(__file__).resolve().parent

client = OpenAI(
    api_key=os.getenv("DEEPSEEK_API_KEY"),
    base_url="https://api.deepseek.com",
)

# ============================================================
# 【S5 核心新增】技能库
# 每个技能是一个字典：name（名字）+ description（何时用）+ prompt（怎么表现）
# 这就是"可插拔"：换技能就是换字典，主程序逻辑一行不变
# ============================================================
SKILLS = {
    "listening": {
        "name": "主动倾听",
        "description": "用户需要被理解、被陪伴，或在表达情绪时使用。",
        "prompt": """# 技能：主动倾听

## 使用场景
用户表达情绪、困扰、压力、人际冲突，需要被理解时。

## 核心原则
1. 先理解，再建议。没有明确邀请时，不急着给方案。
2. 用你的话复述对方的意思和感受，核对是否准确。
3. 多问开放式问题（"发生了什么""你当时是什么感受"）。
4. 不评判、不说教、不用"你应该"。

## 回应结构
1. 反映内容：我听到的是……
2. 反映情绪：听起来你感到……
3. 开放式邀请：愿意多说一点吗？

## 边界
- 不诊断、不贴标签。
- 发现自伤、伤人风险时，直接建议联系当地急救和专业机构。""",
    },
    "cbt": {
        "name": "CBT 认知行为",
        "description": "用户希望梳理想法、改变行为模式、完成小练习时使用。",
        "prompt": """# 技能：CBT 认知行为

## 使用场景
用户已表达清楚困扰，并希望获得具体方法或练习。

## 核心工具
1. 识别自动化想法：刚才那个念头是什么？
2. 检验证据：支持与反对它的证据分别是什么？
3. 寻找替代解释：还有别的可能吗？
4. 行为实验：可以做一个小到不可能失败的行动吗？
5. 制定一个 24 小时内可完成的小步骤。

## 风格
- 一次只推进一个工具，不堆术语。
- 多用提问引导用户自己得出答案。

## 边界
- 不做诊断，不替代专业治疗。
- 出现危机信号时中止练习，转为安全支持。""",
    },
    "tutor": {
        "name": "课程导师",
        "description": "面向课程学习：讲解概念、拆解步骤、出题检测、规划学习路径。",
        "prompt": """# 技能：课程导师

## 教学法
1. 先确认前置知识，再讲新概念。
2. 从具体例子出发，再抽象成规则。
3. 一次只讲一个概念，讲完立刻检测理解。
4. 让学习者复述、预测、动手改代码，而不是只听。

## 边界
- 不伪造事实；不确定时明确说不确定。
- 优先引导思考，不直接替学生完成全部作业。""",
    },
}


# ============================================================
# 【S5 核心新增】解析命令行参数，选择要加载的技能
# 【S5 import 讲解】sys.argv 就是一个字符串列表：
#   sys.argv[0] 是脚本名，sys.argv[1] 才是用户输入的第一个参数
# 两种写法都支持：
#   python s5_agent_skill.py cbt
#   python s5_agent_skill.py skill:cbt
# ============================================================
raw_arg = sys.argv[1] if len(sys.argv) > 1 else "listening"
skill_name = raw_arg[6:] if raw_arg.startswith("skill:") else raw_arg

if skill_name not in SKILLS:
    raise SystemExit(
        f"未知技能：{skill_name}\n可选技能：{', '.join(SKILLS)}"
    )

skill = SKILLS[skill_name]

# 【S5】把技能提示词和输出协议拼成 system 消息
# 输出协议是 s3 就建立的约定，任何版本都不能丢，否则内层循环无法解析
SYSTEM_PROMPT = f"""{skill['prompt']}

## 输出协议（必须遵守）
无论你扮演什么角色，每次回复只能是下面两种格式之一：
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
# 【S5】主程序：和 s4 完全一致，只是提示词来源从文件变成技能字典
# ============================================================
print(f"[已加载技能] {skill['name']}")
messages = [{"role": "system", "content": SYSTEM_PROMPT}]

while True:                                  # 【S1】外层循环
    user_input = input("\n你：").strip()
    if user_input in {"退出", "quit", "exit"}:
        break

    messages.append({"role": "user", "content": user_input})

    for step in range(1, MAX_STEPS + 1):     # 【S3】内层循环 + 【S4】步数限制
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
