// Golden vectors from contracts/fixtures (shared with every lane).
#pragma once
#include <dirent.h>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#ifndef FIXTURES_DIR
#error "FIXTURES_DIR must point at contracts/fixtures"
#endif

inline std::string readFixture(const std::string& rel) {
  std::ifstream f(std::string(FIXTURES_DIR) + "/" + rel);
  std::stringstream ss; ss << f.rdbuf();
  return ss.str();
}
/** Files in FIXTURES_DIR/<sub> whose names start with `prefix`, as paths relative to FIXTURES_DIR. */
inline std::vector<std::string> listFixtures(const std::string& sub, const std::string& prefix) {
  std::vector<std::string> out;
  const std::string dir = std::string(FIXTURES_DIR) + (sub.empty() ? "" : "/" + sub);
  if (DIR* d = opendir(dir.c_str())) {
    while (dirent* e = readdir(d)) {
      std::string n = e->d_name;
      if (n.rfind(prefix, 0) == 0 && n.size() > 5 && n.substr(n.size() - 5) == ".json") out.push_back(sub.empty() ? n : sub + "/" + n);
    }
    closedir(d);
  }
  return out;
}
