package agent

import (
	"math"

	"musicmap/internal/store"
)

// distanceKm is the great-circle distance between two cities.
func distanceKm(a, b store.City) float64 {
	const earthKm = 6371
	rad := func(deg float64) float64 { return deg * math.Pi / 180 }
	dLat, dLon := rad(b.Lat-a.Lat), rad(b.Lon-a.Lon)
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(rad(a.Lat))*math.Cos(rad(b.Lat))*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * earthKm * math.Asin(math.Min(1, math.Sqrt(h)))
}

func routeKm(route []store.City) float64 {
	total := 0.0
	for i := 1; i < len(route); i++ {
		total += distanceKm(route[i-1], route[i])
	}
	return total
}

// shortRoute orders the cities into a short open route that begins at
// cities[start]: nearest neighbour first, then 2-opt passes that undo
// crossings. It is the same method the tour window uses in the browser.
func shortRoute(cities []store.City, start int) []store.City {
	if len(cities) < 3 {
		out := append([]store.City{}, cities...)
		if start == 1 && len(out) == 2 {
			out[0], out[1] = out[1], out[0]
		}
		return out
	}
	left := append([]store.City{}, cities...)
	route := []store.City{left[start]}
	left = append(left[:start], left[start+1:]...)
	for len(left) > 0 {
		last, best := route[len(route)-1], 0
		for i := range left {
			if distanceKm(last, left[i]) < distanceKm(last, left[best]) {
				best = i
			}
		}
		route = append(route, left[best])
		left = append(left[:best], left[best+1:]...)
	}

	// 2-opt on an open path; the first stop stays where it is.
	for improved := true; improved; {
		improved = false
		for i := 1; i < len(route)-1; i++ {
			for j := i + 1; j < len(route); j++ {
				before := distanceKm(route[i-1], route[i])
				after := distanceKm(route[i-1], route[j])
				if j+1 < len(route) {
					before += distanceKm(route[j], route[j+1])
					after += distanceKm(route[i], route[j+1])
				}
				if after+1e-9 < before {
					for l, r := i, j; l < r; l, r = l+1, r-1 {
						route[l], route[r] = route[r], route[l]
					}
					improved = true
				}
			}
		}
	}
	return route
}

// westernmost is the index of the city furthest west. Longitudes below zero
// lie beyond the 180th meridian (Chukotka), which is the far east here.
func westernmost(cities []store.City) int {
	lon := func(c store.City) float64 {
		if c.Lon < 0 {
			return c.Lon + 360
		}
		return c.Lon
	}
	best := 0
	for i := range cities {
		if lon(cities[i]) < lon(cities[best]) {
			best = i
		}
	}
	return best
}
