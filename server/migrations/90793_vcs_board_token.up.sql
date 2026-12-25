-- The board service token: one fixed credential an admin stores for a code
-- host, which the repository and board reads act as. It is independent of each
-- member's own token, so a workspace whose members have not bound one still
-- sees code data; pushing code and opening pull requests keep acting as the
-- member who asked for them. Empty means no board token is configured.
ALTER TABLE vcs_connection
    ADD COLUMN board_token_encrypted TEXT NOT NULL DEFAULT '',
    ADD COLUMN board_account_login TEXT NOT NULL DEFAULT '';
