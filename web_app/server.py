import asyncio
import csv
import io
import json
import socket
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

# ============================================================
# CONFIGURATION
# ============================================================
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

UDP_LISTEN_IP = "0.0.0.0"
UDP_PORT = 4210
DEFAULT_ESP_IP = "192.168.4.1"
ESP_TIMEOUT_SEC = 1.5

VALID_COMMANDS = {"CALIB", "RESET", "MODE:WALK", "MODE:INPLACE"}
CSV_COLUMNS = [
    "timestamp",
    "ax",
    "ay",
    "az",
    "gmag",
    "stance",
    "v",
    "spm",
    "hz",
    "stride",
    "steps",
]


class AppState:
    def __init__(self) -> None:
        self.clients: Set[WebSocket] = set()
        self.udp_transport: Optional[asyncio.DatagramTransport] = None
        self.esp_ip: str = DEFAULT_ESP_IP
        self.last_udp_time: float = 0.0
        self.last_packet: Dict[str, Any] = {}
        self.mode: str = "WALK"
        self.mock_mode: bool = False
        self.calib_k: float = 1.0

        # Session CSV recorder
        self.recording: bool = False
        self.record_start_ts: float = 0.0
        self.recorded_rows: List[Dict[str, Any]] = []

    @property
    def esp_connected(self) -> bool:
        return (time.time() - self.last_udp_time) <= ESP_TIMEOUT_SEC

    def append_record_row(self, pkt: Dict[str, Any]) -> None:
        if not self.recording:
            return
        # Cap at 180,000 rows (~1 hour at 50Hz) to guard memory
        if len(self.recorded_rows) >= 180000:
            return
        k = self.calib_k
        v_raw = float(pkt.get("v", 0.0))
        row = {
            "timestamp": round(time.time() - self.record_start_ts, 3),
            "ax": round(float(pkt.get("ax", 0.0)), 4),
            "ay": round(float(pkt.get("ay", 0.0)), 4),
            "az": round(float(pkt.get("az", 0.0)), 4),
            "gmag": round(float(pkt.get("gmag", 0.0)), 2),
            "stance": int(pkt.get("stance", 1)),
            "v": round(v_raw * k, 3),
            "spm": round(float(pkt.get("spm", 0.0)), 2),
            "hz": round(float(pkt.get("hz", 0.0)), 3),
            "stride": round(float(pkt.get("stride", 0.0)), 3),
            "steps": int(pkt.get("steps", 0)),
        }
        self.recorded_rows.append(row)

    def send_udp_command(self, cmd: str) -> bool:
        if cmd not in VALID_COMMANDS:
            return False
        if cmd == "MODE:WALK":
            self.mode = "WALK"
        elif cmd == "MODE:INPLACE":
            self.mode = "INPLACE"

        if self.udp_transport is None:
            return False
        data = cmd.encode("utf-8")
        try:
            # Send directly to known ESP IP and default AP IP (192.168.4.1)
            self.udp_transport.sendto(data, (DEFAULT_ESP_IP, UDP_PORT))
            if self.esp_ip and self.esp_ip != DEFAULT_ESP_IP:
                self.udp_transport.sendto(data, (self.esp_ip, UDP_PORT))
            return True
        except OSError:
            return False

    async def broadcast_json(self, payload: Dict[str, Any]) -> None:
        if not self.clients:
            return
        text = json.dumps(payload, separators=(",", ":"))
        dead: List[WebSocket] = []
        for ws in list(self.clients):
            try:
                await ws.send_text(text)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


state = AppState()


class ImuUdpProtocol(asyncio.DatagramProtocol):
    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        state.udp_transport = transport  # type: ignore[assignment]
        print(f"[UDP] Listening on {UDP_LISTEN_IP}:{UDP_PORT}")

    def datagram_received(self, data: bytes, addr: tuple) -> None:
        try:
            text = data.decode("utf-8", errors="ignore").strip()
            if not text.startswith("{"):
                return
            pkt = json.loads(text)
        except Exception:
            return

        if not state.esp_connected:
            print(f"[UDP] Connected to ESP32 at {addr[0]}:{addr[1]} (mpu={pkt.get('mpu')})")
        state.last_udp_time = time.time()
        if addr and addr[0]:
            state.esp_ip = addr[0]
        state.last_packet = pkt
        if "mode" in pkt:
            state.mode = str(pkt["mode"])

        if not state.mock_mode:
            state.append_record_row(pkt)
            msg = {
                "type": "imu",
                "esp_connected": True,
                "mpu_ok": bool(pkt.get("mpu", 0)),
                "recording": state.recording,
                "recorded_count": len(state.recorded_rows),
                "data": pkt,
            }
            self.loop.create_task(state.broadcast_json(msg))

    def error_received(self, exc: Exception) -> None:
        print(f"[UDP] Socket error: {exc}")


