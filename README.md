# ResetDopamine — Ứng dụng Local Cai Nghiện Dopamine Nhanh & Đếm Ngày Không Goon

Ứng dụng chạy 100% cục bộ trên máy tính của bạn (không gửi dữ liệu ra ngoài, không cần cài đặt thư viện bên thứ 3).

## Cách chạy
1. Nhấp đúp vào file `start.bat`, **hoặc** mở Terminal tại thư mục `c:\FixAttentionSpan` và chạy:
   ```powershell
   python server.py
   ```
2. Trình duyệt sẽ tự động mở địa chỉ `http://127.0.0.1:8765`.
3. Toàn bộ dữ liệu được lưu an toàn tại `c:\FixAttentionSpan\data.json`.

## Các tính năng chính
- **Đếm ngày không Goon (No-Goon Counter)**: Đếm thời gian thực (ngày, giờ, phút, giây), kỷ lục tốt nhất, số cơn thèm đã vượt qua, lộ trình cột mốc hồi phục (1, 3, 7, 14, 30, 60, 90 ngày) và nút chỉnh ngày bắt đầu.
- **Cai lướt Social Media (Dopamine nhanh)**: Đếm chuỗi ngày không lướt MXH vô thức, đặt giới hạn phút/ngày và đếm số lần thắng cơn thèm lướt.
- **Nút Khẩn Cấp (Urge Surfing)**: Hướng dẫn hít thở 4-7-8, đếm ngược sóng thèm 90 giây và nhắc lại lý do cá nhân của bạn.
- **Tập trung sâu & Dopamine lành mạnh**: Đồng hồ Pomodoro kèm bộ tạo âm thanh nền offline (Brown Noise / White Noise) và danh sách hoạt động thay thế lành mạnh.
- **Nhật ký & Bản đồ 30 ngày**: Check-in tâm trạng, mức độ thèm, nhận diện trigger và lịch sử tái phạm để rút kinh nghiệm.
