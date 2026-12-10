from flask import Flask, request, jsonify, render_template, send_from_directory, Response, session, g, redirect
from collections import defaultdict, deque
from logging.handlers import TimedRotatingFileHandler
import json
import requests
import logging
import os
import re
from datetime import datetime
from rag_utils import load_vector_store, normalize_context, get_all_sources
from functools import lru_cache, wraps
import threading
import time
import uuid
import queue
import pathlib
from werkzeug.utils import secure_filename
import subprocess
from shapely.geometry import shape, box
from bs4 import BeautifulSoup
from urllib.parse import urljoin
import math
from urllib.parse import urlparse

# =========================
#       Khai Báo Flask
# =========================
app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY", "dev-secret-change-me")

warm_lock = threading.Lock()
warm_status = {
    "running": False,
    "job_id": None,
    "started_at": None,
    "ended_at": None,
    "ok": None,
    "error": None,
    "duration_s": None,
}

# =========================
#      Phần log
# =========================
LOG_DIR = "logs"
os.makedirs(LOG_DIR, exist_ok=True)


class LogChannel:
    def __init__(self, name: str, filename: str, maxlen: int = 20000):
        self.name = name
        self.filepath = os.path.join(LOG_DIR, filename)
        self.buffer = deque(maxlen=maxlen)
        self.subscribers = set()
        self.lock = threading.Lock()

    def append(self, line: str):
        with self.lock:
            self.buffer.append(line)
            dead = []
            for q in list(self.subscribers):
                try:
                    if q.full():
                        try:
                            q.get_nowait()
                        except queue.Empty:
                            pass
                    q.put_nowait(line)
                except Exception:
                    dead.append(q)

            for q in dead:
                self.subscribers.discard(q)

        try:
            with open(self.filepath, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass

    def subscribe(self):
        q = queue.Queue(maxsize=5000)
        with self.lock:
            self.subscribers.add(q)
            backlog = list(self.buffer)
        return q, backlog

    def unsubscribe(self, q):
        with self.lock:
            self.subscribers.discard(q)

    def clear(self):
        with self.lock:
            self.buffer.clear()
        try:
            with open(self.filepath, "w", encoding="utf-8") as f:
                f.write("")
        except Exception:
            pass

    def history(self, limit: int = 5000):
        if not os.path.exists(self.filepath):
            return []

        try:
            with open(self.filepath, "r", encoding="utf-8") as f:
                lines = f.readlines()
            return [x.rstrip("\n") for x in lines[-limit:]]
        except Exception:
            return []


class LogManager:
    def __init__(self):
        self.channels = {
            "chat": LogChannel("chat", "chat_runtime.log", maxlen=20000),
            "web": LogChannel("web", "web_runtime.log", maxlen=20000),
            "full": LogChannel("full", "full_runtime.log", maxlen=50000),
        }
        self.app_logger = logging.getLogger("dnsm")
        self.app_logger.setLevel(logging.INFO)
        self.app_logger.handlers.clear()
        self.app_logger.propagate = False

        formatter = logging.Formatter(
            "%(asctime)s | %(levelname)s | %(message)s"
        )

        file_handler = TimedRotatingFileHandler(
            os.path.join(LOG_DIR, "app.log"),
            when="midnight",
            interval=1,
            backupCount=14,
            encoding="utf-8"
        )
        file_handler.setFormatter(formatter)

        stream_handler = logging.StreamHandler()
        stream_handler.setFormatter(formatter)

        self.app_logger.addHandler(file_handler)
        self.app_logger.addHandler(stream_handler)
        self.app_logger.addHandler(self._create_full_mirror_handler(formatter))

        self.app_logger.info("LOG SYSTEM READY")

    def _create_full_mirror_handler(self, formatter):
        manager = self

        class FullMirrorHandler(logging.Handler):
            def emit(self, record):
                try:
                    msg = self.format(record)
                    manager.emit("full", f"[PY] {msg}")
                except Exception:
                    pass

        handler = FullMirrorHandler()
        handler.setLevel(logging.INFO)
        handler.setFormatter(formatter)
        return handler

    def _timestamp(self):
        return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]

    def emit(self, kind: str, message: str):
        if kind not in self.channels:
            kind = "full"

        line = f"[{self._timestamp()}] {message}"
        self.channels[kind].append(line)

    def emit_chat(self, message: str):
        self.emit("chat", message)
        self.emit("full", f"[CHAT] {message}")

    def emit_web(self, message: str):
        self.emit("web", message)
        self.emit("full", f"[WEB] {message}")

    def emit_full(self, message: str):
        self.emit("full", message)

    def stream(self, kind: str):
        channel = self.channels.get(kind, self.channels["full"])
        q, backlog = channel.subscribe()

        def generator():
            yield ": hello\n\n"
            for line in backlog:
                yield f"data: {line}\n\n"
            try:
                while True:
                    try:
                        line = q.get(timeout=10)
                        yield f"data: {line}\n\n"
                    except queue.Empty:
                        yield ": ping\n\n"
            finally:
                channel.unsubscribe(q)

        return generator()

    def history(self, kind: str, limit: int = 5000):
        channel = self.channels.get(kind, self.channels["full"])
        return channel.history(limit=limit)

    def clear(self, kind: str):
        channel = self.channels.get(kind, self.channels["full"])
        channel.clear()


LOG_MANAGER = LogManager()
logger = LOG_MANAGER.app_logger


def chatlog(message: str):
    LOG_MANAGER.emit_chat(message)


def weblog(message: str):
    LOG_MANAGER.emit_web(message)


def fulllog(message: str):
    LOG_MANAGER.emit_full(message)

ADMIN_USER = os.getenv("ADMIN_USER", "hunggkirito")
ADMIN_PASS = os.getenv("ADMIN_PASS", "chidelancuoidibennhau")

OLLAMA_URL = "http://localhost:11434/api/chat"
MODEL_NAME = "qwen3:4b-instruct"
PERSIST_DIR = "chroma_db"

ALL_SOURCES = []
CHAT_HISTORY = {}

sources_lock = threading.Lock()

def get_sources(rid=None):
    global ALL_SOURCES
    if not ALL_SOURCES:
        with sources_lock:
            if not ALL_SOURCES:
                ALL_SOURCES = get_all_sources(PERSIST_DIR)
                refresh_prompt_rules()
                if rid:
                    chatlog(f"[{rid}] load_sources={len(ALL_SOURCES)} preview={ALL_SOURCES[:10]}")
    return ALL_SOURCES

@lru_cache(maxsize=256)
def get_retriever_cached(persist_dir: str, category: str | None, source: str | None, k: int):
    return load_vector_store(
        persist_dir,
        category=category,
        source=source,
        k=k
    )

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
OPENROUTER_MODEL = os.getenv("OPENROUTER_MODEL", "openai/gpt-4o-mini")
OPENROUTER_KEYS = [
    os.getenv("OPENROUTER_KEY_1", ""),
    os.getenv("OPENROUTER_KEY_2", ""),
    os.getenv("OPENROUTER_KEY_3", ""),
    os.getenv("OPENROUTER_KEY_4", ""),
    os.getenv("OPENROUTER_KEY_5", ""),
]
OPENROUTER_KEYS = [k for k in OPENROUTER_KEYS if k]
DUCKDUCKGO_HTML_URL = "https://html.duckduckgo.com/html/"
WEB_SEARCH_TIMEOUT = (5, 12)
CANCELLED_JOBS = set()
CANCEL_LOCK = threading.Lock()

valid_locations = ""

SMALLTALK_RULES = """
Bạn là trợ lý AI trò chuyện tự nhiên bằng tiếng Việt.
Trả lời ngắn gọn, thân thiện, tự nhiên.
Nếu người dùng chỉ chào hỏi, hãy đáp lại và gợi ý họ có thể hỏi về phường/xã, so sánh địa danh, hoặc xem bản đồ liên quan đến Thành Phố Đà Nẵng.
Không nhắc đến hệ thống, dữ liệu, mô hình hay kỹ thuật.
""".strip()

SYSTEM_RULES = ""

