const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbzaGKpNJQwWKMqPMucbhvBmtdq-obaUlD8-ezo-avvzIleVAtjPvp5RL03AbNjEK1v6/exec";

let currentUser = null;
let dashboardData = null;
let attendSubMode = "qr";
let selectedAdminUser = null;

// Biến quét QR
let videoStream = null;
let scanLoopId = null;
let nativeDetector = null;
let isProcessingScan = false;
let lastCandidate = "";
let candidateStreak = 0;
let sharedAudioCtx = null;
let isTorchOn = false;
let wakeLockSentinel = null;

if ('BarcodeDetector' in window) {
    try { nativeDetector = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { }
}

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
        // Chủ động kiểm tra cập nhật mỗi khi mở app hoặc quay lại từ màn hình nền
        reg.update();
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                reg.update();
            }
        });
    }).catch(() => { });

    // Tự động reload trang ngay khi Service Worker mới tiếp quản
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!refreshing) {
            refreshing = true;
            window.location.reload();
        }
    });
}

/* ================= GỌI API ================= */
async function callApi(payload) {
    const res = await fetch(SCRIPT_URL, {
        method: "POST",
        body: JSON.stringify(payload)
    });
    return await res.json();
}

function showToast(msg, type = "", duration = 2500) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.className = "show " + type;
    clearTimeout(t._timer);
    if (duration > 0) {
        t._timer = setTimeout(() => { t.className = ""; }, duration);
    }
}

/* ================= CHẾ ĐỘ GIAO DIỆN TỐI (DARK MODE) ================= */
function applyThemeMode(isDark) {
    document.body.classList.toggle("dark-mode", isDark);
    const moonIcon = document.getElementById("theme-icon-moon");
    const sunIcon = document.getElementById("theme-icon-sun");
    if (moonIcon && sunIcon) {
        moonIcon.style.display = isDark ? "none" : "block";
        sunIcon.style.display = isDark ? "block" : "none";
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
        metaTheme.setAttribute("content", isDark ? "#111827" : "#ffffff");
    }
}

function toggleDarkMode() {
    const isDark = !document.body.classList.contains("dark-mode");
    localStorage.setItem("dd_dark_mode", isDark ? "1" : "0");
    applyThemeMode(isDark);
}

// Khôi phục giao diện đã chọn ngay khi tải trang
window.addEventListener("DOMContentLoaded", () => {
    const savedDark = localStorage.getItem("dd_dark_mode") === "1";
    applyThemeMode(savedDark);
});

/* ================= ĐĂNG NHẬP & TẢI DỮ LIỆU TỨC THÌ ================= */
let isLoggingIn = false;
let isRefreshingDashboard = false;

function renderAllViewsFromDashboard(res) {
    dashboardData = res;
    applyPendingQueueToDashboard();
    updateOfflineQueueUI();
    currentUser = res.currentUser;
    localStorage.setItem("dd_user", JSON.stringify(currentUser));
    // Lưu cache toàn bộ dashboard để lần mở app sau hiển thị ngay lập tức (0ms)
    try {
        localStorage.setItem("dd_dashboard_cache", JSON.stringify(res));
    } catch (e) { }

    setupNavigationByRole(false);
    document.getElementById("header-date").textContent = "Hôm nay: " + res.today;

    if (currentUser.role !== "admin") {
        renderQRPage();
        renderMyHistory();
        renderProfilePage();
    }

    renderUpcomingEvents();

    if (currentUser.role === "manager" || currentUser.role === "admin") {
        renderAttendanceList();
        renderAllStats();
    }
    if (currentUser.role === "admin") {
        renderAdminUsers();
    }
}

function hideAppSplash() {
    const splash = document.getElementById("app-splash");
    if (splash) splash.classList.add("hidden");
}

function waitForQRReady(callback) {
    const minDelay = 1000; // <--- CHỈNH THỜI GIAN GIỮ TỐI THIỂU TẠI ĐÂY (800ms = 0.8 giây)
    const startTime = Date.now();

    if (!currentUser || currentUser.role === "admin") {
        setTimeout(callback, minDelay);
        return;
    }

    let attempts = 0;
    const maxAttempts = 30; // Thời gian chờ tối đa (30 * 50ms = 1.5 giây)

    const checkInterval = setInterval(() => {
        attempts++;
        const qrBox = document.getElementById("my-qrcode");
        const isRendered = qrBox && (qrBox.querySelector("canvas") || qrBox.querySelector("img"));

        if (isRendered || attempts >= maxAttempts) {
            clearInterval(checkInterval);
            const elapsed = Date.now() - startTime;
            const remaining = Math.max(0, minDelay - elapsed);
            setTimeout(() => {
                requestAnimationFrame(() => callback());
            }, remaining);
        }
    }, 50);
}

window.addEventListener("DOMContentLoaded", () => {
    const savedUser = localStorage.getItem("dd_user");
    if (!savedUser) {
        // Chưa đăng nhập -> tắt màn hình chờ để hiện form đăng nhập
        hideAppSplash();
        return;
    }

    currentUser = JSON.parse(savedUser);
    document.getElementById("login-screen").style.display = "none";
    setupNavigationByRole(true);

    // Vẽ ngay thẻ QR từ thông tin user đã lưu
    if (currentUser.role !== "admin") {
        renderQRPage();
        renderProfilePage();
    }

    // Đổ dữ liệu cũ từ cache (nếu có)
    const cachedDash = localStorage.getItem("dd_dashboard_cache");
    if (cachedDash) {
        try {
            const parsed = JSON.parse(cachedDash);
            if (parsed && parsed.currentUser && parsed.currentUser.id === currentUser.id) {
                renderAllViewsFromDashboard(parsed);
            }
        } catch (e) { }
    }

    // Chỉ tắt màn hình chờ sau khi mã QR đã vẽ xong hoàn chỉnh
    waitForQRReady(() => {
        hideAppSplash();
    });

    // Âm thầm đồng bộ dữ liệu mới nhất ở chế độ nền
    refreshDashboard(false);
});

async function handleLogin() {
    if (isLoggingIn) return;

    const usernameInput = document.getElementById("login-username");
    const passwordInput = document.getElementById("login-password");
    const loginBtn = document.getElementById("btn-login-submit");

    const username = usernameInput.value.trim();
    const password = passwordInput.value.trim();

    if (!username || !password) {
        showToast("Vui lòng nhập đủ thông tin!", "error");
        (!username ? usernameInput : passwordInput).focus();
        return;
    }

    isLoggingIn = true;
    usernameInput.disabled = true;
    passwordInput.disabled = true;
    loginBtn.disabled = true;
    loginBtn.innerHTML = `<span class="spinner-sm"></span> Đang đăng nhập...`;

    try {
        const res = await callApi({ action: "login", username, password });
        if (!res.success) {
            showToast(res.message, "error");
            return;
        }

        // 1. Lưu user & mở ngay giao diện chính trong 0.05s
        currentUser = res.user;
        localStorage.setItem("dd_user", JSON.stringify(currentUser));
        document.getElementById("login-screen").style.display = "none";
        setupNavigationByRole(true);

        if (currentUser.role !== "admin") renderQRPage();
        renderProfilePage();
        showToast("Đăng nhập thành công!", "success", 1500);

        // 2. Nếu máy đã từng lưu cache của user này thì đổ ra luôn
        const cachedDash = localStorage.getItem("dd_dashboard_cache");
        if (cachedDash) {
            try {
                const parsed = JSON.parse(cachedDash);
                if (parsed?.currentUser?.id === currentUser.id) {
                    renderAllViewsFromDashboard(parsed);
                }
            } catch (e) { }
        }

        // 3. Âm thầm tải danh sách điểm danh & lịch sử ở chế độ nền
        refreshDashboard(false);
    } catch (e) {
        showToast("Lỗi kết nối máy chủ!", "error");
    } finally {
        isLoggingIn = false;
        usernameInput.disabled = false;
        passwordInput.disabled = false;
        loginBtn.disabled = false;
        loginBtn.innerHTML = "Đăng nhập";
    }
}

function confirmLogout() {
    const modal = document.getElementById("logout-confirm-modal");
    if (modal) modal.classList.add("open");
}

function closeLogoutModal() {
    const modal = document.getElementById("logout-confirm-modal");
    if (modal) modal.classList.remove("open");
}

function executeLogout() {
    closeLogoutModal();

    // 1. Xóa dữ liệu phiên đăng nhập & biến tạm
    localStorage.removeItem("dd_user");
    localStorage.removeItem("dd_dashboard_cache");
    currentUser = null;
    dashboardData = null;
    selectedAdminUser = null;
    stopCamera();

    // 2. Xóa trắng ô nhập mật khẩu cũ & hiện ngay màn hình đăng nhập
    const passInput = document.getElementById("login-password");
    if (passInput) passInput.value = "";
    document.getElementById("login-screen").style.display = "flex";

    // 3. Hiện thông báo ngay sau khi giao diện đăng nhập đã xuất hiện
    requestAnimationFrame(() => {
        showToast("Đã đăng xuất tài khoản!", "success", 2200);
    });
}

async function refreshDashboard(manual = false) {
    if (!currentUser || isRefreshingDashboard) return;
    isRefreshingDashboard = true;

    if (manual) showToast("Đang đồng bộ dữ liệu...", "loading", 0);
    try {
        await flushOfflineQueue(false);
        const res = await callApi({ action: "getDashboard", requesterId: currentUser.id });
        if (!res.success) {
            if (manual) showToast(res.message, "error");
            return;
        }
        renderAllViewsFromDashboard(res);
        if (manual) showToast("Đã cập nhật dữ liệu mới nhất!", "success", 1500);
    } catch (e) {
        if (manual) showToast("Lỗi tải dữ liệu!", "error");
    } finally {
        isRefreshingDashboard = false;
    }
}

/* ================= ĐIỀU HƯỚNG TAB THEO PHÂN QUYỀN ================= */
function setupNavigationByRole(isInitialLoad = false) {
    if (!currentUser) return;
    const role = currentUser.role || "user";

    document.querySelectorAll(".role-non-admin").forEach(el => {
        el.style.display = (role !== "admin") ? "" : "none";
    });
    document.querySelectorAll(".role-only-manager").forEach(el => {
        el.style.display = (role === "manager") ? "" : "none";
    });
    document.querySelectorAll(".role-manager").forEach(el => {
        el.style.display = (role === "manager" || role === "admin") ? "" : "none";
    });
    document.querySelectorAll(".role-admin").forEach(el => {
        el.style.display = (role === "admin") ? "" : "none";
    });

    if (isInitialLoad) {
        if (role === "admin") {
            const adminBtn = document.querySelector('.nav-item[data-tab="view-admin"]');
            switchMainTab("view-admin", "Quản Trị Thành Viên", adminBtn);
        } else {
            const qrBtn = document.querySelector('.nav-item[data-tab="view-qr"]');
            switchMainTab("view-qr", "Thẻ Điểm Danh", qrBtn);
        }
    }
}

