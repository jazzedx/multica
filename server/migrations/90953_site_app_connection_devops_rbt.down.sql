-- Rows for the removed app slugs must be deleted before restoring the narrower check.
DELETE FROM site_app_connection WHERE app_slug IN ('devops', 'rbt');
ALTER TABLE site_app_connection DROP CONSTRAINT IF EXISTS site_app_connection_app_slug_check;
ALTER TABLE site_app_connection
    ADD CONSTRAINT site_app_connection_app_slug_check
    CHECK (app_slug IN ('ones', 'confluence', 'sonarqube'));
