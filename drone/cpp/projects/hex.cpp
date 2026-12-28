// Six motors. Outputs: 0 front-left, 1 front-right, 2 left, 3 right, 4 rear-left, 5 rear-right.
// Left and right turn the other way from the corners, so yaw needs its own mixing table.
#include "drone.h"

Attitude att;
Altitude alt;
PID climbPid{0.10, 0.06, 0, 0.3};
PID eastPid{1.8, 0.7, 0, 5}, northPid{1.8, 0.7, 0, 5};

//                      FL     FR     L      R     RL     RR
const float ROLL[]  = { 0.5f, -0.5f,  1,    -1,    0.5f, -0.5f};
const float PITCH[] = {-1,    -1,     0,     0,    1,     1};
const float YAW[]   = {-1,     1,     1,    -1,   -1,     1};   // a propeller spinning one way twists the frame the other way

void setup() {}

void loop() {
  att.update();
  alt.update(att);
  Vec3 spin = imu::gyro(), goal = job::target(), pos = gps::position(), vel = gps::velocity();

  // Rescue: if it is ever upside down, stop the motors and open the parachute
  static bool rescue = false;
  if (std::cos(att.roll) * std::cos(att.pitch) < 0) rescue = true;
  if (rescue) { for (int i = 0; i < 6; i++) motors::set(i, 0); pyro::fire(0); return; }

  float throttle = craft::hoverThrottle() + climbPid.step(limit(goal.z - alt.height, 2) - alt.climb);
  float pushEast = 0, pushNorth = 0;
  if (alt.height > 1) {
    pushEast  = limit(eastPid.step(limit(0.7f * (goal.x - pos.x), 4) - vel.x), 5);
    pushNorth = limit(northPid.step(limit(0.7f * (goal.y - pos.y), 4) - vel.y), 5);
  }
  float c = std::cos(att.yaw), s = std::sin(att.yaw);
  float pitchWanted = std::atan2(c * pushEast + s * pushNorth, g);
  float rollWanted  = -std::atan2(-s * pushEast + c * pushNorth, g);

  float roll  = limit(0.035f * (5 * (rollWanted - att.roll) - spin.x), 0.2f);
  float pitch = limit(0.035f * (5 * (pitchWanted - att.pitch) - spin.y), 0.2f);
  float yaw   = limit(0.12f * (2 * wrap(-att.yaw) - spin.z), 0.08f);
  throttle = limit(throttle / (std::cos(att.roll) * std::cos(att.pitch)), 0.8f);
  for (int i = 0; i < 6; i++) motors::set(i, throttle + roll * ROLL[i] + pitch * PITCH[i] + yaw * YAW[i]);
}
