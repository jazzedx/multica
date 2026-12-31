# Dispatch and recovery contracts

## Retransmission

Choose a fresh UUID before the first transmission and keep it until the outcome has been reconciled. Do not put credentials, paths or instructions in keys.

- Manual issue or task reruns and manual wakeups accept `Idempotency-Key` and return a `Location` pointing to the receipt. A conflicting key returns HTTP 409. New keys represent separate requests. All calls go through the original access checks.
- When one running agent sets up a one-shot callback and its fallback timer, send the same `Dispatch-Intent` UUID when saving both rules. The authorized source run, issue, creator, target, instruction, parent comment and revision must agree. Manual triggers of these rules join the same intent. Recurring schedules, unrelated steps and rules without a proven common intent stay independent.
- After a lost response, read `GET /api/issues/{id}/dispatch-receipts/{requestId}` or `GET /api/issues/{id}/task-runs/{runId}/dispatch-receipts`. A `run.` handle is a lookup for an existing run. It cannot prove the key used by an old client. A `key.` handle is a derived opaque reference for a non-UUID key.
- An execution receipt cannot prove that a third party committed a change. Check that system using its original operation reference before resuming. Keep unknown writes paused.

## Optional verified quota groups

Leave `MULTICA_DISPATCH_QUOTA_SCOPES` unset when billing ownership is unknown. Configure identical JSON on all API nodes only after an operator has checked the provider's billing records. An entry covers one provider, model and shared billing scope in one workspace. Use the same scope identifier for models that draw on the same allocation.

```json
[
  {
    "workspace_id": "11111111-1111-4111-8111-111111111111",
    "scope_id": "allocation-a",
    "provider": "codex",
    "model": "original-model",
    "runtime_ids": ["22222222-2222-4222-8222-222222222222"],
    "verified_at": "2026-01-01T00:00:00Z"
  },
  {
    "workspace_id": "11111111-1111-4111-8111-111111111111",
    "scope_id": "allocation-b",
    "provider": "codex",
    "model": "alternate-model",
    "runtime_ids": ["22222222-2222-4222-8222-222222222222"],
    "verified_at": "2026-01-01T00:00:00Z",
    "approved_replacements": [
      {
        "id": "approved-change",
        "from_scope": "allocation-a",
        "valid_until": "2026-01-02T00:00:00Z",
        "reachable": true,
        "capabilities_equivalent": true,
        "cost_ceiling_checked": true,
        "data_scope_checked": true,
        "security_equivalent": true
      }
    ]
  }
]
```

The timestamps are examples. Update the verification timestamp only when an operator has established the current allocation. A matching explicit provider quota refusal and model usage pause new claims. A later success or positive provider observation can clear the pause. Existing runs continue.

The service does not switch models or credentials automatically. After an authorized change to the agent, show its model, cost and data handling differences to the requester. A fresh rerun of the refused source requires the original requester to send `fresh: true`, a new `Idempotency-Key` and `Confirm-Dispatch-Alternative` matching the reviewed approval ID. The approval must remain valid until launch. Existing access, approval, cleanup, stop and budget controls continue to apply.
