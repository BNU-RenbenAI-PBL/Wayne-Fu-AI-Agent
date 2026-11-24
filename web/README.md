# 期末同行 · 网页版

给 `s7_psy_agent.py` 补的最后一块：**前端**。

原文件 `s7_psy_agent.py` 和 `s7_psy_agent - 副本.py` **一行都没有改动**，
`web/api.py` 只是 `import s7_psy_agent` 复用它的安全路由、情绪支持、复习协议和上下文压缩。

```
前端（公开，绝不含 key）        后端（藏 key，跑逻辑）           模型
web/index.html + style.css      web/api.py                     api.deepseek.com
web/app.js  ── fetch /api/chat ──▶  FastAPI 会话与安全路由  ──▶  deepseek-chat
            ◀──  JSON 回复  ─────
```

## 文件

| 文件 | 作用 |
| --- | --- |
| `web/index.html` | 页面骨架：标题、能力边界、对话区、输入框 |
| `web/style.css` | 外观：奶油底 + 橙色强调，无外部字体/图标，离线可用 |
| `web/app.js` | 交互：发送、渲染气泡、打字动画、报错提示、会话恢复 |
| `web/api.py` | 后端：FastAPI + 复用 `s7_psy_agent`，对外只有 `/api/chat` |
| `启动网页版.bat` | 双击即启动并打开浏览器 |

## 运行

```bash
# 方式一：在项目根目录（本目录的上一级）执行
python web/api.py

# 方式二：带热重载
cd web
uvicorn api:app --reload --port 8000
```

然后浏览器打开 <http://127.0.0.1:8000>，或直接双击 `启动网页版.bat`。

依赖：`fastapi`、`uvicorn`、`openai`、`python-dotenv`。缺 FastAPI 时：

```bash
python -m pip install fastapi uvicorn
```

## 接口

`POST /api/chat`

```json
// 请求
{ "message": "我还有3天考高数，帮我拆个计划", "session_id": "浏览器标签页 id" }

// 成功
{
  "reply": "……",
  "route": "study",          // study | support | safety | crisis
  "route_label": "学习",
  "labels": ["焦虑、紧张或压力"]
}
```

其他：`GET /api/health` 看服务与 key 状态，`POST /api/reset` 清空某个会话。

## 安全设计（和终端版一致的地方）

1. **key 只在后端。** `api.py` 从 `.env` 读 `DEEPSEEK_API_KEY`，前端所有文件里
   搜不到任何 `sk-` 开头的字符串。可以用讲义里那条命令自查：

   ```bash
   grep -rniE "sk-[a-zA-Z0-9]{16}" web/
   ```

2. **四条优先级原样保留**：明确自伤/伤人 → 危机后安全确认 → 强烈痛苦后的
   安全追问 → 一般情绪支持 → 普通复习问答。危机文案是本地固定字符串，
   **不调用模型**，模型挂了也不会少这一层。

3. **网页版去掉了危险工具。** 终端版每条命令都要 `input()` 敲 `y/n`，
   网页没有这个确认环节，所以 `run_command` / `read_file` / `write_file` /
   `subagent` 四个工具直接拒绝，模型只能正常回答；`todo_write`（纯内存计划板）保留。

4. **模型输出按纯文本渲染**，只放行加粗、分隔线、代码块等几个标签，
   先转义再替换，不会被当成网页执行。

## 和终端版不一样的地方

- 会话存在服务内存里，**重启服务就清空**；浏览器只存一个 `session_id`，
  刷新页面能接着聊，关掉标签页就换了新会话。
- 网页**不支持**命令执行、文件读写、派子 Agent（见上）。
- 终端版退出后什么都留不下；网页版会保存最近 80 条聊天记录到 `sessionStorage`，
  只在这一个标签页里，关闭即消失。

## 排错

| 现象 | 原因 / 处理 |
| --- | --- |
| 页面右上角「后端未启动」 | `python web/api.py` 没跑，或端口不是 8000 |
| 「模型暂时不可用」 | 网络、API 余额或 key 失效；终端里会打印具体异常 |
| 端口被占用 | `python web/api.py` 换 `PORT=8001 python web/api.py` |
| 提示缺少 fastapi | `python -m pip install fastapi uvicorn` |
| 中文乱码 | 用 Windows Terminal 或 PowerShell 打开，别用旧版 cmd 的默认代码页 |

## 安全边界（和 Agent 本身一样）

这是学习支持与一般性情绪支持工具，不是心理咨询师或医生，不做诊断与治疗。
出现自伤/伤人风险时，请立即拨打 120 / 110，或全国心理援助热线 12356。
