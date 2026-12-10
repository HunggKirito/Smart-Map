import os
from langchain_text_splitters import RecursiveCharacterTextSplitter
from langchain_chroma import Chroma
from langchain_ollama import OllamaEmbeddings
import re

BASE_DIR = os.path.dirname(__file__)
DOCS_DIR = os.path.join(BASE_DIR, "docs")

NO_CATEGORY = "__NO_CATEGORY__"

def is_gddp_source(x: str) -> bool:
    x = (x or "").lower()
    return ("gdđp" in x) or ("gddp" in x)

def load_documents():
    documents = []

    if not os.path.exists(DOCS_DIR):
        print(f"❌ Không tìm thấy thư mục docs/: {DOCS_DIR}")
        return documents

    for filename in os.listdir(DOCS_DIR):
        if not filename.lower().endswith(".txt"):
            continue

        path = os.path.join(DOCS_DIR, filename)
        with open(path, "r", encoding="utf-8") as f:
            text = f.read().strip()

        if not text:
            continue

        documents.append({
            "text": text,
            "metadata": {
                "source": filename.replace(".txt", "")
            }
        })

    return documents

def detect_category(text: str):
    blocks = []
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue
        if "Thành lập xã" in line or "trên cơ sở nhập" in line:
            blocks.append((line, "thanh_lap"))

        elif "Địa chỉ trụ sở" in line:
            blocks.append((line, "tru_so"))

        elif "Diện tích tự nhiên" in line:
            blocks.append((line, "dien_tich"))

        elif "Quy mô dân số" in line:
            blocks.append((line, "dan_so"))

        elif "Vị trí địa lý" in line or "giáp xã" in line:
            blocks.append((line, "vi_tri"))

        elif "Chủ tịch UBND" in line:
            blocks.append((line, "lanh_dao"))

        elif "Trụ sở khối Đảng" in line:
            blocks.append((line, "tru_so_dang"))

        elif "Trụ sở khối chính quyền" in line:
            blocks.append((line, "tru_so_chinh_quyen"))

        elif "Trụ sở khối mặt trận" in line or "đoàn thể" in line:
            blocks.append((line, "tru_so_mat_tran"))

        elif "Trung tâm Phục vụ Hành chính công" in line or "hành chính công" in line.lower():
            blocks.append((line, "tt_hanh_chinh_cong"))

        elif "diện tích biển" in line.lower():
            blocks.append((line, "dien_tich_bien"))
            
        elif "diện tích các đảo nổi" in line.lower() or "diện tích phần nổi" in line.lower():
            blocks.append((line, "dien_tich_phan_noi"))

        elif "cực địa lý" in line or "cực bắc" in line.lower() or "cực nam" in line.lower():
            blocks.append((line, "cuc_dia_ly"))

        elif "gồm 37 đảo" in line.lower() or "quần đảo gồm" in line.lower():
            blocks.append((line, "so_luong_dao"))

        elif "tuyến hàng hải" in line.lower() or "quân sự chiến lược" in line.lower():
            blocks.append((line, "vi_tri_chien_luoc"))

        elif "cơ cấu hành chính" in line.lower() or "thôn" in line.lower():
            blocks.append((line, "co_cau_hanh_chinh"))

        elif "còn gọi là" in line.lower() or "paracels" in line.lower():
            blocks.append((line, "tong_quan"))
        elif "phố cổ" in line.lower() or "điểm đến" in line.lower():
            blocks.append((line, "du_lich_intro"))

        elif any(x in line.lower() for x in ["nổi bật", "điểm đặc trưng", "gây ấn tượng"]):
            blocks.append((line, "du_lich_highlight"))

        elif any(x in line.lower() for x in ["trải nghiệm", "du khách", "có thể", "tham quan"]):
            blocks.append((line, "du_lich_trai_nghiem"))

        elif any(x in line.lower() for x in ["không khí", "cảm giác", "nhịp sống"]):
            blocks.append((line, "du_lich_vibe"))

        elif "hội an" in line.lower() and "là" in line.lower():
            blocks.append((line, "du_lich_tong_quan"))
        elif "lễ hội" in line.lower():
            blocks.append((line, "van_hoa"))
    return blocks

def normalize_context(data) -> str:
    """
    Chuẩn hóa context từ một chuỗi đơn hoặc danh sách Document.
    """
    def _cleanup_text(text: str) -> str:
        text = text.strip()
        text = text.replace("Xã xã", "Xã")
        text = " ".join(text.split())
        return text

    if isinstance(data, str):
        return _cleanup_text(data)

    lines = []

    for item in data:
        page_content = getattr(item, "page_content", None)
        if page_content is None:
            page_content = str(item)

        text = _cleanup_text(str(page_content or ""))
        if text:
            lines.append(text)

    return "\n".join(lines)

def build_vector_store(docs, persist_directory):
    all_chunks = []
    all_metadatas = []

    splitter = RecursiveCharacterTextSplitter(
        chunk_size=1200,
        chunk_overlap=150,
        separators=["\n\n", "\n", ". ", " "]
    )

    for doc in docs:
        text = doc.get("text", "")
        xa_name = doc.get("metadata", {}).get("source", "").strip()

        if not text or not xa_name:
            continue
        
        if is_gddp_source(xa_name):
            chunks = splitter.split_text(text)
            for i, ch in enumerate(chunks):
                ch = normalize_context(ch)
                if not ch:
                    continue
                all_chunks.append(ch)
                all_metadatas.append({
                    "source": xa_name,
                    "category": NO_CATEGORY,
                    "valid_from": "2025-07-01"
                })
            continue

        for line, category in detect_category(text):
            line_lower = line.strip().lower()
            line_lower = re.sub(r"^(xã|phường|đặc khu)\s+.+?\s+có\s+", "", line_lower)
            chunk = normalize_context(f"{xa_name} có {line_lower}")


            all_chunks.append(chunk)
            all_metadatas.append({
                "source": xa_name,
                "category": category,
                "valid_from": "2025-07-01"
            })

    if not all_chunks:
        raise ValueError("Không có khối dữ liệu hợp lệ nào được tạo ra từ docs.")

    embeddings = OllamaEmbeddings(model="nomic-embed-text")

    vectorstore = Chroma.from_texts(
        texts=all_chunks,
        metadatas=all_metadatas,
        embedding=embeddings,
        persist_directory=persist_directory
    )

    return vectorstore

def load_vector_store(persist_directory, category=None, source=None, k=6):
    embeddings = OllamaEmbeddings(model="nomic-embed-text")

    vectorstore = Chroma(
        persist_directory=persist_directory,
        embedding_function=embeddings
    )

    search_kwargs = {"k": k}

    _filter = None

    if category and source:
        _filter = {"$and": [{"category": category}, {"source": source}]}
    elif category:
        _filter = {"category": category}
    elif source:
        _filter = {"source": source}

    if _filter:
        search_kwargs["filter"] = _filter

    return vectorstore.as_retriever(search_kwargs=search_kwargs)

def get_all_sources(persist_directory="chroma_db"):
    embeddings = OllamaEmbeddings(model="nomic-embed-text")
    vectorstore = Chroma(
        persist_directory=persist_directory,
        embedding_function=embeddings
    )
    data = vectorstore.get(include=["metadatas"])
    sources = sorted({m.get("source") for m in data["metadatas"] if m.get("source")})
    return sources