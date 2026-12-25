#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <math.h>

// ============================================================
// 1. HARDWARE CONFIGURATION (LOCKED PINS - ESP32-C3 SUPER MINI)
// ============================================================
#define I2C_SDA        3
#define I2C_SCL        1
#define I2C_FREQ_HZ    100000
#define MPU6050_ADDR   0x68

// MPU6050 Registers
#define REG_SMPLRT_DIV   0x19
#define REG_CONFIG       0x1A
#define REG_GYRO_CONFIG  0x1B
#define REG_ACCEL_CONFIG 0x1C
#define REG_ACCEL_XOUT_H 0x3B
#define REG_PWR_MGMT_1   0x6B
#define REG_WHO_AM_I     0x75

// Scale factors: Accel ±8g (4096 LSB/g), Gyro ±1000 dps (32.8 LSB/dps)
static constexpr float ACCEL_SENS = 4096.0f;
static constexpr float GYRO_SENS  = 32.8f;
static constexpr float GRAVITY_MS2 = 9.80665f;
static constexpr float DEG2RAD = 0.017453292519943295f;

// Timing
static constexpr uint32_t SAMPLE_PERIOD_US = 10000; // 100 Hz
static constexpr uint8_t  UDP_DIVIDER      = 2;     // 50 Hz UDP broadcast

// ============================================================
// 2. WIFI AP & UDP CONFIGURATION
// ============================================================
static const char* AP_SSID = "IMU_Gait_AP";
static const char* AP_PASS = "12345678";
static const IPAddress UDP_BROADCAST_IP(192, 168, 4, 255);
static constexpr uint16_t UDP_PORT = 4210;

WiFiUDP udp;
static char udpRxBuf[128];
static char udpTxBuf[384];

// Registered unicast client (punches cleanly through Windows Public Firewall)
IPAddress clientIp(0, 0, 0, 0);
uint16_t clientPort = UDP_PORT;
bool hasClient = false;
uint32_t lastClientSeenMs = 0;

// ============================================================
// 3. SENSOR & CALIBRATION STATE
// ============================================================
bool mpuOk = false;
uint8_t mpuWhoAmI = 0;
uint32_t i2cErrorCount = 0;

// Raw scaled sensor values
float ax_g = 0.0f, ay_g = 0.0f, az_g = 1.0f;
float gx_dps = 0.0f, gy_dps = 0.0f, gz_dps = 0.0f;
float amag_g = 1.0f, gmag_dps = 0.0f;

// Gyro bias calibration (2 seconds = 200 samples at 100 Hz)
static constexpr int CALIB_SAMPLES = 200;
bool isCalibrating = true;
int calibCount = 0;
double calibGxSum = 0.0, calibGySum = 0.0, calibGzSum = 0.0;
double calibAxSum = 0.0, calibAySum = 0.0, calibAzSum = 0.0;
float gyroBiasX = 0.0f, gyroBiasY = 0.0f, gyroBiasZ = 0.0f;

// ============================================================
// 4. MAHONY 6-DOF ORIENTATION FILTER
// ============================================================
float q0 = 1.0f, q1 = 0.0f, q2 = 0.0f, q3 = 0.0f;
float integralFBx = 0.0f, integralFBy = 0.0f, integralFBz = 0.0f;

void initQuaternionFromGravity(float ax, float ay, float az) {
  float norm = sqrtf(ax * ax + ay * ay + az * az);
  if (norm < 0.1f) {
    q0 = 1.0f; q1 = 0.0f; q2 = 0.0f; q3 = 0.0f;
    return;
  }
  ax /= norm; ay /= norm; az /= norm;
  // Align body gravity vector (ax, ay, az) with world +Z (0, 0, 1)
  float roll  = atan2f(ay, az);
  float pitch = atan2f(-ax, sqrtf(ay * ay + az * az));
  float cr = cosf(roll * 0.5f),  sr = sinf(roll * 0.5f);
  float cp = cosf(pitch * 0.5f), sp = sinf(pitch * 0.5f);
  q0 = cr * cp;
  q1 = sr * cp;
  q2 = cr * sp;
  q3 = -sr * sp;
  integralFBx = integralFBy = integralFBz = 0.0f;
}

