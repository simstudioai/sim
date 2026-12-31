-- Lets a workspace file with retained versions move to another workspace together with them. Such a
-- file could never change owner before; now it may when both owners are workspaces, its context stays
-- the same versioned one, and by the time this check runs every version names the new workspace. A
-- version cannot name it before the file does, so the trigger, which stays INITIALLY IMMEDIATE, still
-- refuses an owner change on its own: the transaction has to defer this constraint, update the file,
-- then its versions. This permits any two workspaces, in one organization or not; which ones is for the
-- application to decide. Every other owner change of a file with versions stays refused. The rest of
-- the body is 0423's.
CREATE OR REPLACE FUNCTION workspace_files_validate_relations()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_type text;
  previous_id text;
  current_type text;
  current_id text;
  target folder%ROWTYPE;
BEGIN
  SELECT entity_type, entity_id INTO current_type, current_id
    FROM workspace_file_owner(NEW.context, NEW.workspace_id, NEW.project_id, NEW.organization_id, NEW.user_id);
  IF TG_OP = 'UPDATE' THEN
    IF OLD.project_id IS NOT NULL AND NEW.project_id IS DISTINCT FROM OLD.project_id THEN
      RAISE EXCEPTION 'Project file ownership cannot change through a metadata update' USING ERRCODE = '23514';
    END IF;
    SELECT entity_type, entity_id INTO previous_type, previous_id
      FROM workspace_file_owner(OLD.context, OLD.workspace_id, OLD.project_id, OLD.organization_id, OLD.user_id);
    IF (ROW(previous_type, previous_id) IS DISTINCT FROM ROW(current_type, current_id)
      OR NEW.context NOT IN ('workspace', 'project', 'test', 'changelog'))
      AND EXISTS (
        SELECT 1 FROM workspace_file_version version
        WHERE version.file_id = NEW.id
          AND (previous_type = 'workspace' AND current_type = 'workspace'
            AND NEW.context = OLD.context AND NEW.context IN ('workspace', 'test', 'changelog')
            AND version.workspace_id = current_id) IS NOT TRUE
      ) THEN
      RAISE EXCEPTION 'A file with retained history cannot change its owner' USING ERRCODE = '23514';
    END IF;
    IF OLD.folder_id IS NOT DISTINCT FROM NEW.folder_id
      AND ROW(previous_type, previous_id) IS NOT DISTINCT FROM ROW(current_type, current_id) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.folder_id IS NOT NULL THEN
    SELECT * INTO target FROM folder WHERE id = NEW.folder_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'File folder does not exist' USING ERRCODE = '23503'; END IF;
    IF target.resource_type <> 'file' OR current_type IS NULL OR current_id IS NULL
      OR ROW(target.workspace_id, target.project_id)
        IS DISTINCT FROM ROW(NEW.workspace_id, NEW.project_id) THEN
      RAISE EXCEPTION 'File folder belongs to a different owner or resource type' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
