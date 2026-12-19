# TailRemote Mobile

**TailRemote Mobile** là ứng dụng điều khiển máy tính từ xa chuyên biệt cho **TailRemote v2.3.0** trên **iOS (`.ipa`)**, **Android (`.apk`)** và bản dự phòng **WASM PWA**, xây dựng theo kiến trúc **Tauri v2 Mobile** với lõi Rust dùng chung (`tailremote-core`), phản hồi xúc giác native (**CoreHaptics** trên iOS / **VibrationEffect** trên Android) và giải mã WebRTC phần cứng của WebView hệ thống.

**TailRemote Mobile** is a mobile-first remote desktop client for **TailRemote v2.3.0** targeting **iOS (`.ipa`)**, **Android (`.apk`)**, and a **WASM PWA** fallback. Built on **Tauri v2 Mobile** with a shared pure-Rust protocol/gesture engine (`tailremote-core`), native haptics (**CoreHaptics** on iOS, **VibrationEffect** on Android), and hardware-accelerated WebRTC video decoding via the system WebView.

---

## Ghi nhận nguồn & Bản quyền / Protocol Attribution & License

- **Giấy phép / License**: **GNU Affero General Public License v3.0 (AGPL-3.0)** — xem đầy đủ trong [`LICENSE`](./LICENSE).
- **Tương thích giao thức / Upstream Protocol Compatibility**: Tương thích 100% từng byte ở tầng gói tin nhị phân DataChannel (`0x01`–`0x06`), thông điệp điều khiển JSON và REST signaling API (`/api/status`, `/api/offer`, `/api/displays`, `/api/clipboard`, `/api/auth`) với **[`LewisOrton/tailremote`](https://github.com/LewisOrton/tailremote)** (TailRemote v2.3.0, giấy phép AGPL-3.0).
- **Phương pháp chuyển đổi / Porting Methodology**: Lõi `crates/tailremote-core` được phát triển và kiểm chứng đối chiếu từng byte theo phương pháp **`rust-anything`** ([`erkamyaman/rust-anything`](https://github.com/erkamyaman/rust-anything)): thu thập vector input/output thực tế từ web client gốc của TailRemote v2.3.0 (`fixtures/*.json`) và chạy replay test tự động trong Rust (`crates/tailremote-core/tests/fixture_replay.rs`).

---

## Tính năng nổi bật / Key Features

### 1. Điều khiển chạm trực tiếp & Kính lúp chính xác / Direct Touch & 2.5x Precision Loupe
- **Direct Touch mặc định (Direct Touch Default)**:
  - 1 chạm = Click trái đúng tọa độ ngón tay; chạm đúp = Double-click.
  - Nhấn giữ **0.35s** = Vòng phản hồi xúc giác (**CoreHaptics** trên iOS / **VibrationEffect** trên Android); nhả tay ngay để **Click chuột phải**.
  - Rê nhẹ khi đang giữ = Kích hoạt **Kính lúp chính xác 2.5x (Precision Loupe)** phóng to vùng dưới đầu ngón tay kèm tâm chữ thập từng pixel, nhả tay để **Click trái chính xác**. Chạm thêm ngón thứ 2 để hủy kính lúp ngay lập tức.
  - 2 ngón trượt = Cuộn mượt; chụm/mở 2 ngón = Zoom cận cảnh; 3 ngón = Lia màn hình (Pan).
- **Chuyển nhanh Direct Touch ↔ Trackpad**: Nút pill nổi nhỏ cho phép chuyển đổi tức thì giữa chạm trực tiếp (ẩn con trỏ che màn hình) và chế độ Trackpad gia tốc tương đối.

### 2. Hiển thị thông minh theo hướng xoay / Orientation-Aware Display
- **Chế độ ngang (Landscape)**: Tràn viền 100% (`100dvw × 100dvh`, `viewport-fit=cover`), ẩn thanh hệ thống khi chạy native mobile, không hiển thị hình con trỏ che video ở chế độ Direct Touch.
- **Chế độ dọc (Portrait)**:
  - **Zoom-to-Read** phóng to và kéo lia mượt.
  - **Màn hình ảo 1 chạm (`/api/displays`)**: Tự tính độ phân giải khớp tỉ lệ điện thoại (bảo đảm cạnh ngắn `>= 640px`, số chẵn theo chuẩn Host Windows/Linux/macOS), tạo hoặc điều chỉnh kích thước Virtual Display qua `POST /api/displays` và `POST /api/displays/{id}/mode`.
  - **Auto-Pan**: Tự động trượt khung hình lên theo `window.visualViewport` khi mở bàn phím ảo để vùng nhập liệu không bị che khuất.

### 3. Thanh phím tắt nổi / Floating Quick Dock (+ Media / YouTube Mode)
- Vuốt cạnh hoặc chạm pill để mở **Floating Quick Dock** với các phím nhanh:
  - `Play/Pause (Space)`, `Vol -`, `Vol +`, `Esc`, `Alt+Tab`, `Ctrl+C`, `Ctrl+V`, `Ctrl+W`, `Win`, `Enter`.
- Nút chuyển 1 chạm sang chế độ **Media / YouTube**:
  - `-10s (J)`, `+10s (L)`, `Play/Pause (Space)`, `Vol -`, `Vol +`, `Fullscreen (F)`.

### 4. Nhập tiếng Việt Telex / VNI mượt mà / Composition-Safe Vietnamese IME Bar
- Ô nhập văn bản cục bộ sử dụng bàn phím Telex/VNI chuẩn của iOS và Android, **không** cắt ngang quá trình biến đổi dấu (`isComposing` / `insertReplacementText`), chuẩn hóa chuỗi sang Unicode **NFC** (`unicode-normalization`) trước khi gửi qua DataChannel `{"type":"text",...}` (hoặc `POST /api/clipboard` + `Ctrl+V` ở chế độ Clipboard Paste) để không lỗi dấu trên Windows Host.

---

## Kiến trúc dự án / Architecture

```text
tailremote_mobile/
├── crates/
│   ├── tailremote-core/     # Lõi Rust thuần: protocol (0x01..0x06), gesture, loupe 2.5x, viewport, clipboard_ime, displays
│   └── tailremote-wasm/     # Binding wasm-bindgen cho bản dự phòng WASM PWA
├── fixtures/                # Vector input/output trích từ TailRemote v2.3.0 (rust-anything)
├── scripts/
│   ├── capture_fixtures.mjs # Thu thập fixture từ web client gốc của TailRemote
│   ├── build_wasm.mjs       # Biên dịch crates/tailremote-wasm -> web/pkg/
│   └── mock_host.mjs        # Mock server TailRemote v2.3.0 cho kiểm thử tự động
├── web/                     # Giao diện HTML/CSS/JS + PWA (manifest.webmanifest, sw.js, pkg/)
├── src-tauri/               # Tauri v2 Mobile shell + Rust signaling proxy (Origin & Cookie jar) + plugin haptics
│   └── plugins/tauri-plugin-tailremote-haptics/  # Swift (CoreHaptics) & Kotlin (VibrationEffect/WindowInsets)
├── tests/                   # Bộ kiểm thử Playwright UI & tương thích Host
└── .github/workflows/       # CI, Build Android (.apk), Build iOS unsigned (.ipa)
```

---

## Kiểm thử & Biên dịch cục bộ / Local Build & Test

### Yêu cầu / Prerequisites
- **Rust** (`stable` + target `wasm32-unknown-unknown`)
- **Node.js 22+** & **npm**
- **`wasm-pack`** (hoặc `wasm-bindgen-cli` khớp phiên bản trong `Cargo.lock`)

### 1. Chạy unit test & fixture replay (`rust-anything`)
```bash
cargo test -p tailremote-core --all-targets
```

### 2. Biên dịch WASM PWA dự phòng
```bash
node scripts/build_wasm.mjs
```
Sau khi build xong, thư mục `web/` (bao gồm `web/pkg/`) là bản **WASM PWA** hoàn chỉnh.

> **Lưu ý về Same-Origin / CORS khi dùng bản WASM PWA**:
> TailRemote Host v2.3.0 kiểm tra chặt `Origin` trên các request `POST`/`DELETE` và không gửi header `Access-Control-Allow-Origin`. Khi dùng WASM PWA trên trình duyệt, hãy truy cập qua cùng origin (hoặc reverse proxy cùng domain/port với TailRemote Host). Với kết nối trực tiếp từ thiết bị di động mọi nguồn, hãy dùng bản **Native Tauri (`.ipa` / `.apk`)** tích hợp Rust HTTP signaling proxy.

### 3. Kiểm tra Tauri Rust & chạy Playwright UI tests
```bash
cargo check --manifest-path src-tauri/Cargo.toml
npm ci   # hoặc npm install
npx playwright install --with-deps chromium
npx playwright test --config tests/playwright.config.mjs
```

---

## Đóng gói & Cài đặt lên điện thoại / Build & Sideload Guide

### GitHub Actions (Tự động build đa nền tảng)
Repo đi kèm 3 workflow trong `.github/workflows/`:
1. **`ci.yml`**: Chạy `cargo test -p tailremote-core --all-targets`, `node scripts/build_wasm.mjs`, `cargo check --manifest-path src-tauri/Cargo.toml`, Playwright tests và xuất artifact `tailremote-wasm-pwa`.
2. **`build-android.yml`**: Cài Android SDK/NDK, chạy `npx tauri android init --ci`, vá `AndroidManifest.xml` (`usesCleartextTraffic="true"`, `VIBRATE`, `hardwareAccelerated="true"`, `adjustResize`), build APK qua `npx tauri android build --apk --debug` và xuất artifact `tailremote-android-apk`.
3. **`build-ios.yml`**: Chạy trên `macos-latest`, chạy `npx tauri ios init --ci`, vá `Info.plist` (`NSLocalNetworkUsageDescription`, `NSAllowsLocalNetworking = true`), build unsigned `.app` bằng `xcodebuild` (`CODE_SIGN_IDENTITY="" CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO`), đóng gói `Payload/*.app` thành `TailRemote-Mobile-unsigned.ipa` và xuất artifact `tailremote-ios-unsigned-ipa`.

### Cài đặt trên Android (`.apk`)
1. Tải artifact **`tailremote-android-apk`** từ tab **Actions** trên GitHub (hoặc build cục bộ bằng `npx tauri android build --apk --debug`).
2. Chuyển file `.apk` (ví dụ `app-universal-debug.apk`) vào điện thoại Android, bật **Install unknown apps** và cài đặt trực tiếp.

### Cài đặt trên iOS (`.ipa` qua Sideloadly / AltStore / TrollStore)
1. Tải artifact **`tailremote-ios-unsigned-ipa`** (`TailRemote-Mobile-unsigned.ipa`) từ tab **Actions** trên GitHub.
2. **Sideloadly (Windows / macOS)**:
   - Mở **Sideloadly**, kết nối iPhone/iPad qua USB (hoặc Wi-Fi sync).
   - Kéo thả `TailRemote-Mobile-unsigned.ipa` vào Sideloadly, nhập Apple ID để ký miễn phí (7 ngày) hoặc chứng chỉ developer, bấm **Start**.
   - Trên iPhone: vào **Settings → General → VPN & Device Management**, chọn **Trust** chứng chỉ Apple ID.
3. **AltStore / SideStore**:
   - Chép `TailRemote-Mobile-unsigned.ipa` vào Files trên iPhone, mở bằng **AltStore / SideStore** để tự ký và tự gia hạn qua Wi-Fi.
4. **TrollStore** (thiết bị hỗ trợ CoreTrust):
   - Mở `TailRemote-Mobile-unsigned.ipa` bằng **TrollStore** để cài vĩnh viễn không cần gia hạn.

---

## Kết nối lần đầu / Quick Start
1. Đảm bảo **TailRemote Host v2.3.0** đang chạy trên PC (qua Tailscale Serve như `https://<machine>.ts.net:7443` hoặc mạng LAN `http://<ip>:7444`).
2. Mở **TailRemote Mobile**, nhập URL Host (nếu dùng Direct LAN, nhập passcode để xác thực `POST /api/auth`).
3. Chạm màn hình để bắt đầu điều khiển bằng **Direct Touch**; giữ 0.35s để mở vòng rung chuột phải hoặc rê nhẹ để kích hoạt **Precision Loupe 2.5x**.
