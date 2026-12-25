-- Native site app connections (VTX-295): allow Nexus in addition to Ones,
-- Confluence, SonarQube, DevOps and RBT. The first version of this file left
-- out devops and rbt; 20261222145736 repairs databases that applied it.

ALTER TABLE site_app_connection
    DROP CONSTRAINT IF EXISTS site_app_connection_app_slug_check;
ALTER TABLE site_app_connection
    ADD CONSTRAINT site_app_connection_app_slug_check
    CHECK (app_slug IN ('ones', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus'));
