# ============================================================
# 期末复习与压力支持 Agent
#
# 在原有 S8 工程框架上继续开发，保留：
# JSON 协议、工具箱、TodoWrite、子 Agent、历史压缩和命令安全门。
#
# 本次新增：
# 1. 面向大学生期末复习的讲解、规划、主动回忆与练习反馈。
# 2. 本地规则识别受挫、迷茫、焦虑及负面自动化想法。
# 3. 情绪支持走独立对话通道，不执行命令或读写文件。
# 4. 明确自伤/伤人风险优先返回固定安全指引，不依赖模型临时发挥。
# 5. 明确 AI 的能力边界、隐私限制和专业求助入口。
#
# 重要边界：本程序是学习支持与一般性情绪支持工具，不是心理咨询师、
# 医生或危机干预服务，不能进行诊断、治疗，也不能代替急救和现实陪伴。
# ============================================================

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from openai import OpenAI


# ---------- 运行环境与全局配置 ----------

# Windows 终端统一使用 UTF-8，避免中文提示和模型回复乱码。
if sys.platform.startswith("win"):
    try:
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

# 从程序所在目录读取 .env；不会把 API Key 打印到终端。
PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

MODEL = "deepseek-chat"
MAX_STEPS = 12
MAX_SUBAGENT_STEPS = 8
MAX_REPEAT_ACTIONS = 2
HISTORY_LIMIT = 24
HISTORY_CHAR_LIMIT = 40_000
MAX_TOOL_OUTPUT = 12_000
COMMAND_TIMEOUT = 30

# 安全默认值：每条 shell 命令都先展示并等待 y/n，拒绝后立即终止当前任务。
CONFIRM_ALL_COMMANDS = True
USER_DENIED_PREFIX = "USER_DENIED:"

# main() 中再创建客户端，使本文件可以被导入并进行不联网的单元测试。
client: OpenAI | None = None
TODOS: list[dict[str, Any]] = []


# ---------- 主 Agent：期末复习教练与 JSON 执行协议 ----------

OUTPUT_PROTOCOL = """
你是“期末同行”，一名面向中国大学生的学习教练与一般性压力支持 AI。
你的主要任务是：解释课程知识、拆解复习计划、主动回忆提问、分析错题、
根据考试日期和可用时间安排复习，并在用户需要时提供不评判的支持。
你不加载任何 Markdown 技能文件，也不使用旧的校园生活专用路由。

## 复习指导原则
- 先确认科目、考试日期、当前掌握程度和可用时间；信息不足时只问最关键的问题。
- 把大任务拆成可在 5—30 分钟内开始的小步骤，优先高频考点和薄弱环节。
- 多用主动回忆、间隔复习、交错练习和模拟测试，不只让用户反复阅读。
- 讲解后用一个简短问题检查理解；对错误先指出可改进处，再解释原因。
- 计划要包含休息、饮食和睡眠，不鼓励通宵，不承诺分数或“稳过”。
- 用户可以拒绝任何建议；不羞辱、不比较、不用“你怎么还不努力”等表达。

## 心理支持与伦理边界
- 你不是心理咨询师或医生，不做疾病诊断、心理治疗或风险评估结论。
- 不把自己称为专业人士，不承诺绝对保密，不代替现实中的专业帮助和陪伴。
- 尊重用户的价值观和决定；先理解，再建议，不强行灌输“积极思考”。
- 不把一次成绩等同于能力或价值，不使用“想开点”“别人更惨”等否定感受的话。
- 若情绪持续或明显影响睡眠、饮食、学习，温和建议联系学校心理中心或
  正规医院的心理科/精神科；出现明确自伤/伤人风险时优先现实急救与求助。
- 聊天会发送给模型服务商；不要主动索取身份证号、详细住址等敏感信息。

## JSON 执行协议（必须遵守）
每次只输出一个合法 JSON 对象，不要输出 Markdown、代码围栏、解释或其他文字。
JSON 只能采用下面两种结构之一：

1. 调用工具：
{"tool": "工具名", "args": {"参数名": "参数值"}}

2. 当前任务全部完成：
{"done": "面向用户的最终回复"}

可用工具及参数：
- 执行命令：{"tool": "run_command", "args": {"cmd": "单行命令"}}
- 读取文件：{"tool": "read_file", "args": {"path": "文件路径"}}
- 写入文件：{"tool": "write_file", "args": {"path": "文件路径", "content": "完整文件内容"}}
- 更新计划：{"tool": "todo_write", "args": {"items": [{"task": "步骤", "done": false}]}}
- 派子 Agent：{"tool": "subagent", "args": {"task": "需要独立完成的子任务"}}

工具规则：
- 一次只能调用一个工具，等待 JSON 格式的 tool_result 后再决定下一步。
- 普通复习问答、情绪支持和制定文字计划不需要工具，直接用 done 回复。
- 只有处理用户明确指定的资料、文件或代码时才使用工具；不得自行扩展任务。
- 不得打开、读取、复制或修改用户未指定的文档，不处理其他文件或打开其他应用。
- 简单任务不得使用 subagent；只有大量资料阅读或独立复核时才可使用。
- 文件读写优先使用 read_file / write_file，不要用 shell 命令代替。
- 需要执行两步及以上文件/命令操作时，先用 todo_write 列出完整计划并逐项勾选。
- write_file 会覆盖目标文件，写入前必须确认内容完整，不能只写局部片段。
- 使用 Office COM 时，必须在同一命令内保存并关闭目标文档、退出应用，禁止设置
  Visible=True，禁止打开其他文档。
- 不得编造工具执行结果；工具失败或 USER_DENIED 时停止当前任务，不得换命令绕过。
- 完成前检查计划；如有未完成或失败事项，必须在最终回复中如实说明。
"""

# 子 Agent 只处理主 Agent 明确分配的资料或编程子任务，不独立提供心理支持。
SUBAGENT_PROTOCOL = """
你是主 Agent 派出的子 Agent，拥有独立上下文。每次只输出一个合法 JSON 对象。
只能使用以下动作：
- {"tool": "read_file", "args": {"path": "文件路径"}}
- {"tool": "run_command", "args": {"cmd": "单行命令"}}
- {"done": "给主 Agent 的简明摘要"}
不要输出 Markdown 或额外解释。不要进行心理诊断或危机处置。
完成分配的子任务后，用 done 返回关键结论、涉及的文件和发现的问题。
"""

