-- +goose Up
CREATE TABLE countries (
    code text PRIMARY KEY,
    name text NOT NULL,
    lon  double precision NOT NULL,
    lat  double precision NOT NULL,
    zoom real NOT NULL
);

INSERT INTO countries (code, name, lon, lat, zoom) VALUES
    ('RU', 'Россия', 100, 62, 2.1),
    ('UZ', 'Узбекистан', 64.5, 41.4, 5);

CREATE TABLE cities (
    id           bigserial PRIMARY KEY,
    country_code text NOT NULL REFERENCES countries (code),
    name         text NOT NULL,
    region       text,
    lat          double precision NOT NULL,
    lon          double precision NOT NULL,
    wikidata_id  text UNIQUE
);
CREATE INDEX cities_country_idx ON cities (country_code);

CREATE TABLE genres (
    id    serial PRIMARY KEY,
    slug  text NOT NULL UNIQUE,
    name  text NOT NULL,
    color text NOT NULL,
    sort  int  NOT NULL DEFAULT 0
);

CREATE TABLE artists (
    id          bigserial PRIMARY KEY,
    name        text NOT NULL,
    kind        text NOT NULL DEFAULT 'group' CHECK (kind IN ('group', 'person')),
    city_id     bigint NOT NULL REFERENCES cities (id),
    description text,
    image_url   text,
    contact     text,
    popularity  int  NOT NULL DEFAULT 0,
    status      text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'pending')),
    wikidata_id text UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX artists_city_idx ON artists (city_id);

CREATE TABLE artist_genres (
    artist_id bigint NOT NULL REFERENCES artists (id) ON DELETE CASCADE,
    genre_id  int    NOT NULL REFERENCES genres (id) ON DELETE CASCADE,
    PRIMARY KEY (artist_id, genre_id)
);
CREATE INDEX artist_genres_genre_idx ON artist_genres (genre_id);

CREATE TABLE artist_links (
    artist_id bigint NOT NULL REFERENCES artists (id) ON DELETE CASCADE,
    kind      text   NOT NULL,
    url       text   NOT NULL,
    PRIMARY KEY (artist_id, kind)
);

-- +goose Down
DROP TABLE artist_links;
DROP TABLE artist_genres;
DROP TABLE artists;
DROP TABLE genres;
DROP TABLE cities;
DROP TABLE countries;
