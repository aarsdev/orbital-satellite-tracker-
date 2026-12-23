export const EARTH_RADIUS_KM = 6378.135;
export const MU_KM3_S2 = 398600.4418;

export const CATEGORIES = {
  station: { key: "station", label: "Crewed stations", short: "Station", color: "#ff7d5c", hex: 0xff7d5c, markerSize: 11.5 },
  navigation: { key: "navigation", label: "Navigation (GPS)", short: "Navigation", color: "#62b4ff", hex: 0x62b4ff, markerSize: 8.2 },
  weather: { key: "weather", label: "Weather & EO", short: "Weather/EO", color: "#4cc9a4", hex: 0x4cc9a4, markerSize: 8.6 },
  geostationary: { key: "geostationary", label: "Geostationary belt", short: "GEO", color: "#b99cff", hex: 0xb99cff, markerSize: 7.4 },
  other: { key: "other", label: "Science & other", short: "Science", color: "#e0cf78", hex: 0xe0cf78, markerSize: 7.8 },
  starlink: { key: "starlink", label: "Starlink shell", short: "Starlink", color: "#8fa3bd", hex: 0x8fa3bd, markerSize: 4.4 },
};

export const CATEGORY_ORDER = ["station", "navigation", "weather", "geostationary", "other", "starlink"];

export const GROUPS = [
  { key: "stations", label: "Stations", file: "./data/stations.tle", defaultEnabled: true, category: "station" },
  { key: "gps-ops", label: "GPS operational", file: "./data/gps-ops.tle", defaultEnabled: true, category: "navigation" },
  { key: "weather", label: "Weather", file: "./data/weather.tle", defaultEnabled: true, category: "weather" },
  { key: "geo", label: "Geostationary", file: "./data/geo.tle", defaultEnabled: true, category: "geostationary" },
  { key: "science", label: "Science", file: "./data/science.tle", defaultEnabled: true, category: "other" },
  { key: "starlink", label: "Starlink", file: "./data/starlink.tle", defaultEnabled: false, category: "starlink" },
];

export const DEFAULT_ACTIVE_CATEGORIES = ["station", "navigation", "weather", "geostationary", "other"];

export const OBSERVER_PRESETS = [
  { id: "nyc", name: "New York, USA", lat: 40.7128, lon: -74.0060 },
  { id: "svalbard", name: "Svalbard Satellite Station", lat: 78.2297, lon: 15.4081 },
  { id: "kourou", name: "Guiana Space Centre · Kourou", lat: 5.2520, lon: -52.8047 },
  { id: "kennedy", name: "Kennedy Space Center", lat: 28.5735, lon: -80.6510 },
  { id: "vandenberg", name: "Vandenberg Space Force Base", lat: 34.6328, lon: -120.6106 },
  { id: "goldstone", name: "Goldstone Deep Space Network", lat: 35.4267, lon: -116.8930 },
  { id: "canberra", name: "Canberra Deep Space Network", lat: -35.3983, lon: 148.9794 },
  { id: "baikonur", name: "Baikonur Cosmodrome", lat: 45.9647, lon: 63.3050 },
  { id: "london", name: "London, UK", lat: 51.5074, lon: -0.1278 },
  { id: "paris", name: "Paris, France", lat: 48.8566, lon: 2.3522 },
  { id: "tokyo", name: "Tokyo, Japan", lat: 35.6762, lon: 139.6503 },
  { id: "sydney", name: "Sydney, Australia", lat: -33.8688, lon: 151.2093 },
  { id: "delhi", name: "New Delhi, India", lat: 28.6139, lon: 77.2090 },
  { id: "sao-paulo", name: "São Paulo, Brazil", lat: -23.5505, lon: -46.6333 },
  { id: "cape-town", name: "Cape Town, South Africa", lat: -33.9249, lon: 18.4241 },
  { id: "singapore", name: "Singapore", lat: 1.3521, lon: 103.8198 },
];

// Spaceports and tracking landmarks rendered as small surface beacons.
export const SPACEPORTS = [
  { name: "KENNEDY", lat: 28.57, lon: -80.65 },
  { name: "VANDENBERG", lat: 34.63, lon: -120.61 },
  { name: "BAIKONUR", lat: 45.96, lon: 63.30 },
  { name: "KOUROU", lat: 5.25, lon: -52.80 },
  { name: "WENCHANG", lat: 19.61, lon: 110.95 },
  { name: "JIUQUAN", lat: 40.96, lon: 100.29 },
  { name: "TANEGASHIMA", lat: 30.40, lon: 130.97 },
  { name: "SVALBARD", lat: 78.23, lon: 15.41 },
  { name: "GOLDSTONE", lat: 35.43, lon: -116.89 },
  { name: "CANBERRA", lat: -35.40, lon: 148.98 },
];

export const REGIMES = {
  LEO: { label: "LEO", title: "Low Earth orbit", color: "#67d4e2" },
  MEO: { label: "MEO", title: "Medium Earth orbit", color: "#62b4ff" },
  GEO: { label: "GEO", title: "Geostationary belt", color: "#b99cff" },
  HEO: { label: "HEO", title: "High / elliptical orbit", color: "#e0cf78" },
};
