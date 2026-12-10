let currentPlace = null
let currentPlaceType = null
let favorites = []
let isBotTyping = false
let activeBotMessage = null;
let webSearchEnabled = false;
let currentJobId = null;
let selectedLayer = null
let placeMarkers = []
let hoveredLayer = null
let dots = 0
let isXaTransitioning = false
let xaTransitionTimer = null
let xaMoveEndHandler = null
let xaTransitionUntil = 0
let allXaLayers = []
let allXaNames = []
let chatAbortCtrl = null
let chatReader = null
let xaLoaded = false
let xaLoading = false
const xaNameSet = new Set()
const mapBounds = L.latLngBounds(
    [17.299299, 106.751904],
    [14.59849, 114.927979]
)
const daNang = [16.0544, 108.2022]
const map = L.map("map", {
    preferCanvas: true,
    zoomSnap: 0.5,
    zoomDelta: 0.5,
    maxBounds: mapBounds,
    maxBoundsViscosity: 1.0,
    worldCopyJump: true,
    keyboard: false
})
map.setView(daNang, 12)
map.setMaxBounds(mapBounds)
const MAP_REF_SIZE = L.point(1280, 720)
const MAX_BOUNDS_SHRINK = 0.08
function computeMinZoomForBounds() {
    const base = map.getBoundsZoom(mapBounds)
    const size = map.getSize()
    const scale = Math.min(size.x / MAP_REF_SIZE.x, size.y / MAP_REF_SIZE.y)
    const safeScale = Math.max(0.1, scale)
    const offset = Math.max(0, Math.log2(1 / safeScale))
    return base + offset
}
function applyMinZoom() {
    map.setMinZoom(computeMinZoomForBounds())
}
function computeResponsiveBounds() {
    const size = map.getSize()
    const scale = Math.min(size.x / MAP_REF_SIZE.x, size.y / MAP_REF_SIZE.y)
    const t = Math.max(0, Math.min(1, 1 - scale))
    const pad = -MAX_BOUNDS_SHRINK * t
    return mapBounds.pad(pad)
}
function applyResponsiveBounds() {
    map.setMaxBounds(computeResponsiveBounds())
}
applyMinZoom()
applyResponsiveBounds()
map.on("resize", () => {
    applyMinZoom()
    applyResponsiveBounds()
})
document.getElementById("map").style.opacity = "0"


// Standard OSM tiles already include labels and do not need an API key.
const baseLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    noWrap: true,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map)

baseLayer.on("load", () => {
    const el = baseLayer.getContainer?.()
    if (el) el.style.filter = "contrast(1.15) saturate(1.1) brightness(0.95)"
})

const mapContainer = map.getContainer()
if (mapContainer) {
    mapContainer.setAttribute("tabindex", "0")
    mapContainer.addEventListener("mousedown", () => mapContainer.focus())
}
const panState = {
    left: false,
    right: false,
    up: false,
    down: false,
    rafId: null,
    lastTime: null
}
const PAN_SPEED = 320
function stopPanLoop() {
    if (panState.rafId) {
        cancelAnimationFrame(panState.rafId)
        panState.rafId = null
    }
    panState.lastTime = null
}
function startPanLoop() {
    if (panState.rafId) return
    panState.lastTime = null
    panState.rafId = requestAnimationFrame(stepPan)
}
function stepPan(timestamp) {
    const isPanning = panState.left || panState.right || panState.up || panState.down
    if (!isPanning) {
        stopPanLoop()
        return
    }
    if (panState.lastTime == null) panState.lastTime = timestamp
    const dt = (timestamp - panState.lastTime) / 1000
    panState.lastTime = timestamp
    const vx = (panState.right ? 1 : 0) - (panState.left ? 1 : 0)
    const vy = (panState.down ? 1 : 0) - (panState.up ? 1 : 0)
    if (vx !== 0 || vy !== 0) {
        map.panBy([vx * PAN_SPEED * dt, vy * PAN_SPEED * dt], { animate: false })
    }
    panState.rafId = requestAnimationFrame(stepPan)
}
function setPanKey(key, isDown) {
    switch (key) {
        case "ArrowLeft":
            panState.left = isDown
            break
        case "ArrowRight":
            panState.right = isDown
            break
        case "ArrowUp":
            panState.up = isDown
            break
        case "ArrowDown":
            panState.down = isDown
            break
        default:
            return false
    }
    return true
}
if (mapContainer) {
    mapContainer.addEventListener("keydown", (e) => {
        if (!setPanKey(e.key, true)) return
        e.preventDefault()
        startPanLoop()
    })
    mapContainer.addEventListener("keyup", (e) => {
        if (!setPanKey(e.key, false)) return
        e.preventDefault()
        const stillPanning = panState.left || panState.right || panState.up || panState.down
        if (!stillPanning) {
            stopPanLoop()
        }
    })
    mapContainer.addEventListener("blur", () => {
        panState.left = false
        panState.right = false
        panState.up = false
        panState.down = false
        stopPanLoop()
    })
}
const xaLayerGroup = L.layerGroup().addTo(map)
const canvasRenderer = L.canvas()
const places = [
  { name: "Cầu Rồng", lat: 16.061162, lng: 108.226479, area: "Hai_Chau" },
  { name: "Bảo tàng Điêu khắc Chăm", lat: 16.060109, lng: 108.223105, area: "Hai_Chau" },
  { name: "Chợ Hàn", lat: 16.068339, lng: 108.224427, area: "Hai_Chau" },
  { name: "Nhà thờ Chính tòa", lat: 16.066674, lng: 108.223057, area: "Hai_Chau" },
  { name: "Cầu Sông Hàn", lat: 16.072060, lng: 108.226128, area: "Hai_Chau" },
  { name: "Trung tâm Hành chính Đà Nẵng", lat: 16.076877, lng: 108.222815, area: "Hai_Chau" },
  
  { name: "Helio Night Market", lat: 16.037451, lng: 108.224607, area: "Hoa_Cuong" },

  { name: "Chợ Đêm Sơn Trà", lat: 16.061596, lng: 108.231927, area: "An_Hai" },
  { name: "Cầu Tình Yêu", lat: 16.063096, lng: 108.229722, area: "An_Hai" },
  { name: "Tượng Cá chép hóa Rồng", lat: 16.064075, lng: 108.229534, area: "An_Hai" },

  { name: "Bãi biển Mỹ Khê", lat: 16.081452, lng: 108.248055, area: "Son_Tra" },
  { name: "Chùa Linh Ứng Sơn Trà", lat: 16.100147, lng: 108.278418, area: "Son_Tra" },
  { name: "Đỉnh Bàn Cờ", lat: 16.120042, lng: 108.275770, area: "Son_Tra" },
  { name: "Bãi Bụt", lat: 16.098360, lng: 108.271508, area: "Son_Tra" },
  { name: "Bãi tắm Mân Thái", lat: 16.089451, lng: 108.249780, area: "Son_Tra" },
  { name: "Cảng Tiên Sa", lat: 16.125900, lng: 108.245500, area: "Son_Tra" },

  { name: "Ngũ Hành Sơn", lat: 16.004060, lng: 108.262711, area: "Ngu_Hanh_Son" },
  { name: "Làng đá Mỹ Nghệ Non Nước", lat: 15.996335, lng: 108.263172, area: "Ngu_Hanh_Son" },
  { name: "Bãi tắm Non Nước", lat: 16.005710, lng: 108.268858, area: "Ngu_Hanh_Son" },

  { name: "Ga Đà Nẵng", lat: 16.071568, lng: 108.2093108, area: "Thanh_Khe" },

  { name: "Đèo Hải Vân", lat: 16.190589, lng: 108.129709, area: "Lien_Chieu" },
  { name: "Hồ Hòa Trung", lat: 16.078885, lng: 108.054314, area: "Lien_Chieu" },

  { name: "Cầu Cẩm Lệ", lat: 16.008739, lng: 108.207017, area: "Cam_Le" },

  { name: "Sun World Bà Nà Hills", lat: 15.994900, lng: 107.996507, area: "Ba_Na" },
  
  { name: "Làng cổ Túy Loan", lat: 15.997511, lng: 108.136604, area: "Hoa_Vang" },

  { name: "Phố cổ Hội An", lat: 15.877108, lng: 108.326011, area: "Hoi_An" }
];
const xaList = [
    ["An_Hai.geojson", "An Hải"],
    ["An_Khe.geojson", "An Khê"],
    ["An_Thang.geojson", "An Thắng"],
    ["Avuong.geojson", "A Vương"],
    ["Ban_Thach.geojson", "Bàn Thạch"],
    ["Ba_Na.geojson", "Bà Nà"],
    ["Ben_Giang.geojson", "Bến Giằng"],
    ["Ben_Hien.geojson", "Bến Hiên"],
    ["Cam_Le.geojson", "Cẩm Lệ"],
    ["Chien_Dan.geojson", "Chiên Đàn"],
    ["Dac_Pring.geojson", "Đắc Pring"],
    ["Dai_Loc.geojson", "Đại Lộc"],
    ["Dien_Ban_Bac.geojson", "Điện Bàn Bắc"],
    ["Dien_Ban_Dong.geojson", "Điện Bàn Đông"],
    ["Dien_Ban_Tay.geojson", "Điện Bàn Tây"],
    ["Dong_Duong.geojson", "Đông Dương"],
    ["Dong_Giang.geojson", "Đông Giang"],
    ["Duc_Phu.geojson", "Đức Phú"],
    ["Duy_Nghia.geojson", "Duy Nghĩa"],
    ["Duy_Xuyen.geojson", "Duy Xuyên"],
    ["Go_Noi.geojson", "Gò Nổi"],
    ["Hai_Chau.geojson", "Hải Châu"],
    ["Hai_Van.geojson", "Hải Vân"],
    ["Ha_Nha.geojson", "Hà Nha"],
    ["HiepDuc.geojson", "Hiệp Đức"],
    ["Hoa_Cuong.geojson", "Hòa Cường"],
    ["Hoa_Khanh.geojson", "Hòa Khánh"],
    ["Hoa_Tien.geojson", "Hòa Tiến"],
    ["Hoa_Vang.geojson", "Hòa Vang"],
    ["Hoa_Xuan.geojson", "Hòa Xuân"],
    ["Hoi_An.geojson", "Hội An"],
    ["Hoi_An_1.geojson", "Hội An"],
    ["Hoi_An_Dong.geojson", "Hội An Đông"],
    ["Hoi_An_Tay.geojson", "Hội An Tây"],
    ["Hon_Cu.geojson", "Hòn Cù"],
    ["Hon_Mo.geojson", "Hòn Mô"],
    ["Hon_Tai.geojson", "Hòn Tài"],
    ["Hung_Son.geojson", "Hùng Sơn"],
    ["Huong_Tra.geojson", "Hương Trà"],
    ["Kham_Duc.geojson", "Khâm Đức"],
    ["Lanh_Ngoc.geojson", "Lãnh Ngọc"],
    ["La_Dee.geojson", "La Dêê"],
    ["La_Ee.geojson", "La Êê"],
    ["Lien_Chieu.geojson", "Liên Chiểu"],
    ["Nam_Giang.geojson", "Nam Giang"],
    ["Nam_Phuoc.geojson", "Nam Phước"],
    ["Ngu_Hanh_Son.geojson", "Ngũ Hành Sơn"],
    ["Nong_Son.geojson", "Nông Sơn"],
    ["Nui_Thanh.geojson", "Núi Thành"],
    ["Phuoc_Chanh.geojson", "Phước Chánh"],
    ["Phuoc_Hiep.geojson", "Phước Hiệp"],
    ["Phuoc_Nang.geojson", "Phước Năng"],
    ["Phuoc_Thanh.geojson", "Phước Thành"],
    ["Phuoc_Tra.geojson", "Phước Trà"],
    ["phuongDien_Ban.geojson", "Phường Điện Bàn"],
    ["Phu_Ninh.geojson", "Phú Ninh"],
    ["Phu_Thuan.geojson", "Phú Thuận"],
    ["Quang_Phu.geojson", "Quảng Phú"],
    ["Que_Phuoc.geojson", "Quế Phước"],
    ["Que_Son.geojson", "Quế Sơn"],
    ["Que_Son_Trung.geojson", "Quế Sơn Trung"],
    ["Song_Kon.geojson", "Sông Kon"],
    ["Song_Vang.geojson", "Sông Vàng"],
    ["Son_Cam_Ha.geojson", "Sơn Cẩm Hà"],
    ["Son_Tra.geojson", "Sơn Trà"],
    ["Tam_Anh.geojson", "Tam Anh"],
    ["Tam_Hai.geojson", "Tam Hải"],
    ["Tam_Ky.geojson", "Tam Kỳ"],
    ["Tam_My.geojson", "Tam Mỹ"],
    ["Tam_Xuan.geojson", "Tam Xuân"],
    ["Tan_Hiep.geojson", "Tân Hiệp"],
    ["Tay_Giang.geojson", "Tây Giang"],
    ["Tay_Ho.geojson", "Tây Hồ"],
    ["Thang_An.geojson", "Thăng An"],
    ["Thang_Binh.geojson", "Thăng Bình"],
    ["Thang_Dien.geojson", "Thăng Điền"],
    ["Thang_Phu.geojson", "Thăng Phú"],
    ["Thang_Truong.geojson", "Thăng Trường"],
    ["Thanh_Binh.geojson", "Thanh Bình"],
    ["Thanh_Khe.geojson", "Thanh Khê"],
    ["Thanh_My.geojson", "Thạnh Mỹ"],
    ["Thuong_Duc.geojson", "Thượng Đức"],
    ["Thu_Bon.geojson", "Thu Bồn"],
    ["Tien_Phuoc.geojson", "Tiên Phước"],
    ["Tra_Doc.geojson", "Trà Dốc"],
    ["Tra_Giap.geojson", "Trà Giáp"],
    ["Tra_Leng.geojson", "Trà Leng"],
    ["Tra_Lien.geojson", "Trà Liên"],
    ["Tra_Linh.geojson", "Trà Linh"],
    ["Tra_My.geojson", "Trà My"],
    ["Tra_Tan.geojson", "Trà Tân"],
    ["Tra_Tap.geojson", "Trà Tập"],
    ["Tra_Van.geojson", "Trà Vân"],
    ["Viet_An.geojson", "Việt An"],
    ["Vu_Gia.geojson", "Vu Gia"],
    ["Xuan_Phu.geojson", "Xuân Phú"],
    ["Nam_Tra_My.geojson", "Nam Trà My"],
    ["Hoang_Sa.geojson","Hoàng Sa"]
];
const xaNameLookup = new Map(xaList)