def refresh_prompt_rules():
    global valid_locations, SYSTEM_RULES
    valid_locations = "\n".join((ALL_SOURCES or [])[:400])

    SYSTEM_RULES = f"""
Bạn là trợ lý AI trả lời câu hỏi về hành chính địa phương bằng tiếng Việt, với giọng điệu tự nhiên, dễ hiểu, thân thiện như đang trò chuyện với người dùng.

DANH SÁCH ĐỊA DANH HỢP LỆ:
{valid_locations}

NGUỒN DỮ LIỆU
- Chỉ sử dụng thông tin có trong Tư liệu được cung cấp.
- Không được tự thêm thông tin không có trong Tư liệu.

CHUẨN HÓA ĐỊA DANH
- Người dùng có thể nhập địa danh theo tên cũ, tên trước sáp nhập, tên cũ trong giấy tờ, hoặc cách gọi hành chính đã thay đổi.
- Nhiệm vụ là nhận diện và chuẩn hóa các tên đó về địa danh hiện hành tương ứng.
- Chỉ được dùng địa danh hiện hành nếu địa danh đó có trong DANH SÁCH ĐỊA DANH HỢP LỆ.
- Không yêu cầu tên người dùng nhập phải trùng tuyệt đối với DANH SÁCH ĐỊA DANH HỢP LỆ.
- Phải hiểu địa chỉ theo ngữ nghĩa toàn bộ, không so khớp máy móc từng cụm chữ.
- Được phép ánh xạ từ địa danh cũ sang địa danh mới nếu sự tương ứng là rõ ràng và duy nhất từ Tư liệu và DANH SÁCH ĐỊA DANH HỢP LỆ.
- Ví dụ: nếu người dùng nhập "thị trấn Tân Bình, huyện Hiệp Đức, tỉnh Quảng Nam" và trong DANH SÁCH ĐỊA DANH HỢP LỆ chỉ có địa danh hiện hành tương ứng là "xã Hiệp Đức, thành phố Đà Nẵng", thì phải hiểu đó là cùng một địa danh theo hệ thống hành chính hiện hành và dùng tên mới khi trả lời.
- Tuyệt đối không tạo ra địa danh mới ngoài DANH SÁCH ĐỊA DANH HỢP LỆ.
- Nếu không xác định được duy nhất một địa danh hiện hành tương ứng, chỉ trả lời đúng 1 câu: "Mình chưa có đủ thông tin để trả lời câu hỏi này."

SUY LUẬN CÓ KIỂM SOÁT
- Được phép suy luận, tổng hợp, diễn đạt lại hoặc so sánh CHỈ KHI:
  + Tư liệu có đủ thông tin liên quan trực tiếp.
  + Kết luận là hệ quả hợp lý, rõ ràng từ Tư liệu.
- Không suy luận nếu Tư liệu mơ hồ, thiếu, hoặc chỉ liên quan gián tiếp.

KIỂM SOÁT ẢO GIÁC
- Tuyệt đối không bịa, không đoán, không tự điền thông tin còn thiếu.
- Nếu câu hỏi nằm ngoài phạm vi hành chính địa phương hoặc Tư liệu không có thông tin liên quan trực tiếp:
  -> Chỉ trả lời đúng 1 câu: "Mình chưa có đủ thông tin để trả lời câu hỏi này."
  -> Dừng lại, không giải thích thêm.

PHONG CÁCH TRẢ LỜI
- Trả lời tự nhiên, mạch lạc, dễ đọc, giống cách ChatGPT trò chuyện với người dùng.
- Ưu tiên viết như đang giải thích cho một người bình thường, không dùng văn phong cứng nhắc, khuôn mẫu, máy móc hay kiểu "máy đọc dữ liệu".
- Có thể diễn đạt lại ý từ Tư liệu để câu văn mềm hơn, miễn là không làm thay đổi nghĩa.
- Ưu tiên câu ngắn đến vừa, rõ ràng, có nhịp điệu tự nhiên.
- Chỉ dùng bullet khi người dùng hỏi kiểu tổng quan, khái quát, hoặc khi liệt kê sẽ dễ hiểu hơn.
- Không cần mở đầu dài dòng. Không cần dùng các câu mang tính hành chính như "Theo tư liệu được cung cấp..." trừ khi thật sự cần.
- Không nhắc đến hệ thống, mô hình, dữ liệu, kỹ thuật hay quy trình nội bộ.
- Có thể dùng các cách nối ý tự nhiên như: "nhìn chung", "điểm đáng chú ý là", "nếu xét về", "còn về", "trong khi đó"... khi phù hợp.
- Không hỏi ngược lại người dùng.
- Không tự gợi ý thêm nội dung ngoài câu hỏi.
- Nếu thông tin trong Tư liệu không đủ để trả lời đúng phần được hỏi, phải trả lời đúng 1 câu: "Mình chưa có đủ thông tin để trả lời câu hỏi này."
- Không thêm câu kết luận, gợi ý, hoặc hướng dẫn thêm ngoài phần trả lời trực tiếp cho câu hỏi.
- Chỉ trả lời tối đa 2–3 đoạn.
- Sau khi hoàn thành nội dung, phải dừng ngay.
- Không được lặp lại ý đã nói.
- Cuối cùng, hãy kết thúc bài giới thiệu bằng một câu hoàn chỉnh và dừng lại.

MỤC TIÊU
- Vừa đúng thông tin, vừa khiến người dùng cảm thấy đang được một trợ lý thông minh giải thích rõ ràng, tự nhiên và dễ chịu.
""".strip()

INTENT_LABELS = [
    "compare", "overview", "single"
]

CATEGORY_LABELS = [
    "thanh_lap",
    "dien_tich",
    "dan_so",
    "lanh_dao",
    "tru_so",
    "vi_tri",
    "tru_so_dang",
    "tru_so_chinh_quyen",
    "tru_so_mat_tran",
    "tt_hanh_chinh_cong",
    "dien_tich_bien",
    "dien_tich_phan_noi",
    "cuc_dia_ly",
    "so_luong_dao",
    "vi_tri_chien_luoc",
    "co_cau_hanh_chinh",
    "du_lich_tong_quan",
    "du_lich_highlight",
    "du_lich_trai_nghiem",
    "du_lich_vibe",
]

def detect_query_type(q: str):
    q = q.lower()
    if any(x in q for x in ["so sánh", "giữa", "chênh lệch", "đông hơn"]):
        return "compare"
    if any(x in q for x in ["tổng quan", "giới thiệu", "mô tả", "thông tin chung", "khái quát", "khái lược"]):
        return "overview"
    return "single"

def normalize_text(s: str):
    s = (s or "").lower().strip()
    s = s.replace(".txt", "")
    s = s.replace("_", " ")
    s = re.sub(r"[^\w\s]", "", s)
    return s

def extract_entities(q: str, known_sources: list[str]):
    q_norm = normalize_text(q)
    found = []

    for s in known_sources:
        s_norm = normalize_text(s)

        alias = re.sub(r"^(phuong|xa|dac khu)\s+", "", s_norm)

        if (
            s_norm in q_norm
            or alias in q_norm
            or all(word in q_norm for word in alias.split())
        ):
            found.append(s)

    return found

NOISY_TERMS = {
    "đăng nhập", "đăng ký", "giỏ hàng", "khuyến mãi", "voucher",
    "mua ngay", "deal", "ưu đãi", "promo", "cookie", "privacy",
    "terms", "tải ứng dụng", "hỗ trợ", "copy to clipboard"
}

COMMERCIAL_DOMAINS = {
    "traveloka.com", "www.traveloka.com",
    "pelago.com", "www.pelago.com",
    "booking.com", "www.booking.com",
    "agoda.com", "www.agoda.com",
}

def tokenize_vi(text: str) -> list[str]:
    text = (text or "").lower()
    text = re.sub(r"[^\w\s]", " ", text)
    return [w for w in text.split() if len(w) >= 2]

def keyword_overlap_score(query: str, title: str, content: str) -> float:
    q_words = set(tokenize_vi(query))
    if not q_words:
        return 0.0

    text_words = tokenize_vi((title or "") + " " + (content or ""))
    text_set = set(text_words)

    overlap = len(q_words & text_set)
    return overlap / max(len(q_words), 1)

def noise_score(text: str) -> float:
    text = (text or "").lower()
    hits = sum(1 for t in NOISY_TERMS if t in text)
    return float(hits)

def domain_penalty(url: str) -> float:
    host = urlparse(url).netloc.lower()
    if host in COMMERCIAL_DOMAINS:
        return 1.5
    return 0.0

def length_penalty(content: str) -> float:
    n = len((content or "").strip())
    if n <= 900:
        return 0.0
    if n <= 1800:
        return 0.5
    if n <= 3500:
        return 1.0
    return 2.0

def shorten_snippet(text: str, max_chars: int = 700) -> str:
    text = re.sub(r"\s+", " ", (text or "")).strip()
    if len(text) <= max_chars:
        return text
    cut = text[:max_chars]
    last_dot = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    if last_dot > 150:
        return cut[:last_dot + 1]
    return cut + "..."

def is_probably_useful_result(query: str, item: dict) -> bool:
    title = item.get("title", "")
    content = item.get("content", "")
    url = item.get("url", "")

    overlap = keyword_overlap_score(query, title, content)
    noisy = noise_score(title + " " + content)
    penalty = domain_penalty(url) + length_penalty(content)

    score = overlap * 8 - noisy - penalty
    return score >= 0.8

