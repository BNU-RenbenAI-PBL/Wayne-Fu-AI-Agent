from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import html
import json
import random
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from typing import Any


if sys.platform.startswith("win"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


XUEXI_INDEX_URL = "https://www.xuexi.cn/lgdata/index.json"
XUEXI_ARTICLE_URLS = (
    "https://boot-source.xuexi.cn/data/app/{item_id}.js",
    "https://article.xuexi.cn/data/app/{item_id}.js",
)
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0 Safari/537.36"
)
REQUEST_TIMEOUT = 15


WEATHER_CODES = {
    0: "晴",
    1: "大部晴朗",
    2: "局部多云",
    3: "阴",
    45: "有雾",
    48: "雾凇",
    51: "小毛毛雨",
    53: "毛毛雨",
    55: "强毛毛雨",
    56: "轻微冻毛毛雨",
    57: "强冻毛毛雨",
    61: "小雨",
    63: "中雨",
    65: "大雨",
    66: "轻微冻雨",
    67: "强冻雨",
    71: "小雪",
    73: "中雪",
    75: "大雪",
    77: "米雪",
    80: "小阵雨",
    81: "阵雨",
    82: "强阵雨",
    85: "小阵雪",
    86: "强阵雪",
    95: "雷暴",
    96: "雷暴伴小冰雹",
    99: "雷暴伴大冰雹",
}


BILIBILI_SEARCH_URL = "https://search.bilibili.com/all"
BILIBILI_LUNCH_QUERIES = (
    "下饭菜",
    "快手午餐",
    "家常菜",
)


