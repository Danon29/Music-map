-- +goose Up
-- Places to play, from OpenStreetMap. Loaded ahead of time by the seeder:
-- the source answers too slowly to be asked while a visitor waits.
CREATE TABLE venues (
    id       bigserial PRIMARY KEY,
    city_id  bigint NOT NULL REFERENCES cities (id) ON DELETE CASCADE,
    osm_id   text   NOT NULL UNIQUE, -- "node/123", "way/456"
    name     text   NOT NULL,
    kind     text   NOT NULL,        -- OpenStreetMap amenity, or 'bar' for a place tagged live_music
    address  text,
    website  text,
    phone    text,
    capacity int,
    lat      double precision NOT NULL,
    lon      double precision NOT NULL
);
CREATE INDEX venues_city_idx ON venues (city_id);

-- When the venues of a city were last loaded; NULL means never, which is
-- different from "loaded and none found".
ALTER TABLE cities ADD COLUMN venues_loaded_at timestamptz;

-- +goose Down
ALTER TABLE cities DROP COLUMN venues_loaded_at;
DROP TABLE venues;
