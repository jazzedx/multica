-- Workspace-scoped experience feedback (Vertex Feedback Hub). Deliberately no FKs;
-- workspace delete and feedback delete clean up in application code.

CREATE TABLE experience_feedback (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     UUID NOT NULL,
    type_key         TEXT NOT NULL
        CHECK (type_key IN ('problem', 'optimization', 'requirement')),
    number           INTEGER NOT NULL CHECK (number > 0),
    title            TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 500),
    body             TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 50000),
    scene_key        TEXT NOT NULL CHECK (char_length(scene_key) BETWEEN 1 AND 128),
    status           TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending', 'accepted', 'declined',
            'in_progress', 'awaiting_verification', 'closed'
        )),
    reporter_user_id UUID NOT NULL,
    handler_type     TEXT CHECK (handler_type IN ('member', 'agent')),
    handler_id       UUID,
    linked_issue_id  UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (
        (handler_type IS NULL AND handler_id IS NULL)
        OR (handler_type IS NOT NULL AND handler_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX uq_experience_feedback_workspace_type_number
    ON experience_feedback (workspace_id, type_key, number);

CREATE TABLE experience_feedback_counter (
    workspace_id UUID NOT NULL,
    type_key     TEXT NOT NULL
        CHECK (type_key IN ('problem', 'optimization', 'requirement')),
    counter      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace_id, type_key)
);

CREATE TABLE experience_feedback_event (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  UUID NOT NULL,
    feedback_id   UUID NOT NULL,
    kind          TEXT NOT NULL
        CHECK (kind IN ('status_change', 'assignment', 'system')),
    actor_type    TEXT NOT NULL CHECK (actor_type IN ('member', 'agent')),
    actor_id      UUID NOT NULL,
    from_status   TEXT,
    to_status     TEXT,
    payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE experience_feedback_comment (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    feedback_id  UUID NOT NULL,
    parent_id    UUID,
    author_type  TEXT NOT NULL CHECK (author_type IN ('member', 'agent')),
    author_id    UUID NOT NULL,
    content      TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 20000),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);