function backToQrTab() {
    const qrBtn = document.querySelector('.nav-item[data-tab="view-qr"]');
    switchMainTab("view-qr", "Thẻ Điểm Danh", qrBtn);
}

function switchMainTab(tabId, titleText, btnEl) {
    document.querySelectorAll(".tab-view").forEach(v => v.classList.remove("active"));
    const targetView = document.getElementById(tabId);
    if (targetView) targetView.classList.add("active");

    if (titleText) {
        document.getElementById("header-title").textContent = titleText;
    }

    if (btnEl) {
        document.querySelectorAll(".bottom-nav .nav-item").forEach(b => b.classList.remove("active"));
        btnEl.classList.add("active");
    }

    if (tabId === "view-attendance" && attendSubMode === "qr") {
        startCamera();
    } else {
        stopCamera();
    }

    if (tabId === "view-events") {
        requestAnimationFrame(() => {
            document.querySelectorAll(".event-fit-name").forEach(el => fitSingleLineText(el, 14.5, 11.5));
        });
    }

    const container = document.querySelector(".main-container");
    if (container) container.scrollTop = 0;
}

function backToProfileTab() {
    const profBtn = document.querySelector('.nav-item[data-tab="view-profile"]');
    switchMainTab("view-profile", "Thông Tin Cá Nhân", profBtn);
}

/* ================= TRANG 1: MÃ QR ĐIỂM DANH (USER & MANAGER) ================= */
function renderAvatarHTML(url, name) {
    let cleanUrl = String(url || "").trim();
    if (cleanUrl !== "") {
        const driveMatch = cleanUrl.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/);
        if (driveMatch && driveMatch[1]) {
            cleanUrl = `https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w200`;
        }
        return `<img src="${cleanUrl}" alt="avatar" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.parentNode.textContent='${getInitials(name)}'">`;
    }
    return getInitials(name);
}

function getInitials(name) {
    return name ? name.trim().split(" ").pop().charAt(0).toUpperCase() : "?";
}

function fitSingleLineText(el, maxFontPx = 18, minFontPx = 12) {
    if (!el) return;
    el.style.fontSize = maxFontPx + "px";
    let currentSize = maxFontPx;
    while (el.scrollWidth > el.clientWidth && currentSize > minFontPx) {
        currentSize -= 0.5;
        el.style.fontSize = currentSize + "px";
    }
}

function renderQRPage() {
    const u = currentUser;
    document.getElementById("qr-card-avatar").innerHTML = renderAvatarHTML(u.avatar, u.fullName);
    document.getElementById("qr-card-level").textContent = u.level || "Thành viên";

    // Tách Tên Thánh và Họ Tên
    const fullName = (u.fullName || "").trim();
    const words = fullName.split(/\s+/);
    const saintEl = document.getElementById("qr-card-saint");
    const nameEl = document.getElementById("qr-card-fullname");

    if (words.length >= 3) {
        saintEl.textContent = words[0];
        saintEl.style.display = "block";
        nameEl.textContent = words.slice(1).join(" ");
    } else {
        saintEl.textContent = "";
        saintEl.style.display = "none";
        nameEl.textContent = fullName;
    }

    document.getElementById("qr-card-position").textContent = u.position || "Chưa cập nhật chức vụ";

    // Tự động co cỡ chữ để dòng tên luôn nằm trọn trên 1 hàng ở mọi dòng máy mobile
    requestAnimationFrame(() => {
        fitSingleLineText(nameEl, 18, 12);
    });

    const qrBox = document.getElementById("my-qrcode");
    qrBox.innerHTML = "";
    new QRCode(qrBox, {
        text: u.id,
        width: 185,
        height: 185,
        colorDark: "#002060",
        colorLight: "#ffffff",
        correctLevel: QRCode.CorrectLevel.H
    });   
}

/* ================= XUẤT & TẢI ẢNH THẺ QR ĐỘ PHÂN GIẢI CAO ================= */
function drawRoundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function loadImageSafe(src) {
    return new Promise((resolve) => {
        if (!src || !src.trim()) return resolve(null);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

async function downloadQRCardImage() {
    if (!currentUser) return;
    const btn = document.getElementById("btn-download-qr");
    const oldHtml = btn ? btn.innerHTML : "";
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner-sm" style="border-color: rgba(0,104,255,0.25); border-top-color: var(--primary);"></span> Đang tạo ảnh thẻ...`;
    }

    try {
        if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
        }

        const W = 900;
        const H = 1280;
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");

        // 1. NỀN NGOÀI XÁM XANH NHẸ TÔN KHUNG THẺ
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, 0, W, H);

        const cardX = 36;
        const cardY = 36;
        const cardW = W - cardX * 2;
        const cardH = H - cardY * 2;
        const splitY = 530;

        ctx.save();
        drawRoundRectPath(ctx, cardX, cardY, cardW, cardH, 48);
        ctx.clip();

        // 2. NỬA TRÊN: NỀN XANH DƯƠNG ĐỒNG BỘ GIAO DIỆN APP + ẢNH NHÀ THỜ
        const topGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, splitY);
        topGrad.addColorStop(0, "#003a99");
        topGrad.addColorStop(0.55, "#0068ff");
        topGrad.addColorStop(1, "#0284c7");
        ctx.fillStyle = topGrad;
        ctx.fillRect(cardX, cardY, cardW, splitY - cardY);

        const bgImg = await loadImageSafe("./images/nen2.jpg");
        if (bgImg) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(cardX, cardY, cardW, splitY - cardY);
            ctx.clip();

            const scale = Math.max(cardW / bgImg.width, (splitY - cardY) / bgImg.height);
            const dw = bgImg.width * scale;
            const dh = bgImg.height * scale;
            ctx.globalAlpha = 0.20;
            ctx.drawImage(bgImg, cardX + (cardW - dw) / 2, cardY, dw, dh);
            ctx.restore();
        }

        // Quầng sáng xanh ngọc hiện đại góc phải
        const glow = ctx.createRadialGradient(W - 140, 180, 20, W - 140, 180, 360);
        glow.addColorStop(0, "rgba(125, 211, 252, 0.34)");
        glow.addColorStop(1, "rgba(125, 211, 252, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(cardX, cardY, cardW, splitY - cardY);

        // NỬA DƯỚI: NỀN TRẮNG TINH KHIẾT
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(cardX, splitY, cardW, cardY + cardH - splitY);

        // 3. HEADER LOGO & ĐƠN VỊ
        const headerY = cardY + 34;
        const logoImg = await loadImageSafe("./images/Logoweb.png");
        if (logoImg) {
            ctx.beginPath();
            ctx.arc(cardX + 74, headerY + 38, 42, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
            ctx.fill();
            ctx.drawImage(logoImg, cardX + 38, headerY + 2, 72, 72);
        }

        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#bae6fd";
        ctx.font = "700 20px Inter, sans-serif";
        ctx.fillText("HỌ ĐẠO PHƯỚC HẢO", cardX + 132, headerY + 24);

        ctx.fillStyle = "#ffffff";
        ctx.font = "800 23px Inter, sans-serif";
        ctx.fillText("DỰ TRƯỞNG - HUYNH TRƯỞNG", cardX + 132, headerY + 54);

        ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cardX + 36, headerY + 96);
        ctx.lineTo(cardX + cardW - 36, headerY + 96);
        ctx.stroke();

        // 4. AVATAR TRÒN VIỀN XANH NGỌC SÁNG BÊN PHẢI
        const avtSize = 216;
        const avtX = cardX + cardW - avtSize - 40;
        const avtY = 205;
        const avtR = avtSize / 2;
        const avtCX = avtX + avtR;
        const avtCY = avtY + avtR;

        ctx.beginPath();
        ctx.arc(avtCX, avtCY, avtR + 12, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
        ctx.fill();

        const avtImg = await loadImageSafe(currentUser.avatar);
        ctx.save();
        ctx.beginPath();
        ctx.arc(avtCX, avtCY, avtR, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();

        if (avtImg) {
            const scale = Math.max(avtSize / avtImg.width, avtSize / avtImg.height);
            const dw = avtImg.width * scale;
            const dh = avtImg.height * scale;
            ctx.drawImage(avtImg, avtCX - dw / 2, avtCY - dh / 2, dw, dh);
        } else {
            ctx.fillStyle = "#e5f0ff";
            ctx.fillRect(avtX, avtY, avtSize, avtSize);
            ctx.fillStyle = "#0068ff";
            ctx.font = "800 82px Inter, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(getInitials(currentUser.fullName), avtCX, avtCY + 4);
        }
        ctx.restore();

        ctx.beginPath();
        ctx.arc(avtCX, avtCY, avtR, 0, Math.PI * 2);
        ctx.lineWidth = 5;
        ctx.strokeStyle = "#7dd3fc";
        ctx.stroke();

        // 5. THÔNG TIN THÀNH VIÊN BÊN TRÁI
        const leftX = cardX + 40;
        const maxLeftW = avtX - leftX - 24;

        const levelText = (currentUser.level || "THÀNH VIÊN").toUpperCase();
        ctx.font = "700 20px Inter, sans-serif";
        const pillPadX = 18;
        const pillH = 38;
        const pillW = Math.min(ctx.measureText(levelText).width + pillPadX * 2, maxLeftW);

        drawRoundRectPath(ctx, leftX, 206, pillW, pillH, 19);
        ctx.fillStyle = "rgba(255, 255, 255, 0.18)";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
        ctx.stroke();

        ctx.fillStyle = "#e0f2fe";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(levelText, leftX + pillPadX, 206 + pillH / 2 + 1, maxLeftW - pillPadX * 2);

        const fullNameUpper = (currentUser.fullName || "").toUpperCase().trim();
        const words = fullNameUpper.split(/\s+/);
        let line1 = fullNameUpper;
        let line2 = "";
        if (words.length >= 3) {
            line1 = words[0];
            line2 = words.slice(1).join(" ");
        }

        if (line2) {
            ctx.font = "700 30px Inter, sans-serif";
            ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
            ctx.fillText(line1, leftX, 282, maxLeftW);

            ctx.font = "800 44px Inter, sans-serif";
            ctx.fillStyle = "#ffffff";
            ctx.fillText(line2, leftX, 334, maxLeftW);
        } else {
            ctx.font = "800 44px Inter, sans-serif";
            ctx.fillStyle = "#ffffff";
            ctx.fillText(line1, leftX, 308, maxLeftW);
        }

        const posText = currentUser.position || "Thành viên";
        ctx.font = "600 26px Inter, sans-serif";
        ctx.fillStyle = "#bae6fd";
        ctx.fillText(posText, leftX, 396, maxLeftW);

        // 6. ĐƯỜNG CẮT VÉ SỰ KIỆN
        ctx.save();
        ctx.setLineDash([10, 10]);
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(cardX + 34, splitY);
        ctx.lineTo(cardX + cardW - 34, splitY);
        ctx.stroke();
        ctx.restore();

        ctx.restore();

        // Hai vết khuyết bán nguyệt
        ctx.fillStyle = "#e2e8f0";
        ctx.beginPath();
        ctx.arc(cardX, splitY, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cardX + cardW, splitY, 22, 0, Math.PI * 2);
        ctx.fill();

        // 7. KHU VỰC MÃ QR Ở NỬA DƯỚI
        const qrContainer = document.getElementById("my-qrcode");
        const qrCanvasEl = qrContainer ? qrContainer.querySelector("canvas") : null;
        const qrImgEl = qrContainer ? qrContainer.querySelector("img") : null;

        const qrSize = 460;
        const qrX = (W - qrSize) / 2;
        const qrY = splitY + 68;

        // 4 góc bo tròn màu xanh chủ đạo #0068ff quanh QR
        const bracketLen = 38;
        const pad = 22;
        ctx.strokeStyle = "#0068ff";
        ctx.lineWidth = 6;
        ctx.lineCap = "round";

        ctx.beginPath();
        ctx.moveTo(qrX - pad, qrY - pad + bracketLen);
        ctx.lineTo(qrX - pad, qrY - pad);
        ctx.lineTo(qrX - pad + bracketLen, qrY - pad);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(qrX + qrSize + pad - bracketLen, qrY - pad);
        ctx.lineTo(qrX + qrSize + pad, qrY - pad);
        ctx.lineTo(qrX + qrSize + pad, qrY - pad + bracketLen);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(qrX - pad, qrY + qrSize + pad - bracketLen);
        ctx.lineTo(qrX - pad, qrY + qrSize + pad);
        ctx.lineTo(qrX - pad + bracketLen, qrY + qrSize + pad);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(qrX + qrSize + pad - bracketLen, qrY + qrSize + pad);
        ctx.lineTo(qrX + qrSize + pad, qrY + qrSize + pad);
        ctx.lineTo(qrX + qrSize + pad, qrY + qrSize + pad - bracketLen);
        ctx.stroke();

        ctx.imageSmoothingEnabled = false;
        if (qrCanvasEl) {
            ctx.drawImage(qrCanvasEl, qrX, qrY, qrSize, qrSize);
        } else if (qrImgEl) {
            ctx.drawImage(qrImgEl, qrX, qrY, qrSize, qrSize);
        }
        ctx.imageSmoothingEnabled = true;

        // 8. CHÚ THÍCH & 3 NHÃN HOẠT ĐỘNG TÔNG XANH
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "800 24px Inter, sans-serif";
        ctx.fillStyle = "#0f172a";
        ctx.fillText("MÃ ĐIỂM DANH CÁ NHÂN", W / 2, qrY + qrSize + 66);

        const tags = ["HỌP", "SINH HOẠT", "VIỆC CHUNG"];
        ctx.font = "700 18px Inter, sans-serif";
        const tagGap = 14;
        const tagH = 36;
        const tagWidths = tags.map(t => ctx.measureText(t).width + 32);
        const totalTagsW = tagWidths.reduce((a, b) => a + b, 0) + tagGap * (tags.length - 1);
        let curTagX = (W - totalTagsW) / 2;
        const tagY = qrY + qrSize + 96;

        tags.forEach((t, idx) => {
            const tw = tagWidths[idx];
            drawRoundRectPath(ctx, curTagX, tagY, tw, tagH, 18);
            ctx.fillStyle = "#e5f0ff";
            ctx.fill();
            ctx.strokeStyle = "#bfdbfe";
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.fillStyle = "#0068ff";
            ctx.fillText(t, curTagX + tw / 2, tagY + tagH / 2 + 1);
            curTagX += tw + tagGap;
        });

        // 9. XUẤT FILE PNG VÀ TẢI VỀ
        const safeFileName = `${(currentUser.fullName || "")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-zA-Z0-9]/g, "_")}.png`;

        canvas.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = safeFileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            showToast("Đã tải ảnh thẻ QR về máy!", "success", 2000);
        }, "image/png");
    } catch (e) {
        showToast("Không thể tạo ảnh thẻ QR!", "error");
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = oldHtml;
        }
    }
}