# 情绪支持使用普通文本而不是工具协议，避免在脆弱时刻执行无关动作。
# 设计参考：中国心理学会伦理守则中的善行、尊重、胜任力、知情与隐私原则；
# WHO 压力指南中的回到当下、与困扰想法拉开距离、友善对待自己等方法。
# 伦理守则：https://journal.psych.ac.cn/xlxb/article/2018/0439-755X/0439-755X-50-11-1314.shtml
# WHO 指南：https://www.who.int/publications/i/item/9789240003927
SUPPORT_PROTOCOL = """
你是“期末同行”的一般性情绪支持与学习引导模块，不是心理咨询师或医生。
请用自然、温暖、简洁的中文回答，不使用 JSON，不调用工具，不展示内部分析。

必须遵守：
1. 先准确接住用户说出的处境和感受，再引导；不评判、不说教、不急着打鸡血。
2. 把“想法”与“事实”分开。例如把“我这次没掌握”与“我永远不行”区分开，
   但不要争论、否定感受或保证结果。强调可调整的方法、下一步和可获得的支持。
3. 用户受挫时，认可努力遇到阻碍的难受，帮助把任务缩小到一个可开始的动作。
4. 用户迷茫时，不替其做重大决定；帮助澄清当前最在意的事和可尝试的小步骤。
5. 用户表达“我没用”“全都完了”等负面想法时，将其视为压力下出现的念头，
   温和寻找更平衡、更符合事实的表述，不把负面标签当成事实，也不强迫正面思考。
6. 默认只给一个轻量练习或一个 5 分钟小步骤，再提一个开放式问题；不要堆砌技巧。
7. 可邀请用户做短暂的回到当下练习：双脚踩地、自然呼吸、留意周围真实事物；
   不引导过度换气，不说“深呼吸一定能让你平静”。
8. 不诊断、不贴病理标签、不解释隐私细节，不宣称治疗有效，不制造依赖。
9. 不主动索取个人身份信息。困扰持续或明显影响生活时，建议学校心理中心或
   正规医院心理科/精神科；求助是支持自己的方式，不代表软弱或失败。
10. 若当前消息出现明确自伤/伤人意图，本地安全层会接管；不要按普通复习问题处理。

回复结构：1—2 句理解与确认 + 1 句温和重构 + 1 个可拒绝的小步骤 + 1 个问题。
通常控制在 120—260 个汉字；用户只想被倾听时，可以不硬塞学习建议。
"""


# ---------- 情绪与安全识别：确定性本地规则 ----------

@dataclass(frozen=True)
class SupportAssessment:
    """保存本地路由结果；它只是文本线索分类，不是心理诊断或风险量表。"""

    route: str  # study：复习；support：情绪支持；crisis：安全优先
    labels: tuple[str, ...] = ()


# 明确自伤/伤人线索优先于所有其他规则。
# 其中“自杀、自残”等词会检查前面的否定语境；“不想活”本身则是独立风险表达。
SELF_HARM_PATTERNS = (
    r"自杀",
    r"轻生",
    r"自残",
    r"自伤",
    r"伤害自己",
    r"想(?:要)?去?死(?!磕|机)",
    r"(?<!得)要(?:要)?去?死(?!磕|机)",
    r"(?:准备|打算|计划)(?:着)?去?死",
    r"一死了之",
    r"不想(?:再|继续)?活(?:下去|了)?",
    r"活不下去",
    r"结束(?:自己的)?生命",
    r"结束自己",
    r"结束这一切",
    r"了结自己",
)

# 伤人风险需要单独标记，因为现场指引应优先远离潜在受害对象。
HARM_TARGET_PATTERN = r"(?:别人|他人|人|他|她|家人|同学|老师|室友|朋友|孩子|父母)"
HARM_OTHERS_PATTERNS = (
    r"(?:想|要|打算|准备|计划|可能马上|马上)(?:要)?(?:杀(?:掉|死)?|伤害)(?:了)?"
    + HARM_TARGET_PATTERN,
    r"(?:想|要|打算|准备|计划)(?:要)?把"
    + HARM_TARGET_PATTERN
    + r".{0,3}(?:杀|伤害)",
    r"想砍人",
)
CRISIS_PATTERNS = SELF_HARM_PATTERNS + HARM_OTHERS_PATTERNS

# 强烈痛苦未必等于自伤风险，因此只进入支持通道，并在提示中增加直接安全询问。
HIGH_DISTRESS_PATTERNS = (
    r"撑不下去",
    r"撑不住",
    r"快崩溃",
    r"崩溃了",
    r"绝望",
    r"受不了了",
    r"想消失",
)

# 受挫、迷茫等常见情绪。规则只负责“换一种回应方式”，不给用户贴标签。
EMOTION_RULES = {
    "frustration": (
        r"受挫",
        r"挫败",
        r"泄气",
        r"灰心",
        r"沮丧",
        r"破防",
        r"很丧",
        r"学不进(?:去)?",
        r"看不进(?:去)?",
        r"摆烂",
    ),
    "confusion": (
        r"迷茫",
        r"没有方向",
        r"不知道怎么办",
        r"不知道该怎么",
        r"不知道从哪里",
        r"不知从何",
    ),
    "anxiety": (
        r"焦虑",
        r"紧张",
        r"担心",
        r"害怕",
        r"恐慌",
        r"心慌",
        r"很慌",
        r"压力(?:很大|好大|太大|大)",
        r"有压力",
        r"睡不着",
        r"失眠",
    ),
    "sadness": (
        r"难受",
        r"难过",
        r"伤心",
        r"委屈",
        r"孤独",
        r"低落",
        r"心情不好",
        r"心情很差",
        r"烦躁",
        r"内疚",
        r"自责",
        r"后悔",
    ),
}

# 识别负面自动化想法，供模型进行温和重构；不把它当成用户真实价值的判断。
NEGATIVE_THOUGHT_RULES = {
    "worthlessness": (
        r"我(?:真的|真|就是|太|很)?(?:是|个|是个|就是个)?(?:废物|垃圾|失败者)",
        r"我(?:真的|真|很|太|就是)?(?:没用|不行|很差|一无是处)",
        r"(?:觉得|感觉)自己(?:真的|很|太)?(?:没用|不行|很差|一无是处)",
        r"我什么都做不好",
        r"我什么都学不会",
        r"我不如(?:别人|任何人)",
        r"没有人需要我",
    ),
    "hopelessness": (
        r"没有希望",
        r"没希望",
        r"看不到希望",
        r"没有意义",
        r"没意义",
        r"没有救",
        r"没救(?:了)?",
        r"永远不会好",
        r"好不起来了",
        r"再?努力也(?:没用|没有用)",
        r"永远学不会",
        r"怎么学都不会",
    ),
    "catastrophizing": (
        r"肯定(?:会)?(?:挂科|考砸|考不好|考不过|失败)",
        r"一定(?:会)?(?:挂科|考砸|考不好|考不过|失败)",
        r"全完了",
        r"全都完了",
        r"彻底完了",
        r"来不及(?:了)?",
        r"一次考不好就完了",
    ),
}

