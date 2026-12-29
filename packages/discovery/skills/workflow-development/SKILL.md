---
name: workflow-development
description: Create, edit, validate and test Flowx canvas workflows.
---

Use the live schemas and their exact type names. available lists current IDs. existing is the matching workflow or null. Use flowx_read only for missing details. The control syntax below suffices for basic branching and loops when the types are available. Use flowx_search if the list is truncated. operations lists allowed arguments. A trailing ? means optional.

For a requested workflow, save directly in Flowx with action:workflow.create or action:workflow.update. Validation alone does not save. If the operation is missing, explain the restriction and stop. Do not write a JSON file or ask the user to import one unless they requested an export. Confirm the saved ID and revision before reporting creation.

When asked to validate, save, run and check the result, send the graph once with flowx_call. Example for a host with a manual trigger and delay

    {"id":"action:workflow.create","args":{"id":"demo","graph":{"nodes":[{"id":"start","type":"trigger.manual","position":{"x":0,"y":100}},{"id":"wait","type":"delay","position":{"x":360,"y":100},"config":{"durationMs":"{{input.ms}}"}}],"edges":[{"id":"e1","from":"start","to":"wait"}]},"run":{"input":{"ms":1}}}}

- Include run only for requested execution. Validation blocks invalid saves. Fix issues, missingNodes or incompleteReason before resubmitting. Save and run can require separate approval. Check run.status and run.output directly. Never recreate if saved=true. For a pending run use action:run.inspect with runId. Individual steps use callIndex starting at 1.
- Use action:workflow.validate for validation alone. To validate and save without running, use create or update with verify=true. Before updating, call action:workflow.get, preserve the full graph and positions and supply the current revision. Changes may stop runs. Read again on conflicts.
- New automatic triggers start disabled. For requested scheduled delivery, enable with action:workflow.triggers using the saved id, revision and enabled=true. Verify triggersEnabled before reporting activation. Do not send a test message unless requested.
- For a one-time schedule, connect trigger.schedule → workflow.disableTriggers → task when available. This step takes no config and turns off all automatic starts for its own workflow, even on manual runs. The current run continues.
- Workflow IDs match ^[A-Za-z][A-Za-z0-9_-]*$. Use unique node and edge IDs. Avoid input, prev, loop and prototype keys as node IDs. Always give every new node a distinct position {x,y} to prevent overlap. Use columns 360 px apart and separate branch rows by 260 px. Allow extra room for bash. Without triggers, one step has no incoming edges. Triggers accept no incoming edges and all connected triggers target the same first step. All steps must be reachable. trigger.schedule takes cron and timezone. Manual runs skip triggers.
- Execution is sequential. Each exit allows one edge. Merges and back edges are valid. No self edges or parallel branches. Omit fromPort on ordinary steps. Use string fromPort "true" or "false" on flow.if (left, operator, right). Use flow.loop with count for repetitions or flow.foreach with items for arrays. Both take one of these fields, route "body" back to the controller and use "done" to continue or leave it open to return {count,results}. Close both branches inside loops. Resume the outer loop from the inner "done".
- Whole values like {{input.x}}, {{prev}} and {{stepId.field}} preserve types. Reference only executed steps. In loops use {{loop.index}}, {{loop.item}} and {{loop.results}}. Templates cannot compute expressions. In js use ctx.input and return a JSON object. Scripts have host privileges.
