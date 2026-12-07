# SAPI

SAPI hỗ trợ đọc ảnh hóa đơn, kiểm tra và đối chiếu hàng hóa, sau đó tạo phiếu nhập trên KiotViet. Người dùng kiểm tra dữ liệu trước khi xác nhận.

## Yêu cầu

- Node.js, npm và PostgreSQL.
- Một database đã có schema nghiệp vụ SAPI. Các migration trong backend chạy khi khởi động nhưng yêu cầu các bảng nghiệp vụ cơ sở đã tồn tại; database rỗng chưa đủ.
- API key Gemini và tài khoản KiotViet có quyền API để sử dụng các chức năng tích hợp.

## Cấu hình và chạy trên Windows

1. Khởi động PostgreSQL và chuẩn bị database SAPI.
2. Mở PowerShell trong thư mục `backend`, tạo cấu hình:

   `Copy-Item .env.example .env`

3. Mở `.env`, điền thông tin PostgreSQL. Chạy lệnh sau hai lần để tạo hai giá trị riêng, rồi điền lần lượt vào `SESSION_SECRET` và `INTEGRATION_ENCRYPTION_KEY`:

   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

   Giữ cố định khóa mã hóa sau khi lưu kết nối; đổi khóa sẽ khiến dữ liệu kết nối cũ không giải mã được. Không chia sẻ `.env`.

4. Chạy `npm install`, rồi `npm start`.
5. Mở http://localhost:3000, đăng ký hoặc đăng nhập và cấu hình Gemini, KiotViet trong ứng dụng.

Giữ terminal mở khi sử dụng; nhấn Ctrl+C để dừng. Backend phục vụ cả frontend và API. Các tùy chọn khác nằm trong `backend/.env.example`.