class _HTMLTextExtractor(HTMLParser):
    block_tags = {
        "p",
        "div",
        "br",
        "li",
        "h1",
        "h2",
        "h3",
        "h4",
        "section",
        "article",
        "tr",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.block_tags:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.block_tags:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def clean_html(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    parser = _HTMLTextExtractor()
    parser.feed(value)
    text = html.unescape("".join(parser.parts)).replace("\xa0", " ")
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\s*\n\s*", "\n", text)
    return text.strip()


def make_excerpt(text: str, limit: int = 650) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= limit:
        return text
    candidate = text[:limit]
    punctuation = max(
        candidate.rfind(mark)
        for mark in ("。", "！", "？", ".", "!", "?")
    )
    if punctuation >= 250:
        candidate = candidate[: punctuation + 1]
    return candidate.rstrip() + "..."


def fetch_text(url: str, referer: str = "https://www.xuexi.cn/") -> str:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Referer": referer,
            "Accept": "application/json,text/plain,application/javascript,*/*",
        },
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        body = response.read()
        charset = response.headers.get_content_charset() or "utf-8"
        return body.decode(charset, "replace")


def fetch_json(url: str, referer: str = "https://www.xuexi.cn/") -> Any:
    return json.loads(fetch_text(url, referer=referer))


def parse_jsonp(text: str) -> dict[str, Any]:
    text = text.lstrip("\ufeff").strip()
    if text.startswith("{"):
        payload = json.loads(text)
    else:
        left = text.find("(")
        right = text.rfind(")")
        if left < 0 or right <= left:
            raise ValueError("新闻详情不是有效的 JSONP 数据")
        payload = json.loads(text[left + 1 : right])
    if not isinstance(payload, dict):
        raise ValueError("新闻详情格式异常")
    return payload


def nested_text(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("text", "title", "contentText", "publishTime"):
            nested = value.get(key)
            if isinstance(nested, str) and nested.strip():
                return nested.strip()
    return ""


def parse_publish_time(value: str) -> dt.datetime:
    value = value.strip()
    for template in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return dt.datetime.strptime(value, template)
        except ValueError:
            continue
    return dt.datetime.min


def extract_news_candidates(index: dict[str, Any]) -> list[dict[str, str]]:
    page_data = index.get("pageData", {})
    candidates: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    def collect(raw_items: object) -> None:
        if not isinstance(raw_items, list):
            return
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            title_data = entry.get("title")
            title = nested_text(title_data)
            link = ""
            if isinstance(title_data, dict):
                link = str(title_data.get("link") or "")
            if not link:
                link = str(entry.get("link") or "")
            if not title or "lgpage/detail/index.html" not in link:
                continue

            item_id = str(entry.get("itemId") or "").strip()
            if not item_id:
                parsed_url = urllib.parse.urlparse(link)
                item_id = (
                    urllib.parse.parse_qs(parsed_url.query).get(
                        "item_id", [""]
                    )[0]
                    or urllib.parse.parse_qs(parsed_url.query).get("id", [""])[0]
                )
            if not item_id or item_id in seen_ids:
                continue
            seen_ids.add(item_id)
            published = nested_text(entry.get("extra")) or str(
                entry.get("publishTime") or ""
            )
            candidates.append(
                {
                    "item_id": item_id,
                    "title": title,
                    "url": link,
                    "publish_time": published,
                }
            )

    collect(page_data.get("important-news-text-list", []))
    if len(candidates) < 5:
        for key, value in page_data.items():
            if key == "important-news-text-list":
                continue
            collect(value)
            if len(candidates) >= 25:
                break

    candidates.sort(
        key=lambda item: parse_publish_time(item["publish_time"]),
        reverse=True,
    )
    return candidates


def fetch_news_detail(item: dict[str, str]) -> dict[str, Any]:
    item_id = item["item_id"]
    detail: dict[str, Any] = dict(item)
    last_error = ""
    for template in XUEXI_ARTICLE_URLS:
        url = template.format(item_id=urllib.parse.quote(item_id))
        try:
            payload = parse_jsonp(
                fetch_text(url, referer="https://article.xuexi.cn/")
            )
            body = clean_html(payload.get("content"))
            if not body:
                body = clean_html(payload.get("normalized_content"))
            raw_summary = clean_html(payload.get("summary"))
            summary = make_excerpt(raw_summary or body, limit=420)
            detail.update(
                {
                    "title": payload.get("title") or item["title"],
                    "source": (
                        payload.get("show_source")
                        or payload.get("orig_source")
                        or ""
                    ),
                    "publish_time": (
                        payload.get("publish_time") or item["publish_time"]
                    ),
                    "article_url": payload.get("url")
                    or payload.get("pc_url")
                    or item["url"],
                    "summary": summary,
                    "content_excerpt": make_excerpt(body),
                }
            )
            return detail
        except Exception as error:
            last_error = str(error)
    detail.update(
        {
            "source": "",
            "summary": "",
            "content_excerpt": "",
            "detail_error": last_error or "无法读取新闻详情",
        }
    )
    return detail


def command_news(count: int) -> dict[str, Any]:
    index = fetch_json(XUEXI_INDEX_URL)
    if not isinstance(index, dict):
        raise ValueError("学习强国首页数据格式异常")
    candidates = extract_news_candidates(index)
    if not candidates:
        raise ValueError("没有从学习强国首页读取到新闻")
    selected = candidates[: max(1, min(count, 10))]
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(selected)) as pool:
        items = list(pool.map(fetch_news_detail, selected))
    return {
        "ok": True,
        "task": "learning_qiangguo_news",
        "source": "学习强国首页“要闻”栏目",
        "selection_rule": (
            f"按发布时间从近到远取 {len(items)} 条；平台当天不足时自动取最近发布"
        ),
        "fetched_at": dt.datetime.now(
            dt.timezone(dt.timedelta(hours=8))
        ).isoformat(timespec="seconds"),
        "items": items,
    }


def geocode_city(city: str) -> dict[str, Any]:
    city = city.strip() or "北京"
    if city in {"北京", "北京市", "Beijing"}:
        return {
            "name": "北京",
            "latitude": 39.9042,
            "longitude": 116.4074,
            "admin1": "北京市",
            "country": "中国",
        }

    params = urllib.parse.urlencode(
        {
            "name": city,
            "count": 1,
            "language": "zh",
            "format": "json",
        }
    )
    payload = fetch_json(
        f"https://geocoding-api.open-meteo.com/v1/search?{params}",
        referer="https://open-meteo.com/",
    )
    results = payload.get("results") if isinstance(payload, dict) else None
    if not results:
        raise ValueError(f"没有找到城市“{city}”的地理位置")
    result = results[0]
    return {
        "name": result.get("name") or city,
        "latitude": result["latitude"],
        "longitude": result["longitude"],
        "admin1": result.get("admin1") or "",
        "country": result.get("country") or "",
    }


def weather_label(code: object) -> str:
    try:
        return WEATHER_CODES.get(int(code), f"未知天气代码 {code}")
    except (TypeError, ValueError):
        return "未知天气"


def wind_direction(degrees: object) -> str:
    try:
        value = int(round(float(degrees) / 45.0)) % 8
    except (TypeError, ValueError):
        return ""
    labels = ("北", "东北", "东", "东南", "南", "西南", "西", "西北")
    return labels[value]


def command_weather(city: str) -> dict[str, Any]:
    location = geocode_city(city)
    params = urllib.parse.urlencode(
        {
            "latitude": location["latitude"],
            "longitude": location["longitude"],
            "current": (
                "temperature_2m,apparent_temperature,relative_humidity_2m,"
                "precipitation,weather_code,wind_speed_10m,"
                "wind_direction_10m,cloud_cover"
            ),
            "daily": (
                "weather_code,temperature_2m_max,temperature_2m_min,"
                "precipitation_probability_max,sunrise,sunset"
            ),
            "timezone": "Asia/Shanghai",
            "forecast_days": 1,
        }
    )
    payload = fetch_json(
        f"https://api.open-meteo.com/v1/forecast?{params}",
        referer="https://open-meteo.com/",
    )
    current = payload.get("current", {})
    daily = payload.get("daily", {})

    def first(mapping: dict[str, Any], key: str) -> Any:
        values = mapping.get(key)
        return values[0] if isinstance(values, list) and values else None

    display_name = "，".join(
        part
        for part in (
            location.get("name"),
            location.get("admin1"),
            location.get("country"),
        )
        if part
    )
    return {
        "ok": True,
        "task": "today_weather",
        "source": "Open-Meteo",
        "city": display_name or city,
        "date": first(daily, "time"),
        "current": {
            "time": current.get("time"),
            "condition": weather_label(current.get("weather_code")),
            "temperature_c": current.get("temperature_2m"),
            "feels_like_c": current.get("apparent_temperature"),
            "humidity_percent": current.get("relative_humidity_2m"),
            "precipitation_mm": current.get("precipitation"),
            "cloud_cover_percent": current.get("cloud_cover"),
            "wind_speed_kmh": current.get("wind_speed_10m"),
            "wind_direction": wind_direction(
                current.get("wind_direction_10m")
            ),
        },
        "today": {
            "condition": weather_label(first(daily, "weather_code")),
            "temperature_max_c": first(daily, "temperature_2m_max"),
            "temperature_min_c": first(daily, "temperature_2m_min"),
            "precipitation_probability_max_percent": first(
                daily, "precipitation_probability_max"
            ),
            "sunrise": first(daily, "sunrise"),
            "sunset": first(daily, "sunset"),
        },
    }


def parse_bilibili_duration(value: str) -> int:
    try:
        parts = [int(part) for part in value.split(":")]
    except ValueError:
        return 0
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0


def extract_bilibili_videos(page: str) -> list[dict[str, Any]]:
    cards = page.split('class="bili-video-card"')[1:]
    results: list[dict[str, Any]] = []
    for index, card in enumerate(cards):
        bvid_match = re.search(r"/video/(BV[0-9A-Za-z]+)/", card)
        title_match = re.search(
            r'class="bili-video-card__info--tit" title="([^"]+)"',
            card,
            re.S,
        )
        if not bvid_match or not title_match:
            continue

        def search_value(pattern: str) -> str:
            match = re.search(pattern, card, re.S)
            return html.unescape(match.group(1)).strip() if match else ""

        title = html.unescape(title_match.group(1)).strip()
        author = search_value(
            r'class="bili-video-card__info--author"[^>]*>([^<]+)'
        )
        published = search_value(
            r'class="bili-video-card__info--date"[^>]*>([^<]+)'
        ).lstrip("·").strip()
        duration = search_value(
            r'class="bili-video-card__stats__duration"[^>]*>([^<]+)'
        )
        views = search_value(
            r'class="bili-video-card__stats--left".*?'
            r'class="bili-video-card__stats--item".*?'
            r"<span[^>]*>([^<]+)</span>"
        )
        cover = search_value(
            r'class="v-img bili-video-card__cover".*?<img src="([^"]+)"'
        )
        if cover.startswith("//"):
            cover = "https:" + cover
        if not author or not published or not duration or not views:
            continue

        results.append(
            {
                "title": title,
                "author": author,
                "published": published,
                "duration": duration,
                "views": views,
                "url": f"https://www.bilibili.com/video/{bvid_match.group(1)}/",
                "cover": cover,
                "_duration_seconds": parse_bilibili_duration(duration),
                "_search_rank": index,
            }
        )
    return results


def command_lunch(
    keyword: str | None = None,
    count: int = 3,
) -> dict[str, Any]:
    chooser = random.SystemRandom()
    query = (keyword or "").strip() or chooser.choice(BILIBILI_LUNCH_QUERIES)
    search_url = (
        BILIBILI_SEARCH_URL
        + "?"
        + urllib.parse.urlencode({"keyword": query})
    )
    page = fetch_text(search_url, referer="https://www.bilibili.com/")
    videos = extract_bilibili_videos(page)
    if not videos:
        raise ValueError("B站没有返回可解析的美食视频")

    negative_terms = (
        "游戏",
        "火影",
        "木叶",
        "动漫",
        "动画",
        "番剧",
        "蜡笔小新",
        "同人",
        "ova",
        "reaction",
        "吃播",
        "大胃王",
        "广告",
        "纪录片",
        "直播预告",
        "影视",
        "电影",
    )
    lunch_terms = (
        "午饭",
        "午餐",
        "工作餐",
        "便当",
        "快餐",
        "下饭",
        "家常",
        "快手",
        "食谱",
        "做饭",
        "菜",
        "饭",
        "面",
        "汤",
        "鸡",
        "鱼",
        "肉",
        "豆腐",
        "蛋",
        "虾",
        "牛",
        "羊",
        "猪",
        "火锅",
        "炒",
        "炖",
        "煮",
    )
    concrete_food_terms = (
        "鸡",
        "鱼",
        "肉",
        "豆腐",
        "蛋",
        "虾",
        "牛",
        "羊",
        "猪",
        "菜",
        "饭",
        "面",
        "汤",
        "火锅",
        "炒",
        "炖",
        "煮",
        "食谱",
        "做法",
        "便当",
    )
    quick_terms = (
        "分钟",
        "简单",
        "快手",
        "上班",
        "不重样",
        "一人食",
        "工作餐",
        "家常",
        "下饭",
        "午餐",
    )

    ranked: list[dict[str, Any]] = []
    for video in videos:
        title = video["title"]
        duration_seconds = video["_duration_seconds"]
        lower_title = title.lower()
        if duration_seconds <= 0 or duration_seconds > 30 * 60:
            continue
        if any(term in lower_title for term in negative_terms):
            continue
        if not any(term in lower_title for term in concrete_food_terms):
            continue

        score = max(0, 40 - video["_search_rank"])
        score += 12 * sum(term in title for term in quick_terms)
        score += 6 * sum(term in title for term in lunch_terms)
        video["_score"] = score
        ranked.append(video)

    ranked.sort(key=lambda item: (-item["_score"], item["_search_rank"]))
    if not ranked:
        raise ValueError("B站搜索结果里没有适合作为午餐参考的视频")

    pool = ranked[: max(12, min(len(ranked), count * 4))]
    selected = chooser.sample(pool, k=min(count, len(pool)))
    for video in selected:
        video.pop("_duration_seconds", None)
        video.pop("_search_rank", None)
        video.pop("_score", None)
        video["dish_hint"] = video["title"]

    return {
        "ok": True,
        "task": "bilibili_food_search",
        "source": "哔哩哔哩（B站）实时搜索",
        "keyword": query,
        "search_url": search_url,
        "selection_rule": (
            "优先选择午餐、家常菜、下饭菜和快手菜内容，"
            "排除广告、游戏、长篇纪录片及超过 30 分钟的视频，再随机抽取"
        ),
        "disclaimer": "结果按B站页面相关性与午餐场景筛选，不代表B站官方推荐。",
        "fetched_at": dt.datetime.now(
            dt.timezone(dt.timedelta(hours=8))
        ).isoformat(timespec="seconds"),
        "items": selected,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="S7 校园生活 Agent 的新闻、午餐和天气查询工具"
    )
    subparsers = parser.add_subparsers(dest="command", required=False)

    news_parser = subparsers.add_parser("news", help="查询学习强国最新要闻")
    news_parser.add_argument(
        "--count",
        type=int,
        default=5,
        help="新闻条数，默认 5",
    )

    weather_parser = subparsers.add_parser("weather", help="查询今日天气")
    weather_parser.add_argument(
        "--city",
        default="北京",
        help="城市名称，默认北京",
    )

    lunch_parser = subparsers.add_parser(
        "lunch",
        help="在B站实时搜索三道午餐灵感",
    )
    lunch_parser.add_argument(
        "--keyword",
        default="",
        help="B站美食搜索关键词；不填则随机选择午餐相关关键词",
    )
    lunch_parser.add_argument(
        "--count",
        type=int,
        default=3,
        help="返回视频数量，默认 3",
    )
    return parser


def main() -> int:
    args = build_parser().parse_args()
    if args.command is None:
        print("这是 Agent 的内部数据工具，不是聊天启动入口。")
        print("请运行：python s7_psy_agent.py")
        print()
        print("如需单独测试实时数据，可以运行：")
        print("  python s7_live_data.py news")
        print("  python s7_live_data.py weather --city 北京")
        print("  python s7_live_data.py lunch")
        return 0

    try:
        if args.command == "news":
            payload = command_news(args.count)
        elif args.command == "weather":
            payload = command_weather(args.city)
        elif args.command == "lunch":
            payload = command_lunch(args.keyword, args.count)
        else:
            raise ValueError(f"未知命令：{args.command}")
    except Exception as error:
        print(
            json.dumps(
                {"ok": False, "task": args.command, "error": str(error)},
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 1

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
