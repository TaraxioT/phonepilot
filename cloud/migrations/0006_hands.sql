-- iPhone "hands" (2026-11-29). iOS follows the Phonepilot Keyboard's pointer only while AssistiveTouch is on, and with it
-- on and the Keyboard away iOS shows its round floating button. So the hub turns AssistiveTouch on before it needs the
-- pointer and off when it is done, by running two Shortcuts the owner makes ("Phonepilot Hands On" / "Phonepilot Hands
-- Off", docs/setup.md). Additive only, so the previous Worker still runs on it.
--   hands_auto  0 = never (the owner keeps AssistiveTouch on all the time), 1 or NULL = yes (the default). Unused on Android.
ALTER TABLE phones ADD COLUMN hands_auto INTEGER;
