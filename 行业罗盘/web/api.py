"""
行业罗盘 · 网页版后端（FastAPI）
================================================================
把「s7_psy_agent_v2 - 介绍行业.py」包成一个 HTTP + SSE 服务：

    POST /api/run                 跑一次调研，Server-Sent Events 实时推送进度
                                   body.search_mode: precise（精确岗位）/ broad（大类方向）
                                   body.report_mode: full（31 节）/ brief（一页纸）/ auto
    GET  /api/report/{id}         读取已保存的报告（结构化）
    GET  /api/report/{id}/download  下载 Markdown 全文
    GET  /api/report/{id}/chat    读取这份报告的追问记录
    POST /api/report/{id}/star    标星 / 取消标星（星标存在 reports/_meta.json）
    DELETE /api/report/{id}       删除一份报告（文件移入 reports/_trash，可找回）
    GET  /api/reports             历史报告列表（星标置顶）
    POST /api/chat                基于某份报告继续追问
    POST /api/open-bilibili       在 Edge 里打开 B 站搜索（只允许本机调用）
    GET  /api/health              健康检查

三层结构：
    前端  web/index.html + style.css + app.js   ← 公开的，绝不含 key
    后端  本文件：藏 key、跑 Agent、把事件转成 SSE
    模型  DeepSeek api.deepseek.com

启动：
    python web/api.py            # 自动开浏览器，默认 http://127.0.0.1:8000
    python web/api.py --no-open
"""

from __future__ import annotations

import importlib.util
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


WEB_DIR = Path(__file__).resolve().parent          # …/搭建agent/web
ROOT_DIR = WEB_DIR.parent                          # …/搭建agent
AGENT_FILE = ROOT_DIR / "s7_psy_agent_v2 - 介绍行业.py"
if not AGENT_FILE.exists():
    # 保留旧版回退：v2 文件缺失时仍可启动。
    AGENT_FILE = ROOT_DIR / "s7_psy_agent - 介绍行业.py"

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def load_agent_module():
    """文件名带空格和中文，只能用 importlib 按路径加载。"""
    spec = importlib.util.spec_from_file_location("career_agent", AGENT_FILE)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"找不到 Agent 文件：{AGENT_FILE}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["career_agent"] = module
    spec.loader.exec_module(module)
    return module


career = load_agent_module()

# 标星状态单独放在 reports/_meta.json，不改动报告本身；删除的报告移入 reports/_trash。
META_FILE = career.REPORTS_DIR / "_meta.json"
TRASH_DIR = career.REPORTS_DIR / "_trash"
META_LOCK = threading.Lock()

# 追问记录一份报告一个文件，放在子目录里，避免被报告列表的 *.json 扫到。
CHAT_DIR = career.REPORTS_DIR / "_chat"
CHAT_KEEP = 200          # 最多保留多少条问答
CHAT_SEED = 20           # 新建会话时回灌给模型的最近问答条数
# 通用对话不绑定任何报告，用一个固定 id 存它自己的记录（带下划线前缀，不会被当成报告）。
GENERAL_CHAT_ID = "_general"

MAX_INPUT_CHARS = 60
CHAT_INPUT_CHARS = 1000
HEARTBEAT_SECONDS = 15

# 追问会话按 run_id 缓存在内存里，服务重启后重新从报告上下文开始。
CHAT_SESSIONS: dict[str, Any] = {}
CHAT_LOCK = threading.Lock()

app = FastAPI(title="行业罗盘 API", version="2.1")

# 允许静态前端单独部署；key 只在服务端，这里只放行 HTTP 方法。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
)


@app.middleware("http")
async def no_cache_frontend_assets(request, call_next):
    """开发期静态资源不缓存，避免浏览器继续使用旧的 map.js / map.css。"""
    response = await call_next(request)
    path = request.url.path.lower()
    if path == "/" or path.endswith((".html", ".css", ".js", ".svg")):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


# ---------------- 数据模型 ----------------

class Profile(BaseModel):
    stage: str = ""
    major: str = ""
    school: str = ""
    city: str = ""
    goal: str = ""
    hours: str = ""
    constraints: str = ""


class RunIn(BaseModel):
    industry: str = Field(default="", description="行业或岗位名称；大类模式下可写专业/大类")
    profile: Profile | dict[str, Any] = Field(default_factory=dict)
    fast: bool = Field(default=False, description="快速版：少画两张图、减少并发")
    search_mode: str = Field(
        default="precise",
        description="precise=精确岗位深挖；broad=专业/行业大类，先铺开相关职业族",
    )
    report_mode: str = Field(
        default="auto",
        description="full=完整31节；brief=一页纸简报；auto=按用户约束自动判断",
    )
    upload_ids: list[str] = Field(
        default_factory=list,
        description="先通过 /api/upload 上传的资料 id，调研时一并读入",
    )


class ChatIn(BaseModel):
    run_id: str = ""
    message: str = ""
    general: bool = Field(
        default=False,
        description="通用对话模式：不绑定任何报告，当成通用 AI 使用",
    )


class StarIn(BaseModel):
    starred: bool = True


class OpenBiliIn(BaseModel):
    run_id: str = Field(default="", description="按报告 id 取行业名，优先使用")
    industry: str = Field(default="", description="没有 run_id 时直接用这个名称")
    search_mode: str = Field(default="precise")


