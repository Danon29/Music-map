-- +goose Up
-- 'hidden' artists stay in the database but are never shown.
ALTER TABLE artists DROP CONSTRAINT artists_status_check;
ALTER TABLE artists ADD CONSTRAINT artists_status_check CHECK (status IN ('published', 'pending', 'hidden'));

-- Shown with an asterisk and a footnote. legal_note replaces the standard
-- footnote text, for example to name the member of a group it is about.
ALTER TABLE artists ADD COLUMN foreign_agent boolean NOT NULL DEFAULT false;
ALTER TABLE artists ADD COLUMN legal_note text;

-- +goose Down
ALTER TABLE artists DROP COLUMN legal_note;
ALTER TABLE artists DROP COLUMN foreign_agent;
UPDATE artists SET status = 'pending' WHERE status = 'hidden';
ALTER TABLE artists DROP CONSTRAINT artists_status_check;
ALTER TABLE artists ADD CONSTRAINT artists_status_check CHECK (status IN ('published', 'pending'));
