-- The pipeline board's CI/CD table shows who last committed the deployed
-- change. The deploy script reports it with the build; existing rows keep an
-- empty author until the next report fills it in.
ALTER TABLE build_deployments
  ADD COLUMN IF NOT EXISTS commit_author text NOT NULL DEFAULT '';
