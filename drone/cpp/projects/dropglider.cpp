// Balloon-dropped glider. Rides up to 500 m, burns through the line, then glides back and circles down over the pad.
// The line is tied to the tail, so it hangs nose down and picks up speed the moment it drops.
// Servos: 0 left aileron, 1 right aileron, 2 elevator, 3 rudder.
#include "drone.h"

Attitude att;
Altitude alt;
bool dropped = false;
float dropTime = 0;

void setup() {}

void loop() {
  att.update();
  alt.update(att);
  if (!dropped) {
    bool high = alt.height > 500;
    static float burning = 0;
    burnwire::heat(high);
    if (high) burning += dt;
    if (burning > 1.5f) { dropped = true; dropTime = now(); burnwire::heat(false); print("Gliding"); }
    return;
  }
  Vec3 spin = imu::gyro(), pos = gps::position(), vel = gps::velocity();

  float home = std::atan2(-pos.y, -pos.x), track = std::hypot(vel.x, vel.y) > 3 ? std::atan2(vel.y, vel.x) : att.yaw;
  float rollWanted = limit(-1.2f * wrap(home - track), 0.5f);
  if (now() - dropTime < 4) rollWanted = 0;             // first pick up speed, wings level
  if (alt.height < 8) rollWanted = limit(rollWanted, 0.1f);

  // No engine, so the elevator controls speed: too slow -> nose down
  // Fly fast to push through the wind on the way home, slow down to circle
  float away = std::hypot(pos.x, pos.y), speed = away > 150 ? 14 : 9.5f;
  float pitchWanted = limit(0.10f + 0.04f * (speed - pitot::airspeed()), 0.35f);
  if (alt.height < 2.0f) pitchWanted = -0.06f;          // flare

  // In a spin one wing is stalled and the ailerons only make it worse: centre them, push the nose down, rudder against the turn
  static float turning = 0;
  turning += 0.02f * (spin.z - turning);
  if (std::fabs(turning) > 1.8f && pitot::airspeed() < 9) {
    servo::set(0, 0); servo::set(1, 0); servo::set(2, 25); servo::set(3, turning > 0 ? -30 : 30);
    return;
  }

  float roll = 60 * (rollWanted - att.roll) - 9 * spin.x;
  servo::set(0, limit(roll, 25));
  servo::set(1, limit(-roll, 25));
  servo::set(2, limit(70 * (pitchWanted - att.pitch) - 12 * spin.y, 25));
  servo::set(3, limit(-8 * spin.z, 15));
  plot("distance home", away);
}