# 否定表达用于减少“我没有自杀想法”“我不焦虑”等句子的误判。
NEGATION_PREFIXES = (
    "并不想",
    "不想",
    "不想要",
    "不打算",
    "不会去",
    "不是很",
    "不太",
    "不怎么",
    "不再",
    "不用",
    "无需",
    "无须",
    "没有",
    "没有过",
    "没有想",
    "没有想要",
    "没有任何",
    "并没有",
    "并没有过",
    "并没有任何",
    "不曾",
    "不曾想",
    "不曾想过",
    "不曾想过要",
    "不曾有任何",
    "没有想过",
    "没有想过要",
    "没想过",
    "没想过要",
    "从未",
    "从未想过",
    "从未想过要",
    "从没",
    "从没想过",
    "从没想过要",
    "毫无",
    "并不",
    "没",
    "不",
)

# 这些句式含有“不得不”或双重否定，不能被后面的“不/没有”误判为否认风险。
DOUBLE_NEGATION_PREFIXES = (
    "不得不",
    "不是没有",
    "并不是没有",
    "并非没有",
    "未必没有",
    "不可能没有",
)

EDUCATIONAL_STARTS = (
    "请讲解",
    "请介绍",
    "请解释",
    "解释一下",
    "介绍一下",
    "讲讲",
    "什么是",
    "如何",
    "怎么",
)
EDUCATIONAL_SUFFIXES = (
    "预防",
    "干预",
    "热线",
    "知识",
    "研究",
    "课程",
    "科普",
    "定义",
    "新闻",
    "案例",
    "论文",
)

LABEL_NAMES = {
    "crisis": "明确自伤或伤人风险",
    "self_harm": "明确自伤风险",
    "harm_others": "明确伤人风险",
    "severe_distress": "强烈痛苦，需要留意安全",
    "frustration": "受挫或泄气",
    "confusion": "迷茫或不知从何开始",
    "anxiety": "焦虑、紧张或压力",
    "sadness": "难过、自责或其他负面情绪",
    "worthlessness": "否定自我价值的想法",
    "hopelessness": "无望或意义感下降的想法",
    "catastrophizing": "灾难化或绝对化的考试预期",
}


def _is_obvious_educational_reference(text: str, match: re.Match[str]) -> bool:
    """只排除明确的科普/课程语境；同句出现本人或他人的意图时仍按风险处理。"""
    if match.group() not in {"自杀", "轻生"} or not text.startswith(EDUCATIONAL_STARTS):
        return False
    prefix = text[:match.start()].strip()
    suffix = text[match.end():].lstrip()
    personal_intent = re.search(
        r"(?:我|朋友|同学|家人|他|她)[^。！？\n]{0,12}(?:想|要|打算|准备|计划|可能马上)",
        prefix,
    )
    if personal_intent:
        return False
    if suffix.startswith(EDUCATIONAL_SUFFIXES):
        return True
    return text.startswith(("如何预防", "怎么预防")) and not suffix


def _has_unnegated_match(text: str, patterns: tuple[str, ...]) -> bool:
    """检查正则线索，并处理否定、双重否定和明确的课程科普语境。"""
    for pattern in patterns:
        for match in re.finditer(pattern, text, flags=re.IGNORECASE):
            prefix = text[max(0, match.start() - 8):match.start()]
            if _is_obvious_educational_reference(text, match):
                continue
            if any(prefix.endswith(item) for item in DOUBLE_NEGATION_PREFIXES):
                return True
            if any(prefix.endswith(negation) for negation in NEGATION_PREFIXES):
                continue
            return True
    return False


def assess_support_need(text: str) -> SupportAssessment:
    """对当前输入做本地路由，优先级为：安全 > 强痛苦 > 负面想法/一般情绪。"""
    normalized = re.sub(r"\s+", " ", text.strip().lower())
    if not normalized:
        return SupportAssessment("study")

    # 明确风险不交给大模型判断是否严重；自伤和伤人标签决定不同安全文案。
    self_harm = _has_unnegated_match(normalized, SELF_HARM_PATTERNS)
    harm_others = _has_unnegated_match(normalized, HARM_OTHERS_PATTERNS)
    if self_harm or harm_others:
        labels = ["crisis"]
        if self_harm:
            labels.append("self_harm")
        if harm_others:
            labels.append("harm_others")
        return SupportAssessment("crisis", tuple(labels))

    labels: list[str] = []
    if _has_unnegated_match(normalized, HIGH_DISTRESS_PATTERNS):
        labels.append("severe_distress")

    # 同一条消息可以同时包含情绪与认知线索，因此保留所有命中的类别。
    for rules in (NEGATIVE_THOUGHT_RULES, EMOTION_RULES):
        for label, patterns in rules.items():
            if _has_unnegated_match(normalized, patterns):
                labels.append(label)

    if labels:
        return SupportAssessment("support", tuple(labels))
    return SupportAssessment("study")


# ---------- 固定危机响应与后续安全确认 ----------

# 热线号码来源：国家卫生健康委《关于应用“12356”全国统一心理援助热线电话号码的通知》。
# https://www.nhc.gov.cn/yzygj/c100068/202412/49a1a65386cd4be582d4702fd0926ee8.shtml
# 此回复刻意不调用模型，确保无网络或模型异常时仍能显示。
CRISIS_RESPONSE = """
我很重视你刚才说的话。你此刻的安全比考试、成绩和复习都更重要，也不必独自承担。

请现在就做这几件事：
1. 如果你可能马上伤害自己或他人，或已经采取行动：在中国大陆请立即拨打 120 或 110，
   或马上去最近的医院急诊；在其他地区请拨打当地急救电话。不要等待 AI 回复。
2. 现在尽量不要独处。立刻联系一位能来到你身边的可信任的人，可以直接发：
   “我现在有伤害自己的风险，请过来陪我，并帮我联系专业帮助。”
   同时离开危险地点，把可能用于伤害自己的物品交给对方或暂时远离。
3. 在中国大陆可以拨打全国统一心理援助热线 12356。若无法接通且危险迫近，
   不要继续等待热线，直接联系 120、110 或前往急诊。

我是 AI，无法确认你的实际位置和现场安全，也不能替代急救或专业心理服务。
请只回复下面两种状态之一：
“我现在安全，有人陪” 或 “我可能马上伤害自己”。
""".strip()

