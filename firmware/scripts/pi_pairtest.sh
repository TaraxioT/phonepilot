#!/bin/bash
# On the Pi: pair the Pi (as a HID host) with the bridge at ADDR. btmon trace in /tmp/btmon.txt.
A=$1
sudo timeout 40 btmon > /tmp/btmon.txt 2>&1 &
sleep 1
(echo "agent NoInputNoOutput"; echo "default-agent"; echo "remove $A"; sleep 1; echo "scan le"; sleep 6; echo "scan off"; sleep 1;
 echo "pair $A"; sleep 12; echo "trust $A"; echo "connect $A"; sleep 8; echo "info $A"; sleep 1; echo quit) \
  | bluetoothctl 2>&1 | sed "s/\x1b\[[0-9;]*m//g" | grep -E "Pair|Bond|Connected:|fail|Fail|succe" | tail -12
sleep 2