async def heartbeat_loop() -> None:
    """
    1) Sends periodic UDP 'HELLO' keepalive from port 4210 -> 192.168.4.1:4210.
       This opens a Windows Stateful Firewall return pinhole for ESP32 unicast packets
       even on Public Wi-Fi networks without requiring Admin firewall rules!
    2) Broadcasts connection status to connected WebSocket browsers.
    """
    tick = 0
    while True:
        await asyncio.sleep(0.5)
        tick += 1

        # Send HELLO every 0.5s while waiting, and every 2.0s while connected
        if state.udp_transport is not None and (not state.esp_connected or tick % 4 == 0):
            try:
                state.udp_transport.sendto(b"HELLO", (DEFAULT_ESP_IP, UDP_PORT))
            except OSError:
                pass

        if state.clients:
            await state.broadcast_json(
                {
                    "type": "status",
                    "esp_connected": state.esp_connected,
                    "mpu_ok": bool(state.last_packet.get("mpu", 0)) if state.esp_connected else False,
                    "mode": state.mode,
                    "mock_mode": state.mock_mode,
                    "calib_k": state.calib_k,
                    "recording": state.recording,
                    "recorded_count": len(state.recorded_rows),
                }
            )


@asynccontextmanager
async def lifespan(app: FastAPI):
    loop = asyncio.get_running_loop()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    except OSError:
        pass
    # Prevent Windows ICMP Port Unreachable (WinError 10054) from killing UDP receiver
    if hasattr(socket, "SIO_UDP_CONNRESET"):
        try:
            sock.ioctl(socket.SIO_UDP_CONNRESET, False)
        except OSError:
            pass
    sock.bind((UDP_LISTEN_IP, UDP_PORT))
    sock.setblocking(False)

    transport, _ = await loop.create_datagram_endpoint(
        lambda: ImuUdpProtocol(loop),
        sock=sock,
    )
    hb_task = asyncio.create_task(heartbeat_loop())
    try:
        yield
    finally:
        hb_task.cancel()
        transport.close()


app = FastAPI(title="IMU Gait Biomedical & Exergaming Server", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


# ============================================================
# ROUTES & API
# ============================================================
class CommandReq(BaseModel):
    cmd: str


class ConfigReq(BaseModel):
    mock_mode: Optional[bool] = None
    calib_k: Optional[float] = None


@app.get("/")
async def index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/status")
async def get_status():
    return {
        "esp_connected": state.esp_connected,
        "mpu_ok": bool(state.last_packet.get("mpu", 0)) if state.esp_connected else False,
        "esp_ip": state.esp_ip,
        "mode": state.mode,
        "mock_mode": state.mock_mode,
        "calib_k": state.calib_k,
        "recording": state.recording,
        "recorded_count": len(state.recorded_rows),
    }


@app.post("/api/command")
async def post_command(req: CommandReq):
    cmd = req.cmd.strip().upper()
    if cmd not in VALID_COMMANDS:
        return JSONResponse({"ok": False, "error": f"Invalid command: {cmd}"}, status_code=400)
    sent = state.send_udp_command(cmd)
    return {"ok": True, "cmd": cmd, "udp_sent": sent}


@app.post("/api/config")
async def post_config(req: ConfigReq):
    if req.mock_mode is not None:
        state.mock_mode = req.mock_mode
    if req.calib_k is not None:
        state.calib_k = max(0.1, min(5.0, float(req.calib_k)))
    return {"ok": True, "mock_mode": state.mock_mode, "calib_k": state.calib_k}


@app.post("/api/record/start")
async def start_recording():
    state.recorded_rows.clear()
    state.record_start_ts = time.time()
    state.recording = True
    return {"ok": True, "recording": True}


@app.post("/api/record/stop")
async def stop_recording():
    state.recording = False
    return {"ok": True, "recording": False, "count": len(state.recorded_rows)}


@app.get("/api/record/csv")
async def download_csv():
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=CSV_COLUMNS)
    writer.writeheader()
    for row in state.recorded_rows:
        writer.writerow(row)
    output.seek(0)
    filename = f"imu_gait_session_{time.strftime('%Y%m%d_%H%M%S')}.csv"
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    state.clients.add(ws)
    try:
        # Send immediate initial status
        await ws.send_text(
            json.dumps(
                {
                    "type": "status",
                    "esp_connected": state.esp_connected,
                    "mpu_ok": bool(state.last_packet.get("mpu", 0)) if state.esp_connected else False,
                    "mode": state.mode,
                    "mock_mode": state.mock_mode,
                    "calib_k": state.calib_k,
                    "recording": state.recording,
                    "recorded_count": len(state.recorded_rows),
                }
            )
        )
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue

            mtype = msg.get("type")
            if mtype == "cmd":
                cmd = str(msg.get("cmd", "")).strip().upper()
                state.send_udp_command(cmd)
            elif mtype == "config":
                if "mock_mode" in msg:
                    state.mock_mode = bool(msg["mock_mode"])
                if "calib_k" in msg:
                    state.calib_k = max(0.1, min(5.0, float(msg["calib_k"])))
            elif mtype == "record":
                action = msg.get("action")
                if action == "start":
                    state.recorded_rows.clear()
                    state.record_start_ts = time.time()
                    state.recording = True
                elif action == "stop":
                    state.recording = False
            elif mtype == "mock_sample" and state.mock_mode and state.recording:
                sample = msg.get("data")
                if isinstance(sample, dict):
                    state.append_record_row(sample)
    except WebSocketDisconnect:
        pass
    finally:
        state.clients.discard(ws)


if __name__ == "__main__":
    import uvicorn

    print("====================================================")
    print("  IMU Gait Biomedical Web Server")
    print("  Open browser at: http://localhost:8000")
    print("====================================================")
    uvicorn.run(app, host="0.0.0.0", port=8000, log_level="info")