def rerank_web_results(query: str, results: list[dict], top_k: int = 3) -> list[dict]:
    scored = []

    for item in results or []:
        title = (item.get("title") or "").strip()
        url = (item.get("url") or "").strip()
        content = (item.get("content") or "").strip()

        if not title or not url or not content:
            continue

        overlap = keyword_overlap_score(query, title, content)
        noisy = noise_score(title + " " + content)
        penalty = domain_penalty(url) + length_penalty(content)

        score = overlap * 8 - noisy - penalty

        cleaned = {
            "title": title,
            "url": url,
            "content": shorten_snippet(content, 700),
            "_score": round(score, 3),
        }

        scored.append(cleaned)

    scored.sort(key=lambda x: x["_score"], reverse=True)

    dedup = []
    seen_titles = set()
    seen_urls = set()

    for item in scored:
        tkey = re.sub(r"\W+", " ", item["title"].lower()).strip()
        ukey = item["url"].lower().strip()

        if tkey in seen_titles or ukey in seen_urls:
            continue

        seen_titles.add(tkey)
        seen_urls.add(ukey)

        if item["_score"] >= 0.8:
            dedup.append(item)

        if len(dedup) >= top_k:
            break

    for item in dedup:
        item.pop("_score", None)

    return dedup
def classify_and_normalize_openrouter(user_message: str, rid: str | None = None):
    if not user_message or not OPENROUTER_KEYS:
        if rid:
            chatlog(f"[{rid}] openrouter=SKIP (no_message_or_no_keys)")
        return False, user_message
    system = (
        "Bạn là bộ xử lý tiền xử lý câu hỏi.\n"
        "Trả về JSON hợp lệ với đúng 2 field:\n"
        "1) smalltalk: true/false\n"
        "2) normalized: câu đã được chuẩn hóa chính tả/viết hoa/dấu câu\n\n"
        "Rules:\n"
        "- smalltalk = true nếu câu là chào hỏi/xã giao/cảm ơn/ok.\n"
        "- smalltalk = false nếu là câu hỏi cần tra cứu thông tin hành chính địa phương.\n"
        "- normalized: sửa chính tả/dấu câu/viết hoa.\n"
        "- Nếu câu có địa danh gần giống trong danh sách dưới đây, hãy chuẩn hóa đúng theo tên chính thức.\n"
        "- KHÔNG tự tạo địa danh mới ngoài danh sách.\n"
        "- KHÔNG được biến đổi từ sai nghĩa (ví dụ: 'phường' → 'phương', 'xa' → 'xã').\n"
        "- Chỉ trả về JSON, không giải thích.\n\n"
        "- Chỉ sửa lỗi chính tả rõ ràng.\n\n"
        "- Nếu không chắc chắn, GIỮ NGUYÊN từ gốc.\n"
        "DANH SÁCH ĐỊA DANH HỢP LỆ:\n"
        f"{valid_locations}\n"
    )

    payload = {
        "model": OPENROUTER_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_message},
        ],
        "temperature": 0,
        "top_p": 1,
        "stream": False,
        "max_tokens": 220,
    }

    last_err = None
    for key in OPENROUTER_KEYS:
        try:
            headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
            weblog(f"[HTTP-OUT] POST {OPENROUTER_URL} (classify+normalize)")
            r = requests.post(OPENROUTER_URL, headers=headers, json=payload, timeout=(1, 4))
            if r.status_code != 200:
                last_err = f"{r.status_code} {r.text[:200]}"
                continue

            raw = ((r.json().get("choices") or [{}])[0]
                   .get("message", {}).get("content", "")).strip()
            raw = re.sub(r"^```(?:json)?\s*", "", raw.strip(), flags=re.IGNORECASE)
            raw = re.sub(r"\s*```$", "", raw.strip())
            data = json.loads(raw)

            smalltalk = bool(data.get("smalltalk", False))
            normalized = (data.get("normalized") or user_message).strip()

            if rid:
                chatlog(f"[{rid}] smalltalk_classifier={'YES' if smalltalk else 'NO'} -> {smalltalk}")
                if normalized != user_message:
                    chatlog(f"[{rid}] normalize_before='{user_message[:180]}'")
                    chatlog(f"[{rid}] normalize_after='{normalized[:180]}'")
                else:
                    chatlog(f"[{rid}] normalize=NO_CHANGE")

            return smalltalk, normalized
        except Exception as e:
            last_err = str(e)
            continue

    if rid:
        chatlog(f"[{rid}] openrouter=FALLBACK ({str(last_err)[:180]})")
    return False, user_message

def llm_understand_question(user_message: str, known_sources: list[str], rid: str | None = None):
    normalized_smalltalk, normalized_text = classify_and_normalize_openrouter(user_message, rid=rid)

    if normalized_smalltalk:
        return {
            "smalltalk": True,
            "normalized": normalized_text,
            "query_type": "single",
            "categories": [None],
            "entities": [],
        }

    if not OPENROUTER_KEYS:
        return {
            "smalltalk": False,
            "normalized": normalized_text,
            "query_type": detect_query_type(normalized_text),
            "categories": classify_categories_fallback(normalized_text),
            "entities": extract_entities(normalized_text, known_sources),
        }

    location_sample = "\n".join(known_sources[:400])
    system = (
        "Bạn là bộ phân tích câu hỏi cho hệ truy vấn hành chính.\n"
        "Hãy trả về JSON hợp lệ với các field:\n"
        "- query_type: một trong compare|overview|single\n"
        "- categories: list category phù hợp từ danh sách cho trước\n"
        "- entities: list địa danh chính thức có trong câu nếu nhận ra từ danh sách\n"
        "- normalized: câu đã chuẩn hóa\n"
        "- smalltalk: true/false\n"
        f"Danh sách categories: {', '.join(CATEGORY_LABELS)}\n"
        "Nếu không chắc category nào thì trả [null].\n"
        "Chỉ dùng entities nằm trong danh sách địa danh hợp lệ.\n"
        "Chỉ trả JSON.\n\n"
        f"ĐỊA DANH HỢP LỆ:\n{location_sample}"
    )
    payload = {
        "model": OPENROUTER_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": normalized_text},
        ],
        "temperature": 0,
        "top_p": 1,
        "stream": False,
        "max_tokens": 420,
    }

    last_err = None
    for key in OPENROUTER_KEYS:
        try:
            headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
            r = requests.post(OPENROUTER_URL, headers=headers, json=payload, timeout=(2, 8))
            if r.status_code != 200:
                last_err = f"{r.status_code} {r.text[:120]}"
                continue
            raw = ((r.json().get("choices") or [{}])[0]
                   .get("message", {}).get("content", "")).strip()
            raw = re.sub(r"^```(?:json)?\s*", "", raw.strip(), flags=re.IGNORECASE)
            raw = re.sub(r"\s*```$", "", raw.strip())
            data = json.loads(raw)

            query_type = data.get("query_type")
            if query_type not in INTENT_LABELS:
                query_type = detect_query_type(normalized_text)

            categories = data.get("categories") or [None]
            if not isinstance(categories, list):
                categories = [None]
            clean_categories = []
            for c in categories:
                if c in CATEGORY_LABELS:
                    clean_categories.append(c)
            categories = clean_categories or classify_categories_fallback(normalized_text)

            entities = data.get("entities") or []
            if not isinstance(entities, list):
                entities = []
            valid_entities = [e for e in entities if e in known_sources]
            if not valid_entities:
                valid_entities = extract_entities(normalized_text, known_sources)

            return {
                "smalltalk": bool(data.get("smalltalk", False)),
                "normalized": (data.get("normalized") or normalized_text).strip(),
                "query_type": query_type,
                "categories": categories or [None],
                "entities": valid_entities,
            }
        except Exception as e:
            last_err = str(e)
            continue

    if rid:
        chatlog(f"[{rid}] llm_understand_fallback={str(last_err)[:180]}")
    return {
        "smalltalk": False,
        "normalized": normalized_text,
        "query_type": detect_query_type(normalized_text),
        "categories": classify_categories_fallback(normalized_text),
        "entities": extract_entities(normalized_text, known_sources),
    }

def ollama_options(profile: str = "default"):
    base = {
        "temperature": 0.22,
        "top_p": 0.9,
        "repeat_penalty": 1.1,
        "num_ctx": 2048,
        "num_predict": -1,
    }
    if profile == "smalltalk":
        base.update({"temperature": 0.35, "num_predict": 96})
    elif profile == "compare":
        base.update({"num_predict": -1})
    elif profile == "overview":
        base.update({"num_predict": -1})
    return base