# ---------------- 工具 ----------------

# 用户上传的资料先落在临时目录，调研时按 id 取回。
# 放在 reports/ 之外，避免被报告列表扫到，也不污染历史报告目录。
UPLOAD_DIR = ROOT_DIR / ".uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_MAX_BYTES = 2 * 1024 * 1024          # 单个文件上限 2MB
UPLOAD_MAX_FILES = career.MAX_UPLOAD_FILES
UPLOAD_TTL_SECONDS = 3600                   # 一小时后自动清理


def sse(event: dict[str, Any]) -> str:
    return "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"


def purge_old_uploads() -> None:
    """清掉超过一小时的上传文件，避免临时目录无限增长。"""
    now = time.time()
    for path in UPLOAD_DIR.glob("*"):
        try:
            if now - path.stat().st_mtime > UPLOAD_TTL_SECONDS:
                path.unlink()
        except OSError:
            continue


def safe_upload_id(upload_id: str) -> str:
    """上传 id 只允许十六进制，防止路径穿越。"""
    return re.sub(r"[^0-9a-f]", "", (upload_id or "").lower())


def load_uploads(upload_ids: list[str]) -> list[tuple[str, bytes]]:
    """按 id 取回上传的资料，返回 [(文件名, 字节), ...]。"""
    items: list[tuple[str, bytes]] = []
    for raw_id in (upload_ids or [])[:UPLOAD_MAX_FILES]:
        uid = safe_upload_id(raw_id)
        if not uid:
            continue
        meta_path = UPLOAD_DIR / f"{uid}.json"
        data_path = UPLOAD_DIR / f"{uid}.bin"
        if not meta_path.exists() or not data_path.exists():
            continue
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            items.append((str(meta.get("name") or "资料"), data_path.read_bytes()))
        except (OSError, json.JSONDecodeError):
            continue
    return items


def safe_report_id(report_id: str) -> str:
    """把前端传来的 id 收敛成安全的文件名（与 load_report 的规则一致，并挡住 ".."）。"""
    safe = re.sub(r"[^\w\u4e00-\u9fa5.-]", "", report_id or "")
    return "" if safe.strip(".") == "" or ".." in safe else safe


def read_meta() -> dict[str, list[str]]:
    """读取星标表；文件不存在或写坏了都当成「没有星标」，不影响主流程。"""
    try:
        data = json.loads(META_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {"starred": []}
    starred = data.get("starred") if isinstance(data, dict) else None
    if not isinstance(starred, list):
        return {"starred": []}
    return {"starred": [item for item in starred if isinstance(item, str)]}


def write_meta(meta: dict[str, list[str]]) -> None:
    META_FILE.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


def load_chat(run_id: str) -> list[dict[str, Any]]:
    """读取某份报告的追问记录；没有或写坏了都当成空。"""
    try:
        data = json.loads((CHAT_DIR / f"{run_id}.json").read_text(encoding="utf-8"))
    except Exception:
        return []
    items = data.get("messages") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, dict)]


