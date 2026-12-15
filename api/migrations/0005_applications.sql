-- +goose Up
-- Set by an artist applying to the map: willing to open for a touring act.
-- Such artists are offered first when a support act is looked for.
ALTER TABLE artists ADD COLUMN open_to_support boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE artists DROP COLUMN open_to_support;
