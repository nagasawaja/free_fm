package main

import (
	"encoding/json"
	"fmt"
	"html"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type Stream struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type Station struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Group         string   `json:"group"`
	City          string   `json:"city"`
	Frequency     string   `json:"frequency"`
	Tagline       string   `json:"tagline"`
	Description   string   `json:"description"`
	CoverImage    string   `json:"coverImage"`
	AccentColor   string   `json:"accentColor"`
	Streams       []Stream `json:"streams"`
	BackupStreams []Stream `json:"backupStreams"`
	Tags          []string `json:"tags"`
}

type StationStore struct {
	Stations []Station
	ByID     map[string]Station
}

type StationSummary struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	City        string   `json:"city"`
	Frequency   string   `json:"frequency"`
	Tagline     string   `json:"tagline"`
	CoverImage  string   `json:"coverImage"`
	AccentColor string   `json:"accentColor"`
	Tags        []string `json:"tags"`
}

type ReorderRequest struct {
	IDs []string `json:"ids"`
}

func main() {
	stationsPath, err := resolveAppPath("data/stations.json")
	if err != nil {
		log.Fatalf("resolve stations path: %v", err)
	}

	webPath, err := resolveAppPath("web")
	if err != nil {
		log.Fatalf("resolve web path: %v", err)
	}

	store, err := loadStations(stationsPath)
	if err != nil {
		log.Fatalf("load stations: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/stations", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/stations" {
			http.NotFound(w, r)
			return
		}

		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		writeJSON(w, http.StatusOK, summarize(store.Stations))
	})
	mux.HandleFunc("/api/stations/", func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/stations/")
		path = strings.TrimSpace(path)
		if path == "" {
			http.NotFound(w, r)
			return
		}

		if path == "reorder" {
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}

			var payload ReorderRequest
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				http.Error(w, "invalid json body", http.StatusBadRequest)
				return
			}

			reordered, err := reorderStations(store.Stations, payload.IDs)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}

				if err := saveStations(stationsPath, reordered); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}

			store.Stations = reordered
			store.ByID = indexStations(reordered)
			writeJSON(w, http.StatusOK, summarize(store.Stations))
			return
		}

		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		stationID := path
		station, ok := store.ByID[stationID]
		if !ok {
			http.NotFound(w, r)
			return
		}

		writeJSON(w, http.StatusOK, station)
	})
	mux.HandleFunc("/api/covers/", func(w http.ResponseWriter, r *http.Request) {
		stationID := strings.TrimPrefix(r.URL.Path, "/api/covers/")
		stationID = strings.TrimSuffix(stationID, ".svg")
		station, ok := store.ByID[stationID]
		if !ok {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
		_, _ = w.Write([]byte(renderCoverSVG(station)))
	})

	fileServer := http.FileServer(http.Dir(webPath))
	mux.Handle("/", fileServer)

	addr := envOrDefault("FREE_FM_ADDR", ":8099")
	log.Printf("free_fm listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, withCORS(mux)))
}

func resolveAppPath(relativePath string) (string, error) {
	candidates := []string{
		filepath.Clean(relativePath),
	}

	executablePath, err := os.Executable()
	if err == nil {
		executableDir := filepath.Dir(executablePath)
		candidates = append(candidates, filepath.Join(executableDir, relativePath))
	}

	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}

	return "", fmt.Errorf("%s not found", relativePath)
}

func loadStations(path string) (*StationStore, error) {
	file, err := os.Open(filepath.Clean(path))
	if err != nil {
		return nil, err
	}
	defer file.Close()

	var stations []Station
	if err := json.NewDecoder(file).Decode(&stations); err != nil {
		return nil, err
	}

	store := &StationStore{
		Stations: make([]Station, 0, len(stations)),
		ByID:     make(map[string]Station, len(stations)),
	}

	for _, station := range stations {
		if station.ID == "" {
			return nil, fmt.Errorf("station id is required")
		}
		if len(station.Streams) == 0 {
			return nil, fmt.Errorf("station %s has no streams", station.ID)
		}
		if station.CoverImage == "" {
			station.CoverImage = "/api/covers/" + station.ID + ".svg"
		}
		store.Stations = append(store.Stations, station)
		store.ByID[station.ID] = station
	}

	return store, nil
}

func indexStations(stations []Station) map[string]Station {
	byID := make(map[string]Station, len(stations))
	for _, station := range stations {
		byID[station.ID] = station
	}
	return byID
}

func reorderStations(stations []Station, ids []string) ([]Station, error) {
	if len(ids) != len(stations) {
		return nil, fmt.Errorf("reorder ids count mismatch")
	}

	byID := indexStations(stations)
	reordered := make([]Station, 0, len(stations))
	seen := make(map[string]struct{}, len(ids))

	for _, id := range ids {
		station, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("unknown station id: %s", id)
		}
		if _, exists := seen[id]; exists {
			return nil, fmt.Errorf("duplicate station id: %s", id)
		}
		seen[id] = struct{}{}
		reordered = append(reordered, station)
	}

	return reordered, nil
}

func saveStations(path string, stations []Station) error {
	payload, err := json.MarshalIndent(stations, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal stations: %w", err)
	}

	payload = append(payload, '\n')
	if err := os.WriteFile(filepath.Clean(path), payload, 0o644); err != nil {
		return fmt.Errorf("write stations file: %w", err)
	}

	return nil
}

func summarize(stations []Station) []StationSummary {
	result := make([]StationSummary, 0, len(stations))
	for _, station := range stations {
		result = append(result, StationSummary{
			ID:          station.ID,
			Name:        station.Name,
			Group:       station.Group,
			City:        station.City,
			Frequency:   station.Frequency,
			Tagline:     station.Tagline,
			CoverImage:  station.CoverImage,
			AccentColor: station.AccentColor,
			Tags:        station.Tags,
		})
	}
	return result
}

func renderCoverSVG(station Station) string {
	safeName := html.EscapeString(station.Name)
	safeCity := html.EscapeString(station.City)
	color := station.AccentColor
	if color == "" {
		color = "#53d4ff"
	}

	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" role="img" aria-label="%s">
  <defs>
    <linearGradient id="g" x1="0%%" y1="0%%" x2="100%%" y2="100%%">
      <stop offset="0%%" stop-color="%s" />
      <stop offset="100%%" stop-color="#08111f" />
    </linearGradient>
  </defs>
  <rect width="640" height="640" rx="56" fill="url(#g)" />
  <circle cx="500" cy="130" r="96" fill="rgba(255,255,255,0.12)" />
  <circle cx="148" cy="486" r="148" fill="rgba(255,255,255,0.08)" />
  <text x="64" y="120" fill="#f8fbff" font-family="Arial, sans-serif" font-size="28" letter-spacing="6">FM RADIO</text>
  <text x="64" y="316" fill="#ffffff" font-family="Arial, sans-serif" font-size="56" font-weight="700">%s</text>
  <text x="64" y="382" fill="#d5e9ff" font-family="Arial, sans-serif" font-size="34">%s</text>
</svg>`, safeName, color, safeName, safeCity)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func envOrDefault(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}
