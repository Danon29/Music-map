-- +goose Up
-- The year an artist started: a group's founding year, a solo artist's first
-- year of work. NULL when unknown.
ALTER TABLE artists ADD COLUMN year int;
-- Residents of the city, for per-capita rankings. NULL when unknown.
ALTER TABLE cities ADD COLUMN population bigint;

-- +goose Down
ALTER TABLE cities DROP COLUMN population;
ALTER TABLE artists DROP COLUMN year;
