# Hướng dẫn cài đặt chi tiết — Phucboo Agents

Tài liệu này hướng dẫn từng bước, theo thứ tự. **Phần 1 là bắt buộc** và mở khoá nhiều tính năng nhất. Các phần sau làm khi bạn cần tính năng đó.

| Phần | Mở khoá tính năng | Thời gian | Chi phí |
|---|---|---|---|
| 0. API key Claude | Tất cả agent chat (trừ Học tiếng Anh) | 3 phút | Theo lượng dùng |
| **1. Cloudflare Worker** | Tải video TikTok / Facebook, Dòng tin thị trường LIVE | 5–10 phút | Miễn phí |
| 2. Workers AI | Agent Học tiếng Anh miễn phí | 2 phút | Miễn phí |
| 3. Telegram | Báo tin thị trường quan trọng về điện thoại | 10 phút | Miễn phí |
| 4. Jira | Agent QC đọc / tạo ticket | 5 phút | Miễn phí |
| 5. Higgsfield | Tạo ảnh / video thật | 5 phút | Theo credit Higgsfield |
| 6. YouTube | Tải video YouTube trên máy tính | 10 phút | Miễn phí, cần Node.js 24 + Git |

> Giao diện Cloudflare thỉnh thoảng đổi tên nút. Nếu không thấy đúng chữ trong hướng dẫn, tìm nút có ý nghĩa tương tự.

---

## Phần 0 — API key Claude

1. Vào https://console.anthropic.com → đăng nhập.
2. **Settings → API keys → Create key** → đặt tên `phucboo-agents` → copy key (dạng `sk-ant-…`). Key chỉ hiện **một lần**.
3. **Settings → Limits**: đặt giới hạn chi tiêu hằng tháng (ví dụ 10 USD) để không bị bất ngờ.
4. Mở website https://dinhtanphuc.github.io/web-profile-phucboo/ → **⚙︎ Cài đặt** → dán key vào ô *Anthropic API key* → **Lưu cài đặt**.

Key chỉ lưu trong trình duyệt của bạn. **Không bao giờ** dán key vào file trong repo.

---

## Phần 1 — Cloudflare Worker (bắt buộc)

Worker là một máy chủ nhỏ, miễn phí, chạy trên Cloudflare. Nó làm những việc mà website tĩnh trên GitHub không tự làm được: lấy video, đọc tin RSS, làm cầu nối tới Jira / Higgsfield / AI miễn phí.

### 1.1. Tạo tài khoản

1. Vào https://dash.cloudflare.com/sign-up → đăng ký bằng email (không cần thẻ).
2. Xác nhận email.

### 1.2. Tạo Worker

1. Menu bên trái: **Compute (Workers) → Workers & Pages**.
2. Bấm **Create** (hoặc *Create application*).
3. Chọn **Start with Hello World!** → **Get started**.
4. Ô *Worker name*: gõ `phucboo-video` → **Deploy**.
5. Lần đầu, Cloudflare có thể hỏi bạn chọn **subdomain workers.dev** (ví dụ `phucboo`). Chọn một tên, xác nhận.

### 1.3. Dán code

1. Sau khi Deploy, bấm **Edit code** (hoặc *Continue to project → Edit code*).
2. Bên trái là file `worker.js` (có thể tên `index.js`). Bấm vào file, **Ctrl + A** rồi **Delete** để xoá hết code mẫu.
3. Mở file [`worker/worker.js`](../worker/worker.js) trong repo này trên GitHub → bấm nút **Copy raw file** (biểu tượng 2 tờ giấy ở góc phải khung code).
4. Quay lại Cloudflare, **Ctrl + V** dán vào.
5. Bấm **Deploy** (góc trên bên phải) → **Save and deploy**.

### 1.4. Lấy địa chỉ Worker và kiểm tra