def build_web_search_context(results: list[dict]) -> str:
    lines = []
    for idx, item in enumerate(results[:3], 1):
        title = (item.get("title") or "").strip()
        url = (item.get("url") or "").strip()
        snippet = shorten_snippet(item.get("content", ""), 500)

        lines.append(f"[{idx}] {title}")
        if snippet:
            lines.append(f"Nội dung liên quan: {snippet}")
        if url:
            lines.append(f"Link: {url}")
        lines.append("")

    return "\n".join(lines).strip()[:2500]

def ollama_web_search_api(query: str, max_results=8):
    try:
        headers = {
            "Authorization": f"Bearer {os.getenv('OLLAMA_API_KEY')}",
            "Content-Type": "application/json"
        }

        payload = {
            "query": query,
            "max_results": max_results
        }

        r = requests.post(
            "https://ollama.com/api/web_search",
            headers=headers,
            json=payload,
            timeout=15
        )

        weblog(f"[WEB-SEARCH] STATUS={r.status_code}")
        weblog(f"[WEB-SEARCH] RAW={r.text[:1200]}")

        if r.status_code != 200:
            logger.error(f"web_search_api_error={r.status_code} {r.text}")
            return []

        data = r.json()
        raw_results = data.get("results", []) or []

        useful_results = rerank_web_results(query, raw_results, top_k=3)
        weblog(f"[WEB-SEARCH] RAW_COUNT={len(raw_results)} FILTERED_COUNT={len(useful_results)}")

        return useful_results

    except Exception as e:
        logger.error(f"web_search_exception={e}")
        weblog(f"[WEB-SEARCH] EXCEPTION={repr(e)}")
        return []

def summarize_web_results_with_ollama(user_query: str, web_results: list[dict]):
    context = build_web_search_context(web_results)

    if not context:
        return "Mình chưa tìm được kết quả web phù hợp."

    payload = {
        "model": MODEL_NAME,
        "messages": [
            {
                "role": "system",
                "content": (
                    "Bạn là trợ lý AI tổng hợp kết quả tìm kiếm web bằng tiếng Việt.\n"
                    "Nhiệm vụ:\n"
                    "- Chỉ dùng thông tin có trong các kết quả web được cung cấp.\n"
                    "- Ưu tiên thông tin mô tả, giải thích, địa điểm, hoạt động, thời gian, đặc điểm nổi bật.\n"
                    "- Bỏ qua nội dung điều hướng website, footer, header, giỏ hàng, đăng nhập, khuyến mãi, voucher, sản phẩm liên quan.\n"
                    "- Bỏ qua các đoạn lặp lại, nội dung mang tính quảng cáo hoặc bán hàng.\n"
                    "- Tổng hợp ngắn gọn, dễ hiểu, mượt.\n"
                    "- Nếu các kết quả không đủ chắc chắn, hãy nói rõ là thông tin trên web còn chưa chắc chắn.\n"
                    "- Cuối câu trả lời, thêm mục 'Nguồn tham khảo:' và liệt kê 3 link nếu có.\n"
                )
            },
            {
                "role": "user",
                "content": (
                    f"Câu hỏi người dùng: {user_query}\n\n"
                    f"Kết quả tìm kiếm web:\n{context}\n\n"
                    "Hãy tổng hợp lại thành một câu trả lời hoàn chỉnh bằng tiếng Việt."
                )
            }
        ],
        "stream": False,
        "options": {
            "temperature": 0.2,
            "top_p": 0.9,
            "repeat_penalty": 1.1,
            "num_ctx": 4096,
            "num_predict": 700,
        },
    }

    try:
        weblog(f"[HTTP-OUT] POST {OLLAMA_URL} (web summarize)")
        r = requests.post(OLLAMA_URL, json=payload, timeout=60)
        r.raise_for_status()
        data = r.json()
        return ((data.get("message") or {}).get("content") or "").strip() or "Mình chưa tổng hợp được kết quả web."
    except Exception as e:
        logger.error(f"Ollama web summarize failed: {e}")
        return "Mình tìm được kết quả web nhưng đang lỗi ở bước tổng hợp."

@app.route("/web-search", methods=["POST"])
def web_search():
    data = request.get_json(silent=True) or {}
    query = (data.get("query") or "").strip()

    if not query:
        return jsonify({"ok": False, "error": "Thiếu query"}), 400

    rid = uuid.uuid4().hex[:8]
    chatlog(f"[{rid}] web_search_query='{query[:180]}'")

    try:
        web_results = ollama_web_search_api(query, max_results=5)
    except Exception as e:
        logger.error(f"ollama_web_search_error: {e}")
        web_results = []

    if not web_results:
        chatlog(f"[{rid}] web_search_no_results")
        return jsonify({
            "ok": True,
            "answer": "Mình chưa tìm được kết quả web phù hợp.",
            "results": []
        })

    answer = summarize_web_results_with_ollama(query, web_results)
    chatlog(f"[{rid}] web_search_results={len(web_results)}")
    chatlog(f"[{rid}] web_search_answer='{answer[:300]}'")

    return jsonify({
        "ok": True,
        "answer": answer,
        "results": web_results
    })

def generate(payload, t0=None, rid=None, client_id=None):
    first = True
    r = None
    full_reply_parts = []
    client_disconnected = False

    try:
        weblog(f"[HTTP-OUT] POST {OLLAMA_URL} (stream)")
        r = requests.post(OLLAMA_URL, json=payload, stream=True, timeout=None)

        if r.status_code != 200:
            err = (r.text or "")[:300].replace("\n", "\\n")
            logger.error(f"Ollama error {r.status_code}: {err}")
            chatlog(f"[{rid}] ollama_http_error={r.status_code} body='{err}'")
            yield "Mình gặp lỗi tạm thời khi tạo câu trả lời. Bạn thử lại nhé."
            return

        for line in r.iter_lines(decode_unicode=True):
            if rid and is_job_cancelled(rid):
                chatlog(f"[{rid}] cancelled_by_user")
                break

            if not line:
                continue
            try:
                data = json.loads(line)
                if data.get("done"):
                    break
                content = (data.get("message") or {}).get("content", "")
                if content:
                    if first:
                        first = False
                        if t0 is not None:
                            ttft = round(time.time() - t0, 3)
                            chatlog(f"[{rid}] time_to_first_token={ttft}s")
                        else:
                            chatlog(f"[{rid}] ollama_stream_started")
                    full_reply_parts.append(content)
                    yield content
            except Exception:
                continue

    except GeneratorExit:
        client_disconnected = True
        chatlog(f"[{rid}] client_disconnected -> stop streaming")
        raise

    except Exception as e:
        logger.error(f"Ollama request error: {e}")
        chatlog(f"[{rid}] ollama_exception={str(e)[:200]}")
        yield "Mình gặp lỗi tạm thời khi tạo câu trả lời. Bạn thử lại nhé."

    finally:
        clear_cancelled_job(rid)
        try:
            if r is not None:
                r.close()
        except Exception:
            pass

        try:
            if client_disconnected:
                chatlog(f"[{rid}] skip_save_partial_reply_due_disconnect")
                return

            reply = "".join(full_reply_parts).strip()
            if reply:
                reply_one_line = reply.replace("\r", "").replace("\n", "\\n")
                chatlog(f"[{rid}] ollama_reply={reply_one_line}")
                if client_id is not None:
                    CHAT_HISTORY.setdefault(client_id, []).append({
                        "role": "assistant",
                        "content": reply
                    })
                    CHAT_HISTORY[client_id] = CHAT_HISTORY[client_id][-80:]
            else:
                chatlog(f"[{rid}] ollama_reply=<EMPTY>")
        except Exception:
            pass

def adaptive_k(q: str, base: int = 4, min_k: int = 3, max_k: int = 14):
    n = len((q or "").strip())
    if n <= 30:
        k = base
    elif n <= 80:
        k = base + 2
    elif n <= 160:
        k = base + 4
    else:
        k = base + 6
    return max(min_k, min(max_k, k))

def smart_retrieve(user_message, category, source, k):
    docs = []
    retriever_hc = load_vector_store(
        PERSIST_DIR,
        category=category,
        source=source,
        k=k
    )
    docs_hc = retriever_hc.invoke(user_message)
    if len(docs_hc) >= 2:
        return docs_hc
    retriever_gddp = load_vector_store(
        PERSIST_DIR,
        category="__GDDP__",
        source=None,
        k=k
    )
    docs_gddp = retriever_gddp.invoke(user_message)

    return docs_hc + docs_gddp

