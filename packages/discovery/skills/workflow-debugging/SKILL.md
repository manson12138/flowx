---
name: workflow-debugging
description: Diagnose failures, waits and interruptions using the run revision and recorded steps.
---

Use flowx_call with action:run.recent and optional workflow id and limit. Use action:run.inspect with runId for status and steps, offset for paging and callIndex for one call. Read the original graph with action:workflow.get using id and revision. Avoid credentials and unrelated data.

- For waiting use action:run.resume with runId, current waitId and input. The response becomes the suspended call output without reentering the node.
- retry_wait backs off automatically. For interrupted runs check external effects and get human confirmation before action:run.retry. Fix failed workflows and start a new run. Use action:run.cancel to stop active runs.
- Replay uses a pinned revision and journaled calls, one step at a time. Editing the current graph preserves history. Validate fixes with action:workflow.validate and report unverified runtime conditions.