def append_chat(run_id: str, items: list[dict[str, Any]]) -> None:
    """把新一轮问答追加到记录里，只保留最近 CHAT_KEEP 条。"""
    messages = (load_chat(run_id) + items)[-CHAT_KEEP:]
    CHAT_DIR.mkdir(parents=True, exist_ok=True)
    (CHAT_DIR / f"{run_id}.json").write_text(
        json.dumps({"run_id": run_id, "messages": messages}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )


def list_reports(limit: int = 30) -> list[dict[str, Any]]:
    """按「星标优先 + 修改时间倒序」返回报告摘要（不读正文，省内存）。"""
    starred = set(read_meta()["starred"])
    items: list[dict[str, Any]] = []
    for path in sorted(career.REPORTS_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        if path.name.startswith("_"):      # _meta.json 不是报告
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        run_id = data.get("run_id") or path.stem
        items.append({
            "run_id": run_id,
            "industry": data.get("industry", ""),
            "summary": (data.get("summary") or {}).get("verdict", ""),
            "stats": data.get("stats", {}),
            "starred": run_id in starred,
        })
    # sort 是稳定排序：星标在前，星标之间仍按时间倒序
    items.sort(key=lambda item: not item["starred"])
    return items[:limit]


# ---------------- B 站：在 Edge 里打开搜索 ----------------
#
# 这是唯一一处「后端操作本机 GUI」的代码，边界写在这里：
#   · 只能由用户在报告页点按钮触发，不是 Agent 的工具，模型无法调用；
#   · 关键词由服务端生成，只做 URL 编码，拼不出命令，也打不开任意网站；
#   · 默认只接受本机请求（127.0.0.1 / ::1），避免局域网里的其他人
#     把浏览器窗口弹到跑服务的那台电脑上。
#
# 找不到 Edge 时退回系统默认浏览器；两者都失败就把 URL 返回给前端，
# 让浏览器自己打开，功能不会因为环境差异而失效。

EDGE_COOLDOWN_SECONDS = 1.5
_bili_lock = threading.Lock()
_bili_last_open = 0.0


def _env_flag(name: str) -> bool:
    return str(os.getenv(name, "")).strip().lower() in {"1", "true", "yes", "on"}


def _client_is_local(request: Request) -> bool:
    host = (request.client.host if request.client else "") or ""
    return host in {"127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"}


def find_edge() -> str:
    """找 msedge.exe：先查注册表 App Paths，再看几个默认安装目录。"""
    if os.name != "nt":
        return ""
    try:
        import winreg

        for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            for view in (
                winreg.KEY_READ | getattr(winreg, "KEY_WOW64_64KEY", 0),
                winreg.KEY_READ,
            ):
                try:
                    with winreg.OpenKey(
                        root,
                        r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe",
                        0,
                        view,
                    ) as key:
                        value, _ = winreg.QueryValueEx(key, "")
                except OSError:
                    continue
                if value and Path(value).exists():
                    return str(value)
    except Exception:      # 注册表被策略限制时不要影响主流程
        pass

    folders = []
    program_files = os.getenv("ProgramFiles") or r"C:\Program Files"
    program_files_x86 = os.getenv("ProgramFiles(x86)") or r"C:\Program Files (x86)"
    local_appdata = os.getenv("LOCALAPPDATA") or ""
    for base in (program_files_x86, program_files, local_appdata):
        if base:
            folders.append(Path(base) / "Microsoft" / "Edge" / "Application")
    for folder in folders:
        exe = folder / "msedge.exe"
        if exe.exists():
            return str(exe)
    return ""


def launch_browser(url: str) -> tuple[bool, str]:
    """在 Edge（优先）或默认浏览器里打开 URL，返回 (是否成功, 用了什么)。"""
    edge = find_edge()
    if edge:
        try:
            subprocess.Popen(
                [edge, url],
                close_fds=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True, "edge"
        except Exception as error:      # noqa: BLE001 - 退到默认浏览器
            print(f"[B站] 启动 Edge 失败：{error}")

    try:
        import webbrowser

        if webbrowser.open(url, new=2):
            return True, "default"
    except Exception as error:          # noqa: BLE001
        print(f"[B站] 打开默认浏览器失败：{error}")
    return False, ""


# ---------------- 路由 ----------------

@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "model": career.MODEL,
        "key_loaded": bool(os.getenv("DEEPSEEK_API_KEY")),
        "engines": [name for name, _ in career.ENGINES],
        "sections": len(career.SECTIONS),
        "modes": [
            {"id": mode, "label": career.SEARCH_MODE_LABELS[mode]}
            for mode in career.SEARCH_MODES
        ],
        "reports": len([p for p in career.REPORTS_DIR.glob("*.json") if not p.name.startswith("_")]),
        "starred": len(read_meta()["starred"]),
        "version": "2.3",
    }


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)) -> dict[str, Any]:
    """接收用户手头的资料，返回 id 供 /api/run 引用。

    只接收纯文本类文件（txt/md/csv/json/html）：这类内容能直接读成文字，
    PDF 与 Office 文档需要额外的解析库，暂不支持。
    """
    purge_old_uploads()
    name = (file.filename or "资料").strip()
    suffix = Path(name).suffix.lower()
    if suffix not in career.UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"暂不支持 {suffix or '无扩展名'} 文件。"
                   "请上传 txt / md / csv / json / html 文本文件，"
                   "或把 PDF、Word 里的内容复制粘贴成 txt 再上传。",
        )
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="文件是空的")
    if len(raw) > UPLOAD_MAX_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"文件超过 {UPLOAD_MAX_BYTES // 1024 // 1024}MB，请精简后再上传",
        )
    text = career._read_upload_text(name, raw)
    if len(text) < 40:
        raise HTTPException(
            status_code=400,
            detail="这份资料里读不到足够的文字（少于 40 字），"
                   "可能是纯图片或加密文件，请换一个文本文件。",
        )
    uid = secrets.token_hex(8)
    (UPLOAD_DIR / f"{uid}.bin").write_bytes(raw)
    (UPLOAD_DIR / f"{uid}.json").write_text(
        json.dumps({"name": name, "chars": len(text)}, ensure_ascii=False),
        encoding="utf-8",
    )
    return {"id": uid, "name": name, "chars": len(text)}


