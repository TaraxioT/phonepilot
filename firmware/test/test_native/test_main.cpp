// One Unity runner for every native test file in this folder.
#include <unity.h>

void run_hid_tests();
void run_settings_tests();
void run_command_tests();
void run_exec_tests();
void run_backoff_tests();
void run_ota_tests();
void run_setup_tests();

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  run_hid_tests();
  run_settings_tests();
  run_command_tests();
  run_exec_tests();
  run_backoff_tests();
  run_ota_tests();
  run_setup_tests();
  return UNITY_END();
}