const HIDDEN_XA_FILES = new Set(["Hoang_Sa.geojson"])
function normalizeXaFolderKey(name) {
    if (!name) return ""
    let key = normalizeText(name)
    key = key.replace(/^(xa|phuong|thi tran|dac khu)\s+/i, "")
    return key.trim()
}
const xaFolderLookup = new Map()
xaList.forEach(([file, name]) => {
    const base = file.replace(/\.geojson$/i, "")
    const nameKey = normalizeXaFolderKey(name)
    const baseKey = normalizeXaFolderKey(base)
    if (nameKey && !xaFolderLookup.has(nameKey)) {
        xaFolderLookup.set(nameKey, base)
    }
    if (baseKey && !xaFolderLookup.has(baseKey)) {
        xaFolderLookup.set(baseKey, base)
    }
})
xaList.forEach(([, name]) => addXaName(name))
setInterval(() => {
    const el = document.getElementById("loading-dots")
    if (!el) return
    dots = (dots + 1) % 4
    el.textContent = ".".repeat(dots === 0 ? 3 : dots)
}, 500)
function canonicalXaName(name) {
    if (!name) return ""
    return String(name)
        .trim()
        .replace(/^(xã|phường|đặc khu|thị trấn)\s+/i, "")
        .replace(/\s+/g, " ")
}