1. Địa chỉ có dạng `https://phucboo-video.<subdomain>.workers.dev` (hiện ở đầu trang Worker, mục *Domains & Routes*).
2. Mở địa chỉ đó trên trình duyệt. Thấy dòng có `"service":"phucboo-video"` là chạy đúng.
3. Thử thêm `…workers.dev/news`: thấy danh sách tin (`"items": [...]`) là phần tin tức chạy được. Mục `"feeds"` cho biết nguồn nào lấy được (`"ok": true`) và nguồn nào lỗi.

### 1.5. Chỉ cho website của bạn dùng Worker

1. Trong Worker: **Settings → Variables and Secrets → + Add**.
2. Type: **Text**. Variable name: `ALLOWED_ORIGINS`. Value: `https://dinhtanphuc.github.io`
3. Bấm **Deploy** (hoặc *Save*).

### 1.6. Gắn Worker vào website

Chọn **một** trong hai cách:

- **Cách nhanh (chỉ trình duyệt đang dùng):** website → ⚙︎ Cài đặt → ô *Địa chỉ máy chủ Worker* → dán địa chỉ ở bước 1.4 → Lưu.
- **Cách cố định (mọi máy đều có, khuyên dùng):** trên GitHub mở `assets/agents.js` → bấm biểu tượng bút chì ✏️ (Edit) → kéo xuống cuối file, sửa:
  ```js
  window.APP_CONFIG = {
    downloaderApi: "https://phucboo-video.<subdomain>.workers.dev"
  };
  ```
  → **Commit changes**. Đợi 1–2 phút, Ctrl + F5. (Địa chỉ Worker không phải bí mật, để công khai được.)

### 1.7. Thử

- Agent **Tải video FB / TikTok / YouTube** → dán link TikTok → **Lấy video** → có nút *Video không logo (HD)*.
- Agent **Bản tin thị trường** → khung *Dòng tin LIVE* có tin, tự làm mới mỗi phút.

✅ Xong Phần 1.

---

## Phần 2 — Workers AI (agent Học tiếng Anh miễn phí)

1. Trong Worker: **Settings → Bindings → + Add binding**.
2. Chọn **Workers AI** → Variable name: `AI` → **Add binding** → **Deploy**.
3. Website → agent **Học tiếng Anh** → nhãn trên cùng hiện *Gemma 4 · miễn phí* → gõ thử một câu.

Hạn mức miễn phí: 10.000 neurons/ngày, reset 7h sáng giờ Việt Nam. Hết hạn mức thì website báo rõ.

---

## Phần 3 — Báo tin quan trọng qua Telegram

### 3.1. Tạo bot

1. Mở Telegram, tìm **@BotFather** → bấm *Start*.
2. Gõ `/newbot` → đặt tên hiển thị (ví dụ `Phucboo Market`) → đặt username kết thúc bằng `bot` (ví dụ `phucboo_market_bot`).
3. BotFather gửi **token** dạng `123456789:AAH…`. Copy lại.
4. Bấm vào link bot vừa tạo → bấm **Start** (bắt buộc, nếu không bot không nhắn cho bạn được).

### 3.2. Tạo bộ nhớ KV

1. Cloudflare, menu trái: **Storage & Databases → Workers KV** (hoặc *KV*) → **Create** (*Create namespace*).
2. Tên: `phucboo-news` → **Create**.
3. Quay lại Worker: **Settings → Bindings → + Add binding → KV namespace**.
4. Variable name: `NEWS_KV`, chọn namespace `phucboo-news` → **Add binding** → **Deploy**.

### 3.3. Thêm biến

Worker → **Settings → Variables and Secrets → + Add**, thêm lần lượt:

| Type | Name | Value |
|---|---|---|
| Secret | `TELEGRAM_BOT_TOKEN` | token ở bước 3.1 |
| Secret | `ALERT_KEY` | một mật khẩu tự đặt, ví dụ `tin-nong-2026-abc` |
| Secret (tuỳ chọn, nên có) | `ANTHROPIC_API_KEY` | API key Claude, để Claude Haiku đọc tin, lọc tin rác và tóm tắt tiếng Việt |
| Text (tuỳ chọn) | `ALERT_MIN_SCORE` | `5` = chỉ tin rất quan trọng (mặc định); `4` = nhiều tin hơn |

