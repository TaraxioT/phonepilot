# Spike S1 — pointer check page (throwaway)

`server.mjs` serves `page.html` and records every pointer/scroll/input/visibility event the phone's browser sees.
`run.mjs` sends commands to the bridge (through the hub's internal API) and scores where taps landed.

```
node spikes/s1-pointer-check/server.mjs --port 8798      # then expose with a quick tunnel and open it on the phone
node spikes/s1-pointer-check/run.mjs --hub http://127.0.0.1:8797 --rig RIG --token INTERNAL_TOKEN --page http://127.0.0.1:8798 taps
```