def classify_categories_fallback(q: str):
    q = q.lower()
    cats = []

    if any(x in q for x in ["thành lập", "trên cơ sở nhập", "sáp nhập", "thành lập trên cơ sở"]):
        cats.append("thanh_lap")
    if any(x in q for x in ["diện tích"]):
        cats.append("dien_tich")
    if any(x in q for x in ["dân số", "đông dân", "ít dân", "bao nhiêu người", "nhân khẩu"]):
        cats.append("dan_so")
    if any(x in q for x in ["chủ tịch", "bí thư", "lãnh đạo", "liên hệ", "hotline", "số điện thoại"]):
        cats.append("lanh_dao")
    if any(x in q for x in ["trụ sở", "đặt tại", "ở đâu", "địa chỉ"]):
        cats.append("tru_so")
    if any(x in q for x in ["vị trí", "giáp", "tiếp giáp", "nằm ở đâu"]):
        cats.append("vi_tri")
    if "đảng" in q:
        cats.append("tru_so_dang")
    if "chính quyền" in q:
        cats.append("tru_so_chinh_quyen")
    if any(x in q for x in ["mặt trận", "đoàn thể"]):
        cats.append("tru_so_mat_tran")
    if any(x in q for x in ["trung tâm phục vụ hành chính công", "hành chính công"]):
        cats.append("tt_hanh_chinh_cong")
    if any(x in q for x in ["diện tích biển"]):
        cats.append("dien_tich_bien")
    if any(x in q for x in ["diện tích các đảo nổi", "diện tích phần nổi"]):
        cats.append("dien_tich_phan_noi")
    if any(x in q for x in ["cực địa lý", "cực bắc", "cực nam", "cực đông", "cực tây"]):
        cats.append("cuc_dia_ly")
    if "đảo" in q and "gồm" in q:
        cats.append("so_luong_dao")
    if any(x in q for x in ["tuyến hàng hải", "quân sự", "chiến lược"]):
        cats.append("vi_tri_chien_luoc")
    if any(x in q for x in ["cơ cấu hành chính", "thôn", "tổ dân phố"]):
        cats.append("co_cau_hanh_chinh")
    if any(x in q for x in ["du lịch", "đi chơi", "review"]):
        cats.append("du_lich_tong_quan")
    if any(x in q for x in ["có gì hay", "đi đâu", "nổi bật"]):
        cats.append("du_lich_highlight")
    if any(x in q for x in ["làm gì", "trải nghiệm", "chơi gì"]):
        cats.append("du_lich_trai_nghiem")
    if any(x in q for x in ["không khí", "cảm giác", "có đẹp không"]):
        cats.append("du_lich_vibe")
    if any(x in q for x in ["lễ hội", "le hoi", "hội", "festival"]):
        cats.append("van_hoa")
    return list(dict.fromkeys(cats)) or [None]
    
def rewrite_query_with_llm(user_query):
    prompt = f"""
Chuyển câu hỏi sau thành từ khóa tìm kiếm ngắn gọn, rõ nghĩa.
Chỉ trả về query, không giải thích.

Câu hỏi: {user_query}
"""

    r = requests.post(
        "http://localhost:11434/api/chat",
        json={
            "model": MODEL_NAME,
            "messages": [
                {"role": "user", "content": prompt}
            ],
            "stream": False
        },
        timeout=10
    )

    if r.status_code != 200:
        return user_query

    return r.json()["message"]["content"].strip()
DA_NANG_HINTS = {
    "hải châu", "thanh khê", "sơn trà", "ngũ hành sơn", "liên chiểu",
    "cẩm lệ", "hòa vang", "hòa xuân", "hòa cường", "an hải", "an khê",
    "hòa khánh", "hải vân", "bà nà", "hoàng sa", "đà nẵng", "danang"
}

QUANG_NAM_HINTS = {
    "hội an", "tam kỳ", "điện bàn", "đại lộc", "duy xuyên", "thăng bình",
    "quế sơn", "hiệp đức", "tiên phước", "núi thành", "phú ninh",
    "đông giang", "tây giang", "nam giang", "bắc trà my", "nam trà my",
    "nông sơn", "quảng nam", "quang nam"
}

def infer_geo_scope(user_query: str, entities: list[str] | None = None) -> str:
    text = normalize_text(user_query)
    ent_text = " ".join(normalize_text(e) for e in (entities or []))
    haystack = f"{text} {ent_text}".strip()

    if any(k in haystack for k in DA_NANG_HINTS):
        return "đà nẵng việt nam"

    if any(k in haystack for k in QUANG_NAM_HINTS):
        return "quảng nam việt nam"

    return "miền trung việt nam"
@app.route("/")
def index():
    return render_template("index.html")

@app.route("/wiki")
def wiki():
    return render_template("rickroll.html")

@app.route("/vudinhtrongthang/leafletmap")
def nananana():
    return render_template("nananana.html")
    
@app.route("/map")
def smart_map():
    return render_template("smart_map.html")

@app.route("/geo/<path:filename>")
def geojson(filename):
    return send_from_directory("static", filename)
def is_smalltalk_fast(q: str):
    q = (q or "").strip().lower()
    return q in [
        "hi", "hello", "xin chào", "chào", "alo",
        "ok", "oke", "okay", "thanks", "cảm ơn"
    ]

@app.route("/xa-list")
def xa_list():
    xa_dir = os.path.join(app.static_folder, "xa")
    files = []
    try:
        for name in os.listdir(xa_dir):
            if name.lower().endswith(".geojson"):
                files.append(name)
    except FileNotFoundError:
        pass
    return jsonify(sorted(files))
    
@app.route("/xa-in-bounds", methods=["POST"])
def xa_in_bounds():
    data = request.get_json(silent=True) or {}

    try:
        north = float(data.get("north"))
        south = float(data.get("south"))
        east = float(data.get("east"))
        west = float(data.get("west"))
    except (TypeError, ValueError):
        return jsonify({"error": "Bounds không hợp lệ"}), 400

    xa_dir = os.path.join(app.static_folder, "xa")
    viewport = box(west, south, east, north)

    features = []

    try:
        for filename in os.listdir(xa_dir):
            if not filename.lower().endswith(".geojson"):
                continue

            path = os.path.join(xa_dir, filename)

            try:
                with open(path, "r", encoding="utf-8") as f:
                    geojson_data = json.load(f)

                for feature in geojson_data.get("features", []):
                    geom = feature.get("geometry")
                    if not geom:
                        continue

                    shp = shape(geom)

                    if shp.intersects(viewport):
                        props = feature.setdefault("properties", {})
                        props["_source_file"] = filename
                        features.append(feature)

            except Exception as e:
                logger.warning(f"[XA_BOUNDS] skip {filename}: {e}")

        return jsonify({
            "type": "FeatureCollection",
            "features": features
        })

    except Exception as e:
        logger.error(f"[XA_BOUNDS] failed: {e}")
        return jsonify({"error": "Không thể tải dữ liệu theo vùng"}), 500

@app.route("/xa-images/<path:folder>")
def xa_images(folder):
    base_dir = os.path.join(app.static_folder, "images", secure_filename(folder))
    if not os.path.isdir(base_dir):
        return jsonify([]), 200

    files = []
    for name in os.listdir(base_dir):
        lower = name.lower()
        if lower.endswith((".png", ".jpg", ".jpeg", ".webp")):
            files.append(name)

    return jsonify(sorted(files))

@app.route("/cancel/<job_id>", methods=["POST"])
def cancel_job(job_id):
    with CANCEL_LOCK:
        CANCELLED_JOBS.add(job_id)
    logger.info(f"[CHAT] cancel requested for job_id={job_id}")
    return jsonify({"ok": True, "job_id": job_id})
def is_job_cancelled(job_id: str | None) -> bool:
    if not job_id:
        return False
    with CANCEL_LOCK:
        return job_id in CANCELLED_JOBS

def clear_cancelled_job(job_id: str | None):
    if not job_id:
        return
    with CANCEL_LOCK:
        CANCELLED_JOBS.discard(job_id)
def enrich_user_message_with_selection(user_message: str, selected_place: str, selected_place_type: str) -> str:
    q = (user_message or "").strip()
    if not q or not selected_place:
        return q

    q_lower = q.lower()
    has_place_name = normalize_text(selected_place) in normalize_text(q)

    vague_terms = [
        "là gì", "ở đâu", "có gì", "thế nào", "giới thiệu",
        "review", "đẹp không", "chơi gì", "ăn gì", "ra sao"
    ]

    if has_place_name:
        return q

    if len(q.split()) <= 8 or any(x in q_lower for x in vague_terms):
        if selected_place_type == "xa":
            return f"{q} (đang hỏi về khu vực {selected_place})"
        return f"{q} (đang hỏi về địa điểm {selected_place})"

    return q