@app.post("/api/run")
def run(body: RunIn) -> StreamingResponse:
    mode = career.normalize_search_mode(body.search_mode)
    broad = mode == career.SEARCH_MODE_BROAD
    profile = body.profile.model_dump() if isinstance(body.profile, Profile) else dict(body.profile or {})
    industry = (body.industry or "").strip()
    # 大类模式下允许输入框留空：直接用画像里的专业作为调研对象。
    if not industry and broad:
        industry = str(profile.get("major") or "").strip()
    if not industry:
        raise HTTPException(
            status_code=400,
            detail="先写一个专业或大类名称（如：心理学）" if broad else "先写一个行业或岗位名称",
        )
    if len(industry) > MAX_INPUT_CHARS:
        raise HTTPException(status_code=413, detail=f"名称最多 {MAX_INPUT_CHARS} 个字")
    if not os.getenv("DEEPSEEK_API_KEY"):
        raise HTTPException(status_code=500, detail="服务端没有读到 DEEPSEEK_API_KEY，请检查 .env")

    # 服务端自己再校验一遍：前端可以被绕过，而画像缺失的报告对用户毫无价值，
    # 白等几分钟才在报告里发现「这写的不是我」是最差的体验。
    missing = career.missing_profile_fields(profile)
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"还缺 {'、'.join(missing)}。没有这几项，学历决策、地域选择和 90 天行动清单"
                   "只能写成通用模板。请在「补充我的情况」里填好再开始。",
        )
    events: "queue.Queue[dict[str, Any] | None]" = queue.Queue(maxsize=2000)
    cancel = threading.Event()

    def emit(event: dict[str, Any]) -> None:
        if cancel.is_set():
            return
        # done 事件只发摘要，完整报告由前端按 id 再取，避免一条 SSE 过大
        if event.get("type") == "done":
            result = event.get("result", {})
            event = {
                "type": "done",
                "ts": event.get("ts"),
                "run_id": result.get("run_id"),
                "industry": result.get("industry"),
                "search_mode": result.get("search_mode"),
                "report_mode": result.get("report_mode"),
                "clusters": result.get("clusters", []),
                "stats": result.get("stats", {}),
                "summary": result.get("summary", {}),
                "audit": result.get("audit", {}),
                "warnings": result.get("warnings", []),
                "report_url": result.get("report_url"),
                "download_url": result.get("download_url"),
            }
        try:
            events.put(event, timeout=3)
        except queue.Full:
            pass

    def worker() -> None:
        try:
            agent = career.CareerAgent(on_event=emit, fast=bool(body.fast))
            run_kwargs = {
                "uploads": load_uploads(body.upload_ids),
                "search_mode": mode,
            }
            # 旧版 fallback 没有 report_mode 参数；v2 才传。
            if hasattr(career, "REPORT_MODE_BRIEF"):
                run_kwargs["report_mode"] = body.report_mode
            agent.run(industry, profile, **run_kwargs)
        except career.AgentError as error:
            emit({"type": "error", "message": str(error)})
        except Exception as error:  # noqa: BLE001 - 兜底，保证前端一定有结尾
            traceback.print_exc()
            emit({"type": "error", "message": f"生成失败：{type(error).__name__}: {error}"})
        finally:
            try:
                events.put(None, timeout=3)
            except queue.Full:
                pass

    threading.Thread(target=worker, name="career-run", daemon=True).start()

    def stream():
        try:
            while True:
                try:
                    event = events.get(timeout=HEARTBEAT_SECONDS)
                except queue.Empty:
                    yield ": ping\n\n"
                    continue
                if event is None:
                    break
                yield sse(event)
        finally:
            cancel.set()

    print(f"[调研] 开始：{industry}  范围={career.SEARCH_MODE_LABELS[mode]}  快速模式={body.fast}")
    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/reports")
def reports() -> dict[str, Any]:
    return {"items": list_reports()}


# ================================================================
# 行业地图：把调研过的职业按「行业方向」归到一张自然风河示意图上
#
# 边界写清楚：这是一张概念地图，不是地理地图，也不按城市分区。
# 「方向」是从报告本身推断出来的行业赛道标签：先看标题与规划里的行业 /
# 岗位词，其次看调研范围与岗位列表；推断不出来就归到「待归类」，把依据
# 写进面板，用户也可以手动改。这里没有经纬度，也不接任何地图服务。
# ================================================================

TRACK_DEFS: tuple[dict[str, str], ...] = (
    {"key": "企业用研与产品", "units": "互联网 · 用户研究 · 产品 · 数据",
     "brief": "企业里的用研、产品与数据岗：入口看实习与作品，学历只是筛子；岗位随业务周期波动，校招窗口比社招窄。"},
    {"key": "人力资源与企业职能", "units": "HR · 招聘 · 市场 · 财务 · 咨询",
     "brief": "企业职能岗：实习经历与业务结果优先，证书不是捷径；招聘、销售等模块压力大，稳定性要看行业与公司规模。"},
    {"key": "考公考编与体制内", "units": "公务员 · 选调 · 事业编 · 街道",
     "brief": "入口靠公告与考试，时间节点和专业目录往往先于能力；岗位与城市强绑定，基层岗位的事务量要提前看清。"},
    {"key": "学校与教育系统", "units": "中小学 · 高校 · 教研 · 教育机构",
     "brief": "教师、辅导员与教研岗：教资、编制与学历是常见硬门槛，需求受政策与学龄人口影响，校内实习是最有效的敲门砖。"},
    {"key": "心理服务与医疗健康", "units": "心理咨询 · 医院 · 康复",
     "brief": "心理与健康服务岗：执照、受训时长与伦理边界是硬约束，培养周期长，个案积累通常比证书更值钱。"},
    {"key": "文化创意与内容", "units": "内容 · 设计 · 传媒 · 虚拟偶像",
     "brief": "内容与创意岗：作品集是主要凭证，收入随项目波动；行业热度不等于岗位数量，先看真实招聘量。"},
    {"key": "灵活就业与平台", "units": "平台 · 个体 · 自由职业",
     "brief": "平台与个体经营：进入容易但保障要自己补，收入与议价能力是关键变量，适合先做一段田野再决定要不要长期做。"},
    {"key": "待归类", "units": "方向尚未成形",
     "brief": "报告没有给出清晰的行业方向，或调研对象横跨多条路径。可以在报告速览里手动改归类，或重新做一次更聚焦的调研。"},
)