void mahonyUpdate(float gxRad, float gyRad, float gzRad,
                  float ax, float ay, float az, float dt, bool inStance) {
  float norm = sqrtf(ax * ax + ay * ay + az * az);
  // Adaptive gain: stronger gravity correction during stance or near-1g,
  // reduced gain during strong dynamic accelerations to avoid tilt corruption.
  float accDev = fabsf(norm - 1.0f);
  float twoKp = inStance ? 3.0f : ((accDev < 0.25f) ? 1.2f : 0.2f);
  float twoKi = 0.02f;

  if (norm > 0.2f && norm < 3.5f) {
    float invNorm = 1.0f / norm;
    ax *= invNorm;
    ay *= invNorm;
    az *= invNorm;

    // Estimated direction of gravity in body frame
    float halfvx = q1 * q3 - q0 * q2;
    float halfvy = q0 * q1 + q2 * q3;
    float halfvz = q0 * q0 - 0.5f + q3 * q3;

    // Error is cross product between measured and estimated gravity
    float halfex = (ay * halfvz - az * halfvy);
    float halfey = (az * halfvx - ax * halfvz);
    float halfez = (ax * halfvy - ay * halfvx);

    integralFBx += twoKi * halfex * dt;
    integralFBy += twoKi * halfey * dt;
    integralFBz += twoKi * halfez * dt;

    gxRad += twoKp * halfex + integralFBx;
    gyRad += twoKp * halfey + integralFBy;
    gzRad += twoKp * halfez + integralFBz;
  }

  // Integrate quaternion rate
  gxRad *= (0.5f * dt);
  gyRad *= (0.5f * dt);
  gzRad *= (0.5f * dt);
  float qa = q0, qb = q1, qc = q2;
  q0 += (-qb * gxRad - qc * gyRad - q3 * gzRad);
  q1 += ( qa * gxRad + qc * gzRad - q3 * gyRad);
  q2 += ( qa * gyRad - qb * gzRad + q3 * gxRad);
  q3 += ( qa * gzRad + qb * gyRad - qc * gxRad);

  // Normalize quaternion
  float qNorm = sqrtf(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3);
  if (qNorm > 1e-6f) {
    float invQ = 1.0f / qNorm;
    q0 *= invQ; q1 *= invQ; q2 *= invQ; q3 *= invQ;
  }
}

void getGravityBody(float& gx, float& gy, float& gz) {
  gx = 2.0f * (q1 * q3 - q0 * q2);
  gy = 2.0f * (q0 * q1 + q2 * q3);
  gz = q0 * q0 - q1 * q1 - q2 * q2 + q3 * q3;
}

void rotateBodyToWorld(float bx, float by, float bz,
                       float& wx, float& wy, float& wz) {
  // v_world = q * v_body * q^-1
  float r00 = 1.0f - 2.0f * (q2 * q2 + q3 * q3);
  float r01 = 2.0f * (q1 * q2 - q0 * q3);
  float r02 = 2.0f * (q1 * q3 + q0 * q2);

  float r10 = 2.0f * (q1 * q2 + q0 * q3);
  float r11 = 1.0f - 2.0f * (q1 * q1 + q3 * q3);
  float r12 = 2.0f * (q2 * q3 - q0 * q1);

  float r20 = 2.0f * (q1 * q3 - q0 * q2);
  float r21 = 2.0f * (q2 * q3 + q0 * q1);
  float r22 = 1.0f - 2.0f * (q1 * q1 + q2 * q2);

  wx = r00 * bx + r01 * by + r02 * bz;
  wy = r10 * bx + r11 * by + r12 * bz;
  wz = r20 * bx + r21 * by + r22 * bz;
}

// ============================================================
// 5. DUAL GAIT ALGORITHM (WALK ZUPT + INPLACE PEAK) + EVENTS
// ============================================================
enum GaitMode { MODE_WALK = 0, MODE_INPLACE = 1 };
GaitMode currentMode = MODE_WALK;

// --- WALK (ZUPT) state ---
bool isStance = true;
int stanceHoldCount = 0;
int swingHoldCount  = 0;
float vx_w = 0.0f, vy_w = 0.0f, vz_w = 0.0f;
float px_w = 0.0f, py_w = 0.0f, pz_w = 0.0f;
uint32_t swingStartMs = 0;
uint32_t lastStrideMs = 0;

float walk_v = 0.0f;
float walk_spm = 0.0f;
float walk_hz = 0.0f;
float walk_stride = 0.0f;
uint32_t walk_steps = 0;