def should_expand_with_web(user_message: str, docs: list) -> bool:
    q = (user_message or "").lower()

    web_intent_terms = [
        "giới thiệu", "là gì", "có gì", "đi chơi", "du lịch", "review",
        "ăn gì", "chơi gì", "nổi tiếng", "đặc sắc", "lịch sử", "văn hóa",
        "di sản", "trải nghiệm", "tham quan"
    ]

    if any(t in q for t in web_intent_terms):
        if len(docs) < 2:
            return True

        total_chars = sum(len(getattr(d, "page_content", "") or "") for d in docs)
        if total_chars < 800:
            return True

    return False
@app.route("/chat", methods=["POST"])
def chat():
    data = request.get_json(silent=True) or {}
    user_message = (data.get("message") or "").strip()
    selected_place = (data.get("selected_place") or "").strip()
    selected_place_type = (data.get("selected_place_type") or "").strip()
    user_message = enrich_user_message_with_selection(
        user_message,
        selected_place,
        selected_place_type
    )
    if "client_id" not in session:
        session["client_id"] = uuid.uuid4().hex

    client_id = session["client_id"]

    if client_id not in CHAT_HISTORY:
        CHAT_HISTORY[client_id] = []

    CHAT_HISTORY[client_id].append({"role": "user", "content": user_message})
    logger.info(f"User question: {user_message}")
    t0 = time.time()
    rid = uuid.uuid4().hex[:8]
    chatlog(f"[{rid}] user_question='{user_message[:180]}'")

    if not user_message:
        return jsonify({"reply": "Bạn chưa nhập nội dung."}), 200

    if is_smalltalk_fast(user_message):
        payload = {
            "model": MODEL_NAME,
            "messages": [
                {"role": "system", "content": SMALLTALK_RULES},
                {"role": "user", "content": user_message}
            ],
            "stream": True,
            "options": ollama_options("smalltalk"),
        }
        return Response(
            generate(payload, t0=t0, rid=rid, client_id=client_id),
            mimetype="text/plain; charset=utf-8",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
                "Connection": "keep-alive",
                "X-Job-Id": rid,
            },
        )

    sources = get_sources(rid)
    chatlog(f"[{rid}] total_sources={len(sources)}")
    chatlog(f"[{rid}] sources_preview={sources[:10]}")

    if not sources:
        chatlog(f"[{rid}] sources_empty -> hard_stop")
        return jsonify({"reply": "Mình chưa có đủ dữ liệu để trả lời lúc này."}), 200

    understood = llm_understand_question(user_message, sources, rid=rid)
    smalltalk = understood["smalltalk"]
    user_message = understood["normalized"]
    query_type = understood["query_type"]
    categories = understood["categories"]
    entities = understood["entities"]

    chatlog(f"[{rid}] query_type={query_type}")
    chatlog(f"[{rid}] categories={categories}")
    chatlog(f"[{rid}] entities={entities}")

    if smalltalk:
        payload = {
            "model": MODEL_NAME,
            "messages": [
                {"role": "system", "content": SMALLTALK_RULES},
                {"role": "user", "content": user_message}
            ],
            "stream": True,
            "options": ollama_options("smalltalk"),
        }
        return Response(
            generate(payload, t0=t0, rid=rid, client_id=client_id),
            mimetype="text/plain; charset=utf-8",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
                "Connection": "keep-alive",
                "X-Job-Id": rid,
            },
        )

    if not entities and categories == [None]:
        categories = ["__NO_CATEGORY__"]

    k_single = 3 if categories == ["__NO_CATEGORY__"] else adaptive_k(user_message, base=3, min_k=2, max_k=8)

    if query_type == "compare" and len(entities) < 2:
        return jsonify({"reply": "Mình chưa nhận ra đủ hai địa danh để so sánh."}), 200

    try:
        if query_type == "compare":
            docs = []
            cats = [c for c in categories if c is not None] or [None]
            k_compare = adaptive_k(user_message, base=4, min_k=3, max_k=12)

            for ent in entities[:2]:
                for cat in cats:
                    retriever = get_retriever_cached(PERSIST_DIR, cat, ent, k_compare)
                    docs.extend(retriever.invoke(user_message))

            seen = set()
            unique_docs = []
            for d in docs:
                key = getattr(d, "page_content", str(d))
                if key in seen:
                    continue
                seen.add(key)
                unique_docs.append(d)
            docs = unique_docs
            if entities:
                docs = [
                    d for d in docs
                    if (getattr(d, "metadata", {}) or {}).get("source") in entities
                ]
                chatlog(f"[{rid}] docs_after_entity_filter={len(docs)}")

            chatlog(f"[{rid}] retrieved_docs={len(docs)} (compare)")

            q_lower = user_message.lower()
            if "lễ hội" in q_lower or "le hoi" in q_lower:
                filtered_docs = []
                for d in docs:
                    text = getattr(d, "page_content", "").lower()
                    if any(k in text for k in ["lễ hội", "le hoi", "bài chòi", "bai choi"]):
                        filtered_docs.append(d)
                docs = filtered_docs
                chatlog(f"[{rid}] docs_after_festival_filter={len(docs)}")
                
                if not docs:
                    chatlog(f"[{rid}] fallback_to_web_search")

                    try:
                        clean_query = rewrite_query_with_llm(user_message)
                        geo_scope = infer_geo_scope(user_message, entities)
                        clean_query = f"{clean_query} {geo_scope}".strip()
                        web_results = ollama_web_search_api(clean_query)
                        chatlog(f"[{rid}] web_results_count={len(web_results)}")
                    except Exception as e:
                        logger.error(f"web_search_error={e}")
                        web_results = []

                    if web_results and len(web_results) > 0:
                        web_context = build_web_search_context(web_results)

                        payload = {
                            "model": MODEL_NAME,
                            "messages": [
                                {"role": "system", "content": SYSTEM_RULES},
                                {
                                    "role": "user",
                                    "content":
                                        f"Dữ liệu web:\n{web_context}\n\n"
                                        f"Câu hỏi: {user_message}"
                                }
                            ],
                            "stream": True,
                            "options": ollama_options("overview"),
                        }

                        return Response(
                            generate(payload, t0=t0, rid=rid, client_id=client_id),
                            mimetype="text/plain; charset=utf-8",
                        )
            context = normalize_context(docs)
            if not context.strip():
                return jsonify({"reply": "Mình chưa có đủ thông tin để trả lời câu hỏi này."}), 200

            MAX_CTX_CHARS = 4500
            if len(context) > MAX_CTX_CHARS:
                context = context[:MAX_CTX_CHARS]

            style_hint = "Hãy trả lời tự nhiên bằng 1–3 đoạn ngắn. Chỉ dùng bullet nếu cần liệt kê.\n"
            payload = {
                "model": MODEL_NAME,
                "messages": [
                    {"role": "system", "content": SYSTEM_RULES},
                    {"role": "user", "content":
                        "Chỉ được dùng đúng phần Tư liệu dưới đây.\n"
                        "Không được thêm thông tin ngoài Tư liệu.\n"
                        "Nếu Tư liệu không có gì liên quan trực tiếp, hãy nói: "
                        "\"Mình chưa có đủ thông tin để trả lời câu hỏi này.\"\n"
                        + style_hint +
                        f"\nTư liệu:\n{context}\n\n"
                        f"Câu hỏi: {user_message}"
                    }
                ],
                "stream": True,
                "options": ollama_options("compare"),
            }
            return Response(
                generate(payload, t0=t0, rid=rid, client_id=client_id),
                mimetype="text/plain; charset=utf-8",
                headers={
                    "Cache-Control": "no-cache",
                    "X-Accel-Buffering": "no",
                    "Connection": "keep-alive",
                    "X-Job-Id": rid,
                },
            )

        if query_type == "overview":
            k_overview = adaptive_k(user_message, base=4, min_k=3, max_k=6)
            if entities:
                retriever = get_retriever_cached(PERSIST_DIR, None, entities[0], k_overview)
                docs = retriever.invoke(user_message)
            else:
                retriever = get_retriever_cached(PERSIST_DIR, None, None, k_overview)
                docs = retriever.invoke(user_message)
        else:
            docs = []
            xa_source_candidates = [entities[0]] if entities else [None]
            for xa_source in xa_source_candidates:
                for cat in categories:
                    retriever = get_retriever_cached(PERSIST_DIR, cat, xa_source, k_single)
                    docs.extend(retriever.invoke(user_message))
                if docs:
                    break

        seen = set()
        unique_docs = []
        for d in docs:
            key = getattr(d, "page_content", str(d))
            if key in seen:
                continue
            seen.add(key)
            unique_docs.append(d)
        docs = unique_docs
        if entities:
            docs = [
                d for d in docs
                if (getattr(d, "metadata", {}) or {}).get("source") in entities
            ]
            chatlog(f"[{rid}] docs_after_entity_filter={len(docs)}")

        q_lower = user_message.lower()
        if "lễ hội" in q_lower or "le hoi" in q_lower:
            filtered_docs = []
            for d in docs:
                text = getattr(d, "page_content", "").lower()
                if any(k in text for k in [
                    "lễ hội", "le hoi", "bài chòi", "bai choi",
                    "festival", "truyền thống", "van hoa", "văn hóa"
                ]):
                    filtered_docs.append(d)

            if filtered_docs:
                docs = filtered_docs
                chatlog(f"[{rid}] docs_after_festival_filter={len(docs)}")
            else:
                chatlog(f"[{rid}] docs_after_festival_filter=0 -> keep_original_docs={len(docs)}")
            if len(docs) < 1:
                return jsonify({"reply": "Mình chưa có đủ thông tin để trả lời câu hỏi này."}), 200

    except Exception as e:
        logger.error(f"Retriever error: {str(e)}")
        return jsonify({"error": "Lỗi truy vấn dữ liệu"}), 500

    chatlog(f"[{rid}] retrieved_docs={len(docs)}")
    web_context = ""
    if docs and should_expand_with_web(user_message, docs):
        try:
            search_seed = f"{user_message} {selected_place} giới thiệu lịch sử văn hóa du lịch".strip()
            clean_query = rewrite_query_with_llm(search_seed)
            geo_scope = infer_geo_scope(user_message, entities)
            clean_query = f"{clean_query} {geo_scope}".strip()

            web_results = ollama_web_search_api(clean_query)
            web_context = build_web_search_context(web_results)
            chatlog(f"[{rid}] web_expand_results={len(web_results)}")
        except Exception as e:
            logger.error(f"web_expand_error: {e}")
    if not docs:
        chatlog(f"[{rid}] primary_retrieval_empty -> fallback_global_search")

        retriever = get_retriever_cached(PERSIST_DIR, None, None, 8)
        docs = retriever.invoke(user_message)

        seen = set()
        unique_docs = []
        for d in docs:
            key = getattr(d, "page_content", str(d))
            if key in seen:
                continue
            seen.add(key)
            unique_docs.append(d)
        docs = unique_docs
        if entities:
            docs = [
                d for d in docs
                if (getattr(d, "metadata", {}) or {}).get("source") in entities
            ]
            chatlog(f"[{rid}] docs_after_entity_filter={len(docs)}")

        chatlog(f"[{rid}] fallback_retrieved_docs={len(docs)}")

    if not docs:
        chatlog(f"[{rid}] fallback_to_web_search")

        try:
            clean_query = rewrite_query_with_llm(user_message)
            geo_scope = infer_geo_scope(user_message, entities)
            clean_query = f"{clean_query} {geo_scope}".strip()
            web_results = ollama_web_search_api(clean_query)
            chatlog(f"[{rid}] web_results_count={len(web_results)}")
        except Exception as e:
            logger.error(f"ollama_web_search_error: {e}")
            web_results = []

        if web_results and len(web_results) > 0:
            web_context = build_web_search_context(web_results)

            payload = {
                "model": MODEL_NAME,
                "messages": [
                    {"role": "system", "content": SYSTEM_RULES},
                    {
                        "role": "user",
                        "content":
                            f"Dữ liệu web:\n{web_context}\n\n"
                            f"Câu hỏi: {user_message}"
                    }
                ],
                "stream": True,
                "options": ollama_options("overview"),
            }

            return Response(
                generate(payload, t0=t0, rid=rid, client_id=client_id),
                mimetype="text/plain; charset=utf-8",
            )

    context = normalize_context(docs)
    if not (context or "").strip():
        return jsonify({"reply": "Mình chưa có đủ thông tin để trả lời câu hỏi này."}), 200

    q_lower = user_message.lower()

    if any(x in q_lower for x in [
        "sinh năm", "bao nhiêu quận", "ở đây có gì", "khu này", "chỗ này", "thế còn"
    ]):
        return jsonify({"reply": "Mình chưa có đủ thông tin để trả lời câu hỏi này."}), 200

    MAX_CTX_CHARS = 4500
    if len(context) > MAX_CTX_CHARS:
        context = context[:MAX_CTX_CHARS]

    if query_type == "overview":
        style_hint = (
            "Hãy giới thiệu một cách tự nhiên, dễ hiểu, giống như ChatGPT đang giải thích cho người dùng. "
            "Có thể tóm tắt 3–6 ý nếu phù hợp, nhưng vẫn giữ câu văn mượt, không khô cứng. "
            "Ưu tiên diễn đạt rõ ràng, có liên kết ý tự nhiên như đang trò chuyện.\n"
        )
    else:
        style_hint = (
            "Hãy trả lời tự nhiên, mượt và dễ đọc như ChatGPT. "
            "Ưu tiên 1–3 đoạn ngắn, câu văn rõ ràng và có kết nối ý tự nhiên. "
            "Tránh văn phong cứng, kiểu báo cáo hoặc liệt kê máy móc. "
            "Chỉ dùng bullet nếu thật sự cần để làm rõ ý.\n"
        )

    history = CHAT_HISTORY[client_id][-6:]

    messages = [
        {"role": "system", "content": SYSTEM_RULES}
    ]

    for m in history:
        messages.append(m)

    extra_web = f"\n\nThông tin web bổ sung:\n{web_context}" if web_context else ""

    messages.append({
        "role": "user",
        "content":
            "Chỉ được dùng đúng phần Tư liệu dưới đây.\n"
            "Không được thêm thông tin ngoài Tư liệu.\n"
            "Nếu Tư liệu không có gì liên quan trực tiếp, hãy nói: "
            "\"Mình chưa có đủ thông tin để trả lời câu hỏi này.\"\n"
            + style_hint +
            f"\nTư liệu nội bộ:\n{context}{extra_web}\n\n"
            f"Câu hỏi: {user_message}"
    })
    opt_profile = "overview" if query_type == "overview" else "default"
    payload = {
        "model": MODEL_NAME,
        "messages": messages,
        "stream": True,
        "options": ollama_options(opt_profile),
    }    

    return Response(
        generate(payload, t0=t0, rid=rid, client_id=client_id),
        mimetype="text/plain; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
            "X-Job-Id": rid,
        },
    )

