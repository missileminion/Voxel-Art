// drone.h - everything your sketch can read and do.
//
// Axes      body: x forward, y left, z up      world: x east, y north, z up
// Angles    radians. +roll = right side down (moves right)
//                    +pitch = nose down (moves forward)
//                    +yaw = turns left (counter-clockwise from above)
//           The craft starts on the pad facing east, so yaw 0 means "nose to the east".
// Timing    loop() runs 250 times a second.
#pragma once
#include <algorithm>
#include <cmath>
#include <string_view>

struct Vec3 { float x = 0, y = 0, z = 0; };

namespace sim {
#define SIM_IMPORT(n) extern "C" __attribute__((import_module("env"), import_name(#n)))
SIM_IMPORT(sense) float sim_sense(int id);
SIM_IMPORT(motor) void sim_motor(int index, float value);
SIM_IMPORT(plot) void sim_plot(const char* name, int len, float value);
SIM_IMPORT(print) void sim_print(const char* text, int len);
#undef SIM_IMPORT
inline float s(int id) { return sim_sense(id); }
inline Vec3 v(int id) { return {s(id), s(id + 1), s(id + 2)}; }
}

constexpr float dt = 0.004f;     // seconds between loop() calls
constexpr float g = 9.80665f;    // m/s^2
constexpr float PI = 3.14159265f;

inline float now() { return sim::s(17); }   // seconds since launch
inline float radians(float deg) { return deg * PI / 180; }
inline float degrees(float rad) { return rad * 180 / PI; }
inline float limit(float x, float max) { return std::clamp(x, -max, max); }
inline float wrap(float a) { return std::atan2(std::sin(a), std::cos(a)); }   // to -PI..PI

// ---- Sensors. All of them are noisy, and some drift.
namespace imu {
inline Vec3 gyro() { return sim::v(0); }        // turn rates about body x, y, z (rad/s)
inline Vec3 accel() { return sim::v(3); }       // reads (0, 0, +9.8) when sitting level (m/s^2)
}
namespace baro { inline float altitude() { return sim::s(6); } }     // metres above the pad
namespace compass { inline float heading() { return sim::s(7); } }   // yaw (rad)
namespace gps {                                 // updates 10 times a second, 0.1 s late
inline Vec3 position() { return sim::v(8); }    // metres from the pad: east, north, up
inline Vec3 velocity() { return sim::v(11); }   // m/s
inline int count() { return (int)sim::s(14); }  // goes up by one with each new fix
}
namespace battery {
inline float volts() { return sim::s(15); }
inline float amps() { return sim::s(16); }
}

// ---- What the workshop knows about your build, and the job.
namespace craft {
inline float hoverThrottle() { return sim::s(18); }   // estimated throttle to hover, 0..1
inline float mass() { return sim::s(19); }            // kg
}
namespace job { inline Vec3 target() { return sim::v(20); } }   // same axes as gps::position()

// ---- Outputs
namespace motors {
// 0 front-left, 1 front-right, 2 rear-left, 3 rear-right.   0 = stopped, 1 = full throttle.
inline void set(int index, float value) { sim::sim_motor(index, value); }
inline void setAll(float value) { for (int i = 0; i < 4; i++) set(i, value); }

// Turn throttle + roll/pitch/yaw commands into four motor values.
// If a motor would go past 0 or 1, all four shift together so steering keeps priority over lift.
inline void mix(float throttle, float roll, float pitch, float yaw) {
  float m[4] = {throttle + roll - pitch + yaw, throttle - roll - pitch - yaw,
                throttle + roll + pitch - yaw, throttle - roll + pitch + yaw};
  float hi = std::max({m[0], m[1], m[2], m[3]}), lo = std::min({m[0], m[1], m[2], m[3]});
  float shift = hi > 1 ? 1 - hi : lo < 0 ? std::min(-lo, 1 - hi) : 0;
  for (int i = 0; i < 4; i++) set(i, m[i] + shift);
}
}

// ---- Debugging
inline void plot(std::string_view name, float value) { sim::sim_plot(name.data(), (int)name.size(), value); }   // a line in the flight recorder (up to 8)
inline void print(std::string_view text) { sim::sim_print(text.data(), (int)text.size()); }                      // printf() works too

// ---- Building blocks. Use them, or write better ones.

// Classic PID on an error signal. maxI limits the integral's share of the output.
struct PID {
  float kp, ki, kd, maxI = 1;
  float integral = 0, last = NAN;
  float step(float error) {
    integral = limit(integral + ki * error * dt, maxI);
    float d = std::isnan(last) ? 0 : (error - last) / dt;
    last = error;
    return kp * error + integral + kd * d;
  }
  void reset() { integral = 0; last = NAN; }
};

// Estimates roll, pitch and yaw: trust the gyro over short times, gravity and the compass over long ones.
struct Attitude {
  float roll = 0, pitch = 0, yaw = 0;
  float trust = 4;   // seconds; higher trusts the gyro for longer
  void update() {
    Vec3 w = imu::gyro(), a = imu::accel();
    float turn = std::sin(roll) * w.y + std::cos(roll) * w.z;
    float dRoll = w.x + std::tan(limit(pitch, 1.4f)) * turn;
    float dPitch = std::cos(roll) * w.y - std::sin(roll) * w.z;
    float dYaw = turn / std::cos(limit(pitch, 1.4f));
    float k = dt / trust;
    roll += dRoll * dt;
    pitch += dPitch * dt;
    yaw = wrap(yaw + dYaw * dt);
    roll += k * wrap(std::atan2(a.y, a.z) - roll);
    pitch += k * (std::atan2(-a.x, std::hypot(a.y, a.z)) - pitch);
    yaw = wrap(yaw + 4 * k * wrap(compass::heading() - yaw));
  }
};

// Estimates height and climb rate by blending the accelerometer with the barometer.
struct Altitude {
  float height = 0, climb = 0, bias = 0;
  void update(const Attitude& att) {
    Vec3 a = imu::accel();
    float up = -std::sin(att.pitch) * a.x + std::cos(att.pitch) * (std::sin(att.roll) * a.y + std::cos(att.roll) * a.z) - g;
    float error = baro::altitude() - height;
    bias -= 0.1f * error * dt;
    climb += (up - bias + 1.0f * error) * dt;
    height += (climb + 1.6f * error) * dt;
  }
};
