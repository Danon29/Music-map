package seed

import (
	"reflect"
	"testing"
)

func TestMapGenres(t *testing.T) {
	genres, err := Genres()
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		raw  []string
		want []string
	}{
		{[]string{"rock and roll"}, []string{"rock"}},
		{[]string{"folk metal"}, []string{"metal", "folk"}},
		{[]string{"pop rock", "synth-pop"}, []string{"rock", "pop", "electronic"}},
		{[]string{"rapping"}, []string{"hiphop"}},
		{[]string{"post-punk"}, []string{"punk"}},
		{[]string{"something unheard of"}, []string{"other"}},
		{nil, []string{"other"}},
	}
	for _, c := range cases {
		if got := MapGenres(genres, c.raw); !reflect.DeepEqual(got, c.want) {
			t.Errorf("MapGenres(%v) = %v, want %v", c.raw, got, c.want)
		}
	}
}

func TestLegalParses(t *testing.T) {
	l, err := LegalList()
	if err != nil {
		t.Fatal(err)
	}
	if len(l.Hidden) == 0 || len(l.ForeignAgents) == 0 {
		t.Fatalf("empty legal list: %+v", l)
	}
}

func TestManualParses(t *testing.T) {
	if _, err := Manual(); err != nil {
		t.Fatal(err)
	}
}