// --- INPLACE (Peak + Debounce) state ---
float amagFiltered = 1.0f;
bool inplaceArmed = true;
bool inplaceTrackingPeak = false;
float inplacePeakVal = 0.0f;
uint32_t lastInplaceStepMs = 0;

float inplace_v = 0.0f;
float inplace_spm = 0.0f;
float inplace_hz = 0.0f;
float inplace_stride = 0.0f;
uint32_t inplace_steps = 0;

// --- Instant KICK detector (no stance wait) ---
bool kickTracking = false;
float kickPeakScore = 0.0f;
float kickPeakVswing = 0.0f;
float kickPeakYaw = 0.0f;
int kickFallCount = 0;
uint32_t lastKickMs = 0;

// Latched event flags (cleared right after UDP transmission)
bool pendingKick = false;
float pendingKpow = 0.0f;
float pendingKdir = 0.0f;

// --- JUMP detector (Gait Runner) ---
uint32_t lastJumpMs = 0;
bool pendingJump = false;

// ============================================================
// 6. I2C / MPU6050 LOW-LEVEL DRIVER (PURE Wire.h)
// ============================================================
bool mpuWriteReg(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(reg);
  Wire.write(val);
  return (Wire.endTransmission(true) == 0);
}

bool mpuReadBytes(uint8_t startReg, uint8_t* buf, size_t len) {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(startReg);
  if (Wire.endTransmission(false) != 0) {
    return false;
  }
  size_t got = Wire.requestFrom((uint8_t)MPU6050_ADDR, (uint8_t)len, (uint8_t)true);
  if (got != len) {
    return false;
  }
  for (size_t i = 0; i < len; ++i) {
    buf[i] = Wire.read();
  }
  return true;
}

bool initMPU6050() {
  Serial.println("\n[MPU6050] Checking I2C connection on SDA=3, SCL=1...");
  Wire.beginTransmission(MPU6050_ADDR);
  uint8_t err = Wire.endTransmission(true);
  if (err != 0) {
    Serial.printf("[MPU6050] ERROR: No ACK at 0x%02X (I2C err=%u)\n", MPU6050_ADDR, err);
    mpuOk = false;
    return false;
  }
  Serial.printf("[MPU6050] ACK received at 0x%02X!\n", MPU6050_ADDR);

  if (!mpuReadBytes(REG_WHO_AM_I, &mpuWhoAmI, 1)) {
    Serial.println("[MPU6050] ERROR: Failed reading WHO_AM_I (0x75)");
    mpuOk = false;
    return false;
  }
  Serial.printf("[MPU6050] WHO_AM_I (0x75) = 0x%02X ", mpuWhoAmI);
  if (mpuWhoAmI == 0x68) {
    Serial.println("(OK - Genuine/Standard MPU6050)");
  } else if (mpuWhoAmI != 0x00 && mpuWhoAmI != 0xFF) {
    Serial.println("(WARNING - Compatible clone ID detected, continuing)");
  } else {
    Serial.println("(ERROR - Invalid WHO_AM_I response)");
    mpuOk = false;
    return false;
  }

  // Wake up & select PLL with X-axis gyro reference
  if (!mpuWriteReg(REG_PWR_MGMT_1, 0x01)) return false;
  delay(20);
  // DLPF ~44 Hz Accel / ~42 Hz Gyro (1 kHz internal sample rate)
  if (!mpuWriteReg(REG_CONFIG, 0x03)) return false;
  // Sample Rate Divider = 9 => 1000 / (1 + 9) = 100 Hz
  if (!mpuWriteReg(REG_SMPLRT_DIV, 0x09)) return false;
  // Gyro ±1000 dps (FS_SEL = 2 => 0x10)
  if (!mpuWriteReg(REG_GYRO_CONFIG, 0x10)) return false;
  // Accel ±8g (AFS_SEL = 2 => 0x10)
  if (!mpuWriteReg(REG_ACCEL_CONFIG, 0x10)) return false;

  Serial.println("[MPU6050] Configured: Accel +-8g, Gyro +-1000dps, DLPF ~44Hz, 100Hz.");
  mpuOk = true;
  return true;
}

