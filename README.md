# IMU Gait Lab — Đo Vận Tốc, Tần Số Bước & Exergaming (ESP32-C3 + MPU6050)

Hệ thống Kỹ thuật Y sinh sử dụng **ESP32-C3 Super Mini + MPU6050 (GY-521)** gắn cổ chân (`SDA=3, SCL=1`), chạy **100% offline** qua Wi-Fi Access Point của ESP32 (`IMU_Gait_AP`).

## 1. Yêu cầu trên máy tính mới
- **Python 3.10 trở lên** (khi cài Python trên Windows nhớ tích **"Add python.exe to PATH"**).
- Trình duyệt Chrome / Edge / Firefox.
- *(Không cần cài PlatformIO nếu mạch ESP32-C3 đã được nạp sẵn firmware!)*

## 2. Cài đặt & Chạy Web App (làm 1 lần lúc còn Internet)
Mở PowerShell / Terminal ngay trong thư mục dự án:

```powershell
python -m pip install -r web_app/requirements.txt
```

## 3. Kết nối ESP32 & Demo thực tế (Offline)
1. Cấp nguồn cho ESP32-C3 Super Mini (cắm sạc dự phòng 5V hoặc cổng USB), giữ yên cổ chân 2 giây đầu để hiệu chuẩn Gyro Bias.
2. Trên laptop, **tắt "Connect automatically"** của mạng Wi-Fi có Internet (để Windows không tự nhảy sóng giữa chừng), sau đó kết nối vào Wi-Fi:
   - **SSID**: `IMU_Gait_AP`
   - **Mật khẩu**: `12345678`
3. Chạy Web Server:
   ```powershell
   python web_app/server.py
   ```
   *(Lần đầu chạy, nếu Windows Firewall hỏi quyền truy cập cho Python, chọn **Allow**.)*
4. Mở trình duyệt vào **`http://localhost:8000`** để sử dụng:
   - **Tab 1**: Dashboard Đo lường Y sinh (vận tốc, tần số bước, ZUPT, hệ số hiệu chỉnh `K`, xuất `.csv`).
   - **Tab 2**: Game **Penalty Showdown 3D** (Three.js offline).
   - **Tab 3**: Game **Gait Runner 2.5D** (Canvas offline + báo cáo y sinh CSV).
   - Có thể bật công tắc **Mock Phím** trên thanh tiêu đề để test cả Dashboard và 2 game bằng bàn phím mà không cần ESP32.

## 4. (Tùy chọn) Chỉ cần khi muốn sửa & nạp lại Firmware ESP32-C3
```powershell
python -m pip install platformio
python -m platformio run -d firmware -t upload
python -m platformio device monitor -d firmware -b 115200
```
- Chân phần cứng khóa cứng: `SDA = GPIO 3`, `SCL = GPIO 1`, `VCC = 3.3V`, `GND = GND`.
