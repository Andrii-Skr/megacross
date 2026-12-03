-- Legacy form handlers wrote the submitter's email, name, or ID in a JSON note.
-- Use that label once, for open cards whose author can still be identified
-- unambiguously. Explicit author IDs and conflicting description IDs win.
WITH legacy_notes AS MATERIALIZED (
    SELECT "id", "createdAt",
        CASE WHEN pg_input_is_valid("note", 'jsonb') THEN "note"::jsonb END AS payload
    FROM "pending_words"
    WHERE "status" = 'PENDING' AND NOT "is_deleted" AND "createBy" IS NULL
),
candidate_owners AS (
    SELECT pending."id" AS pending_id, MIN(account."id") AS owner_id
    FROM legacy_notes pending
    CROSS JOIN LATERAL (SELECT pending.payload ->> 'createdBy' AS label) author
    JOIN "auth_users" account ON (
        author.label = account."email"
        OR author.label = account."name"
        OR author.label = account."id"::text
    )
    WHERE jsonb_typeof(pending.payload -> 'createdBy') = 'string'
      AND pending.payload ->> 'kind' IN ('newWord', 'addDefinition', 'editDef')
      AND author.label NOT IN ('', 'unknown')
    GROUP BY pending."id"
    HAVING COUNT(*) = 1
       AND BOOL_AND(account."createdAt" <= pending."createdAt")
       AND BOOL_AND(account."id" BETWEEN 1 AND 32767)
       AND BOOL_AND(author.label = COALESCE(NULLIF(account."email", ''), NULLIF(account."name", ''), account."id"::text))
)
UPDATE "pending_words" pending
SET "createBy" = candidate.owner_id
FROM candidate_owners candidate
WHERE pending."id" = candidate.pending_id AND pending."createBy" IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM "pending_descriptions" description
      WHERE description."pendingWordId" = pending."id"
        AND description."createBy" <> candidate.owner_id
  );