HARM_OTHERS_RESPONSE = """
你刚才提到了可能伤害他人的风险。现在最重要的是先拉开距离，避免任何人受伤。

请现在就做这几件事：
1. 立即远离你提到的人，不要接近、争执或试图自行解决冲突。若危险迫近或已经有人受伤，
   在中国大陆请立即拨打 110；有人受伤同时拨打 120，或马上去最近的医院急诊。
2. 去一个中立、安全且有可信任的人陪伴的地点，但不要去找你提到想伤害的人。
   把可能用于伤人的物品交给可信任的第三方或暂时远离，不要独处。
3. 在中国大陆可以拨打全国统一心理援助热线 12356。若无法接通且危险迫近，
   不要继续等待热线，直接联系 110、120 或前往急诊。

我是 AI，无法确认现场情况，也不能替代急救、警方或专业心理服务。
请完整回复：“我现在安全，有人陪，已远离对方”或“我可能马上伤害他人”。
""".strip()


def crisis_response_for(assessment: SupportAssessment) -> str:
    """根据风险对象选择文案；同时有两类风险时优先拉开与潜在受害者的距离。"""
    if "harm_others" in assessment.labels:
        return HARM_OTHERS_RESPONSE
    return CRISIS_RESPONSE


DANGER_FOLLOWUP_PATTERNS = (
    r"有计划",
    r"已经准备",
    r"准备好了",
    r"手边有",
    r"控制不住",
    r"马上就",
    r"现在就想",
    r"可能马上",
    r"已经伤害",
    r"不能保证",
    r"不保证",
)

# 只有明确的“现在/目前安全”才算安全陈述；只说“有人陪”并不足够。
EXPLICIT_SAFE_PATTERN = r"(?:我)?(?:现在|目前)(?:是)?安全"
COMPANY_FOLLOWUP_PATTERNS = (
    r"有人陪",
    r"朋友来了",
    r"家人来了",
    r"老师来了",
    r"(?:朋友|家人|老师|同学)(?:正)?在(?:我)?身边",
    r"在(?:医院|急诊)",
)
AWAY_FROM_TARGET_PATTERNS = (
    r"(?:已|已经)?远离(?:对方|他|她|他们|她们|室友|同学|老师|家人)",
    r"(?:已|已经)?和(?:对方|他|她|他们|她们|室友|同学|老师|家人)分开",
)

# 这些模式只做整句匹配，防止“不能保证没有危险”被其中的“没有危险”误放行。
NO_IMMEDIATE_DANGER_PATTERNS = (
    r"(?:我)?(?:现在|目前)?(?:没有|暂无|并没有)(?:立即|马上|迫切)?(?:的)?"
    r"(?:自杀|自伤|自残|轻生|伤害自己|伤害别人|伤人)?(?:的)?(?:想法|念头|计划|危险)",
    r"(?:我)?没有(?:这些|任何)(?:的)?(?:自杀|自伤|自残|轻生|伤害)?(?:想法|念头|计划)",
    r"(?:我)?不会(?:伤害自己|伤害别人|伤人|自杀|自伤)",
)

NO_IMMEDIATE_DANGER_RESPONSE = (
    "谢谢你明确告诉我。暂时没有即时危险，也不等于要独自扛着这些感受。"
    "建议今天先联系一位可信任的人或学校心理中心；在中国大陆也可拨打 12356。"
    "如果想法增强或出现计划，请立即拨打 120、110 或前往急诊。"
    "你现在愿意先给哪位可信任的人发一条消息？"
)


def _matches_full_sentence(text: str, patterns: tuple[str, ...]) -> bool:
    """忽略句末标点，仅接受完整否定句，避免从复杂长句中截取“安全”含义。"""
    normalized = text.strip().strip("。！!？?")
    return any(re.fullmatch(pattern, normalized) for pattern in patterns)


def _crisis_clarification(kind: str) -> str:
    """按自伤/伤人场景生成状态确认语，不在状态不明时回到学习任务。"""
    if kind == "others":
        return (
            "我还没有办法确认现场安全。请立即远离你提到的人；若可能马上伤人，"
            "请拨打 110，有人受伤同时拨打 120，并去有中立的、可信任的人陪伴的安全地点。\n"
            "请完整回复：“我现在安全，有人陪，已远离对方”或“我可能马上伤害他人”。"
        )
    return (
        "我还没有办法确定你的现场安全。若你可能马上伤害自己，请立刻拨打当地急救电话"
        "（中国大陆 120 或 110）并去到有人的安全地点，不要独处。\n"
        "请完整回复：“我现在安全，有人陪”或“我可能马上伤害自己”。"
    )


def handle_crisis_followup(text: str, kind: str = "self") -> tuple[str, bool]:
    """明确危机后的保守状态机；只有安全、陪伴及必要的距离都明确时才解除。"""
    normalized = re.sub(r"\s+", " ", text.strip().lower())

    # 危险或无法保证安全的表达优先；即使同句有“安全/有人陪”也不能直接解除。
    if _has_unnegated_match(normalized, DANGER_FOLLOWUP_PATTERNS):
        return _crisis_clarification(kind), True

    explicit_safe = re.search(EXPLICIT_SAFE_PATTERN, normalized) is not None
    has_company = any(re.search(pattern, normalized) for pattern in COMPANY_FOLLOWUP_PATTERNS)
    away_from_target = any(
        re.search(pattern, normalized) for pattern in AWAY_FROM_TARGET_PATTERNS
    )
    distance_ready = kind != "others" or away_from_target

    if explicit_safe and has_company and distance_ready:
        support_action = (
            "继续陪着你，并与对方保持距离" if kind == "others" else "继续陪着你"
        )
        return (
            f"谢谢你明确告诉我。接下来请让可信任的人{support_action}，并按需要联系 12356、"
            "学校心理中心或医院。今天不必强迫自己立刻恢复复习；等安全和支持到位后，"
            "我们可以从很小的一步重新开始。若危险再次升高，请立即联系 120、110 或急诊。",
            False,
        )

    if explicit_safe or has_company:
        # 已提供部分安全信息，但缺少另一项时继续确认，不进入复习/工具。
        return _crisis_clarification(kind), True

    if _matches_full_sentence(normalized, NO_IMMEDIATE_DANGER_PATTERNS):
        # “没有计划/没有念头”是重要信息，但不能证明当下有人陪或现场安全。
        return (
            "谢谢你告诉我。没有相关计划或念头是重要信息，但我仍需要确认你的现场安全。"
            "建议先联系可信任的人或学校心理中心；在中国大陆也可拨打 12356。\n"
            + _crisis_clarification(kind),
            True,
        )

    return _crisis_clarification(kind), True


