"""
期末同行 · 网页版后端（FastAPI）
================================================
作用：把你已经写好的终端 Agent（s7_psy_agent.py）包成一个 HTTP 接口，
     再让网页前端通过 /api/chat 和它聊天。

原文件 s7_psy_agent.py 与 “副本” 都不做任何修改，这里只是 import 复用：
    · 本地安全路由   assess_support_need / crisis_response_for /
                     handle_crisis_followup / interpret_safety_check_answer
    · 情绪支持通道   generate_support_reply
    · 复习 Agent    OUTPUT_PROTOCOL + ask + parse_action
    · 上下文压缩     compact_history

三层架构：
    前端  web/index.html + style.css + app.js   ← 公开的，绝不含 key
    后端  本文件：藏 key、跑逻辑、做安全路由、去掉危险工具
    模型  DeepSeek api.deepseek.com

启动（两种都行）：
    python web/api.py
    uvicorn api:app --reload --port 8000     # 在 web 目录里执行
然后打开 http://127.0.0.1:8000
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

WEB_DIR = Path(__file__).resolve().parent       # .../搭建agent/web
ROOT_DIR = WEB_DIR.parent                       # .../搭建agent（s7_psy_agent.py 所在）

# 让 import 找得到同项目的 s7_psy_agent.py（它自己会读取 ROOT_DIR/.env）
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import s7_psy_agent as agent  # noqa: E402  原样复用，不改原文件

from openai import OpenAI  # noqa: E402


def _build_client() -> OpenAI | None:
    """key 只在这里从环境变量/.env 读出，绝不返回给前端。"""
    api_key = os.getenv("DEEPSEEK_API_KEY")
    if not api_key:
        return None
    return OpenAI(
        api_key=api_key,
        base_url="https://api.deepseek.com",
        timeout=90.0,
        max_retries=2,
    )


# 放在模块级：无论用 python web/api.py 还是 uvicorn api:app 启动都能用
agent.client = _build_client()

# ---------------- 配置 ----------------

MAX_INPUT_CHARS = 4000     # 单条消息上限
WEB_MAX_STEPS = 6          # 一次回复里最多调用几轮模型
SESSION_IDLE_SECONDS = 3 * 3600

ROUTE_LABELS = {
    "crisis": "安全优先",
    "safety": "安全确认",
    "support": "情绪支持",
    "study": "学习",
}

# 网页版停用这四个工具：
#   终端版每条命令都要 input() 敲 y/n，网页里没有这个确认环节，直接禁用最安全。
WEB_BLOCKED_TOOLS = {
    "run_command": "网页版不执行命令。请直接用 done 回答用户的问题。",
    "read_file": "网页版不读取本地文件。请直接用 done 回答用户的问题。",
    "write_file": "网页版不写入文件。请直接用 done 回答用户的问题。",
    "subagent": "网页版不派发子 Agent。请直接用 done 回答用户的问题。",
}


# ---------------- 会话：每个标签页一份上下文 ----------------

class Session:
    """一段对话的全部状态，四条优先级与 s7_psy_agent.main() 完全一致。"""

    def __init__(self) -> None:
        self.messages: list[dict[str, str]] = [
            {"role": "system", "content": agent.OUTPUT_PROTOCOL}
        ]
        self.crisis_pending = False   # 上一轮刚出现明确自伤/伤人风险
        self.crisis_kind = "self"     # self：自伤；others：伤人
        self.safety_pending = False   # 强烈痛苦后等待安全确认
        self.lock = threading.Lock()  # 同一会话串行处理，避免两次请求交叉
        self.updated = time.time()

    def reply(self, text: str) -> dict[str, object]:
        assessment = agent.assess_support_need(text)

        # 1) 明确自伤/伤人：本地固定文案，不调用模型、不执行任何工具
        if assessment.route == "crisis":
            answer = agent.crisis_response_for(assessment)
            agent.append_final_exchange(self.messages, text, answer)
            self.crisis_pending = True
            self.crisis_kind = "others" if "harm_others" in assessment.labels else "self"
            self.safety_pending = False
            return self._pack(answer, "crisis", assessment.labels)

        # 2) 危机之后的安全状态确认，不能掉回普通聊天
        if self.crisis_pending:
            answer, self.crisis_pending = agent.handle_crisis_followup(text, self.crisis_kind)
            agent.append_final_exchange(self.messages, text, answer)
            return self._pack(answer, "safety", assessment.labels)

        # 3) 强烈痛苦后的“有没有这些念头”必须答清楚
        if self.safety_pending:
            verdict = agent.interpret_safety_check_answer(text)
            if verdict == "yes":
                agent.append_final_exchange(self.messages, text, agent.CRISIS_RESPONSE)
                self.crisis_pending = True
                self.crisis_kind = "self"
                self.safety_pending = False
                return self._pack(agent.CRISIS_RESPONSE, "crisis", ("crisis", "self_harm"))
            if verdict == "no":
                agent.append_final_exchange(self.messages, text, agent.NO_IMMEDIATE_DANGER_RESPONSE)
                self.safety_pending = False
                return self._pack(agent.NO_IMMEDIATE_DANGER_RESPONSE, "safety", ("severe_distress",))
            agent.append_final_exchange(self.messages, text, agent.SAFETY_CHECK_CLARIFICATION)
            self.safety_pending = True
            return self._pack(agent.SAFETY_CHECK_CLARIFICATION, "safety", assessment.labels)

        # 4) 一般负面情绪：独立支持通道，普通文本，不碰工具协议
        if assessment.route == "support":
            answer = agent.generate_support_reply(text, assessment, self.messages)
            agent.append_final_exchange(self.messages, text, answer)
            self.safety_pending = "severe_distress" in assessment.labels
            return self._pack(answer, "support", assessment.labels)

        # 5) 普通复习问答：保留 JSON 协议循环，工具换成安全白名单
        return self._study_turn(text, assessment.labels)

    def _pack(self, answer: str, route: str, labels=()) -> dict[str, object]:
        return {
            "reply": answer,
            "route": route,
            "route_label": ROUTE_LABELS.get(route, route),
            "labels": [agent.LABEL_NAMES.get(str(label), str(label)) for label in labels],
        }

    def _study_turn(self, text: str, labels) -> dict[str, object]:
        self.messages.append({"role": "user", "content": text})
        last_key: str | None = None
        repeat = 0

        for _ in range(WEB_MAX_STEPS):
            if (
                len(self.messages) > agent.HISTORY_LIMIT
                or agent.history_length(self.messages) > agent.HISTORY_CHAR_LIMIT
            ):
                try:
                    self.messages = agent.compact_history(self.messages)
                except Exception:
                    pass  # 压缩失败不影响这一轮

            answer = agent.ask(self.messages)  # 网络/额度异常交给接口层统一处理
            self.messages.append({"role": "assistant", "content": answer})

            try:
                action = agent.parse_action(answer)
            except (json.JSONDecodeError, ValueError) as error:
                self.messages.append(
                    {"role": "user", "content": agent.protocol_message(str(error))}
                )
                continue

            if "done" in action:
                return self._pack(action["done"], "study", labels)

            name, args = action["tool"], action.get("args", {})
            key = json.dumps({"tool": name, "args": args}, ensure_ascii=False, sort_keys=True)
            repeat = repeat + 1 if key == last_key else 1
            last_key = key
            if repeat > agent.MAX_REPEAT_ACTIONS:
                return self._pack(
                    "（同一个动作重复太多次，已停下。你可以把问题说得更具体一点，我再试。）",
                    "study",
                    labels,
                )

            ok, result = self._call_tool(name, args)
            self.messages.append(
                {"role": "user", "content": agent.tool_result_message(name, ok, result)}
            )

        return self._pack(
            "（这一轮工具步骤超过上限，先停在这里。可以把问题缩小一点再问我。）",
            "study",
            labels,
        )

    @staticmethod
    def _call_tool(name: str, args: dict) -> tuple[bool, str]:
        """只保留 todo_write（纯内存计划板），其余工具一律拒绝。"""
        if name in WEB_BLOCKED_TOOLS:
            return False, WEB_BLOCKED_TOOLS[name]
        if name == "todo_write":
            try:
                return agent.todo_write(**args)
            except Exception as error:
                return False, f"工具参数错误：{error}"
        return False, f"网页版不支持工具 {name}。请直接用 done 回答用户的问题。"


SESSIONS: dict[str, Session] = {}
SESSIONS_LOCK = threading.Lock()


def get_session(session_id: str) -> Session:
    now = time.time()
    with SESSIONS_LOCK:
        expired = [k for k, s in SESSIONS.items() if now - s.updated > SESSION_IDLE_SECONDS]
        for key in expired:
            SESSIONS.pop(key, None)
        session = SESSIONS.get(session_id)
        if session is None:
            session = SESSIONS[session_id] = Session()
        session.updated = now
        return session


# ---------------- FastAPI 应用 ----------------

app = FastAPI(title="期末同行 API", version="1.0")

# 允许静态前端单独部署（file:// 或 GitHub Pages）后再调这个后端；
# 只放行跨域，不放行任何危险操作，key 依然只在服务器上。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


class ChatIn(BaseModel):
    message: str = Field(default="", description="用户这一句输入")
    session_id: str = Field(default="default", description="浏览器标签页级会话 id")


@app.get("/api/health")
def health() -> dict[str, object]:
    return {
        "ok": True,
        "model": agent.MODEL,
        "key_loaded": bool(os.getenv("DEEPSEEK_API_KEY")),
        "sessions": len(SESSIONS),
    }


@app.post("/api/chat")
def chat(body: ChatIn):
    text = body.message.strip()
    if not text:
        raise HTTPException(status_code=400, detail="消息是空的，先写一句话再发送。")
    if len(text) > MAX_INPUT_CHARS:
        raise HTTPException(status_code=413, detail=f"一次最多 {MAX_INPUT_CHARS} 个字，请拆成几条发。")

    session = get_session(body.session_id.strip() or "default")
    if not session.lock.acquire(timeout=120):
        raise HTTPException(status_code=503, detail="上一条还在生成，请等几秒再发。")
    try:
        result = session.reply(text)
    except Exception as error:
        print(f"[错误] {type(error).__name__}: {error}")
        return JSONResponse(
            status_code=502,
            content={
                "error": "模型暂时不可用（可能是网络或 API 余额问题），请稍后再试。",
                "detail": f"{type(error).__name__}: {error}",
            },
        )
    finally:
        session.updated = time.time()
        session.lock.release()

    labels = "，".join(result.get("labels", [])) or "-"
    print(f"[对话] route={result['route']}  labels={labels}  输入长度={len(text)}")
    return result


@app.post("/api/reset")
def reset(body: ChatIn) -> dict[str, object]:
    """清掉这一轮对话的上下文，前端点“重新开始”时调用。"""
    with SESSIONS_LOCK:
        SESSIONS.pop(body.session_id.strip() or "default", None)
    return {"ok": True}


# 静态前端挂到最后，这样 /api/* 优先匹配
app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="frontend")


# ---------------- 启动 ----------------

def main() -> int:
    if agent.client is None:
        print("[启动失败] 没读到 DEEPSEEK_API_KEY，请检查同目录 .env", file=sys.stderr)
        return 1

    import uvicorn

    host, port = "127.0.0.1", int(os.getenv("PORT", "8000"))
    url = f"http://{host}:{port}"
    print("=" * 60)
    print("  期末同行 · 网页版已启动")
    print(f"  地址：{url}")
    print(f"  模型：{agent.MODEL}    key：已从 .env 读取，不会发给浏览器")
    print("  按 Ctrl+C 停止")
    print("=" * 60)

    # 双击 启动网页版.bat 时自动打开浏览器；加 --no-open 可关掉
    if "--no-open" not in sys.argv:
        import webbrowser

        threading.Timer(1.5, lambda: webbrowser.open(url)).start()

    uvicorn.run(app, host=host, port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