bool readMPU6050Raw(int16_t& ax, int16_t& ay, int16_t& az,
                    int16_t& gx, int16_t& gy, int16_t& gz) {
  uint8_t raw[14];
  if (!mpuReadBytes(REG_ACCEL_XOUT_H, raw, 14)) {
    return false;
  }
  ax = (int16_t)((raw[0] << 8) | raw[1]);
  ay = (int16_t)((raw[2] << 8) | raw[3]);
  az = (int16_t)((raw[4] << 8) | raw[5]);
  // raw[6..7] = temperature (skipped)
  gx = (int16_t)((raw[8] << 8) | raw[9]);
  gy = (int16_t)((raw[10] << 8) | raw[11]);
  gz = (int16_t)((raw[12] << 8) | raw[13]);
  return true;
}

// ============================================================
// 7. CALIBRATION & RESET HELPERS
// ============================================================
void startCalibration() {
  isCalibrating = true;
  calibCount = 0;
  calibGxSum = calibGySum = calibGzSum = 0.0;
  calibAxSum = calibAySum = calibAzSum = 0.0;
  vx_w = vy_w = vz_w = 0.0f;
  px_w = py_w = pz_w = 0.0f;
  Serial.println("[CALIB] Starting 2-second static Gyro Bias calibration. Keep ankle still...");
}

void resetGaitStats() {
  walk_steps = 0;
  walk_v = 0.0f;
  walk_spm = 0.0f;
  walk_hz = 0.0f;
  walk_stride = 0.0f;

  inplace_steps = 0;
  inplace_v = 0.0f;
  inplace_spm = 0.0f;
  inplace_hz = 0.0f;
  inplace_stride = 0.0f;

  vx_w = vy_w = vz_w = 0.0f;
  px_w = py_w = pz_w = 0.0f;
  lastStrideMs = 0;
  lastInplaceStepMs = 0;
  Serial.println("[GAIT] Counters and velocity metrics reset.");
}

// ============================================================
// 8. UDP COMMAND RECEIVER
// ============================================================
void handleUdpCommands() {
  int packetSize = udp.parsePacket();
  while (packetSize > 0) {
    IPAddress rIp = udp.remoteIP();
    uint16_t rPort = udp.remotePort();
    if (rIp[0] != 0) {
      bool isNew = (!hasClient || clientIp != rIp || clientPort != rPort);
      clientIp = rIp;
      clientPort = rPort;
      hasClient = true;
      lastClientSeenMs = millis();
      if (isNew) {
        Serial.printf("[UDP] Registered unicast client: %s:%u\n",
                      clientIp.toString().c_str(), clientPort);
      }
    }

    int len = udp.read(udpRxBuf, sizeof(udpRxBuf) - 1);
    if (len > 0) {
      udpRxBuf[len] = '\0';
      // Trim trailing newline/spaces
      while (len > 0 && (udpRxBuf[len - 1] == '\n' || udpRxBuf[len - 1] == '\r' || udpRxBuf[len - 1] == ' ')) {
        udpRxBuf[--len] = '\0';
      }

      if (strcmp(udpRxBuf, "HELLO") == 0 || strcmp(udpRxBuf, "PING") == 0) {
        // Keepalive handshake from PC backend; clientIp/clientPort already updated
      } else {
        Serial.printf("[UDP RX] Command: %s\n", udpRxBuf);
        if (strcmp(udpRxBuf, "CALIB") == 0) {
          startCalibration();
        } else if (strcmp(udpRxBuf, "RESET") == 0) {
          resetGaitStats();
        } else if (strcmp(udpRxBuf, "MODE:WALK") == 0) {
          currentMode = MODE_WALK;
          Serial.println("[MODE] Switched to WALK (ZUPT)");
        } else if (strcmp(udpRxBuf, "MODE:INPLACE") == 0) {
          currentMode = MODE_INPLACE;
          Serial.println("[MODE] Switched to INPLACE (Peak Demo)");
        }
      }
    }
    packetSize = udp.parsePacket();
  }
}