→ **Deploy**.

### 3.4. Lấy chat_id

1. Mở: `https://phucboo-video.<subdomain>.workers.dev/telegram/setup?key=<ALERT_KEY>`
2. Kết quả có dòng `"chat_id": 123456789`. Copy số đó.
   (Trống? Nhắn `/start` cho bot rồi tải lại trang.)
3. Thêm biến **Text** `TELEGRAM_CHAT_ID` = số vừa copy → **Deploy**.

### 3.5. Gửi thử

Mở `…workers.dev/telegram/test?key=<ALERT_KEY>` → Telegram nhận tin ✅ là đúng.

### 3.6. Bật quét mỗi phút

1. Worker → **Settings → Trigger events** (hoặc *Triggers*) → **+ Add → Cron Triggers**.
2. Chọn kiểu *Cron expression*, nhập `* * * * *` (mỗi phút) → **Add**.

Lần quét đầu chỉ ghi nhớ tin cũ, không báo. Từ phút sau, tin quan trọng mới sẽ về Telegram, thường trễ 1–3 phút so với lúc công bố (tin qua Google News có thể 3–10 phút).

---

## Phần 4 — Jira / Confluence

1. Hỏi admin Atlassian của công ty: **Rovo MCP server đã bật đăng nhập bằng API token chưa?** Chưa bật thì kết nối sẽ báo lỗi 401/403.
2. Vào https://id.atlassian.com/manage-profile/security/api-tokens → **Create API token** (chọn loại dùng cho Rovo MCP, cấp quyền Jira / Confluence) → copy.
3. Website → ⚙︎ Cài đặt → khung **Kết nối (MCP)** → *Jira / Confluence*: nhập email công ty và token → Lưu. Trạng thái đổi thành *Đã sẵn sàng*.
4. Thử: agent **Trợ lý Jira** → "Các ticket đang giao cho mình".

Phần này cần Phần 1 (Worker làm cầu nối) và Phần 0.

---

## Phần 5 — Higgsfield (tạo ảnh / video thật)

1. Vào https://console.higgsfield.ai → tạo API key → copy **Key ID** và **Key Secret**.
2. Worker → **Variables and Secrets**, thêm:
   - Secret `HF_KEY` = `<Key ID>:<Key Secret>` (nối bằng dấu hai chấm)
   - Secret `HF_MCP_TOKEN` = một chuỗi dài tự đặt (ví dụ 32 ký tự ngẫu nhiên)
   → **Deploy**.
3. Website → Cài đặt → Kết nối → *Higgsfield* → nhập đúng chuỗi `HF_MCP_TOKEN` → Lưu.
4. Thử: agent **Higgsfield Studio** → "Tạo ảnh hũ ô mai Tết trên mâm gỗ".

Video tốn credit theo giây. Kết quả trên Higgsfield chỉ giữ 7 ngày, nhớ tải về.

---

## Phần 6 — Tải YouTube (chạy cobalt trên máy tính, không cần Docker)

YouTube chặn tải từ máy chủ đám mây, nên website gọi thẳng **cobalt** (công cụ tải mã nguồn mở) chạy ngay trên máy tính của bạn. Không cần Docker, không cần Cloudflare Tunnel. Dùng IP mạng nhà nên ít bị YouTube chặn.

**Cài một lần**

1. Cài **Node.js 24** (không dùng bản mới hơn, cobalt chưa hỗ trợ): https://nodejs.org/dist/latest-v24.x/ → tải file `node-v24.x.x-x64.msi` → Next đến hết. Node.js 22 cũng được.
2. Cài **Git**: https://git-scm.com/download/win → Next đến hết.
3. Tải file [`tools/start-cobalt.bat`](../tools/start-cobalt.bat) trong repo (nút *Download raw file*), để ở Desktop cho tiện.

