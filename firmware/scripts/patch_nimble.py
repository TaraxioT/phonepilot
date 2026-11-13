# PlatformIO extra script (F6): lets a characteristic write fail with an ATT error.
# NimBLE-Arduino 2.5.x answers every GATT write with 0 after writeEvent(); the setup service's `control`
# characteristic must reject bad JSON with an ATT error (contracts/src/setup.ts). This compiles a patched copy of
# NimBLEServer.cpp in which the write path returns nimble_arduino_write_status(att): a weak hook (0 by default)
# that firmware/src/setup/BleSetup.cpp overrides. The library in .pio/libdeps stays untouched.
# If the anchor text changes in a newer NimBLE-Arduino, the build fails here instead of silently accepting bad writes.
from pathlib import Path

Import("env")  # noqa: F821 (SCons)

ANCHOR = "            pAtt->writeEvent(buf, len, peerInfo);\n            return 0;\n"
PATCHED = "            pAtt->writeEvent(buf, len, peerInfo);\n            return nimble_arduino_write_status(pAtt);\n"
HOOK = (
    '\nextern "C" int __attribute__((weak)) nimble_arduino_write_status(void* att) { (void)att; return 0; }\n'
)


def patch_server(env, node):
    src = Path(node.srcnode().get_abspath())
    text = src.read_text()
    if text.count(ANCHOR) != 1:
        raise RuntimeError(f"patch_nimble.py: write-path anchor not found once in {src}; review the patch for this NimBLE-Arduino version")
    # Insert the weak hook after the last #include so it is declared before handleGattEvent.
    head, sep, tail = text.rpartition("\n#include")
    line_end = tail.index("\n")
    text = head + sep + tail[: line_end + 1] + HOOK + tail[line_end + 1 :]
    out = Path(env.subst("$BUILD_DIR")) / "nimble_patched" / "NimBLEServer.cpp"
    out.parent.mkdir(parents=True, exist_ok=True)
    patched = text.replace(ANCHOR, PATCHED)
    if not out.exists() or out.read_text() != patched:
        out.write_text(patched)
    return env.Object(str(Path(env.subst("$BUILD_DIR")) / "nimble_patched" / "NimBLEServer.o"), str(out),
                      CPPPATH=env.get("CPPPATH", []) + [str(src.parent)])


env.AddBuildMiddleware(patch_server, "*/NimBLE-Arduino/src/NimBLEServer.cpp")