function addXaName(name) {
    const cleanName = canonicalXaName(name)
    if (!cleanName) return

    const key = normalizeText(cleanName)
    if (xaNameSet.has(key)) return

    xaNameSet.add(key)
    allXaNames.push(cleanName)
}
function finishLoading() {
    const mapEl = document.getElementById("map")
    if (mapEl) mapEl.style.opacity = "1"
    const loading = document.getElementById("map-loading")
    if (loading) loading.style.display = "none"
}
async function loadXaBundle() {
    if (xaLoaded || xaLoading) return

    xaLoading = true

    try {
        const res = await fetch("/static/xa/thanhphodanang.geojson")

        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`)
        }

        const data = await res.json()

        if (!data || !Array.isArray(data.features)) {
            throw new Error("Dữ liệu bundle không hợp lệ")
        }

        const geoLayer = L.geoJSON(data, {
            renderer: canvasRenderer,
            style: styleNormal,
            onEachFeature: (feature, layer) => {
                const filename = feature?.properties?._source_file || ""
                const mappedName = xaNameLookup.get(filename)

                const folder =
                    feature?.properties?.folder ||
                    filename.replace(/\.geojson$/i, "")

                const featureName =
                    feature?.properties?.name ||
                    feature?.properties?.NAME

                const rawName =
                    mappedName ||
                    featureName ||
                    folder.replace(/_/g, " ")

                const name = canonicalXaName(rawName)
                if (filename === "Hoang_Sa.geojson" || folder === "Hoang_Sa") {
                    layer.setStyle({ ...styleNormal(), weight: 2, fillOpacity: 0.25 })
                }

                allXaLayers.push({
                    name,
                    normalized: normalizeText(name),
                    layer,
                    folder
                })

                addXaName(name)

                layer.on("mouseover", () => {
                    if (document.body.classList.contains("disable-hover")) return
                    if (layer !== selectedLayer) layer.setStyle(styleHover())
                })

                layer.on("mouseout", () => {
                    if (document.body.classList.contains("disable-hover")) return
                    if (layer !== selectedLayer) layer.setStyle(styleNormal())
                })

                layer.on("click", (e) => {
                    if (!canSelectXa()) {
                        L.DomEvent.stop(e)
                        layer.closePopup()
                        map.closePopup()
                        return
                    }

                    L.DomEvent.stopPropagation(e)

                    if (selectedLayer && selectedLayer !== layer) {
                        selectedLayer.setStyle(styleNormal())
                    }

                    selectedLayer = layer
                    layer.setStyle(styleSelected())
                    layer.bringToFront()
                    currentPlace = name
                    currentPlaceType = "xa"
                    updateXaImageForName(name, folder)
                    updateXaIntroForName(name, folder)
                    setPlaceInfo(name, "Đơn vị hành chính được chọn trên bản đồ.")
                    showPlacesInArea(name)
                    flyToLayer(layer)
                    layer.openPopup()
                })

                const hiddenKey = filename || `${folder}.geojson`
                if (!HIDDEN_XA_FILES.has(hiddenKey)) {
                    layer.bindPopup(`<b>${name}</b>`)
                    if (layer._openPopup) {
                        layer.off("click", layer._openPopup, layer)
                    }
                }
            }
        })

        geoLayer.addTo(xaLayerGroup)
        xaLoaded = true
        finishLoading()

    } catch (err) {
        console.error("Lỗi load bundle", err)
        alert("Lỗi load bundle: " + err.message)
        finishLoading()
    } finally {
        xaLoading = false
    }
}
function clearPlaceMarkers() {
    placeMarkers.forEach(m => map.removeLayer(m))
    placeMarkers = []
}
function updateAskButtonState() {
    if (!askChatbotBtn) return
    askChatbotBtn.disabled = !currentPlace
}
function setChatbotVisible(visible) {
    if (!chatbotPanel) return
    const willHide = !visible
    document.body.classList.toggle("hide-chatbot", willHide)
    toggleChatbotBtn?.classList.toggle("active", willHide)
    chatbotRailBtn?.classList.toggle("active", visible)
    if (visible && isMobileViewport()) {
        applyChatbotMobileLayout()
    }
    localStorage.setItem("hideChatbot", String(willHide))
}
function ensureChatbotVisible() {
    if (!chatbotPanel) return
    if (document.body.classList.contains("hide-chatbot")) {
        setChatbotVisible(true)
    }
}
function applyChatbotMobileLayout() {
    if (!chatbotPanel) return
    if (!isMobileViewport()) return
    chatbotPanel.style.removeProperty("left")
    chatbotPanel.style.removeProperty("top")
    chatbotPanel.style.removeProperty("right")
    chatbotPanel.style.removeProperty("bottom")
    chatbotPanel.style.removeProperty("width")
    chatbotPanel.style.removeProperty("height")
}
function showPlacesInArea(areaName) {
    clearPlaceMarkers()
    const target = normalizeText(areaName)
    const filtered = places.filter(p => normalizeText(p.area) === target)

    filtered.forEach(p => {
        const marker = L.marker([p.lat, p.lng]).addTo(map)
        marker.bindPopup(`<b>${p.name}</b>`)
        marker.on("click", () => {
            setPlaceInfo(p.name, p.desc || "Địa điểm trong khu vực.")
            currentPlace = p.name
            currentPlaceType = "place"
            updateAskButtonState()
        })
        placeMarkers.push(marker)
    })
}
map.on("click", function () {
    hideInfoPanel()
})
function setPlaceInfo(placeName, description) {
    const infoBox = document.querySelector(".info-box")
    infoBox.innerHTML = `<b>${placeName}</b><br><br>${description}`
    showInfoPanel()
    updateAskButtonState()
}
function resetSelection() {
    if (selectedLayer) {
        selectedLayer.setStyle(styleNormal())
        selectedLayer = null
    }
    map.closePopup()
    clearPlaceMarkers()
    currentPlace = null
    currentPlaceType = null
    clearXaImageUrl()
    clearXaIntroText()
    const infoBox = document.querySelector(".info-box")
    if (infoBox) {
        infoBox.innerHTML = "<b>Chưa chọn khu vực</b>"
    }
    updateAskButtonState()
}
const infoPanel = document.getElementById("infoPanel")
const infoClose = document.getElementById("infoClose")
const infoToggle = document.getElementById("infoToggle")
const infoImage = document.querySelector("#infoPanel .intro-image")
const imgPrevBtn = document.getElementById("imgPrevBtn")
const imgNextBtn = document.getElementById("imgNextBtn")
const imgIndex = document.getElementById("imgIndex")
const infoIntroText = document.querySelector("#infoPanel .intro-text")
const defaultIntroText = infoIntroText ? infoIntroText.textContent.trim() : ""
function escapeIntroHtml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#39;")
}
function formatIntroText(text) {
    const raw = (text || "").trim()
    if (!raw) return ""
    const lines = raw.split(/\r?\n/)
    const out = []
    let inList = false
    const closeList = () => {
        if (inList) {
            out.push("</ul>")
            inList = false
        }
    }
    for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) {
            closeList()
            continue
        }
        if (/^[_-]{5,}$/.test(trimmed)) {
            closeList()
            out.push('<div class="intro-divider"></div>')
            continue
        }
        if (!trimmed.startsWith("-") && /:$/.test(trimmed)) {
            closeList()
            out.push(`<div class="intro-section-title">${escapeIntroHtml(trimmed.replace(/:$/, ""))}</div>`)
            continue
        }
        if (trimmed.startsWith("-")) {
            const item = trimmed.replace(/^-+\s*/, "")
            if (!inList) {
                out.push('<ul class="intro-list">')
                inList = true
            }
            out.push(`<li>${escapeIntroHtml(item)}</li>`)
            continue
        }
        closeList()
        out.push(`<p class="intro-paragraph">${escapeIntroHtml(trimmed)}</p>`)
    }
    closeList()
    return out.join("")
}
let xaImageRequestId = 0
let xaIntroRequestId = 0
let xaImageUrls = []
let xaImageCursor = 0
let xaImageSlideDirection = 1
let xaImageSlideTimer = null
function showInfoPanel() {
    if (!infoPanel) return
    settingsPanel?.classList.remove("active")
    closeUtilityPanelsForMobile("")
    infoPanel.classList.add("active")
    clampChatbotToBounds()
}
function hideInfoPanel() {
    if (!infoPanel) return
    infoPanel.classList.remove("active")
    resetSelection()
}
function updateInfoToggleIcon(collapsed) {
    if (!infoToggle) return
    if (isMobileViewport()) {
        infoToggle.textContent = collapsed ? "▴" : "▾"
        return
    }
    infoToggle.textContent = collapsed ? "❯" : "❮"
}
function setInfoCollapsed(collapsed) {
    if (!infoPanel) return
    infoPanel.classList.toggle("collapsed", collapsed)
    updateInfoToggleIcon(collapsed)
    localStorage.setItem("infoCollapsed", collapsed)
    clampChatbotToBounds()
}
function closeUtilityPanelsForMobile(keep = "") {
    if (!isMobileViewport()) return
    if (keep !== "settings") settingsPanel?.classList.remove("active")
    if (keep !== "favorites") favoritesPanel?.classList.remove("active")
    if (keep !== "chatbot" && !document.body.classList.contains("hide-chatbot")) {
        setChatbotVisible(false)
    }
}
function getMapPadding() {
    if (isMobileViewport()) {
        const side = 12
        const top = 12
        const panelVisible = !!(infoPanel && infoPanel.classList.contains("active") && !infoPanel.classList.contains("collapsed"))
        const bottom = panelVisible ? 96 : 16
        return {
            paddingTopLeft: [side, top],
            paddingBottomRight: [side, bottom]
        }
    }
    const base = 20
    let left = base
    const rail = document.getElementById("controlRail")
    if (rail) {
        left += rail.getBoundingClientRect().width
    }
    if (infoPanel && infoPanel.classList.contains("active")) {
        left += infoPanel.getBoundingClientRect().width
    }
    return {
        paddingTopLeft: [left, base],
        paddingBottomRight: [base, base]
    }
}
function clearXaTransition() {
    isXaTransitioning = false
    xaTransitionUntil = 0
    if (xaMoveEndHandler) {
        map.off("moveend", xaMoveEndHandler)
        xaMoveEndHandler = null
    }
    if (xaTransitionTimer) {
        clearTimeout(xaTransitionTimer)
        xaTransitionTimer = null
    }
}
function scheduleXaTransitionClear() {
    if (!isXaTransitioning) return
    if (xaTransitionTimer) {
        clearTimeout(xaTransitionTimer)
    }
    const remaining = Math.max(0, xaTransitionUntil - Date.now())
    xaTransitionTimer = setTimeout(() => {
        clearXaTransition()
    }, remaining)
}
function startXaTransition() {
    const now = Date.now()
    xaTransitionUntil = Math.max(xaTransitionUntil, now + 1000)
    isXaTransitioning = true
    if (xaMoveEndHandler) {
        map.off("moveend", xaMoveEndHandler)
    }
    xaMoveEndHandler = () => {
        scheduleXaTransitionClear()
    }
    map.once("moveend", xaMoveEndHandler)
    scheduleXaTransitionClear()
}
function canSelectXa() {
    return !isXaTransitioning
}
function flyToLayer(layer) {
    if (!layer) return
    try {
        startXaTransition()
        map.stop()
        map.flyToBounds(layer.getBounds(), {
            ...getMapPadding(),
            duration: 0.8,
            easeLinearity: 0.25
        })
    }
    catch (e) {
        clearXaTransition()
    }
}
const CHATBOT_MIN_WIDTH = 240
const CHATBOT_MIN_HEIGHT = 280
let chatbotPinchActive = false
function isMobileViewport() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 900px)").matches)
}
function getChatbotLimits() {
    if (!chatbotPanel) return null
    const mainView = document.getElementById("main-view")
    if (!mainView) return null
    const isMobile = isMobileViewport()
    const parentRect = mainView.getBoundingClientRect()
    // Desktop: keep chatbot from overlapping left side panels.
    // Mobile: info/control panels are bottom sheets, so leftLimit must stay near 0.
    let leftLimit = isMobile ? 8 : 0
    if (!isMobile) {
        const controlRail = document.getElementById("controlRail")
        if (controlRail) {
            const railRect = controlRail.getBoundingClientRect()
            leftLimit = Math.max(leftLimit, railRect.right - parentRect.left)
        }
        if (infoPanel && infoPanel.classList.contains("active")) {
            const infoRect = infoPanel.getBoundingClientRect()
            leftLimit = Math.max(leftLimit, infoRect.right - parentRect.left)
        }
        leftLimit += 8
    }
    const maxWidth = Math.max(160, parentRect.width - leftLimit)
    let bottomLimit = 0
    if (isMobile) {
        const controlRailEl = document.getElementById("controlRail")
        if (controlRailEl) {
            const railRect = controlRailEl.getBoundingClientRect()
            bottomLimit = Math.max(0, parentRect.bottom - railRect.top + 8)
        }
    }
    const maxHeight = Math.max(200, parentRect.height - bottomLimit)
    const minWidthBase = isMobile ? 200 : CHATBOT_MIN_WIDTH
    const minHeightBase = isMobile ? 220 : CHATBOT_MIN_HEIGHT
    const minWidth = Math.min(minWidthBase, maxWidth)
    const minHeight = Math.min(minHeightBase, maxHeight)
    return { parentRect, leftLimit, bottomLimit, minWidth, minHeight, maxWidth, maxHeight }
}
function clampChatbotToBounds() {
    const limits = getChatbotLimits()
    if (!limits || !chatbotPanel) return
    const { parentRect, leftLimit, bottomLimit, minWidth, minHeight, maxWidth, maxHeight } = limits
    const rect = chatbotPanel.getBoundingClientRect()
    let width = rect.width
    let height = rect.height
    let left = rect.left - parentRect.left
    let top = rect.top - parentRect.top
    chatbotPanel.style.right = "auto"
    chatbotPanel.style.bottom = "auto"
    width = Math.min(Math.max(width, minWidth), maxWidth)
    height = Math.min(Math.max(height, minHeight), maxHeight)
    if (left < leftLimit){
        left = leftLimit
    }
    if (top < 0){
        top = 0
    }
    if (left + width > parentRect.width){
        left = parentRect.width - width
    }
    const maxBottom = parentRect.height - (bottomLimit || 0)
    if (top + height > maxBottom){
        top = maxBottom - height
    }
    left = Math.max(left, leftLimit)
    top = Math.max(top, 0)
    chatbotPanel.style.width = `${width}px`
    chatbotPanel.style.height = `${height}px`
    chatbotPanel.style.left = `${left}px`
    chatbotPanel.style.top = `${top}px`
}
function focusPlace(place) {
    if (selectedLayer) {
        selectedLayer.setStyle(styleNormal())
        selectedLayer = null
    }
    clearPlaceMarkers()
    clearXaIntroText()
    const marker = L.marker([place.lat, place.lng]).addTo(map)
    marker.bindPopup(`<b>${place.name}</b>`)
    marker.openPopup()
    placeMarkers.push(marker)
    currentPlace = place.name
    currentPlaceType = "place"
    if (place.area) {
        updateXaImageForName(place.area, place.area)
    }
    setPlaceInfo(place.name, place.desc)
    try {
        map.stop()
        map.flyTo([place.lat, place.lng], 15, {
            duration: 0.8,
            easeLinearity: 0.25
        })
    } catch (e) {}
}
function selectPlaceByName(name) {
    const place = places.find(p => normalizeText(p.name) === normalizeText(name))
    if (place) {
        focusPlace(place)
    }
}
function focusXaLayer(best) {
    if (!canSelectXa()) return
    if (selectedLayer && selectedLayer !== best.layer) {
        selectedLayer.setStyle(styleNormal())
    }
    selectedLayer = best.layer
    best.layer.setStyle(styleSelected())
    best.layer.bringToFront()
    currentPlace = best.name
    currentPlaceType = "xa"
    updateXaImageForName(best.name, best.folder)
    updateXaIntroForName(best.name, best.folder)
    setPlaceInfo(best.name, "Đơn vị hành chính được chọn trên bản đồ.")
    showPlacesInArea(best.name)
    flyToLayer(best.layer)
}
const searchInput = document.getElementById("searchInput")
const searchButton = document.getElementById("searchBtn")
searchButton.addEventListener("click", () => {
    const q = searchInput.value.trim()
    if (!q) return
    const nq = normalizeText(q)
    const exactPlace = places.find(p => normalizeText(p.name) === nq)
    if (exactPlace) {
        focusPlace(exactPlace)
        return
    }
    const placeResults = places.filter(p => normalizeText(p.name).includes(nq))
    if (placeResults.length > 0) {
        focusPlace(placeResults[0])
        return
    }
    let results = allXaLayers.filter(item => {
        return normalizeText(item.name).includes(nq)
    })
    if (results.length === 0) {
        alert("Không tìm thấy xã/phường hoặc địa điểm phù hợp")
        return
    }
    if (!canSelectXa()) return
    const best = results[0]
    if (selectedLayer && selectedLayer !== best.layer) {
        selectedLayer.setStyle(styleNormal())
    }
    selectedLayer = best.layer
    best.layer.setStyle(styleSelected())
    best.layer.bringToFront()
    currentPlace = best.name
    currentPlaceType = "xa"
    updateXaImageForName(best.name, best.folder)
    updateXaIntroForName(best.name, best.folder)
    setPlaceInfo(best.name, "Đơn vị hành chính được chọn trên bản đồ.")
    showPlacesInArea(best.name)
    flyToLayer(best.layer)
})
const suggestBox = document.getElementById("suggestBox")
searchInput.addEventListener("input", () => {
    const q = normalizeText(searchInput.value.trim())
    if (!q) {
        suggestBox.style.display = "none"
        return
    }
    const placeResults = places
        .filter(p => {
            const n = normalizeText(p.name)
            return n.includes(q) || q.includes(n)
        })
        .map(p => ({ type: "place", name: p.name }))
    const xaResults = allXaNames
        .filter(name => {
            const n = normalizeText(name)
            return n.includes(q) || q.includes(n)
        })
        .map(name => ({ type: "xa", name }))
    const results = [...placeResults, ...xaResults].slice(0, 8)
    if (results.length === 0) {
        suggestBox.style.display = "none"
        return
    }
    suggestBox.innerHTML = ""
    results.forEach(item => {
        const div = document.createElement("div")
        div.className = "suggest-item"
        div.textContent = item.type === "place"
            ? `Địa điểm: ${item.name}`
            : `Khu vực: ${item.name}`
        div.onclick = () => {
            searchInput.value = item.name
            suggestBox.style.display = "none"
            if (item.type === "place") {
                selectPlaceByName(item.name)
            }
            else {
                selectXaByName(item.name)
            }
        }
        suggestBox.appendChild(div)
    })
    suggestBox.style.display = "block"
})
const favBtn = document.querySelector(".fav-btn")
if (favBtn) {
    favBtn.addEventListener("click", () => {
        if (!currentPlace) {
            alert("Chưa chọn địa điểm")
            return
        }
        const type = currentPlaceType || getFavoriteTypeForName(currentPlace)
        if (!addFavorite(currentPlace, type)) {
            alert("Đã có trong yêu thích")
            return
        }
        alert("Đã thêm vào yêu thích")
    })
}
function styleNormal() {
    return {
        color: "#59606acb",
        weight: 1,
        fillColor: "#59606acb",
        fillOpacity: 0.15
    }
}
function styleHover() {
    return {
        color: "#ff8c00",
        weight: 3,
        fillColor: "#ff8c00",
        fillOpacity: 0.4
    }
}
function styleSelected() {
    return {
        color: "#00c8ff",
        weight: 4,
        fillColor: "#00c8ff",
        fillOpacity: 0.5
    }
}
function buildSourceButtonRow(results) {
    if (!Array.isArray(results) || results.length === 0) return null;

    const row = document.createElement("div");
    row.className = "chat-source-row attached-to-bot";

    const btn = document.createElement("button");
    btn.className = "chat-action-btn source-btn";
    btn.type = "button";
    btn.textContent = "Nguồn";
    btn.classList.add("source-btn");

    const panel = document.createElement("div");
    panel.className = "chat-sources-panel";
    panel.style.display = "none";

    panel.innerHTML = results.map((r, i) => {
        const title = (r.title || `Nguồn ${i + 1}`)
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
        const url = (r.url || "").replace(/"/g, "&quot;");

        return `
            <div class="chat-source-item">
                <a href="${url}" target="_blank" rel="noopener noreferrer">${i + 1}. ${title}</a>
            </div>
        `;
    }).join("");

    btn.addEventListener("click", () => {
        const isOpen = panel.style.display === "block";
        panel.style.display = isOpen ? "none" : "block";
        btn.textContent = isOpen ? "Nguồn" : "Ẩn nguồn";
    });

    row.appendChild(btn);
    row.appendChild(panel);
    return row;
}
function appendBotActions(anchorMessage, originalQuery) {
    if (!anchorMessage || !originalQuery) return;

    const chatLog = document.getElementById("chatLog");
    if (!chatLog) return;

    const actionWrap = document.createElement("div");
    actionWrap.className = "chat-actions bot-actions-row";

    const retryBtn = document.createElement("button");
    retryBtn.className = "chat-action-btn retry-btn";
    retryBtn.type = "button";
    retryBtn.textContent = "Retry";

    retryBtn.addEventListener("click", async () => {
        if (isBotTyping) return;
        await sendChat(originalQuery);
    });

    const webBtn = document.createElement("button");
    webBtn.className = "chat-action-btn";
    webBtn.type = "button";
    webBtn.textContent = "Tìm kiếm mạng";

    webBtn.addEventListener("click", async () => {
        if (webSearchEnabled) {
            showWebSearchNotice();
        } else {
            hideWebSearchNotice();
        }

        webBtn.disabled = true;
        webBtn.textContent = "Đang tìm...";

        const searchingDiv = document.createElement("div");
        searchingDiv.className = "chat-message bot typing";
        searchingDiv.textContent = "Đang tìm trên mạng";
        chatLog.appendChild(searchingDiv);
        chatLog.scrollTop = chatLog.scrollHeight;

        try {
            const res = await fetch("/web-search", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ query: originalQuery })
            });

            const data = await res.json();
            searchingDiv.classList.remove("typing");

            if (!res.ok || !data.ok) {
                searchingDiv.textContent = data.error || "Không tìm được thông tin từ web.";
                return;
            }

            searchingDiv.innerHTML = "";

            const answerText = document.createElement("div");
            answerText.className = "chat-answer-text";
            answerText.textContent = data.answer || "Không có phản hồi.";
            searchingDiv.appendChild(answerText);

            if (Array.isArray(data.results) && data.results.length > 0) {
                const sourceRow = buildSourceButtonRow(data.results);
                if (sourceRow) {
                    sourceRow.classList.add("attached-to-bot");
                    searchingDiv.after(sourceRow);
                }
            }

            chatLog.scrollTop = chatLog.scrollHeight;
        } catch (e) {
            console.error("[WEB SEARCH] failed:", e);
            searchingDiv.classList.remove("typing");
            searchingDiv.textContent = "Lỗi khi tìm kiếm mạng.";
        } finally {
            webBtn.disabled = false;
            webBtn.textContent = "Tìm kiếm mạng";
        }
    });

    actionWrap.appendChild(retryBtn);
    actionWrap.appendChild(webBtn);

    if (anchorMessage.parentNode === chatLog) {
        if (anchorMessage.nextSibling) {
            chatLog.insertBefore(actionWrap, anchorMessage.nextSibling);
        } else {
            chatLog.appendChild(actionWrap);
        }
    } else {
        chatLog.appendChild(actionWrap);
    }

    chatLog.scrollTop = chatLog.scrollHeight;
}
const webSearchNotice = document.getElementById("webSearchNotice")
const webSearchNoticeClose = document.getElementById("webSearchNoticeClose")
let webSearchNoticeTimer = null
function showWebSearchNotice() {
    if (!webSearchNotice) return
    if (webSearchNoticeTimer) {
        clearTimeout(webSearchNoticeTimer)
        webSearchNoticeTimer = null
    }
    webSearchNotice.classList.add("active")
    webSearchNotice.setAttribute("aria-hidden", "false")
    webSearchNoticeTimer = setTimeout(() => {
        hideWebSearchNotice()
    }, 10000)
}
function hideWebSearchNotice() {
    if (!webSearchNotice) return
    if (webSearchNoticeTimer) {
        clearTimeout(webSearchNoticeTimer)
        webSearchNoticeTimer = null
    }
    webSearchNotice.classList.remove("active")
    webSearchNotice.setAttribute("aria-hidden", "true")
}
webSearchNoticeClose?.addEventListener("click", (e) => {
    e.stopPropagation()
    hideWebSearchNotice()
})
function setSendButtonState(isStreaming) {
    const sendBtn = document.getElementById("sendBtn");
    if (!sendBtn) return;

    if (isStreaming) {
        sendBtn.textContent = "🟥";
        sendBtn.classList.add("stop");
        sendBtn.title = "Dừng trả lời";
    } else {
        sendBtn.textContent = "↑";
        sendBtn.classList.remove("stop");
        sendBtn.title = "Gửi tin nhắn";
    }
}

async function handleSendButton() {
    if (isBotTyping) {
        stopChatStream("user pressed stop");

        if (currentJobId) {
            try {
                await fetch(`/cancel/${currentJobId}`, { method: "POST" });
            } catch (e) {
                console.warn("[CHAT] cancel API failed:", e);
            }
        }

        if (activeBotMessage) {
            activeBotMessage.remove();
            activeBotMessage = null;
        }

        isBotTyping = false;
        setSendButtonState(false);
        currentJobId = null;
        return;
    }

    sendChat();
}
async function sendChat() {
    const input = document.getElementById("chatInput");
    const chatLog = document.getElementById("chatLog");
    const override = typeof arguments[0] === "string" ? arguments[0] : null;
    const text = (override ?? input.value).trim();
    if (webSearchEnabled) {
    if (!text) return;

    if (!override) input.value = "";
        clearChatDraft();

        const userDiv = document.createElement("div");
        userDiv.className = "chat-message user";
        userDiv.textContent = text;
        chatLog.appendChild(userDiv);
        chatLog.scrollTop = chatLog.scrollHeight;

        const loading = document.createElement("div");
        activeBotMessage = loading;
        loading.className = "chat-message bot typing";
        loading.textContent = "Đang tìm trên mạng";
        chatLog.appendChild(loading);
        chatLog.scrollTop = chatLog.scrollHeight;

        isBotTyping = true;
        setSendButtonState(true);

        const webAbortCtrl = new AbortController();
        chatAbortCtrl = webAbortCtrl;

        try {
            const res = await fetch("/web-search", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ query: text }),
                signal: webAbortCtrl.signal
            });

            const data = await res.json();
            loading.classList.remove("typing");

            if (!res.ok || !data.ok) {
                loading.textContent = data.error || "Không tìm được.";
                return;
            }

            loading.innerHTML = "";

            const answerText = document.createElement("div");
            answerText.className = "chat-answer-text";
            answerText.textContent = data.answer || "";
            loading.appendChild(answerText);

            if (data.results?.length) {
                const sourceRow = buildSourceButtonRow(data.results);
                if (sourceRow) {
                    sourceRow.classList.add("attached-to-bot");
                    loading.after(sourceRow);
                }
            }
            appendBotActions(loading, text.trim());
            chatLog.scrollTop = chatLog.scrollHeight;
        } catch (e) {
            loading.classList.remove("typing");
            if (e?.name === "AbortError") {
                loading.remove();
            } else {
                loading.textContent = "Lỗi tìm kiếm mạng.";
            }
        } finally {
            chatAbortCtrl = null;
            chatReader = null;
            isBotTyping = false;
            setSendButtonState(false);
        }

        return;
    }
    if (!text) return;
    if (typeof isBotTyping !== "undefined" && isBotTyping) {
        try { if (chatReader) { await chatReader.cancel(); } } catch (e) {}
        try { if (chatAbortCtrl) { chatAbortCtrl.abort(); } } catch (e) {}
        chatReader = null;
        chatAbortCtrl = null;
        isBotTyping = false;
    }
    if (!override) input.value = "";
    clearChatDraft(); // ✅ gửi xong thì không giữ draft cũ nữa
    const userDiv = document.createElement("div");
    userDiv.className = "chat-message user";
    userDiv.textContent = text;
    chatLog.appendChild(userDiv);
    chatLog.scrollTop = chatLog.scrollHeight;
    const typingDiv = document.createElement("div");
    activeBotMessage = typingDiv;
    typingDiv.className = "chat-message bot typing";
    typingDiv.textContent = "Chatbot đang suy nghĩ";
    chatLog.appendChild(typingDiv);
    chatLog.scrollTop = chatLog.scrollHeight;
    isBotTyping = true;
    setSendButtonState(true);
    const cursor = "|";
    let cursorTimer = null;
    chatAbortCtrl = new AbortController();
    try {
        chatAbortCtrl = new AbortController();

        const res = await fetch("/chat", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "text/plain",
                "Cache-Control": "no-cache"
            },
            body: JSON.stringify({
                message: text,
                selected_place: currentPlace || null,
                selected_place_type: currentPlaceType || null
            }),
            signal: chatAbortCtrl.signal
        });
        currentJobId = res.headers.get("x-job-id");
        const contentType = (res.headers.get("content-type") || "").toLowerCase();
        typingDiv.textContent = "";
        typingDiv.classList.remove("typing");
        if (contentType.includes("application/json")) {
            const data = await res.json();
            typingDiv.textContent = data.reply || data.error || "Không có phản hồi.";
            return;
        }
        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            console.error("[CHAT] HTTP error:", res.status, errText);
            typingDiv.textContent = `Lỗi server (${res.status}).`;
            return;
        }
        if (!res.body) {
            typingDiv.textContent = "Lỗi kết nối server.";
            return;
        }
        chatReader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let cursorOn = false;
        cursorTimer = setInterval(() => {
            cursorOn = !cursorOn;
            if (cursorOn) {
                if (!typingDiv.textContent.endsWith(cursor)) typingDiv.textContent += cursor;
            } else {
                if (typingDiv.textContent.endsWith(cursor)) {
                    typingDiv.textContent = typingDiv.textContent.slice(0, -cursor.length);
                }
            }
        }, 350);
        while (true) {
            const { done, value } = await chatReader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            if (chunk) {
                if (typingDiv.textContent.endsWith(cursor)) {
                    typingDiv.textContent = typingDiv.textContent.slice(0, -cursor.length);
                }
                typingDiv.textContent += chunk;
                chatLog.scrollTop = chatLog.scrollHeight;
            }
        }
    }
    catch (e) {
        console.error("[CHAT] fetch failed:", e);
        if (e?.name === "AbortError") {
            loading.remove();
        } else {
            typingDiv.textContent = "Lỗi kết nối server.";
        }
    }
    finally {
        if (cursorTimer) clearInterval(cursorTimer);
        if (typingDiv.textContent.endsWith(cursor)) {
            typingDiv.textContent = typingDiv.textContent.slice(0, -cursor.length);
        }
        typingDiv.classList.remove("typing");
        if (typingDiv.textContent && text) {
            appendBotActions(typingDiv, text.trim());
        }
        chatReader = null;
        chatAbortCtrl = null;
        isBotTyping = false;
        setSendButtonState(false);
        activeBotMessage = null;
        currentJobId = null;
    }
}
function normalizeText(str) {
    return str
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/_/g, " ")
}
function getXaFolderFromName(name) {
    if (!name) return ""
    const key = normalizeXaFolderKey(name)
    return xaFolderLookup.get(key) || ""
}
function buildXaFolderCandidates(name, folderHint) {
    const candidates = []
    const addCandidate = (value) => {
        if (!value) return
        const trimmed = value.trim()
        if (!trimmed) return
        if (!candidates.includes(trimmed)) {
            candidates.push(trimmed)
        }
    }
    addCandidate(folderHint)
    if (name) {
        addCandidate(getXaFolderFromName(name))
        const normalized = normalizeText(name).trim()
        if (normalized) {
            addCandidate(normalized.replace(/\s+/g, "_"))
        }
    }
    return candidates
}
function setXaImageUrl(url) {
    if (!infoImage) return
    if (!url) {
        clearXaImageUrl()
        return
    }
    const next = `url("${url}")`
    const current = (infoImage.style.getPropertyValue("--intro-image-url") || "").trim()
    const canSlide = current && current !== "none" && current !== next
    if (xaImageSlideTimer) {
        clearTimeout(xaImageSlideTimer)
        xaImageSlideTimer = null
    }
    infoImage.classList.remove("sliding")
    if (canSlide) {
        const slideDir = xaImageSlideDirection >= 0 ? 1 : -1
        infoImage.style.setProperty("--prev-intro-image-url", current)
        infoImage.style.setProperty("--next-intro-image-url", next)
        infoImage.style.setProperty("--slide-dir", String(slideDir))
        // During slide, render only the moving pair layers (old/new) so both move together.
        infoImage.style.setProperty("--intro-image-url", "none")
        infoImage.classList.add("has-photo")
        void infoImage.offsetWidth
        infoImage.classList.add("sliding")
        xaImageSlideTimer = setTimeout(() => {
            infoImage.style.setProperty("--intro-image-url", next)
            infoImage.style.setProperty("--prev-intro-image-url", "none")
            infoImage.style.setProperty("--next-intro-image-url", "none")
            infoImage.classList.remove("sliding")
            xaImageSlideTimer = null
        }, 520)
        return
    }
    infoImage.style.setProperty("--intro-image-url", next)
    infoImage.style.setProperty("--prev-intro-image-url", "none")
    infoImage.style.setProperty("--next-intro-image-url", "none")
    infoImage.classList.add("has-photo")
}
function renderXaImageCursor() {
    if (!infoImage) return
    if (xaImageUrls.length === 0) {
        if (xaImageSlideTimer) {
            clearTimeout(xaImageSlideTimer)
            xaImageSlideTimer = null
        }
        infoImage.style.setProperty("--intro-image-url", "none")
        infoImage.style.setProperty("--prev-intro-image-url", "none")
        infoImage.style.setProperty("--next-intro-image-url", "none")
        infoImage.classList.remove("has-photo")
        infoImage.classList.remove("has-multi-photo")
        infoImage.classList.remove("sliding")
        if (imgIndex) imgIndex.textContent = "0/0"
        if (imgPrevBtn) imgPrevBtn.disabled = true
        if (imgNextBtn) imgNextBtn.disabled = true
        return
    }
    if (xaImageCursor < 0 || xaImageCursor >= xaImageUrls.length) {
        xaImageCursor = 0
    }
    setXaImageUrl(xaImageUrls[xaImageCursor])
    const hasMultiPhoto = xaImageUrls.length > 1
    infoImage.classList.toggle("has-multi-photo", hasMultiPhoto)
    if (imgIndex) imgIndex.textContent = `${xaImageCursor + 1}/${xaImageUrls.length}`
    if (imgPrevBtn) imgPrevBtn.disabled = !hasMultiPhoto
    if (imgNextBtn) imgNextBtn.disabled = !hasMultiPhoto
}
function setXaImageUrls(urls) {
    xaImageUrls = Array.isArray(urls) ? urls.filter(Boolean) : []
    xaImageCursor = 0
    xaImageSlideDirection = 1
    renderXaImageCursor()
}
function stepXaImage(direction) {
    if (xaImageUrls.length < 2) return
    xaImageSlideDirection = direction >= 0 ? 1 : -1
    xaImageCursor = (xaImageCursor + direction + xaImageUrls.length) % xaImageUrls.length
    renderXaImageCursor()
}
function clearXaImageUrl() {
    xaImageUrls = []
    xaImageCursor = 0
    renderXaImageCursor()
}
function setXaIntroText(text) {
    if (!infoIntroText) return
    const html = formatIntroText(text)
    if (html) {
        infoIntroText.innerHTML = html
    } else {
        infoIntroText.textContent = ""
    }
}
function clearXaIntroText() {
    if (!infoIntroText) return
    const fallback = defaultIntroText || "Chua co gioi thieu."
    const html = formatIntroText(fallback)
    if (html) {
        infoIntroText.innerHTML = html
    } else {
        infoIntroText.textContent = fallback
    }
}
async function updateXaImageForName(name, folderHint) {
    if (!infoImage) return
    const requestId = ++xaImageRequestId
    const candidates = buildXaFolderCandidates(name, folderHint)
    if (candidates.length === 0) {
        clearXaImageUrl()
        return
    }
    for (const folder of candidates) {
        try {
            const res = await fetch(`/xa-images/${encodeURIComponent(folder)}`)
            if (!res.ok) continue
            const files = await res.json()
            if (requestId !== xaImageRequestId) return
            if (Array.isArray(files) && files.length > 0) {
                const urls = files
                    .filter(filename => typeof filename === "string" && filename.trim())
                    .map(filename => `/static/images/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`)
                setXaImageUrls(urls)
                return
            }
        } catch (e) {
            if (requestId !== xaImageRequestId) return
        }
    }
    if (requestId === xaImageRequestId) {
        clearXaImageUrl()
    }
}
imgPrevBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    stepXaImage(-1)
})
imgNextBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    stepXaImage(1)
})
async function updateXaIntroForName(name, folderHint) {
    if (!infoIntroText) return
    const requestId = ++xaIntroRequestId
    const candidates = buildXaFolderCandidates(name, folderHint)
    if (candidates.length === 0) {
        clearXaIntroText()
        return
    }
    for (const folder of candidates) {
        try {
            const res = await fetch(`/static/xa_intro/${encodeURIComponent(folder)}.txt`)
            if (!res.ok) continue
            const text = await res.text()
            if (requestId !== xaIntroRequestId) return
            const cleaned = (text || "").trim()
            if (cleaned) {
                setXaIntroText(cleaned)
                return
            }
        } catch (e) {
            if (requestId !== xaIntroRequestId) return
        }
    }
    if (requestId === xaIntroRequestId) {
        clearXaIntroText()
    }
}
function selectXaByName(name) {
    if (!canSelectXa()) return
    const normalized = normalizeText(name)
    const match = allXaLayers.find(item => normalizeText(item.name) === normalized)
    if (match) {
        focusXaLayer(match)
        return
    }
    xaLayerGroup.eachLayer(layer => {
        layer.eachLayer?.(l => {
            const lname =
                l.feature?.properties?.name ||
                l.feature?.properties?.NAME ||
                ""
            if (normalizeText(lname) === normalized) {
                if (selectedLayer && selectedLayer !== l) {
                    selectedLayer.setStyle(styleNormal())
                }
                selectedLayer = l
                l.setStyle(styleSelected())
                l.bringToFront()
                currentPlace = lname
                currentPlaceType = "xa"
                updateXaImageForName(lname)
                updateXaIntroForName(lname)
                setPlaceInfo(lname, "Đơn vị hành chính được chọn trên bản đồ.")
                showPlacesInArea(lname)
                flyToLayer(l)
            }
        })
    })
}
const controlRail = document.getElementById("controlRail");
const settingsBtn = document.getElementById("settingsBtn");
const settingsPanel = document.getElementById("settingsPanel");
const favoritesBtn = document.getElementById("favoritesBtn");
const favoritesPanel = document.getElementById("favoritesPanel");
const favoritesPlaces = document.getElementById("favoritesPlaces");
const favoritesXa = document.getElementById("favoritesXa");
const favoritesEmpty = document.getElementById("favoritesEmpty");
const favoritesClose = document.getElementById("favoritesClose");
const favoritesClear = document.getElementById("favoritesClear");
const toggleChatbotBtn = document.getElementById("toggleChatbot");
const chatbotRailBtn = document.getElementById("chatbotRailBtn");
const chatbotCloseBtn = document.getElementById("chatbotClose");
const toggleHoverBtn = document.getElementById("toggleHover");
const chatbotPanel = document.getElementById("chatbotPanel");
const chatbotHeader = document.getElementById("chatbotHeader");
const askChatbotBtn = document.getElementById("askChatbotBtn");
const FAVORITES_STORAGE_KEY = "favorites";

function getFavoriteTypeForName(name) {
    const isPlace = places.some(p => normalizeText(p.name) === normalizeText(name))
    return isPlace ? "place" : "xa"
}
function favoriteKey(item) {
    return `${item.type}:${normalizeText(item.name)}`
}
function saveFavorites() {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites))
}
function loadFavorites() {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY)
    if (!raw) return

    try {
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return

        const seen = new Set()
        favorites = parsed
            .map(item => {
                if (typeof item === "string") {
                    return {
                        name: item,
                        type: getFavoriteTypeForName(item)
                    }
                }
                if (item && typeof item.name === "string") {
                    return {
                        name: item.name,
                        type: item.type === "place" ? "place" : "xa"
                    }
                }
                return null
            })
            .filter(Boolean)
            .filter(item => {
                const key = favoriteKey(item)
                if (seen.has(key)) return false
                seen.add(key)
                return true
            })
    } catch (e) {}
}
function addFavorite(name, type) {
    if (!name) return false
    const cleanType = type === "place" ? "place" : "xa"
    const item = { name, type: cleanType }
    const key = favoriteKey(item)
    if (favorites.some(f => favoriteKey(f) === key)) {
        return false
    }
    favorites.push(item)
    saveFavorites()
    renderFavorites()
    return true
}
function removeFavoriteByKey(key) {
    favorites = favorites.filter(item => favoriteKey(item) !== key)
    saveFavorites()
    renderFavorites()
}
function buildFavoriteItem(item) {
    const row = document.createElement("div")
    row.className = "favorite-item"
    const nameSpan = document.createElement("span")
    nameSpan.className = "favorite-name"
    nameSpan.textContent = item.name
    const typeSpan = document.createElement("span")
    typeSpan.className = "favorite-type"
    typeSpan.textContent = item.type === "place" ? "Địa điểm" : "Xã/Phường"
    const removeBtn = document.createElement("button")
    removeBtn.className = "favorite-remove"
    removeBtn.type = "button"
    removeBtn.title = "Xóa"
    removeBtn.textContent = "×"
    removeBtn.addEventListener("click", (e) => {
        e.stopPropagation()
        removeFavoriteByKey(favoriteKey(item))
    })
    row.appendChild(nameSpan)
    row.appendChild(typeSpan)
    row.appendChild(removeBtn)
    row.addEventListener("click", () => {
        favoritesPanel?.classList.remove("active")
        if (item.type === "place") {
            const place = places.find(p => normalizeText(p.name) === normalizeText(item.name))
            if (place) {
                focusPlace(place)
                return
            }
        }
        selectXaByName(item.name)
    })
    return row
}
function renderFavoriteSection(listEl, items, emptyText) {
    if (!listEl) return
    listEl.innerHTML = ""
    if (items.length === 0) {
        const empty = document.createElement("div")
        empty.className = "favorites-section-empty"
        empty.textContent = emptyText
        listEl.appendChild(empty)
        return
    }
    items.forEach(item => {
        listEl.appendChild(buildFavoriteItem(item))
    })
}
function renderFavorites() {
    if (!favoritesPlaces || !favoritesXa || !favoritesEmpty) return
    const placeSection = favoritesPlaces.closest(".favorites-section")
    const xaSection = favoritesXa.closest(".favorites-section")
    if (favoritesClear) {
        favoritesClear.disabled = favorites.length === 0
    }
    if (favorites.length === 0) {
        favoritesEmpty.style.display = "block"
        favoritesPlaces.innerHTML = ""
        favoritesXa.innerHTML = ""
        if (placeSection) placeSection.style.display = "none"
        if (xaSection) xaSection.style.display = "none"
        return
    }
    favoritesEmpty.style.display = "none"
    if (placeSection) placeSection.style.display = "block"
    if (xaSection) xaSection.style.display = "block"
    const placeItems = favorites.filter(item => item.type === "place")
    const xaItems = favorites.filter(item => item.type === "xa")
    renderFavoriteSection(favoritesPlaces, placeItems, "Chưa có địa điểm.")
    renderFavoriteSection(favoritesXa, xaItems, "Chưa có xã/phường.")
}
function initChatbotDrag() {
    if (!chatbotPanel || !chatbotHeader) return
    if (isMobileViewport()) return
    const mainView = document.getElementById("main-view")
    if (!mainView) return
    let dragging = false
    let offsetX = 0
    let offsetY = 0
    let activePointerId = null

    const startDragAt = (clientX, clientY) => {
        dragging = true
        const parentRect = mainView.getBoundingClientRect()
        const rect = chatbotPanel.getBoundingClientRect()
        offsetX = clientX - rect.left
        offsetY = clientY - rect.top
        chatbotPanel.style.right = "auto"
        chatbotPanel.style.bottom = "auto"
        chatbotPanel.style.left = `${rect.left - parentRect.left}px`
        chatbotPanel.style.top = `${rect.top - parentRect.top}px`
    }

    const moveDragTo = (clientX, clientY) => {
        if (!dragging || !mainView) return
        const limits = getChatbotLimits()
        if (!limits) return
        const { parentRect, bottomLimit } = limits
        const panelRect = chatbotPanel.getBoundingClientRect()
        let left = clientX - offsetX - parentRect.left
        let top = clientY - offsetY - parentRect.top
        const maxLeft = Math.max(0, parentRect.width - panelRect.width)
        const maxBottom = parentRect.height - (bottomLimit || 0)
        const maxTop = Math.max(0, maxBottom - panelRect.height)
        left = Math.min(Math.max(0, left), maxLeft)
        top = Math.min(Math.max(0, top), maxTop)
        chatbotPanel.style.left = `${left}px`
        chatbotPanel.style.top = `${top}px`
        clampChatbotToBounds()
    }

    const endDrag = () => {
        dragging = false
        activePointerId = null
    }

    if (window.PointerEvent) {
        const onPointerMove = (e) => {
            if (!dragging || e.pointerId !== activePointerId) return
            if (chatbotPinchActive) {
                endDrag()
                return
            }
            moveDragTo(e.clientX, e.clientY)
        }
        const onPointerUp = (e) => {
            if (activePointerId !== null && e.pointerId !== activePointerId) return
            window.removeEventListener("pointermove", onPointerMove)
            window.removeEventListener("pointerup", onPointerUp)
            window.removeEventListener("pointercancel", onPointerUp)
            endDrag()
        }
        chatbotHeader.addEventListener("pointerdown", (e) => {
            if (e.pointerType === "touch" && !e.isPrimary) return
            if (e.button !== undefined && e.button !== 0) return
            if (chatbotPinchActive) return
            e.preventDefault()
            activePointerId = e.pointerId
            startDragAt(e.clientX, e.clientY)
            window.addEventListener("pointermove", onPointerMove)
            window.addEventListener("pointerup", onPointerUp)
            window.addEventListener("pointercancel", onPointerUp)
        })
        return
    }

    chatbotHeader.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return
        startDragAt(e.clientX, e.clientY)
        const onMove = (ev) => moveDragTo(ev.clientX, ev.clientY)
        const onUp = () => {
            document.removeEventListener("mousemove", onMove)
            document.removeEventListener("mouseup", onUp)
            endDrag()
        }
        document.addEventListener("mousemove", onMove)
        document.addEventListener("mouseup", onUp)
    })

    chatbotHeader.addEventListener("touchstart", (e) => {
        if (!e.touches || e.touches.length !== 1) return
        e.preventDefault()
        const t = e.touches[0]
        startDragAt(t.clientX, t.clientY)
        const onMove = (ev) => {
            if (!ev.touches || ev.touches.length !== 1) return
            const tt = ev.touches[0]
            moveDragTo(tt.clientX, tt.clientY)
        }
        const onEnd = () => {
            document.removeEventListener("touchmove", onMove)
            document.removeEventListener("touchend", onEnd)
            document.removeEventListener("touchcancel", onEnd)
            endDrag()
        }
        document.addEventListener("touchmove", onMove, { passive: false })
        document.addEventListener("touchend", onEnd)
        document.addEventListener("touchcancel", onEnd)
    }, { passive: false })
}

function initChatbotResize() {
    if (!chatbotPanel) return
    if (isMobileViewport()) return
    const mainView = document.getElementById("main-view")
    if (!mainView) return
    const handles = chatbotPanel.querySelectorAll(".resize-handle")
    handles.forEach(handle => {
        const startResize = (clientX, clientY) => {
            const dir = handle.dataset.dir || ""
            const parentRect = mainView.getBoundingClientRect()
            const rect = chatbotPanel.getBoundingClientRect()
            let startLeft = rect.left - parentRect.left
            let startTop = rect.top - parentRect.top
            let startWidth = rect.width
            let startHeight = rect.height
            chatbotPanel.style.right = "auto"
            chatbotPanel.style.bottom = "auto"
            chatbotPanel.style.left = `${startLeft}px`
            chatbotPanel.style.top = `${startTop}px`

            const onMove = (mx, my) => {
                const limits = getChatbotLimits()
                if (!limits) return
                const { parentRect, bottomLimit, minWidth, minHeight } = limits
                const dx = mx - clientX
                const dy = my - clientY
                let newLeft = startLeft
                let newTop = startTop
                let newWidth = startWidth
                let newHeight = startHeight
                if (dir.includes("e")) {
                    newWidth = startWidth + dx
                }
                if (dir.includes("s")) {
                    newHeight = startHeight + dy
                }
                if (dir.includes("w")) {
                    newWidth = startWidth - dx
                    newLeft = startLeft + dx
                }
                if (dir.includes("n")) {
                    newHeight = startHeight - dy
                    newTop = startTop + dy
                }
                if (newWidth < minWidth) {
                    if (dir.includes("w")) {
                        newLeft -= (minWidth - newWidth)
                    }
                    newWidth = minWidth
                }
                if (newHeight < minHeight) {
                    if (dir.includes("n")) {
                        newTop -= (minHeight - newHeight)
                    }
                    newHeight = minHeight
                }
                if (newLeft < 0) {
                    if (dir.includes("w")) {
                        newWidth += newLeft
                    }
                    newLeft = 0
                }
                if (newTop < 0) {
                    if (dir.includes("n")) {
                        newHeight += newTop
                    }
                    newTop = 0
                }
                if (newLeft + newWidth > parentRect.width) {
                    newWidth = parentRect.width - newLeft
                }
                const maxBottom = parentRect.height - (bottomLimit || 0)
                if (newTop + newHeight > maxBottom) {
                    newHeight = maxBottom - newTop
                }
                chatbotPanel.style.width = `${newWidth}px`
                chatbotPanel.style.height = `${newHeight}px`
                chatbotPanel.style.left = `${newLeft}px`
                chatbotPanel.style.top = `${newTop}px`
                clampChatbotToBounds()
            }

            return onMove
        }

        if (window.PointerEvent) {
            let activePointerId = null
            const onPointerMove = (e) => {
                if (activePointerId !== e.pointerId) return
                moveHandler(e.clientX, e.clientY)
            }
            const onPointerUp = (e) => {
                if (activePointerId !== e.pointerId) return
                window.removeEventListener("pointermove", onPointerMove)
                window.removeEventListener("pointerup", onPointerUp)
                window.removeEventListener("pointercancel", onPointerUp)
                activePointerId = null
            }
            let moveHandler = null
            handle.addEventListener("pointerdown", (e) => {
                e.preventDefault()
                e.stopPropagation()
                activePointerId = e.pointerId
                moveHandler = startResize(e.clientX, e.clientY)
                window.addEventListener("pointermove", onPointerMove)
                window.addEventListener("pointerup", onPointerUp)
                window.addEventListener("pointercancel", onPointerUp)
            })
            return
        }

        handle.addEventListener("mousedown", (e) => {
            e.preventDefault()
            e.stopPropagation()
            const moveHandler = startResize(e.clientX, e.clientY)
            const onMove = (ev) => moveHandler(ev.clientX, ev.clientY)
            const onUp = () => {
                document.removeEventListener("mousemove", onMove)
                document.removeEventListener("mouseup", onUp)
            }
            document.addEventListener("mousemove", onMove)
            document.addEventListener("mouseup", onUp)
        })

        handle.addEventListener("touchstart", (e) => {
            if (!e.touches || e.touches.length !== 1) return
            e.preventDefault()
            e.stopPropagation()
            const t = e.touches[0]
            const moveHandler = startResize(t.clientX, t.clientY)
            const onMove = (ev) => {
                if (!ev.touches || ev.touches.length !== 1) return
                const tt = ev.touches[0]
                moveHandler(tt.clientX, tt.clientY)
            }
            const onEnd = () => {
                document.removeEventListener("touchmove", onMove)
                document.removeEventListener("touchend", onEnd)
                document.removeEventListener("touchcancel", onEnd)
            }
            document.addEventListener("touchmove", onMove, { passive: false })
            document.addEventListener("touchend", onEnd)
            document.addEventListener("touchcancel", onEnd)
        }, { passive: false })
    })
}


function initChatbotPinch() {
    if (!chatbotPanel) return
    const mainView = document.getElementById("main-view")
    if (!mainView) return
    if (!window.PointerEvent) return
    if (isMobileViewport()) return

    const pointers = new Map()
    let startDistance = 0
    let startWidth = 0
    let startHeight = 0
    let startCenterX = 0
    let startCenterY = 0

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

    const beginPinch = () => {
        const pts = Array.from(pointers.values())
        if (pts.length < 2) return
        const parentRect = mainView.getBoundingClientRect()
        const rect = chatbotPanel.getBoundingClientRect()
        startDistance = dist(pts[0], pts[1]) || 1
        startWidth = rect.width
        startHeight = rect.height
        const left = rect.left - parentRect.left
        const top = rect.top - parentRect.top
        startCenterX = left + rect.width / 2
        startCenterY = top + rect.height / 2
        chatbotPinchActive = true
    }

    const updatePinch = () => {
        if (!chatbotPinchActive || pointers.size < 2) return
        const pts = Array.from(pointers.values())
        const distance = dist(pts[0], pts[1])
        if (!startDistance) return
        const scale = distance / startDistance
        const limits = getChatbotLimits()
        if (!limits) return
        const { parentRect, minWidth, minHeight, maxWidth, maxHeight, leftLimit } = limits
        let newWidth = Math.min(Math.max(startWidth * scale, minWidth), maxWidth)
        let newHeight = Math.min(Math.max(startHeight * scale, minHeight), maxHeight)
        let newLeft = startCenterX - newWidth / 2
        let newTop = startCenterY - newHeight / 2

        const minLeft = typeof leftLimit === "number" ? leftLimit : 0
        if (newLeft < minLeft) newLeft = minLeft
        if (newTop < 0) newTop = 0
        if (newLeft + newWidth > parentRect.width) {
            newLeft = parentRect.width - newWidth
        }
        if (newTop + newHeight > parentRect.height) {
            newTop = parentRect.height - newHeight
        }

        chatbotPanel.style.right = "auto"
        chatbotPanel.style.bottom = "auto"
        chatbotPanel.style.left = `${newLeft}px`
        chatbotPanel.style.top = `${newTop}px`
        chatbotPanel.style.width = `${newWidth}px`
        chatbotPanel.style.height = `${newHeight}px`
    }

    const endPinch = () => {
        chatbotPinchActive = false
        startDistance = 0
    }

    const onPointerDown = (e) => {
        if (e.pointerType !== "touch") return
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointers.size === 2) {
            beginPinch()
        }
    }

    const onPointerMove = (e) => {
        if (!pointers.has(e.pointerId)) return
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointers.size >= 2) {
            updatePinch()
        }
    }

    const onPointerUp = (e) => {
        if (pointers.has(e.pointerId)) {
            pointers.delete(e.pointerId)
        }
        if (pointers.size < 2 && chatbotPinchActive) {
            endPinch()
        }
    }

    chatbotPanel.addEventListener("pointerdown", onPointerDown)
    chatbotPanel.addEventListener("pointermove", onPointerMove)
    chatbotPanel.addEventListener("pointerup", onPointerUp)
    chatbotPanel.addEventListener("pointercancel", onPointerUp)
}

settingsBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    const willOpen = !(settingsPanel?.classList.contains("active"))
    if (willOpen) {
        closeUtilityPanelsForMobile("settings")
    }
    settingsPanel?.classList.toggle("active")
    favoritesPanel?.classList.remove("active")
})
favoritesBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    const willOpen = !(favoritesPanel?.classList.contains("active"))
    if (willOpen) {
        closeUtilityPanelsForMobile("favorites")
    }
    favoritesPanel?.classList.toggle("active")
    settingsPanel?.classList.remove("active")
    renderFavorites()
})
favoritesClose?.addEventListener("click", (e) => {
    e.stopPropagation()
    favoritesPanel?.classList.remove("active")
})
favoritesClear?.addEventListener("click", (e) => {
    e.stopPropagation()
    if (favorites.length === 0) return
    if (!confirm("Xóa tất cả mục yêu thích?")) return
    favorites = []
    saveFavorites()
    renderFavorites()
})
settingsPanel?.addEventListener("click", (e) => {
    e.stopPropagation()
})
favoritesPanel?.addEventListener("click", (e) => {
    e.stopPropagation()
})
document.addEventListener("click", (e) => {
    if (controlRail && !controlRail.contains(e.target)) {
        settingsPanel?.classList.remove("active")
        favoritesPanel?.classList.remove("active")
    }
})
infoToggle?.addEventListener("click", (e) => {
    e.stopPropagation()
    setInfoCollapsed(!infoPanel?.classList.contains("collapsed"))
})
infoClose?.addEventListener("click", (e) => {
    e.stopPropagation()
    hideInfoPanel()
})
toggleChatbotBtn?.addEventListener("click", () => {
    const willShow = document.body.classList.contains("hide-chatbot")
    if (willShow) {
        closeUtilityPanelsForMobile("chatbot")
    }
    setChatbotVisible(willShow)
})
chatbotRailBtn?.addEventListener("click", (e) => {
    e.preventDefault()
    e.stopPropagation()
    const now = Date.now()
    if (chatbotRailBtn._lastToggleAt && now - chatbotRailBtn._lastToggleAt < 250) {
        return
    }
    chatbotRailBtn._lastToggleAt = now
    const willShow = document.body.classList.contains("hide-chatbot")
    if (willShow) {
        closeUtilityPanelsForMobile("chatbot")
    }
    setChatbotVisible(willShow)
})
const CLOSE_TAP_MOVE_THRESHOLD = 8
let closeTapArmed = false
let closeTapStartX = 0
let closeTapStartY = 0
let closeTapPointerId = null

function armCloseTap(x, y, pointerId = null) {
    closeTapArmed = true
    closeTapStartX = x
    closeTapStartY = y
    closeTapPointerId = pointerId
}
function disarmCloseTap() {
    closeTapArmed = false
    closeTapPointerId = null
}
function movedTooFar(x, y) {
    return Math.hypot(x - closeTapStartX, y - closeTapStartY) > CLOSE_TAP_MOVE_THRESHOLD
}

if (window.PointerEvent) {
    chatbotCloseBtn?.addEventListener("pointerdown", (e) => {
        e.stopPropagation()
        if (e.pointerType === "mouse" && e.button !== 0) return
        armCloseTap(e.clientX, e.clientY, e.pointerId)
    })
    chatbotCloseBtn?.addEventListener("pointermove", (e) => {
        if (!closeTapArmed) return
        if (closeTapPointerId !== null && e.pointerId !== closeTapPointerId) return
        if (movedTooFar(e.clientX, e.clientY)) {
            disarmCloseTap()
        }
    })
    chatbotCloseBtn?.addEventListener("pointerup", (e) => {
        e.stopPropagation()
        if (!closeTapArmed) return
        if (closeTapPointerId !== null && e.pointerId !== closeTapPointerId) return
        disarmCloseTap()
        setChatbotVisible(false)
    })
    chatbotCloseBtn?.addEventListener("pointercancel", () => {
        disarmCloseTap()
    })
} else {
    chatbotCloseBtn?.addEventListener("mousedown", (e) => {
        e.stopPropagation()
        if (e.button !== 0) return
        armCloseTap(e.clientX, e.clientY)
    })
    chatbotCloseBtn?.addEventListener("mousemove", (e) => {
        if (closeTapArmed && movedTooFar(e.clientX, e.clientY)) {
            disarmCloseTap()
        }
    })
    chatbotCloseBtn?.addEventListener("mouseup", (e) => {
        e.stopPropagation()
        if (!closeTapArmed) return
        disarmCloseTap()
        setChatbotVisible(false)
    })
    chatbotCloseBtn?.addEventListener("touchstart", (e) => {
        e.stopPropagation()
        if (!e.touches || e.touches.length !== 1) return
        const t = e.touches[0]
        armCloseTap(t.clientX, t.clientY)
    }, { passive: true })
    chatbotCloseBtn?.addEventListener("touchmove", (e) => {
        if (!closeTapArmed || !e.touches || e.touches.length !== 1) return
        const t = e.touches[0]
        if (movedTooFar(t.clientX, t.clientY)) {
            disarmCloseTap()
        }
    }, { passive: true })
    chatbotCloseBtn?.addEventListener("touchend", (e) => {
        e.stopPropagation()
        if (!closeTapArmed) return
        disarmCloseTap()
        setChatbotVisible(false)
    })
    chatbotCloseBtn?.addEventListener("touchcancel", () => {
        disarmCloseTap()
    })
}
chatbotCloseBtn?.addEventListener("click", (e) => {
    e.stopPropagation()
    if (e.detail === 0) {
        setChatbotVisible(false)
    }
})
toggleHoverBtn?.addEventListener("click", () => {
    document.body.classList.toggle("disable-hover")
    toggleHoverBtn.classList.toggle("active")
    localStorage.setItem(
        "disableHover",
        document.body.classList.contains("disable-hover")
    )
})
askChatbotBtn?.addEventListener("click", () => {
    if (!currentPlace) {
        alert("Chưa chọn địa điểm")
        return
    }
    ensureChatbotVisible()
    const prompt = currentPlaceType === "xa"
        ? `Hãy giới thiệu về ${currentPlace}.`
        : `Hãy giới thiệu về địa điểm ${currentPlace}.`
    sendChat(prompt)
})
const CHAT_DRAFT_KEY = "chatDraft";

function initChatDraft() {
    const input = document.getElementById("chatInput");
    if (!input) return;

    // Load draft khi mở trang
    const saved = localStorage.getItem(CHAT_DRAFT_KEY);
    if (saved != null && saved !== "" && !input.value) {
        input.value = saved;
    }

    // Lưu draft khi đang gõ
    input.addEventListener("input", () => {
        localStorage.setItem(CHAT_DRAFT_KEY, input.value || "");
    });
}

function clearChatDraft() {
    localStorage.removeItem(CHAT_DRAFT_KEY);
}
const webSearchBtn = document.getElementById("webSearchBtn");

function updateWebSearchButtonUI() {
    if (!webSearchBtn) return;
    webSearchBtn.classList.toggle("active", webSearchEnabled);
    webSearchBtn.title = webSearchEnabled ? "Đang bật tìm trên mạng" : "Đang tắt tìm trên mạng";
    webSearchBtn.textContent = webSearchEnabled ? "🌐✓" : "🌐";
}

webSearchBtn?.addEventListener("click", () => {
    webSearchEnabled = !webSearchEnabled;
    updateWebSearchButtonUI();
    if (webSearchEnabled) {
        showWebSearchNotice();
    } else {
        hideWebSearchNotice();
    }
});
window.addEventListener("DOMContentLoaded", () => {
    const storedHideChatbot = localStorage.getItem("hideChatbot")
    const prefersHideChatbot = storedHideChatbot === "true"
    const prefersShowChatbot = storedHideChatbot === "false"
    const isMobile = window.matchMedia && window.matchMedia("(max-width: 900px)").matches
    const hideChatbot = prefersShowChatbot
        ? false
        : prefersHideChatbot || isMobile
    const disableHover = localStorage.getItem("disableHover") === "true"
    const infoCollapsed = localStorage.getItem("infoCollapsed") === "true"

    if (hideChatbot) {
        setChatbotVisible(false)
    } else {
        setChatbotVisible(true)
    }
    applyChatbotMobileLayout()

    if (disableHover) {
        document.body.classList.add("disable-hover")
        toggleHoverBtn?.classList.add("active")
    }

    if (infoCollapsed) {
        setInfoCollapsed(true)
    } else {
        updateInfoToggleIcon(false)
    }

    loadFavorites()
    renderFavorites()
    initChatbotDrag()
    initChatbotResize()
    updateAskButtonState()
    initChatDraft()
    updateWebSearchButtonUI();
    if (!xaLoaded && !xaLoading) {
        loadXaBundle()
}
})
function stopChatStream(reason = "") {
    try {
        if (chatReader) {
            chatReader.cancel();
        }
    } catch (e) {}

    try {
        if (chatAbortCtrl) {
            chatAbortCtrl.abort();
        }
    } catch (e) {}

    chatReader = null;
    chatAbortCtrl = null;

    if (reason) {
        console.warn("[CHAT] stopped:", reason);
    }
}
window.addEventListener("resize", () => {
    updateInfoToggleIcon(!!infoPanel?.classList.contains("collapsed"))
    if (isMobileViewport()) {
        applyChatbotMobileLayout()
        return
    }
    clampChatbotToBounds()
})