// ============================================================
// 9. SIGNAL PROCESSING AT 100 HZ
// ============================================================
void processImuSample(uint32_t nowMs) {
  int16_t rax, ray, raz, rgx, rgy, rgz;
  if (!readMPU6050Raw(rax, ray, raz, rgx, rgy, rgz)) {
    i2cErrorCount++;
    if (i2cErrorCount > 15) {
      mpuOk = false;
    }
    return;
  }
  i2cErrorCount = 0;
  mpuOk = true;

  ax_g = rax / ACCEL_SENS;
  ay_g = ray / ACCEL_SENS;
  az_g = raz / ACCEL_SENS;
  float rawGx = rgx / GYRO_SENS;
  float rawGy = rgy / GYRO_SENS;
  float rawGz = rgz / GYRO_SENS;

  // Handle 2-second static calibration
  if (isCalibrating) {
    calibGxSum += rawGx;
    calibGySum += rawGy;
    calibGzSum += rawGz;
    calibAxSum += ax_g;
    calibAySum += ay_g;
    calibAzSum += az_g;
    calibCount++;

    amag_g = sqrtf(ax_g * ax_g + ay_g * ay_g + az_g * az_g);
    gmag_dps = 0.0f;

    if (calibCount >= CALIB_SAMPLES) {
      gyroBiasX = (float)(calibGxSum / CALIB_SAMPLES);
      gyroBiasY = (float)(calibGySum / CALIB_SAMPLES);
      gyroBiasZ = (float)(calibGzSum / CALIB_SAMPLES);
      float meanAx = (float)(calibAxSum / CALIB_SAMPLES);
      float meanAy = (float)(calibAySum / CALIB_SAMPLES);
      float meanAz = (float)(calibAzSum / CALIB_SAMPLES);
      initQuaternionFromGravity(meanAx, meanAy, meanAz);
      isCalibrating = false;
      Serial.printf("[CALIB] Done! Gyro bias (dps): X=%.2f Y=%.2f Z=%.2f\n",
                    gyroBiasX, gyroBiasY, gyroBiasZ);
    }
    return;
  }

  gx_dps = rawGx - gyroBiasX;
  gy_dps = rawGy - gyroBiasY;
  gz_dps = rawGz - gyroBiasZ;

  amag_g   = sqrtf(ax_g * ax_g + ay_g * ay_g + az_g * az_g);
  gmag_dps = sqrtf(gx_dps * gx_dps + gy_dps * gy_dps + gz_dps * gz_dps);

  // 1) Update Mahony 6-DOF orientation filter
  constexpr float dt = 0.01f;
  mahonyUpdate(gx_dps * DEG2RAD, gy_dps * DEG2RAD, gz_dps * DEG2RAD,
               ax_g, ay_g, az_g, dt, isStance);

  // 2) Gravity separation & linear acceleration in world frame (m/s^2)
  float gravX, gravY, gravZ;
  getGravityBody(gravX, gravY, gravZ);

  float linBodyX = (ax_g - gravX) * GRAVITY_MS2;
  float linBodyY = (ay_g - gravY) * GRAVITY_MS2;
  float linBodyZ = (az_g - gravZ) * GRAVITY_MS2;

  float linWorldX, linWorldY, linWorldZ;
  rotateBodyToWorld(linBodyX, linBodyY, linBodyZ, linWorldX, linWorldY, linWorldZ);

  // 3) ZUPT Stance Detector (WALK mode)
  bool stanceCond = (fabsf(amag_g - 1.0f) < 0.16f) && (gmag_dps < 38.0f);
  if (stanceCond) {
    stanceHoldCount++;
    swingHoldCount = 0;
    if (!isStance && stanceHoldCount >= 5) { // 50 ms confirmation
      // Transition SWING -> STANCE: finalize stride with linear drift removal
      isStance = true;
      float tSwing = (nowMs - swingStartMs) * 0.001f;
      if (tSwing >= 0.18f && tSwing <= 2.2f) {
        // ZUPT linear drift compensation: remove 0.5 * v_end * T_swing
        float corrPx = px_w - 0.5f * vx_w * tSwing;
        float corrPy = py_w - 0.5f * vy_w * tSwing;
        float strideDist = sqrtf(corrPx * corrPx + corrPy * corrPy);

        if (strideDist >= 0.18f && strideDist <= 2.60f) {
          walk_steps += 2; // 1 stride (same ankle) = 2 steps
          walk_stride = (walk_stride < 0.05f) ? strideDist : (0.65f * walk_stride + 0.35f * strideDist);

          if (lastStrideMs > 0) {
            float tCycle = (nowMs - lastStrideMs) * 0.001f;
            if (tCycle >= 0.40f && tCycle <= 2.80f) {
              float instHz = 2.0f / tCycle;
              float instV  = strideDist / tCycle;
              walk_hz  = (walk_hz  < 0.05f) ? instHz : (0.65f * walk_hz  + 0.35f * instHz);
              walk_v   = (walk_v   < 0.05f) ? instV  : (0.65f * walk_v   + 0.35f * instV);
              walk_spm = walk_hz * 60.0f;
            }
          } else {
            // First stride estimate
            float estCycle = tSwing * 1.65f;
            walk_hz  = 2.0f / fmaxf(estCycle, 0.5f);
            walk_spm = walk_hz * 60.0f;
            walk_v   = strideDist / fmaxf(estCycle, 0.5f);
          }
          lastStrideMs = nowMs;
        }
      }
      // Zero velocity & displacement at stance
      vx_w = vy_w = vz_w = 0.0f;
      px_w = py_w = pz_w = 0.0f;
    }
  } else {
    swingHoldCount++;
    stanceHoldCount = 0;
    if (isStance && swingHoldCount >= 2) { // Fast 20 ms release into swing
      isStance = false;
      swingStartMs = nowMs;
      vx_w = vy_w = vz_w = 0.0f;
      px_w = py_w = pz_w = 0.0f;
    }
  }

  if (!isStance) {
    // Trapezoidal-like integration during swing with slight safety damping
    vx_w += linWorldX * dt;
    vy_w += linWorldY * dt;
    vz_w += linWorldZ * dt;

    px_w += vx_w * dt;
    py_w += vy_w * dt;
    pz_w += vz_w * dt;
  } else {
    vx_w = vy_w = vz_w = 0.0f;
    // Decay walk speed/cadence smoothly if standing still > 2.2s
    if (lastStrideMs > 0 && (nowMs - lastStrideMs) > 2200) {
      walk_v   *= 0.94f;
      walk_spm *= 0.94f;
      walk_hz   = walk_spm / 60.0f;
      if (walk_v < 0.03f) walk_v = 0.0f;
      if (walk_spm < 2.0f) { walk_spm = 0.0f; walk_hz = 0.0f; }
    }
  }

  // 4) Parallel INPLACE Mode Algorithm (Peak ||a|| + ~300ms debounce)
  amagFiltered = 0.65f * amagFiltered + 0.35f * amag_g;
  if (amagFiltered < 1.12f) {
    inplaceArmed = true;
  }

  if (inplaceArmed && amagFiltered > 1.34f && (nowMs - lastInplaceStepMs) >= 300) {
    if (!inplaceTrackingPeak) {
      inplaceTrackingPeak = true;
      inplacePeakVal = amagFiltered;
    } else if (amagFiltered > inplacePeakVal) {
      inplacePeakVal = amagFiltered;
    } else if (amagFiltered < inplacePeakVal - 0.04f) {
      // Peak confirmed!
      inplaceTrackingPeak = false;
      inplaceArmed = false;

      // One instrumented ankle stomp/cycle corresponds to 2 steps in marching
      inplace_steps += 2;
      if (lastInplaceStepMs > 0) {
        float dtPeak = (nowMs - lastInplaceStepMs) * 0.001f;
        if (dtPeak >= 0.30f && dtPeak <= 2.40f) {
          float instHz = 2.0f / dtPeak;
          float instSpm = fminf(instHz * 60.0f, 220.0f);
          inplace_spm = (inplace_spm < 1.0f) ? instSpm : (0.65f * inplace_spm + 0.35f * instSpm);
          inplace_hz  = inplace_spm / 60.0f;
          // Biomechanical stride estimate from cadence (m)
          inplace_stride = 0.78f + 0.0048f * inplace_spm;
          inplace_v = (inplace_stride * inplace_hz) * 0.5f; // stride * (steps/s / 2)
        }
      } else {
        inplace_spm = 96.0f;
        inplace_hz  = 1.60f;
        inplace_stride = 1.24f;
        inplace_v   = 0.99f;
      }
      lastInplaceStepMs = nowMs;
    }
  } else if (inplaceTrackingPeak && amagFiltered < 1.20f) {
    inplaceTrackingPeak = false;
  }

  // Decay inplace speed/cadence when user stops marching > 1.9s
  if (lastInplaceStepMs > 0 && (nowMs - lastInplaceStepMs) > 1900) {
    inplace_v   *= 0.93f;
    inplace_spm *= 0.93f;
    inplace_hz   = inplace_spm / 60.0f;
    if (inplace_v < 0.03f) inplace_v = 0.0f;
    if (inplace_spm < 2.0f) { inplace_spm = 0.0f; inplace_hz = 0.0f; }
  }

  // 5) Instant KICK Detection (DOES NOT WAIT FOR STANCE!)
  // Combine integrated swing speed and angular swing speed for high-responsiveness
  float vSwingInst = sqrtf(vx_w * vx_w + vy_w * vy_w + vz_w * vz_w);
  // Effective swing metric (m/s equivalent): max of ZUPT velocity and gyro-radius speed (~0.45m leg radius)
  float vGyroEquiv = (gmag_dps * DEG2RAD) * 0.48f;
  float kickMetric = fmaxf(vSwingInst, vGyroEquiv);

  // Orientation-independent ankle twist / yaw around world vertical axis (dot(gyro, grav))
  float yawDps = gx_dps * gravX + gy_dps * gravY + gz_dps * gravZ;

  bool kickCooldownOk = (nowMs - lastKickMs) >= 700;
  bool kickTriggerCond = (vSwingInst > 3.0f) || (kickMetric > 3.2f && amag_g > 2.0f);

  if (kickCooldownOk) {
    if (!kickTracking) {
      if (kickTriggerCond) {
        kickTracking = true;
        kickPeakScore = kickMetric;
        kickPeakVswing = fmaxf(vSwingInst, vGyroEquiv);
        kickPeakYaw = yawDps;
        kickFallCount = 0;
      }
    } else {
      if (kickMetric > kickPeakScore) {
        kickPeakScore = kickMetric;
        kickPeakVswing = fmaxf(kickPeakVswing, fmaxf(vSwingInst, vGyroEquiv));
        if (fabsf(yawDps) > fabsf(kickPeakYaw)) {
          kickPeakYaw = yawDps;
        }
        kickFallCount = 0;
      } else if (kickMetric < kickPeakScore * 0.93f) {
        kickFallCount++;
        if (kickFallCount >= 2) {
          // Immediately fire kick right past peak swing!
          pendingKick = true;
          pendingKpow = fminf(fmaxf(kickPeakVswing, 3.0f), 14.0f);
          float normDir = kickPeakYaw / 260.0f;
          pendingKdir = fminf(fmaxf(normDir, -1.0f), 1.0f);
          lastKickMs = nowMs;
          kickTracking = false;
          kickFallCount = 0;
          Serial.printf("[EVENT] KICK! kpow=%.2f kdir=%.2f\n", pendingKpow, pendingKdir);
        }
      }
    }
  } else {
    kickTracking = false;
  }

  // 6) Instant JUMP Detection for Gait Runner (high knee lift / sharp impulse)
  bool jumpCooldownOk = (nowMs - lastJumpMs) >= 600;
  if (jumpCooldownOk && (amag_g > 2.35f || linWorldZ > 11.5f)) {
    pendingJump = true;
    lastJumpMs = nowMs;
    Serial.printf("[EVENT] JUMP! amag=%.2fg az_w=%.2f\n", amag_g, linWorldZ);
  }
}

