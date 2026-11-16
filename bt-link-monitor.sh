#!/bin/zsh
# Live Mac -> Bluetooth speaker link quality (A2DP). Ctrl-C to stop.
# ReTx% = packets the Mac had to resend; NoSync = speaker didn't answer in its slot.
/usr/bin/log stream --style compact --predicate 'process == "bluetoothd" AND eventMessage CONTAINS "A2DP LinkQualityReport"' |
  perl -ne 'if(/ (\d\d:\d\d:\d\d).*ReTx = ([\d.]+)% \(\s*(\d+) \/\s*(\d+)\), NAK =\s*(\d+), NoSync =\s*(\d+).*RSSI =\s*(-?\d+), \{50,75,90\}th Noise = \{\s*(-?\d+)/){$|=1; printf "%s  ReTx %5.1f%%  (%3d/%3d)  NAK %3d  NoSync %3d  RSSI %4d  noise %4d  %s\n",$1,$2,$3,$4,$5,$6,$7,$8,"#"x int($2/2)}'