# 关键词权重：6 = 出现在调研对象名字里基本就能定案；1 = 只当辅助线索。
# 计分时同一段文字里同一个词最多算两次，避免某份报告反复提一个词就刷爆分数。
# 键的顺序就是同分时的优先级（越靠前越具体）。
_TRACK_KEYWORDS: dict[str, tuple[tuple[str, int], ...]] = {
    "企业用研与产品": (
        ("用户研究", 6), ("用研", 5), ("用户体验", 5), ("人机交互", 4), ("UX", 3),
        ("产品经理", 5), ("产品运营", 5), ("数据产品", 4), ("商业分析", 4),
        ("数据分析", 3), ("互联网", 2), ("产品", 2), ("运营", 2), ("增长", 1),
        ("人工智能", 1), ("AI", 1), ("测评", 1),
    ),
    "人力资源与企业职能": (
        ("人力资源", 6), ("HR", 4), ("招聘", 4), ("猎头", 5), ("薪酬", 3),
        ("绩效", 3), ("员工关系", 4), ("组织发展", 4), ("市场", 2), ("销售", 3),
        ("财务", 3), ("会计", 3), ("审计", 3), ("行政", 2), ("管理咨询", 4),
        ("咨询", 1), ("企业", 2), ("文员", 3), ("培训", 1),
    ),
    "考公考编与体制内": (
        ("公务员", 6), ("选调", 6), ("考公", 6), ("公考", 5), ("事业编", 5),
        ("事业单位", 5), ("考编", 5), ("体制内", 5), ("参公", 5), ("民警", 4),
        ("街道", 3), ("机关", 3), ("税务", 3), ("公安", 2), ("社工", 3),
        ("社区", 2), ("编制", 1), ("基层", 1),
    ),
    "学校与教育系统": (
        ("教师", 6), ("老师", 6), ("辅导员", 6), ("班主任", 5), ("幼师", 6),
        ("教研", 4), ("学工", 4), ("教授", 3), ("讲师", 3), ("助教", 3),
        ("学校", 3), ("教育", 3), ("高校", 3), ("中学", 3), ("小学", 3),
        ("学前", 3), ("教学", 2), ("书法", 2), ("科研", 2), ("读研", 2),
        ("博士", 2), ("课程", 1),
    ),
    "心理服务与医疗健康": (
        ("心理咨询", 6), ("心理治疗", 6), ("心理医生", 6), ("心理科", 5),
        ("咨询师", 4), ("治疗师", 4), ("康复", 4), ("临床", 4), ("医院", 3),
        ("精神", 3), ("门诊", 3), ("医疗", 3), ("心理", 1), ("健康", 1),
    ),
    "文化创意与内容": (
        ("虚拟偶像", 6), ("虚拟主播", 6), ("编剧", 5), ("自媒体", 5),
        ("编辑", 4), ("记者", 4), ("传媒", 4), ("文案", 4), ("文创", 4),
        ("偶像", 3), ("内容", 3), ("设计", 3), ("导演", 3), ("摄影", 3),
        ("动画", 3), ("艺术", 2), ("游戏", 2), ("短视频", 4),
    ),
    "灵活就业与平台": (
        ("外卖", 6), ("骑手", 6), ("房东", 6), ("网约车", 5), ("自由职业", 5),
        ("摆摊", 5), ("代驾", 5), ("零工", 4), ("配送", 4), ("主播", 4),
        ("跑腿", 4), ("出租", 3), ("租赁", 3), ("个体", 2), ("兼职", 2),
        ("平台", 1),
    ),
}


def _clip(value: Any, limit: int) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _match_words(text: str, words: tuple[tuple[str, int], ...]) -> tuple[int, int, str]:
    """返回 (加权得分, 命中的最强词权重, 最强词)。"""
    total = 0
    top_weight = 0
    top_word = ""
    for word, weight in words:
        count = text.count(word)
        if not count:
            continue
        total += weight * min(count, 2)
        if (weight, len(word)) > (top_weight, len(top_word)):
            top_weight, top_word = weight, word
    return total, top_weight, top_word


