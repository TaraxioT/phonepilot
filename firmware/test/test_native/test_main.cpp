// One Unity runner for every native test file in this folder.
#include <unity.h>

void run_hid_tests();
void run_adv_tests();
void run_settings_tests();
void run_command_tests();
void run_exec_tests();
void run_backoff_tests();
void run_ota_tests();
void run_setup_tests();
void run_bond_tests();
void run_links_tests();
void run_hw_tests();
void run_ui_tests();
void run_screen_tests();
void run_status_tests();
void run_secret_tests();
void run_name_flip_tests();

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  run_hid_tests();
  run_adv_tests();
  run_settings_tests();
  run_command_tests();
  run_exec_tests();
  run_backoff_tests();
  run_ota_tests();
  run_setup_tests();
  run_bond_tests();
  run_links_tests();
  run_hw_tests();
  run_ui_tests();
  run_screen_tests();
  run_status_tests();
  run_secret_tests();
  run_name_flip_tests();
  return UNITY_END();
}
