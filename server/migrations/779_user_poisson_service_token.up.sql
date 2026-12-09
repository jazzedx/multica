CREATE TABLE user_poisson_service_token (
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    service text NOT NULL,
    sealed_token bytea NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, service)
);
