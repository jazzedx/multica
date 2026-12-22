-- Repairs databases that applied the first version of 90954, whose CHECK rejected
-- devops and rbt (VTX-282). Re-adding the full list is a no-op elsewhere.
ALTER TABLE site_app_connection
    DROP CONSTRAINT IF EXISTS site_app_connection_app_slug_check;
ALTER TABLE site_app_connection
    ADD CONSTRAINT site_app_connection_app_slug_check
    CHECK (app_slug IN ('ones', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus'));