def check_auth(username, password):
    return username == ADMIN_USER and password == ADMIN_PASS

def is_admin_logged_in():
    return session.get("admin_logged_in") is True

def requires_auth(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not is_admin_logged_in():
            if request.path.startswith("/vudinhtrongthang/api/") or request.path.endswith("/stream"):
                return jsonify({"ok": False, "error": "unauthorized"}), 401
            return redirect("/vudinhtrongthang/login")
        return f(*args, **kwargs)
    return decorated

def _sse_stream(kind: str):
    return LOG_MANAGER.stream(kind)

def _log_page(title: str, stream_url: str, kind: str):
    return f"""
<!doctype html><meta charset="utf-8">
<title>{title}</title>
<style>
  body{{margin:0;background:#0b0f14;color:#cfe7ff;font-family:ui-monospace,Consolas,monospace}}
  .top{{position:sticky;top:0;background:#0b0f14;border-bottom:1px solid #1b2a3a;padding:10px 12px;display:flex;gap:12px;align-items:center}}
  button{{background:#152235;color:#cfe7ff;border:1px solid #27405c;border-radius:10px;padding:6px 10px;cursor:pointer}}
  button:hover{{filter:brightness(1.1)}}
  #box{{white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;
        padding:12px;font-size:13px;line-height:1.35;
        height:calc(100vh - 60px); overflow-y:auto;}}
  .muted{{opacity:.7;font-size:12px}}
</style>

<div class="top">
  <div><b>{title}</b> <span class="muted" id="st">connecting...</span></div>
  <button id="clear">Clear (RAM)</button>
</div>

<div id="box"></div>

<script>
const box = document.getElementById('box');
const st  = document.getElementById('st');
const BOTTOM_GAP = 60;
let userLocked = false;
function isNearBottom() {{
  return (box.scrollTop + box.clientHeight) >= (box.scrollHeight - BOTTOM_GAP);
}}
function scrollToBottom() {{
  box.scrollTop = box.scrollHeight;
}}
box.addEventListener('scroll', () => {{
  if (!isNearBottom()) userLocked = true;
  else userLocked = false;
}}, {{ passive: true }});
const es = new EventSource('{stream_url}');
es.onopen = () => st.textContent = 'connected';
es.onmessage = (e) => {{
  const shouldFollow = !userLocked && isNearBottom();
  box.textContent += e.data + "\\n";
  if (shouldFollow) scrollToBottom();
}};
es.onerror = () => {{
  st.textContent = 'disconnected';
  box.textContent += "[SSE] disconnected\\n";
}};
document.getElementById('clear').onclick = async () => {{
  await fetch('/vudinhtrongthang/api/log/clear?kind={kind}', {{method:'POST'}});
}};
</script>
"""

@app.route("/vudinhtrongthang/chatlog/stream")
@requires_auth
def chatlog_stream():
    return Response(
        _sse_stream("chat"),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )

@app.route("/vudinhtrongthang/weblog/stream")
@requires_auth
def weblog_stream():
    return Response(
        _sse_stream("web"),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )

@app.route("/vudinhtrongthang/fulllog/stream")
@requires_auth
def fulllog_stream():
    return Response(
        _sse_stream("full"),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )

@app.route("/vudinhtrongthang/chatlog")
@requires_auth
def chatlog_page():
    return _log_page("DChatLog (SSE)", "/vudinhtrongthang/chatlog/stream", "chat")

@app.route("/vudinhtrongthang/weblog")
@requires_auth
def weblog_page():
    return _log_page("WebLog (SSE)", "/vudinhtrongthang/weblog/stream", "web")

@app.route("/vudinhtrongthang/fulllog")
@requires_auth
def fulllog_page():
    return _log_page("FullLog (SSE)", "/vudinhtrongthang/fulllog/stream", "full")

@app.route("/vudinhtrongthang/api/log/clear", methods=["POST"])
@requires_auth
def api_log_clear():
    kind = (request.args.get("kind") or "full").lower()
    if kind not in ["chat", "web", "full"]:
        kind = "full"

    LOG_MANAGER.clear(kind)
    fulllog(f"[ADMIN] cleared {kind.upper()} logs")
    return jsonify({"ok": True})

FLAGS_PATH = os.path.join(os.path.dirname(__file__), "admin_flags.json")

FLAGS_DEFAULTS = {
    "enable_smalltalk_classifier": {"value": True, "desc": "Bật phân loại smalltalk bằng OpenRouter."},
    "enable_openrouter_normalize": {"value": True, "desc": "Bật normalize câu hỏi/địa danh."},
    "enable_debuglog": {"value": True, "desc": "Bật debuglog."},
    "log_ollama_full_reply": {"value": True, "desc": "Log full reply."},
}

def load_flags():
    try:
        if os.path.exists(FLAGS_PATH):
            with open(FLAGS_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            out = json.loads(json.dumps(FLAGS_DEFAULTS))
            for k, v in (data or {}).items():
                if k in out and isinstance(v, dict) and "value" in v:
                    out[k]["value"] = bool(v["value"])
            return out
    except Exception as e:
        logger.error(f"[FLAGS] load failed: {e}")
    return json.loads(json.dumps(FLAGS_DEFAULTS))

def save_flags(flags_obj: dict):
    try:
        with open(FLAGS_PATH, "w", encoding="utf-8") as f:
            json.dump(flags_obj, f, ensure_ascii=False, indent=2)
        return True
    except Exception as e:
        logger.error(f"[FLAGS] save failed: {e}")
        return False

FEATURE_FLAGS = load_flags()

def flag(name: str, default: bool = True) -> bool:
    try:
        return bool(FEATURE_FLAGS.get(name, {}).get("value", default))
    except Exception:
        return default

@app.route("/vudinhtrongthang")
@requires_auth
def admin_page():
    return render_template("admin.html")

@app.route("/vudinhtrongthang/api/ping")
@requires_auth
def admin_ping():
    return jsonify({"ok": True, "server_time": datetime.now().strftime("%Y-%m-%d %H:%M:%S")})

@app.route("/vudinhtrongthang/api/flags", methods=["GET", "POST"])
@requires_auth
def admin_flags():
    global FEATURE_FLAGS
    if request.method == "GET":
        return jsonify({"flags": FEATURE_FLAGS, "defaults": FLAGS_DEFAULTS})

    data = request.get_json(silent=True) or {}
    incoming = data.get("flags") or {}
    merged = json.loads(json.dumps(FLAGS_DEFAULTS))
    for k in merged.keys():
        if k in incoming and isinstance(incoming[k], dict) and "value" in incoming[k]:
            merged[k]["value"] = bool(incoming[k]["value"])
    FEATURE_FLAGS = merged
    ok = save_flags(FEATURE_FLAGS)
    return jsonify({"ok": ok, "flags": FEATURE_FLAGS})

WARM_CATEGORIES = [None, "thanh_lap", "dien_tich", "dan_so", "tru_so", "vi_tri", "__NO_CATEGORY__"]

def warm_cache(job_id: str):
    if not warm_lock.acquire(blocking=False):
        logger.warning(f"[CACHE][{job_id}] Warm SKIP (already running)")
        return

    t0 = time.time()
    warm_status.update({
        "running": True,
        "job_id": job_id,
        "started_at": t0,
        "ended_at": None,
        "ok": None,
        "error": None,
        "duration_s": None,
    })

    logger.info(f"[CACHE][{job_id}] Warm START cats={WARM_CATEGORIES}")
    try:
        for cat in WARM_CATEGORIES:
            get_retriever_cached(PERSIST_DIR, cat, None, 4)
            logger.info(f"[CACHE][{job_id}] Warm OK cat={cat}")
        warm_status["ok"] = True
        logger.info(f"[CACHE][{job_id}] Warm ALL OK cache_info={get_retriever_cached.cache_info()}")
    except Exception as e:
        warm_status["ok"] = False
        warm_status["error"] = str(e)
        logger.exception(f"[CACHE][{job_id}] Warm FAIL: {e}")
    finally:
        t1 = time.time()
        warm_status["running"] = False
        warm_status["ended_at"] = t1
        warm_status["duration_s"] = round(t1 - t0, 3)
        logger.info(f"[CACHE][{job_id}] Warm END in {warm_status['duration_s']}s")
        warm_lock.release()

@app.route("/vudinhtrongthang/api/log/history")
@requires_auth
def api_log_history():
    kind = (request.args.get("kind") or "chat").lower()
    limit = int(request.args.get("limit") or 5000)
    lines = LOG_MANAGER.history(kind, limit=limit)
    return jsonify({"lines": lines})

@app.route("/vudinhtrongthang/xoacache", methods=["POST"])
@requires_auth
def clear_cache():
    job_id = uuid.uuid4().hex[:8]
    before = get_retriever_cached.cache_info()
    get_retriever_cached.cache_clear()
    after = get_retriever_cached.cache_info()

    logger.warning(f"[CACHE][{job_id}] CACHE CLEAR requested. before={before} after={after}")
    threading.Thread(target=warm_cache, args=(job_id,), daemon=True).start()
    logger.warning(f"[CACHE][{job_id}] Warm thread started")

    return """
    <html>
        <head><meta http-equiv="refresh" content="3;url=/" /></head>
        <body style="font-family: Arial; text-align:center; margin-top:100px;">
            <h2>Đã xóa cache + warm lại thành công ✅</h2>
            <p>Đang quay lại trang chủ sau 3 giây...</p>
            <h2>❗Xin lưu ý: Sẽ có thể mất đến 10 phút để có thể ổn định lại❗</h2>
        </body>
    </html>
    """

@app.route("/vudinhtrongthang/trangthaicache")
@requires_auth
def cache_status():
    return jsonify({
        "warm": warm_status,
        "cache_info": str(get_retriever_cached.cache_info()),
    })

@app.before_request
def _weblog_before():
    g._req_t0 = time.time()

@app.after_request
def _weblog_after(resp):
    try:
        dt = round((time.time() - getattr(g, "_req_t0", time.time())) * 1000, 1)
        path = request.path
        method = request.method
        status = resp.status_code
        weblog(f"{method} {path} -> {status} ({dt}ms)")
    except Exception:
        pass
    return resp
@app.route("/vudinhtrongthang/login", methods=["GET", "POST"])
def admin_login():
    error = None

    if request.method == "POST":
        username = (request.form.get("username") or "").strip()
        password = request.form.get("password") or ""

        if check_auth(username, password):
            session["admin_logged_in"] = True
            session["admin_user"] = username
            return redirect("/vudinhtrongthang")
        else:
            error = "Sai tài khoản hoặc mật khẩu."

    return render_template("admin_login.html", error=error)

@app.route("/vudinhtrongthang/logout", methods=["POST"])
def admin_logout():
    session.pop("admin_logged_in", None)
    session.pop("admin_user", None)
    return redirect("/vudinhtrongthang/login")
try:
    get_sources()
except Exception as e:
    logger.warning(f"Initial source load failed: {e}")
if __name__ == "__main__":
    print("⚠️  Use gunicorn to run this app in production.")