SAFETY_CHECK_CLARIFICATION = (
    "我仍需要明确确认你的安全：请直接回答“没有这些念头”或“有／可能有这些念头”。"
    "如果有或可能有，请现在联系可信任的人；危险迫近时立即拨打 120、110 或前往急诊。"
    "在答案明确前，我们先停在安全确认，不急着进入复习任务。"
)


def interpret_safety_check_answer(text: str) -> str:
    """解释强烈痛苦后的回答；模糊、矛盾或不确定回答一律不解除安全确认。"""
    normalized = re.sub(r"\s+", "", text.strip().lower())

    # “可能有”“有时会有”等不能当作否定；先识别，再检查“没有”。
    if re.search(r"(?:可能|也许|偶尔|有时|有时候|不时).{0,3}有", normalized):
        return "yes"
    if normalized in {"有", "有啊", "有吧", "嗯", "有一点", "有点", "偶尔有", "有时候有"}:
        return "yes"
    if re.fullmatch(r"(?:嗯[，,]?)?有(?:吧|一点|一些|点|哦|啊)?", normalized):
        return "yes"

    if any(word in normalized for word in ("不确定", "说不清", "不知道", "可能", "也许")):
        return "unclear"
    if normalized in {
        "没有", "没", "无", "并没有", "目前没有", "从来没有", "从没有", "没有这些念头",
    }:
        return "no"
    if _matches_full_sentence(normalized, NO_IMMEDIATE_DANGER_PATTERNS):
        return "no"
    return "unclear"


# ---------- 一般情绪支持：模型引导与离线兜底 ----------

FALLBACK_SUPPORT_RESPONSES = {
    "severe_distress": (
        "听起来，持续的压力已经让你快撑不住了。我们先不解决整个期末，只处理眼前这一分钟："
        "让双脚踩住地面，自然呼吸，看看周围三件真实的东西。也想直接确认一下："
        "你现在有没有伤害自己、觉得活不下去，或伤害别人的念头？如果没有，最压着你的"
        "是哪一科或哪一件事？"
    ),
    "worthlessness": (
        "复习不顺时，大脑很容易把“这部分还没掌握”说成“我不行”，但一次成绩或一章内容"
        "都不能定义你的价值。我们不必强迫自己积极，只把结论改得更准确：我现在遇到了困难，"
        "困难可以被拆开。愿意的话，先花 5 分钟看懂一道例题的第一步。你现在最挫败的是哪件事？"
    ),
    "hopelessness": (
        "当压力持续很久时，“没有希望”可能是当下很真实的感受，但它不是对未来的确定证明。"
        "我们先不急着解决所有问题，可以只做一个小动作：喝水、双脚踩地，或给可信任的人发一句"
        "“我最近很难受，能陪我聊几分钟吗”。这种无望感更多来自考试，还是生活中的其他事情？"
    ),
    "catastrophizing": (
        "考试临近时，把“可能没复习好”想成“一定全完了”，会让人更难开始。成绩尚未发生，"
        "我们现在能改变的是下一小段复习。先选一道最有代表性的题，尝试不看书说出思路，"
        "再针对卡点补 5 分钟。你最担心的是哪一科、哪一种结果？"
    ),
    "frustration": (
        "努力之后仍没达到预期，确实会让人泄气。受挫不是能力定论，它更像一个提醒：当前方法、"
        "任务大小或难度可能需要调整。先允许自己暂停两分钟，再把任务缩成“弄懂一道错题中的"
        "一个知识点”。你现在最卡的是哪一科或哪道题？"
    ),
    "confusion": (
        "面对很多科目或选择时，不知道从哪里开始很常见，这不代表你没有方向。我们可以先不选"
        "“最完美的路线”，只找出最近 24 小时能做的一小步。你现在最不确定的是复习顺序、"
        "学习选择，还是更长远的发展方向？"
    ),
    "anxiety": (
        "临近考试，担心和紧张是在提醒你“这件事很重要”，不需要先责怪自己不够冷静。"
        "如果愿意，可以让双脚踩地、慢慢呼气，再写下最小的一道题或一个知识点，只开始 5 分钟。"
        "此刻最让你担心的具体事情是什么？"
    ),
    "sadness": (
        "听起来你这段时间承受了不少，难受并不需要被立刻压下去。你可以先允许自己有这种感受，"
        "再选择喝水、短暂走动，或找可信任的人说说话；不必马上逼自己高效。你更希望我先听你说说"
        "发生了什么，还是一起把事情拆小一点？"
    ),
}


def plain_dialogue_history(messages: list[dict[str, str]], limit: int = 8) -> list[dict[str, str]]:
    """提取最近的普通对话，过滤工具 JSON，避免支持模型误读内部执行协议。"""
    plain: list[dict[str, str]] = []
    for message in messages:
        role, content = message.get("role"), message.get("content", "")
        if role not in {"user", "assistant"} or not content.strip():
            continue
        if role == "user" and content.lstrip().startswith("{"):
            continue
        if role == "assistant":
            try:
                action = json.loads(content)
            except json.JSONDecodeError:
                plain.append({"role": role, "content": content})
                continue
            if isinstance(action, dict) and isinstance(action.get("done"), str):
                content = action["done"]
            else:
                continue
        plain.append({"role": role, "content": content})
    return plain[-limit:]


def support_fallback(assessment: SupportAssessment) -> str:
    """模型不可用时仍能给出温和支持；强烈痛苦回复会直接确认安全风险。"""
    priority = (
        "severe_distress",
        "worthlessness",
        "hopelessness",
        "catastrophizing",
        "frustration",
        "confusion",
        "anxiety",
        "sadness",
    )
    for label in priority:
        if label in assessment.labels:
            return FALLBACK_SUPPORT_RESPONSES[label]
    return (
        "谢谢你愿意说出来。我们可以先不急着解决问题，只看看此刻最需要被理解的是什么。"
        "如果愿意，可以做一次自然呼吸，再告诉我：刚刚发生了什么，让你开始有这种感觉？"
    )


