// The kind of code people paste in: Arduino habits, its own PID and dt, using namespace std.
#include <Arduino.h>
#include <vector>
#include <math.h>
using namespace std;

const float dt = 0.004;
#define TARGET_ALT 10

struct PID {
  float kp, ki, kd, sum = 0, prev = 0;
  PID(float p, float i, float d) : kp(p), ki(i), kd(d) {}
  float update(float e) { sum = constrain(sum + e * dt, -3, 3); float d = (e - prev) / dt; prev = e; return kp * e + ki * sum + kd * d; }
};
float limit(float x, float lo, float hi) { return max(lo, min(hi, x)); }
Attitude att;
Altitude alt;
PID height(0.10, 0.03, 0);
unsigned long last = 0;
vector<float> history;

void setup() {
  Serial.begin(115200);
  Serial.println("ready");
}

void loop() {
  att.update();
  alt.update(att);
  Vec3 w = imu::gyro();
  float climb = constrain(TARGET_ALT - alt.height, -2, 2);
  float t = craft::hoverThrottle() + height.update(climb - alt.climb);
  motors::mix(limit(t, 0, 0.9), 0.03 * (-6 * att.roll - w.x), 0.03 * (-6 * att.pitch - w.y), 0.1 * (-2 * att.yaw - w.z));
  if (millis() - last >= 1000) {
    last = millis();
    history.push_back(alt.height);
    Serial.print("t="); Serial.print(last / 1000); Serial.print(" h="); Serial.println(alt.height, 1);
    Serial.println(map(alt.height, 0, 10, 0, 100)); Serial.println(true); Serial.println((long)5); Serial.println(abs(-2.5)); Serial.println(sq(3));
  }
}
