# Phucboo Agents

Bộ AI Agent cá nhân chạy bằng Claude, giao diện "phòng chiếu" sáng/tối, tiếng Việt / English.

Website: **https://dinhtanphuc.github.io/web-profile-phucboo/**

> 📘 **Lần đầu cài đặt? Làm theo [docs/HUONG-DAN-CAI-DAT.md](docs/HUONG-DAN-CAI-DAT.md)**: hướng dẫn từng bước, có bảng xử lý lỗi.

## Các agent

| Nhóm | Agent | Ghi chú |
|---|---|---|
| Sáng tạo nội dung | Prompt Video, Prompt Ảnh, Kịch bản video ngắn | Chỉ cần API key Claude |
| | Higgsfield Studio | Tạo ảnh / video thật, cần kết nối Higgsfield |
| | Dựng video CapCut | Lên timeline, hướng dẫn CapCut, tải file phụ đề .srt |
| | Biên tập video nhanh | Đổi khung, chỉnh màu, zoom, tốc độ, chữ, logo, xuất MP4 ngay trong trình duyệt, miễn phí |
| | Tải video FB / TikTok / YouTube | Cần Worker (YouTube cần thêm cobalt) |
| Công việc | QC Test Case, Viết Bug Report, Trợ lý Jira | Đọc / tạo ticket khi có kết nối Jira |
| | Kiểm thử API, Viết test tự động, Dữ liệu test & SQL, Test plan & báo cáo, Phân tích log & lỗi | Bộ công cụ QC hằng ngày |
| | Dịch & Viết lại | |
| | IFD Test Case, IFD Tạo ticket, IFD Refine ticket | Nhập riêng từ file `ifd-agents.json` (xem bên dưới) |
| Thị trường & tài chính | Bản tin thị trường | Giá crypto realtime + bản tin AI tự cập nhật |
| | Phân tích thị trường | Chat, tự tìm tin mới trên web |
| Cá nhân | Sổ tay của tôi | Lưu link, môi trường test, ghi chú |
| | Học tiếng Anh | **Miễn phí** (Gemma 4 qua Cloudflare), có 🔊 nghe và 🎤 nói |
| | Trợ lý chung | |

Nhóm là dropdown: bấm tên nhóm để mở / thu gọn. Bấm ☆ để ghim agent lên đầu.

## Cấu trúc

```
index.html          Khung giao diện
assets/agents.js    Danh sách agent, nhóm, cấu hình chung   ← file bạn sửa nhiều nhất
assets/i18n.js      Chữ giao diện tiếng Việt / tiếng Anh
assets/app.js       Logic: chat, gọi Claude API, kết nối MCP, tải video
assets/style.css    Giao diện
worker/worker.js    Máy chủ Cloudflare: tải video + cầu nối Jira + MCP Higgsfield
```

## Cập nhật website

Repo → **Add file → Upload files** → kéo thả các file/thư mục trên (ghi đè file cũ) → **Commit changes**. Đợi 1–2 phút, Ctrl + F5.

## 1. API key Claude