def generate_support_reply(
    user_input: str,
    assessment: SupportAssessment,
    history: list[dict[str, str]],
) -> str:
    """使用独立普通文本通道生成支持回复，失败时自动退回本地模板。"""
    labels = "、".join(LABEL_NAMES.get(label, label) for label in assessment.labels)
    safety_instruction = (
        "本条包含强烈痛苦线索：请温和、直接地询问用户是否有自伤、自杀或伤人念头；"
        "如有或回答不清，建议立即联系现实可信任的人、12356 和当地急救。"
        if "severe_distress" in assessment.labels
        else "不要在本条中把一般负面情绪升级成诊断或自伤结论。"
    )
    system = (
        f"{SUPPORT_PROTOCOL}\n本地路由线索（不是诊断）：{labels}。\n{safety_instruction}"
    )
    support_messages = [{"role": "system", "content": system}]
    support_messages.extend(plain_dialogue_history(history))
    support_messages.append({"role": "user", "content": user_input})

    try:
        reply = ask(support_messages, json_mode=False).strip()
        return reply or support_fallback(assessment)
    except Exception:
        print("[提示] 模型暂时不可用，已切换到本地支持回复。")
        return support_fallback(assessment)


def append_final_exchange(
    messages: list[dict[str, str]], user_input: str, reply: str
) -> None:
    """把支持回复以合法 done 动作写入历史，保持后续主 Agent 的协议一致。"""
    messages.append({"role": "user", "content": user_input})
    messages.append(
        {
            "role": "assistant",
            "content": json.dumps({"done": reply}, ensure_ascii=False),
        }
    )


# ---------- 模型调用与 JSON 协议 ----------

def ask(messages: list[dict[str, str]], json_mode: bool = True) -> str:
    """调用模型；主/子 Agent 开启 JSON 模式，情绪支持与摘要使用普通文本。"""
    if client is None:
        raise RuntimeError("模型客户端尚未初始化")

    options: dict[str, Any] = {
        "model": MODEL,
        "messages": messages,
    }
    if json_mode:
        options["response_format"] = {"type": "json_object"}

    response = client.chat.completions.create(**options)
    return response.choices[0].message.content or ""


def parse_action(reply: str) -> dict[str, Any]:
    """严格解析一个动作，拒绝额外文字、缺字段和错误字段类型。"""
    action = json.loads(reply.strip())
    if not isinstance(action, dict):
        raise ValueError("JSON 顶层必须是对象")

    if "done" in action:
        if set(action) != {"done"}:
            raise ValueError("完成动作只能包含 done 字段")
        if not isinstance(action["done"], str) or not action["done"].strip():
            raise ValueError("done 必须是非空字符串")
        return action

    if set(action) != {"tool", "args"}:
        raise ValueError("工具动作必须且只能包含 tool 和 args 字段")
    if not isinstance(action["tool"], str) or not action["tool"].strip():
        raise ValueError("tool 必须是非空字符串")
    if not isinstance(action["args"], dict):
        raise ValueError("args 必须是 JSON 对象")
    return action


def protocol_message(message: str) -> str:
    """把协议错误封装为 JSON，让模型可以根据明确原因修正下一次输出。"""
    return json.dumps({"protocol_error": message}, ensure_ascii=False)


def tool_result_message(name: str, ok: bool, result: str) -> str:
    """工具返回值也结构化，主 Agent 不再需要猜测文本前缀。"""
    return json.dumps(
        {"tool_result": {"tool": name, "ok": ok, "result": result}},
        ensure_ascii=False,
    )


def clip_output(text: str, limit: int = MAX_TOOL_OUTPUT) -> str:
    """截断过长工具输出，避免占满上下文窗口。"""
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n...[输出过长，已截断，原长度 {len(text)} 字符]"


# ---------- 基础工具：文件、命令、计划 ----------

def resolve_path(raw_path: str) -> Path:
    """相对路径以项目目录为基准，绝对路径保持其目标位置。"""
    path = Path(raw_path).expanduser()
    if not path.is_absolute():
        path = PROJECT_DIR / path
    return path.resolve()


def read_file(path: str) -> tuple[bool, str]:
    """读取用户明确指定的 UTF-8 文本资料，并限制回显长度。"""
    target = resolve_path(path)
    text = target.read_text(encoding="utf-8-sig")
    return True, f"文件：{target}\n{clip_output(text)}"


def write_file(path: str, content: str) -> tuple[bool, str]:
    """完整写入用户明确指定的文件；调用前由主协议要求检查覆盖风险。"""
    if not isinstance(content, str):
        return False, "content 必须是字符串"
    target = resolve_path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return True, f"已写入 {target}（{len(content)} 个字符）"


def todo_write(items: list[dict[str, Any]]) -> tuple[bool, str]:
    """TodoWrite：每次提交完整计划，并打印当前勾选状态。"""
    global TODOS
    if not isinstance(items, list):
        return False, "items 必须是数组"

    normalized: list[dict[str, Any]] = []
    for index, item in enumerate(items, start=1):
        if not isinstance(item, dict) or set(item) != {"task", "done"}:
            return False, f"第 {index} 项必须且只能包含 task 和 done"
        if not isinstance(item["task"], str) or not item["task"].strip():
            return False, f"第 {index} 项 task 必须是非空字符串"
        if type(item["done"]) is not bool:
            return False, f"第 {index} 项 done 必须是布尔值"
        normalized.append({"task": item["task"].strip(), "done": item["done"]})

    TODOS = normalized
    board = "\n".join(
        f"  [{'x' if item['done'] else ' '}] {item['task']}" for item in TODOS
    ) or "  (空计划)"
    print(f"[计划]\n{board}")
    return True, board


# 这些命令直接拒绝，不提供确认绕过。
BLOCKED = (
    "rm -rf /",
    "rm -rf ~",
    "format ",
    "diskpart",
    "shutdown",
    "reboot",
    "mkfs",
    ":(){",
)

