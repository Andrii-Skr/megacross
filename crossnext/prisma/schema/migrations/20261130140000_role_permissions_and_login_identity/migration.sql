BEGIN;

-- Keep identity comparison in sync with the sign-in query.
CREATE UNIQUE INDEX "auth_users_name_lower_key" ON "auth_users" (lower("name"));
CREATE UNIQUE INDEX "auth_users_email_lower_key" ON "auth_users" (lower("email"));

INSERT INTO "permissions" ("code", "description")
VALUES
    ('admin:access', 'Access the administrative panel and operations'),
    ('pending:review', 'Review and moderate pending items'),
    ('dictionary:write', 'Edit words and definitions'),
    ('tags:admin', 'Administer the shared tag catalog'),
    ('tags:write', 'Create tags'),
    ('stats:admin', 'Read administrative statistics')
ON CONFLICT ("code") DO UPDATE SET "description" = EXCLUDED."description";

-- Assign initial permissions only to newly provisioned roles. Existing
-- assignments can intentionally differ from defaults or be empty.
WITH new_roles AS (
    INSERT INTO "roles" ("code")
    VALUES ('ADMIN'), ('CHIEF_EDITOR_PLUS'), ('CHIEF_EDITOR'), ('EDITOR'), ('MANAGER'), ('USER')
    ON CONFLICT ("code") DO NOTHING
    RETURNING "id", "code"
)
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM new_roles r
JOIN "permissions" p ON
    (r."code" IN ('ADMIN', 'CHIEF_EDITOR_PLUS', 'CHIEF_EDITOR')
        AND p."code" IN ('admin:access', 'pending:review', 'dictionary:write', 'tags:admin', 'tags:write', 'stats:admin'))
    OR (r."code" = 'EDITOR' AND p."code" IN ('dictionary:write', 'tags:write'))
    OR (r."code" = 'MANAGER' AND p."code" = 'pending:review');

COMMIT;
