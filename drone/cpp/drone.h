// drone.h - everything your sketch can read and do. The flight computer is an ESP32, so this is Arduino-style C++.
//
// Axes      body: x forward, y left, z up      world: x east, y north, z up
// Angles    radians. +roll = right side down (moves right)
//                    +pitch = nose down (moves forward)
//                    +yaw = turns left (counter-clockwise from above)
//           The craft starts on the pad facing east, so yaw 0 means "nose to the east".
//           A rocket stands on its tail: its long axis is body z.
//           So to move toward +x at yaw 0, pitch is positive. To move toward +y, roll is NEGATIVE.
// Timing    loop() runs 250 times a second.
// Names     your sketch may define its own PID, limit, dt and so on. Yours are used instead of the ones here.
#pragma once
#include <algorithm>
#include <cmath>
#include <concepts>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string_view>

struct Vec3 { float x = 0, y = 0, z = 0; };

namespace sim {
#define SIM_IMPORT(n) extern "C" __attribute__((import_module("env"), import_name(#n)))
SIM_IMPORT(sense) float sim_sense(int id);
SIM_IMPORT(motor) void sim_motor(int index, float value);
SIM_IMPORT(actuate) void sim_actuate(int kind, int index, float value);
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
inline unsigned long millis() { return (unsigned long)(now() * 1000); }
inline unsigned long micros() { return (unsigned long)(now() * 1e6); }
// delay() would stop the ESP32 from flying the craft. Compare millis() with a saved time instead.
void delay(unsigned long ms) __attribute__((unavailable("delay() would freeze your flight computer: compare millis() to a saved time instead")));
inline float radians(float deg) { return deg * PI / 180; }
inline float degrees(float rad) { return rad * 180 / PI; }
inline float limit(float x, float max) { return std::clamp(x, -max, max); }
inline float wrap(float a) { return std::atan2(std::sin(a), std::cos(a)); }   // to -PI..PI

// The usual Arduino helpers
using byte = uint8_t;
using boolean = bool;
constexpr float DEG_TO_RAD = PI / 180, RAD_TO_DEG = 180 / PI, HALF_PI = PI / 2, TWO_PI = PI * 2;
template <class A, class B> constexpr auto min(A a, B b) { return a < b ? a : b; }
template <class A, class B> constexpr auto max(A a, B b) { return a > b ? a : b; }
template <class T, class A, class B> constexpr T constrain(T x, A lo, B hi) { return x < lo ? (T)lo : x > hi ? (T)hi : x; }
template <class T> constexpr T sq(T x) { return x * x; }
inline float map(float x, float inLo, float inHi, float outLo, float outHi) { return outLo + (x - inLo) * (outHi - outLo) / (inHi - inLo); }
using std::abs, std::isnan;

// ---- Sensors. All of them are noisy, and some drift.
namespace imu {
inline Vec3 gyro() { return sim::v(0); }        // turn rates about body x, y, z (rad/s)
inline Vec3 accel() { return sim::v(3); }       // reads (0, 0, +9.8) when sitting level (m/s^2)
}
namespace baro {
inline float altitude() { return sim::s(6); }     // metres above the pad
inline float pressure() { return sim::s(23); }    // Pa
inline float temperature() { return sim::s(24); } // Celsius, outside air
}
namespace pitot { inline float airspeed() { return sim::s(26); } }     // m/s through the air; reads 0 below 2 m/s
namespace water { inline float depth() { return sim::s(27); } }        // metres below the sea surface, negative above it
namespace envelope { inline float overpressure() { return sim::s(25); } }   // balloon: kPa above the outside air
namespace compass { inline float heading() { return sim::s(7); } }   // yaw (rad)
namespace gps {                                 // updates 10 times a second, 0.1 s late
inline Vec3 position() { return sim::v(8); }    // metres from the pad: east, north, up
inline Vec3 velocity() { return sim::v(11); }   // m/s
inline int count() { return (int)sim::s(14); }  // goes up by one with each new fix
}
namespace battery {
inline float volts() { return sim::s(15); }
inline float amps() { return sim::s(16); }        // below zero while solar cells are charging it
inline float charge() { return sim::s(29); }      // 0 empty to 1 full
}

// ---- What the workshop knows about your build, and the job.
namespace craft {
inline float hoverThrottle() { return sim::s(18); }   // estimated throttle to hover, 0..1
inline float mass() { return sim::s(19); }            // kg
}
namespace job {
inline Vec3 target() { return sim::v(20); }       // same axes as gps::position(). On a course, the next gate
inline int gate() { return (int)sim::s(28); }     // how many gates you have passed
}

// ---- Outputs
namespace motors {
// Quadcopter: 0 front-left, 1 front-right, 2 rear-left, 3 rear-right. Your own design: the outputs you chose, 0 to 7.
// 0 = stopped, 1 = full throttle. Underwater thrusters also run backwards, down to -1.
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

// The parts below do nothing if your craft doesn't carry them.
namespace pyro { inline void fire(int channel) { sim::sim_actuate(0, channel, 1); } }   // ejection charge, or a rocket motor set to light on this channel. Rocket: 0 drogue, 1 main. Quadcopter: 0 rescue
namespace servo { inline void set(int index, float deg) { sim::sim_actuate(1, index, deg); } }   // degrees. Rocket fins: -15 to 15, all four positive rolls it left (+yaw). Your own design: -30 to 30, positive adds lift to that panel (an elevator then pushes the nose DOWN; an upright rudder turns LEFT)
namespace valve { inline void set(float open) { sim::sim_actuate(2, 0, open); } }       // solenoid valve, 0 shut to 1 open. Superpressure: lets ballast air out. Latex: lets gas out
namespace pump { // also fills (positive) or empties (negative) a water ballast tank
 inline void set(float power) { sim::sim_actuate(3, 0, power); } }      // air pump, 0 to 1. Adds ballast air, which makes a superpressure balloon sink
namespace burnwire { inline void heat(bool on) { sim::sim_actuate(4, 0, on ? 1 : 0); } } // nichrome: hold it on for about a second to cut the balloon loose

// ---- Debugging
inline void plot(std::string_view name, float value) { sim::sim_plot(name.data(), (int)name.size(), value); }   // a line in the flight recorder (up to 8)
inline void print(std::string_view text) { sim::sim_print(text.data(), (int)text.size()); }                      // printf() works too

struct SerialPort {   // prints to the console
  void begin(long) {}
  template <class... A> void printf(const char* format, A... values) { std::printf(format, values...); }
  void print(const char* s) { std::printf("%s", s); }
  void print(std::string_view s) { std::printf("%.*s", (int)s.size(), s.data()); }
  void print(char c) { std::printf("%c", c); }
  void print(bool b) { std::printf("%d", b); }
  template <std::floating_point T> void print(T x, int digits = 2) { std::printf("%.*f", digits, (double)x); }
  template <std::integral T> void print(T x) { if constexpr (std::is_signed_v<T>) std::printf("%lld", (long long)x); else std::printf("%llu", (unsigned long long)x); }
  void print(Vec3 v) { std::printf("%.2f, %.2f, %.2f", v.x, v.y, v.z); }
  template <class... A> void println(A... v) { if constexpr (sizeof...(v) > 0) print(v...); std::printf("\n"); }
};
inline SerialPort Serial;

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
  Vec3 up{0, 0, 1};  // which way is up, as seen from the craft. Works even when it points straight up or down
  void update() {
    Vec3 w = imu::gyro(), a = imu::accel();
    // The gyro turns our idea of "up"
    Vec3 u{up.x + (up.y * w.z - up.z * w.y) * dt, up.y + (up.z * w.x - up.x * w.z) * dt, up.z + (up.x * w.y - up.y * w.x) * dt};
    // The accelerometer corrects drift, but only counts when it feels about 1 g: in a hard turn it lies
    float pull = std::sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    float k = dt / trust * std::max(0.0f, 1 - std::fabs(pull / g - 1) * 2.5f);
    if (pull > 1) { u.x += k * (a.x / pull - u.x); u.y += k * (a.y / pull - u.y); u.z += k * (a.z / pull - u.z); }
    float n = std::sqrt(u.x * u.x + u.y * u.y + u.z * u.z);
    up = Vec3{u.x / n, u.y / n, u.z / n};
    roll = std::atan2(up.y, up.z);
    pitch = std::atan2(-up.x, std::hypot(up.y, up.z));
    // Turning about the vertical changes the heading. Pointing straight up or down there is no heading, so follow the compass
    float flat = std::max(0.05f, up.y * up.y + up.z * up.z);
    yaw = wrap(yaw + (up.y * w.y + up.z * w.z) / flat * dt);
    yaw = wrap(yaw + 4 * dt / trust * wrap(compass::heading() - yaw));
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