def _guess_track(data: dict[str, Any]) -> tuple[str, str, str, list[str]]:
    """返回 (行业方向, 依据, 可信度, 也接近的方向)。

    权重顺序：标题 / 规划（×8）> 调研范围（×3）> 岗位列表（×1）> 拆出的方向（×1）。
    这样「美团外卖员」不会因为岗位列表里有一个「用户研究（对照项）」就被归到企业用研。
    """
    plan = data.get("plan") or {}
    industry_text = f"{data.get('industry', '')} {plan.get('industry', '')}".strip()
    scope_text = str(plan.get("scope_note", ""))
    roles = [str(role) for role in (plan.get("roles") or [])[:6] if str(role).strip()]
    roles = [role for role in roles
             if not any(mark in role for mark in ("对照", "延伸", "参照", "边界"))]
    roles_text = " ".join(roles)
    clusters_text = " ".join(
        str(item.get("name", "")) for item in (data.get("clusters") or []) if isinstance(item, dict)
    )
    fields = (
        ("industry", industry_text, 8),
        ("scope", scope_text, 3),
        ("roles", roles_text, 1),
        ("clusters", clusters_text, 1),
    )

    scores: list[tuple[int, str, str, str]] = []
    for track, words in _TRACK_KEYWORDS.items():
        total = 0
        top_weight = 0
        top_word = ""
        top_field = ""
        for name, text, field_weight in fields:
            if not text:
                continue
            score, weight, word = _match_words(text, words)
            total += score * field_weight
            if (weight, len(word)) > (top_weight, len(top_word)):
                top_weight, top_word, top_field = weight, word, name
        scores.append((total, track, top_field, top_word))

    # 稳定排序：同分时保留 _TRACK_KEYWORDS 里的定义顺序（越具体的方向越靠前）。
    scores.sort(key=lambda entry: entry[0], reverse=True)
    best_total, best_track, best_field, best_word = scores[0]

    broad = str(data.get("search_mode") or "") == "broad"
    if best_total < 6 or (broad and best_field != "industry"):
        reason = ("大类调研覆盖多条路径，没有单一方向" if broad
                  else "行业名与调研范围里没有清晰的方向线索")
        return "待归类", reason, "low", []

    if best_field == "industry":
        basis, confidence = f"标题与规划里的关键词：{best_word}", "high"
    elif best_field == "scope":
        basis, confidence = f"调研范围里出现：{best_word}", "medium"
    else:
        basis, confidence = f"岗位与方向列表里提到：{best_word}", "low"

    alternatives = [
        track for total, track, _, _ in scores[1:]
        if total >= max(8, best_total * 0.35)
    ][:2]
    return best_track, basis, confidence, alternatives


def _track_clues(data: dict[str, Any], track: str) -> list[str]:
    """从 A1 / A10 / B1 里摘出支撑这个归类判断的原句。"""
    words = tuple(word for word, weight in _TRACK_KEYWORDS.get(track, ()) if weight >= 4)
    if not words:
        return []
    clues: list[str] = []
    for section in data.get("sections") or []:
        if not isinstance(section, dict) or section.get("id") not in {"A1", "A10", "B1"}:
            continue
        for sentence in re.split(r"[。！？\n]", str(section.get("markdown", ""))):
            sentence = re.sub(r"\s+", " ", sentence).strip(" -|*`")
            if len(sentence) < 14 or not any(word in sentence for word in words):
                continue
            clue = _clip(sentence, 110)
            if clue not in clues:
                clues.append(clue)
            if len(clues) >= 2:
                return clues
    return clues


def _map_item(data: dict[str, Any], starred: set[str], path: Path) -> dict[str, Any]:
    """一份报告压成地图节点需要的字段；不把几万字的正文发给浏览器。"""
    summary = data.get("summary") or {}
    stats = data.get("stats") or {}
    plan = data.get("plan") or {}
    track, track_basis, confidence, alternatives = _guess_track(data)
    run_id = str(data.get("run_id") or path.stem)
    generated_at = str(stats.get("generated_at", ""))
    if not generated_at:
        from datetime import datetime

        generated_at = datetime.fromtimestamp(path.stat().st_mtime).strftime("%Y-%m-%d %H:%M")
    return {
        "run_id": run_id,
        "industry": _clip(data.get("industry", ""), 30),
        "search_mode": str(data.get("search_mode") or "precise"),
        "scope_note": _clip(plan.get("scope_note", ""), 130),
        "verdict": _clip(summary.get("verdict", ""), 120),
        "key_numbers": [
            {"label": _clip(item.get("label", ""), 18), "value": _clip(item.get("value", ""), 24)}
            for item in (summary.get("key_numbers") or [])[:3] if isinstance(item, dict)
        ],
        "top_actions": [_clip(item, 90) for item in (summary.get("top_actions") or [])[:3]],
        "cautions": [_clip(item, 90) for item in (summary.get("cautions") or [])[:3]],
        "best_for": [_clip(item, 80) for item in (summary.get("best_for") or [])[:2]],
        "not_for": [_clip(item, 80) for item in (summary.get("not_for") or [])[:2]],
        "generated_at": generated_at,
        "sources": int(stats.get("sources") or len(data.get("sources") or []) or 0),
        "gaps": len(data.get("gaps") or []),
        "starred": run_id in starred,
        "track": track,
        "track_basis": track_basis,
        "track_confidence": confidence,
        "track_alternatives": alternatives,
        "track_clues": _track_clues(data, track),
        "roles": [_clip(item, 20) for item in (plan.get("roles") or [])[:4]],
        "clusters": [_clip(item.get("name", ""), 14) for item in (data.get("clusters") or [])
                     if isinstance(item, dict)][:4],
    }


