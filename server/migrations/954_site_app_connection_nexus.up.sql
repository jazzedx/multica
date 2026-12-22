-- Native site app connections (VTX-295): allow Nexus in addition to Ones,
-- Confluence and SonarQube.

ALTER TABLE site_app_connection
    DROP CONSTRAINT IF EXISTS site_app_connection_app_slug_check;
ALTER TABLE site_app_connection
    ADD CONSTRAINT site_app_connection_app_slug_check
    CHECK (app_slug IN ('ones', 'confluence', 'sonarqube', 'nexus'));
