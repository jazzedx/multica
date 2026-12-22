-- The rows go because 90953's down restores a list without nexus. The list itself
-- keeps every supported slug so rows of the other apps never block a rollback.
DELETE FROM site_app_connection WHERE app_slug = 'nexus';
ALTER TABLE site_app_connection
    DROP CONSTRAINT IF EXISTS site_app_connection_app_slug_check;
ALTER TABLE site_app_connection
    ADD CONSTRAINT site_app_connection_app_slug_check
    CHECK (app_slug IN ('ones', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus'));