@app.get("/api/map")
def career_map() -> dict[str, Any]:
    """一次给前端全部地图数据：节点 + 行业方向分类表 + 初步分析文案。"""
    starred = set(read_meta()["starred"])
    items: list[dict[str, Any]] = []
    profile: dict[str, Any] = {}
    try:
        paths = sorted(career.REPORTS_DIR.glob("*.json"),
                       key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        paths = []
    for path in paths:
        if path.name.startswith("_"):       # _meta.json / _chat / _trash 不是报告
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(data, dict) or not str(data.get("industry", "")).strip():
            continue
        if not profile and isinstance(data.get("profile"), dict) and data.get("profile"):
            profile = data["profile"]
        items.append(_map_item(data, starred, path))
        if len(items) >= 40:
            break

    def with_count(defs: tuple[dict[str, str], ...], field: str) -> list[dict[str, Any]]:
        counts: dict[str, int] = {}
        for item in items:
            key = str(item.get(field, ""))
            counts[key] = counts.get(key, 0) + 1
        return [{**entry, "count": counts.get(entry["key"], 0)} for entry in defs]

    return {
        "items": items,
        "tracks": with_count(TRACK_DEFS, "track"),
        "profile": profile,
        "total": len(items),
    }


@app.get("/api/report/{run_id}")
def report(run_id: str) -> dict[str, Any]:
    try:
        return career.load_report(run_id)
    except career.AgentError:
        raise HTTPException(status_code=404, detail="没有找到这份报告")
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"读取失败：{error}")


@app.get("/api/report/{run_id}/download")
def download(run_id: str) -> FileResponse:
    safe = "".join(ch for ch in run_id if ch.isalnum() or ch in "-_.\u4e00-\u9fa5")
    path = career.REPORTS_DIR / f"{safe}.md"
    if not path.exists():
        raise HTTPException(status_code=404, detail="没有找到这份报告")
    return FileResponse(
        path,
        media_type="text/markdown; charset=utf-8",
        filename=f"{safe}.md",
    )


@app.get("/api/report/{run_id}/chat")
def chat_history(run_id: str) -> dict[str, Any]:
    """这份报告之前问过什么。服务重启后也能接着聊。"""
    safe = safe_report_id(run_id)
    if not safe or not (career.REPORTS_DIR / f"{safe}.json").exists():
        raise HTTPException(status_code=404, detail="没有找到这份报告")
    return {"items": load_chat(safe)}


@app.get("/api/general/chat")
def general_chat_history() -> dict[str, Any]:
    """通用对话的历史记录。不绑定报告，随时可以接着聊。"""
    return {"items": load_chat(GENERAL_CHAT_ID)}


@app.delete("/api/general/chat")
def general_chat_clear() -> dict[str, Any]:
    """清空通用对话：删记录 + 丢弃内存会话，下一次提问从零开始。"""
    with CHAT_LOCK:
        CHAT_SESSIONS.pop(GENERAL_CHAT_ID, None)
    path = CHAT_DIR / f"{GENERAL_CHAT_ID}.json"
    try:
        path.unlink(missing_ok=True)
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"清空失败：{error}")
    return {"ok": True}


@app.post("/api/report/{run_id}/star")
def star_report(run_id: str, body: StarIn) -> dict[str, Any]:
    """标星 / 取消标星。只写 reports/_meta.json，不动报告文件。"""
    safe = safe_report_id(run_id)
    if not safe or not (career.REPORTS_DIR / f"{safe}.json").exists():
        raise HTTPException(status_code=404, detail="没有找到这份报告")

    with META_LOCK:
        meta = read_meta()
        starred = set(meta["starred"])
        if body.starred:
            starred.add(safe)
        else:
            starred.discard(safe)
        meta["starred"] = sorted(starred)
        write_meta(meta)

    print(f"[标星] {safe} -> {'已标星' if body.starred else '取消标星'}")
    return {"ok": True, "run_id": safe, "starred": bool(body.starred)}


@app.delete("/api/report/{run_id}")
def delete_report(run_id: str) -> dict[str, Any]:
    """把报告的 .json / .md 移进 reports/_trash，列表里不再出现，需要时还能手动找回。"""
    safe = safe_report_id(run_id)
    if not safe:
        raise HTTPException(status_code=404, detail="没有找到这份报告")

    sources = [career.REPORTS_DIR / f"{safe}.json", career.REPORTS_DIR / f"{safe}.md"]
    chat_path = CHAT_DIR / f"{safe}.json"
    if not any(path.exists() for path in sources):
        raise HTTPException(status_code=404, detail="没有找到这份报告")

    TRASH_DIR.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    moved: list[str] = []
    for path in [*sources, chat_path]:
        if not path.exists():
            continue
        prefix = "chat-" if path.parent == CHAT_DIR else ""
        target = TRASH_DIR / f"{prefix}{path.stem}-{stamp}{path.suffix}"
        shutil.move(str(path), str(target))
        moved.append(target.name)

    with META_LOCK:
        meta = read_meta()
        if safe in meta["starred"]:
            meta["starred"] = [item for item in meta["starred"] if item != safe]
            write_meta(meta)

    with CHAT_LOCK:
        CHAT_SESSIONS.pop(safe, None)

    print(f"[删除] {safe} -> reports/_trash/{', '.join(moved)}")
    return {"ok": True, "run_id": safe, "trashed": moved}


