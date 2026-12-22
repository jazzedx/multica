-- External doc sync was removed along with every handler and screen that could
-- read, edit or delete a sync source, but the sources it left behind still
-- hold sealed personal access tokens (and the ONES team they name). Nothing
-- can use or revoke them any more, so clear them and disable the sources.
-- The link and run rows are plain metadata (remote ids, titles, counters);
-- they stay until the tables themselves are dropped, and workspace deletion
-- still removes them.
UPDATE doc_sync_source
   SET pat_sealed = '',
       pat_team = '',
       enabled = FALSE,
       updated_at = now()
 WHERE pat_sealed <> ''
    OR pat_team <> ''
    OR enabled;