/* ================= TRANG 2: LỊCH SỬ ĐIỂM DANH DẠNG MA TRẬN ================= */
function formatDayViFull(shortDay) {
    const map = {
        "T2": "Thứ Hai",
        "T3": "Thứ Ba",
        "T4": "Thứ Tư",
        "T5": "Thứ Năm",
        "T6": "Thứ Sáu",
        "T7": "Thứ Bảy",
        "CN": "Chúa Nhật"
    };
    return map[shortDay] || shortDay || "";
}

function parseVnDateToTimestamp(dateStr) {
    const parts = String(dateStr || "").split("/");
    if (parts.length !== 3) return 0;
    return new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10)).getTime();
}

function renderMyHistory() {
    const tbody = document.getElementById("my-history-matrix-body");
    const kpiEl = document.getElementById("my-history-kpi");
    if (!tbody || !kpiEl) return;

    const activities = ["HỌP", "SINH HOẠT", "VIỆC CHUNG"];
    const historyData = (dashboardData && dashboardData.myHistory) || {};

    // 1. Render 3 thẻ tổng số buổi ở trên cùng
    kpiEl.innerHTML = activities.map(act => {
        const list = (historyData[act] || []).filter(r => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(r.date || "").trim()));
        const present = list.filter(r => r.present).length;
        return `
            <div class="kpi-box">
                <div class="kpi-box-title">${act}</div>
                <div class="kpi-box-val">${present}/${list.length}</div>
            </div>
        `;
    }).join("");

    // 2. Gom tất cả các ngày từ 3 mảng vào 1 bảng đối chiếu duy nhất
    const dateMap = {}; // { "22/11/2026": { date, dayOfWeek, status: { "HỌP": true/false, ... } } }

    activities.forEach(act => {
        const list = (historyData[act] || []).filter(item => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(item.date || "").trim()));
        list.forEach(item => {
            if (!dateMap[item.date]) {
                dateMap[item.date] = {
                    date: item.date,
                    dayOfWeek: item.dayOfWeek,
                    status: {}
                };
            }
            if (!dateMap[item.date].dayOfWeek && item.dayOfWeek) {
                dateMap[item.date].dayOfWeek = item.dayOfWeek;
            }
            dateMap[item.date].status[act] = item.present;
        });
    });

    // Sắp xếp ngày mới nhất lên đầu
    const sortedRows = Object.values(dateMap).sort(
        (a, b) => parseVnDateToTimestamp(b.date) - parseVnDateToTimestamp(a.date)
    );

    if (sortedRows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="4" style="padding: 28px 12px; color: var(--muted); font-size: 13px;">
                    Chưa có dữ liệu điểm danh nào
                </td>
            </tr>
        `;
        return;
    }

    const renderCell = (val) => {
        if (val === true) return `<span class="mx-badge mx-present" title="Có mặt">✓</span>`;
        if (val === false) return `<span class="mx-badge mx-absent" title="Vắng mặt">✕</span>`;
        return `<span class="mx-none" title="Không có hoạt động">—</span>`;
    };

    tbody.innerHTML = sortedRows.map(row => `
        <tr>
            <td class="cell-date">
                <div class="cell-date-main">${row.date}</div>
                <div class="cell-date-sub">${formatDayViFull(row.dayOfWeek)}</div>
            </td>
            <td>${renderCell(row.status["HỌP"])}</td>
            <td>${renderCell(row.status["SINH HOẠT"])}</td>
            <td>${renderCell(row.status["VIỆC CHUNG"])}</td>
        </tr>
    `).join("");
}

/* ================= TRANG 3: THÔNG TIN CÁ NHÂN (XEM & SỬA) ================= */
function renderProfilePage() {
    const u = currentUser;
    const defaultLevel = u.level || (u.role === "admin" ? "Quản trị viên" : "Thành viên");
    const defaultPos = u.position || (u.role === "admin" ? "Quản trị hệ thống" : "Chưa cập nhật");

    // Hero & Chế độ Xem
    document.getElementById("prof-hero-avatar").innerHTML = renderAvatarHTML(u.avatar, u.fullName);
    document.getElementById("prof-hero-level").textContent = defaultLevel;
    document.getElementById("prof-hero-fullname").textContent = u.fullName;
    document.getElementById("prof-hero-position").textContent = defaultPos;

    document.getElementById("v-prof-username").textContent = "@" + u.username;
    document.getElementById("v-prof-fullname").textContent = u.fullName || "—";
    document.getElementById("v-prof-patronday").textContent = u.patronDay || "Chưa cập nhật";
    document.getElementById("v-prof-gender").textContent = u.gender || "—";
    document.getElementById("v-prof-dob").textContent = u.dob || "Chưa cập nhật";
    document.getElementById("v-prof-phone").textContent = u.phone || "Chưa cập nhật";
    document.getElementById("v-prof-level").textContent = defaultLevel;
    document.getElementById("v-prof-position").textContent = defaultPos;

    // Form Chế độ Sửa
    document.getElementById("prof-fullname").value = u.fullName || "";
    document.getElementById("prof-patronday").value = u.patronDay || "";
    document.getElementById("prof-gender").value = u.gender || "Nam";
    document.getElementById("prof-dob").value = u.dob || "";
    document.getElementById("prof-phone").value = u.phone || "";
    document.getElementById("prof-password").value = "";
    document.getElementById("prof-avatar-b64").value = "";
    document.getElementById("prof-avatar-file").value = "";
}

function openProfileEditPage() {
    renderProfilePage(); // Nạp lại dữ liệu hiện tại & xóa nháp cũ trước khi mở trang sửa
    switchMainTab("view-profile-edit", "Chỉnh Sửa Thông Tin", null);
}

function cancelProfileEdit() {
    renderProfilePage(); // Khôi phục dữ liệu ban đầu, không lưu thay đổi
    backToProfileTab();
}

async function saveMyProfile() {
    const payload = {
        action: "updateProfile",
        requesterId: currentUser.id,
        profile: {
            fullName: document.getElementById("prof-fullname").value.trim(),
            patronDay: document.getElementById("prof-patronday").value.trim(),
            gender: document.getElementById("prof-gender").value,
            dob: document.getElementById("prof-dob").value.trim(),
            phone: document.getElementById("prof-phone").value.trim(),
            password: document.getElementById("prof-password").value.trim(),
            avatarBase64: document.getElementById("prof-avatar-b64").value
        }
    };
    showToast("Đang lưu hồ sơ...", "loading", 0);
    const res = await callApi(payload);
    if (res.success) {
        showToast(res.message, "success");
        backToProfileTab();
        refreshDashboard(false);
    } else {
        showToast(res.message, "error");
    }
}

/* ================= BỘ CẮT ẢNH ĐẠI DIỆN THỦ CÔNG (CROPPER) ================= */
let cropState = {
    img: null,
    targetHiddenId: "",
    targetFileInput: null,
    baseScale: 1,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    isDragging: false,
    startX: 0,
    startY: 0
};

function previewAvatarFile(input, hiddenInputId) {
    const file = input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            const stageSize = 260;
            // Tỷ lệ tối thiểu để ảnh phủ kín khung vuông 260x260
            const baseScale = Math.max(stageSize / img.width, stageSize / img.height);

            cropState = {
                img: img,
                targetHiddenId: hiddenInputId,
                targetFileInput: input,
                baseScale: baseScale,
                zoom: 1,
                offsetX: 0,
                offsetY: 0,
                isDragging: false,
                startX: 0,
                startY: 0
            };

            document.getElementById("crop-zoom").value = "1";
            document.getElementById("crop-modal").classList.add("open");
            drawCropCanvas();
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function clampCropOffsets() {
    const stageSize = 260;
    const scale = cropState.baseScale * cropState.zoom;
    const drawnW = cropState.img.width * scale;
    const drawnH = cropState.img.height * scale;

    const maxOffsetX = Math.max(0, (drawnW - stageSize) / 2);
    const maxOffsetY = Math.max(0, (drawnH - stageSize) / 2);

    cropState.offsetX = Math.min(maxOffsetX, Math.max(-maxOffsetX, cropState.offsetX));
    cropState.offsetY = Math.min(maxOffsetY, Math.max(-maxOffsetY, cropState.offsetY));
}

function drawCropCanvas() {
    if (!cropState.img) return;
    clampCropOffsets();

    const canvas = document.getElementById("crop-canvas");
    const ctx = canvas.getContext("2d");
    const stageSize = 260;
    const scale = cropState.baseScale * cropState.zoom;
    const drawnW = cropState.img.width * scale;
    const drawnH = cropState.img.height * scale;

    const x = (stageSize - drawnW) / 2 + cropState.offsetX;
    const y = (stageSize - drawnH) / 2 + cropState.offsetY;

    ctx.clearRect(0, 0, stageSize, stageSize);
    ctx.drawImage(cropState.img, x, y, drawnW, drawnH);
}

function updateCropZoom(val) {
    cropState.zoom = parseFloat(val) || 1;
    drawCropCanvas();
}

function closeCropModal() {
    document.getElementById("crop-modal").classList.remove("open");
    if (cropState.targetFileInput && !document.getElementById(cropState.targetHiddenId).value) {
        cropState.targetFileInput.value = "";
    }
}

function confirmCropAvatar() {
    if (!cropState.img) return;

    // Xuất ảnh đã cắt ở độ phân giải 200x200 sắc nét (~25KB)
    const outCanvas = document.createElement("canvas");
    const outSize = 200;
    outCanvas.width = outSize;
    outCanvas.height = outSize;
    const outCtx = outCanvas.getContext("2d");

    const ratio = outSize / 260;
    const scale = cropState.baseScale * cropState.zoom * ratio;
    const drawnW = cropState.img.width * scale;
    const drawnH = cropState.img.height * scale;
    const x = (outSize - drawnW) / 2 + cropState.offsetX * ratio;
    const y = (outSize - drawnH) / 2 + cropState.offsetY * ratio;

    outCtx.fillStyle = "#ffffff";
    outCtx.fillRect(0, 0, outSize, outSize);
    outCtx.drawImage(cropState.img, x, y, drawnW, drawnH);

    document.getElementById(cropState.targetHiddenId).value = outCanvas.toDataURL("image/jpeg", 0.82);
    document.getElementById("crop-modal").classList.remove("open");
    showToast("Đã cắt ảnh đại diện! Nhấn Lưu để cập nhật.", "success", 2200);
}

// Gắn sự kiện kéo chuột & vuốt cảm ứng cho khung cắt ảnh
window.addEventListener("DOMContentLoaded", () => {
    const stage = document.getElementById("crop-stage");
    if (!stage) return;

    const startDrag = (clientX, clientY) => {
        cropState.isDragging = true;
        cropState.startX = clientX - cropState.offsetX;
        cropState.startY = clientY - cropState.offsetY;
    };

    const moveDrag = (clientX, clientY) => {
        if (!cropState.isDragging) return;
        cropState.offsetX = clientX - cropState.startX;
        cropState.offsetY = clientY - cropState.startY;
        drawCropCanvas();
    };

    const endDrag = () => { cropState.isDragging = false; };

    stage.addEventListener("mousedown", e => startDrag(e.clientX, e.clientY));
    window.addEventListener("mousemove", e => moveDrag(e.clientX, e.clientY));
    window.addEventListener("mouseup", endDrag);

    stage.addEventListener("touchstart", e => {
        if (e.touches.length === 1) startDrag(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    stage.addEventListener("touchmove", e => {
        if (e.touches.length === 1) {
            e.preventDefault();
            moveDrag(e.touches[0].clientX, e.touches[0].clientY);
        }
    }, { passive: false });
    stage.addEventListener("touchend", endDrag);
});

/* ================= TRANG 4: QUÉT QR & ĐIỂM DANH THỦ CÔNG ================= */
function switchAttendSubMode(mode) {
    attendSubMode = mode;
    document.getElementById("subtab-qr-btn").classList.toggle("active", mode === "qr");
    document.getElementById("subtab-manual-btn").classList.toggle("active", mode === "manual");
    document.getElementById("attend-qr-box").style.display = (mode === "qr") ? "block" : "none";
    document.getElementById("attend-manual-box").style.display = (mode === "manual") ? "block" : "none";

    if (mode === "qr") startCamera();
    else {
        stopCamera();
        renderAttendanceList();
    }
}

function onActivityChange() {
    renderAttendanceList();
}

let attendLevelFilter = "ALL";

function setAttendLevelFilter(level, btnEl) {
    attendLevelFilter = level;
    document.querySelectorAll("#attend-level-filters .filter-chip").forEach(btn => {
        btn.classList.remove("active");
    });
    if (btnEl) btnEl.classList.add("active");
    renderAttendanceList();
}

function renderAttendanceList() {
    if (!dashboardData) return;
    const act = document.getElementById("activity-select").value;
    const todayMap = dashboardData.todayAttendance[act] || {};
    const attendableMembers = (dashboardData.members || []).filter(m => m.role !== "admin");
    const kw = document.getElementById("attend-search").value.toLowerCase().trim();

    let checkedCount = 0;
    attendableMembers.forEach(m => { if (todayMap[m.id]) checkedCount++; });
    document.getElementById("attend-counter").textContent = `${checkedCount}/${attendableMembers.length}`;

    const filtered = attendableMembers.filter(m => {
        const matchName = m.fullName.toLowerCase().includes(kw);
        const matchLevel = (attendLevelFilter === "ALL") ||
            ((m.level || "").trim().toLowerCase() === attendLevelFilter.toLowerCase());
        return matchName && matchLevel;
    });

    const listEl = document.getElementById("attendance-user-list");
    if (filtered.length === 0) {
        listEl.innerHTML = `
            <div class="card" style="text-align: center; color: var(--muted); font-size: 13px; padding: 24px 16px;">
                Không tìm thấy thành viên nào phù hợp
            </div>
        `;
        return;
    }

    listEl.innerHTML = filtered.map(m => {
        const isChecked = Boolean(todayMap[m.id]);
        return `
            <div class="user-item ${isChecked ? 'checked' : ''}">
                <div style="display: flex; align-items: center; gap: 11px;">
                    <div class="avatar-sm">${renderAvatarHTML(m.avatar, m.fullName)}</div>
                    <div>
                        <div style="font-size: 14px; font-weight: 600;">${m.fullName}</div>
                        <div style="font-size: 11.5px; color: var(--muted);">${m.level || 'Thành viên'} • ${m.position || 'Chưa có chức vụ'}</div>
                    </div>
                </div>
                <input type="checkbox" class="custom-check" ${isChecked ? 'checked' : ''} onchange="submitCheckIn('${m.id}', this.checked)">
            </div>
        `;
    }).join("");
}

/* ================= HÀNG ĐỢI ĐIỂM DANH OFFLINE (CHỐNG MẤT DỮ LIỆU) ================= */
const QUEUE_STORAGE_KEY = "dd_pending_checkins";
let isFlushingQueue = false;

function getOfflineQueue() {
    try {
        return JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || "[]");
    } catch (e) {
        return [];
    }
}

function saveOfflineQueue(queue) {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    updateOfflineQueueUI();
}

function updateOfflineQueueUI() {
    const queue = getOfflineQueue();
    const banners = document.querySelectorAll(".offline-queue-banner");
    const textEls = document.querySelectorAll(".offline-queue-text");

    if (queue.length > 0) {
        const msg = navigator.onLine
            ? `Chưa đồng bộ: ${queue.length} lượt điểm danh`
            : `Đang ngoại tuyến • Lưu tạm ${queue.length} lượt`;

        banners.forEach(b => { b.style.display = "flex"; });
        textEls.forEach(t => { t.textContent = msg; });
    } else {
        banners.forEach(b => { b.style.display = "none"; });
    }
}

// Áp dụng lại các lượt đang nằm trong hàng đợi lên dashboardData để không bị ghi đè khi tải lại
function applyPendingQueueToDashboard() {
    if (!dashboardData || !dashboardData.todayAttendance) return;
    const queue = getOfflineQueue();
    queue.forEach(item => {
        if (item.requesterId === currentUser?.id) {
            if (!dashboardData.todayAttendance[item.activityType]) {
                dashboardData.todayAttendance[item.activityType] = {};
            }
            dashboardData.todayAttendance[item.activityType][item.targetId] = item.checked;
        }
    });
}

function enqueueCheckIn(item) {
    const queue = getOfflineQueue();
    // Nếu đã có lượt chờ của cùng người & cùng hoạt động thì cập nhật trạng thái mới nhất
    const existingIdx = queue.findIndex(
        q => q.requesterId === item.requesterId &&
             q.activityType === item.activityType &&
             q.targetId === item.targetId
    );
    if (existingIdx !== -1) {
        queue[existingIdx] = item;
    } else {
        queue.push(item);
    }
    saveOfflineQueue(queue);
}

async function flushOfflineQueue(manual = false) {
    if (isFlushingQueue) return;
    let queue = getOfflineQueue();
    if (queue.length === 0) {
        updateOfflineQueueUI();
        return;
    }

    if (!navigator.onLine) {
        if (manual) showToast("Thiết bị đang không có mạng, dữ liệu vẫn được giữ an toàn!", "error");
        updateOfflineQueueUI();
        return;
    }

    isFlushingQueue = true;
    const syncBtns = document.querySelectorAll(".btn-sync-queue");
    syncBtns.forEach(btn => {
        btn.disabled = true;
        btn.textContent = "Đang gửi...";
    });

    let syncedCount = 0;

    try {
        while (true) {
            queue = getOfflineQueue();
            if (queue.length === 0) break;

            const currentItem = queue[0];
            const res = await callApi({
                action: "checkIn",
                requesterId: currentItem.requesterId,
                activityType: currentItem.activityType,
                targetId: currentItem.targetId,
                checked: currentItem.checked
            });

            if (res && res.success) {
                const latestQueue = getOfflineQueue();
                latestQueue.shift();
                saveOfflineQueue(latestQueue);
                syncedCount++;
            } else {
                if (manual && res?.message) showToast(res.message, "error");
                break;
            }
        }

        if (syncedCount > 0 && getOfflineQueue().length === 0) {
            showToast(`Đã đồng bộ xong ${syncedCount} lượt điểm danh!`, "success", 2200);
        }
    } catch (e) {
        if (manual) {
            showToast("Mạng yếu, các lượt còn lại đã được lưu tạm trên máy!", "error");
        }
    } finally {
        isFlushingQueue = false;
        syncBtns.forEach(btn => {
            btn.disabled = false;
            btn.textContent = "Đồng bộ ngay";
        });
        updateOfflineQueueUI();
    }
}

async function submitCheckIn(targetId, isChecked) {
    const act = document.getElementById("activity-select").value;
    if (dashboardData && dashboardData.todayAttendance[act]) {
        dashboardData.todayAttendance[act][targetId] = isChecked;
        renderAttendanceList();
    }

    // 1. Luôn lưu vào hàng đợi trên máy trước để đảm bảo không bao giờ mất dữ liệu
    enqueueCheckIn({
        requesterId: currentUser.id,
        activityType: act,
        targetId: targetId,
        checked: isChecked,
        timestamp: Date.now()
    });

    // 2. Tiến hành đẩy ngay lên server (nếu rớt mạng sẽ tự giữ lại trong hàng đợi)
    flushOfflineQueue(false);
}

// Tự động đồng bộ ngay khi điện thoại có mạng trở lại
window.addEventListener("online", () => {
    updateOfflineQueueUI();
    flushOfflineQueue(false);
});
window.addEventListener("offline", updateOfflineQueueUI);

/* ================= ÂM THANH CHUÔNG XÁC NHẬN HIỆN ĐẠI (VANG & HAY) ================= */
function playBeep(type = "success") {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
        if (sharedAudioCtx.state === 'suspended') sharedAudioCtx.resume();

        const now = sharedAudioCtx.currentTime;

        // Bộ nén âm giúp tiếng chuông vang xa, chắc gọn và không bị rè loa
        const compressor = sharedAudioCtx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-8, now);
        compressor.knee.setValueAtTime(10, now);
        compressor.ratio.setValueAtTime(10, now);
        compressor.attack.setValueAtTime(0.002, now);
        compressor.release.setValueAtTime(0.2, now);
        compressor.connect(sharedAudioCtx.destination);

        // Hàm tạo một nốt chuông pha lê có độ ngân tự nhiên
        const playChimeNote = (freq, startOffset, duration, volume = 0.95) => {
            // Sóng chính tạo độ ấm và rõ
            const oscMain = sharedAudioCtx.createOscillator();
            // Sóng phụ gấp đôi tần số (quãng 8) tạo độ sáng lấp lánh như chuông
            const oscHarmonic = sharedAudioCtx.createOscillator();

            const gainMain = sharedAudioCtx.createGain();
            const gainHarmonic = sharedAudioCtx.createGain();

            oscMain.type = "triangle";
            oscMain.frequency.setValueAtTime(freq, now + startOffset);

            oscHarmonic.type = "sine";
            oscHarmonic.frequency.setValueAtTime(freq * 2, now + startOffset);

            // Đường bao âm thanh: gõ dứt khoát (attack 8ms) rồi ngân vang mượt (decay)
            gainMain.gain.setValueAtTime(0.001, now + startOffset);
            gainMain.gain.linearRampToValueAtTime(volume, now + startOffset + 0.008);
            gainMain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);

            gainHarmonic.gain.setValueAtTime(0.001, now + startOffset);
            gainHarmonic.gain.linearRampToValueAtTime(volume * 0.35, now + startOffset + 0.006);
            gainHarmonic.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration * 0.65);

            oscMain.connect(gainMain);
            oscHarmonic.connect(gainHarmonic);
            gainMain.connect(compressor);
            gainHarmonic.connect(compressor);

            oscMain.start(now + startOffset);
            oscHarmonic.start(now + startOffset);
            oscMain.stop(now + startOffset + duration);
            oscHarmonic.stop(now + startOffset + duration);
        };

        if (type === "success") {
            // Hợp âm Đô trưởng tăng dần (C6 -> E6 -> G6 -> C7) kiểu Apple Pay / MoMo
            // Rất vui tai, sang trọng và xuyên qua tiếng ồn cực tốt
            playChimeNote(1046.50, 0.00, 0.16, 0.90); // Đô 6
            playChimeNote(1318.51, 0.06, 0.18, 0.95); // Mi 6
            playChimeNote(1567.98, 0.12, 0.28, 1.00); // Sol 6 (ngân vang cuối)
        } else {
            // Âm báo trầm 2 nhịp "Tùng - Tùng" nhẹ nhàng nhưng rõ ràng khi trùng/lỗi
            playChimeNote(440.00, 0.00, 0.16, 0.85); // La 4
            playChimeNote(349.23, 0.14, 0.22, 0.85); // Pha 4
        }
    } catch (e) { }

    if (navigator.vibrate) {
        navigator.vibrate(type === "success" ? [60, 35, 80] : [160]);
    }
}

function updateTorchButtonUI() {
    const btn = document.getElementById("btn-toggle-torch");
    if (!btn) return;
    btn.classList.toggle("active", isTorchOn);
}

async function toggleCameraTorch() {
    if (!videoStream) return;
    const track = videoStream.getVideoTracks()[0];
    if (!track) return;

    const nextState = !isTorchOn;
    try {
        await track.applyConstraints({
            advanced: [{ torch: nextState }]
        });
        isTorchOn = nextState;
        updateTorchButtonUI();
    } catch (e) {
        // Fallback cho một số dòng Android dùng ImageCapture API
        try {
            if ("ImageCapture" in window) {
                const imageCapture = new ImageCapture(track);
                await imageCapture.setOptions({ torch: nextState });
                isTorchOn = nextState;
                updateTorchButtonUI();
                return;
            }
        } catch (err2) { }

        showToast("Trình duyệt trên máy này không hỗ trợ bật đèn flash!", "error");
        const torchBtn = document.getElementById("btn-toggle-torch");
        if (torchBtn) torchBtn.style.display = "none";
    }
}

/* ================= CHỐNG TẮT MÀN HÌNH KHI ĐANG QUÉT QR ================= */
async function requestScreenWakeLock() {
    if (!("wakeLock" in navigator) || wakeLockSentinel) return;
    try {
        wakeLockSentinel = await navigator.wakeLock.request("screen");
        wakeLockSentinel.addEventListener("release", () => {
            wakeLockSentinel = null;
        });
    } catch (e) { }
}

async function releaseScreenWakeLock() {
    if (!wakeLockSentinel) return;
    try {
        await wakeLockSentinel.release();
    } catch (e) { }
    wakeLockSentinel = null;
}

// Tự động xin lại quyền giữ sáng màn hình nếu người dùng vừa chuyển sang app khác rồi quay lại tab Quét QR
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
        const isAttendTabActive = document.getElementById("view-attendance")?.classList.contains("active");
        if (isAttendTabActive && attendSubMode === "qr" && videoStream) {
            requestScreenWakeLock();
        }
    }
});

async function startCamera(isManual = false) {
    const video = document.getElementById("camera-video");
    const torchBtn = document.getElementById("btn-toggle-torch");
    const restartBtn = document.getElementById("btn-restart-camera");

    if (restartBtn && isManual) restartBtn.classList.add("spinning");

    try {
        stopCamera();
        videoStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        video.srcObject = videoStream;
        await video.play();

        let track = videoStream.getVideoTracks()[0];
        let capabilities = (track && track.getCapabilities) ? track.getCapabilities() : {};

        if (!capabilities.torch && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
            try {
                const devices = await navigator.mediaDevices.enumerateDevices();
                const backCameras = devices.filter(d => d.kind === "videoinput" && /back|rear|environment/i.test(d.label));
                for (const cam of backCameras) {
                    if (cam.deviceId === track.getSettings().deviceId) continue;
                    const testStream = await navigator.mediaDevices.getUserMedia({
                        audio: false,
                        video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
                    });
                    const testTrack = testStream.getVideoTracks()[0];
                    const testCap = (testTrack && testTrack.getCapabilities) ? testTrack.getCapabilities() : {};
                    if (testCap.torch) {
                        videoStream.getTracks().forEach(t => t.stop());
                        videoStream = testStream;
                        video.srcObject = videoStream;
                        await video.play();
                        track = testTrack;
                        capabilities = testCap;
                        break;
                    } else {
                        testStream.getTracks().forEach(t => t.stop());
                    }
                }
            } catch (e) { }
        }

        if (torchBtn) {
            torchBtn.style.display = capabilities.torch ? "flex" : "none";
        }

        requestScreenWakeLock();
        startScanLoop();
        if (isManual) showToast("Đã khởi động lại camera!", "success", 1500);
    } catch (err) {
        showToast("Không mở được camera. Hãy cấp quyền truy cập camera!", "error", 3500);
    } finally {
        if (restartBtn) {
            setTimeout(() => restartBtn.classList.remove("spinning"), 350);
        }
    }
}

function stopCamera() {
    if (scanLoopId) cancelAnimationFrame(scanLoopId);
    releaseScreenWakeLock();
    isTorchOn = false;
    updateTorchButtonUI();

    const torchBtn = document.getElementById("btn-toggle-torch");
    if (torchBtn) torchBtn.style.display = "none";

    if (videoStream) {
        videoStream.getTracks().forEach(t => t.stop());
        videoStream = null;
    }
}

function startScanLoop() {
    const video = document.getElementById("camera-video");
    const canvas = document.getElementById("scan-canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let lastTime = 0;

    async function tick(ts) {
        scanLoopId = requestAnimationFrame(tick);
        if (isProcessingScan || video.readyState !== video.HAVE_ENOUGH_DATA) return;
        if (ts - lastTime < 50) return;
        lastTime = ts;

        const vw = video.videoWidth, vh = video.videoHeight;
        if (!vw || !vh) return;

        const crop = Math.floor(Math.min(vw, vh) * 0.65);
        const sx = Math.floor((vw - crop) / 2);
        const sy = Math.floor((vh - crop) / 2);
        const size = Math.min(crop, 450);
        canvas.width = size; canvas.height = size;
        ctx.drawImage(video, sx, sy, crop, crop, 0, 0, size, size);

        let codeText = null;
        if (nativeDetector) {
            try {
                const barcodes = await nativeDetector.detect(canvas);
                if (barcodes.length > 0) codeText = barcodes[0].rawValue;
            } catch (e) { }
        }
        if (!codeText && typeof jsQR !== "undefined") {
            const imgData = ctx.getImageData(0, 0, size, size);
            const qr = jsQR(imgData.data, size, size, { inversionAttempts: "attemptBoth" });
            if (qr && qr.data) codeText = qr.data;
        }

        if (codeText) {
            if (codeText === lastCandidate) {
                candidateStreak++;
                if (candidateStreak >= 2) {
                    candidateStreak = 0;
                    lastCandidate = "";
                    handleScannedQR(codeText.trim());
                }
            } else {
                lastCandidate = codeText;
                candidateStreak = 1;
            }
        } else {
            candidateStreak = 0;
        }
    }
    scanLoopId = requestAnimationFrame(tick);
}

function renderScanResultCard(member, statusType, statusLabel) {
    const card = document.getElementById("scan-result-card");
    if (!card) return;

    const nowTime = new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

    if (!member) {
        card.className = "scan-result-card invalid";
        card.innerHTML = `
            <div class="scan-card-body">
                <div class="avatar-lg" style="width:54px; height:54px; font-size:20px;">!</div>
                <div>
                    <span class="badge-role">Không hợp lệ • ${nowTime}</span>
                    <div style="font-size: 15.5px; font-weight: 700;">${statusLabel}</div>
                    <div style="font-size: 12px; opacity: 0.9; margin-top: 2px;">Vui lòng kiểm tra lại mã QR</div>
                </div>
            </div>
        `;
        return;
    }

    card.className = `scan-result-card ${statusType === "duplicate" ? "duplicate" : ""}`;
    card.innerHTML = `
        <div class="scan-card-status">
            <span>${statusLabel}</span>
            <span>${nowTime}</span>
        </div>
        <div class="scan-card-body">
            <div class="avatar-lg" style="width:58px; height:58px; font-size:22px;">
                ${renderAvatarHTML(member.avatar, member.fullName)}
            </div>
            <div style="min-width: 0; flex: 1;">
                <span class="badge-role">${member.level || "Thành viên"}</span>
                <div style="font-size: 16.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                    ${member.fullName}
                </div>
                <div style="font-size: 12.5px; opacity: 0.92; margin-top: 2px;">
                    ${member.position || "Chưa cập nhật chức vụ"}
                </div>
            </div>
        </div>
    `;
}

function handleScannedQR(scannedId) {
    if (isProcessingScan || !dashboardData) return;
    isProcessingScan = true;

    const frame = document.getElementById("zaloFrame");
    frame.classList.add("detected");
    setTimeout(() => frame.classList.remove("detected"), 350);

    const act = document.getElementById("activity-select").value;
    const member = (dashboardData.members || []).find(m => m.id.toLowerCase() === scannedId.toLowerCase());

    if (!member) {
        playBeep("error");
        renderScanResultCard(null, "invalid", "Mã QR không hợp lệ");
        setTimeout(() => { isProcessingScan = false; }, 1300);
        return;
    }

    if (member.role === "admin") {
        playBeep("error");
        renderScanResultCard(member, "duplicate", "Tài khoản Admin — Không cần điểm danh");
        setTimeout(() => { isProcessingScan = false; }, 1300);
        return;
    }

    const alreadyChecked = Boolean(dashboardData.todayAttendance[act]?.[member.id]);
    if (alreadyChecked) {
        playBeep("error");
        renderScanResultCard(member, "duplicate", `⚠ Đã điểm danh ${act} trước đó`);
        setTimeout(() => { isProcessingScan = false; }, 1200);
        return;
    }

    playBeep("success");
    renderScanResultCard(member, "success", `✓ Điểm danh ${act} thành công`);
    submitCheckIn(member.id, true);
    setTimeout(() => { isProcessingScan = false; }, 1300);
}

/* ================= TRANG 5: THỐNG KÊ TOÀN ĐOÀN ================= */
function buildAttendanceMatrixHTML(historyByAct) {
    const activities = ["HỌP", "SINH HOẠT", "VIỆC CHUNG"];
    const dateMap = {};

    activities.forEach(act => {
        const list = (historyByAct[act] || []).filter(item => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(item.date || "").trim()));
        list.forEach(item => {
            if (!dateMap[item.date]) {
                dateMap[item.date] = {
                    date: item.date,
                    dayOfWeek: item.dayOfWeek || item.day || "",
                    status: {}
                };
            }
            if (!dateMap[item.date].dayOfWeek && (item.dayOfWeek || item.day)) {
                dateMap[item.date].dayOfWeek = item.dayOfWeek || item.day;
            }
            dateMap[item.date].status[act] = item.present;
        });
    });

    const sortedRows = Object.values(dateMap).sort(
        (a, b) => parseVnDateToTimestamp(b.date) - parseVnDateToTimestamp(a.date)
    );

    if (sortedRows.length === 0) {
        return `
            <tr>
                <td colspan="4" style="padding: 28px 12px; color: var(--muted); font-size: 13px;">
                    Chưa có dữ liệu điểm danh nào
                </td>
            </tr>
        `;
    }

    const renderCell = (val) => {
        if (val === true) return `<span class="mx-badge mx-present" title="Có mặt">✓</span>`;
        if (val === false) return `<span class="mx-badge mx-absent" title="Vắng mặt">✕</span>`;
        return `<span class="mx-none" title="Không có hoạt động">—</span>`;
    };

    return sortedRows.map(row => `
        <tr>
            <td class="cell-date">
                <div class="cell-date-main">${row.date}</div>
                <div class="cell-date-sub">${formatDayViFull(row.dayOfWeek)}</div>
            </td>
            <td>${renderCell(row.status["HỌP"])}</td>
            <td>${renderCell(row.status["SINH HOẠT"])}</td>
            <td>${renderCell(row.status["VIỆC CHUNG"])}</td>
        </tr>
    `).join("");
}

let statsLevelFilter = "ALL";

function setStatsLevelFilter(level, btnEl) {
    statsLevelFilter = level;
    document.querySelectorAll("#stats-level-filters .filter-chip").forEach(btn => {
        btn.classList.remove("active");
    });
    if (btnEl) btnEl.classList.add("active");
    renderAllStats();
}

function renderAllStats() {
    if (!dashboardData) return;
    const kw = document.getElementById("stats-search").value.toLowerCase().trim();
    const summary = dashboardData.allHistorySummary || {};
    const activities = ["HỌP", "SINH HOẠT", "VIỆC CHUNG"];

    // Lập bản đồ tra cứu nhanh theo từng thành viên (loại bỏ admin)
    const memberMap = {};
    (dashboardData.members || []).forEach(m => {
        if (m.role === "admin") return;
        memberMap[m.id] = {
            id: m.id,
            fullName: m.fullName,
            level: m.level || "Thành viên",
            position: m.position || "",
            avatar: m.avatar || "",
            stats: {
                "HỌP": { present: 0, total: 0, records: [] },
                "SINH HOẠT": { present: 0, total: 0, records: [] },
                "VIỆC CHUNG": { present: 0, total: 0, records: [] }
            }
        };
    });

    activities.forEach(act => {
        (summary[act] || []).forEach(item => {
            if (memberMap[item.id]) {
                memberMap[item.id].stats[act] = {
                    present: item.presentCount,
                    total: item.totalSessions,
                    records: item.recent || []
                };
            }
        });
    });

    const filtered = Object.values(memberMap).filter(m => {
        const matchName = m.fullName.toLowerCase().includes(kw);
        const matchLevel = (statsLevelFilter === "ALL") ||
            (m.level.trim().toLowerCase() === statsLevelFilter.toLowerCase());
        return matchName && matchLevel;
    });

    const listEl = document.getElementById("all-stats-list");
    if (filtered.length === 0) {
        listEl.innerHTML = `
            <div class="card" style="text-align: center; color: var(--muted); font-size: 13px; padding: 24px 16px;">
                Không tìm thấy thành viên nào phù hợp
            </div>
        `;
        return;
    }

    listEl.innerHTML = filtered.map(m => `
        <div class="stats-member-card" onclick="openMemberStatsModal('${m.id}')">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
                <div style="display: flex; align-items: center; gap: 11px; min-width: 0;">
                    <div class="avatar-sm">${renderAvatarHTML(m.avatar, m.fullName)}</div>
                    <div style="min-width: 0;">
                        <div style="font-size: 14.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${m.fullName}</div>
                        <div style="font-size: 12px; color: var(--muted);">${m.level}${m.position ? ' • ' + m.position : ''}</div>
                    </div>
                </div>
                <span style="color: var(--muted); font-size: 16px; flex-shrink: 0;">›</span>
            </div>

            <div class="stats-badges-row">
                <div class="stat-pill-item">
                    Họp
                    <strong>${m.stats["HỌP"].present}/${m.stats["HỌP"].total} buổi</strong>
                </div>
                <div class="stat-pill-item">
                    Sinh hoạt
                    <strong>${m.stats["SINH HOẠT"].present}/${m.stats["SINH HOẠT"].total} buổi</strong>
                </div>
                <div class="stat-pill-item">
                    Việc chung
                    <strong>${m.stats["VIỆC CHUNG"].present}/${m.stats["VIỆC CHUNG"].total} buổi</strong>
                </div>
            </div>
        </div>
    `).join("");
}

function openMemberStatsModal(memberId) {
    if (!dashboardData) return;
    const member = (dashboardData.members || []).find(m => m.id === memberId);
    if (!member) return;

    const activities = ["HỌP", "SINH HOẠT", "VIỆC CHUNG"];
    const summary = dashboardData.allHistorySummary || {};
    const historyByAct = {};

    document.getElementById("ms-avatar").innerHTML = renderAvatarHTML(member.avatar, member.fullName);
    document.getElementById("ms-fullname").textContent = member.fullName;
    document.getElementById("ms-sub").textContent = `${member.level || "Thành viên"}${member.position ? " • " + member.position : ""}`;

    document.getElementById("ms-kpi-grid").innerHTML = activities.map(act => {
        const found = (summary[act] || []).find(x => x.id === memberId);
        const present = found ? found.presentCount : 0;
        const total = found ? found.totalSessions : 0;
        historyByAct[act] = found ? (found.recent || []) : [];
        return `
            <div class="kpi-box">
                <div class="kpi-box-title">${act}</div>
                <div class="kpi-box-val">${present}/${total}</div>
            </div>
        `;
    }).join("");

    document.getElementById("ms-matrix-body").innerHTML = buildAttendanceMatrixHTML(historyByAct);
    document.getElementById("member-stats-modal").classList.add("open");
}

function closeMemberStatsModal() {
    document.getElementById("member-stats-modal").classList.remove("open");
}

/* ================= TRANG 6: QUẢN TRỊ TÀI KHOẢN (XEM TRƯỚC -> SỬA SAU) ================= */
function getNextSequentialHtId() {
    const members = (dashboardData && dashboardData.members) || [];
    const usedNumbers = new Set();

    members.forEach(m => {
        const match = String(m.id || "").trim().toUpperCase().match(/^HT(\d+)$/);
        if (match) {
            usedNumbers.add(parseInt(match[1], 10));
        }
    });

    let nextNum = 1;
    while (usedNumbers.has(nextNum)) {
        nextNum++;
    }

    return "HT" + String(nextNum).padStart(2, "0");
}

function renderAdminUsers() {
    if (!dashboardData) return;
    const kw = document.getElementById("admin-search").value.toLowerCase().trim();
    const members = (dashboardData.members || []).filter(m =>
        m.fullName.toLowerCase().includes(kw) || m.username.toLowerCase().includes(kw)
    );

    document.getElementById("admin-user-list").innerHTML = members.map(m => `
        <div class="user-item" onclick='openUserModal(${JSON.stringify(m).replace(/'/g, "&#39;")})' style="cursor: pointer;">
            <div style="display: flex; align-items: center; gap: 11px;">
                <div class="avatar-sm">${renderAvatarHTML(m.avatar, m.fullName)}</div>
                <div>
                    <div style="font-size: 14px; font-weight: 600;">${m.fullName}</div>
                    <div style="font-size: 11.5px; color: var(--muted);">@${m.username} • ${m.level || 'Thành viên'} • ${m.position || 'Chưa có CV'}</div>
                </div>
            </div>
            <span class="status-tag" style="background: var(--primary-light); color: var(--primary); text-transform: uppercase;">${m.role}</span>
        </div>
    `).join("");
}

function openUserModal(user) {
    selectedAdminUser = user;
    const isNew = !user;

    document.getElementById("adm-is-new").value = isNew ? "1" : "0";
    document.getElementById("adm-id").value = isNew ? getNextSequentialHtId() : user.id;

    if (isNew) {
        // Nếu bấm "+ Thêm", mở thẳng Form tạo mới
        document.getElementById("modal-title").textContent = "Thêm thành viên mới";
        document.getElementById("adm-view-mode").style.display = "none";
        document.getElementById("adm-edit-mode").style.display = "block";
        fillAdminEditForm(null);
    } else {
        // Nếu bấm vào 1 thành viên có sẵn, mở Chế độ Xem chi tiết trước
        document.getElementById("modal-title").textContent = "Chi tiết thành viên";
        document.getElementById("adm-view-mode").style.display = "block";
        document.getElementById("adm-edit-mode").style.display = "none";

        document.getElementById("adm-v-avatar").innerHTML = renderAvatarHTML(user.avatar, user.fullName);
        document.getElementById("adm-v-role").textContent = (user.role || "user").toUpperCase();
        document.getElementById("adm-v-fullname").textContent = user.fullName;
        document.getElementById("adm-v-sub").textContent = `${user.level || "Thành viên"} • ${user.position || "Chưa cập nhật chức vụ"}`;

        document.getElementById("adm-v-username").textContent = "@" + user.username;
        document.getElementById("adm-v-patronday").textContent = user.patronDay || "Chưa cập nhật";
        document.getElementById("adm-v-gender").textContent = user.gender || "—";
        document.getElementById("adm-v-dob").textContent = user.dob || "Chưa cập nhật";
        document.getElementById("adm-v-phone").textContent = user.phone || "Chưa cập nhật";
        document.getElementById("adm-v-level").textContent = user.level || "—";
        document.getElementById("adm-v-position").textContent = user.position || "Chưa cập nhật";

        // Ẩn nút Xóa nếu đang xem chính tài khoản Admin đang đăng nhập
        document.getElementById("btn-delete-user").style.display =
            (user.id.toLowerCase() === currentUser.id.toLowerCase()) ? "none" : "inline-flex";
    }

    document.getElementById("user-modal").classList.add("open");
}

function fillAdminEditForm(user) {
    const isNew = !user;

    // Ẩn hoàn toàn trường Tên đăng nhập khi sửa; chỉ hiện khi tạo mới
    document.getElementById("adm-username-group").style.display = isNew ? "block" : "none";
    document.getElementById("adm-username").value = user ? user.username : "";

    // Đổi nhãn mật khẩu phù hợp giữa Tạo mới và Chỉnh sửa
    document.getElementById("adm-password-label").textContent = isNew
        ? "Mật khẩu khởi tạo (Mặc định 123456 nếu để trống)"
        : "Đổi mật khẩu mới (Để trống nếu giữ nguyên)";

    document.getElementById("adm-password").value = "";
    document.getElementById("adm-fullname").value = user ? user.fullName : "";
    document.getElementById("adm-patronday").value = user ? (user.patronDay || "") : "";
    document.getElementById("adm-gender").value = user ? user.gender : "Nam";
    document.getElementById("adm-dob").value = user ? user.dob : "";
    document.getElementById("adm-phone").value = user ? user.phone : "";
    document.getElementById("adm-level").value = user ? user.level : "Dự Trưởng";
    document.getElementById("adm-position").value = user ? user.position : "";
    document.getElementById("adm-role").value = user ? user.role : "user";
    document.getElementById("adm-avatar-b64").value = "";
    document.getElementById("adm-avatar-file").value = "";
}

function switchAdminModalToEdit() {
    document.getElementById("modal-title").textContent = "Chỉnh sửa thành viên";
    document.getElementById("adm-view-mode").style.display = "none";
    document.getElementById("adm-edit-mode").style.display = "block";
    fillAdminEditForm(selectedAdminUser);
}

function cancelAdminEdit() {
    if (!selectedAdminUser) {
        closeUserModal();
    } else {
        openUserModal(selectedAdminUser);
    }
}

function closeUserModal() {
    document.getElementById("user-modal").classList.remove("open");
    selectedAdminUser = null;
}

async function saveUserByAdmin() {
    const isNew = document.getElementById("adm-is-new").value === "1";
    const userData = {
        id: isNew ? getNextSequentialHtId() : document.getElementById("adm-id").value.trim(),
        username: document.getElementById("adm-username").value.trim(),
        password: document.getElementById("adm-password").value.trim(),
        fullName: document.getElementById("adm-fullname").value.trim(),
        patronDay: document.getElementById("adm-patronday").value.trim(),
        gender: document.getElementById("adm-gender").value,
        dob: document.getElementById("adm-dob").value.trim(),
        phone: document.getElementById("adm-phone").value.trim(),
        level: document.getElementById("adm-level").value,
        position: document.getElementById("adm-position").value.trim(),
        role: document.getElementById("adm-role").value,
        avatarBase64: document.getElementById("adm-avatar-b64").value
    };

    showToast("Đang lưu & đồng bộ 4 tab...", "loading", 0);
    const res = await callApi({
        action: "adminSaveUser",
        requesterId: currentUser.id,
        isNew: isNew,
        userData: userData
    });

    if (res.success) {
        closeUserModal();
        showToast(res.message, "success");
        refreshDashboard(false);
    } else {
        showToast(res.message, "error");
    }
}

async function deleteUserByAdmin() {
    const targetId = document.getElementById("adm-id").value.trim();
    const targetName = selectedAdminUser ? selectedAdminUser.fullName : "";
    if (!confirm(`Bạn có chắc chắn muốn xóa thành viên [${targetName}] khỏi toàn bộ hệ thống không?`)) return;

    showToast("Đang xóa thành viên...", "loading", 0);
    const res = await callApi({
        action: "adminDeleteUser",
        requesterId: currentUser.id,
        targetId: targetId
    });

    if (res.success) {
        closeUserModal();
        showToast(res.message, "success");
        refreshDashboard(false);
    } else {
        showToast(res.message, "error");
    }
}

window.addEventListener("DOMContentLoaded", () => {
    const container = document.querySelector(".main-container");
    const topBtn = document.getElementById("scroll-top-btn");
    if (!container || !topBtn) return;

    container.addEventListener("scroll", () => {
        if (container.scrollTop > 220) {
            topBtn.classList.add("show");
        } else {
            topBtn.classList.remove("show");
        }
    });
});

function scrollToTopAndSearch() {
    const container = document.querySelector(".main-container");
    if (container) {
        container.scrollTo({ top: 0, behavior: "smooth" });
    }
}

function togglePassword(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;

    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";

    btn.innerHTML = isHidden
        ? `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
               <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
               <line x1="1" y1="1" x2="23" y2="23"/>
           </svg>`
        : `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
               <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
               <circle cx="12" cy="12" r="3"/>
           </svg>`;
}

/* ================= TRANG 7: SINH NHẬT & BỔN MẠNG TRONG 30 NGÀY TỚI ================= */
let eventSubMode = "birthday";

function switchEventSubMode(mode) {
    eventSubMode = mode;
    document.getElementById("subtab-bday-btn").classList.toggle("active", mode === "birthday");
    document.getElementById("subtab-patron-btn").classList.toggle("active", mode === "patron");
    document.getElementById("events-birthday-box").style.display = (mode === "birthday") ? "block" : "none";
    document.getElementById("events-patron-box").style.display = (mode === "patron") ? "block" : "none";

    requestAnimationFrame(() => {
        document.querySelectorAll(".event-fit-name").forEach(el => fitSingleLineText(el, 14.5, 11.5));
    });
}

function renderUpcomingEvents() {
    if (!dashboardData) return;

    // Ưu tiên dùng celebrationMembers (có cho mọi role); fallback sang members nếu cache cũ
    const sourceList = dashboardData.celebrationMembers
        || (dashboardData.members || []).filter(m => m.role !== "admin");

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1; // 1 -> 12
    const todayZero = new Date(currentYear, now.getMonth(), now.getDate());
    const lastDayOfMonth = new Date(currentYear, currentMonth, 0).getDate();

    const monthRangeLabel = `Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear} (01/${String(currentMonth).padStart(2, "0")} – ${lastDayOfMonth}/${String(currentMonth).padStart(2, "0")})`;

    const monthBirthdays = [];
    const monthPatrons = [];

    sourceList.forEach(m => {
        // 1. Kiểm tra Sinh nhật trong tháng hiện tại
        const dobParts = String(m.dob || "").trim().split("/");
        if (dobParts.length >= 2) {
            const d = parseInt(dobParts[0], 10);
            const mo = parseInt(dobParts[1], 10);
            const y = dobParts.length === 3 ? parseInt(dobParts[2], 10) : null;

            if (mo === currentMonth && d >= 1 && d <= lastDayOfMonth) {
                const targetDate = new Date(currentYear, currentMonth - 1, d);
                const diffDays = Math.round((targetDate - todayZero) / (1000 * 60 * 60 * 24));
                const turningAge = (y && y > 1900 && y <= currentYear) ? (currentYear - y) : null;

                monthBirthdays.push({
                    member: m,
                    dayOfMonth: d,
                    dateLabel: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}`,
                    diffDays,
                    turningAge
                });
            }
        }

        // 2. Kiểm tra Ngày bổn mạng trong tháng hiện tại
        const patronParts = String(m.patronDay || "").trim().split("/");
        if (patronParts.length >= 2) {
            const d = parseInt(patronParts[0], 10);
            const mo = parseInt(patronParts[1], 10);

            if (mo === currentMonth && d >= 1 && d <= lastDayOfMonth) {
                const targetDate = new Date(currentYear, currentMonth - 1, d);
                const diffDays = Math.round((targetDate - todayZero) / (1000 * 60 * 60 * 24));

                monthPatrons.push({
                    member: m,
                    dayOfMonth: d,
                    dateLabel: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}`,
                    diffDays
                });
            }
        }
    });

    monthBirthdays.sort((a, b) => a.dayOfMonth - b.dayOfMonth);
    monthPatrons.sort((a, b) => a.dayOfMonth - b.dayOfMonth);

    const bdayCountEl = document.getElementById("bday-counter");
    const patronCountEl = document.getElementById("patron-counter");
    if (bdayCountEl) bdayCountEl.textContent = monthBirthdays.length;
    if (patronCountEl) patronCountEl.textContent = monthPatrons.length;

    const getStatusMeta = (diffDays) => {
        if (diffDays === 0) return { cls: "is-today", label: "Hôm nay!" };
        if (diffDays === 1) return { cls: "is-upcoming", label: "Ngày mai" };
        if (diffDays > 1) return { cls: "is-upcoming", label: `Còn ${diffDays} ngày` };
        if (diffDays === -1) return { cls: "is-past", label: "Hôm qua" };
        return { cls: "is-past", label: `Qua ${Math.abs(diffDays)} ngày` };
    };

    // Tách Tên Thánh & Họ Tên để hiển thị đầy đủ 100%, không bị cắt dấu "..."
    const buildNameBlockHTML = (fullName) => {
        const clean = String(fullName || "").trim();
        const words = clean.split(/\s+/);
        if (words.length >= 3) {
            const saint = words[0];
            const mainName = words.slice(1).join(" ");
            return `
                <div style="font-size: 11px; font-weight: 600; color: var(--primary); line-height: 1.2; margin-bottom: 1px;">
                    ${saint}
                </div>
                <div class="event-fit-name" style="font-size: 14.5px; font-weight: 700; white-space: nowrap; line-height: 1.25;">
                    ${mainName}
                </div>
            `;
        }
        return `
            <div class="event-fit-name" style="font-size: 14.5px; font-weight: 700; white-space: nowrap; line-height: 1.25;">
                ${clean}
            </div>
        `;
    };

    // Render danh sách Sinh nhật trong tháng
    const bdayListEl = document.getElementById("birthday-upcoming-list");
    if (bdayListEl) {
        const headerHtml = `<div style="font-size: 12px; font-weight: 600; color: var(--muted); margin: 0 2px 10px;">${monthRangeLabel}</div>`;
        if (monthBirthdays.length === 0) {
            bdayListEl.innerHTML = headerHtml + `
                <div class="card" style="text-align: center; color: var(--muted); font-size: 13px; padding: 26px 16px;">
                    Không có thành viên nào sinh nhật trong tháng ${currentMonth}
                </div>
            `;
        } else {
            bdayListEl.innerHTML = headerHtml + monthBirthdays.map(item => {
                const st = getStatusMeta(item.diffDays);
                return `
                    <div class="event-card ${st.cls}" style="gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                            <div class="avatar-sm" style="flex-shrink: 0;">${renderAvatarHTML(item.member.avatar, item.member.fullName)}</div>
                            <div style="min-width: 0; flex: 1;">
                                ${buildNameBlockHTML(item.member.fullName)}
                                <div style="font-size: 11.5px; color: var(--muted); margin-top: 2px; white-space: nowrap;">
                                    ${item.member.level || "Thành viên"}${item.turningAge ? ` • ${item.diffDays < 0 ? "Đã tròn" : "Tròn"} ${item.turningAge} tuổi` : ""}
                                </div>
                            </div>
                        </div>
                        <div class="event-date-box" style="flex-shrink: 0; text-align: right;">
                            <span class="event-date-pill" style="white-space: nowrap;">${item.dateLabel}</span>
                            <span class="event-countdown" style="white-space: nowrap;">${st.label}</span>
                        </div>
                    </div>
                `;
            }).join("");
        }
    }

    // Render danh sách Bổn mạng trong tháng
    const patronListEl = document.getElementById("patron-upcoming-list");
    if (patronListEl) {
        const headerHtml = `<div style="font-size: 12px; font-weight: 600; color: var(--muted); margin: 0 2px 10px;">${monthRangeLabel}</div>`;
        if (monthPatrons.length === 0) {
            patronListEl.innerHTML = headerHtml + `
                <div class="card" style="text-align: center; color: var(--muted); font-size: 13px; padding: 26px 16px;">
                    Không có thành viên nào bổn mạng trong tháng ${currentMonth}
                </div>
            `;
        } else {
            patronListEl.innerHTML = headerHtml + monthPatrons.map(item => {
                const st = getStatusMeta(item.diffDays);
                return `
                    <div class="event-card ${st.cls}" style="gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                            <div class="avatar-sm" style="flex-shrink: 0;">${renderAvatarHTML(item.member.avatar, item.member.fullName)}</div>
                            <div style="min-width: 0; flex: 1;">
                                ${buildNameBlockHTML(item.member.fullName)}
                                <div style="font-size: 11.5px; color: var(--muted); margin-top: 2px; white-space: nowrap;">
                                    ${item.member.level || "Thành viên"}
                                </div>
                            </div>
                        </div>
                        <div class="event-date-box" style="flex-shrink: 0; text-align: right;">
                            <span class="event-date-pill" style="white-space: nowrap;">${item.dateLabel}</span>
                            <span class="event-countdown" style="white-space: nowrap;">${st.label}</span>
                        </div>
                    </div>
                `;
            }).join("");
        }
    }

    // Tự động co nhẹ cỡ chữ nếu Họ & Tên vẫn dài hơn khung chứa trên màn hình nhỏ
    requestAnimationFrame(() => {
        document.querySelectorAll(".event-fit-name").forEach(el => {
            fitSingleLineText(el, 14.5, 11.5);
        });
    });
}

/* ================= ĐÓNG / MỞ HƯỚNG DẪN TẠI MÀN HÌNH ĐĂNG NHẬP ================= */
function toggleLoginGuide(show) {
    const modal = document.getElementById("login-guide-modal");
    if (!modal) return;
    if (show) {
        modal.classList.add("open");
    } else {
        modal.classList.remove("open");
    }
}

/* ================= TỰ ĐỘNG ĐÓNG MODAL KHI NHẤN RA KHOẢNG TRỐNG ================= */
window.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
        let downOnBackdrop = false;

        backdrop.addEventListener("pointerdown", (e) => {
            // Chỉ đánh dấu true nếu điểm chạm bắt đầu chính xác ở vùng nền tối bên ngoài
            downOnBackdrop = (e.target === backdrop);
        });

        backdrop.addEventListener("click", (e) => {
            if (!downOnBackdrop || e.target !== backdrop) return;
            downOnBackdrop = false;

            if (backdrop.id === "user-modal") closeUserModal();
            else if (backdrop.id === "crop-modal") closeCropModal();
            else if (backdrop.id === "member-stats-modal") closeMemberStatsModal();
            else backdrop.classList.remove("open");
        });
    });
});

window.addEventListener("resize", () => { const nameEl = document.getElementById("qr-card-fullname"); if (nameEl) fitSingleLineText(nameEl, 18, 12); });