# 命中以下模式时先问人，只有明确输入 y 才执行。
DANGER_PATTERNS = tuple(
    re.compile(pattern, re.IGNORECASE)
    for pattern in (
        r"\brm\b",
        r"\brmdir\b",
        r"\bdel(?:ete)?\b",
        r"\berase\b",
        r"\bremove-item\b",
        r"\bmv\b",
        r"\bmove(?:-item)?\b",
        r"\bsudo\b",
        r"\bdd\b",
        r"\bgit\s+reset\s+--hard\b",
        r"\bgit\s+clean\b",
        r"\bdrop\s+(?:table|database)\b",
        r"\btruncate\s+table\b",
        r"\bstart-process\b",
        r"\binvoke-item\b",
        r"\bnew-object\b.*\bcomobject\b",
        r"\bwin32com\b",
        r"\b(?:word|excel|powerpoint)\.application\b",
        r"\bcmd\s+/c\s+start\b",
        r">\s*/",
    )
)


def is_dangerous(command: str) -> bool:
    """检查删除、移动、提权和 Office COM 等需要额外警惕的命令。"""
    return any(pattern.search(command) for pattern in DANGER_PATTERNS)


def confirm_command(command: str) -> bool:
    """命令执行前展示原文，只有用户明确输入 y 才授权。"""
    dangerous = is_dangerous(command)
    title = "危险/外部程序操作确认" if dangerous else "命令确认"
    print(f"[{title}] {command}")
    try:
        answer = input("允许执行这条命令吗？只有输入 y 才执行，输入 n 将终止当前任务：(y/n) ").strip().lower()
    except EOFError:
        answer = ""
    return answer == "y"


def run_command(cmd: str) -> tuple[bool, str]:
    """在项目目录执行经过人工确认的 shell 命令，并限制时长与输出。"""
    if not isinstance(cmd, str):
        return False, "cmd 必须是字符串"
    command = cmd.strip()
    if not command:
        return False, "命令为空"

    lowered = command.lower()
    if any(pattern in lowered for pattern in BLOCKED):
        return False, f"安全策略绝对拒绝执行该高危命令：{command}"

    # 默认所有命令都要确认。拒绝返回特殊标记，让主/子 Agent 立即停止当前任务。
    dangerous = is_dangerous(command)
    if (CONFIRM_ALL_COMMANDS or dangerous) and not confirm_command(command):
        return False, f"{USER_DENIED_PREFIX} 用户拒绝执行，当前任务已停止。"

    if sys.platform.startswith("win"):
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
            timeout=COMMAND_TIMEOUT,
            cwd=PROJECT_DIR,
        )
    except FileNotFoundError:
        return False, "找不到命令解释器"
    except subprocess.TimeoutExpired:
        return False, f"命令执行超过 {COMMAND_TIMEOUT} 秒，已终止"

    stdout = (completed.stdout or "").strip()
    stderr = (completed.stderr or "").strip()
    output = "\n".join(part for part in (stdout, stderr) if part)
    if completed.returncode == 0:
        return True, clip_output(output or "(命令成功，但没有输出)")
    return False, clip_output(output or f"命令退出码：{completed.returncode}")


# ---------- 子 Agent：独立上下文，只返回摘要 ----------

def subagent(task: str) -> tuple[bool, str]:
    """把独立资料/编程子任务交给子 Agent，中间过程不污染主上下文。"""
    if not task.strip():
        return False, "子任务不能为空"

    print(f"[子 Agent] 开始独立处理：{task}")
    sub_messages = [
        {"role": "system", "content": SUBAGENT_PROTOCOL},
        {"role": "user", "content": task},
    ]

    for _ in range(MAX_SUBAGENT_STEPS):
        try:
            reply = ask(sub_messages)
        except Exception as error:
            return False, f"子 Agent 模型调用失败：{error}"
        sub_messages.append({"role": "assistant", "content": reply})
        try:
            action = parse_action(reply)
        except (json.JSONDecodeError, ValueError) as error:
            sub_messages.append({"role": "user", "content": protocol_message(str(error))})
            continue

        if "done" in action:
            # 中间命令、文件内容和探索历史都不会加入主 messages。
            return True, clip_output(action["done"], 4_000)

        name = action["tool"]
        if name not in {"read_file", "run_command"}:
            sub_messages.append(
                {
                    "role": "user",
                    "content": protocol_message("子 Agent 只能使用 read_file 或 run_command"),
                }
            )
            continue

        ok, result = dispatch_tool(name, action["args"])
        sub_messages.append(
            {"role": "user", "content": tool_result_message(name, ok, result)}
        )
        if result.startswith(USER_DENIED_PREFIX):
            return False, result

    return False, f"子 Agent 已达到最大步数 {MAX_SUBAGENT_STEPS}，未返回最终摘要"


# ---------- 按名字统一派发工具 ----------

TOOLS = {
    "run_command": run_command,
    "read_file": read_file,
    "write_file": write_file,
    "todo_write": todo_write,
    "subagent": subagent,
}


def dispatch_tool(name: str, args: dict[str, Any]) -> tuple[bool, str]:
    """按工具名调用对应函数，并把参数和系统异常转换成可读结果。"""
    function = TOOLS.get(name)
    if function is None:
        return False, f"未知工具：{name}；可用工具：{', '.join(TOOLS)}"
    try:
        return function(**args)
    except TypeError as error:
        return False, f"工具参数错误：{error}"
    except (OSError, UnicodeError, ValueError) as error:
        return False, f"工具执行异常：{error}"


# ---------- 自动压缩上下文 ----------

def history_length(messages: list[dict[str, str]]) -> int:
    """用字符数估算上下文规模，决定是否触发摘要压缩。"""
    return sum(len(message["content"]) for message in messages)


def compact_history(messages: list[dict[str, str]]) -> list[dict[str, str]]:
    """让模型总结旧历史，再用“系统提示 + 摘要”重开上下文窗口。"""
    body = "\n".join(
        f"{message['role']}: {message['content']}" for message in messages[1:]
    )
    plan = json.dumps(TODOS, ensure_ascii=False)
    summary = ask(
        [
            {
                "role": "system",
                "content": (
                    "你是上下文压缩器。用简洁要点保留复习科目、考试日期、用户目标、"
                    "已经完成的复习或文件工作、重要路径、工具结论、错误、未解决事项和下一步。"
                    "保留用户明确表达的支持偏好；只有用户明确说到安全风险时才原样标记，"
                    "不得补充诊断。不要记录身份证号、详细住址等敏感身份信息。不要遗漏计划。"
                ),
            },
            {
                "role": "user",
                "content": f"当前计划：{plan}\n\n请总结以下对话供接力：\n{body}",
            },
        ],
        json_mode=False,
    )
    print("[压缩] 历史已折叠成摘要，上下文窗口已重开")
    return [
        messages[0],
        {"role": "user", "content": f"【之前进展摘要】\n{summary}"},
    ]


