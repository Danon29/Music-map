package osm

import "testing"

func TestParse(t *testing.T) {
	body := []byte(`{"elements":[
		{"type":"node","id":1,"lat":55.80,"lon":49.10,"tags":{"amenity":"music_venue","name":" Сцена ","addr:street":"Баумана","addr:housenumber":"5","website":"scena.example","capacity":"400"}},
		{"type":"way","id":2,"center":{"lat":55.75,"lon":37.62},"tags":{"amenity":"pub","live_music":"yes","name":"Погреб","contact:website":"javascript:alert(1)","phone":"+7 000"}},
		{"type":"node","id":3,"lat":55.8,"lon":49.1,"tags":{"amenity":"theatre"}},
		{"type":"relation","id":4,"tags":{"amenity":"theatre","name":"Без координат"}}
	]}`)
	places := []Place{{ID: 10, Lat: 55.75, Lon: 37.62}, {ID: 20, Lat: 55.79, Lon: 49.12}}
	got, err := parse(body, places)
	if err != nil {
		t.Fatal(err)
	}
	// The nameless and the placeless elements are dropped.
	if len(got) != 2 {
		t.Fatalf("got %+v", got)
	}
	a, b := got[0], got[1]
	if a.OSMID != "node/1" || a.Name != "Сцена" || a.Kind != "music_venue" || a.Address != "Баумана 5" ||
		a.Website != "https://scena.example" || a.Capacity != 400 || a.PlaceID != 20 {
		t.Errorf("first: %+v", a)
	}
	// A pub with live music becomes a "bar"; a script address is not a website.
	if b.OSMID != "way/2" || b.Kind != "bar" || b.Website != "" || b.Phone != "+7 000" || b.PlaceID != 10 {
		t.Errorf("second: %+v", b)
	}
}

func TestParseReportsOverpassFailure(t *testing.T) {
	if _, err := parse([]byte(`{"elements":[],"remark":"runtime error: Query timed out"}`), nil); err == nil {
		t.Error("a timeout was taken for an empty result")
	}
	if _, err := parse([]byte(`<html>busy</html>`), nil); err == nil {
		t.Error("an error page was taken for a result")
	}
}
