# PlatformIO extra script (native env only, pre): builds U8g2's C core (src/clib/*.c) for the host so the Clicker
# screen renderer (src/ui/Render.cpp) and the PNG test run without the board. The Arduino wrapper classes are not
# built (lib_ignore = U8g2 in platformio.ini) because they need Arduino.h. Fails the build if the library is missing.
from pathlib import Path

Import("env")  # noqa: F821 (SCons)

libdeps = Path(env.subst("$PROJECT_LIBDEPS_DIR")) / env.subst("$PIOENV")
clib = next((p / "src" / "clib" for p in sorted(libdeps.glob("U8g2*")) if (p / "src" / "clib" / "u8g2.h").exists()), None)
if clib is None:
    raise RuntimeError(f"native_u8g2.py: U8g2 not found in {libdeps}; run `pio pkg install -e native`")

env.Append(CPPPATH=[str(clib.parent)])  # sources include <clib/u8g2.h>, as U8g2lib.h does
env.BuildSources("$BUILD_DIR/u8g2_clib", str(clib), src_filter="+<*.c>")


def c_without_cxx_flags(env, node):
    # build_flags go to C and C++ alike; a C++ -std breaks the C compile, and U8g2's own warnings are not ours.
    flags = [f for f in env["CCFLAGS"] if not (isinstance(f, str) and (f.startswith("-std=gnu++") or f == "-Wall"))]
    return env.Object(node, CCFLAGS=flags + ["-w"])


env.AddBuildMiddleware(c_without_cxx_flags, "*.c")