Mở website → Cài đặt → dán Anthropic API key (https://console.anthropic.com/settings/keys). Key chỉ lưu trong trình duyệt. API tính phí theo lượng dùng, tách biệt với gói Claude Pro/Max; nên đặt spend limit.

## 2. Máy chủ Worker (Cloudflare, miễn phí)

Dùng cho: tải video FB/TikTok, kết nối Jira, kết nối Higgsfield.

1. https://dash.cloudflare.com → **Workers & Pages → Create → Start with Hello World!** → tên `phucboo-video` → **Deploy**.
2. **Edit code** → xoá code mẫu → dán toàn bộ `worker/worker.js` → **Deploy**.
3. Copy địa chỉ dạng `https://phucboo-video.<tên-bạn>.workers.dev`, dán vào `APP_CONFIG.downloaderApi` trong `assets/agents.js` (hoặc vào Cài đặt trên website).
4. Worker → **Settings → Variables and Secrets**, thêm:

| Tên | Loại | Giá trị |
|---|---|---|
| `ALLOWED_ORIGINS` | Text | `https://dinhtanphuc.github.io` |
| `HF_KEY` | Secret | `<Higgsfield key ID>:<Higgsfield key secret>` (tạo tại https://console.higgsfield.ai) |
| `HF_MCP_TOKEN` | Secret | Một chuỗi dài bất kỳ bạn tự đặt, ví dụ 40 ký tự ngẫu nhiên |
| Telegram, KV, Cron | | Xem mục 8 |

Sau khi thêm biến, bấm **Deploy** lại.

## 3. Kết nối Jira / Confluence

1. Tạo API token tại https://id.atlassian.com/manage-profile/security/api-tokens (chọn loại dành cho Rovo MCP, cấp quyền đọc/ghi Jira).
2. Admin Atlassian của công ty phải bật **API token authentication** cho Rovo MCP server. Nếu chưa bật, kết nối sẽ báo lỗi 401/403.
3. Website → Cài đặt → **Kết nối (MCP)** → nhập email Atlassian và token → Lưu.

Agent QC Test Case, Viết Bug Report, Trợ lý Jira và 3 agent IFD sẽ tự dùng Jira. Nút "Jira" phía trên ô nhập để bật/tắt cho từng cuộc trò chuyện. Mọi thao tác ghi (tạo, sửa, chuyển trạng thái) đều được agent cho xem trước và chờ bạn xác nhận.

> Token Jira lưu trong trình duyệt và đi qua Claude API → Worker của bạn → Atlassian. Không dùng trên máy dùng chung.

## 4. Kết nối Higgsfield

1. Cài Worker và 2 biến `HF_KEY`, `HF_MCP_TOKEN` ở bước 2.
2. Website → Cài đặt → Kết nối → Higgsfield → nhập đúng chuỗi `HF_MCP_TOKEN` → Lưu.
3. Chọn agent **Higgsfield Studio**, gõ yêu cầu. Ảnh/video kết quả hiện ngay trong chat (Higgsfield chỉ giữ file 7 ngày, nhớ tải về).

Công cụ: `generate_image` (Grok Image 2.0 hoặc Soul v2), `generate_video` (Cinema Studio 4.0, 4–30 giây), `check_generation`, `generate_custom` (gọi model Higgsfield bất kỳ theo model_id). Video tốn credit theo giây, xem giá trong Higgsfield Console.

## 5. Agent IFD SDLC (nội bộ, không đưa lên GitHub)

File `ifd-agents.json` chứa 3 agent dựa trên bộ skill IFD SDLC (generate-test-cases, create-ticket, refine-ticket). Đây là quy trình nội bộ Infodation, còn repo này công khai, nên **không upload file đó lên repo**. Thay vào đó:

Website → Cài đặt → **Nhập file JSON** → chọn `ifd-agents.json`. Các agent hiện trong nhóm Công việc, chỉ trên trình duyệt đó. Làm lại bước này trên máy khác.

Các agent IFD trong file:

| Agent | Theo skill | Ghi chú |
|---|---|---|
| IFD Test Case | generate-test-cases | Nút **📐 Luật team** để dán file luật của dự án. Dưới mỗi kết quả có **bộ kiểm tra định dạng iTMS** (tiêu đề Verify/Check, số bước = số kết quả, enum, 1 AC/TC, không dòng trống, ma trận truy vết), nút tải `testcases.md` / CSV, nút "Nhờ agent sửa lỗi" và lệnh cho Claude Code |
| IFD Tạo ticket | create-ticket | Chỉ tạo trên Jira sau khi bạn duyệt |
| IFD Refine ticket | refine-ticket | Chỉ sửa ticket sau khi bạn duyệt |
| IFD Spec drift | verify-spec-drift (a) | So `spec.md` với ticket Jira đọc trực tiếp, chỉ đọc. Kiểu (b) PR và (c) bản deploy chạy trong Claude Code |

Việc cần repo hoặc CLI vẫn làm trong Claude Code: phân tích regression từ code (`analyze-ticket`), validate + push iTMS (`qa-itms-push`), sửa test E2E trong repo (`fix-e2e-test`), drift kiểu (b)/(c). Agent "Viết test tự động" trên web đã áp đủ luật của fix-e2e-test khi bạn dán log vào.

## 6. CapCut

CapCut không có kết nối chính thức cho Claude. Agent "Dựng video CapCut" lên timeline, hướng dẫn từng thao tác và xuất file `.srt` (nút **Tải file .srt** trên khối phụ đề → CapCut: Văn bản → Nhập phụ đề).

Muốn Claude tự tạo bản nháp CapCut: dùng dự án cộng đồng **VectCutAPI** (https://github.com/sun-guannan/VectCutAPI) chạy trên máy tính cùng Claude Desktop hoặc Claude Code. Cách này cần Python, chạy cục bộ, nên không gắn được vào website.

## 7. Sổ tay của tôi

Dán link → (tuỳ chọn) đặt tên, thẻ, ghi chú → **Lưu vào sổ tay**. Tìm kiếm, lọc theo thẻ, ★ ghim lên đầu, **Mở ↗** một chạm.
Dữ liệu chỉ nằm trong trình duyệt. Muốn dùng trên máy khác: Cài đặt → **Xuất file JSON** rồi **Nhập file JSON** ở máy kia (file xuất gồm cả agent tự tạo và sổ tay). Không lưu mật khẩu trong sổ tay.

Link nội bộ (ví dụ Atlas autotest) có sẵn trong `ifd-agents.json`, nhập file đó là có, không cần đưa lên GitHub.

## 8. Bản tin thị trường (chế độ tiết kiệm)

| Phần | Nguồn | Chi phí |
|---|---|---|
| Giá BTC, ETH, SOL… từng giây | Binance | Miễn phí |
| **Dòng tin LIVE**, làm mới mỗi phút, chấm mức quan trọng 1–5 | RSS: Fed, Google News (Reuters, Bloomberg, AP…), CoinDesk, Cointelegraph, Decrypt, CNBC, BBC, Al Jazeera, qua Worker | Miễn phí |
| **Phân tích** (nhận định long/short, kịch bản, xác suất) | Claude Haiku đọc các tiêu đề đã có, không tìm web | Ước tính 1–2 xu/lần |
| **Tìm sâu** | Claude tự tìm web | Đắt hơn nhiều, chỉ dùng khi cần |
| **Báo Telegram** tin quan trọng | Worker tự quét mỗi phút, kể cả khi bạn tắt máy | Miễn phí (+ vài xu/tháng nếu bật Haiku lọc tin) |

Báo trên trình duyệt (nút 🔔) chỉ chạy khi tab đang mở. Muốn nhận tin mọi lúc, cài Telegram như dưới.

### Cài báo tin Telegram (khoảng 10 phút)

1. **Tạo bot**: trong Telegram, nhắn `@BotFather` → `/newbot` → đặt tên → nhận **token** dạng `123456:ABC…`. Mở bot vừa tạo, bấm **Start**.
2. **Tạo bộ nhớ KV**: Cloudflare → **Storage & Databases → KV → Create** → tên `phucboo-news`. Vào Worker → **Settings → Bindings → Add → KV namespace** → Variable name `NEWS_KV`, chọn `phucboo-news`.
3. **Thêm biến** (Worker → Settings → Variables and Secrets):
   - `TELEGRAM_BOT_TOKEN` (Secret): token ở bước 1
   - `ALERT_KEY` (Secret): một mật khẩu tự đặt
   - (tuỳ chọn) `ANTHROPIC_API_KEY` (Secret): để Claude Haiku đọc nội dung tin, lọc tin rác và viết tóm tắt tiếng Việt (ví dụ "Fed TĂNG lãi suất 0,25 điểm %"). Nên bật.
   - (tuỳ chọn) `ALERT_MIN_SCORE`: mặc định `5` = chỉ tin rất quan trọng; đặt `4` nếu muốn nhận nhiều hơn.
   Bấm **Deploy**.
4. **Lấy chat_id**: mở `https://<worker>/telegram/setup?key=<ALERT_KEY>` → copy `chat_id` → thêm biến `TELEGRAM_CHAT_ID` → **Deploy**.
5. **Gửi thử**: mở `https://<worker>/telegram/test?key=<ALERT_KEY>`, Telegram phải nhận tin ✅.
6. **Bật quét mỗi phút**: Worker → **Settings → Triggers → Cron Triggers → Add** → `* * * * *` → Save.

Lần quét đầu chỉ ghi nhớ tin cũ, không báo. Từ phút sau, tin mới đạt mức quan trọng sẽ về Telegram.

**Độ trễ thực tế**: thông cáo của Fed lên RSS gần như ngay khi công bố, Worker quét mỗi phút, nên thường nhận tin sau **1–3 phút**. Tin qua Google News có thể trễ 3–10 phút tuỳ báo. Chấm điểm dựa trên từ khoá (Fed tăng/giảm/giữ lãi suất, CPI, chiến tranh, hack sàn, ETF…), có Haiku lọc lại nếu bật `ANTHROPIC_API_KEY`.

Nếu Cloudflare báo vượt giới hạn CPU của gói miễn phí, giảm số nguồn có `fast: true` trong `worker.js` hoặc nâng gói 5 USD/tháng.

> Thông tin do máy tổng hợp, có thể sai hoặc chậm; xác suất là ước tính chủ quan. Không phải lời khuyên đầu tư.

## 9. Agent miễn phí (Học tiếng Anh)

Chạy bằng model mở **Gemma 4** trên Cloudflare Workers AI. Gói miễn phí cho **10.000 neurons/ngày** (reset 7h sáng giờ VN), đủ vài trăm lượt hỏi đáp ngắn mỗi ngày, không cần thẻ.

1. Worker → **Settings → Bindings → Add → Workers AI** → Variable name `AI` → **Deploy**.
2. Dán `worker/worker.js` mới (có endpoint `/ai/chat`) → **Deploy**.
3. Nên có biến `ALLOWED_ORIGINS = https://dinhtanphuc.github.io` để người khác không dùng ké hạn mức của bạn.

- 🔊 **Nghe**: đọc các câu tiếng Anh trong câu trả lời (bỏ qua câu sai ❌). Bôi đen một đoạn rồi bấm để nghe riêng đoạn đó. Dùng giọng có sẵn của trình duyệt, miễn phí.
- 🎤 **Nói**: bấm, nói tiếng Anh, chữ tự hiện vào ô nhập (Chrome / Edge). Bấm lần nữa để dừng rồi Gửi để được sửa.
- Agent nào cũng chuyển được sang miễn phí: **Sửa agent → Chạy bằng → Gemma miễn phí**. Model miễn phí yếu hơn Claude, hợp với việc nhẹ (học tiếng Anh, hỏi đáp chung); việc QC quan trọng nên giữ Claude.
- Đổi model: thêm biến `FREE_MODEL` (ví dụ `@cf/zai-org/glm-4.7-flash`). Danh sách model miễn phí: https://developers.cloudflare.com/workers-ai/models/

## 10. Tải YouTube (qua cobalt)

YouTube chặn tải tự động từ máy chủ đám mây rất gắt, nên Worker không tự lấy được. Website dùng **cobalt** (mã nguồn mở, https://github.com/imputnet/cobalt). Bản công khai `api.cobalt.tools` không cho dự án khác dùng, nên bạn cần **chạy một instance cobalt riêng**:

1. Cần một máy chạy Docker 24/7: VPS (ví dụ gói miễn phí Oracle Cloud) hoặc máy ở nhà + Cloudflare Tunnel để có địa chỉ HTTPS công khai.
2. Cài cobalt theo hướng dẫn chính thức: `docs/run-an-instance.md` trong repo cobalt. Nên bật API key để người lạ không dùng ké.
3. Nếu YouTube chặn IP máy chủ (lỗi `error.api.youtube.login` hoặc tương tự), cấu hình cookies theo tài liệu cobalt.
4. Worker → Settings → Variables: thêm `COBALT_API_URL` (ví dụ `https://cobalt.ten-ban.com`) và, nếu bật key, `COBALT_API_KEY` (Secret) → **Deploy**.

Sau đó dán link YouTube (video thường, Shorts, youtu.be) vào agent Tải video. Chọn chất lượng 720p – 4K – Max ở ô **YouTube**, nhận nút tải video và MP3. Link tải do cobalt tạo chỉ sống vài phút, nên bấm tải ngay.

Lưu ý: điều khoản của YouTube không cho phép tải video ngoài tính năng YouTube cung cấp. Nên dùng cho video của chính bạn hoặc video được phép dùng lại.

## Thêm agent mới

- Trên website: “＋ Tạo agent”, chọn nhóm và kết nối. Sao lưu: Cài đặt → Xuất file JSON.
- Cố định cho mọi thiết bị: thêm một khối `{ ... }` vào `assets/agents.js` (`group`: `creative` / `work` / `finance` / `personal`; `mcp`: `["jira"]` hoặc `["higgsfield"]`; `webSearch: true` để agent tự tìm trên web).

Link nhanh: `?agent=english-tutor`, `?lang=en`.

## Bảo mật

- Không dán API key, token, mật khẩu vào file trong repo.
- Không nhập key trên máy dùng chung. Xoá: Cài đặt → “Xoá toàn bộ dữ liệu”.
- Lỡ lộ key: thu hồi ngay trên trang của dịch vụ (Anthropic Console, Atlassian, Higgsfield Console) và tạo key mới.
