BEGIN;

ALTER TABLE "word_v"
    ADD COLUMN "roots" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "root_source" TEXT,
    ADD CONSTRAINT "word_v_roots_have_source" CHECK (
        (cardinality("roots") = 0 AND "root_source" IS NULL)
        OR (cardinality("roots") > 0 AND "root_source" IS NOT NULL AND btrim("root_source") <> '')
    );

CREATE FUNCTION clear_changed_word_roots() RETURNS trigger AS $$
BEGIN
    IF NEW.word_text IS DISTINCT FROM OLD.word_text OR NEW."langId" IS DISTINCT FROM OLD."langId" THEN
        NEW.roots := ARRAY[]::TEXT[];
        NEW.root_source := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER word_v_clear_changed_roots
    BEFORE UPDATE OF word_text, "langId" ON "word_v"
    FOR EACH ROW EXECUTE FUNCTION clear_changed_word_roots();

COMMIT;
