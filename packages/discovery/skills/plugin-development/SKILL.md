---
name: plugin-development
description: Develop, test, install or update standalone Flowx node, page and mixed plugins.
---

Use files as the current template. existing and existingNode are live lookups when requested. null means absent. Only look up missing details. operations lists allowed arguments. A trailing ? means optional.

- For a new plugin use one command to create sourceRoot/name exclusively and write the files only on success. Inspect existing sources before editing. Update existing.sourceDir, copying from dir if missing. Never edit system plugins or installed copies or scan the data directory. Bundle dependencies, use standalone ESM, register synchronously in apply and avoid symlinks. Keep tests inside the plugin.
- For nodes use ctx.nodes.z and omit builtin. For pages follow the DOM template, use asynchronous ctx.storage for JSON and avoid browser persistence. Skip node lookup for pages. Host storage is synchronous. Keep secrets on the host. For details read reference:node, reference:client, reference:storage or reference:lifecycle.
- Top-level pages registered with ctx.shell.registerPage use cache 'default' when omitted. Each window budgets 8 views including the active and pinned pages. Use 'disposable' to release on exit or 'pinned' to request residency. Of 7 permanent pins, 4 are reserved for first-party pages. Other views share 3 in request order. Excess requests use default LRU until promoted. Check the effective policy in plugin details. Pause visible-only work in deactivate, resume it in activate and release resources in dispose. Read reference:client for targets, temporary page.pin() locks and eviction tests.
- When asked to install or update, use one flowx_call with id action:plugin.install or action:plugin.reload and args {name,verify:true}. For a known node test use {name,verify:true,node,input,expected} in that same call. This checks and tests the staged source before publishing it. Failure or any difference from the expected JSON output blocks publication. Test and publication follow this turn's approval policy.
- Check checked, tested, active and restartRequired. For nodes verify output and nodeRegistered directly. No further lookup or retest is needed on success. Fix failures before retrying. For pages clientRegistered confirms registration only. Test interaction separately on the target instance or disclose mock DOM coverage.
- For checks or tests alone use action:plugin.check or action:plugin.test. To review output first, test separately with name, node and input. Tests are unsandboxed. Use synthetic data.