// ============================================================
// 10. UDP TELEMETRY BROADCAST (50 HZ)
// ============================================================
void sendTelemetryUdp(uint32_t nowMs) {
  float outV      = (currentMode == MODE_WALK) ? walk_v      : inplace_v;
  float outSpm    = (currentMode == MODE_WALK) ? walk_spm    : inplace_spm;
  float outHz     = (currentMode == MODE_WALK) ? walk_hz     : inplace_hz;
  float outStride = (currentMode == MODE_WALK) ? walk_stride : inplace_stride;
  uint32_t outSteps = (currentMode == MODE_WALK) ? walk_steps : inplace_steps;
  const char* modeStr = (currentMode == MODE_WALK) ? "WALK" : "INPLACE";

  int kickFlag = pendingKick ? 1 : 0;
  float kpowOut = pendingKick ? pendingKpow : 0.0f;
  float kdirOut = pendingKick ? pendingKdir : 0.0f;
  int jumpFlag = pendingJump ? 1 : 0;

  int n = snprintf(
    udpTxBuf, sizeof(udpTxBuf),
    "{\"t\":%lu,\"mpu\":%d,\"mode\":\"%s\","
    "\"ax\":%.3f,\"ay\":%.3f,\"az\":%.3f,\"amag\":%.3f,\"gmag\":%.1f,"
    "\"stance\":%d,\"v\":%.2f,\"spm\":%.1f,\"hz\":%.2f,\"stride\":%.2f,"
    "\"steps\":%lu,\"kick\":%d,\"kpow\":%.2f,\"kdir\":%.2f,\"jump\":%d,\"cal\":%d}",
    (unsigned long)nowMs,
    mpuOk ? 1 : 0,
    modeStr,
    ax_g, ay_g, az_g, amag_g, gmag_dps,
    isStance ? 1 : 0,
    outV, outSpm, outHz, outStride,
    (unsigned long)outSteps,
    kickFlag, kpowOut, kdirOut,
    jumpFlag,
    isCalibrating ? 1 : 0
  );

  if (n > 0) {
    uint8_t stnCount = WiFi.softAPgetStationNum();
    if (stnCount == 0) {
      hasClient = false;
    } else if (hasClient && (nowMs - lastClientSeenMs) < 15000) {
      // Send single direct Unicast packet to registered PC client (halves Wi-Fi RF duty cycle & heat!)
      udp.beginPacket(clientIp, clientPort);
      udp.write((const uint8_t*)udpTxBuf, (size_t)n);
      udp.endPacket();
    } else {
      // Fallback broadcast until PC sends its first HELLO packet
      udp.beginPacket(UDP_BROADCAST_IP, UDP_PORT);
      udp.write((const uint8_t*)udpTxBuf, (size_t)n);
      udp.endPacket();
    }
  }

  // Clear one-shot event flags after broadcast
  pendingKick = false;
  pendingJump = false;
}