**Mỗi lần muốn tải YouTube**

1. Nhấp đúp `start-cobalt.bat`. Lần đầu mất 1–3 phút để tải cobalt và cài thư viện; từ lần sau vài giây.
2. Đợi cửa sổ hiện chữ **cobalt API** và `url: http://localhost:9000/`. **Giữ cửa sổ mở.**
3. Mở website → agent **Tải video FB / TikTok / YouTube** → dán link YouTube → chọn chất lượng → **Lấy video**.
4. Lần đầu Chrome có thể hỏi cho phép trang *truy cập thiết bị trong mạng cục bộ* → bấm **Cho phép**.
5. Tải xong, đóng cửa sổ cobalt là tắt.

**Lưu ý**

- Chỉ tải được trên **chính máy đang chạy cobalt**. Điện thoại hay máy khác không dùng được cách này.
- cobalt chỉ nghe trên máy bạn (127.0.0.1), máy khác trong mạng không gọi vào được.
- Muốn cập nhật cobalt khi YouTube đổi hệ thống: xoá thư mục `%USERPROFILE%\cobalt` rồi chạy lại file `.bat`.
- Gặp lỗi `error.api.youtube.login` hoặc tương tự: YouTube đòi đăng nhập với video đó (video giới hạn tuổi, riêng tư, hoặc tạm chặn). Thử video khác hoặc thử lại sau.
- Điều khoản của YouTube không cho phép tải video ngoài tính năng YouTube cung cấp. Dùng cho video của chính bạn hoặc video được phép dùng lại. Video của chính bạn còn tải được chính thức trong YouTube Studio → Nội dung → ⋮ → Tải xuống.

**Nâng cao (máy chủ chạy 24/7):** nếu sau này có VPS chạy Docker, xem README mục 10 để Worker dùng cobalt trên VPS (thêm biến `COBALT_API_URL`, `COBALT_API_KEY`). Website ưu tiên cobalt trên máy, không có mới dùng qua Worker.

---

## Cập nhật Worker sau này

Mỗi khi `worker/worker.js` trong repo có bản mới: lặp lại **bước 1.3** (Edit code → xoá hết → dán code mới → Deploy). Biến, binding, cron **được giữ nguyên**, không phải làm lại.

---

## Gặp lỗi?

| Hiện tượng | Nguyên nhân thường gặp | Cách sửa |
|---|---|---|
| Website vẫn báo "Chưa có máy chủ tải video" | Chưa gắn địa chỉ Worker | Làm bước 1.6, rồi Ctrl + F5 |
| "Máy chủ từ chối website này" | `ALLOWED_ORIGINS` sai | Phải đúng `https://dinhtanphuc.github.io`, không có `/` ở cuối, không có `/web-profile-phucboo` |
| Mở địa chỉ Worker thấy "Hello World!" | Chưa dán code hoặc chưa Deploy | Làm lại bước 1.3 |
| Học tiếng Anh báo "Worker chưa gắn Workers AI" | Thiếu binding | Làm Phần 2, tên binding phải đúng `AI` |
| Telegram không nhận gì | Thiếu `TELEGRAM_CHAT_ID`, chưa bấm Start với bot, hoặc chưa có cron | Làm lại 3.1 bước 4, 3.4, 3.6; thử `/telegram/test` |
| Cloudflare báo "Exceeded CPU" | Gói miễn phí giới hạn CPU | Giảm số nguồn tin `fast: true` trong `worker.js` |
| Jira lỗi 401 / 403 | Token sai, hoặc công ty chưa bật API token cho Rovo MCP | Tạo lại token; hỏi admin |
| Higgsfield báo thiếu `HF_KEY` | Chưa thêm biến hoặc chưa Deploy lại | Làm lại Phần 5 bước 2 |

Vẫn kẹt: chụp màn hình trang Cloudflare (che các giá trị Secret) và gửi cho Claude.
