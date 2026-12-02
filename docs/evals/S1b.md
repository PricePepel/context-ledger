## S1b — Honest speed-up and peak KV on the swarm page (defined 2026-11-22, before the code)

The 2026-11-22 live run (S1 above) showed two misleading tiles. "Speed-up" divided the sum of each agent's own time *while sharing the GPU* by the wall time (53× for 100 agents), but each request is slower under load, so the honest figure against one agent run alone was about 23–30×. "KV cache in use" read 0% because the last sample is taken after the agents finish.

| What | Pass when |
| --- | --- |
| Solo baseline | Before the agents start, a live run sends one warm-up request (not timed) and then `SWARM_BASELINE_RUNS` timed requests (default 3, 1 to 5) to each server alone, one at a time, and keeps the median per server. The baseline uses the same prompt shape as an agent (report 1) and its tokens are not added to the run's totals. It is measured once per ledger process for the same set of servers and models and reused by later runs, with the time it was measured. |
| Speed-up | `speed-up = estimated one-after-another ÷ wall time`, where the estimate adds each finished agent's server baseline. A test with a server that answers slower under load than alone shows the speed-up uses the solo baseline (and is below the old sum ÷ wall ratio). If the baseline fails, the run still goes on and the speed-up says "not measured". |
| Old figure | The sum of agents' own times is no longer shown as a speed-up or as "one after another". It stays in the API as `agentMsSum` only. |
| KV peak | The KV-cache tile shows the highest value sampled during the run (across servers and samples), labelled as the peak, not the last sample. A test with a server whose KV gauge is high during the run and 0 afterwards shows the peak, not 0. |
| Simulated | A simulated run shows "not measured" for the speed-up, the one-after-another estimate and the KV peak; no baseline is taken. |
| Safety | Baseline requests use the same request path as agents: loopback servers from `SWARM_URLS` only, `redirect: 'error'`, timeouts and the 256 KiB body cap. The page renders with `textContent` only. |
| Browser | The simulated Playwright run shows "not measured" on the speed-up tile. |

**Codex review, round 1** (of ed890ea), each finding fixed with a regression test:

- (medium) Failed agents were credited with a full solo run, so fast errors could raise the speed-up and an all-failed run could still show one. Only agents that answered count now (`answeredForSpeedup` in the API, "N answers ×" on the page).
- (medium) The baseline timed any HTTP 200, even a reply with no usable answer. Each baseline reply must now pass `parseAnswer`, the check an agent's reply passes; otherwise there is no baseline and no speed-up.
- (medium) The timed requests read the same report as the warm-up, so they reused more of the prefix cache than agents do, and the page did not say the figure was a warm, possibly reused baseline. Timed requests now read reports 2 to N+1 after a warm-up on report 1, and the page says "per agent alone, warm (median of 3, measured at / reused from HH:MM)".
- (low) The median of an even count took the lower middle value: it is now the mean of the two middle values.
- (low) Playwright did not check the speed-up tile: the simulated journey now checks "not measured" on the speed-up and KV-peak tiles.
- (low) Test robustness: the solo-time ceiling is loosened for busy runners, the stale path now also checks the kept peak, and a new test checks the warm-up is not timed and each server gets its own median.

**Codex review, round 2** (of 497612e): the round 1 fixes are correct. Fixed with tests:

- (medium) The baseline used the run's seed, so it sent the first agents' exact prompts before the run and a prefix cache could serve them faster, inflating the speed-up. The baseline now reads reports from its own seed (`baselineSeed`), and a test checks no baseline prompt is a run prompt.
- (low) With several servers the note multiplied the total answer count by every server's time. Each server now shows its own answers × solo time (`perServer[].answered` in the API).
- (low) The warm-up test could pass with the warm-up included: it now uses distinct timings and two timed runs, so only the right samples give the expected median.
- (low) The unusable-reply test failed at the warm-up: it now has a valid warm-up and an unusable timed reply, and a new case has a valid baseline followed by every agent failing (no speed-up, the run fails).

Left as is, and named: the cache key cannot see a changed GPU load or a server restart under the same model name. The page shows when the baseline was measured and whether it was reused; restarting the ledger measures it again.

**Live check** (2026-11-22, laptop GPU, Qwen2.5-7B-Instruct-AWQ on vLLM, 64 at once, 100 agents, synthetic reports; aggregates only):

| Run | Baseline | Wall time | One after another | Speed-up | Old ratio (agents' own times) | KV peak | KV last sample |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | measured, 0.80 s alone | 5.32 s | 79.9 s | 15.0× | 55.8× | 5.1% | 0% |
| 2 | reused | 3.56 s | 79.9 s | 22.4× | 50.9× | 5.5% | 0% |
| 3 | reused | 3.66 s | 79.9 s | 21.8× | 51.5× | 5.2% | 0% |
| 4 | reused | 3.85 s | 79.9 s | 20.8× | 53.2× | 5.6% | 0% |
| 5 | reused | 3.66 s | 79.9 s | 21.8× | 51.3× | 5.3% | 0% |
| page | reused | 3.60 s | 79.9 s | 22.2× | not shown | 5% | not shown |

All 100 agents answered in every run, with 100/100 quotes verified and answers correct on the page run. The first run after a server start is slower (the server is still warming up), so quote a warm run: **about 21–22× faster**. That is a little below the earlier 23–30× estimate because the warm solo time with a shared prefix is 0.80 s, not the 1.05 s mean of the earlier cold single-agent runs. The old figure was 51–56×, more than twice the honest one. The last KV sample was 0% every time, so without the peak the tile would still read 0%; the peak is about 5%. All gates pass.