@app.post("/api/chat")
def chat(body: ChatIn) -> dict[str, Any]:
    message = (body.message or "").strip()
    if not message:
        raise HTTPException(status_code=400, detail="先写一个问题")
    if len(message) > CHAT_INPUT_CHARS:
        raise HTTPException(status_code=413, detail=f"一次最多 {CHAT_INPUT_CHARS} 个字")

    # 通用模式：不绑定报告，会话用一个固定的 key，单独存一份记录。
    general = body.general or not body.run_id
    if general:
        session_key = GENERAL_CHAT_ID
        report_data: dict[str, Any] = {}
        safe = GENERAL_CHAT_ID
    else:
        try:
            report_data = career.load_report(body.run_id)
        except career.AgentError:
            raise HTTPException(status_code=404, detail="这份报告不存在，可能已经过期")
        safe = safe_report_id(body.run_id) or body.run_id
        session_key = body.run_id

    if career.client is None:
        career.init_client()

    with CHAT_LOCK:
        agent = CHAT_SESSIONS.get(session_key)
        if agent is None:
            agent = career.ChatAgent(None if general else report_data)
            # 服务重启后模型没有上下文：把之前问过的最近几轮补回去
            for item in load_chat(safe)[-CHAT_SEED:]:
                content = str(item.get("content") or "").strip()
                if not content:
                    continue
                role = "assistant" if item.get("role") == "bot" else "user"
                agent.messages.append({"role": role, "content": content})
            CHAT_SESSIONS[session_key] = agent
        # 会话过多时清掉最旧的一半
        if len(CHAT_SESSIONS) > 40:
            for key in list(CHAT_SESSIONS)[:20]:
                CHAT_SESSIONS.pop(key, None)

    try:
        result = agent.reply(message)
    except career.AgentError as error:
        raise HTTPException(status_code=502, detail=str(error))
    except Exception as error:  # noqa: BLE001
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"追问失败：{error}")

    sources = {item["id"]: item for item in report_data.get("sources", [])}
    result["evidence"] = [sources[sid] for sid in result.get("citations", []) if sid in sources]

    now = time.strftime("%Y-%m-%d %H:%M")
    try:
        append_chat(safe, [
            {"role": "user", "content": message, "ts": now},
            {"role": "bot", "content": result.get("reply", ""), "ts": now,
             "evidence": result.get("evidence", [])},
        ])
    except Exception as error:  # noqa: BLE001 - 存不下不该让追问失败
        print(f"[追问] 记录没存上：{error}")

    print(f"[追问] {'通用' if general else 'run=' + body.run_id} steps={len(result.get('steps', []))}")
    return result


@app.post("/api/open-bilibili")
def open_bilibili(body: OpenBiliIn, request: Request) -> dict[str, Any]:
    """在跑服务的这台电脑上打开 B 站搜索页。

    报告页的「搜 B 站」按钮调用它。优先用 Edge（用户要求），
    找不到就退到默认浏览器；两种都失败时把 URL 交给前端自己打开。
    """
    if not _client_is_local(request) and not _env_flag("CAREER_ALLOW_REMOTE_OPEN"):
        raise HTTPException(
            status_code=403,
            detail="浏览器只会在运行服务的这台电脑上打开。"
                   "如需允许局域网设备触发，请设置 CAREER_ALLOW_REMOTE_OPEN=1。",
        )

    industry = (body.industry or "").strip()
    mode = career.normalize_search_mode(body.search_mode)
    if body.run_id:
        try:
            saved = career.load_report(body.run_id)
        except career.AgentError:
            saved = {}
        if saved:
            industry = str(saved.get("industry") or industry)
            mode = career.normalize_search_mode(saved.get("search_mode") or mode)

    keyword = career.bilibili_keyword(industry, mode)
    try:
        url = career.bilibili_search_url(keyword)
    except career.AgentError as error:
        raise HTTPException(status_code=400, detail=str(error))

    global _bili_last_open
    with _bili_lock:
        now = time.time()
        if now - _bili_last_open < EDGE_COOLDOWN_SECONDS:
            # 连点会开出一串标签页；冷却期内不重复打开，让前端提示一下。
            return {"ok": True, "opened": False, "throttled": True,
                    "url": url, "keyword": keyword, "browser": ""}
        _bili_last_open = now

    opened, browser = launch_browser(url)
    print(f"[B站] {keyword} -> {browser or '未打开'}  {url}")
    return {
        "ok": True,
        "opened": opened,
        "throttled": False,
        "url": url,
        "keyword": keyword,
        "browser": browser,
    }


# 静态前端挂到最后，这样 /api/* 优先匹配
app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="frontend")


# ---------------- 启动 ----------------

def main() -> int:
    if not os.getenv("DEEPSEEK_API_KEY"):
        print("[启动失败] 没读到 DEEPSEEK_API_KEY，请检查 搭建agent/.env", file=sys.stderr)
        return 1

    import uvicorn

    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "8000"))
    url = f"http://{host}:{port}"

    print("=" * 64)
    print("  行业罗盘 · 网页版已启动")
    print(f"  地址：{url}")
    print(f"  模型：{career.MODEL}    key：已读取，不会发送给浏览器")
    print(f"  检索：{' / '.join(name for name, _ in career.ENGINES)}")
    print(f"  范围：{' / '.join(career.SEARCH_MODE_LABELS.values())}"
          f"    B 站：{'Edge 已就绪' if find_edge() else '未找到 Edge（将用默认浏览器）'}")
    print("  按 Ctrl+C 停止")
    print("=" * 64)

    if "--no-open" not in sys.argv:
        import webbrowser

        threading.Timer(1.5, lambda: webbrowser.open(url)).start()

    uvicorn.run(app, host=host, port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