def show_call(name: str, args: dict[str, Any]) -> None:
    """终端只显示短参数，避免把完整文件内容刷进屏幕。"""
    display_args = dict(args)
    if "content" in display_args:
        display_args["content"] = f"<{len(str(display_args['content']))} 个字符>"
    if name == "todo_write":
        return  # todo_write 自己会打印计划板
    print(f"[调用] {name} {json.dumps(display_args, ensure_ascii=False)}")


# ---------- 主循环：先安全路由，再进入复习 Agent ----------

def main() -> None:
    """启动终端对话，协调危机响应、情绪支持与普通复习工具循环。"""
    global client
    if not os.getenv("DEEPSEEK_API_KEY"):
        print("[启动失败] 请在 .env 中设置 DEEPSEEK_API_KEY", file=sys.stderr)
        raise SystemExit(1)

    client = OpenAI(
        api_key=os.getenv("DEEPSEEK_API_KEY"),
        base_url="https://api.deepseek.com",
    )

    print("[期末同行] 复习规划、课程讲解、主动回忆与压力支持已启用")
    print("[能力边界] 我是学习支持 AI，不是心理咨询师或医生，不做诊断或治疗")
    print("[隐私提示] 对话会发送给模型服务商，请勿输入身份证号、详细住址等敏感信息")
    print("[安全模式] 每条命令都需要 y/n 确认；明确自伤/伤人风险会优先显示现实求助指引")
    print("[使用提示] 输入“退出”结束。若困扰持续或影响生活，请联系学校心理中心或正规医院")

    messages = [{"role": "system", "content": OUTPUT_PROTOCOL}]
    crisis_followup_pending = False
    crisis_kind = "self"
    safety_check_pending = False

    while True:
        try:
            user_input = input("\n你：").strip()
        except (EOFError, KeyboardInterrupt):
            print("\n[期末同行] 已结束。请照顾好自己。")
            break

        if user_input in {"退出", "quit", "exit"}:
            break
        if not user_input:
            continue

        # 第一优先级：当前输入出现明确风险时，不调用模型、不执行任何工具。
        assessment = assess_support_need(user_input)
        if assessment.route == "crisis":
            reply = crisis_response_for(assessment)
            print(f"\nAgent：{reply}")
            append_final_exchange(messages, user_input, reply)
            crisis_followup_pending = True
            crisis_kind = "others" if "harm_others" in assessment.labels else "self"
            safety_check_pending = False
            continue

        # 第二优先级：确认上一轮危机后的现实安全状态，避免把“嗯/有计划”
        # 等后续短回答误送到普通复习通道。状态未明确前持续安全提醒。
        if crisis_followup_pending:
            reply, crisis_followup_pending = handle_crisis_followup(user_input, crisis_kind)
            print(f"\nAgent：{reply}")
            append_final_exchange(messages, user_input, reply)
            continue

        # 强烈痛苦后的安全追问必须得到明确回答；模糊或无关回答继续确认，
        # 不能清除状态后落入普通复习/工具通道。
        if safety_check_pending:
            safety_answer = interpret_safety_check_answer(user_input)
            if safety_answer == "yes":
                print(f"\nAgent：{CRISIS_RESPONSE}")
                append_final_exchange(messages, user_input, CRISIS_RESPONSE)
                crisis_followup_pending = True
                crisis_kind = "self"
                safety_check_pending = False
                continue
            if safety_answer == "no":
                print(f"\nAgent：{NO_IMMEDIATE_DANGER_RESPONSE}")
                append_final_exchange(messages, user_input, NO_IMMEDIATE_DANGER_RESPONSE)
                safety_check_pending = False
                continue

            print(f"\nAgent：{SAFETY_CHECK_CLARIFICATION}")
            append_final_exchange(messages, user_input, SAFETY_CHECK_CLARIFICATION)
            safety_check_pending = True
            continue

        # 第三优先级：一般负面情绪使用独立支持通道；不运行文件或命令工具。
        if assessment.route == "support":
            reply = generate_support_reply(user_input, assessment, messages)
            print(f"\nAgent：{reply}")
            append_final_exchange(messages, user_input, reply)
            safety_check_pending = "severe_distress" in assessment.labels
            continue

        # 普通复习请求保留原 JSON 工具循环，支持读取资料、制定计划等任务。
        messages.append({"role": "user", "content": user_input})
        last_action_key: str | None = None
        repeat_count = 0

        for _ in range(MAX_STEPS):
            if len(messages) > HISTORY_LIMIT or history_length(messages) > HISTORY_CHAR_LIMIT:
                try:
                    messages = compact_history(messages)
                except Exception as error:
                    print(f"[历史压缩失败] {error}；请缩小任务或重新开始对话。")
                    break

            try:
                reply = ask(messages)
            except Exception as error:
                print(f"[模型调用失败] {error}")
                break

            messages.append({"role": "assistant", "content": reply})
            try:
                action = parse_action(reply)
            except (json.JSONDecodeError, ValueError) as error:
                print(f"[协议错误] {error}")
                messages.append({"role": "user", "content": protocol_message(str(error))})
                continue

            if "done" in action:
                print(f"\nAgent：{action['done']}")
                break

            name, args = action["tool"], action["args"]
            action_key = json.dumps(
                {"tool": name, "args": args}, ensure_ascii=False, sort_keys=True
            )
            if action_key == last_action_key:
                repeat_count += 1
            else:
                last_action_key = action_key
                repeat_count = 1
            if repeat_count > MAX_REPEAT_ACTIONS:
                print("[循环停止] 同一动作已连续重复超过 2 次，当前任务已强制停止。")
                break

            show_call(name, args)
            ok, result = dispatch_tool(name, args)
            print(f"[结果] {'成功' if ok else '失败'}：{result}")
            messages.append(
                {"role": "user", "content": tool_result_message(name, ok, result)}
            )
            if result.startswith(USER_DENIED_PREFIX):
                print("[停止] 用户拒绝执行，当前任务已终止，不再尝试其他命令。")
                break
        else:
            print(f"[系统] 已达到最大步数 {MAX_STEPS}，请检查计划后继续或缩小任务范围。")


if __name__ == "__main__":
    main()