// ============================================================
// 11. ARDUINO SETUP & MAIN LOOP
// ============================================================
uint32_t nextSampleUs = 0;
uint8_t udpTick = 0;
uint32_t lastRetryMpuMs = 0;

void setup() {
  // Thermal optimization: 80 MHz is plenty for 100Hz IMU + Wi-Fi AP and runs much cooler than 160 MHz
  setCpuFrequencyMhz(80);

  Serial.begin(115200);
  // Small delay for USB CDC serial enumeration on ESP32-C3
  delay(1500);
  Serial.println("\n==========================================");
  Serial.println("  ESP32-C3 IMU GAIT BIOMEDICAL SYSTEM");
  Serial.printf("  CPU: %lu MHz | I2C Pins: SDA=3, SCL=1\n", (unsigned long)getCpuFrequencyMhz());
  Serial.println("==========================================");

  // Initialize I2C on locked pins
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setClock(I2C_FREQ_HZ);
  Wire.setTimeOut(20);

  initMPU6050();
  startCalibration();

  // Start Wi-Fi Access Point on clean Channel 11 with cool indoor TX power (11 dBm ~ 10-15m range)
  WiFi.mode(WIFI_AP);
  WiFi.setSleep(false); // Keep Wi-Fi responsive & steady for 5V power bank
  bool apOk = WiFi.softAP(AP_SSID, AP_PASS, 11);
  WiFi.setTxPower(WIFI_POWER_11dBm);
  Serial.printf("[WIFI] SoftAP '%s' %s | IP: %s | Ch: 11 | TX: 11dBm\n",
                AP_SSID, apOk ? "STARTED" : "FAILED",
                WiFi.softAPIP().toString().c_str());

  udp.begin(UDP_PORT);
  Serial.printf("[UDP] Streaming 50Hz on port %u (Unicast + Broadcast fallback)\n",
                UDP_PORT);

  nextSampleUs = micros();
}

void loop() {
  handleUdpCommands();

  uint32_t nowUs = micros();
  int32_t diffUs = (int32_t)(nowUs - nextSampleUs);
  if (diffUs >= 0) {
    nextSampleUs += SAMPLE_PERIOD_US;
    // Catch up if drifted significantly
    if ((int32_t)(nowUs - nextSampleUs) > 50000) {
      nextSampleUs = nowUs + SAMPLE_PERIOD_US;
    }

    uint32_t nowMs = millis();

    if (mpuOk) {
      processImuSample(nowMs);
    } else if (nowMs - lastRetryMpuMs > 2000) {
      lastRetryMpuMs = nowMs;
      Serial.println("[MPU6050] Retrying initialization...");
      if (initMPU6050()) {
        startCalibration();
      }
    }

    udpTick++;
    if (udpTick >= UDP_DIVIDER) {
      udpTick = 0;
      sendTelemetryUdp(nowMs);
    }
  } else if (-diffUs > 1500) {
    // Let FreeRTOS idle (WFI) between 10ms samples instead of busy-spinning at 100% CPU
    delay(1);
  }
}
