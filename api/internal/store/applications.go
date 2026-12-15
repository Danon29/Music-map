package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// An Application is an artist's own request to be put on the map. It is
// stored as an artist with the status "pending" and is shown to nobody until
// a moderator publishes it.
type Application struct {
	Name          string
	Kind          string // "group" or "person"
	CityID        int64
	Genres        []string // slugs
	Year          *int
	Description   string
	Contact       string
	Links         map[string]string // kind -> url
	OpenToSupport bool
}

var (
	ErrNoCity    = errors.New("no such city")
	ErrBadGenre  = errors.New("no such genre")
	ErrDuplicate = errors.New("an artist with this name is already in this city")
)

// CreateApplication saves an application and returns its id.
func (s *Store) CreateApplication(ctx context.Context, app Application) (int64, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cities WHERE id = $1)`, app.CityID).Scan(&exists); err != nil {
		return 0, err
	}
	if !exists {
		return 0, ErrNoCity
	}
	// The same name in the same city is the same artist, whether it is
	// already on the map, waiting for moderation or hidden.
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM artists WHERE city_id = $1 AND lower(name) = lower($2))`,
		app.CityID, app.Name).Scan(&exists); err != nil {
		return 0, err
	}
	if exists {
		return 0, ErrDuplicate
	}

	var id int64
	err = tx.QueryRow(ctx, `
		INSERT INTO artists (name, kind, city_id, description, contact, year, open_to_support, status)
		VALUES ($1, $2, $3, NULLIF($4, ''), $5, $6, $7, 'pending')
		RETURNING id`, app.Name, app.Kind, app.CityID, app.Description, app.Contact, app.Year, app.OpenToSupport).Scan(&id)
	if err != nil {
		return 0, err
	}
	for _, slug := range app.Genres {
		tag, err := tx.Exec(ctx, `
			INSERT INTO artist_genres (artist_id, genre_id)
			SELECT $1, id FROM genres WHERE slug = $2
			ON CONFLICT DO NOTHING`, id, slug)
		if err != nil {
			return 0, err
		}
		if tag.RowsAffected() == 0 {
			return 0, ErrBadGenre
		}
	}
	for kind, url := range app.Links {
		if _, err := tx.Exec(ctx, `INSERT INTO artist_links (artist_id, kind, url) VALUES ($1, $2, $3)`, id, kind, url); err != nil {
			return 0, err
		}
	}
	return id, tx.Commit(ctx)
}

// PendingApplication is an application as the moderator sees it.
type PendingApplication struct {
	Artist
	CityID    int64     `json:"city_id"`
	CityName  string    `json:"city_name"`
	CreatedAt time.Time `json:"created_at"`
}

// PendingApplications lists the applications waiting for a decision, oldest first.
func (s *Store) PendingApplications(ctx context.Context) ([]PendingApplication, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT `+artistColumns+`, c.id, c.name, a.created_at
		FROM artists a
		JOIN cities c ON c.id = a.city_id
		WHERE a.status = 'pending'
		ORDER BY a.created_at, a.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PendingApplication{}
	for rows.Next() {
		var p PendingApplication
		if err := rows.Scan(append(p.scanTargets(), &p.CityID, &p.CityName, &p.CreatedAt)...); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ApproveApplication puts a pending artist on the map. It reports false when
// there is no such pending application.
func (s *Store) ApproveApplication(ctx context.Context, id int64) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `UPDATE artists SET status = 'published' WHERE id = $1 AND status = 'pending'`, id)
	return tag.RowsAffected() > 0, err
}

// RejectApplication deletes a pending application for good. Only a pending
// one: an artist already on the map cannot be removed this way.
func (s *Store) RejectApplication(ctx context.Context, id int64) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `DELETE FROM artists WHERE id = $1 AND status = 'pending'`, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return tag.RowsAffected() > 0, err
}
